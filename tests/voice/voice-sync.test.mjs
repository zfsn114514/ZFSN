/* ══════════════════════════════════════════════════════════════
 *  内部同步（HMAC + 游标 + 幂等去重 + updated_at 胜者胜）测试
 *
 *  覆盖：无签名 / 错签名 / 过期时间戳 → 403；正确签名取增量；
 *        since 游标；eventId 幂等；updated_at 大者胜，同毫秒站点为准。
 *
 *  运行：node --no-warnings tests/voice/voice-sync.test.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleSyncAPI, signSync } from "../../src/voice-sync.js";

const SYNC_SECRET = "sync-secret-0123456789";

const db = new DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE voice_users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT, " +
  "avatar_ref TEXT, avatar_color TEXT, role TEXT, status TEXT, created_at INTEGER, " +
  "last_login_at INTEGER, token_epoch INTEGER DEFAULT 0, password_rec TEXT);" +
  "CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT, backend TEXT, visibility TEXT, " +
  "owner_id TEXT, updated_at INTEGER);" +
  "CREATE TABLE channel_settings (channel_id TEXT, audio_json TEXT, screen_json TEXT, updated_at INTEGER);" +
  "CREATE TABLE self_hosted_servers (id TEXT PRIMARY KEY, name TEXT, host TEXT, port INTEGER, " +
  "tls INTEGER, screen_host TEXT, status TEXT, created_by TEXT, created_at INTEGER);" +
  "CREATE TABLE live_streams (id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, status TEXT, " +
  "started_at INTEGER, ended_at INTEGER, last_heartbeat INTEGER, viewer_peak INTEGER, " +
  "created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);" +
  "CREATE TABLE sync_events (event_id TEXT PRIMARY KEY, entity TEXT, record_id TEXT, " +
  "updated_at INTEGER, received_at INTEGER);" +
  "CREATE TABLE sync_cursor (k TEXT PRIMARY KEY, v TEXT, updated_at INTEGER);"
);

const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    function withArgs(args) {
      const b = args.map(function (v) { return v == null ? null : v; });
      return {
        async first() { const r = stmt.get(...b); return r === undefined ? null : r; },
        async all() { return { results: stmt.all(...b) }; },
        async run() { const r = stmt.run(...b); return { success: true, meta: { changes: Number(r.changes) || 0 } }; }
      };
    }
    return Object.assign(withArgs([]), { bind(...args) { return withArgs(args); } });
  }
};

const env = { DB, VOICE_SYNC_SECRET: SYNC_SECRET };
const CTX = {};

async function signedReq(method, path, bodyObj, opts) {
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  const ts = String((opts && opts.ts) || Date.now());
  const sig = await signSync(env, ts, body || "");
  const headers = { "X-ZF-Timestamp": ts, "X-ZF-Signature": sig };
  if (body) headers["content-type"] = "application/json";
  const init = { method, headers };
  if (body) init.body = body;
  return new Request("https://www.zfsnnb.dpdns.org" + path, init);
}

async function call(method, path, bodyObj, headers) {
  const h = new Headers(headers || {});
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  if (body) h.set("content-type", "application/json");
  const init = { method, headers: h };
  if (body) init.body = body;
  const r = new Request("https://www.zfsnnb.dpdns.org" + path, init);
  return handleSyncAPI(r, env, CTX, new URL(r.url));
}

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

console.log("\n内部同步测试\n");

await test("无签名 → 403；错签名 → 403；过期时间戳 → 403", async function () {
  let r = await call("GET", "/api/internal/sync/snapshot");
  assert.equal(r.status, 403);
  r = await call("POST", "/api/internal/sync/apply", { events: [] },
    { "X-ZF-Timestamp": String(Date.now()), "X-ZF-Signature": "deadbeef" });
  assert.equal(r.status, 403);
  const expired = await signedReq("GET", "/api/internal/sync/snapshot", null,
    { ts: String(Date.now() - 10 * 60 * 1000) });
  r = await handleSyncAPI(expired, env, CTX, new URL(expired.url));
  assert.equal(r.status, 403);
});

await test("正确签名：快照返回已有记录；since 游标过滤旧记录", async function () {
  db.prepare("INSERT INTO voice_users (id, username, display_name, status, created_at, last_login_at, token_epoch) " +
    "VALUES (?,?,?,?,?,?,?)").run("u1", "alice", "爱丽丝", "active", 1000, 5000, 0);
  const r1 = await handleSyncAPI(await signedReq("GET", "/api/internal/sync/snapshot"),
    env, CTX, new URL("https://x/api/internal/sync/snapshot"));
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.ok(d1.records.some(function (x) { return x.entity === "voice_users" && x.id === "u1"; }));
  // since=未来时刻 → 空
  const r2 = await handleSyncAPI(
    await signedReq("GET", "/api/internal/sync/snapshot?since=9999999999999"),
    env, CTX, new URL("https://x/api/internal/sync/snapshot?since=9999999999999"));
  const d2 = await r2.json();
  assert.equal(d2.records.length, 0);
});

function userEvent(eventId, id, updatedAt, overrides) {
  return Object.assign({
    eventId: eventId, type: "upsert", entity: "voice_users", id: id,
    record: { id: id, username: "bob", display_name: "鲍勃", avatar_ref: null,
      avatar_color: "#123456", role: "user", status: "active", created_at: 1000,
      last_login_at: updatedAt, token_epoch: 0 },
    updated_at: updatedAt
  }, overrides || {});
}

await test("apply：新记录写入；同一 eventId 重放被幂等跳过", async function () {
  const ev = userEvent("ev-1", "u99", 1000);
  const r1 = await handleSyncAPI(await signedReq("POST", "/api/internal/sync/apply", { events: [ev] }),
    env, CTX, new URL("https://x/api/internal/sync/apply"));
  const d1 = await r1.json();
  assert.equal(d1.applied, 1);
  assert.ok(db.prepare("SELECT * FROM voice_users WHERE id = 'u99'").get());
  // 重放
  const r2 = await handleSyncAPI(await signedReq("POST", "/api/internal/sync/apply", { events: [ev] }),
    env, CTX, new URL("https://x/api/internal/sync/apply"));
  const d2 = await r2.json();
  assert.equal(d2.applied, 0);
  assert.equal(d2.skipped, 1);
});

await test("updated_at 胜者胜：旧版本丢弃；同毫秒站点为准；新版本覆盖", async function () {
  // 现有 u99 的 last_login_at = 1000；镜像推一条 1500 更新的（新），应覆盖
  db.prepare("UPDATE voice_users SET last_login_at = 1500 WHERE id = 'u99'").run();
  const stale = userEvent("ev-2", "u99", 1200); // 比现有旧
  const rs = await handleSyncAPI(await signedReq("POST", "/api/internal/sync/apply", { events: [stale] }),
    env, CTX, new URL("https://x/api/internal/sync/apply"));
  const ds = await rs.json();
  assert.equal(ds.applied, 0);
  assert.equal(db.prepare("SELECT last_login_at FROM voice_users WHERE id = 'u99'").get().last_login_at, 1500);

  // 同毫秒（1500）：站点为准，丢弃镜像写入
  const tie = userEvent("ev-3", "u99", 1500, { record: Object.assign({}, userEvent("ev-3", "u99", 1500).record, { display_name: "镜像改的" }) });
  const rt = await handleSyncAPI(await signedReq("POST", "/api/internal/sync/apply", { events: [tie] }),
    env, CTX, new URL("https://x/api/internal/sync/apply"));
  const dt = await rt.json();
  assert.equal(dt.applied, 0);
  assert.notEqual(db.prepare("SELECT display_name FROM voice_users WHERE id = 'u99'").get().display_name, "镜像改的");

  // 新版本（3000）：覆盖
  const fresh = userEvent("ev-4", "u99", 3000);
  const rf = await handleSyncAPI(await signedReq("POST", "/api/internal/sync/apply", { events: [fresh] }),
    env, CTX, new URL("https://x/api/internal/sync/apply"));
  const df = await rf.json();
  assert.equal(df.applied, 1);
  assert.equal(db.prepare("SELECT last_login_at FROM voice_users WHERE id = 'u99'").get().last_login_at, 3000);
});

console.log("\n通过 " + pass + "，失败 " + fail + "\n");
process.exit(fail ? 1 : 0);
