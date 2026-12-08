import test from "node:test";
import assert from "node:assert/strict";
import { recoverDispatch } from "../server/recovery.mjs";

test("truncated legacy user messages reconcile through complete conversation pages", async () => {
  const job = {
    id: "j",
    command: "j-turn-0",
    thread: "t",
    member: { device: "d" },
    prompt: "[QIZHAN_JOB:j]\n完整的任务提示词和要求",
  };
  const turns = [
    {
      id: "turn",
      status: "completed",
      items: [{ type: "userMessage", content: [{ text: "[QIZHAN_JOB:j]…" }] }],
    },
  ];
  const relay = {
    rpc: async (_a, _d, method, p) => {
      assert.equal(method, "bridge/messages");
      return p.cursor
        ? { items: [{ type: "userMessage", content: [{ text: job.prompt }] }] }
        : { items: [], nextCursor: "next" };
    },
  };
  await recoverDispatch(relay, {}, job, turns);
  assert.equal(job.turn, "turn");
  assert.equal(job.status, "running");
});

test("matching only the job ID does not mistake an earlier repair attempt for the current execution", async () => {
  const job = {
    id: "j",
    command: "j-turn-2",
    thread: "t",
    member: { device: "d" },
    prompt: "[QIZHAN_ATTEMPT:j-turn-2]\n[QIZHAN_JOB:j]\nnew repair",
  };
  const previous = {
    type: "userMessage",
    content: [
      { text: "[QIZHAN_ATTEMPT:j-turn-1]\n[QIZHAN_JOB:j]\nold repair" },
    ],
  };
  const relay = { rpc: async () => ({ items: [previous] }) };
  await assert.rejects(
    recoverDispatch(relay, {}, job, [{ id: "old", items: [previous] }]),
    /尚未找到/,
  );
  assert.equal(job.turn, undefined);
});

test("ambiguous native records fail closed rather than guessing an execution", async () => {
  const job = {
    id: "j",
    command: "j-turn-0",
    thread: "t",
    member: { device: "d" },
    prompt: "[QIZHAN_ATTEMPT:j-turn-0]\ncurrent task",
  };
  const item = { type: "userMessage", content: [{ text: job.prompt }] };
  await assert.rejects(
    recoverDispatch({}, {}, job, [
      { id: "a", items: [item] },
      { id: "b", items: [item] },
    ]),
    /多个执行记录/,
  );
  assert.equal(job.turn, undefined);
});
