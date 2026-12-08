import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createApp, signature } from "../server/main.mjs";
import { Store } from "../server/store.mjs";
import { FakeRelay } from "./fake-relay.mjs";
const key = "http-test-private-key-at-least-32-characters",
  origin = "https://portal.test",
  session = "a".repeat(64);
async function setup(t) {
  const store = new Store(":memory:", key),
    relay = new FakeRelay();
  const { handler } = createApp({ store, relay, key, origin });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  return {
    store,
    relay,
    base,
    call: async (path, body, options = {}) => {
      const bytes = body === undefined ? "" : JSON.stringify(body),
        method = body === undefined ? "GET" : "POST",
        stamp = String(Date.now()),
        nonce = randomUUID();
      return fetch(base + path, {
        method,
        headers: {
          Origin: origin,
          "X-Room-Time": stamp,
          "X-Room-Nonce": nonce,
          "X-Room-Session": session,
          "X-Room-Signature": signature(
            key,
            stamp,
            nonce,
            session,
            method,
            path,
            Buffer.from(bytes),
          ),
          ...options,
        },
        body: bytes || undefined,
      });
    },
  };
}
test("private assets and room information require a body-bound, replay-resistant portal signature", async (t) => {
  const h = await setup(t);
  for (const path of [
    "/rooms/",
    "/rooms/assets/app.js",
    "/codex/api/rooms/rooms",
  ])
    assert.equal((await fetch(h.base + path)).status, 401);
  const path = "/codex/api/rooms/rooms",
    stamp = String(Date.now()),
    nonce = randomUUID(),
    body = '{"name":"test","repository":"https://github.com/test/repo"}',
    headers = {
      Origin: origin,
      "X-Room-Time": stamp,
      "X-Room-Nonce": nonce,
      "X-Room-Session": session,
      "X-Room-Signature": signature(
        key,
        stamp,
        nonce,
        session,
        "POST",
        path,
        Buffer.from(body),
      ),
    };
  assert.equal(
    (
      await fetch(h.base + path, {
        method: "POST",
        headers,
        body: body.replace("test", "tampered"),
      })
    ).status,
    401,
  );
  assert.equal(
    (await fetch(h.base + path, { method: "POST", headers, body })).status,
    200,
  );
  assert.equal(
    (await fetch(h.base + path, { method: "POST", headers, body })).status,
    409,
  );
  assert.equal(
    (
      await h.call(
        path,
        { name: "cross-origin", repository: "https://github.com/test/repo" },
        { Origin: "https://evil.test" },
      )
    ).status,
    403,
  );
  assert.equal(h.store.rooms().length, 1);
});
test("locked control cannot start tasks or inject instructions into authorized jobs", async (t) => {
  const h = await setup(t);
  const room = h.store.createRoom("room", {
    repo: { provider: "github", owner: "test", name: "repo" },
    members: ["agy", "codex"].map((role) => ({ role })),
  });
  h.relay.control = async () => {
    throw Object.assign(new Error("locked"), { status: 403 });
  };
  assert.equal(
    (
      await h.call(`/codex/api/rooms/rooms/${room.id}/start`, {
        kind: "develop",
        number: 1,
        text: "build",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await h.call(`/codex/api/rooms/rooms/${room.id}/messages`, {
        text: "do something",
      })
    ).status,
    403,
  );
  assert.equal(h.store.active(room.id), null);
});
test("private GitCode repository is accepted as metadata without a website request", async (t) => {
  const h = await setup(t),
    r = await h.call("/codex/api/rooms/rooms", {
      name: "private",
      repository: "https://gitcode.com/private/example/issues",
    });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).repo.provider, "gitcode");
  assert.equal(h.relay.calls.length, 0);
});
