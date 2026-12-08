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
    assert.equal(dev.thread, "codex-original");
    assert.equal(dev.cwd, "/work/project");
    assert.equal(
      jobs.find((j) => j.stage === "consent").thread,
      "codex-original",
    );
    assert.equal(
      h.relay.calls.filter(
        (c) => c.method === "workspace" && c.p.role === "develop",
      ).length,
      0,
    );
    assert.equal(
      h.relay.calls.filter((c) => c.method === "thread/start").length,
      2,
    );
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
          "",
          auth,
        );
        assert.equal(h.relay.comments.length, 0);
        await until(h, (r) => r.status === "done");
        assert.equal(h.relay.comments.length, 1);
        assert.match(h.relay.comments[0].body, /合并后的一条非阻塞/);
        assert.equal(h.relay.comments[0].path, "src/review.js");
        assert.equal(h.relay.comments[0].line, 2);
        assert.equal(
          h.relay.calls.find((c) => c.action === "review-comment").member,
          "agy",
        );
        assert.equal(
          h.relay.calls.filter((c) => c.action === "comment").length,
          0,
        );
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

test("paused job sync recovers a lost receipt across paginated summary-only history without writes or resume", async () => {
  const h = setup();
  try {
    await h.engine.tick(); // inspect -> plan
    h.relay.failAfterSubmit = true;
    await h.engine.tick(); // accepted by native runtime, acknowledgement lost
    let run = h.s.run(h.run.id);
    assert.equal(run.status, "blocked");
    run.status = "paused";
    h.s.saveRun(run);
    const job = h.s.jobs(run.id)[0];
    const original = h.relay.rpc.bind(h.relay);
    // Real summary views can omit userMessage and receipts disappear on restart.
    const turns = h.relay.threads.get(job.thread).turns;
    for (let n = 0; n < 35; n++)
      turns.push({ id: "later-" + n, status: "completed", items: [] });
    h.relay.dispatches.clear();
    h.relay.rpc = async (...args) => {
      assert.ok(
        ![
          "turn/start",
          "thread/start",
          "turn/interrupt",
          "thread/resume",
        ].includes(args[2]),
      );
      const result = await original(...args);
      if (args[2] === "thread/turns/list")
        return {
          ...result,
          data: result.data.map((t) => ({
            ...t,
            items: t.items.filter((i) => i.type !== "userMessage"),
          })),
        };
      return result;
    };
    const result = await h.engine.sync(h.room, auth);
    assert.match(result.notice, /已同步/);
    assert.equal(h.s.job(job.id).status, "done");
    assert.equal(h.s.run(run.id).status, "paused");
    assert.equal(h.s.run(run.id).stage, "plan");
    assert(
      h.relay.calls.some((c) => c.method === "thread/turns/list" && c.p.cursor),
    );
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/start").length,
      1,
    );
  } finally {
    h.s.close();
  }
});

test("terminating an already stopped native turn never repeats the old interrupt command", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    await h.engine.tick();
    const run = h.s.run(h.run.id);
    run.status = "paused";
    h.s.saveRun(run);
    const job = h.s.jobs(run.id)[0];
    h.relay.threads.get(job.thread).turns[0].status = "interrupted";
    const original = h.relay.rpc.bind(h.relay);
    h.relay.rpc = async (...args) => {
      if (args[2] === "turn/interrupt")
        throw new Error("该操作已提交过；请同步会话确认结果，不能重复执行");
      return original(...args);
    };
    await h.engine.cancel(h.room, auth);
    assert.equal(h.s.run(run.id).status, "cancelled");
    assert.equal(h.s.job(job.id).status, "cancelled");
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/interrupt").length,
      0,
    );
  } finally {
    h.s.close();
  }
});

