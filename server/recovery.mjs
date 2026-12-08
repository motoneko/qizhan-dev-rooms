import { problem } from "./store.mjs";

// Reconciliation is read-only. A lost acknowledgement is never permission to
// invent another command ID and run the same task twice.
export async function readTurns(relay, auth, job) {
  const turns = [],
    seen = new Set();
  let cursor = null;
  for (let page = 0; page < 100; page++) {
    const result = await relay.rpc(
      auth,
      job.member.device,
      "thread/turns/list",
      {
        threadId: job.thread,
        limit: 30,
        cursor,
        sortDirection: "desc",
        itemsView: "summary",
      },
    );
    turns.push(...(result.data || []));
    if (job.turn && turns.some((t) => t.id === job.turn)) return turns;
    cursor = result.nextCursor || null;
    if (!cursor) return turns;
    if (seen.has(cursor)) throw problem(502, "会话同步游标未前进");
    seen.add(cursor);
  }
  throw problem(409, "会话历史过长，尚不能确认任务结果；请在原生会话核对");
}

export async function recoverDispatch(relay, auth, job, turns) {
  const matches = [];
  const matchesPrompt = (item) =>
    item.type === "userMessage" &&
    (item.id === job.command ||
      (item.content || []).some(
        (c) =>
          typeof c.text === "string" &&
          (c.text.includes(`[QIZHAN_ATTEMPT:${job.command}]`) ||
            (job.prompt && c.text.trim() === job.prompt.trim())),
      ));
  for (const turn of turns) {
    let found = (turn.items || []).some(matchesPrompt);
    // Summaries may omit or truncate userMessage text, including old prompts
    // without an attempt marker. Always fall back to full conversation text.
    if (!found) {
      let cursor = null;
      const seen = new Set();
      for (let page = 0; page < 100; page++) {
        const result = await relay.rpc(
          auth,
          job.member.device,
          "bridge/messages",
          {
            threadId: job.thread,
            turnId: turn.id,
            cursor,
          },
        );
        found ||= (result.items || []).some(matchesPrompt);
        cursor = result.nextCursor || null;
        if (found || !cursor) break;
        if (seen.has(cursor)) throw problem(502, "消息同步游标未前进");
        seen.add(cursor);
        if (page === 99) throw problem(409, "消息同步未完成，请在原生会话核对");
      }
    }
    if (found) matches.push(turn);
  }
  if (matches.length !== 1)
    throw Object.assign(
      problem(
        409,
        matches.length
          ? "找到多个执行记录，无法唯一确认；请在原生会话核对"
          : "尚未找到已提交作业；请确认设备在线后再次同步，不会重复执行",
      ),
      { pending: matches.length === 0 },
    );
  job.turn = matches[0].id;
  job.status = "running";
  return matches[0];
}
