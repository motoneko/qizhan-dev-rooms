import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.mjs";
import { Engine } from "../server/engine.mjs";
import { FakeRelay } from "./fake-relay.mjs";
const auth = { session: "s".repeat(64), control: "test-control-token-only" },
  repo = {
    provider: "github",
    owner: "test",
    name: "repo",
    url: "https://github.com/test/repo",
  };
function setup(options = {}, kind = "develop") {
  const s = new Store(
    ":memory:",
    "integration-test-key-at-least-32-characters",
  );
  const relay = new FakeRelay(options),
    engine = new Engine(s, relay);
  const room = s.createRoom("test", {
    repo,
    members: ["agy", "codex"].map((role) => ({
      role,
      backend: role,
      device: role,
      thread: role + "-original",
      cwd: "/work/project",
    })),
  });
  const run = s.createRun(
    room.id,
    {
      kind,
      number: kind === "develop" ? 1 : 9,
      instruction: "process this issue or PR",
      round: 0,
    },
    auth,
  );
  return { s, relay, engine, room, run };
}
async function until(h, predicate, limit = 80) {
  for (let n = 0; n < limit; n++) {
    const r = h.s.run(h.run.id);
    if (predicate(r)) return r;
    if (r.status === "blocked") throw new Error(r.error);
    await h.engine.tick();
  }
  throw new Error("did not reach state: " + JSON.stringify(h.s.run(h.run.id)));
}
test("issue becomes a draft, receives isolated reviews, explicit consensus, real checks and ready notification", async () => {
  const h = setup();
  try {
    const r = await until(h, (r) => r.status === "done");
    assert.equal(r.pr.draft, false);
    assert.ok(h.s.notificationList().length);
    const jobs = h.s.jobs(r.id),
      agy = jobs.find((j) => j.stage === "agy-review"),
      codex = jobs.find((j) => j.stage === "codex-review"),
      dev = jobs.find((j) => j.stage === "develop");
    assert.notEqual(agy.thread, codex.thread);
    assert.notEqual(codex.thread, dev.thread);
    assert.notEqual(codex.cwd, agy.cwd);
    const prompts = h.relay.calls
      .filter((c) => c.method === "turn/start")
      .map((c) => c.p.input[0].text);
    for (const p of prompts.filter((p) =>
      /阶段 (agy-review|codex-review)。/.test(p),
    )) {
      assert.ok(!p.includes("INDEPENDENT_agy"));
      assert.ok(!p.includes("INDEPENDENT_codex"));
    }
    const synthesis = prompts.find((p) => p.includes("阶段 synthesize。"));
    assert.match(synthesis, /INDEPENDENT_agy/);
    assert.match(synthesis, /INDEPENDENT_codex/);
    const checks = h.relay.calls.findIndex((c) => c.action === "checks"),
      ready = h.relay.calls.findIndex((c) => c.action === "ready");
    assert.ok(checks >= 0 && ready > checks);
    assert.equal(
      h.relay.calls.filter((c) => c.action === "create-draft").length,
      1,
    );
  } finally {
    h.s.close();
  }
});
test("dispute waits for a versioned human decision and restarts both reviews, not development", async () => {
  const h = setup({ dispute: true });
  try {
    let r = await until(h, (r) => r.status === "decision");
    assert.equal(h.relay.calls.filter((c) => c.action === "ready").length, 0);
    const d = h.s.decisions(r.id).at(-1);
    h.relay.dispute = false;
    await h.engine.decision(
      h.room.id,
      d.id,
      d.version,
      "custom",
      "按证据重新核对",
      auth,
    );
    r = await until(h, (r) => r.status === "done");
    assert.equal(h.s.jobs(r.id).filter((j) => j.stage === "develop").length, 1);
    assert.equal(
      h.s.jobs(r.id).filter((j) => j.stage === "codex-review").length,
      2,
    );
    await assert.rejects(
      h.engine.decision(
        h.room.id,
        d.id,
        d.version,
        "custom",
        "duplicate",
        auth,
      ),
      /不可用/,
    );
  } finally {
    h.s.close();
  }
});
for (const kind of ["optix", "inference"])
  test(
    kind +
      " review is confirmed before human approval and does not post automatically",
    async () => {
      const h = setup({}, kind);
      try {
        const r = await until(h, (r) => r.status === "decision");
        assert.equal(r.stage, "human_review");
        assert.ok(r.reviews.agy);
        assert.ok(r.reviews.codex);
        assert.equal(h.relay.comments.length, 0);
        const d = h.s.decisions(r.id).at(-1);
        await h.engine.decision(
          h.room.id,
          d.id,
          d.version,
          "publish",
          "人工确认后的完整检视意见",
          auth,
        );
        assert.equal(h.relay.comments.length, 1);
        assert.match(h.relay.comments[0].body, /人工确认/);
        assert.equal(h.s.run(r.id).status, "done");
      } finally {
        h.s.close();
      }
    },
  );
