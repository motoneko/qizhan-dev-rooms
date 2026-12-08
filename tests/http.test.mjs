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

test("room rename/search/delete/restore preserves history and forbids archived writes", async (t) => {
  const h = await setup(t),
    base = "/codex/api/rooms/rooms";
  let response = await h.call(base, {
    name: "original",
    repository: "https://github.com/test/repo",
  });
  const room = await response.json(),
    path = `${base}/${room.id}`;
  h.store.message(room.id, "you", "message", "retained history");
  response = await h.call(path + "/rename", { name: "renamed 中文" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, "renamed 中文");
  assert.equal((await h.call(path + "/rename", { name: "  " })).status, 400);
  assert.equal(
    (await (await h.call(base + "?search=renamed")).json()).length,
    1,
  );
  assert.equal(
    (await (await h.call(base + "?search=absent")).json()).length,
    0,
  );
  assert.equal((await h.call(path + "/delete", {})).status, 200);
  assert.equal((await (await h.call(base)).json()).length, 0);
  assert.equal((await (await h.call(base + "?archived=1")).json()).length, 1);
  assert.equal((await (await h.call(path)).json()).archived, 1);
  assert.equal(
    (await (await h.call(path + "/messages")).json()).at(-1).body,
    "retained history",
  );
  for (const action of [
    "start",
    "messages",
    "members",
    "control",
    "rename",
    "sync",
    "decisions",
    "answer",
  ]) {
    assert.equal((await h.call(path + "/" + action, {})).status, 409, action);
  }
  assert.equal((await h.call(path + "/restore", {})).status, 200);
  assert.equal((await (await h.call(base)).json())[0].name, "renamed 中文");
  assert.equal(
    (await (await h.call(path + "/messages")).json()).at(-1).body,
    "retained history",
  );
  assert.equal(h.relay.calls.length, 0);
});

test("active rooms cannot be deleted; read-only sync works while execution control is locked", async (t) => {
  const h = await setup(t);
  const room = h.store.createRoom("active", {
    repo: { url: "https://github.com/test/repo" },
    members: [],
  });
  const run = h.store.createRun(
    room.id,
    { kind: "develop", number: 1 },
    { session },
  );
  run.status = "paused";
  h.store.saveRun(run);
  const path = `/codex/api/rooms/rooms/${room.id}`;
  assert.equal((await h.call(path + "/delete", {})).status, 409);
  h.relay.control = async () => {
    throw Object.assign(new Error("locked"), { status: 403 });
  };
  assert.equal((await h.call(path + "/sync", {})).status, 200);
  assert.equal(h.store.run(run.id).status, "paused");
  assert.equal(
    (await h.call(path + "/control", { action: "cancel" })).status,
    403,
  );
  assert.equal(h.store.run(run.id).cancelRequested, undefined);
  assert.equal(
    (await h.call(path + "/sync", {}, { Origin: "https://evil.test" })).status,
    403,
  );
});

test("sync endpoint responds while native history is delayed and exposes progress without needing control", async (t) => {
  const h = await setup(t);
  const member = {
    role: "agy",
    device: "agy",
    thread: "agy-original",
    cwd: "/work/project",
  };
  const room = h.store.createRoom("slow native", {
    repo: {},
    members: [member],
  });
  const run = h.store.createRun(
    room.id,
    { kind: "develop", number: 1, round: 0 },
    { session },
  );
  run.status = "paused";
  h.store.saveRun(run);
  const job = h.store.createJob(run.id, "agy", "plan", {
    member,
    cwd: member.cwd,
    thread: member.thread,
    turn: "slow-turn",
  });
  job.status = "running";
  h.store.saveJob(job);
  h.relay.threads.set(member.thread, {
    cwd: member.cwd,
    turns: [{ id: job.turn, status: "inProgress", items: [] }],
  });
  const original = h.relay.rpc.bind(h.relay);
  let release;
  const delayed = new Promise((r) => {
    release = r;
  });
  h.relay.rpc = async (...args) => {
    if (args[2] === "bridge/state") await delayed;
    return original(...args);
  };
  const path = `/codex/api/rooms/rooms/${room.id}`;
  try {
    const response = await h.call(path + "/sync", {});
    assert.equal(response.status, 200);
    assert.match((await response.json()).notice, /已开始同步/);
    const detail = await (await h.call(path)).json();
    assert.equal(detail.active.syncing, true);
    assert.equal(detail.active.status, "paused");
  } finally {
    release();
  }
  for (let i = 0; i < 100 && h.store.run(run.id).syncState === "running"; i++)
    await new Promise((r) => setImmediate(r));
  assert.equal(h.store.run(run.id).syncState, "done");
  assert.equal(h.store.run(run.id).status, "paused");
  assert.equal(
    h.relay.calls.filter((c) =>
      ["turn/start", "turn/interrupt", "thread/start"].includes(c.method),
    ).length,
    0,
  );
});