test("lost interrupt acknowledgement stays paused until read-only sync confirms native completion", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    await h.engine.tick();
    const job = h.s.jobs(h.run.id)[0],
      turn = h.relay.threads.get(job.thread).turns[0];
    turn.status = "inProgress";
    const original = h.relay.rpc.bind(h.relay);
    let interrupts = 0;
    h.relay.rpc = async (...args) => {
      if (args[2] === "turn/interrupt") {
        interrupts++;
        throw new Error("该操作已提交过");
      }
      return original(...args);
    };
    const result = await h.engine.cancel(h.room, auth);
    assert.match(result.notice, /同步任务状态/);
    assert.equal(h.s.run(h.run.id).status, "paused");
    assert.equal(h.s.run(h.run.id).cancelRequested, true);
    turn.status = "interrupted";
    await h.engine.sync(h.room, auth);
    assert.equal(h.s.run(h.run.id).status, "cancelled");
    assert.equal(interrupts, 1);
  } finally {
    h.s.close();
  }
});

test("unknown dispatch is not resubmitted, and failed native turns become retryable without auto-resume", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    await h.engine.tick();
    const job = h.s.jobs(h.run.id)[0],
      turn = h.relay.threads.get(job.thread).turns[0];
    job.status = "dispatching";
    delete job.turn;
    job.command += "-new-attempt";
    job.prompt = "a new repair prompt";
    h.s.saveJob(job);
    const before = h.relay.calls.filter(
      (c) => c.method === "turn/start",
    ).length;
    const result = await h.engine.sync(h.room, auth);
    assert.match(result.notice, /尚未找到/);
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/start").length,
      before,
    );
    assert.equal(h.s.run(h.run.id).status, "blocked");
    job.status = "running";
    job.turn = turn.id;
    h.s.saveJob(job);
    turn.status = "failed";
    await h.engine.sync(h.room, auth);
    assert.equal(h.s.job(job.id).retryable, true);
    assert.equal(h.s.run(h.run.id).status, "blocked");
  } finally {
    h.s.close();
  }
});

test("C0 being busy or its original working tree being dirty blocks development without spawning C1", async () => {
  for (const reason of ["busy", "dirty"]) {
    const h = setup();
    try {
      await until(h, (r) => r.stage === "develop");
      if (reason === "busy")
        h.relay.threads.set("codex-original", {
          cwd: "/work/project",
          turns: [{ id: "manual-task", status: "inProgress", items: [] }],
        });
      else {
        const original = h.relay.rpc.bind(h.relay);
        h.relay.rpc = async (...args) =>
          args[2] === "bridge/workspace/read"
            ? { head: "a".repeat(40), clean: false }
            : original(...args);
      }
      await h.engine.tick();
      assert.equal(h.s.run(h.run.id).status, "blocked");
      assert.match(
        h.s.run(h.run.id).error,
        reason === "busy" ? /其他任务/ : /未提交改动/,
      );
      assert.equal(
        h.relay.calls.filter((c) => c.method === "thread/start").length,
        0,
      );
      assert.equal(
        h.relay.calls.filter(
          (c) => c.method === "turn/start" && c.device === "codex",
        ).length,
        0,
      );
    } finally {
      h.s.close();
    }
  }
});

test("legacy dispatched development keeps its persisted thread instead of migrating mid-turn", async () => {
  const h = setup();
  try {
    await until(h, (r) => r.stage === "develop");
    const run = h.s.run(h.run.id);
    run.developerThread = "legacy-C1";
    run.worktree = "/work/isolation/develop";
    h.s.saveRun(run);
    await h.engine.tick();
    const job = h.s.jobs(run.id).find((j) => j.stage === "develop");
    assert.equal(job.thread, "legacy-C1");
    assert.equal(job.cwd, "/work/isolation/develop");
  } finally {
    h.s.close();
  }
});

test("504 after native acceptance enters automatic read-only reconciliation and never resends the task", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    const original = h.relay.rpc.bind(h.relay);
    let timedOut = false;
    h.relay.rpc = async (...args) => {
      const result = await original(...args);
      if (args[2] === "turn/start" && !timedOut) {
        timedOut = true;
        throw Object.assign(
          new Error("响应超时，请同步会话状态；不要重复提交任务"),
          { status: 504 },
        );
      }
      return result;
    };
    await h.engine.tick();
    let run = h.s.run(h.run.id);
    assert.equal(run.status, "reconciling");
    assert.match(run.error, /自动同步/);
    const job = h.s.jobs(run.id)[0];
    run.reconcileAfter = 0;
    h.s.saveRun(run);
    // Simulate process restart: all recovery state comes from SQLite/native history.
    const restarted = new Engine(h.s, h.relay);
    await restarted.tick();
    assert.equal(h.s.run(run.id).status, "running");
    assert.equal(h.s.job(job.id).status, "done");
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/start").length,
      1,
    );
    assert(
      h.s.messages(h.room.id).some((m) => /已确认原生执行记录/.test(m.body)),
    );
    await until(h, (r) => r.status === "done");
    assert.equal(
      h.relay.calls.filter(
        (c) => c.method === "turn/start" && c.command === job.command,
      ).length,
      1,
    );
  } finally {
    h.s.close();
  }
});

