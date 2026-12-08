import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  Card,
  Title,
  Input,
  Select,
  Tag,
  Modal,
  Avatar,
} from "animal-island-ui";
import {
  PlusIcon,
  SendIcon,
  UsersIcon,
  MenuIcon,
  MaximizeIcon,
  MinimizeIcon,
  LockIcon,
  RefreshIcon,
  ChatIcon,
  SettingsIcon,
  ArrowRightIcon,
} from "naive-icons";
import "animal-island-ui/style";
import "./style.css";
import { api, request, native, Obj } from "./api";
import { Markdown } from "./markdown";
const labels: Obj = {
  running: "进行中",
  blocked: "需要处理",
  decision: "等你决定",
  paused: "已暂停",
  done: "已完成",
  cancelled: "已终止",
  develop: "Issue 开发",
  optix: "Optix PR 审查",
  inference: "inference 影响审查",
  inspect: "核对来源",
  plan: "分析方案",
  draft: "建立 Draft PR",
  reviews: "独立双审",
  synthesize: "汇总审查",
  consent: "确认共识",
  revise: "修改问题",
  ci: "等待检查",
  ready: "取消 Draft",
  notify: "主持人通知",
  first_review: "首次审查",
  confirm: "复核结论",
  human_review: "等你审阅",
  "fix-review": "修改 PR",
};
const choiceLabels: Obj = {
  continue: "按此继续",
  "revise-plan": "调整方案",
  "accept-agy": "按 agy 意见复审",
  "accept-codex": "按 Codex 意见复审",
  custom: "按我的裁决复审",
  "review-again": "重新审查",
  finish: "结束任务",
  publish: "发布检视意见",
  fix: "交给 Codex 修改",
};
const categoryLabels: Obj = {
  non_optix_change: "非 Optix 功能变化",
  leader_load: "leader 额外负担",
  other_blocker: "其他阻塞性影响",
  inference_blocker: "inference 阻塞性影响",
  correctness: "正确性",
  regression: "回归",
  security: "安全",
  maintainability: "可维护性",
};
const roleName = (r: string) =>
  ({
    you: "你",
    system: "协作记录",
    agy: "agy · 主持人",
    codex: "Codex · 执行人",
    claude: "Claude · 顾问",
  })[r] || r;
