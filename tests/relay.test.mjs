import test from "node:test";
import assert from "node:assert/strict";
import { Relay } from "../server/relay.mjs";
test("reconnecting agy refreshes session metadata and retries the same scoped command", async () => {
  const r = new Relay({
      url: "http://127.0.0.1:8094",
      key: "test",
      origin: "http://portal.test",
    }),
    calls = [];
  r.request = async (_a, _p, body) => {
    calls.push(body);
    if (calls.length === 1)
      return { error: { message: "会话不在本机允许的项目范围内" } };
    return { result: { data: [] } };
  };
  await r.rpc(
    {},
    "device",
    "thread/turns/list",
    { threadId: "existing" },
    "stable-command",
  );
  assert.equal(calls.length, 3);
  assert.equal(calls[1].rpc.method, "thread/list");
  assert.deepEqual(calls[0], calls[2]);
});
test("refresh never relaxes a genuinely rejected project scope", async () => {
  const r = new Relay({
    url: "http://127.0.0.1:8094",
    key: "test",
    origin: "http://portal.test",
  });
  let count = 0;
  r.request = async () => {
    count++;
    return { error: { message: "会话不在本机允许的项目范围内" } };
  };
  await assert.rejects(
    r.rpc({}, "d", "thread/read", { threadId: "outside" }),
    /允许的项目范围/,
  );
  assert.equal(count, 3);
});

test("relay preserves timeout status for safe automatic reconciliation without retrying RPC", async () => {
  let requests = 0;
  const relay = new Relay({
    url: "http://127.0.0.1:8094",
    key: "test",
    origin: "https://portal.test",
    fetchImpl: async () => {
      requests++;
      return new Response(
        JSON.stringify({ error: "响应超时，请同步会话状态；不要重复提交任务" }),
        { status: 504 },
      );
    },
  });
  await assert.rejects(
    relay.rpc(
      { session: "test" },
      "device",
      "turn/start",
      {},
      "stable-command",
    ),
    (e) => e.status === 504 && /响应超时/.test(e.message),
  );
  assert.equal(requests, 1);
});
