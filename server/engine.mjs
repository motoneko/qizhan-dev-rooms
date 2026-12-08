import { id, now, problem } from "./store.mjs";
import { buildPrompt, parseReport } from "./prompts.mjs";
import { headOf, checkVerdict } from "./relay.mjs";
import { syncQuestions } from "./conversation.mjs";
const done = (j) => j.status === "done";
const primary = (room, role) => {
  const m = room.members.find((m) => m.role === role);
  if (!m) throw problem(409, `请先添加 ${role} 项目会话`);
  return m;
};
const title = {
  inspect: "核对仓库与来源",
  plan: "agy 分析方案",
  develop: "Codex 开发",
  draft: "建立 Draft PR",
  reviews: "独立双审",
  synthesize: "agy 汇总",
  consent: "Codex 确认",
  revise: "Codex 修改",
  ci: "等待最新提交检查",
  ready: "取消 Draft",
  notify: "主持人通知",
  first_review: "agy 首次审查",
  confirm: "Codex 复核",
  human_review: "等待你的审阅",
  "fix-review": "按你的结论修改",
};
export class Engine {
  constructor(store, relay) {
    this.store = store;
    this.relay = relay;
    this.busy = new Set();
    this.timer = null;
  }
  start() {
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
    void this.tick();
  }
  stop() {
    clearInterval(this.timer);
  }
  async tick() {
    const rows = this.store.db
      .prepare(
        "SELECT id FROM runs WHERE status='running' ORDER BY updated LIMIT 8",
      )
      .all();
    await Promise.all(
      rows.map(async ({ id: key }) => {
        if (this.busy.has(key)) return;
        this.busy.add(key);
        try {
          await this.step(this.store.run(key, true));
        } catch (e) {
          const run = this.store.run(key, true);
          if (e.stale || run.status !== "running") return;
          run.status = "blocked";
          run.error = e.message;
          this.store.saveRun(run);
          this.store.message(
            run.room,
            "system",
            "error",
            e.message,
            { run: run.id },
            `${run.id}:${run.stage}:error:${run.version}`,
          );
          this.store.notify(run, "协作需要处理：" + e.message);
        } finally {
          this.busy.delete(key);
        }
      }),
    );
  }
  move(run, stage) {
    run.stage = stage;
    run.error = "";
    this.store.saveRun(run);
    this.store.message(run.room, "system", "stage", title[stage] || stage, {
      run: run.id,
      stage,
    });
  }
  ask(run, kind, body, choices, data = {}) {
    run.status = "decision";
    const decision = this.store.decide(run.id, kind, {
      body,
      choices,
      ...data,
    });
    this.store.saveRun(run);
    this.store.message(run.room, "agy", "decision", body, {
      run: run.id,
      decision,
    });
    this.store.notify(run, body);
  }
  async source(run, room) {
    await this.relay.forge(
      run.auth,
      primary(room, "agy"),
      room.repo,
      "inspect",
    );
    const codex = primary(room, "codex");
    const repo = await this.relay.forge(run.auth, codex, room.repo, "inspect");
    run.defaultBranch = repo.default_branch;
    if (run.kind === "develop") {
      run.source = await this.relay.forge(run.auth, codex, room.repo, "issue", {
        number: run.number,
      });
      const base = await this.relay.forge(
        run.auth,
        codex,
        room.repo,
        "commit",
        { branch: run.defaultBranch },
      );
      run.base = base.sha;
      run.branch = "qizhan/" + run.id;
      run.round = 0;
      run.plan = {};
    } else {
      run.pr = await this.relay.forge(run.auth, codex, room.repo, "pr", {
        number: run.number,
      });
      run.source = run.pr;
      run.head = headOf(run.pr);
      run.round = 0;
    }
    this.move(run, run.kind === "develop" ? "plan" : "first_review");
  }
  async ensureJob(
    run,
    room,
    role,
    stage,
    { independent = false, cwd, thread } = {},
  ) {
    let job = this.store
      .jobs(run.id)
      .find((j) => j.stage === stage && j.round === run.round);
    if (!job)
      job = this.store.createJob(run.id, role, stage, {
        round: run.round,
        member: primary(room, role),
        independent,
        cwd,
        thread,
        head: run.head || "",
        created: now(),
      });
    if (done(job)) return job;
    await this.advanceJob(run, room, job);
    return this.store.job(job.id);
  }
  async advanceJob(run, room, job) {
    const member = job.member;
    if (!job.cwd) {
      if (job.independent) {
        const role = job.role === "agy" ? "agy-review" : "codex-review";
        const workspace = await this.relay.workspace(
          run.auth,
          member,
          room.repo,
          { runId: job.id, role, sha: run.head, number: Number(run.pr.number) },
          `${job.id}-workspace-${run.recovery || 0}`,
        );
        job.cwd = workspace.cwd;
      } else if (["develop", "revise", "fix-review"].includes(job.stage)) {
        if (!run.worktree) {
          const workspace = await this.relay.workspace(
            run.auth,
            member,
            room.repo,
            {
              runId: run.id,
              role: "develop",
              sha: run.kind === "develop" ? run.base : run.head,
              ...(run.kind === "develop"
                ? {}
                : { number: Number(run.pr.number) }),
            },
            `${run.id}-workspace-${run.recovery || 0}`,
          );
          run.worktree = workspace.cwd;
          run.branch = workspace.branch;
          this.store.saveRun(run);
        }
        job.cwd = run.worktree;
        job.thread = run.developerThread;
      } else {
        job.cwd = member.cwd;
        job.thread = member.thread;
      }
      this.store.saveJob(job);
    }
    if (!job.thread) {
      if (job.status === "allocating") {
        try {
          const receipt = await this.relay.rpc(
            run.auth,
            member.device,
            "thread/start",
            { cwd: job.cwd },
            `${job.id}-thread`,
          );
          if (receipt.thread?.id) {
            job.thread = receipt.thread.id;
            job.fresh = true;
            job.status = "new";
            this.store.saveJob(job);
          }
        } catch {} // Unknown allocations are reconciled by unique isolated cwd.
      }
      if (job.status === "allocating") {
        const matches = [];
        let cursor = null;
        do {
          const page = await this.relay.rpc(
            run.auth,
            member.device,
            "thread/list",
            { cwd: job.cwd, limit: 30, cursor, sortKey: "created_at" },
          );
          for (const t of page.data || [])
            if (t.cwd === job.cwd) matches.push(t);
          cursor = page.nextCursor || null;
          if (matches.length > 1) break;
        } while (cursor);
        if (matches.length !== 1)
          throw problem(
            409,
            "独立会话创建结果仍无法唯一确认，请在原遥控台核对后恢复",
          );
        job.thread = matches[0].id;
        job.fresh = false;
        job.status = "new";
        this.store.saveJob(job);
      }
      if (!job.thread) {
        job.status = "allocating";
        this.store.saveJob(job);
        const result = await this.relay.rpc(
          run.auth,
          member.device,
          "thread/start",
          { cwd: job.cwd },
          `${job.id}-thread`,
        );
        if (!result.thread?.id) throw problem(409, "连接程序未返回新会话编号");
        job.thread = result.thread.id;
        job.fresh = true;
        job.status = "new";
        this.store.saveJob(job);
      }
      if (["develop", "fix-review"].includes(job.stage)) {
        run.developerThread = job.thread;
        this.store.saveRun(run);
      }
    }
    if (job.status === "new") {
      const reserved = this.store.db
        .prepare(
          "SELECT id,data FROM jobs WHERE id<>? AND status IN ('dispatching','running')",
        )
        .all(job.id)
        .some((row) => {
          const j = JSON.parse(row.data);
          return j.thread === job.thread && j.member?.device === member.device;
        });
      if (reserved)
        throw problem(409, "该会话正在处理另一个房间的任务，请等待结束后恢复");
      const history = job.fresh
        ? { data: [] }
        : await this.relay
            .rpc(run.auth, member.device, "thread/turns/list", {
              threadId: job.thread,
              limit: 1,
              sortDirection: "desc",
              itemsView: "summary",
            })
            .catch((e) => {
              if (/empty|no rollout/i.test(e.message)) return { data: [] };
              throw e;
            });
      if (history.data?.some((t) => t.status === "inProgress"))
        throw problem(409, "选中的会话正在处理其他任务，请等待结束后恢复");
      if (!job.fresh) {
        const loaded = await this.relay.rpc(
          run.auth,
          member.device,
          "thread/loaded/list",
        );
        if (!loaded.data?.includes(job.thread))
          await this.relay.rpc(run.auth, member.device, "thread/resume", {
            threadId: job.thread,
          });
      }
      if (this.store.run(run.id).status !== "running") return;
      job.prompt = job.repairPrompt || buildPrompt(run, job, room);
      job.status = "dispatching";
      job.command = `${job.id}-turn-${job.repairCount || 0}`;
      this.store.saveJob(job);
      this.store.message(
        run.room,
        job.role,
        "job",
        `${job.independent ? "独立审查已开始" : "开始执行"}：${title[job.stage] || job.stage}`,
        {
          run: run.id,
          job: job.id,
          stage: job.stage,
          thread: job.thread,
          device: member.device,
        },
        `${job.id}:start`,
      );
      const result = await this.relay.rpc(
        run.auth,
        member.device,
        "turn/start",
        { threadId: job.thread, input: [{ type: "text", text: job.prompt }] },
        job.command,
      );
      job.turn = result.turn?.id;
      if (!job.turn) throw problem(409, "提交结果待核对，未重复发送");
      job.status = "running";
      this.store.saveJob(job);
      return;
    }
    if (job.status === "dispatching") {
      try {
        const receipt = await this.relay.rpc(
          run.auth,
          member.device,
          "turn/start",
          { threadId: job.thread, input: [{ type: "text", text: job.prompt }] },
          job.command,
        );
        if (receipt.turn?.id) {
          job.turn = receipt.turn.id;
          job.status = "running";
          this.store.saveJob(job);
        }
      } catch {}
    }
    if (job.status === "dispatching") {
      const snapshot = await this.relay.rpc(
        run.auth,
        member.device,
        "thread/turns/list",
        {
          threadId: job.thread,
          limit: 30,
          sortDirection: "desc",
          itemsView: "summary",
        },
      );
      const found = snapshot.data?.find((t) =>
        t.items?.some(
          (i) =>
            i.type === "userMessage" &&
            i.content?.some((c) => c.text?.includes(`[QIZHAN_JOB:${job.id}]`)),
        ),
      );
      if (!found)
        throw problem(409, "尚未找到已提交作业，请检查原生会话，不能盲目重发");
      job.turn = found.id;
      job.status = "running";
      this.store.saveJob(job);
    }
    const state = await this.relay.rpc(run.auth, member.device, "bridge/state");
    const pending = (state.pending || []).filter(
      (p) => p.params?.threadId === job.thread,
    );
    if (pending.length) {
      job.pending = pending;
      this.store.saveJob(job);
      return;
    }
    if (job.pending?.length) {
      job.pending = [];
      this.store.saveJob(job);
    }
    const snapshot = await this.relay.rpc(
      run.auth,
      member.device,
      "thread/turns/list",
      {
        threadId: job.thread,
        limit: 30,
        sortDirection: "desc",
        itemsView: "summary",
      },
    );
    let turn = snapshot.data?.find((t) => t.id === job.turn);
    if (!turn) return;
    await syncQuestions(this.relay, run.auth, job, snapshot.data || []);
    turn = snapshot.data?.find((t) => t.id === job.turn) || turn;
    if (turn.status === "inProgress" || job.questions?.length) {
      this.store.saveJob(job);
      return;
    }
    if (turn.status !== "completed") {
      job.retryable = true;
      this.store.saveJob(job);
      throw problem(409, "原生作业失败或中断，请检查过程后选择重试这一步");
    }
    let messages = (turn.items || []).filter(
      (i) => i.type === "agentMessage" && i.phase === "final_answer",
    );
    if (!messages.length)
      messages = (turn.items || [])
        .filter((i) => i.type === "agentMessage")
        .slice(-1);
    const text = messages.map((i) => i.text || "").join("\n");
    try {
      job.report = parseReport(text, job, run);
    } catch (e) {
      job.repairable = true;
      this.store.saveJob(job);
      throw e;
    }
    job.status = "done";
    job.repairable = false;
    delete job.repairPrompt;
    job.pending = [];
    job.questions = [];
    delete job.prompt;
    this.store.saveJob(job);
    if (!job.independent)
      this.store.message(
        run.room,
        job.role,
        "report",
        job.report.summary,
        { run: run.id, job: job.id, report: job.report },
        `${job.id}:report`,
      );
  }
  async currentPR(run, room) {
    const pr = await this.relay.forge(
      run.auth,
      primary(room, "codex"),
      room.repo,
      "pr",
      { number: Number(run.pr.number) },
    );
    if (headOf(pr) !== run.head) {
      for (const job of this.store
        .jobs(run.id)
        .filter(
          (j) =>
            j.round === run.round &&
            ["running", "dispatching", "new", "allocating"].includes(j.status),
        )) {
        if (job.turn && job.status === "running") {
          const page = await this.relay.rpc(
            run.auth,
            job.member.device,
            "thread/turns/list",
            { threadId: job.thread, limit: 30, itemsView: "summary" },
          );
          if (
            page.data?.some(
              (t) => t.id === job.turn && t.status === "inProgress",
            )
          )
            await this.relay.rpc(
              run.auth,
              job.member.device,
              "turn/interrupt",
              { threadId: job.thread, turnId: job.turn },
              `${job.id}-superseded`,
            );
        }
        job.status = "superseded";
        this.store.saveJob(job);
      }
      this.store.db
        .prepare(
          "UPDATE decisions SET state='superseded',version=version+1 WHERE run=? AND state='open'",
        )
        .run(run.id);
      if (run.kind === "develop" && pr.draft === false) {
        await this.relay.forge(
          run.auth,
          primary(room, "codex"),
          room.repo,
          "draft",
          { number: Number(pr.number), sha: headOf(pr) },
          true,
          `${run.id}-${headOf(pr)}-draft`,
        );
        pr.draft = true;
      }
      run.pr = pr;
      run.head = headOf(pr);
      run.round++;
      run.reviews = {};
      run.synthesis = null;
      run.consent = null;
      run.status = "running";
      this.move(run, run.kind === "develop" ? "reviews" : "first_review");
      return false;
    }
    run.pr = pr;
    return true;
  }

