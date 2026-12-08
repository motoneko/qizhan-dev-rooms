import { id, now, problem } from "./store.mjs";
import { buildPrompt, parseReport } from "./prompts.mjs";
import { headOf, checkVerdict, uncertainResponse } from "./relay.mjs";
import { syncQuestions } from "./conversation.mjs";
import { readTurns, recoverDispatch } from "./recovery.mjs";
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
  "review-synthesis": "agy 汇总并裁定审查争议",
  "publish-review": "提交代码检视意见",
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
        "SELECT id FROM runs WHERE status IN ('running','reconciling') ORDER BY updated LIMIT 8",
      )
      .all();
    await Promise.all(
      rows.map(async ({ id: key }) => {
        if (this.busy.has(key)) return;
        const current = this.store.run(key, true);
        if (current.status === "reconciling") {
          if ((current.reconcileAfter || 0) <= now()) {
            try {
              await this.sync(this.store.room(current.room), current.auth, {
                automatic: true,
              });
            } catch (e) {
              this.syncFailed(current.id, e);
            }
          }
          return;
        }
        this.busy.add(key);
        try {
          await this.step(this.store.run(key, true));
        } catch (e) {
          const run = this.store.run(key, true);
          if (e.stale || run.status !== "running") return;
          if (
            uncertainResponse(e) &&
            this.store
              .jobs(run.id)
              .some((j) =>
                ["dispatching", "allocating", "preparing", "running"].includes(
                  j.status,
                ),
              )
          ) {
            run.status = "reconciling";
            run.reconcileAttempts = 0;
            run.reconcileAfter = now() + 5000;
            run.error =
              "响应结果待确认，正在自动同步原生会话；请勿重复提交任务。";
            this.store.saveRun(run);
            this.store.message(
              run.room,
              "system",
              "recovery",
              run.error,
              { run: run.id, recoverable: true },
              `${run.id}:recovery:${run.version}`,
            );
            return;
          }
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
  requestSync(room, auth) {
    const active = this.store.active(room.id);
    if (!active)
      return { ok: true, notice: "房间历史已同步，当前没有未结束任务。" };
    if (this.busy.has(active.id))
      return { ok: true, notice: "后台正在处理当前任务，状态会自动更新。" };
    // Reply promptly; a slow native RPC must not time out the sync button too.
    void this.sync(room, auth).catch((e) => this.syncFailed(active.id, e));
    return {
      ok: true,
      notice: "已开始同步原生会话，结果会自动更新；不会重复提交任务。",
    };
  }
  syncFailed(key, error) {
    const run = this.store.run(key);
    if (error.stale) {
      if (run.syncState === "running") {
        run.syncState = "idle";
        run.syncNotice = "流程状态已改变，可再次同步确认。";
        this.store.saveRun(run);
      }
      return;
    }
    if (["done", "cancelled"].includes(run.status)) return;
    run.syncState = "failed";
    run.syncNotice = "同步暂未完成：" + error.message;
    if (run.status === "reconciling") run.status = "blocked";
    run.error = run.syncNotice;
    this.store.saveRun(run);
  }
  async sync(room, auth, { automatic = false } = {}) {
    const active = this.store.active(room.id);
    if (!active)
      return { ok: true, notice: "房间历史已同步，当前没有未结束任务。" };
    if (this.busy.has(active.id))
      return { ok: true, notice: "后台正在核对当前任务，状态会自动更新。" };
    this.busy.add(active.id);
    try {
      const run = this.store.run(active.id, true);
      const previousStatus = run.status;
      run.syncState = "running";
      run.syncNotice = "正在读取原生会话记录，不会重新发送任务。";
      this.store.saveRun(run);
      // Use the current read session, without renewing execution permission.
      const errors = [];
      let checkedJobs = 0;
      for (const job of this.store.jobs(run.id)) {
        if (
          !["running", "dispatching", "allocating", "preparing"].includes(
            job.status,
          )
        )
          continue;
        checkedJobs++;
        try {
          if (job.status === "preparing") {
            const ready = await this.prepareWorkspace(
              { ...run, auth },
              room,
              job,
              true,
            );
            if (!ready && run.cancelRequested)
              throw Object.assign(
                problem(409, "审查目录仍在准备，结束后可同步确认终止"),
                { pending: true },
              );
          } else if (job.status === "allocating") {
            const matches = [];
            let cursor = null;
            const seen = new Set();
            do {
              const page = await this.relay.rpc(
                auth,
                job.member.device,
                "thread/list",
                {
                  cwd: job.cwd,
                  limit: 30,
                  cursor,
                  sortKey: "created_at",
                },
              );
              matches.push(
                ...(page.data || []).filter((t) => t.cwd === job.cwd),
              );
              cursor = page.nextCursor || null;
              if (cursor && seen.has(cursor))
                throw problem(502, "会话同步游标未前进");
              seen.add(cursor);
              if (seen.size > 100)
                throw problem(409, "会话分配记录尚未核对完成");
            } while (cursor && matches.length < 2);
            if (matches.length !== 1)
              throw problem(
                409,
                "尚不能唯一确认创建的独立会话，请在原遥控台核对",
              );
            job.thread = matches[0].id;
            job.status = "new";
            this.store.saveJob(job);
            if (["develop", "fix-review"].includes(job.stage))
              run.developerThread = job.thread;
          } else if (run.cancelRequested) {
            await this.checkStopped(job, auth, false);
          } else {
            await this.advanceJob({ ...run, auth }, room, job, {
              readOnly: true,
            });
          }
        } catch (e) {
          errors.push({
            message: `${job.role}：${e.message}`,
            pending: uncertainResponse(e),
          });
        }
      }
      run.syncedAt = now();
      if (run.cancelRequested && !errors.length) {
        run.status = "cancelled";
        run.error = "";
        this.store.message(
          room.id,
          "system",
          "notice",
          "已确认原生任务结束，流程已终止。",
          {},
          `${run.id}:cancelled`,
        );
      } else if (errors.length) {
        run.error = errors.map((e) => e.message).join("；");
        if (automatic) run.reconcileAttempts = (run.reconcileAttempts || 0) + 1;
        if (
          automatic &&
          errors.every((e) => e.pending) &&
          run.reconcileAttempts < 3
        ) {
          run.status = "reconciling";
          run.reconcileAfter = now() + 5000 * run.reconcileAttempts;
        } else if (["running", "reconciling"].includes(run.status))
          run.status = "blocked";
      } else {
        if (checkedJobs) run.error = "";
        // A waiting-for-receipt flow can continue once confirmed, but a user
        // pause, blocked flow or human decision must never be auto-resumed.
        if (run.status === "reconciling") run.status = "running";
      }
      run.syncState = errors.length ? "failed" : "done";
      run.syncNotice =
        errors.length || run.error
          ? "同步完成，仍需处理：" + run.error
          : "已同步原生会话状态；不会重新发送任务，也不会自动继续已暂停的流程。";
      this.store.saveRun(run);
      if (previousStatus === "reconciling" && run.status !== "reconciling") {
        this.store.message(
          room.id,
          "system",
          "notice",
          errors.length
            ? "自动同步暂未确认结果，请点击同步任务状态继续核对：" + run.error
            : "已确认原生执行记录，继续当前流程；未重复提交任务。",
          { run: run.id },
        );
        if (errors.length) this.store.notify(run, run.syncNotice);
      }
      return { ok: true, notice: run.syncNotice };
    } finally {
      this.busy.delete(active.id);
    }
  }
  async checkStopped(job, auth, interrupt) {
    if (!job.thread) throw problem(409, "会话创建结果待确认，请先同步任务状态");
    const turns = await readTurns(this.relay, auth, job);
    if (job.status === "dispatching") {
      await recoverDispatch(this.relay, auth, job, turns);
      this.store.saveJob(job);
    }
    await syncQuestions(this.relay, auth, job, turns);
    this.store.saveJob(job);
    let turn = turns.find((t) => t.id === job.turn);
    if (!turn)
      throw problem(409, "尚不能确认原生任务是否结束，请先同步任务状态");
    if (turn.status === "inProgress" && interrupt) {
      let error;
      try {
        await this.relay.rpc(
          auth,
          job.member.device,
          "turn/interrupt",
          {
            threadId: job.thread,
            turnId: job.turn,
          },
          `${job.id}-cancel`,
        );
      } catch (e) {
        error = e;
      }
      turn = (await readTurns(this.relay, auth, job)).find(
        (t) => t.id === job.turn,
      );
      if (turn?.status === "inProgress" && error)
        throw problem(
          409,
          "停止指令结果待确认，请点击同步任务状态；不会重复执行停止指令",
        );
    }
    if (
      !turn ||
      !["completed", "interrupted", "failed", "cancelled"].includes(turn.status)
    )
      throw problem(409, "原生任务尚未确认结束，请稍后点击同步任务状态");
    job.status = "cancelled";
    job.pending = [];
    job.questions = [];
    this.store.saveJob(job);
  }
  async cancel(room, auth) {
    await this.relay.control(auth);
    const run = this.store.active(room.id);
    if (!run) return { ok: true };
    if (this.busy.has(run.id)) {
      // Invalidates the in-flight state transition; wait before interrupting.
      run.status = "paused";
      this.store.saveRun(run);
      return {
        ok: true,
        notice: "已暂停后续步骤，后台操作正在返回；请同步后再次终止任务。",
      };
    }
    this.busy.add(run.id);
    try {
      run.status = "paused";
      run.cancelRequested = true;
      this.store.saveRun(run);
      try {
        for (const job of this.store.jobs(run.id)) {
          if (["running", "dispatching"].includes(job.status))
            await this.checkStopped(job, auth, true);
          else if (["allocating", "preparing"].includes(job.status))
            throw problem(409, "会话创建结果待确认，请先同步任务状态");
        }
        run.status = "cancelled";
        run.error = "";
        this.store.message(
          room.id,
          "you",
          "notice",
          "已终止流程；历史报告、代码和 PR 保留。",
          {},
          `${run.id}:cancelled`,
        );
      } catch (e) {
        run.error = e.message;
      }
      this.store.saveRun(run);
      return { ok: true, notice: run.error || "已终止任务。" };
    } finally {
      this.busy.delete(run.id);
    }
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
      .find(
        (j) =>
          j.stage === stage &&
          j.round === run.round &&
          (stage !== "review-synthesis" ||
            (j.revision || 0) === (run.reviewRevision || 0)),
      );
    if (!job)
      job = this.store.createJob(run.id, role, stage, {
        round: run.round,
        revision: stage === "review-synthesis" ? run.reviewRevision || 0 : 0,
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
  async prepareWorkspace(run, room, job, readOnly = false) {
    let result;
    if (!job.workspaceCommand) {
      job.workspaceCommand = `${job.id}-workspace-async-${job.workspaceAttempt || 0}`;
      job.workspaceParams = {
        runId: job.workspaceAttempt
          ? `${job.id}-${job.workspaceAttempt}`
          : job.id,
        role: job.role === "agy" ? "agy-review" : "codex-review",
        sha: run.head,
        number: Number(run.pr.number),
      };
      job.status = "preparing";
      this.store.saveJob(job);
      this.store.message(
        run.room,
        "system",
        "preparation",
        `正在准备 ${job.role} 的独立审查目录；后台会自动继续，无需反复授权。`,
        { run: run.id, job: job.id },
        `${job.workspaceCommand}:preparing`,
      );
    } else {
      result = await this.relay.rpc(
        run.auth,
        job.member.device,
        "bridge/workspace/status",
        {
          cwd: job.member.cwd,
          operationId: job.workspaceCommand,
        },
      );
    }
    if (!result || ["not_found", "busy"].includes(result.state)) {
      if (readOnly)
        throw Object.assign(problem(409, "目录准备回执尚未确认，请稍后同步"), {
          pending: true,
        });
      result = await this.relay.workspace(
        run.auth,
        job.member,
        room.repo,
        job.workspaceParams,
        job.workspaceCommand,
      );
    }
    job.workspaceState = result.state;
    if (result.state === "ready") {
      if (
        !result.workspace?.cwd ||
        result.workspace.head !== job.workspaceParams.sha
      )
        throw problem(409, "准备的审查目录或提交不匹配，未创建会话");
      job.cwd = result.workspace.cwd;
      job.status = "new";
      job.workspaceRetryable = false;
      this.store.saveJob(job);
      return true;
    }
    this.store.saveJob(job);
    if (["failed", "interrupted"].includes(result.state)) {
      job.workspaceRetryable = true;
      this.store.saveJob(job);
      throw problem(
        409,
        result.error || "审查目录准备失败，请重试准备新的目录",
      );
    }
    if (!["queued", "preparing", "busy"].includes(result.state))
      throw problem(409, "目录准备状态未确认，请同步后继续");
    return false;
  }
  async advanceJob(run, room, job, { readOnly = false } = {}) {
    if (readOnly && ["new", "allocating"].includes(job.status)) return;
    const member = job.member;
    if (!job.cwd) {
      if (job.independent) {
        if (!(await this.prepareWorkspace(run, room, job, readOnly))) return;
      } else if (["develop", "revise", "fix-review"].includes(job.stage)) {
        // Reuse the member's original Codex conversation and directory. Keep
        // persisted bindings for already-dispatched legacy runs.
        if (!run.developerThread) {
          run.worktree = member.cwd;
          run.developerThread = member.thread;
          run.executionMode = "member-session";
          if (run.kind !== "develop") run.branch = run.pr?.head?.ref;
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
          // A missing report is a workflow problem, not a still-running native
          // command. Do not leave another room's session locked forever.
          if (
            (j.repairable || j.retryable) &&
            ["completed", "failed", "interrupted", "cancelled"].includes(
              j.nativeStatus,
            ) &&
            !j.questions?.length &&
            !j.pending?.length
          )
            return false;
          return (
            j.member?.device === member.device &&
            (j.thread === job.thread ||
              (!job.independent && !j.independent && j.cwd === job.cwd))
          );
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
      if (
        run.executionMode === "member-session" &&
        ["develop", "fix-review"].includes(job.stage) &&
        !job.repairCount
      ) {
        const git = await this.relay.rpc(
          run.auth,
          member.device,
          "bridge/workspace/read",
          { cwd: job.cwd },
        );
        if (!git.clean)
          throw problem(
            409,
            "Codex 原项目目录有未提交改动，请先处理后继续；不会覆盖或自动暂存",
          );
      }
      job.command = `${job.id}-turn-${job.repairCount || 0}`;
      job.prompt =
        `[QIZHAN_ATTEMPT:${job.command}]\n` +
        (job.repairPrompt || buildPrompt(run, job, room));
      job.status = "dispatching";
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
      const turns = await readTurns(this.relay, run.auth, job);
      await recoverDispatch(this.relay, run.auth, job, turns);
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
    const snapshot = { data: await readTurns(this.relay, run.auth, job) };
    let turn = snapshot.data.find((t) => t.id === job.turn);
    if (!turn)
      throw Object.assign(
        problem(409, "原生会话中暂未找到该轮执行，请检查设备后再次同步"),
        { pending: true },
      );
    await syncQuestions(this.relay, run.auth, job, snapshot.data || []);
    turn = snapshot.data?.find((t) => t.id === job.turn) || turn;
    job.nativeStatus = turn.status;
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
            [
              "running",
              "dispatching",
              "new",
              "allocating",
              "preparing",
            ].includes(j.status),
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
      run.reviewSummary = null;
      run.reviewPublication = null;
      run.reviewRevision = 0;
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
        throw problem(409, "开发目录仍有未提交改动，请完成提交后继续");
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
      const settled = await Promise.allSettled([
        this.ensureJob(run, room, "agy", "agy-review", { independent: true }),
        this.ensureJob(run, room, "codex", "codex-review", {
          independent: true,
        }),
      ]);
      // Keep the run lock until both native submissions have settled, even if
      // one times out. Otherwise sync/cancel could race the other submission.
      const failed = settled.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      const jobs = settled.map((result) => result.value);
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
      return this.move(run, "review-synthesis");
    }
    if (run.stage === "review-synthesis") {
      if (!(await this.currentPR(run, room))) return;
      const j = await this.ensureJob(run, room, "agy", "review-synthesis");
      if (!done(j)) return;
      run.reviewSummary = j.report;
      if (
        j.report.recommendation === "dispute" ||
        j.report.needsHuman ||
        j.report.disagreements.length
      )
        return this.ask(
          run,
          "review-dispute",
          "主持人认为审查意见仍有争议，请先裁决。争议解决前不会提供提交审查入口。",
          ["accept-agy", "accept-codex", "custom", "review-again", "finish"],
          { reviews: run.reviews, review: j.report, head: run.head },
        );
      run.stage = "human_review";
      return this.ask(
        run,
        "review",
        "主持人已合并并核对代码意见，未发现未解决争议。请审阅代码定位意见后选择下一步。",
        ["publish", "revise-review", "fix", "review-again", "finish"],
        { review: j.report, head: run.head },
      );
    }
    if (run.stage === "publish-review") {
      if (!(await this.currentPR(run, room))) return;
      const publication = run.reviewPublication;
      if (!publication || publication.head !== run.head)
        throw problem(409, "缺少当前提交的审查发布授权");
      const member = primary(room, "agy");
      const comments = await this.relay.forge(
        run.auth,
        member,
        room.repo,
        "review-comments",
        { number: Number(run.pr.number) },
      );
      if (!Array.isArray(comments))
        throw problem(409, "无法核对已发布的代码检视意见");
      for (let index = 0; index < publication.comments.length; index++) {
        const comment = publication.comments[index],
          marker = `${publication.decision}-${index}`;
        if (comments.some((c) => c.body?.includes(`<!-- qizhan:${marker} -->`)))
          continue;
        await this.relay.forge(
          run.auth,
          member,
          room.repo,
          "review-comment",
          {
            number: Number(run.pr.number),
            sha: publication.head,
            path: comment.path,
            line: comment.line,
            body: `${comment.severity} · ${comment.category} · ${comment.body}`,
            marker,
          },
          true,
          marker,
        );
        this.store.message(
          run.room,
          "agy",
          "notice",
          `已提交代码检视意见：${comment.path}:${comment.line}`,
          { run: run.id, path: comment.path, line: comment.line },
          marker,
        );
        return; // One external write per step; every retry checks the native marker.
      }
      run.status = "done";
      this.store.saveRun(run);
      const body = publication.comments.length
        ? `agy 已提交 ${publication.comments.length} 条合并后的代码检视意见。`
        : "主持人未发现需要提交的代码检视意见；未向 PR 讨论区发布报告。";
      this.store.message(run.room, "agy", "notice", body, { run: run.id });
      this.store.notify(run, body);
      return;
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
    if (
      choice === "publish" &&
      run.reviewSummary &&
      (run.reviewSummary.recommendation === "dispute" ||
        run.reviewSummary.needsHuman ||
        run.reviewSummary.disagreements?.length)
    )
      throw problem(409, "审查争议尚未解决，不能提交");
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
      if (choice === "finish") {
        run.status = "done";
      } else if (choice === "publish" && run.reviewSummary && !text.trim()) {
        run.reviewPublication = {
          decision: key,
          head: run.head,
          comments: run.reviewSummary.comments,
        };
        run.stage = "publish-review";
      } else if (["publish", "revise-review"].includes(choice)) {
        // Legacy decisions and new feedback must be synthesized before any
        // external comment. The user sees the concrete merged result again.
        run.reviewRevision = (run.reviewRevision || 0) + 1;
        run.reviewSummary = null;
        run.stage = "review-synthesis";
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