function Report({ report }: { report: Obj }) {
  return (
    <div className="report">
      <Markdown text={report.summary || ""} />
      {report.categories?.map((c: Obj) => (
        <div className="report-category" key={c.category}>
          <Tag
            color={
              c.status === "clear"
                ? "app-green"
                : c.status === "issue"
                  ? "app-orange"
                  : "app-yellow"
            }
          >
            {categoryLabels[c.category] || c.category} ·{" "}
            {c.status === "clear"
              ? "未发现"
              : c.status === "issue"
                ? "发现问题"
                : "待确认"}
          </Tag>
          <Markdown text={c.evidence || ""} />
        </div>
      ))}
      {report.findings?.map((f: Obj) => (
        <details key={f.id} className="finding">
          <summary>
            {f.severity} · {f.file || f.category}
            {f.line ? `:${f.line}` : ""} · {f.reason}
          </summary>
          <Markdown
            text={`**证据**\n\n${f.evidence}\n\n**建议**\n\n${f.suggestion || "暂无"}`}
          />
        </details>
      ))}
      {report.plan && (
        <details>
          <summary>实施方案</summary>
          <Markdown text={report.plan} />
        </details>
      )}
      {report.resolutions && (
        <details>
          <summary>逐项汇总</summary>
          <pre>{JSON.stringify(report.resolutions, null, 2)}</pre>
        </details>
      )}
      {report.disagreements?.length > 0 && (
        <details open>
          <summary>分歧</summary>
          <pre>{JSON.stringify(report.disagreements, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
function SessionStatus({ value }: { value: unknown }) {
  const type = typeof value === "string" ? value : (value as Obj)?.type;
  const state: Obj = {
    active: { label: "运行中", color: "app-green" },
    idle: { label: "空闲", color: "app-blue" },
    notLoaded: { label: "未打开", color: "default" },
    systemError: { label: "异常", color: "app-orange" },
  };
  const current = state[type] || { label: "状态未上报", color: "default" };
  return (
    <Tag color={current.color} className="session-status">
      {current.label}
    </Tag>
  );
}
function reviewDraft(decision: Obj): string {
  if (!decision.data.choices.includes("publish")) return "";
  const reports = decision.data.reviews || {};
  return (
    `审查提交：${decision.data.head || ""}\n\n` +
    Object.entries(reports)
      .map(([role, value]) => {
        const report = value as Obj;
        return (
          `### ${role} 审查\n\n${report.summary || ""}\n\n` +
          (report.categories || [])
            .map(
              (c: Obj) =>
                `- **${categoryLabels[c.category] || c.category}**：${c.status === "clear" ? "未发现阻塞" : c.status === "issue" ? "发现问题" : "仍需确认"}。${c.evidence}`,
            )
            .join("\n") +
          "\n\n" +
          (report.findings || [])
            .map(
              (f: Obj) =>
                `- ${f.severity} · ${f.file || ""}:${f.line || ""} — ${f.reason}\n  证据：${f.evidence}\n  建议：${f.suggestion || ""}`,
            )
            .join("\n")
        );
      })
      .join("\n\n")
  );
}
function Decision({
  decision,
  onChoose,
}: {
  decision: Obj;
  onChoose: (choice: string, text: string) => Promise<void>;
}) {
  const [text, setText] = useState(() => reviewDraft(decision)),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const choose = async (choice: string) => {
    setBusy(true);
    setError("");
    try {
      await onChoose(choice, text);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="decision-card">
      <Tag color="app-yellow">需要你的决定</Tag>
      <p>{decision.data.body}</p>
      <label>
        裁决说明 / 要公开发布的检视意见
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          placeholder="你可以修改结论、补充要求；发布时这里就是完整评论正文。"
        />
      </label>
      {decision.data.choices.includes("publish") && (
        <p className="muted">
          点击“发布检视意见”将以上完整正文以你的 Git 账号发布到当前 PR。
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        {decision.data.choices.map((choice: string) => (
          <Button
            key={choice}
            loading={busy}
            disabled={
              busy ||
              ((choice === "publish" || choice === "custom") && !text.trim())
            }
            onClick={() => void choose(choice)}
          >
            {choiceLabels[choice] || choice}
          </Button>
        ))}
      </div>
    </Card>
  );
}

function JobTrace({ job, room }: { job: Obj; room: string }) {
  const [open, setOpen] = useState(false),
    [rows, setRows] = useState<Obj[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState("");
  async function load(more = false) {
    try {
      const r = await api(
        `/rooms/${room}/jobs/${job.id}${more && cursor ? "?cursor=" + encodeURIComponent(cursor) : ""}`,
      );
      setRows((old) => (more ? [...old, ...r.data] : r.data));
      setCursor(r.nextCursor || null);
    } catch (e: any) {
      setError(e.message);
    }
  }
  useEffect(() => {
    if (!open || job.status !== "running") return;
    const timer = setInterval(() => void load(), 3500);
    return () => clearInterval(timer);
  }, [open, job.status]);
  return (
    <div className="job-trace">
      <Button
        size="small"
        type="text"
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
      >
        {open ? "收起过程" : "查看过程"} · {labels[job.stage] || job.stage}
      </Button>
      {open && (
        <div>
          {error && <p className="error">{error}</p>}
          {rows.map((row: Obj) => {
            const i = row.item || row;
            return (
              <details key={i.id}>
                <summary>
                  {i.type === "commandExecution" ? "命令执行" : i.type}{" "}
                  {i.command || i.tool || ""}
                </summary>
                {i.type === "agentMessage" ? (
                  <Markdown text={i.text || ""} />
                ) : (
                  <pre>{i.aggregatedOutput || JSON.stringify(i, null, 2)}</pre>
                )}
              </details>
            );
          })}
          {cursor && (
            <Button size="small" onClick={() => void load(true)}>
              加载更多过程
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
function Questions({
  job,
  room,
  onUpdate,
}: {
  job: Obj;
  room: string;
  onUpdate: () => void;
}) {
  const [answers, setAnswers] = useState<Obj>({}),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(body: Obj) {
    setBusy(true);
    setError("");
    try {
      await api(`/rooms/${room}/answer`, {
        job: job.id,
        command: crypto.randomUUID(),
        ...body,
      });
      onUpdate();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {(job.pending || []).map((p: Obj) => (
        <Card key={JSON.stringify(p.id)} className="question-card">
          <strong>{job.role} 需要你处理</strong>
          <p>{p.params?.reason || p.params?.message || ""}</p>
          {p.method === "item/tool/requestUserInput" ? (
            <>
              {p.params.questions.map((q: Obj) => (
                <label key={q.id}>
                  {q.question}
                  <div className="actions">
                    {q.options?.map((o: Obj) => (
                      <Button
                        size="small"
                        key={o.label}
                        onClick={() =>
                          setAnswers((a) => ({ ...a, [q.id]: o.label }))
                        }
                      >
                        {o.label}
                      </Button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    value={answers[q.id] || ""}
                    onChange={(e) =>
                      setAnswers((a) => ({ ...a, [q.id]: e.target.value }))
                    }
                  />
                </label>
              ))}
              <Button
                disabled={
                  busy ||
                  p.params.questions.some((q: Obj) => !answers[q.id]?.trim())
                }
                onClick={() =>
                  void submit({
                    requestId: p.id,
                    result: {
                      answers: Object.fromEntries(
                        p.params.questions.map((q: Obj) => [
                          q.id,
                          { answers: [answers[q.id]] },
                        ]),
                      ),
                    },
                  })
                }
              >
                提交回答
              </Button>
            </>
          ) : (
            <>
              <details>
                <summary>请求详情</summary>
                <pre>{JSON.stringify(p.params, null, 2)}</pre>
              </details>
              {[
                "item/commandExecution/requestApproval",
                "item/fileChange/requestApproval",
              ].includes(p.method) ? (
                <div className="actions">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void submit({
                        requestId: p.id,
                        result: { decision: "accept" },
                      })
                    }
                  >
                    仅批准本次
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void submit({
                        requestId: p.id,
                        result: { decision: "decline" },
                      })
                    }
                  >
                    拒绝
                  </Button>
                </div>
              ) : (
                <p>此权限请求请在原遥控台核对具体授权范围后处理。</p>
              )}
            </>
          )}
        </Card>
      ))}
      {(job.questions || [])
        .filter((q: Obj) => !job.answered?.includes(q.id))
        .map((q: Obj) => (
          <Card key={q.id} className="question-card">
            <strong>{job.role} 的提问</strong>
            {q.questions.map((question: Obj, i: number) => (
              <label key={i}>
                {question.title}
                <div className="actions">
                  {question.options?.map((v: string) => (
                    <Button
                      key={v}
                      size="small"
                      onClick={() =>
                        setAnswers((a) => ({ ...a, [q.id + ":" + i]: v }))
                      }
                    >
                      {v}
                    </Button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={answers[q.id + ":" + i] || ""}
                  onChange={(e) =>
                    setAnswers((a) => ({
                      ...a,
                      [q.id + ":" + i]: e.target.value,
                    }))
                  }
                />
              </label>
            ))}
            <Button
              disabled={
                busy ||
                q.questions.some(
                  (_: Obj, i: number) => !answers[q.id + ":" + i]?.trim(),
                )
              }
              onClick={() =>
                void submit({
                  question: q.id,
                  answers: q.questions.map(
                    (_: Obj, i: number) => answers[q.id + ":" + i],
                  ),
                })
              }
            >
              提交回答
            </Button>
          </Card>
        ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
function App() {
  const [nav, setNav] = useState<Obj[]>([]),
    [rooms, setRooms] = useState<Obj[]>([]),
    [room, setRoom] = useState<Obj | null>(null),
    [messages, setMessages] = useState<Obj[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState(""),
    [kind, setKind] = useState("develop"),
    [number, setNumber] = useState(""),
    [control, setControl] = useState(false),
    [unlock, setUnlock] = useState(false),
    [code, setCode] = useState(""),
    [create, setCreate] = useState(false),
    [newName, setNewName] = useState(""),
    [repo, setRepo] = useState(""),
    [invite, setInvite] = useState(false),
    [devices, setDevices] = useState<Obj[]>([]),
    [device, setDevice] = useState(""),
    [sessionScope, setSessionScope] = useState("loaded"),
    [catalog, setCatalog] = useState<Obj>({}),
    [directories, setDirectories] = useState<Obj>({}),
    [role, setRole] = useState("agy"),
    [focused, setFocused] = useState(false),
    [sidebar, setSidebar] = useState(true),
    [target, setTarget] = useState("agy"),
    [notice, setNotice] = useState(""),
    [notifications, setNotifications] = useState<Obj[]>([]),
    [showNotices, setShowNotices] = useState(false);
  const selected = useRef(""),
    epoch = useRef(0),
    catalogEpoch = useRef(0),
    tail = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const visibleSessionIDs = Object.values(directories)
    .flatMap((page: Obj) => (page.data || []).map((t: Obj) => t.id))
    .sort()
    .join("\n");
  useEffect(() => {
    if (!invite || !device || !visibleSessionIDs) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const version = catalogEpoch.current;
    async function poll() {
      if (!document.hidden) {
        const states = new Map<string, Obj>();
        // Only poll lazily loaded rows, in small batches, without resuming
        // native sessions or rebuilding the user's expanded directories.
        const ids = visibleSessionIDs.split("\n");
        for (let i = 0; i < ids.length && !stopped; i += 3) {
          await Promise.all(ids.slice(i, i + 3).map(async (id) => {
            try {
              const r = await native(device, "thread/read", {threadId: id, includeTurns: false});
              states.set(id, r.thread || {status: {type: "unknown"}});
            } catch {
              states.set(id, {status: {type: "unknown"}});
            }
          }));
        }
        if (stopped || catalogEpoch.current !== version) return;
        setDirectories(old => Object.fromEntries(Object.entries(old).map(([path, page]) => [path, {
          ...page,
          data: page.data?.map((t: Obj) => {
            const s = states.get(t.id);
            return s ? {...t, status: s.status, opened: s.opened, openSource: s.openSource} : t;
          }),
        }])));
      }
      if (!stopped) timer = setTimeout(poll, 3500);
    }
    timer = setTimeout(poll, 3500);
    return () => {stopped = true; clearTimeout(timer);};
  }, [invite, device, visibleSessionIDs, catalog.snapshot]);
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const key = selected.current,
      version = epoch.current;
    if (!key) return;
    const [r, m] = await Promise.all([
      api("/rooms/" + key),
      api(`/rooms/${key}/messages`),
    ]);
    if (selected.current !== key || epoch.current !== version) return;
    setRoom(r);
    setMessages((old) => {
      const map = new Map(old.map((i) => [i.seq, i]));
      for (const i of m) map.set(i.seq, i);
      return [...map.values()].sort((a, b) => a.seq - b.seq);
    });
  }
  async function choose(key: string) {
    selected.current = key;
    epoch.current++;
    setRoom(null);
    setMessages([]);
    setDraft("");
    setError("");
    follow.current = true;
    if (innerWidth < 850) setSidebar(false);
    await refresh();
  }
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [n, r, s] = await Promise.all([
          request("/portal-api/navigation"),
          api("/rooms"),
          api("/session"),
        ]);
        if (cancelled) return;
        setNav(n);
        setRooms(r);
        setControl(s.control.control);
        setNotifications(s.notifications);
        if (!selected.current && r[0]) await choose(r[0].id);
      } catch (e: any) {
        if (!cancelled) setError(e.message);
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) {
        void refresh().catch((e) => setError(e.message));
        void load();
      }
    }, 3500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (follow.current) tail.current?.scrollIntoView({ block: "end" });
  }, [messages]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocused(false);
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
  async function loadDevice(key: string, scope = sessionScope) {
    const version = ++catalogEpoch.current;
    setDevice(key);
    setCatalog({});
    setDirectories({});
    const c = await native(key, "bridge/projects", {
      mode: scope,
      search: "",
    });
    if (catalogEpoch.current === version) setCatalog(c);
  }
  async function showInvite() {
    setInvite(true);
    setSessionScope("loaded");
    setDevice("");
    setCatalog({});
    setDirectories({});
    catalogEpoch.current++;
    const list = await request("/codex/api/devices");
    setDevices(list);
    const first = list.find(
      (d: Obj) =>
        d.online &&
        d.device.info?.ready &&
        (role === "advisor" ||
          (d.device.info.provider === "agy" ? "agy" : "codex") === role),
    );
    if (first) await loadDevice(first.device.id, "loaded");
  }
  async function loadDirectory(path: string, cursor: string | null = null) {
    const version = catalogEpoch.current;
    const page = await native(device, "bridge/project/threads", {
      snapshot: catalog.snapshot,
      cwd: path,
      cursor,
    });
    if (catalogEpoch.current !== version) return;
    setDirectories((old) => ({
      ...old,
      [path]: {
        ...page,
        data: cursor ? [...(old[path]?.data || []), ...page.data] : page.data,
      },
    }));
  }
  async function send() {
    if (!room) return;
    if (!control) {
      setUnlock(true);
      return;
    }
    if (room.active) {
      const r = await api(`/rooms/${room.id}/messages`, {
        text: draft,
        target,
        command: crypto.randomUUID(),
      });
      setNotice(r.notice);
    } else {
      const parsed = Number(
        number || draft.match(/(?:#|issues?\/|pulls?\/)(\d+)/)?.[1],
      );
      await api(`/rooms/${room.id}/start`, {
        text: draft,
        kind,
        number: parsed,
      });
    }
    setDraft("");
    await refresh();
  }
  const run = room?.active;
  return (
    <main className={"rooms-shell" + (focused ? " focused" : "")}>
      <header className="page-header">
        <div>
          <Title>协作房间</Title>
          <p className="muted">你提出问题，成员一起推进；重要决定留给你。</p>
        </div>
        <div className="actions">
          <Button icon={<ChatIcon />} onClick={() => setShowNotices(true)}>
            通知
            {notifications.filter((n) => !n.seen).length
              ? ` · ${notifications.filter((n) => !n.seen).length}`
              : ""}
          </Button>
          <Button icon={<LockIcon />} onClick={() => setUnlock(true)}>
            {control ? "控制已解锁" : "解锁控制"}
          </Button>
        </div>
      </header>
      <nav className="module-nav" aria-label="全站导航">
        {nav.map((n) => (
          <a
            href={n.href}
            key={n.id}
            aria-current={n.id === "rooms" ? "page" : undefined}
          >
            {n.title}
          </a>
        ))}
      </nav>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className={"room-layout" + (!sidebar ? " hide-sidebar" : "")}>
        <aside className="room-list">
          <div className="aside-heading">
            <strong>我的房间</strong>
            <Button
              size="small"
              icon={<PlusIcon />}
              onClick={() => setCreate(true)}
            >
              新建
            </Button>
          </div>
          {rooms.map((r) => (
            <Button
              key={r.id}
              type={selected.current === r.id ? "primary" : "default"}
              block
              onClick={() => void act(() => choose(r.id))}
            >
              {r.name}
            </Button>
          ))}
          {!rooms.length && (
            <p className="muted">每个房间对应一个项目协作空间。</p>
          )}
        </aside>
        <section className="chat-workspace">
          <div className="chat-header">
            <Button
              type="text"
              icon={<MenuIcon />}
              aria-label="切换房间列表"
              onClick={() => setSidebar(!sidebar)}
            />
            <div className="room-heading">
              <strong>{room?.name || "一起开始下一件事"}</strong>
              <span className="muted">
                {room?.repo?.owner}/{room?.repo?.name}
              </span>
            </div>
            <div className="actions">
              {room && (
                <Button
                  size="small"
                  icon={<UsersIcon />}
                  onClick={() => void act(showInvite)}
                >
                  成员
                </Button>
              )}
              <Button
                size="small"
                icon={focused ? <MinimizeIcon /> : <MaximizeIcon />}
                onClick={() => {
                  setFocused(!focused);
                  if (!focused && document.documentElement.requestFullscreen)
                    void document.documentElement
                      .requestFullscreen()
                      .catch(() => {});
                  else if (focused && document.fullscreenElement)
                    void document.exitFullscreen();
                }}
              >
                {focused ? "退出全屏" : "全屏"}
              </Button>
            </div>
          </div>
          {room ? (
            <>
              <div className="member-bar">
                {room.members.map((m: Obj) => (
                  <Tag
                    key={m.id}
                    color={m.role === "agy" ? "app-green" : "app-blue"}
                  >
                    {m.name} ·{" "}
                    {m.role === "agy"
                      ? "主持人"
                      : m.role === "codex"
                        ? "执行人"
                        : "顾问"}
                  </Tag>
                ))}
                {!room.members.length && (
                  <Button type="text" onClick={() => void act(showInvite)}>
                    添加 agy 和 Codex 项目会话
                  </Button>
                )}
              </div>
              {run && (
                <div className="run-bar">
                  <div>
                    <Tag
                      color={
                        run.status === "running" ? "app-green" : "app-yellow"
                      }
                    >
                      {labels[run.status] || run.status}
                    </Tag>
                    <strong>{labels[run.stage] || run.stage}</strong>
                    <span>第 {(run.round || 0) + 1} 轮</span>
                    {run.pr?.html_url && (
                      <a
                        href={run.pr.html_url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        查看 PR
                      </a>
                    )}
                  </div>
                  <div className="actions">
                    {run.status === "running" ? (
                      <Button
                        size="small"
                        onClick={() =>
                          void act(async () => {
                            await api(`/rooms/${room.id}/control`, {
                              action: "pause",
                            });
                            await refresh();
                          })
                        }
                      >
                        暂停后续步骤
                      </Button>
                    ) : (
                      run.status !== "decision" && (
                        <Button
                          size="small"
                          onClick={() =>
                            void act(async () => {
                              await api(`/rooms/${room.id}/control`, {
                                action: "resume",
                              });
                              await refresh();
                            })
                          }
                        >
                          授权并继续
                        </Button>
                      )
                    )}
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        void act(async () => {
                          await api(`/rooms/${room.id}/control`, {
                            action: "cancel",
                          });
                          await refresh();
                        })
                      }
                    >
                      终止任务
                    </Button>
                  </div>
                </div>
              )}
              <div
                className="chat-messages"
                aria-label="房间消息"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  follow.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 100;
                }}
              >
                {messages[0]?.seq > 1 && (
                  <Button
                    size="small"
                    onClick={() =>
                      void act(async () => {
                        const old = await api(
                          `/rooms/${room.id}/messages?before=${messages[0].seq}`,
                        );
                        setMessages((rows) => [...old, ...rows]);
                      })
                    }
                  >
                    更早的消息
                  </Button>
                )}
                {messages.map((m) => (
                  <article
                    key={m.seq}
                    className={"chat-message " + m.actor + " " + m.kind}
                  >
                    <div className="message-byline">
                      <strong>{roleName(m.actor)}</strong>
                      <time>
                        {new Date(m.created).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    </div>
                    {m.kind === "report" && m.data.report ? (
                      <Report report={m.data.report} />
                    ) : (
                      <Markdown text={m.body} />
                    )}{" "}
                    {m.kind === "job" && m.data.job && (
                      <JobTrace
                        job={
                          run?.jobs?.find((j: Obj) => j.id === m.data.job) || {
                            id: m.data.job,
                            stage: m.data.stage,
                            status: "done",
                          }
                        }
                        room={room.id}
                      />
                    )}{" "}
                    {m.kind === "pr" && m.data.url && (
                      <a href={m.data.url} target="_blank" rel="noreferrer">
                        打开 PR
                      </a>
                    )}
                  </article>
                ))}
                {run?.decisions
                  ?.filter((d: Obj) => d.state === "open")
                  .map((d: Obj) => (
                    <Decision
                      key={d.id}
                      decision={d}
                      onChoose={async (choice, text) => {
                        await api(`/rooms/${room.id}/decisions`, {
                          id: d.id,
                          version: d.version,
                          choice,
                          text,
                        });
                        await refresh();
                      }}
                    />
                  ))}
                {run?.jobs
                  ?.filter((j: Obj) => j.pending?.length || j.questions?.length)
                  .map((j: Obj) => (
                    <Questions
                      key={j.id}
                      room={room.id}
                      job={j}
                      onUpdate={() => void refresh()}
                    />
                  ))}
                {run?.error && <p className="error">{run.error}</p>}
                {run?.jobs
                  ?.filter((j: Obj) => j.retryable)
                  .map((j: Obj) => (
                    <Button
                      key={j.id}
                      onClick={() =>
                        void act(async () => {
                          await api(`/rooms/${room.id}/retry-job`, {
                            job: j.id,
                          });
                          await refresh();
                        })
                      }
                    >
                      重试 {j.role} 这一步
                    </Button>
                  ))}
                {run?.jobs
                  ?.filter((j: Obj) => j.repairable)
                  .map((j: Obj) => (
                    <Button
                      key={j.id}
                      onClick={() =>
                        void act(async () => {
                          await api(`/rooms/${room.id}/repair`, { job: j.id });
                          await refresh();
                        })
                      }
                    >
                      让 {j.role} 补交报告
                    </Button>
                  ))}
                <div ref={tail} />
              </div>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(send);
                }}
              >
                {!run && (
                  <div className="task-controls">
                    <Select
                      aria-label="任务类型"
                      value={kind}
                      options={["develop", "optix", "inference"].map((key) => ({
                        key,
                        label: labels[key],
                      }))}
                      onChange={setKind}
                    />
                    <Input
                      aria-label="Issue 或 PR 编号"
                      placeholder={
                        kind === "develop" ? "Issue 编号" : "PR 编号"
                      }
                      value={number}
                      onChange={(e) => setNumber(e.target.value)}
                      inputMode="numeric"
                    />
                  </div>
                )}
                {run && (
                  <Select
                    aria-label="指令发送对象"
                    value={target}
                    onChange={setTarget}
                    options={[
                      { key: "agy", label: "交给 agy 主持人" },
                      { key: "codex", label: "直接指示 Codex" },
                    ]}
                  />
                )}
                {notice && (
                  <p className="muted" role="status">
                    {notice}
                  </p>
                )}
                <label className="sr-only" htmlFor="room-message">
                  发给协作房间的指令
                </label>
                <textarea
                  id="room-message"
                  rows={3}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    run
                      ? "补充要求，或对主持人的方案提出意见…"
                      : "粘贴 issue / PR 链接，告诉主持人这次要完成什么…"
                  }
                />
                <div className="composer-bottom">
                  <span className="muted">
                    {run
                      ? "自由指令始终保留；争议由你决定。"
                      : "关闭页面后仍会继续；可随时暂停。"}
                  </span>
                  <Button
                    type="primary"
                    htmlType="submit"
                    loading={busy}
                    disabled={busy || !draft.trim()}
                    icon={<SendIcon />}
                  >
                    {run ? "发送指令" : "开始协作"}
                  </Button>
                </div>
              </form>
            </>
          ) : (
            <div className="welcome">
              <Card>
                <Title>为项目开一个房间</Title>
                <p>
                  把项目会话带进来，让方案、开发、独立审查与决策留在同一段对话里。
                </p>
                <div className="welcome-modes">
                  {["develop", "optix", "inference"].map((k) => (
                    <Tag key={k} color="app-green">
                      {labels[k]}
                    </Tag>
                  ))}
                </div>
                <Button
                  type="primary"
                  icon={<PlusIcon />}
                  onClick={() => setCreate(true)}
                >
                  创建房间
                </Button>
              </Card>
            </div>
          )}
        </section>
      </div>
      <Modal
        open={create}
        typewriter={false}
        variant="game"
        title="新建协作房间"
        onClose={() => setCreate(false)}
        footer={
          <Button
            type="primary"
            loading={busy}
            disabled={!newName.trim() || !repo.trim()}
            onClick={() =>
              void act(async () => {
                const r = await api("/rooms", {
                  name: newName,
                  repository: repo,
                  members: [],
                });
                setRooms(await api("/rooms"));
                setCreate(false);
                setNewName("");
                setRepo("");
                await choose(r.id);
              })
            }
          >
            创建房间
          </Button>
        }
      >
        <div className="form-fields">
          <label>
            房间名称
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例如：inference 开发组"
            />
          </label>
          <label>
            仓库链接
            <Input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="https://github.com/组织/仓库 或 GitCode 链接"
            />
          </label>
          <p className="muted">
            Git 凭证留在项目所在机器上；支持 GitCode 私仓。
          </p>
        </div>
      </Modal>
      <Modal
        open={invite}
        typewriter={false}
        variant="game"
        width={720}
        title="把项目会话加入房间"
        onClose={() => setInvite(false)}
        footer={null}
      >
        <div className="form-fields">
          <Select
            disabled={busy}
            aria-label="成员职责"
            value={role}
            options={[
              { key: "agy", label: "agy 主持人" },
              { key: "codex", label: "Codex 执行人" },
            ]}
            onChange={(next) => {
              catalogEpoch.current++;
              setRole(next);
              setDevice("");
              setCatalog({});
              setDirectories({});
              const first = devices.find(
                (d) =>
                  d.online &&
                  d.device.info?.ready &&
                  (d.device.info.provider === "agy" ? "agy" : "codex") === next,
              );
              if (first) void act(() => loadDevice(first.device.id));
            }}
          />
          <Select
            disabled={busy}
            aria-label="在线设备"
            value={device}
            options={devices
              .filter(
                (d) =>
                  d.online &&
                  d.device.info?.ready &&
                  (d.device.info.provider === "agy" ? "agy" : "codex") === role,
              )
              .map((d) => ({ key: d.device.id, label: d.device.name }))}
            onChange={(key) => void act(() => loadDevice(key))}
          />
          <Select
            aria-label="会话范围"
            disabled={busy}
            value={sessionScope}
            options={[
              { key: "loaded", label: "当前已打开" },
              { key: "active", label: "近 30 天会话" },
            ]}
            onChange={(scope) => {
              setSessionScope(scope);
              if (device) void act(() => loadDevice(device, scope));
            }}
          />
          <p className="muted">
            默认只显示在线设备上当前连接程序已打开的会话，包含正在执行和等待指令的会话。
          </p>
          {catalog.snapshot && !catalog.directories?.length && (
            <p className="muted" role="status">
              {sessionScope === "loaded"
                ? "暂无已打开的会话。请先在遥控台打开项目会话，或切换到近 30 天会话。"
                : "近 30 天暂无可加入的会话。"}
            </p>
          )}
          <div className="directory-list">
            {catalog.directories?.map((d: Obj) => (
              <details
                key={d.path}
                onToggle={(e) => {
                  if (e.currentTarget.open && !directories[d.path])
                    void act(() => loadDirectory(d.path));
                }}
              >
                <summary>
                  {d.path} · {d.count} 个会话
                </summary>
                {directories[d.path]?.data?.map((t: Obj) => (
                  <Button
                    key={t.id}
                    type="text"
                    block
                    onClick={() =>
                      void act(async () => {
                        await api(`/rooms/${room!.id}/members`, {
                          device,
                          thread: t.id,
                          role,
                          name: t.name || t.preview || role,
                        });
                        await refresh();
                        setInvite(false);
                      })
                    }
                  >
                    <span className="session-choice">
                      <span className="session-choice-name">
                        {t.name || t.preview || t.id}
                      </span>
                      <SessionStatus value={t.status} />
                    </span>
                  </Button>
                ))}
                {directories[d.path]?.nextCursor && (
                  <Button
                    size="small"
                    onClick={() =>
                      void act(() =>
                        loadDirectory(d.path, directories[d.path].nextCursor),
                      )
                    }
                  >
                    更多会话
                  </Button>
                )}
              </details>
            ))}
          </div>
          <p className="muted">
            独立 review 会自动创建新的会话和隔离目录，不继承开发对话。
          </p>
          {room?.members.map((m: Obj) => (
            <div className="member-row" key={m.id}>
              <span>
                {m.name} · {m.role}
              </span>
              <Button
                size="small"
                disabled={!!run}
                onClick={() =>
                  void act(async () => {
                    await api(`/rooms/${room!.id}/members`, { remove: m.id });
                    await refresh();
                  })
                }
              >
                移出
              </Button>
            </div>
          ))}
        </div>
      </Modal>
      <Modal
        open={unlock}
        typewriter={false}
        variant="game"
        title="解锁协作控制"
        onClose={() => setUnlock(false)}
        footer={
          <Button
            type="primary"
            loading={busy}
            onClick={() =>
              void act(async () => {
                await request("/codex/api/unlock", { code });
                setCode("");
                setControl(true);
                setUnlock(false);
              })
            }
          >
            解锁远程控制
          </Button>
        }
      >
        <p>
          使用遥控台同一个动态验证码。后台授权沿用现有的 7
          天有效期；点击锁定控制会阻止后续自动操作。
        </p>
        <Input
          aria-label="动态验证码"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          maxLength={6}
        />
        {control && (
          <Button
            onClick={() =>
              void act(async () => {
                await request("/codex/api/lock", {});
                setControl(false);
                setUnlock(false);
              })
            }
          >
            立即锁定控制
          </Button>
        )}
      </Modal>
      <Modal
        open={showNotices}
        typewriter={false}
        variant="game"
        title="协作通知"
        onClose={() => setShowNotices(false)}
        footer={null}
      >
        {notifications.length ? (
          notifications.map((n) => (
            <Card key={n.id}>
              <p>{n.body}</p>
              <Button
                size="small"
                onClick={() =>
                  void act(async () => {
                    await api("/notifications/read", { id: n.id });
                    await choose(n.room);
                    setShowNotices(false);
                  })
                }
              >
                查看房间
              </Button>
            </Card>
          ))
        ) : (
          <p>任务完成或需要你决定时，会在这里通知你。</p>
        )}
      </Modal>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