  async step(run) {
    const room = this.store.room(run.room);
    await this.relay.control(run.auth);
    if (run.stage === "inspect") return this.source(run, room);
    if (run.round - (run.roundBudgetStart || 0) >= 6)
      return this.ask(
        run,
        "round-limit",
        "已完成六轮审查，请决定调整要求或结束任务。",
        ["review-again", "finish"],
      );
    if (
      (["synthesize", "consent", "notify"].includes(run.stage) ||
        (["revise", "fix-review"].includes(run.stage) &&
          !this.store
            .jobs(run.id)
            .some((j) => j.stage === run.stage && j.round === run.round))) &&
      !(await this.currentPR(run, room))
    )
      return;
    if (run.stage === "plan") {
      const j = await this.ensureJob(run, room, "agy", "plan");
      if (!done(j)) return;
      run.plan = j.report;
      if (j.report.needsHuman)
        return this.ask(run, "plan", j.report.summary, [
          "continue",
          "revise-plan",
        ]);
      return this.move(run, "develop");
    }
    if (["develop", "revise", "fix-review"].includes(run.stage)) {
      const j = await this.ensureJob(run, room, "codex", run.stage);
      if (!done(j)) return;
      if (j.report.needsHuman)
        return this.ask(run, "implementation", j.report.summary, [
          "continue",
          "review-again",
        ]);
      const git = await this.relay.rpc(
        run.auth,
        j.member.device,
        "bridge/workspace/read",
        { cwd: j.cwd },
      );
      if (!git.clean)
        throw problem(409, "隔离目录仍有未提交改动，请完成提交后继续");
      if (j.report.commitSHA !== git.head)
        throw problem(409, "开发报告的提交与实际 Git HEAD 不一致");
      run.commit = git.head;
      if (run.stage === "develop") return this.move(run, "draft");
      const pr = await this.relay.forge(
        run.auth,
        primary(room, "codex"),
        room.repo,
        "pr",
        { number: Number(run.pr.number) },
      );
      if (headOf(pr) !== git.head)
        throw problem(409, "修改尚未推送到目标 PR，不能宣告完成");
      run.pr = pr;
      run.head = git.head;
      run.round++;
      run.reviews = {};
      run.synthesis = null;
      run.consent = null;
      return this.move(
        run,
        run.kind === "develop" ? "reviews" : "first_review",
      );
    }
    if (run.stage === "draft") {
      const member = primary(room, "codex"),
        found = await this.relay.forge(run.auth, member, room.repo, "find-pr", {
          branch: run.branch,
        });
      let pr = Array.isArray(found)
        ? found.find((p) => p.head?.ref === run.branch)
        : null;
      if (!pr)
        pr = await this.relay.forge(
          run.auth,
          member,
          room.repo,
          "create-draft",
          {
            branch: run.branch,
            base: run.defaultBranch,
            title: String(run.source.title || run.instruction).slice(0, 200),
            body: `Closes #${run.number}\n\n${run.plan.plan || ""}\n\n<!-- qizhan:${run.id} -->`,
            issue: String(run.number),
          },
          true,
          `${run.id}-draft-${run.recovery || 0}`,
        );
      if (headOf(pr) !== run.commit || pr.draft !== true)
        throw problem(409, "Draft PR 的提交或草稿状态不符合预期");
      run.pr = pr;
      run.head = headOf(pr);
      this.store.message(
        run.room,
        "codex",
        "pr",
        "Draft PR 已建立，进入独立审查。",
        { url: pr.html_url, head: run.head },
      );
      return this.move(run, "reviews");
    }
    if (run.stage === "reviews") {
      if (!(await this.currentPR(run, room))) return;
      const jobs = await Promise.all([
        this.ensureJob(run, room, "agy", "agy-review", { independent: true }),
        this.ensureJob(run, room, "codex", "codex-review", {
          independent: true,
        }),
      ]);
      if (!jobs.every(done)) return;
      run.reviews = { agy: jobs[0].report, codex: jobs[1].report };
      for (const j of jobs)
        this.store.message(
          run.room,
          j.role,
          "report",
          j.report.summary,
          { run: run.id, job: j.id, report: j.report, independent: true },
          `${j.id}:report`,
        );
      return this.move(run, "synthesize");
    }
    if (run.stage === "synthesize") {
      const j = await this.ensureJob(run, room, "agy", "synthesize");
      if (!done(j)) return;
      run.synthesis = j.report;
      return this.move(run, "consent");
    }
    if (run.stage === "consent") {
      const j = await this.ensureJob(run, room, "codex", "consent", {
        cwd: run.worktree,
        thread: run.developerThread,
      });
      if (!done(j)) return;
      run.consent = j.report;
      if (
        !j.report.agree ||
        j.report.needsHuman ||
        run.synthesis.needsHuman ||
        run.synthesis.recommendation === "dispute"
      )
        return this.ask(
          run,
          "dispute",
          "双方存在争议，请查看两份报告后裁决；继续时会从独立审查阶段开始。",
          ["accept-agy", "accept-codex", "custom", "review-again", "finish"],
          { reviews: run.reviews, synthesis: run.synthesis, consent: j.report },
        );
      if (run.synthesis.recommendation === "revise")
        return this.move(run, "revise");
      return this.move(run, "ci");
    }
    if (run.stage === "first_review") {
      if (!(await this.currentPR(run, room))) return;
      const j = await this.ensureJob(run, room, "agy", "agy-review", {
        independent: true,
      });
      if (!done(j)) return;
      run.reviews = { agy: j.report };
      this.store.message(
        run.room,
        "agy",
        "report",
        j.report.summary,
        { run: run.id, job: j.id, report: j.report },
        `${j.id}:report`,
      );
      return this.move(run, "confirm");
    }
    if (run.stage === "confirm") {
      if (!(await this.currentPR(run, room))) return;
      const j = await this.ensureJob(run, room, "codex", "confirm", {
        independent: true,
      });
      if (!done(j)) return;
      run.reviews.codex = j.report;
      this.store.message(
        run.room,
        "codex",
        "report",
        j.report.summary,
        { run: run.id, job: j.id, report: j.report },
        `${j.id}:report`,
      );
      run.stage = "human_review";
      return this.ask(
        run,
        "review",
        "agy 首审和 Codex 复核已完成，请审阅后选择下一步。",
        ["publish", "fix", "review-again", "finish"],
        { reviews: run.reviews, head: run.head },
      );
    }
    if (run.stage === "ci") {
      if (!(await this.currentPR(run, room))) return;
      if (now() - (run.lastCheck || 0) < 30000) return;
      const raw = await this.relay.forge(
        run.auth,
        primary(room, "codex"),
        room.repo,
        "checks",
        { number: Number(run.pr.number), sha: run.head },
      );
      run.checks = checkVerdict(
        room.repo.provider,
        raw,
        run.head,
        room.requiredChecks || [],
      );
      run.lastCheck = now();
      this.store.saveRun(run);
      if (run.checks.state === "failure")
        return this.ask(run, "ci", "最新提交检查失败，请处理后重新审查。", [
          "fix",
          "review-again",
        ]);
      if (run.checks.state !== "success") return;
      return this.move(run, "ready");
    }
    if (run.stage === "ready") {
      if (!(await this.currentPR(run, room))) return;
      const checks = await this.relay.forge(
        run.auth,
        primary(room, "codex"),
        room.repo,
        "checks",
        { number: Number(run.pr.number), sha: run.head },
      );
      if (
        checkVerdict(
          room.repo.provider,
          checks,
          run.head,
          room.requiredChecks || [],
        ).state !== "success"
      ) {
        run.lastCheck = 0;
        return this.move(run, "ci");
      }
      if (run.pr.draft !== false)
        await this.relay.forge(
          run.auth,
          primary(room, "codex"),
          room.repo,
          "ready",
          { number: Number(run.pr.number), sha: run.head },
          true,
          `${run.id}-${run.round}-ready-${run.recovery || 0}`,
        );
      const pr = await this.relay.forge(
        run.auth,
        primary(room, "codex"),
        room.repo,
        "pr",
        { number: Number(run.pr.number) },
      );
      if (pr.draft !== false || headOf(pr) !== run.head)
        throw problem(409, "PR 草稿状态或 head 变动，需要重新确认");
      run.pr = pr;
      return this.move(run, "notify");
    }
    if (run.stage === "notify") {
      const j = await this.ensureJob(run, room, "agy", "notify");
      if (!done(j)) return;
      run.status = "done";
      this.store.saveRun(run);
      this.store.notify(run, j.report.summary);
    }
  }
  async decision(roomID, key, version, choice, text, auth) {
    const raw = this.store.db
      .prepare("SELECT * FROM decisions WHERE id=?")
      .get(key);
    if (!raw) throw problem(404, "决策不存在");
    const run = this.store.run(raw.run, true);
    if (run.room !== roomID) throw problem(404, "决策不存在");
    const d = JSON.parse(raw.data);
    if (
      raw.state !== "open" ||
      raw.version !== version ||
      run.status !== "decision" ||
      !d.choices.includes(choice)
    )
      throw problem(409, "此决策当前不可用");
    await this.relay.control(auth);
    const room = this.store.room(roomID);
    run.auth = auth;
    if (run.pr && choice !== "finish" && !(await this.currentPR(run, room)))
      throw problem(409, "PR 已有新提交，旧决策已失效并重新进入审查");
    if (choice === "publish") {
      if (!(await this.currentPR(run, room)))
        throw problem(409, "PR 已有新提交，请重新审查后发布");
      // Display the exact editable text before the user explicitly publishes it.
      if (!text?.trim()) throw problem(400, "请填写并确认要公开发布的检视意见");
      const comments = await this.relay.forge(
        auth,
        primary(room, "codex"),
        room.repo,
        "comments",
        { number: Number(run.pr.number) },
      );
      const marker = `<!-- qizhan:${key} -->`;
      if (!Array.isArray(comments)) throw problem(409, "无法核对已发布评论");
      if (!comments.some((c) => c.body?.includes(marker)))
        await this.relay.forge(
          auth,
          primary(room, "codex"),
          room.repo,
          "comment",
          { number: Number(run.pr.number), body: text, marker: key },
          true,
          key,
        );
    }
    this.store.transaction(() => {
      this.store.resolveDecision(key, version, choice);
      run.humanGuidance = [
        run.humanGuidance,
        `用户选择 ${choice}：${text || ""}`,
      ]
        .filter(Boolean)
        .join("\n");
      run.status = "running";
      run.error = "";
      if (raw.kind === "round-limit") run.roundBudgetStart = run.round + 1;
      if (choice === "finish" || choice === "publish") {
        run.status = "done";
      } else if (choice === "fix")
        run.stage = run.kind === "develop" ? "revise" : "fix-review";
      else if (choice === "continue") {
        if (raw.kind === "plan") run.stage = "develop";
        else {
          run.humanGuidance +=
            "\n用户已回答实现阶段的问题，请继续完成尚未完成的开发。";
          run.round++;
        }
      } else if (choice === "revise-plan") {
        run.round++;
        run.stage = "plan";
      } else {
        run.round++;
        run.reviews = {};
        run.synthesis = null;
        run.consent = null;
        run.stage = run.kind === "develop" ? "reviews" : "first_review";
      }
      this.store.saveRun(run);
      this.store.authorizeRun(run.id, auth);
      this.store.message(roomID, "you", "decision", text || choice, {
        choice,
        decision: key,
      });
    });
    return this.store.publicRun(run);
  }
}
