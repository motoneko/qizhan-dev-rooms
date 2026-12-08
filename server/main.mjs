import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHmac,
  createHash,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { Store, problem, now } from "./store.mjs";
import { Relay, parseRepo } from "./relay.mjs";
import { Engine } from "./engine.mjs";
import { syncQuestions } from "./conversation.mjs";
import { buildPrompt } from "./prompts.mjs";
const root = resolve(fileURLToPath(new URL("../web/dist/", import.meta.url)));
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function signature(key, stamp, nonce, session, method, path, body) {
  return createHmac("sha256", key)
    .update(
      [
        stamp,
        nonce,
        session,
        method,
        path,
        createHash("sha256").update(body).digest("hex"),
      ].join("\n"),
    )
    .digest("hex");
}
const cookie = (raw, name) =>
  (raw || "")
    .split(";")
    .map((s) => s.trim().split("="))
    .find(([k]) => k === name)?.[1] || "";
const limited = (v, max, what) => {
  if (typeof v !== "string" || !v.trim() || v.length > max || v.includes("\0"))
    throw problem(400, `${what}为空或过长`);
  return v.trim();
};
export function createApp({
  store,
  relay,
  engine = new Engine(store, relay),
  key,
  origin,
  web = root,
}) {
  if (!key || key.length < 32) throw new Error("ROOMS_GATEWAY_KEY required");
  if (!origin || new URL(origin).origin !== origin)
    throw new Error("ROOMS_ORIGIN required");
  const nonces = new Map();
  async function member(auth, value) {
    const device = limited(value.device, 150, "设备"),
      thread = limited(value.thread, 200, "会话");
    const devices = await relay.devices(auth),
      d = devices.find((d) => d.device.id === device);
    if (!d?.online || !d.device.info?.ready)
      throw problem(409, "设备尚未在线就绪");
    const backend = d.device.info.provider === "agy" ? "agy" : "codex";
    if (!["agy", "codex"].includes(value.role) || value.role !== backend)
      throw problem(400, "主持人需要 agy 会话，执行人需要 Codex 会话");
    if (!d.device.info.capabilities?.includes("room-repository"))
      throw problem(409, "请更新该设备连接程序后再添加到协作房间");
    const r = await relay.rpc(auth, device, "thread/read", {
      threadId: thread,
    });
    return {
      id: randomUUID(),
      device,
      thread,
      backend,
      role: value.role,
      name: limited(value.name || r.thread?.name || backend, 100, "成员名称"),
      cwd: limited(r.thread?.cwd, 2000, "项目目录"),
    };
  }
  function publicJobs(run) {
    return store.jobs(run.id).map((j) => {
      const copy = { ...j };
      delete copy.prompt;
      delete copy.report;
      if (j.independent && run.stage === "reviews") copy.sealed = true;
      return copy;
    });
  }
  function detail(room) {
    const runs = store.runs(room.id),
      active = store.active(room.id);
    return {
      ...room,
      runs,
      active: active
        ? {
            ...store.publicRun(active),
            jobs: publicJobs(active),
            syncing:
              active.syncState === "running" && engine.busy.has(active.id),
            decisions: store.decisions(active.id),
          }
        : null,
    };
  }
  async function api(path, method, b, auth, url) {
    if (path === "/session" && method === "GET")
      return {
        control: await relay.request(auth, "/codex/api/session"),
        notifications: store.notificationList(),
      };
    if (path === "/rooms" && method === "GET")
      return store.rooms({
        archived:
          url.searchParams.get("archived") === "all"
            ? "all"
            : url.searchParams.get("archived") === "1",
        search: (url.searchParams.get("search") || "").slice(0, 100),
      });
    if (path === "/rooms" && method === "POST") {
      const name = limited(b.name, 100, "房间名称"),
        repo = parseRepo(b.repository);
      const members = [];
      for (const m of b.members || []) members.push(await member(auth, m));
      if (members.length > 10) throw problem(400, "每个房间最多十位成员");
      return detail(
        store.createRoom(name, {
          repo,
          members,
          requiredChecks: Array.isArray(b.requiredChecks)
            ? b.requiredChecks
                .map((c) => limited(c, 100, "检查名称"))
                .slice(0, 50)
            : [],
        }),
      );
    }
    if (path === "/notifications/read" && method === "POST") {
      store.db
        .prepare("UPDATE notifications SET seen=1 WHERE id=?")
        .run(limited(b.id, 100, "通知"));
      return { ok: true };
    }
    const m = path.match(/^\/rooms\/([a-f0-9-]+)(?:\/(.*))?$/);
    if (!m || !uuid.test(m[1])) throw problem(404, "接口不存在");
    const room = store.room(m[1]),
      action = m[2] || "";
    if (!action && method === "GET") return detail(room);
    if (action === "messages" && method === "GET") {
      const before = Number(url.searchParams.get("before") || 0),
        after = Number(url.searchParams.get("after") || 0);
      if (
        !Number.isSafeInteger(before) ||
        !Number.isSafeInteger(after) ||
        before < 0 ||
        after < 0
      )
        throw problem(400, "消息游标无效");
      return store.messages(room.id, { before, after });
    }
    if (action === "restore" && method === "POST")
      return detail(room.archived ? store.archiveRoom(room.id, false) : room);
    if (room.archived && method !== "GET")
      throw problem(409, "房间已删除，请先从回收站恢复");
    if (action === "rename" && method === "POST")
      return detail(
        store.renameRoom(room.id, limited(b.name, 100, "房间名称")),
      );
    if (action === "delete" && method === "POST")
      return detail(store.archiveRoom(room.id, true));
    if (action === "sync" && method === "POST")
      return engine.requestSync(room, auth);
    if (action === "members" && method === "POST") {
      if (store.active(room.id))
        throw problem(409, "结束当前流程后才能更换成员");
      if (b.remove)
        room.members = room.members.filter((m) => m.id !== b.remove);
      else {
        const m = await member(auth, b);
        if (room.members.length >= 10) throw problem(409, "成员数量已达上限");
        if (m.role !== "advisor" && room.members.some((x) => x.role === m.role))
          throw problem(409, "每个房间只能指定一位主持人和一位执行人");
        room.members.push(m);
      }
      if (store.active(room.id))
        throw problem(409, "房间已开始流程，不能更换成员");
      store.saveRoom(room);
      return detail(store.room(room.id));
    }
    if (action === "start" && method === "POST") {
      await relay.control(auth);
      if (
        !room.members.some((m) => m.role === "agy") ||
        !room.members.some((m) => m.role === "codex")
      )
        throw problem(409, "请先指定 agy 主持人和 Codex 执行人");
      const instruction = limited(b.text, 20000, "任务指令"),
        kind = b.kind;
      if (
        !["develop", "optix", "inference"].includes(kind) ||
        !Number.isSafeInteger(b.number) ||
        b.number < 1
      )
        throw problem(400, "请选择任务类型并填写 issue/PR 编号");
      const run = store.createRun(
        room.id,
        { kind, number: b.number, instruction, round: 0, humanGuidance: "" },
        auth,
      );
      store.message(room.id, "you", "message", instruction, {
        run: run.id,
        kind,
        number: b.number,
      });
      return store.publicRun(run);
    }
    if (action === "messages" && method === "POST") {
      await relay.control(auth);
      const text = limited(b.text, 20000, "消息");
      const run = store.active(room.id);
      if (!run) throw problem(409, "请先选择任务类型和 issue/PR 编号开始协作");
      const command = b.command || randomUUID();
      if (!uuid.test(command)) throw problem(400, "消息编号无效");
      const receiptKey = `message:${room.id}:${command}`;
      const receipt = store.db
        .prepare("SELECT result FROM receipts WHERE key=?")
        .get(receiptKey);
      if (receipt) return JSON.parse(receipt.result);
      const prior = store.db
        .prepare("SELECT body FROM messages WHERE dedupe=?")
        .get(receiptKey);
      if (prior && prior.body !== text)
        throw problem(409, "消息编号已用于其他内容");
      if (!prior) {
        store.message(
          room.id,
          "you",
          "message",
          text,
          { run: run.id },
          receiptKey,
        );
        run.humanGuidance = [run.humanGuidance, text]
          .filter(Boolean)
          .join("\n")
          .slice(-40000);
        store.saveRun(run);
      }
      const role = b.target === "codex" ? "codex" : "agy";
      const job = store
        .jobs(run.id)
        .filter(
          (j) => j.role === role && j.status === "running" && !j.independent,
        )
        .at(-1);
      let notice =
        "已记录，主持人会在后续阶段纳入你的要求。独立审查期间不向审查者传递其他成员的结果。";
      if (job?.turn) {
        await relay.rpc(
          auth,
          job.member.device,
          "turn/steer",
          {
            threadId: job.thread,
            expectedTurnId: job.turn,
            input: [{ type: "text", text: "用户补充指令：" + text }],
          },
          command,
        );
        notice = `已发送给 ${role} 当前正在执行的会话。`;
      }
      const result = { ok: true, notice };
      store.db
        .prepare("INSERT OR IGNORE INTO receipts VALUES(?,?,?)")
        .run(receiptKey, JSON.stringify(result), now());
      return result;
    }
    if (action === "retry-workspace" && method === "POST") {
      await relay.control(auth);
      const job = store.job(b.job),
        run = job && store.run(job.run);
      if (
        !job ||
        run.room !== room.id ||
        !job.workspaceRetryable ||
        job.thread ||
        !["blocked", "paused"].includes(run.status) ||
        run.cancelRequested
      )
        throw problem(409, "该作业不需要重试准备目录");
      if (engine.busy.has(run.id))
        throw problem(409, "任务正在同步，请稍后重试");
      job.workspaceAttempt = (job.workspaceAttempt || 0) + 1;
      delete job.workspaceCommand;
      delete job.workspaceParams;
      job.workspaceRetryable = false;
      job.status = "new";
      store.saveJob(job);
      run.status = "running";
      run.error = "";
      store.saveRun(run);
      store.authorizeRun(run.id, auth);
      return { ok: true };
    }
    if (["repair", "retry-job"].includes(action) && method === "POST") {
      await relay.control(auth);
      const job = store.job(b.job),
        run = job && store.run(job.run, true);
      if (
        !job ||
        run.room !== room.id ||
        !(action === "repair" ? job.repairable : job.retryable) ||
        !["blocked", "paused"].includes(run.status) ||
        run.cancelRequested
      )
        throw problem(409, "该作业当前不需要补交报告");
      if (engine.busy.has(run.id))
        throw problem(409, "任务正在同步，请稍后重试");
      const original = buildPrompt(run, job, room);
      const task = original.slice(original.indexOf("完成后在最终回答末尾"));
      job.repairPrompt = `[QIZHAN_JOB:${job.id}]\n上轮已经执行完成，但报告不符合约定。只根据现有证据补交结构化报告，不要再次修改、提交、推送或执行任务。阶段 ${job.stage}。原报告校验错误：${run.error}。\n${task}\n若你尚未完成，请设置 needsHuman:true 并说明；不要虚构结果。`;
      if (action === "retry-job")
        job.repairPrompt = `${original}\n上轮失败或中断。先核对已有修改、已提交的动作和当前状态，从断点继续，避免重复执行。`;
      job.retryable = false;
      job.status = "new";
      job.repairCount = (job.repairCount || 0) + 1;
      job.repairable = false;
      job.fresh = false;
      delete job.turn;
      store.saveJob(job);
      run.status = "running";
      run.error = "";
      store.saveRun(run);
      store.authorizeRun(run.id, auth);
      return { ok: true };
    }

    if (action === "control" && method === "POST") {
      const run = store.active(room.id);
      if (!run) throw problem(409, "没有进行中的流程");
      if (b.action === "pause") {
        run.status = "paused";
        store.saveRun(run);
        store.message(
          room.id,
          "you",
          "notice",
          "已暂停后续步骤；正在执行的原生任务可继续完成。",
        );
        return { ok: true };
      }
      if (b.action === "resume") {
        await relay.control(auth);
        if (run.status === "decision") throw problem(409, "请先处理决策卡片");
        if (run.cancelRequested)
          throw problem(409, "停止指令正在确认，请先同步任务状态");
        run.recovery = (run.recovery || 0) + 1;
        run.status = "running";
        run.error = "";
        store.authorizeRun(run.id, auth);
        store.saveRun(run);
        return { ok: true };
      }
      if (b.action === "cancel") return engine.cancel(room, auth);
      throw problem(400, "未知控制操作");
    }
    if (action === "decisions" && method === "POST")
      return engine.decision(
        room.id,
        b.id,
        Number(b.version),
        b.choice,
        b.text || "",
        auth,
      );
    if (action === "answer" && method === "POST") {
      await relay.control(auth);
      const job = store.job(b.job),
        run = job && store.run(job.run);
      if (!job || run.room !== room.id) throw problem(404, "作业不存在");
      if (b.requestId !== undefined) {
        const state = await relay.rpc(auth, job.member.device, "bridge/state");
        const pending = (state.pending || [])
          .filter((p) => p.params?.threadId === job.thread)
          .find((p) => JSON.stringify(p.id) === JSON.stringify(b.requestId));
        if (!pending) throw problem(409, "提问或审批已结束");
        await relay.rpc(
          auth,
          job.member.device,
          "bridge/respond",
          { requestId: pending.id, result: b.result },
          b.command || randomUUID(),
        );
      } else {
        const snapshot = await relay.rpc(
          auth,
          job.member.device,
          "thread/turns/list",
          {
            threadId: job.thread,
            limit: 30,
            sortDirection: "desc",
            itemsView: "summary",
          },
        );
        await syncQuestions(relay, auth, job, snapshot.data || []);
        store.saveJob(job);
        const q = (job.questions || []).find((q) => q.id === b.question);
        if (!q) throw problem(409, "提问已结束");
        const answers = q.questions.map((q, i) => ({
          question: q.title,
          answer: limited(b.answers?.[i], 16000, "回答"),
          questionItemId: JSON.stringify([
            "request_user_input_async",
            b.question,
            i,
          ]),
        }));
        const text =
          "<send_user_message_question_reply>\n" +
          JSON.stringify(answers) +
          "\n</send_user_message_question_reply>";
        const active = snapshot.data?.find((t) => t.status === "inProgress");
        const sent = await relay.rpc(
          auth,
          job.member.device,
          active ? "turn/steer" : "turn/start",
          {
            threadId: job.thread,
            ...(active ? { expectedTurnId: active.id } : {}),
            input: [{ type: "text", text }],
          },
          b.command || randomUUID(),
        );
        if (!active && sent.turn?.id) job.turn = sent.turn.id;
        job.answered = [...(job.answered || []), b.question];
        store.saveJob(job);
      }
      return { ok: true };
    }
    if (action.startsWith("jobs/") && method === "GET") {
      const key = action.slice(5),
        job = store.job(key);
      if (!job || store.run(job.run).room !== room.id)
        throw problem(404, "作业不存在");
      if (!job.thread || !job.turn) return { data: [] };
      return relay.rpc(auth, job.member.device, "thread/items/list", {
        threadId: job.thread,
        turnId: job.turn,
        limit: 20,
        sortDirection: "desc",
        cursor: url.searchParams.get("cursor") || null,
      });
    }
    throw problem(404, "接口不存在");
  }
  const handler = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    const json = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.url === "/healthz" && req.method === "GET")
        return json(200, { ok: true });
      let body = Buffer.alloc(0);
      for await (const chunk of req) {
        if (body.length + chunk.length > 262144) throw problem(413, "请求过大");
        body = Buffer.concat([body, chunk]);
      }
      const stamp = req.headers["x-room-time"],
        nonce = req.headers["x-room-nonce"],
        session = req.headers["x-room-session"],
        sig = req.headers["x-room-signature"];
      if (
        typeof stamp !== "string" ||
        Math.abs(Date.now() - Number(stamp)) > 30000 ||
        !/^\d{13}$/.test(stamp) ||
        typeof nonce !== "string" ||
        !uuid.test(nonce) ||
        !/^\w{64}$/.test(session || "") ||
        !/^\w{64}$/.test(sig || "")
      )
        throw problem(401, "请先登录栖站");
      const expected = signature(
        key,
        stamp,
        nonce,
        session,
        req.method,
        req.url,
        body,
      );
      if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected)))
        throw problem(401, "请求签名无效");
      for (const [n, t] of nonces) if (Date.now() - t > 60000) nonces.delete(n);
      if (nonces.has(nonce)) throw problem(409, "请求已处理");
      nonces.set(nonce, Date.now());
      if (nonces.size > 10000) throw problem(429, "请求过多");
      if (
        !["GET", "HEAD"].includes(req.method) &&
        req.headers.origin !== origin
      )
        throw problem(403, "请求来源不匹配");
      const url = new URL(req.url, "http://rooms.local");
      if (url.pathname.startsWith("/codex/api/rooms/")) {
        let b = {};
        if (body.length) {
          try {
            b = JSON.parse(body);
          } catch {
            throw problem(400, "请求 JSON 无效");
          }
        }
        const control = cookie(req.headers.cookie, "qizhan_control");
        if (control && !/^[A-Za-z0-9_-]{20,200}$/.test(control))
          throw problem(400, "控制凭证无效");
        return json(
          200,
          await api(
            url.pathname.slice("/codex/api/rooms".length),
            req.method,
            b,
            { session, control },
            url,
          ),
        );
      }
      if (req.method !== "GET" && req.method !== "HEAD")
        throw problem(405, "不支持的请求");
      const asset =
        url.pathname === "/rooms/"
          ? "index.html"
          : url.pathname.startsWith("/rooms/assets/")
            ? url.pathname.slice("/rooms/".length)
            : "";
      if (
        !asset ||
        (!/^assets\/[A-Za-z0-9_.-]+$/.test(asset) && asset !== "index.html")
      )
        throw problem(404, "页面不存在");
      const data = await readFile(join(web, asset));
      const ext = asset.split(".").at(-1),
        type =
          {
            html: "text/html",
            js: "text/javascript",
            css: "text/css",
            woff2: "font/woff2",
            woff: "font/woff",
            svg: "image/svg+xml",
          }[ext] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (e) {
      json(e.status || 500, {
        error: e.status ? e.message : "服务暂时不可用，请稍后重试",
      });
    }
  };
  return { handler, engine };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--healthcheck")) {
    fetch(`http://127.0.0.1:${process.env.PORT || 8096}/healthz`)
      .then((r) => process.exit(r.ok ? 0 : 1))
      .catch(() => process.exit(1));
  } else {
    const key = process.env.ROOMS_GATEWAY_KEY,
      origin = process.env.ROOMS_ORIGIN;
    if (
      !origin ||
      new URL(origin).origin !== origin ||
      !process.env.CODEX_GATEWAY_KEY ||
      process.env.CODEX_GATEWAY_KEY.length < 32
    )
      throw new Error("Valid ROOMS_ORIGIN and CODEX_GATEWAY_KEY are required");
    const store = new Store(process.env.ROOMS_DB || "/data/rooms.sqlite", key);
    const relay = new Relay({
      url: process.env.CODEX_RELAY_URL || "http://qizhan-codex-remote:8094",
      key: process.env.CODEX_GATEWAY_KEY,
      origin,
    });
    const { handler, engine } = createApp({ store, relay, key, origin });
    const server = http.createServer(handler);
    server.listen(
      Number(process.env.PORT || 8096),
      process.env.LISTEN || "0.0.0.0",
      () => {
        engine.start();
        console.log(
          "qizhan rooms ready; credentials and transcripts are not logged",
        );
      },
    );
    const stop = () => {
      engine.stop();
      server.close(() => {
        store.close();
        process.exit(0);
      });
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  }
}
