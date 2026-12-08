import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.mjs";
const key = "test-room-key-with-at-least-32-characters";
test("control secrets are encrypted, never exposed in public runs; decisions are single use", () => {
  const s = new Store(":memory:", key);
  try {
    const room = s.createRoom("room", { repo: {}, members: [] });
    const run = s.createRun(
      room.id,
      { kind: "develop" },
      { session: "s".repeat(64), control: "PRIVATE_CONTROL_TOKEN" },
    );
    assert.equal(run.auth, undefined);
    assert.equal(
      JSON.stringify(s.runs(room.id)).includes("PRIVATE_CONTROL_TOKEN"),
      false,
    );
    assert.equal(
      s.db
        .prepare("SELECT auth FROM runs")
        .get()
        .auth.includes("PRIVATE_CONTROL_TOKEN"),
      false,
    );
    assert.equal(s.run(run.id, true).auth.control, "PRIVATE_CONTROL_TOKEN");
    const d = s.decide(run.id, "review", { choices: ["fix"] });
    s.resolveDecision(d, 1, "fix");
    assert.throws(() => s.resolveDecision(d, 1, "fix"), /已更新/);
    const old = s.run(run.id);
    const fresh = s.run(run.id);
    fresh.status = "paused";
    s.saveRun(fresh);
    old.stage = "ready";
    assert.throws(
      () => s.saveRun(old),
      (e) => e.stale,
    );
    assert.equal(s.run(run.id).status, "paused");
  } finally {
    s.close();
  }
});
test("message pagination and idempotent event receipts preserve chronological history", () => {
  const s = new Store(":memory:", key);
  try {
    const room = s.createRoom("r", {});
    for (let i = 0; i < 65; i++)
      s.message(room.id, "you", "message", "m" + i, {}, "receipt-" + i);
    const last = s.messages(room.id);
    assert.equal(last.length, 40);
    assert.equal(last.at(-1).body, "m64");
    s.message(room.id, "you", "message", "duplicate", {}, "receipt-64");
    assert.equal(s.messages(room.id).at(-1).body, "m64");
    const older = s.messages(room.id, { before: last[0].seq });
    assert.equal(older.at(-1).seq, last[0].seq - 1);
  } finally {
    s.close();
  }
});