test("unconfirmed timeout recovery is bounded and leaves a manual sync path instead of replaying", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    const original = h.relay.rpc.bind(h.relay);
    let accepted = false;
    h.relay.rpc = async (...args) => {
      if (accepted && args[2] === "thread/turns/list")
        throw Object.assign(new Error("响应超时"), { status: 504 });
      const result = await original(...args);
      if (args[2] === "turn/start") {
        accepted = true;
        throw Object.assign(new Error("响应超时"), { status: 504 });
      }
      return result;
    };
    await h.engine.tick();
    for (let i = 0; i < 3; i++) {
      const run = h.s.run(h.run.id);
      assert.equal(run.status, "reconciling");
      run.reconcileAfter = 0;
      h.s.saveRun(run);
      await h.engine.tick();
    }
    assert.equal(h.s.run(h.run.id).status, "blocked");
    assert.equal(h.s.run(h.run.id).reconcileAttempts, 3);
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/start").length,
      1,
    );
    h.relay.rpc = original;
    await h.engine.sync(h.room, auth);
    assert.equal(h.s.jobs(h.run.id)[0].status, "done");
    assert.equal(h.s.run(h.run.id).status, "blocked"); // user chooses when to continue
  } finally {
    h.s.close();
  }
});

test("human-requested PR fixes run in C0 while review sessions remain separate", async () => {
  const h = setup({}, "optix");
  try {
    const r = await until(h, (r) => r.status === "decision"),
      decision = h.s.decisions(r.id).at(-1);
    await h.engine.decision(
      h.room.id,
      decision.id,
      decision.version,
      "fix",
      "按审查结论修复",
      auth,
    );
    assert.equal(h.s.run(r.id).stage, "fix-review");
    await h.engine.tick();
    const job = h.s.jobs(r.id).find((j) => j.stage === "fix-review");
    assert.equal(job.thread, "codex-original");
    assert.equal(job.cwd, "/work/project");
    assert(
      h.s
        .jobs(r.id)
        .filter((j) => j.independent)
        .every((j) => j.thread !== job.thread),
    );
  } finally {
    h.s.close();
  }
});

test("an explicit pause during automatic reconciliation is preserved", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    await h.engine.tick();
    const run = h.s.run(h.run.id);
    run.status = "reconciling";
    run.reconcileAfter = 0;
    h.s.saveRun(run);
    const original = h.relay.rpc.bind(h.relay);
    let paused = false;
    h.relay.rpc = async (...args) => {
      if (!paused && args[2] === "bridge/state") {
        paused = true;
        const latest = h.s.run(run.id);
        latest.status = "paused";
        h.s.saveRun(latest);
      }
      return original(...args);
    };
    await h.engine.tick();
    assert.equal(h.s.run(run.id).status, "paused");
    assert.equal(h.s.run(run.id).syncState, "idle");
    assert.equal(
      h.relay.calls.filter((c) => c.method === "turn/start").length,
      1,
    );
  } finally {
    h.s.close();
  }
});

