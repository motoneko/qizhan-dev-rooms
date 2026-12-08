import test from "node:test";
import assert from "node:assert/strict";
import { syncQuestions } from "../server/conversation.mjs";
test("terminal answers beyond the first page and in later turns suppress old questions", async () => {
  const q = { id: "question", questions: [{ title: "choose" }] },
    reply = {
      type: "userMessage",
      content: [
        {
          text:
            "<send_user_message_question_reply>\n" +
            JSON.stringify([
              {
                questionItemId: JSON.stringify([
                  "request_user_input_async",
                  "question",
                  0,
                ]),
                answer: "yes",
                question: "choose",
              },
            ]) +
            "\n</send_user_message_question_reply>",
        },
      ],
    };
  const job = { member: { device: "d" }, thread: "t", turn: "one" },
    calls = [];
  const relay = {
    rpc: async (_a, _d, _m, p) => {
      calls.push(p);
      return p.turnId === "two"
        ? {
            items: p.cursor ? [reply] : [],
            nextCursor: p.cursor ? null : "page2",
            after: "reply",
          }
        : { items: [q], after: "q" };
    },
  };
  await syncQuestions(relay, {}, job, [
    { id: "two", status: "completed" },
    { id: "one", status: "completed" },
  ]);
  assert.deepEqual(job.questions, []);
  assert.equal(job.turn, "two");
  assert.equal(calls.length, 3);
  await syncQuestions(relay, {}, job, [
    { id: "two", status: "completed" },
    { id: "one", status: "completed" },
  ]);
  assert.equal(calls.length, 3);
});
test("incremental synchronization remembers questions until every individual answer arrives", async () => {
  const job = { member: { device: "d" }, thread: "t", turn: "one" };
  let second = false;
  const relay = {
    rpc: async () => ({
      items: second
        ? [
            {
              type: "userMessage",
              content: [
                {
                  text:
                    "<send_user_message_question_reply>" +
                    JSON.stringify([
                      {
                        questionItemId: JSON.stringify([
                          "request_user_input_async",
                          "q",
                          0,
                        ]),
                      },
                      {
                        questionItemId: JSON.stringify([
                          "request_user_input_async",
                          "q",
                          1,
                        ]),
                      },
                    ]) +
                    "</send_user_message_question_reply>",
                },
              ],
            },
          ]
        : [{ id: "q", questions: [{ title: "a" }, { title: "b" }] }],
      after: second ? "reply" : "q",
    }),
  };
  await syncQuestions(relay, {}, job, [{ id: "one", status: "inProgress" }]);
  assert.equal(job.questions.length, 1);
  second = true;
  await syncQuestions(relay, {}, job, [{ id: "one", status: "inProgress" }]);
  assert.equal(job.questions.length, 0);
});
