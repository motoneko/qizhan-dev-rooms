import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} from "node:crypto";
export const id = () => randomUUID();
export const now = () => Date.now();
export const problem = (status, message) =>
  Object.assign(new Error(message), { status });
export class Store {
  constructor(file, secret) {
    if (!secret || secret.length < 32)
      throw new Error("ROOMS_GATEWAY_KEY required");
    this.key = createHash("sha256")
      .update(secret + "\nroom-control-secrets")
      .digest();
    if (file !== ":memory:")
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,name TEXT NOT NULL,data TEXT NOT NULL,updated INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id),actor TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,data TEXT NOT NULL,created INTEGER NOT NULL,dedupe TEXT UNIQUE);
      CREATE INDEX IF NOT EXISTS messages_room ON messages(room,seq);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id),status TEXT NOT NULL,stage TEXT NOT NULL,data TEXT NOT NULL,auth TEXT NOT NULL,updated INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX IF NOT EXISTS runs_room ON runs(room,updated);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,run TEXT NOT NULL REFERENCES runs(id),role TEXT NOT NULL,stage TEXT NOT NULL,status TEXT NOT NULL,data TEXT NOT NULL,updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY,run TEXT NOT NULL REFERENCES runs(id),kind TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,room TEXT NOT NULL,run TEXT NOT NULL,body TEXT NOT NULL,seen INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts(key TEXT PRIMARY KEY,result TEXT NOT NULL,created INTEGER NOT NULL);`);
    if (file !== ":memory:") chmodSync(file, 0o600);
  }
  encrypt(value) {
    const iv = randomBytes(12),
      c = createCipheriv("aes-256-gcm", this.key, iv);
    return Buffer.concat([
      iv,
      c.update(JSON.stringify(value)),
      c.final(),
      c.getAuthTag(),
    ]).toString("base64");
  }
  decrypt(value) {
    const b = Buffer.from(value, "base64"),
      c = createDecipheriv("aes-256-gcm", this.key, b.subarray(0, 12));
    c.setAuthTag(b.subarray(-16));
    return JSON.parse(
      Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString(),
    );
  }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  room(key) {
    const r = this.db.prepare("SELECT * FROM rooms WHERE id=?").get(key);
    if (!r) throw problem(404, "房间不存在");
    return { ...r, ...JSON.parse(r.data), data: undefined };
  }
  rooms({ archived = false, search = "" } = {}) {
    return this.db
      .prepare(
        "SELECT id,name,updated,archived FROM rooms WHERE (?='all' OR archived=?) AND instr(lower(name),lower(?))>0 ORDER BY updated DESC LIMIT 500",
      )
      .all(
        archived === "all" ? "all" : "filter",
        archived === true ? 1 : 0,
        search,
      );
  }
  renameRoom(key, name) {
    this.db
      .prepare("UPDATE rooms SET name=?,updated=? WHERE id=?")
      .run(name, now(), key);
    return this.room(key);
  }
  archiveRoom(key, archived) {
    return this.transaction(() => {
      if (archived && this.active(key))
        throw problem(409, "房间仍有未结束流程，请先终止任务再删除");
      if (!archived && this.rooms().length >= 200)
        throw problem(409, "房间数量已达上限");
      this.db
        .prepare("UPDATE rooms SET archived=?,updated=? WHERE id=?")
        .run(archived ? 1 : 0, now(), key);
      return this.room(key);
    });
  }
  createRoom(name, data) {
    if (this.rooms().length >= 200) throw problem(409, "房间数量已达上限");
    const key = id();
    this.db
      .prepare("INSERT INTO rooms(id,name,data,updated) VALUES(?,?,?,?)")
      .run(key, name, JSON.stringify(data), now());
    this.message(
      key,
      "system",
      "notice",
      "房间已建立，添加项目会话后即可开始协作。",
    );
    return this.room(key);
  }
  saveRoom(room) {
    const { id: key, name, updated, archived, data, ...rest } = room;
    // Member edits must not overwrite a concurrent rename or undo deletion.
    const result = this.db
      .prepare("UPDATE rooms SET data=?,updated=? WHERE id=? AND archived=0")
      .run(JSON.stringify(rest), now(), key);
    if (!result.changes) throw problem(409, "房间已删除，请先从回收站恢复");
  }
  message(room, actor, kind, body, data = {}, dedupe = null) {
    if (dedupe) {
      const prior = this.db
        .prepare("SELECT seq FROM messages WHERE dedupe=?")
        .get(dedupe);
      if (prior) return prior.seq;
    }
    const r = this.db
      .prepare(
        "INSERT INTO messages(room,actor,kind,body,data,created,dedupe) VALUES(?,?,?,?,?,?,?)",
      )
      .run(room, actor, kind, body, JSON.stringify(data), now(), dedupe);
    this.db.prepare("UPDATE rooms SET updated=? WHERE id=?").run(now(), room);
    return Number(r.lastInsertRowid);
  }
  messages(room, { before = 0, after = 0, limit = 40 } = {}) {
    limit = Math.min(100, Math.max(1, limit));
    const rows = before
      ? this.db
          .prepare(
            "SELECT * FROM messages WHERE room=? AND seq<? ORDER BY seq DESC LIMIT ?",
          )
          .all(room, before, limit)
      : after
        ? this.db
            .prepare(
              "SELECT * FROM messages WHERE room=? AND seq>? ORDER BY seq ASC LIMIT ?",
            )
            .all(room, after, limit)
        : this.db
            .prepare(
              "SELECT * FROM messages WHERE room=? ORDER BY seq DESC LIMIT ?",
            )
            .all(room, limit);
    if (!after) rows.reverse();
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }
  run(key, privateData = false) {
    const r = this.db.prepare("SELECT * FROM runs WHERE id=?").get(key);
    if (!r) throw problem(404, "任务不存在");
    return {
      ...r,
      ...JSON.parse(r.data),
      data: undefined,
      auth: privateData ? this.decrypt(r.auth) : undefined,
    };
  }
  runs(room) {
    return this.db
      .prepare(
        "SELECT id,status,stage,updated,version FROM runs WHERE room=? ORDER BY updated DESC LIMIT 50",
      )
      .all(room)
      .map((r) => {
        const run = this.run(r.id);
        return {
          ...r,
          kind: run.kind,
          number: run.number,
          pr: run.pr
            ? { number: run.pr.number, html_url: run.pr.html_url }
            : undefined,
        };
      });
  }
  publicRun(run) {
    const copy = JSON.parse(JSON.stringify(run));
    delete copy.auth;
    delete copy.sealed;
    return copy;
  }
  active(room) {
    const r = this.db
      .prepare(
        "SELECT id FROM runs WHERE room=? AND status NOT IN ('done','cancelled') ORDER BY updated DESC LIMIT 1",
      )
      .get(room);
    return r ? this.run(r.id) : null;
  }
  createRun(room, data, auth) {
    return this.transaction(() => {
      if (this.room(room).archived)
        throw problem(409, "房间已删除，请先从回收站恢复");
      if (this.active(room))
        throw problem(409, "这个房间已有未结束任务，请暂停、结束或继续它");
      const key = id();
      this.db
        .prepare(
          "INSERT INTO runs(id,room,status,stage,data,auth,updated) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          key,
          room,
          "running",
          "inspect",
          JSON.stringify(data),
          this.encrypt(auth),
          now(),
        );
      return this.run(key);
    });
  }
  saveRun(run) {
    const {
      id: key,
      room,
      status,
      stage,
      updated,
      version,
      auth,
      data,
      ...rest
    } = run;
    const changed = this.db
      .prepare(
        "UPDATE runs SET status=?,stage=?,data=?,updated=?,version=version+1 WHERE id=? AND version=?",
      )
      .run(status, stage, JSON.stringify(rest), now(), key, version);
    if (!changed.changes)
      throw Object.assign(problem(409, "任务已被更新"), { stale: true });
    run.version = version + 1;
  }
  authorizeRun(key, auth) {
    this.db
      .prepare("UPDATE runs SET auth=?,updated=? WHERE id=?")
      .run(this.encrypt(auth), now(), key);
  }
  job(key) {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id=?").get(key);
    return r ? { ...r, ...JSON.parse(r.data), data: undefined } : null;
  }
  jobs(run) {
    return this.db
      .prepare("SELECT id FROM jobs WHERE run=? ORDER BY updated,id")
      .all(run)
      .map((r) => this.job(r.id));
  }
  createJob(run, role, stage, data = {}) {
    const key = id();
    this.db
      .prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,?)")
      .run(key, run, role, stage, "new", JSON.stringify(data), now());
    return this.job(key);
  }
  saveJob(job) {
    const { id: key, run, role, stage, status, updated, data, ...rest } = job;
    this.db
      .prepare("UPDATE jobs SET status=?,data=?,updated=? WHERE id=?")
      .run(status, JSON.stringify(rest), now(), key);
  }
  decisions(run) {
    return this.db
      .prepare("SELECT * FROM decisions WHERE run=? ORDER BY created")
      .all(run)
      .map((d) => ({ ...d, data: JSON.parse(d.data) }));
  }
  decide(run, kind, data) {
    const key = id();
    this.db
      .prepare(
        "INSERT INTO decisions(id,run,kind,state,data,created) VALUES(?,?,?,?,?,?)",
      )
      .run(key, run, kind, "open", JSON.stringify(data), now());
    return key;
  }
  resolveDecision(key, version, choice) {
    const r = this.db
      .prepare(
        "UPDATE decisions SET state='resolved',version=version+1,data=json_set(data,'$.choice',?) WHERE id=? AND version=? AND state='open'",
      )
      .run(choice, key, version);
    if (!r.changes)
      throw problem(409, "决策卡片已更新或已处理，请刷新后再操作");
  }
  notify(run, body) {
    const key = id();
    this.db
      .prepare(
        "INSERT INTO notifications(id,room,run,body,created) VALUES(?,?,?,?,?)",
      )
      .run(key, run.room, run.id, body, now());
  }
  notificationList() {
    return this.db
      .prepare("SELECT * FROM notifications ORDER BY created DESC LIMIT 100")
      .all();
  }
  close() {
    this.db.close();
  }
}