test("a completed native turn with a missing report no longer indefinitely reserves the member session", async () => {
  const h = setup();
  try {
    await h.engine.tick();
    await h.engine.tick();
    const old = h.s.run(h.run.id);
    old.status = "paused";
    h.s.saveRun(old);
    const job = h.s.jobs(old.id)[0];
    h.relay.threads.get(job.thread).turns[0].items.at(-1).text =
      "task stopped without a structured report";
    await h.engine.sync(h.room, auth);
    assert.equal(h.s.job(job.id).repairable, true);
    assert.equal(h.s.job(job.id).nativeStatus, "completed");
    const room = h.s.createRoom("second room", {
      repo,
      members: h.room.members,
    });
    const next = h.s.createRun(
      room.id,
      { kind: "develop", number: 2, instruction: "new task", round: 0 },
      auth,
    );
    await h.engine.tick();
    await h.engine.tick();
    assert.equal(h.s.run(next.id).status, "running");
    assert.equal(h.s.jobs(next.id)[0].status, "running");
    assert.equal(h.s.run(old.id).status, "paused");
  } finally {
    h.s.close();
  }
});

test("one review timeout does not release the run lock while the other native submission is pending", async () => {
  const h = setup();
  let release;
  try {
    await until(h, (r) => r.stage === "reviews");
    const original = h.relay.rpc.bind(h.relay);
    let slowStarted;
    const entered = new Promise((r) => {
      slowStarted = r;
    });
    const gate = new Promise((r) => {
      release = r;
    });
    h.relay.rpc = async (...args) => {
      if (args[2] === "turn/start" && args[1] === "codex") {
        slowStarted();
        await gate;
      }
      const result = await original(...args);
      if (args[2] === "turn/start" && args[1] === "agy")
        throw Object.assign(new Error("响应超时"), { status: 504 });
      return result;
    };
    const tick = h.engine.tick();
    await entered;
    await new Promise((r) => setImmediate(r));
    assert.equal(h.engine.busy.has(h.run.id), true);
    assert.match((await h.engine.sync(h.room, auth)).notice, /后台正在/);
    release();
    await tick;
    assert.equal(h.engine.busy.has(h.run.id), false);
    assert.equal(h.s.run(h.run.id).status, "reconciling");
    assert(
      h.s
        .jobs(h.run.id)
        .filter((j) => j.independent)
        .every((j) => ["running", "dispatching"].includes(j.status)),
    );
  } finally {
    release?.();
    h.s.close();
  }
});

test("host review disputes block publication until human arbitration and a new review round", async () => {
  const h = setup({ reviewDispute: true }, "inference");
  try {
    let r = await until(h, (r) => r.status === "decision"),
      d = h.s.decisions(r.id).at(-1);
    assert.equal(d.kind, "review-dispute");
    assert(!d.data.choices.includes("publish"));
    assert(d.data.review.disagreements.length);
    await assert.rejects(
      h.engine.decision(h.room.id, d.id, d.version, "publish", "", auth),
      /不可用/,
    );
    assert.equal(h.relay.comments.length, 0);
    h.relay.reviewDispute = false;
    await h.engine.decision(
      h.room.id,
      d.id,
      d.version,
      "accept-codex",
      "保留未验证的影响边界，不升级为阻塞",
      auth,
    );
    r = await until(h, (r) => r.status === "decision");
    d = h.s.decisions(r.id).at(-1);
    assert.equal(d.kind, "review");
    assert(d.data.choices.includes("publish"));
    assert.equal(
      h.s.jobs(r.id).filter((j) => j.stage === "agy-review").length,
      2,
    );
    assert.equal(h.s.jobs(r.id).filter((j) => j.stage === "confirm").length, 2);
    assert.equal(h.relay.comments.length, 0);
    await h.engine.decision(h.room.id, d.id, d.version, "publish", "", auth);
    await until(h, (r) => r.status === "done");
    assert.equal(h.relay.comments.length, 1);
  } finally {
    h.s.close();
  }
});

test("feedback regenerates the host's merged preview without publishing unreviewed prose", async () => {
  const h = setup({}, "optix");
  try {
    let r = await until(h, (r) => r.status === "decision"),
      d = h.s.decisions(r.id).at(-1);
    await h.engine.decision(
      h.room.id,
      d.id,
      d.version,
      "publish",
      "请去除未经验证的绝对化判断",
      auth,
    );
    assert.equal(h.s.run(r.id).stage, "review-synthesis");
    assert.equal(h.relay.comments.length, 0);
    r = await until(h, (r) => r.status === "decision");
    d = h.s.decisions(r.id).at(-1);
    assert.equal(
      h.s.jobs(r.id).filter((j) => j.stage === "review-synthesis").length,
      2,
    );
    const last = h.relay.calls.filter((c) => c.method === "turn/start").at(-1);
    assert.match(last.p.input[0].text, /请去除未经验证/);
    await h.engine.decision(h.room.id, d.id, d.version, "publish", "", auth);
    await until(h, (r) => r.status === "done");
    assert.equal(h.relay.comments.length, 1);
    assert(!h.relay.comments[0].body.includes("INDEPENDENT_"));
  } finally {
    h.s.close();
  }
});