test("lost acknowledgement is reconciled from persisted native history without sending the task twice", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    h.relay.failAfterSubmit = true;
    await h.engine.tick();
    let r = h.s.run(h.run.id);
    assert.equal(r.status, "blocked");
    assert.equal(h.relay.dispatches.size, 1);
    r.status = "running";
    h.s.saveRun(r);
    await h.engine.tick();
    assert.equal(h.relay.dispatches.size, 1);
    await until(h, (r) => r.status === "done");
  } finally {
    h.s.close();
  }
});
test("pending checks leave the draft in place and never announce completion", async () => {
  const h = setup({ checks: "pending" });
  try {
    await until(h, (r) => r.stage === "ci");
    await h.engine.tick();
    assert.equal(h.relay.pr.draft, true);
    assert.equal(h.relay.calls.filter((c) => c.action === "ready").length, 0);
    assert.equal(h.s.run(h.run.id).status, "running");
  } finally {
    h.s.close();
  }
});
test("a new PR head invalidates old review decisions before publishing", async () => {
  const h = setup({}, "optix");
  try {
    const r = await until(h, (r) => r.status === "decision"),
      d = h.s.decisions(r.id).at(-1);
    h.relay.pr = { ...r.pr, head: { ...r.pr.head, sha: "c".repeat(40) } };
    await assert.rejects(
      h.engine.decision(
        h.room.id,
        d.id,
        d.version,
        "publish",
        "old review",
        auth,
      ),
      /新提交/,
    );
    assert.equal(h.relay.comments.length, 0);
    assert.equal(h.s.run(r.id).stage, "first_review");
    assert.equal(h.s.decisions(r.id).at(-1).state, "superseded");
    assert.equal(h.s.run(r.id).status, "running");
  } finally {
    h.s.close();
  }
});
test("pause during a remote acknowledgement cannot be overwritten by a stale worker", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    const rpc = h.relay.rpc.bind(h.relay);
    h.relay.rpc = async (...args) => {
      const result = await rpc(...args);
      if (args[2] === "turn/start") {
        const run = h.s.run(h.run.id);
        run.status = "paused";
        h.s.saveRun(run);
      }
      return result;
    };
    await h.engine.tick();
    assert.equal(h.s.run(h.run.id).status, "paused");
    const calls = h.relay.calls.length;
    await h.engine.tick();
    assert.equal(h.relay.calls.length, calls);
  } finally {
    h.s.close();
  }
});
test("six-round guard can be deliberately extended instead of reopening the same decision forever", async () => {
  const h = setup();
  try {
    const r = h.s.run(h.run.id);
    r.stage = "reviews";
    r.round = 6;
    h.s.saveRun(r);
    await h.engine.tick();
    const d = h.s.decisions(r.id).at(-1);
    await h.engine.decision(
      h.room.id,
      d.id,
      d.version,
      "review-again",
      "review again",
      auth,
    );
    const next = h.s.run(r.id);
    assert.equal(next.round, 7);
    assert.equal(next.roundBudgetStart, 7);
    assert.equal(next.status, "running");
  } finally {
    h.s.close();
  }
});
