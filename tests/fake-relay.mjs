import { randomUUID } from "node:crypto";
import { categories } from "../server/prompts.mjs";
export const baseSHA = "a".repeat(40),
  headSHA = "b".repeat(40);
export class FakeRelay {
  constructor({ dispute = false, checks = "success" } = {}) {
    this.calls = [];
    this.threads = new Map();
    this.pr = null;
    this.commit = baseSHA;
    this.dispute = dispute;
    this.checks = checks;
    this.comments = [];
    this.failAfterSubmit = false;
    this.dispatches = new Map();
  }
  async control() {
    return { control: true };
  }
  async request() {
    return { control: true };
  }
  async devices() {
    return ["agy", "codex"].map((role) => ({
      online: true,
      device: {
        id: role,
        name: role,
        info: {
          provider: role,
          ready: true,
          capabilities: ["room-repository", "conversation-sync"],
        },
      },
    }));
  }
  async workspace(auth, member, repo, p) {
    this.calls.push({ method: "workspace", member: member.role, p });
    return {
      cwd: "/work/isolation/" + p.runId + "/" + p.role,
      head: p.sha,
      branch: "qizhan/" + p.runId,
    };
  }
  async forge(auth, member, repo, action, p = {}, write = false, command) {
    this.calls.push({ method: "forge", action, p, write, command });
    switch (action) {
      case "inspect":
        return { default_branch: "main" };
      case "commit":
        return { sha: baseSHA };
      case "issue":
        return {
          number: p.number,
          title: "test issue",
          body: "develop a function",
        };
      case "find-pr":
        return this.pr ? [this.pr] : [];
      case "create-draft":
        this.pr = {
          number: 2,
          title: "draft",
          draft: true,
          html_url: "https://github.com/test/repo/pull/2",
          head: {
            sha: this.commit,
            ref: p.branch,
            repo: { html_url: "https://github.com/test/repo" },
          },
          base: { sha: baseSHA, ref: "main" },
        };
        return this.pr;
      case "pr":
        return (
          this.pr || {
            number: 9,
            title: "review",
            draft: false,
            head: {
              sha: headSHA,
              ref: "change",
              repo: { html_url: "https://gitcode.com/test/repo" },
            },
            base: { sha: baseSHA, ref: "main" },
            html_url: "https://gitcode.com/test/repo/pulls/9",
          }
        );
      case "checks":
        return {
          sha: p.sha,
          checkRuns: {
            total_count: 1,
            check_runs: [
              { name: "test", status: "completed", conclusion: this.checks },
            ],
          },
          statuses: { statuses: [] },
        };
      case "ready":
        this.pr.draft = false;
        return this.pr;
      case "comments":
        return this.comments;
      case "comment":
        this.comments.push({
          body: p.body + "\n<!-- qizhan:" + p.marker + " -->",
        });
        return { id: "comment" };
      default:
        throw new Error("unsupported mock forge " + action);
    }
  }
  async rpc(auth, device, method, p = {}, command) {
    this.calls.push({ method, device, p, command });
    switch (method) {
      case "thread/start": {
        const key = randomUUID();
        this.threads.set(key, { cwd: p.cwd, turns: [] });
        return { thread: { id: key, cwd: p.cwd } };
      }
      case "thread/loaded/list":
        return {
          data: [...this.threads.keys(), "agy-original", "codex-original"],
        };
      case "thread/resume":
        return { thread: { id: p.threadId } };
      case "thread/read":
        return {
          thread: {
            id: p.threadId,
            cwd: this.threads.get(p.threadId)?.cwd || "/work/project",
          },
        };
      case "bridge/state":
        return { pending: [], queue: [] };
      case "bridge/questions":
        return { items: [] };
      case "bridge/messages":
        return { items: [], nextCursor: null, after: null };
      case "bridge/workspace/read":
        return { head: this.commit, clean: true };
      case "thread/turns/list":
        return {
          data: [...(this.threads.get(p.threadId)?.turns || [])]
            .reverse()
            .slice(0, p.limit || 30),
        };
      case "turn/start": {
        if (this.dispatches.has(command)) return this.dispatches.get(command);
        const text = p.input[0].text,
          jobId = text.match(/\[QIZHAN_JOB:([^\]]+)\]/)[1],
          stage =
            text.match(/阶段 ([\w-]+)\./)?.[1] ||
            text.match(/阶段 ([\w-]+)。/)[1],
          sha = text.match(/本次审查锁定 head SHA：([a-f0-9]*)/)[1];
        const role = device === "agy" ? "agy" : "codex",
          kind = text.includes("non_optix_change=")
            ? "optix"
            : text.includes("inference_blocker=")
              ? "inference"
              : text.includes('"non_optix_change"')
                ? "optix"
                : text.includes('"inference_blocker"')
                  ? "inference"
                  : "develop";
        const report = {
          jobId,
          stage,
          headSHA: sha,
          summary: stage.includes("review")
            ? `INDEPENDENT_${role}`
            : "完成 " + stage,
          needsHuman: false,
          questions: [],
        };
        if (stage === "plan") report.plan = "implement and test";
        if (["develop", "revise", "fix-review"].includes(stage)) {
          this.commit = headSHA;
          report.commitSHA = this.commit;
          report.tests = [
            { command: "node --test", result: "passed", evidence: "fixture" },
          ];
        }
        if (["agy-review", "codex-review", "confirm"].includes(stage)) {
          report.findings = [];
          report.categories = categories[kind].map((category) => ({
            category,
            status: "clear",
            evidence: "checked relevant code",
          }));
        }
        if (stage === "synthesize") {
          report.recommendation = this.dispute ? "dispute" : "accept";
          report.plan = "no further changes";
          report.resolutions = [];
        }
        if (stage === "consent") {
          report.agree = !this.dispute;
          report.disagreements = this.dispute ? ["needs human"] : [];
        }
        const turn = {
          id: randomUUID(),
          status: "completed",
          items: [
            {
              id: command,
              type: "userMessage",
              content: [{ type: "text", text }],
            },
            {
              id: randomUUID(),
              type: "agentMessage",
              phase: "final_answer",
              text: "```qizhan-result\n" + JSON.stringify(report) + "\n```",
            },
          ],
        };
        if (!this.threads.has(p.threadId))
          this.threads.set(p.threadId, { cwd: "/work/project", turns: [] });
        this.threads.get(p.threadId).turns.push(turn);
        const result = { turn: { id: turn.id, status: "inProgress" } };
        this.dispatches.set(command, result);
        if (this.failAfterSubmit) {
          this.failAfterSubmit = false;
          throw new Error("connection closed after successful submission");
        }
        return result;
      }
      case "turn/interrupt":
        return {};
      default:
        throw new Error("unsupported mock RPC " + method);
    }
  }
}
