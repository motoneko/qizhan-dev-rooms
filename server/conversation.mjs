import { problem } from "./store.mjs";

export function replyIDs(items) {
  const ids = [];
  for (const item of items || [])
    if (item.type === "userMessage")
      for (const part of item.content || []) {
        const match = (part.text || "")
          .trim()
          .match(
            /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/,
          );
        if (!match) continue;
        try {
          const value = JSON.parse(match[1]);
          for (const row of Array.isArray(value) ? value : [value])
            if (typeof row?.questionItemId === "string")
              ids.push(row.questionItemId);
        } catch {}
      }
  return ids;
}

// Persist conversation-only cursors. Commands/tool output stay lazy and never
// hide answers that arrived from the original terminal or a later turn.
export async function syncQuestions(relay, auth, job, turns) {
  job.sync ||= {};
  const questions = new Map((job.questions || []).map((q) => [q.id, q]));
  const answered = new Set(job.answeredItems || []);
  for (const turn of turns) {
    const page = job.sync[turn.id] || {
      cursor: null,
      after: null,
      status: null,
    };
    if (page.status === turn.status && turn.status !== "inProgress") continue;
    let count = 0;
    do {
      const data = await relay.rpc(auth, job.member.device, "bridge/messages", {
        threadId: job.thread,
        turnId: turn.id,
        cursor: page.cursor,
        after: page.after,
      });
      for (const item of data.items || [])
        if (item.questions?.length && turn.id === job.turn)
          questions.set(item.id, item);
      for (const key of replyIDs(data.items)) answered.add(key);
      if (data.nextCursor && data.nextCursor === page.cursor)
        throw problem(502, "提问同步游标未前进");
      page.after = data.after || page.after;
      page.cursor = data.nextCursor || null;
      job.sync[turn.id] = page;
      if (++count > 200) throw problem(409, "会话同步尚未完成，请恢复后继续");
    } while (page.cursor);
    page.status = turn.status;
  }
  job.answeredItems = [...answered];
  job.questions = [...questions.values()].filter(
    (q) =>
      !job.answered?.includes(q.id) &&
      !q.questions.every((_, i) =>
        answered.has(JSON.stringify(["request_user_input_async", q.id, i])),
      ),
  );
  return job.questions;
}