test("slow asynchronous workspace preparation is polled without another authorization or duplicate start", async () => {
  const h = setup({}, "inference");
  try {
    await h.engine.tick(); // first review
    const original = h.relay.workspace.bind(h.relay);
    let ready,
      command,
      starts = 0;
    h.relay.workspace = async (...args) => {
      starts++;
      command = args[4];
      ready = await original(...args);
      h.relay.workspaces.set(command, { state: "preparing" });
      throw Object.assign(new Error("响应超时"), { status: 504 });
    };
    await h.engine.tick();
    let run = h.s.run(h.run.id);
    assert.equal(run.status, "reconciling");
    assert.equal(h.s.jobs(run.id)[0].status, "preparing");
    run.reconcileAfter = 0;
    h.s.saveRun(run);
    await h.engine.tick();
    assert.equal(h.s.run(run.id).status, "running");
    await h.engine.tick();
    assert.equal(starts, 1);
    assert.equal(
      h.relay.calls.filter((c) => c.method === "thread/start").length,
      0,
    );
    h.relay.workspaces.set(command, ready);
    h.relay.workspace = original;
    await until(h, (r) => r.status === "decision");
    assert.equal(starts, 1);
    assert.equal(h.s.run(run.id).stage, "human_review");
  } finally {
    h.s.close();
  }
});

test("legacy human-review decisions cannot publish pasted reports before host synthesis", async () => {
  const h = setup({}, "inference");
  try {
    const run = h.s.run(h.run.id, true);
    run.status = "decision";
    run.stage = "human_review";
    run.head = "b".repeat(40);
    run.pr = { number: 9, head: { sha: run.head } };
    run.reviews = {
      agy: { summary: "old raw agy report" },
      codex: { summary: "old raw codex report" },
    };
    h.s.saveRun(run);
    h.s.decide(run.id, "review", {
      body: "legacy",
      choices: ["publish", "finish"],
      reviews: run.reviews,
      head: run.head,
    });
    const d = h.s.decisions(run.id).at(-1);
    await h.engine.decision(h.room.id, d.id, d.version, "publish", "", auth);
    assert.equal(h.s.run(run.id).stage, "review-synthesis");
    assert.equal(h.relay.comments.length, 0);
  } finally {
    h.s.close();
  }
});

test("a no-findings host summary completes without fabricating a PR discussion comment", async () => {
  const h = setup({}, "optix");
  try {
    const original = h.relay.rpc.bind(h.relay);
    h.relay.rpc = async (...args) => {
      const result = await original(...args);
      if (
        args[2] === "turn/start" &&
        args[3].input[0].text.includes("阶段 review-synthesis。")
      ) {
        const turn = h.relay.threads.get(args[3].threadId).turns.at(-1),
          item = turn.items.at(-1);
        const report = JSON.parse(
          item.text.match(/```qizhan-result\n([\s\S]*)\n```/)[1],
        );
        report.comments = [];
        report.recommendation = "no-findings";
        item.text = "```qizhan-result\n" + JSON.stringify(report) + "\n```";
      }
      return result;
    };
    const run = await until(h, (r) => r.status === "decision"),
      d = h.s.decisions(run.id).at(-1);
    assert.equal(d.data.review.comments.length, 0);
    await h.engine.decision(h.room.id, d.id, d.version, "publish", "", auth);
    await until(h, (r) => r.status === "done");
    assert.equal(h.relay.comments.length, 0);
    assert.equal(h.relay.calls.filter((c) => c.write).length, 0);
  } finally {
    h.s.close();
  }
});
