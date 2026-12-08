import { createHmac, randomUUID, createHash } from "node:crypto";
import { problem } from "./store.mjs";
export const uncertainResponse = (error) =>
  Boolean(
    error?.pending ||
      [502, 503, 504].includes(error?.status) ||
      /响应超时|连接.*(?:中断|断开)|已提交过|正在处理中/.test(
        error?.message || "",
      ),
  );
export class Relay {
  constructor({ url, key, origin, fetchImpl = fetch }) {
    const u = new URL(url);
    if (
      u.username ||
      u.password ||
      u.pathname !== "/" ||
      !["http:", "https:"].includes(u.protocol)
    )
      throw new Error("invalid relay URL");
    this.url = u.origin;
    this.key = key;
    this.origin = origin;
    this.fetch = fetchImpl;
    this.tab = "qizhan-dev-rooms-worker";
  }
  async request(auth, path, body) {
    const method = body === undefined ? "GET" : "POST",
      stamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", this.key)
      .update(`${stamp}\n${auth.session}\n${method}\n${path}`)
      .digest("hex");
    let response;
    try {
      response = await this.fetch(this.url + path, {
        method,
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Origin: this.origin,
          "X-Qizhan-Time": stamp,
          "X-Qizhan-Session": auth.session,
          "X-Qizhan-Signature": signature,
          ...(auth.control ? { Cookie: "qizhan_control=" + auth.control } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(50000),
      });
    } catch {
      throw problem(502, "设备连接暂时中断；会先核对结果再继续，不重复提交");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw problem(502, "遥控服务返回无效响应");
    }
    if (!response.ok)
      throw problem(response.status, data.error || "遥控服务请求失败");
    return data;
  }
  devices(auth) {
    return this.request(auth, "/codex/api/devices");
  }
  async control(auth) {
    const s = await this.request(auth, "/codex/api/session");
    if (!s.control) throw problem(403, "请先解锁远程控制，或重新授权这个房间");
    return s;
  }
  async rpc(auth, device, method, params = {}, command = randomUUID()) {
    const request = { device, command, tab: this.tab, rpc: { method, params } };
    let data = await this.request(auth, "/codex/api/rpc", request);
    if (
      data.error?.message === "会话不在本机允许的项目范围内" &&
      params.threadId
    ) {
      // agy's in-memory session catalog is empty after adapter reconnect.
      // Refresh metadata, then ask the agent to re-check its original scope.
      await this.request(auth, "/codex/api/rpc", {
        device,
        command: randomUUID(),
        tab: this.tab,
        rpc: { method: "thread/list", params: { limit: 30 } },
      });
      data = await this.request(auth, "/codex/api/rpc", request);
    }
    if (data.error) throw problem(409, data.error.message);
    return data.result || {};
  }
  forge(auth, member, repo, action, params = {}, write = false, command) {
    return this.rpc(
      auth,
      member.device,
      write ? "bridge/repo/write" : "bridge/repo/read",
      {
        cwd: member.cwd,
        provider: repo.provider,
        owner: repo.owner,
        repo: repo.name,
        action,
        ...params,
      },
      command,
    );
  }
  workspace(auth, member, repo, params, command) {
    return this.rpc(
      auth,
      member.device,
      "bridge/workspace/start",
      {
        cwd: member.cwd,
        provider: repo.provider,
        owner: repo.owner,
        repo: repo.name,
        ...params,
      },
      command,
    );
  }
}
export function parseRepo(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw problem(400, "请填写 GitHub 或 GitCode 仓库链接");
  }
  const host = u.hostname.toLowerCase(),
    parts = u.pathname.split("/").filter(Boolean);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !["github.com", "gitcode.com"].includes(host) ||
    parts.length < 2 ||
    parts.slice(0, 2).some((v) => !/^\w[\w.-]{0,150}$/.test(v))
  )
    throw problem(400, "仅支持 GitHub 和 GitCode 的 HTTPS 仓库链接");
  return {
    provider: host === "github.com" ? "github" : "gitcode",
    owner: parts[0],
    name: parts[1].replace(/\.git$/, ""),
    url: `https://${host}/${parts[0]}/${parts[1].replace(/\.git$/, "")}`,
  };
}
export function headOf(pr) {
  const sha = pr?.head?.sha;
  if (!/^[a-f0-9]{40,64}$/i.test(sha || ""))
    throw problem(409, "PR 未提供有效的 head SHA");
  return sha;
}
export function checkVerdict(provider, data, sha, required = []) {
  if (provider === "gitcode") {
    if (data.sha !== sha || headOf(data.pr) !== sha)
      return { state: "changed", checks: [] };
    const latest = new Map();
    for (const run of data.workflowRuns || [])
      if (run.head_sha === sha) {
        const key = `${run.workflow_id}:${run.event}`;
        if (
          !latest.has(key) ||
          Number(run.start_time) > Number(latest.get(key).start_time)
        )
          latest.set(key, run);
      }
    const checks = [...latest.values()].map((r) => ({
      name: r.workflow_name,
      event: r.event,
      state:
        r.status === "COMPLETED"
          ? "success"
          : ["FAILED", "CANCELED"].includes(r.status)
            ? "failure"
            : "pending",
    }));
    if (data.complete !== true) return { state: "unknown", checks };
    if (
      !checks.length ||
      required.some((n) => !checks.some((c) => c.name === n))
    )
      return { state: "pending", checks };
    return {
      state: checks.some((c) => c.state === "failure")
        ? "failure"
        : checks.every((c) => c.state === "success")
          ? "success"
          : "pending",
      checks,
    };
  }
  if (data.sha !== sha) return { state: "changed", checks: [] };
  const runs = data.checkRuns?.check_runs || [],
    statuses = data.statuses?.statuses || [],
    checks = [
      ...runs.map((r) => ({
        name: r.name,
        state: r.status === "completed" ? r.conclusion : "pending",
      })),
      ...statuses.map((r) => ({ name: r.context, state: r.state })),
    ];
  if (data.workflowRuns) {
    const rows = data.workflowRuns.workflow_runs || [];
    if (data.workflowRuns.total_count > rows.length)
      return { state: "unknown", checks };
    const latest = new Map();
    for (const r of rows)
      if (r.head_sha === sha) {
        const key = `${r.workflow_id}:${r.event}`;
        if (!latest.has(key) || Number(r.id) > Number(latest.get(key).id))
          latest.set(key, r);
      }
    for (const r of latest.values())
      checks.push({
        name: r.name,
        event: r.event,
        state: r.status === "completed" ? r.conclusion : "pending",
      });
  }
  if (
    data.checkRuns?.total_count > runs.length ||
    data.statuses?.total_count > statuses.length
  )
    return { state: "unknown", checks };
  if (
    !checks.length ||
    required.some((name) => !checks.some((c) => c.name === name))
  )
    return { state: "pending", checks };
  if (
    checks.some((c) =>
      [
        "failure",
        "failed",
        "error",
        "cancelled",
        "timed_out",
        "action_required",
      ].includes(c.state),
    )
  )
    return { state: "failure", checks };
  return {
    state: checks.every((c) => c.state === "success") ? "success" : "pending",
    checks,
  };
}
