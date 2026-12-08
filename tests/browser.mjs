import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Store } from "../server/store.mjs";
import { Engine } from "../server/engine.mjs";
import { createApp, signature } from "../server/main.mjs";
import { FakeRelay } from "./fake-relay.mjs";
const key = "browser-fixture-secret-not-for-production",
  session = "a".repeat(64),
  store = new Store(":memory:", key),
  relay = new FakeRelay({ dispute: true }),
  engine = new Engine(store, relay);
let unlocked = false;
let nativeFirstStatus = "active";
const statusReads = [];
const catalogRequests = [];
relay.control = async () => {
  if (!unlocked)
    throw Object.assign(new Error("请先解锁远程控制"), { status: 403 });
  return { control: true };
};
relay.request = async () => ({ control: unlocked });
let origin, handler;
const server = http.createServer(async (req, res) => {
  try {
    const json = (data) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/test/login") {
      res.setHeader(
        "Set-Cookie",
        "fixture_session=yes; HttpOnly; SameSite=Strict; Path=/",
      );
      return json({ ok: true });
    }
    if (!(req.headers.cookie || "").includes("fixture_session=yes")) {
      if (req.url.startsWith("/codex/")) {
        res.writeHead(401);
        res.end("{}");
        return;
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end("<title>栖站</title><p>请登录</p>");
      return;
    }
    if (req.url === "/portal-api/navigation")
      return json([
        { id: "home", title: "首页", href: "/" },
        { id: "rooms", title: "协作房间", href: "/rooms/" },
        { id: "codex", title: "Codex 遥控台", href: "/codex/" },
      ]);
    if (req.url.startsWith("/portal-assets/")) {
      res.setHeader(
        "Content-Type",
        req.url.endsWith(".js") ? "text/javascript" : "text/css",
      );
      res.end(
        req.url.endsWith("theme.js")
          ? "document.documentElement.dataset.theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'"
          : "",
      );
      return;
    }
    if (req.url === "/codex/api/devices") return json(await relay.devices());
    if (req.url === "/codex/api/unlock") {
      unlocked = true;
      return json({ ok: true });
    }
    if (req.url === "/codex/api/lock") {
      unlocked = false;
      return json({ ok: true });
    }
    if (req.url === "/codex/api/rpc") {
      let raw = "";
      for await (const b of req) raw += b;
      const body = JSON.parse(raw),
        p = body.rpc.params || {},
        method = body.rpc.method;
      let result;
      if (method === "bridge/projects") {
        catalogRequests.push({ device: body.device, mode: p.mode });
        result = {
          snapshot: "catalog-" + p.mode,
          directories: [
            { path: "/work/project", count: 6 },
            ...(p.mode === "active"
              ? [{ path: "/work/closed", count: 1 }]
              : []),
          ],
        };
      } else if (method === "bridge/project/threads")
        result =
          p.cwd === "/work/closed"
            ? {
                data: [
                  {
                    id: "closed-session",
                    name: "未打开的历史会话",
                    status: { type: "notLoaded" },
                    cwd: p.cwd,
                  },
                ],
                nextCursor: null,
              }
            : {
                data: Array.from({ length: p.cursor ? 1 : 5 }, (_, i) => ({
                  id: body.device + "-session-" + (i + (p.cursor ? 5 : 0)),
                  name: body.device + " 项目会话 " + (i + (p.cursor ? 5 : 0)),
                  cwd: "/work/project",
                  status:
                    i === 0
                      ? { type: "active" }
                      : i === 1
                        ? "idle"
                        : i === 2
                          ? null
                          : i === 3
                            ? { type: "systemError" }
                            : { type: "idle" },
                })),
                nextCursor: p.cursor ? null : "more",
              };
      else if (method === "thread/read" && /-session-/.test(p.threadId)) {
        statusReads.push(p);
        const i = Number(p.threadId.split("-").at(-1));
        result = {
          thread: {
            id: p.threadId,
            status: {
              type:
                i % 5 === 0
                  ? nativeFirstStatus
                  : i === 2
                    ? "unknown"
                    : i === 3
                      ? "systemError"
                      : "idle",
            },
          },
        };
      } else result = await relay.rpc({}, body.device, method, p, body.command);
      return json({ result });
    }
    // Emulate the authenticated portal, without exposing a test route in production.
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const body = Buffer.concat(chunks),
      stamp = String(Date.now()),
      nonce = randomUUID();
    // Recreate a readable request because the gateway's body has been consumed.
    const { Readable } = await import("node:stream");
    const input = Readable.from(body.length ? [body] : []);
    Object.assign(input, {
      url: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        origin: req.headers.origin || origin,
        "x-room-time": stamp,
        "x-room-nonce": nonce,
        "x-room-session": session,
        "x-room-signature": signature(
          key,
          stamp,
          nonce,
          session,
          req.method,
          req.url,
          body,
        ),
      },
    });
    await handler(input, res);
  } catch (e) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: e.message }));
  }
});
await new Promise((r) => server.listen(0, "0.0.0.0", r));
origin = "http://127.0.0.1:" + server.address().port;
handler = createApp({ store, relay, engine, key, origin }).handler;
const tick = setInterval(() => void engine.tick(), 100);
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox"],
});
await mkdir("test-results", { recursive: true });
const errors = [];
try {
  const anon = await browser.newPage();
  await anon.goto(origin + "/rooms/");
  assert.equal(await anon.title(), "栖站");
  assert.equal(await anon.getByRole("navigation").count(), 0);
  assert.equal(
    (await anon.request.get(origin + "/codex/api/rooms/rooms")).status(),
    401,
  );
  await anon.close();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1050 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.request.get(origin + "/test/login");
  await page.goto(origin + "/rooms/");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await page.getByLabel("房间名称").fill("验收开发组");
  await page.getByLabel("仓库链接").fill("https://github.com/test/repo");
  await page
    .getByRole("button", { name: "创建房间", exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "成员", exact: true }).waitFor();
  await page.getByRole("button", { name: "同步任务状态", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "当前没有未结束任务" })
    .waitFor();
  await page.getByRole("button", { name: "房间管理", exact: true }).click();
  await page.getByLabel("新的房间名称").fill("重命名验收组");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page
    .locator(".room-heading strong")
    .filter({ hasText: "重命名验收组" })
    .waitFor();
  await page.getByLabel("搜索房间").fill("没有匹配的名字");
  await page.getByText("没有匹配的房间。", { exact: true }).waitFor();
  await page.getByLabel("搜索房间").fill("验收");
  await page
    .locator(".room-list")
    .getByRole("button", { name: "重命名验收组", exact: true })
    .waitFor();
  await page.getByLabel("搜索房间").fill("");
  const beforeDelete = store.rooms()[0].id;
  await page.getByRole("button", { name: "房间管理", exact: true }).click();
  await page.getByRole("button", { name: "删除房间", exact: true }).click();
  await page
    .getByRole("button", { name: "确认移到回收站", exact: true })
    .click();
  await page
    .getByText("此房间在回收站中，历史仍可查看。打开「房间管理」即可恢复。", {
      exact: true,
    })
    .waitFor();
  assert.equal(store.rooms().length, 0);
  assert.equal(await page.getByLabel("发给协作房间的指令").count(), 0);
  await page.getByRole("button", { name: "房间管理", exact: true }).click();
  await page.getByRole("button", { name: "恢复房间", exact: true }).click();
  await page.getByRole("button", { name: "成员", exact: true }).waitFor();
  assert.equal(store.rooms()[0].id, beforeDelete);
  await page.getByRole("button", { name: "成员", exact: true }).click();
  await page.locator("summary").filter({ hasText: "/work/project" }).waitFor();
  assert.deepEqual(catalogRequests.at(-1), { device: "agy", mode: "loaded" });
  assert.equal(
    await page.locator("summary").filter({ hasText: "/work/closed" }).count(),
    0,
  );
  await page.getByLabel("会话范围").click();
  await page.getByRole("option", { name: "近 30 天会话", exact: true }).click();
  await page.locator("summary").filter({ hasText: "/work/closed" }).click();
  await page
    .getByRole("button", { name: /未打开的历史会话.*未打开/ })
    .waitFor();
  assert.deepEqual(catalogRequests.at(-1), { device: "agy", mode: "active" });
  await page.getByLabel("会话范围").click();
  await page.getByRole("option", { name: "当前已打开", exact: true }).click();
  await page
    .locator("summary")
    .filter({ hasText: "/work/closed" })
    .waitFor({ state: "detached" });
  assert.equal(
    await page
      .getByRole("button", { name: /未打开的历史会话.*未打开/ })
      .count(),
    0,
  );
  await page.locator("summary").filter({ hasText: "/work/project" }).click();
  await page
    .getByRole("button", { name: /^agy 项目会话 0\s*运行中$/ })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: /agy 项目会话/ }).count(),
    5,
  );
  for (const [i, label] of [
    [0, "运行中"],
    [1, "空闲"],
    [2, "状态未上报"],
    [3, "异常"],
  ]) {
    const row = page.getByRole("button", {
      name: new RegExp(`^agy 项目会话 ${i}\\s*${label}$`),
    });
    assert.equal(await row.locator(".session-status").innerText(), label);
  }
  nativeFirstStatus = "idle";
  await page.getByRole("button", { name: /^agy 项目会话 0\s*空闲$/ }).waitFor();
  assert(statusReads.length > 0);
  assert(statusReads.every((p) => p.includeTurns === false));
  nativeFirstStatus = "active";
  await page
    .getByRole("button", { name: /^agy 项目会话 0\s*运行中$/ })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: /agy 项目会话/ }).count(),
    5,
  );
  await page.getByRole("button", { name: "更多会话" }).click();
  await page
    .getByRole("button", { name: /^agy 项目会话 5\s*运行中$/ })
    .waitFor();
  await page.getByRole("button", { name: /^agy 项目会话 0\s*运行中$/ }).click();
  await page.getByRole("button", { name: "成员", exact: true }).click();
  await page.getByLabel("成员职责").click();
  await page.getByText("Codex 执行人", { exact: true }).click();
  await page.locator("summary").filter({ hasText: "/work/project" }).click();
  await page
    .getByRole("button", { name: /^codex 项目会话 0\s*运行中$/ })
    .click();
  assert.deepEqual(catalogRequests.at(-1), { device: "codex", mode: "loaded" });
  const room = store.rooms()[0];
  let r;
  assert.equal(
    store.room(room.id).members.find((m) => m.role === "codex").device,
    "codex",
  );
  await page.getByRole("button", { name: "解锁控制", exact: true }).click();
  await page.getByLabel("动态验证码").fill("123456");
  await page.getByRole("button", { name: "解锁远程控制", exact: true }).click();
  await page.getByLabel("Issue 或 PR 编号").fill("1");
  await page
    .getByLabel("发给协作房间的指令")
    .fill("实现测试 issue，并独立双审");
  await page.getByRole("button", { name: "开始协作", exact: true }).click();
  await page
    .getByRole("button", { name: "按我的裁决复审" })
    .waitFor({ timeout: 30000 });
  assert.equal(relay.pr.draft, true);
  assert.equal(relay.comments.length, 0);
  await page.screenshot({
    path: "test-results/rooms-dispute.png",
    fullPage: true,
  });
  await page.getByLabel("裁决说明 / 补充要求").fill("按照两份报告证据复核");
  relay.dispute = false;
  await page.getByRole("button", { name: "按我的裁决复审" }).click();
  await page
    .getByRole("button", { name: "开始协作", exact: true })
    .waitFor({ timeout: 30000 });
  assert.equal(relay.pr.draft, false);
  for (const kind of ["optix", "inference"]) {
    relay.reviewDispute = kind === "optix";
    r = await page.request.post(
      origin + `/codex/api/rooms/rooms/${room.id}/start`,
      { data: { kind, number: 9, text: "review PR #9" } },
    );
    assert.equal(r.status(), 200);
    if (kind === "optix") {
      await page
        .getByRole("button", { name: "按 Codex 意见复审", exact: true })
        .waitFor({ timeout: 30000 });
      assert.equal(
        await page
          .getByRole("button", { name: "提交审查", exact: true })
          .count(),
        0,
      );
      assert.equal(relay.comments.length, 0);
      await page
        .getByLabel("裁决说明 / 补充要求")
        .fill("只保留已经确认的非阻塞影响，不把可能性当事实");
      relay.reviewDispute = false;
      await page
        .getByRole("button", { name: "按 Codex 意见复审", exact: true })
        .click();
    }
    await page
      .getByRole("button", { name: "提交审查", exact: true })
      .waitFor({ timeout: 30000 });
    assert.equal(relay.comments.length, kind === "optix" ? 0 : 1);
    if (kind === "optix") {
      assert.ok((await page.locator(".review-comment-preview").count()) > 0);
      assert.equal(relay.comments.length, 0);
      await page.getByRole("button", { name: "提交审查", exact: true }).click();
    } else
      await page.getByRole("button", { name: "结束任务", exact: true }).click();
    await page
      .getByRole("button", { name: "开始协作", exact: true })
      .waitFor({ timeout: 30000 });
  }
  // Reproduce stale room state after a native task was already interrupted.
  const stale = store.createRun(
    room.id,
    { kind: "develop", number: 1, round: 0 },
    { session: "s".repeat(64) },
  );
  stale.status = "paused";
  store.saveRun(stale);
  const member = store.room(room.id).members.find((m) => m.role === "agy");
  const staleJob = store.createJob(stale.id, "agy", "plan", {
    member,
    thread: member.thread,
    turn: "already-interrupted",
    cwd: member.cwd,
  });
  staleJob.status = "running";
  store.saveJob(staleJob);
  relay.threads.get(member.thread).turns.push({
    id: "already-interrupted",
    status: "interrupted",
    items: [],
  });
  await page.getByRole("button", { name: "终止任务", exact: true }).waitFor();
  await page.getByRole("button", { name: "同步任务状态", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "同步完成，仍需处理" })
    .waitFor();
  await page.getByRole("button", { name: "终止任务", exact: true }).click();
  await page.getByRole("button", { name: "开始协作", exact: true }).waitFor();
  assert.equal(store.run(stale.id).status, "cancelled");
  assert.equal(
    relay.calls.filter((c) => c.method === "turn/interrupt").length,
    0,
  );
  const originalCodex = store
    .room(room.id)
    .members.find((m) => m.role === "codex").thread;
  const dev = store.db
    .prepare("SELECT data FROM jobs WHERE stage='develop'")
    .all()
    .map((j) => JSON.parse(j.data));
  assert(dev.length > 0 && dev.every((j) => j.thread === originalCodex));
  assert.equal(relay.comments.length, 1);
  assert.ok((await page.getByRole("button", { name: /查看过程/ }).count()) > 0);
  await page.getByRole("button", { name: "全屏", exact: true }).click();
  assert.equal(
    await page.getByRole("navigation", { name: "全站导航" }).isVisible(),
    true,
  );
  await page.getByRole("button", { name: "退出全屏", exact: true }).click();
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
    serviceWorkers: "block",
  });
  const phone = await mobile.newPage();
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.request.get(origin + "/test/login");
  await phone.goto(origin + "/rooms/");
  await phone.getByRole("button", { name: "成员", exact: true }).waitFor();
  assert.equal(
    await phone.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    true,
  );
  assert.equal(
    await phone.evaluate(() => document.documentElement.dataset.theme),
    "dark",
  );
  assert.equal(
    await phone.getByRole("navigation", { name: "全站导航" }).isVisible(),
    true,
  );
  await phone.screenshot({
    path: "test-results/rooms-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  console.log(
    "Browser: room CRUD/search/recycle, read-only sync/stale cancel, original Codex execution, lazy picker, unlock, dispute/review, explicit publish, fullscreen, privacy and mobile passed",
  );
} finally {
  clearInterval(tick);
  engine.stop();
  await browser.close();
  await new Promise((r) => server.close(r));
  store.close();
}
