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
  SearchIcon,
  TrashIcon,
  UndoIcon,
  AlertTriangleIcon,
  ExternalLinkIcon,
  CloseIcon,
} from "naive-icons";
import "animal-island-ui/style";
import "./style.css";
import { api, request, native, Obj } from "./api";
import { Markdown } from "./markdown";
const labels: Obj = {
  running: "进行中",
  reconciling: "结果待确认 · 自动同步中",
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
  "review-synthesis": "主持人汇总与争议判断",
  "publish-review": "提交代码检视意见",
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
  publish: "提交审查",
  "revise-review": "调整检视意见",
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
function Decision({
  decision,
  onChoose,
}: {
  decision: Obj;
  onChoose: (choice: string, text: string) => Promise<void>;
}) {
  const [text, setText] = useState(""),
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
      {decision.data.review && (
        <div className="review-preview">
          <Report report={decision.data.review} />
          {decision.data.review.disagreements?.length > 0 && (
            <div className="recovery-notice">
              <strong>尚需裁决</strong>
              <ul>
                {decision.data.review.disagreements.map(
                  (item: any, index: number) => (
                    <li key={index}>
                      {typeof item === "string" ? item : JSON.stringify(item)}
                    </li>
                  ),
                )}
              </ul>
            </div>
          )}
          {(decision.data.review.comments || []).map((comment: Obj) => (
            <article className="review-comment-preview" key={comment.id}>
              <strong>
                {comment.severity} · {comment.path}:{comment.line}
              </strong>
              <Markdown text={comment.body} />
            </article>
          ))}
          {!decision.data.review.comments?.length && (
            <p className="muted">
              没有需要提交的代码检视意见；不会把原始报告粘贴到讨论区。
            </p>
          )}
        </div>
      )}
      <label>
        裁决说明 / 补充要求
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          placeholder="补充修改要求或争议裁决。修改意见后请选择‘调整检视意见’，由主持人重新整理供你确认。"
        />
      </label>
      {decision.data.choices.includes("publish") && (
        <p className="muted">
          点击“提交审查”会使用主持人所在机器的 Git
          凭证提交上方合并后的行级意见，并引用锁定提交的真实代码；不会拼接两份报告发布到讨论区。若填写补充要求，会先重新整理供你确认。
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
              ((choice === "revise-review" || choice === "custom") &&
                !text.trim())
            }
            onClick={() => void choose(choice)}
          >
            {choice === "publish" && !decision.data.review
              ? "由主持人合并审查"
              : choiceLabels[choice] || choice}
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
    [manage, setManage] = useState(false),
    [roomName, setRoomName] = useState(""),
    [confirmDelete, setConfirmDelete] = useState(false),
    [roomSearch, setRoomSearch] = useState(""),
    [trash, setTrash] = useState(false),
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
    [noticeKind, setNoticeKind] = useState<"general" | "sync">("general"),
    [notifications, setNotifications] = useState<Obj[]>([]),
    [showNotices, setShowNotices] = useState(false);
  const selected = useRef(""),
    epoch = useRef(0),
    catalogEpoch = useRef(0),
    prevRunId = useRef<string | null>(null),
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
          await Promise.all(
            ids.slice(i, i + 3).map(async (id) => {
              try {
                const r = await native(device, "thread/read", {
                  threadId: id,
                  includeTurns: false,
                });
                states.set(id, r.thread || { status: { type: "unknown" } });
              } catch {
                states.set(id, { status: { type: "unknown" } });
              }
            }),
          );
        }
        if (stopped || catalogEpoch.current !== version) return;
        setDirectories((old) =>
          Object.fromEntries(
            Object.entries(old).map(([path, page]) => [
              path,
              {
                ...page,
                data: page.data?.map((t: Obj) => {
                  const s = states.get(t.id);
                  return s
                    ? {
                        ...t,
                        status: s.status,
                        opened: s.opened,
                        openSource: s.openSource,
                      }
                    : t;
                }),
              },
            ]),
          ),
        );
      }
      if (!stopped) timer = setTimeout(poll, 3500);
    }
    timer = setTimeout(poll, 3500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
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
    setNotice("");
    setNoticeKind("general");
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
          api("/rooms?archived=all"),
          api("/session"),
        ]);
        if (cancelled) return;
        setNav(n);
        setRooms(r);
        setControl(s.control.control);
        setNotifications(s.notifications);
        if (!selected.current && r.some((x: Obj) => !x.archived))
          await choose(r.find((x: Obj) => !x.archived).id);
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
  useEffect(() => {
    if (!room?.active?.syncing && room?.active?.status !== "reconciling")
      return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh().catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [room?.id, room?.active?.syncing, room?.active?.status]);
  useEffect(() => {
    const id = room?.active?.id || null;
    if (
      prevRunId.current &&
      prevRunId.current !== id &&
      noticeKind === "sync"
    ) {
      setNotice("");
    }
    prevRunId.current = id;
  }, [room?.active?.id, noticeKind]);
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
      setNoticeKind("general");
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
  async function syncRoom() {
    if (!room) return;
    const result = await api(`/rooms/${room.id}/sync`, {});
    setNotice(result.notice || "");
    setNoticeKind("sync");
    await refresh();
  }
  const run = room?.active;
  const unreadCount = notifications.filter((n) => !n.seen).length;
  const activeRoomsCount = rooms.filter((r) => !r.archived).length;
  const archivedRoomsCount = rooms.filter((r) => Boolean(r.archived)).length;
  const filteredRooms = rooms.filter(
    (r) =>
      Boolean(r.archived) === trash &&
      r.name.toLowerCase().includes(roomSearch.trim().toLowerCase()),
  );
  const runStatusColor =
    run?.status === "running"
      ? "app-green"
      : run?.status === "reconciling"
        ? "app-orange"
        : run?.status === "blocked"
          ? "app-red"
          : run?.status === "decision"
            ? "app-yellow"
            : "default";
  const showRunSyncBanner = Boolean(
    run &&
      (run.syncing ||
        run.status === "reconciling" ||
        run.error ||
        run.syncNotice ||
        (notice && noticeKind === "sync")),
  );
  const runBannerTone =
    run?.error || run?.syncState === "failed" || run?.status === "blocked"
      ? "alert"
      : run?.syncing || run?.status === "reconciling"
        ? "syncing"
        : "info";
  const runBannerText = run?.syncing
    ? run.syncNotice ||
      "正在读取原生会话记录，结果会自动更新；不会重新发送任务。"
    : run?.syncNotice ||
      run?.error ||
      (run?.status === "reconciling"
        ? "部分操作尚未收到回执，后台正在自动核对原生会话，结果会自动更新。"
        : noticeKind === "sync"
          ? notice
          : "");
  const showStandaloneSyncNotice = Boolean(
    room && !showRunSyncBanner && notice && noticeKind === "sync",
  );
  const showComposerNotice = Boolean(
    notice && !showRunSyncBanner && !showStandaloneSyncNotice,
  );
  return (
    <main className={"rooms-shell" + (focused ? " focused" : "")}>
      <header className="page-header">
        <div className="page-header-copy">
          <Title size="middle">协作房间</Title>
          <p className="muted">你提出问题，成员一起推进；重要决定留给你。</p>
        </div>
        <div className="actions page-header-actions">
          <Button
            size="small"
            type={unreadCount ? "primary" : "default"}
            icon={<ChatIcon />}
            onClick={() => setShowNotices(true)}
          >
            通知{unreadCount ? ` · ${unreadCount}` : ""}
          </Button>
          <Button
            size="small"
            type={control ? "default" : "primary"}
            icon={<LockIcon />}
            onClick={() => setUnlock(true)}
          >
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
        <div className="error error-banner" role="alert">
          <AlertTriangleIcon className="inline-icon" aria-hidden="true" />
          <span>{error}</span>
          <Button
            size="small"
            type="text"
            aria-label="关闭错误提示"
            icon={<CloseIcon />}
            onClick={() => setError("")}
          />
        </div>
      )}
      <div className={"room-layout" + (!sidebar ? " hide-sidebar" : "")}>
        {sidebar && (
          <div
            className="sidebar-backdrop"
            aria-hidden="true"
            onClick={() => setSidebar(false)}
          />
        )}
        <aside className="room-list" aria-label="房间侧栏">
          <div className="aside-heading">
            <div className="aside-title">
              <strong>我的房间</strong>
              <span className="aside-count" aria-hidden="true">
                {activeRoomsCount}
              </span>
            </div>
            <div className="aside-heading-actions">
              <Button
                size="small"
                type="primary"
                icon={<PlusIcon />}
                onClick={() => setCreate(true)}
              >
                新建
              </Button>
              <Button
                size="small"
                type="text"
                className="mobile-only-close"
                aria-label="收起房间列表"
                icon={<CloseIcon />}
                onClick={() => setSidebar(false)}
              />
            </div>
          </div>
          <div className="room-search">
            <Input
              size="small"
              aria-label="搜索房间"
              placeholder="搜索房间名称"
              prefix={<SearchIcon />}
              allowClear
              value={roomSearch}
              onChange={(e) => setRoomSearch(e.target.value)}
              onClear={() => setRoomSearch("")}
            />
          </div>
          <div className="room-tabs" role="group" aria-label="房间视图切换">
            <Button
              size="small"
              type={!trash ? "primary" : "text"}
              aria-label="房间"
              className="room-tab-btn"
              onClick={() => setTrash(false)}
            >
              <span>房间</span>
              <span className="tab-count" aria-hidden="true">
                {activeRoomsCount}
              </span>
            </Button>
            <Button
              size="small"
              type={trash ? "primary" : "text"}
              aria-label="回收站"
              icon={<TrashIcon />}
              className="room-tab-btn"
              onClick={() => setTrash(true)}
            >
              <span>回收站</span>
              {archivedRoomsCount > 0 && (
                <span className="tab-count" aria-hidden="true">
                  {archivedRoomsCount}
                </span>
              )}
            </Button>
          </div>
          <div className="room-items">
            {filteredRooms.map((r) => (
              <Button
                key={r.id}
                type={selected.current === r.id ? "primary" : "default"}
                block
                className={
                  "room-item-btn" +
                  (selected.current === r.id ? " is-active" : "") +
                  (r.archived ? " is-archived" : "")
                }
                onClick={() => void act(() => choose(r.id))}
              >
                {r.name}
              </Button>
            ))}
            {!filteredRooms.length && (
              <p className="muted room-empty">
                {roomSearch
                  ? "没有匹配的房间。"
                  : trash
                    ? "回收站为空。"
                    : "每个房间对应一个项目协作空间。"}
              </p>
            )}
          </div>
        </aside>
        <section className="chat-workspace">
          <div className="chat-header">
            <div className="chat-header-main">
              <Button
                size="small"
                type="text"
                className="sidebar-toggle-btn"
                icon={<MenuIcon />}
                aria-label="切换房间列表"
                onClick={() => setSidebar(!sidebar)}
              />
              <div className="room-heading">
                <div className="room-heading-title">
                  <strong>{room?.name || "一起开始下一件事"}</strong>
                  {room?.archived && (
                    <Tag size="small" color="app-orange">
                      回收站
                    </Tag>
                  )}
                </div>
                <span className="muted">
                  {room?.repo
                    ? `${room.repo.owner}/${room.repo.name}`
                    : "选择左侧房间，或新建一个项目协作空间"}
                </span>
              </div>
            </div>
            <div className="actions chat-header-actions">
              {room && (
                <>
                  {!room.archived && (
                    <Button
                      size="small"
                      icon={
                        <RefreshIcon
                          className={run?.syncing ? "is-spinning" : undefined}
                        />
                      }
                      disabled={busy || Boolean(run?.syncing)}
                      title="仅只读核对原生会话进展，不会重新执行任务"
                      aria-label="同步任务状态"
                      onClick={() => void act(syncRoom)}
                    >
                      同步任务状态
                    </Button>
                  )}
                  <Button
                    size="small"
                    icon={<SettingsIcon />}
                    title="房间管理：重命名、删除或恢复"
                    aria-label="房间管理"
                    onClick={() => {
                      setRoomName(room.name);
                      setConfirmDelete(false);
                      setManage(true);
                    }}
                  >
                    房间管理
                  </Button>
                </>
              )}
              {room && !room.archived && (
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
                <span className="bar-label">成员</span>
                {room.members.map((m: Obj) => (
                  <Tag
                    key={m.id}
                    size="small"
                    color={
                      m.role === "agy"
                        ? "app-green"
                        : m.role === "codex"
                          ? "app-blue"
                          : "app-teal"
                    }
                  >
                    {m.name} ·{" "}
                    {m.role === "agy"
                      ? "主持人"
                      : m.role === "codex"
                        ? "执行人"
                        : "顾问"}
                  </Tag>
                ))}
                {!room.archived && !room.members.length && (
                  <Button
                    size="small"
                    type="text"
                    onClick={() => void act(showInvite)}
                  >
                    添加 agy 和 Codex 项目会话
                  </Button>
                )}
              </div>
              {run && (
                <div
                  className={"run-bar run-bar--" + (run.status || "running")}
                >
                  <div className="run-bar-info">
                    <Tag size="small" color={runStatusColor}>
                      {labels[run.status] || run.status}
                    </Tag>
                    {run.kind && (
                      <span className="run-kind">
                        {labels[run.kind] || run.kind}
                        {run.number ? ` #${run.number}` : ""}
                      </span>
                    )}
                    <strong className="run-stage">
                      {labels[run.stage] || run.stage}
                    </strong>
                    <span className="run-round">
                      第 {(run.round || 0) + 1} 轮
                    </span>
                    {run.cancelRequested && (
                      <Tag size="small" color="app-orange">
                        等待确认终止
                      </Tag>
                    )}
                    {run.pr?.html_url && (
                      <a
                        className="run-pr-link"
                        href={run.pr.html_url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <ExternalLinkIcon
                          className="inline-icon"
                          aria-hidden="true"
                        />
                        <span>查看 PR</span>
                      </a>
                    )}
                  </div>
                  <div className="actions run-bar-actions">
                    {["running", "reconciling"].includes(run.status) ? (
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
                      run.status !== "decision" &&
                      !run.cancelRequested && (
                        <Button
                          size="small"
                          type="primary"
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
                          const result = await api(
                            `/rooms/${room.id}/control`,
                            {
                              action: "cancel",
                            },
                          );
                          setNotice(result.notice || "");
                          setNoticeKind("general");
                          await refresh();
                        })
                      }
                    >
                      终止任务
                    </Button>
                  </div>
                </div>
              )}
              {showRunSyncBanner && run && (
                <div
                  className={
                    "recovery-notice recovery-notice--" + runBannerTone
                  }
                  role="status"
                >
                  <div className="recovery-notice-body">
                    <div className="recovery-notice-head">
                      {runBannerTone === "alert" ? (
                        <AlertTriangleIcon
                          className="inline-icon"
                          aria-hidden="true"
                        />
                      ) : (
                        <RefreshIcon
                          className={
                            "inline-icon" + (run.syncing ? " is-spinning" : "")
                          }
                          aria-hidden="true"
                        />
                      )}
                      <strong>
                        {run.syncing
                          ? "后台同步中"
                          : run.status === "reconciling"
                            ? "结果待确认 · 自动同步中"
                            : run.error || run.syncState === "failed"
                              ? "状态需要核对"
                              : "状态已同步"}
                      </strong>
                    </div>
                    <p>{runBannerText}</p>
                    <span className="recovery-readonly-hint">
                      同步仅只读核对原生会话进展，不会重新发送或重复执行任务。
                    </span>
                  </div>
                  {(run.error ||
                    run.syncState === "failed" ||
                    run.status === "reconciling") && (
                    <div className="recovery-notice-actions">
                      <Button
                        size="small"
                        type={runBannerTone === "alert" ? "primary" : "default"}
                        icon={
                          <RefreshIcon
                            className={run.syncing ? "is-spinning" : undefined}
                          />
                        }
                        disabled={busy || Boolean(run.syncing)}
                        onClick={() => void act(syncRoom)}
                      >
                        同步会话状态
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {showStandaloneSyncNotice && (
                <div className="room-status-strip" role="status">
                  <RefreshIcon className="inline-icon" aria-hidden="true" />
                  <span>{notice}</span>
                  <Button
                    size="small"
                    type="text"
                    aria-label="关闭同步提示"
                    icon={<CloseIcon />}
                    onClick={() => setNotice("")}
                  />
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
                  <div className="load-earlier">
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
                  </div>
                )}
                {!messages.length && !room.archived && (
                  <div className="chat-empty-hint">
                    <strong>房间已就绪</strong>
                    <p className="muted">
                      {room.members.length
                        ? "在下方选择任务类型并输入 Issue / PR 编号与说明，即可开始协作。"
                        : "先点击上方「成员」加入 agy 主持人与 Codex 执行人会话，再开始协作。"}
                    </p>
                  </div>
                )}
                {messages.map((m) => (
                  <article
                    key={m.seq}
                    className={"chat-message " + m.actor + " " + m.kind}
                  >
                    <div className="message-byline">
                      <span
                        className={"role-dot role-dot--" + m.actor}
                        aria-hidden="true"
                      />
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
                    )}
                    {["error", "recovery"].includes(m.kind) &&
                      run?.id === m.data.run &&
                      /同步|超时|已提交|中断/.test(m.body) && (
                        <div className="message-action-row">
                          <Button
                            size="small"
                            icon={
                              <RefreshIcon
                                className={
                                  run.syncing ? "is-spinning" : undefined
                                }
                              />
                            }
                            disabled={busy || Boolean(run.syncing)}
                            onClick={() => void act(syncRoom)}
                          >
                            核对这次操作
                          </Button>
                          <span className="muted">
                            仅读取原生会话记录，不会重新执行任务
                          </span>
                        </div>
                      )}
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
                    )}
                    {m.kind === "pr" && m.data.url && (
                      <div className="message-action-row">
                        <a
                          className="run-pr-link"
                          href={m.data.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLinkIcon
                            className="inline-icon"
                            aria-hidden="true"
                          />
                          <span>打开 PR</span>
                        </a>
                      </div>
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
                {Boolean(
                  run?.jobs?.some(
                    (j: Obj) =>
                      j.retryable || j.repairable || j.workspaceRetryable,
                  ),
                ) && (
                  <div className="job-recovery-actions">
                    {run?.jobs
                      ?.filter((j: Obj) => j.workspaceRetryable)
                      .map((j: Obj) => (
                        <Button
                          key={j.id + "-workspace"}
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await api(`/rooms/${room.id}/retry-workspace`, {
                                job: j.id,
                              });
                              await refresh();
                            })
                          }
                        >
                          重试准备 {j.role} 审查目录
                        </Button>
                      ))}
                    {run?.jobs
                      ?.filter((j: Obj) => j.retryable)
                      .map((j: Obj) => (
                        <Button
                          key={"retry-" + j.id}
                          size="small"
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
                          key={"repair-" + j.id}
                          size="small"
                          onClick={() =>
                            void act(async () => {
                              await api(`/rooms/${room.id}/repair`, {
                                job: j.id,
                              });
                              await refresh();
                            })
                          }
                        >
                          让 {j.role} 补交报告
                        </Button>
                      ))}
                  </div>
                )}
                <div ref={tail} />
              </div>
              {room.archived ? (
                <div className="archived-room">
                  <TrashIcon className="inline-icon" aria-hidden="true" />
                  <span>
                    此房间在回收站中，历史仍可查看。打开「房间管理」即可恢复。
                  </span>
                </div>
              ) : (
                <form
                  className="composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(send);
                  }}
                >
                  <div className="composer-toolbar">
                    {!run ? (
                      <div className="task-controls">
                        <Select
                          aria-label="任务类型"
                          value={kind}
                          options={["develop", "optix", "inference"].map(
                            (key) => ({
                              key,
                              label: labels[key],
                            }),
                          )}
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
                    ) : (
                      <div className="target-control">
                        <span className="bar-label">发送对象</span>
                        <Select
                          aria-label="指令发送对象"
                          value={target}
                          onChange={setTarget}
                          options={[
                            { key: "agy", label: "交给 agy 主持人" },
                            { key: "codex", label: "直接指示 Codex" },
                          ]}
                        />
                      </div>
                    )}
                    {showComposerNotice && (
                      <p className="composer-notice" role="status">
                        {notice}
                      </p>
                    )}
                  </div>
                  <label className="sr-only" htmlFor="room-message">
                    发给协作房间的指令
                  </label>
                  <textarea
                    id="room-message"
                    rows={3}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        (e.metaKey || e.ctrlKey) &&
                        e.key === "Enter" &&
                        !busy &&
                        draft.trim()
                      ) {
                        e.preventDefault();
                        void act(send);
                      }
                    }}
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
                      size="small"
                      htmlType="submit"
                      loading={busy}
                      disabled={busy || !draft.trim()}
                      icon={<SendIcon />}
                    >
                      {run ? "发送指令" : "开始协作"}
                    </Button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <div className="welcome">
              <Card>
                <Title size="middle">为项目开一个房间</Title>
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
        open={manage}
        typewriter={false}
        variant="game"
        title="房间管理"
        onClose={() => {
          if (!busy) {
            setConfirmDelete(false);
            setManage(false);
          }
        }}
        footer={null}
      >
        {room && (
          <div className="form-fields manage-modal">
            <section className="manage-section">
              <div className="manage-section-head">
                <strong>基本信息</strong>
                <Tag
                  size="small"
                  color={room.archived ? "app-orange" : "app-green"}
                >
                  {room.archived ? "回收站中" : "正常使用"}
                </Tag>
              </div>
              <p className="muted manage-repo">仓库：{room.repo.url}</p>
              <label>
                房间名称
                <Input
                  aria-label="新的房间名称"
                  value={roomName}
                  maxLength={100}
                  disabled={Boolean(room.archived)}
                  onChange={(e) => setRoomName(e.target.value)}
                />
              </label>
              {!room.archived && (
                <div className="actions">
                  <Button
                    type="primary"
                    size="small"
                    disabled={busy || !roomName.trim()}
                    onClick={() =>
                      void act(async () => {
                        await api(`/rooms/${room.id}/rename`, {
                          name: roomName,
                        });
                        setRooms(await api("/rooms?archived=all"));
                        await refresh();
                        setManage(false);
                      })
                    }
                  >
                    保存名称
                  </Button>
                </div>
              )}
            </section>
            <section
              className={
                "manage-section " +
                (room.archived
                  ? "manage-section--restore"
                  : "manage-section--danger")
              }
            >
              {!room.archived ? (
                <>
                  <div className="manage-section-head">
                    <strong>移到回收站</strong>
                  </div>
                  <p className="muted">
                    删除后进入回收站，可随时恢复。聊天记录、原生会话、代码和 PR
                    都会保留。
                  </p>
                  {run && (
                    <div className="manage-block-alert" role="note">
                      <AlertTriangleIcon
                        className="inline-icon"
                        aria-hidden="true"
                      />
                      <span>
                        当前存在未完成任务，暂不能删除房间。请先终止当前流程并确认结束，再删除房间。
                      </span>
                    </div>
                  )}
                  {confirmDelete ? (
                    <div className="delete-confirm-box">
                      <p>
                        确认将房间「<strong>{room.name}</strong>」移到回收站？
                      </p>
                      <div className="actions">
                        <Button
                          danger
                          size="small"
                          disabled={busy || Boolean(run)}
                          icon={<TrashIcon />}
                          onClick={() =>
                            void act(async () => {
                              await api(`/rooms/${room.id}/delete`, {});
                              setRooms(await api("/rooms?archived=all"));
                              await refresh();
                              setTrash(true);
                              setRoomSearch("");
                              setManage(false);
                              setConfirmDelete(false);
                            })
                          }
                        >
                          确认移到回收站
                        </Button>
                        <Button
                          size="small"
                          disabled={busy}
                          onClick={() => setConfirmDelete(false)}
                        >
                          取消删除
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="actions">
                      <Button
                        danger
                        size="small"
                        icon={<TrashIcon />}
                        disabled={busy || Boolean(run)}
                        onClick={() => setConfirmDelete(true)}
                      >
                        删除房间
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="manage-section-head">
                    <strong>恢复房间</strong>
                  </div>
                  <p className="muted">
                    恢复后房间会回到正常列表，原有聊天历史与成员配置会完整保留，并可继续协作。
                  </p>
                  <div className="actions">
                    <Button
                      type="primary"
                      size="small"
                      icon={<UndoIcon />}
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await api(`/rooms/${room.id}/restore`, {});
                          setRooms(await api("/rooms?archived=all"));
                          await refresh();
                          setTrash(false);
                          setRoomSearch("");
                          setManage(false);
                        })
                      }
                    >
                      恢复房间
                    </Button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </Modal>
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
                setRooms(await api("/rooms?archived=all"));
                setCreate(false);
                setTrash(false);
                setRoomSearch("");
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
          <div className="invite-filters">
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
                    (d.device.info.provider === "agy" ? "agy" : "codex") ===
                      next,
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
                    (d.device.info.provider === "agy" ? "agy" : "codex") ===
                      role,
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
          </div>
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
          {room?.members.length ? (
            <div className="member-list-section">
              <strong>已加入成员</strong>
              {room.members.map((m: Obj) => (
                <div className="member-row" key={m.id}>
                  <span className="member-row-info">
                    <Tag
                      size="small"
                      color={m.role === "agy" ? "app-green" : "app-blue"}
                    >
                      {m.role}
                    </Tag>
                    <span>{m.name}</span>
                  </span>
                  <Button
                    size="small"
                    disabled={Boolean(run)}
                    onClick={() =>
                      void act(async () => {
                        await api(`/rooms/${room!.id}/members`, {
                          remove: m.id,
                        });
                        await refresh();
                      })
                    }
                  >
                    移出
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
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
        <div className="form-fields">
          <p className="muted">
            使用遥控台同一个动态验证码。后台授权沿用现有的 7
            天有效期；点击锁定控制会阻止后续自动操作。
          </p>
          <Input
            aria-label="动态验证码"
            placeholder="输入 6 位动态验证码"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            maxLength={6}
          />
          {control && (
            <div className="actions">
              <Button
                size="small"
                danger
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
            </div>
          )}
        </div>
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
          <div className="notice-list">
            {notifications.map((n) => (
              <Card key={n.id} className="notice-card">
                <div className="notice-card-head">
                  {!n.seen && (
                    <Tag size="small" color="app-yellow">
                      未读
                    </Tag>
                  )}
                  <p>{n.body}</p>
                </div>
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
            ))}
          </div>
        ) : (
          <p className="muted">任务完成或需要你决定时，会在这里通知你。</p>
        )}
      </Modal>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
