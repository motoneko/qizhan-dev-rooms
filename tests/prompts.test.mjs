import test from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseReport, categories } from "../server/prompts.mjs";
import { checkVerdict, parseRepo } from "../server/relay.mjs";
const sha = "a".repeat(40),
  room = { repo: { url: "https://gitcode.com/o/r" } };
test("independent review does not receive the other report or developer conversation", () => {
  const run = {
    id: "run",
    kind: "develop",
    head: sha,
    instruction: "review",
    source: { title: "PR" },
    reviews: {
      agy: { summary: "SEALED_AGY" },
      codex: { summary: "SEALED_CODEX" },
    },
    plan: { plan: "DEVELOPER_PRIVATE_TRANSCRIPT" },
  };
  for (const stage of ["agy-review", "codex-review"]) {
    const prompt = buildPrompt(
      run,
      { id: "j", role: stage.split("-")[0], stage, cwd: "/work/review" },
      room,
    );
    assert.ok(!prompt.includes("SEALED_"));
    assert.ok(!prompt.includes("DEVELOPER_PRIVATE_TRANSCRIPT"));
    assert.match(prompt, /不修改代码/);
  }
  const prompt = buildPrompt(
    run,
    { id: "j", role: "agy", stage: "synthesize", cwd: "/work" },
    room,
  );
  assert.match(prompt, /SEALED_AGY/);
  assert.match(prompt, /SEALED_CODEX/);
});
test("reports must match job, stage, commit and every requested review dimension", () => {
  const job = { id: "j", stage: "agy-review" },
    run = { kind: "optix", head: sha };
  const r = {
    jobId: "j",
    stage: job.stage,
    headSHA: sha,
    summary: "ok",
    findings: [],
    categories: categories.optix.map((category) => ({
      category,
      status: "clear",
      evidence: "examined",
    })),
  };
  const block = (r) => "```qizhan-result\n" + JSON.stringify(r) + "\n```";
  assert.equal(parseReport(block(r), job, run).summary, "ok");
  assert.throws(
    () => parseReport(block({ ...r, headSHA: "b".repeat(40) }), job, run),
    /提交/,
  );
  assert.throws(
    () => parseReport(block({ ...r, categories: [] }), job, run),
    /维度/,
  );
  assert.throws(() => parseReport(block(r) + block(r), job, run), /唯一/);
});
test("CI gate never treats missing, pending, skipped, cancelled or partial results as success", () => {
  for (const state of [
    "queued",
    "in_progress",
    "skipped",
    "neutral",
    "cancelled",
    "failure",
  ]) {
    const result = checkVerdict(
      "github",
      {
        sha,
        checkRuns: {
          check_runs: [
            { name: "test", status: "completed", conclusion: state },
          ],
          total_count: 1,
        },
        statuses: { statuses: [] },
      },
      sha,
    );
    assert.notEqual(result.state, "success");
  }
  assert.equal(
    checkVerdict(
      "github",
      { sha, checkRuns: { check_runs: [] }, statuses: { statuses: [] } },
      sha,
    ).state,
    "pending",
  );
  assert.equal(
    checkVerdict(
      "github",
      {
        sha,
        checkRuns: {
          check_runs: [
            { name: "test", status: "completed", conclusion: "success" },
          ],
          total_count: 2,
        },
        statuses: { statuses: [] },
      },
      sha,
    ).state,
    "unknown",
  );
  assert.equal(
    checkVerdict(
      "github",
      {
        sha,
        checkRuns: {
          check_runs: [
            { name: "test", status: "completed", conclusion: "success" },
          ],
        },
        statuses: { statuses: [] },
      },
      sha,
      ["browser"],
    ).state,
    "pending",
  );
});
test("repository parser allows only supported credential-free origins", () => {
  assert.equal(
    parseRepo("https://gitcode.com/fixture/private-repo/issues").provider,
    "gitcode",
  );
  for (const value of [
    "http://github.com/a/b",
    "https://user:secret@github.com/a/b",
    "https://github.com.evil.test/a/b",
    "https://127.0.0.1/a/b",
  ])
    assert.throws(() => parseRepo(value));
});
test("GitCode Actions checks require matching head and complete successful runs", () => {
  const data = {
    sha,
    pr: { head: { sha } },
    complete: true,
    workflowRuns: [
      {
        workflow_id: "unit",
        workflow_name: "test",
        event: "Push",
        head_sha: sha,
        status: "COMPLETED",
        start_time: 10,
      },
      {
        workflow_id: "unit",
        workflow_name: "test",
        event: "MR",
        head_sha: sha,
        status: "RUNNING",
        start_time: 11,
      },
    ],
  };
  assert.equal(checkVerdict("gitcode", data, sha).state, "pending");
  data.workflowRuns[1].status = "COMPLETED";
  assert.equal(checkVerdict("gitcode", data, sha, ["test"]).state, "success");
  data.complete = false;
  assert.equal(checkVerdict("gitcode", data, sha).state, "unknown");
  data.pr.head.sha = "b".repeat(40);
  assert.equal(checkVerdict("gitcode", data, sha).state, "changed");
});
