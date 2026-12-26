/* ══════════════════════════════════════════════════════════════
 *  直播模块测试：开播 / 心跳 / 过期置 ended / 观众软上限 20 / 结束 + 权限拦截
 *
 *  运行：node --no-warnings tests/voice/voice-live.test.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleLiveAPI } from "../../src/voice-live.js";
import { signTrustJwt } from "../../src/voice-trust.js";

const STALE_MS = 90 * 1000;
const VIEWER_CAP = 20;

const db = new DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE voice_users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT, " +
  "avatar_ref TEXT, avatar_color TEXT, role TEXT, status TEXT, token_epoch INTEGER DEFAULT 0, " +
  "created_at INTEGER, last_login_at INTEGER);" +
  "CREATE TABLE live_streams (id TEXT PRIMARY KEY, owner_id TEXT, channel_id TEXT, title TEXT, " +
  "cover_ref TEXT, status TEXT, started_at INTEGER, ended_at INTEGER, last_heartbeat INTEGER, " +
  "viewer_peak INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);" +
  "CREATE TABLE live_viewers (live_id TEXT NOT NULL, user_id TEXT NOT NULL, last_seen INTEGER NOT NULL, " +
  "PRIMARY KEY(live_id, user_id));" +
  "CREATE TABLE audit_logs (id TEXT PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT, " +
  "target TEXT, detail TEXT, ip TEXT);"
);

db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
  "VALUES (?,?,?,?,?,?,?)").run("u1", "alice", "爱丽丝", "user", "active", 0, Date.now());
db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
  "VALUES (?,?,?,?,?,?,?)").run("g1", "guest", "游客", "guest", "active", 0, Date.now());
for (let i = 1; i <= VIEWER_CAP + 1; i++) {
  db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
    "VALUES (?,?,?,?,?,?,?)").run("v" + i, "viewer" + i, "观众" + i, "user", "active", 0, Date.now());
}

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

const env = {
  DB, VOICE_TRUST_SECRET: "trust-secret-test",
  LIVEKIT_API_KEY: "testkey", LIVEKIT_API_SECRET: "testsecret"
};
const CTX = {};

async function bearerFor(userId) {
  const row = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(userId);
  return await signTrustJwt(env, row, { ttlMs: 3600000 });
}

async function call(method, path, body, userId) {
  const h = new Headers({ "content-type": "application/json" });
  if (userId) h.set("authorization", "Bearer " + await bearerFor(userId));
  const r = new Request("https://www.zfsnnb.dpdns.org" + path, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return handleLiveAPI(r, env, CTX, new URL(r.url));
}

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

console.log("\n直播模块测试\n");

await test("匿名列表：200 且为空", async function () {
  const r = await call("GET", "/api/voice/live");
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.deepEqual(d.items, []);
});

await test("未登录开播 → 401；游客开播 → 403", async function () {
  let r = await call("POST", "/api/voice/live", { title: "测试直播" });
  assert.equal(r.status, 401);
  r = await call("POST", "/api/voice/live", { title: "游客直播" }, "g1");
  assert.equal(r.status, 403);
});

let liveId = "";
await test("普通用户开播 → 201，返回 liveId 与 live- 前缀房间名", async function () {
  const r = await call("POST", "/api/voice/live", { title: "测试直播" }, "u1");
  assert.equal(r.status, 201);
  const d = await r.json();
  assert.ok(d.liveId);
  assert.equal(d.room, "live-" + d.liveId);
  liveId = d.liveId;
});

await test("心跳：主播上报 → 200；游客上报 → 403", async function () {
  let hb = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/heartbeat", {}, "u1");
  assert.equal(hb.status, 200);
  const hb2 = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/heartbeat", {}, "g1");
  assert.equal(hb2.status, 403);
});

await test("前 20 个观众令牌 → 200；第 21 个 → 429", async function () {
  for (let i = 1; i <= VIEWER_CAP; i++) {
    const r = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/token", {}, "v" + i);
    assert.equal(r.status, 200, "第 " + i + " 个观众应通过");
    const d = await r.json();
    assert.equal(d.subscriber, true);
  }
  const r21 = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/token", {}, "v" + (VIEWER_CAP + 1));
  assert.equal(r21.status, 429);
  const d21 = await r21.json();
  assert.ok(String(d21.error || "").indexOf("20") >= 0);
});

await test("viewer_peak 维护为 20，重复签发不叠加计数", async function () {
  const row = db.prepare("SELECT viewer_peak FROM live_streams WHERE id = ?").get(liveId);
  assert.equal(row.viewer_peak, VIEWER_CAP);
  // 已有观众续期：不新增计数，峰值不变
  const again = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/token", {}, "v1");
  assert.equal(again.status, 200);
  const row2 = db.prepare("SELECT viewer_peak FROM live_streams WHERE id = ?").get(liveId);
  assert.equal(row2.viewer_peak, VIEWER_CAP);
});

await test("非主播 PATCH → 403；主播结束 → 200；列表消失；观众登记清理", async function () {
  const forbidden = await call("PATCH", "/api/voice/live/" + encodeURIComponent(liveId), {}, "g1");
  assert.equal(forbidden.status, 403);
  const owner = await call("PATCH", "/api/voice/live/" + encodeURIComponent(liveId), {}, "u1");
  assert.equal(owner.status, 200);
  const list = await call("GET", "/api/voice/live");
  const d = await list.json();
  assert.equal(d.items.length, 0);
  const viewers = db.prepare("SELECT COUNT(*) AS c FROM live_viewers WHERE live_id = ?").get(liveId);
  assert.equal(viewers.c, 0);
});

await test("断流 90 秒未心跳 → 列表消失且库里 status=ended；重复查询幂等", async function () {
  const now = Date.now();
  const old = now - 100 * 1000;
  db.prepare("INSERT INTO live_streams (id, owner_id, title, status, started_at, last_heartbeat, " +
    "viewer_peak, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("stale-1", "u1", "过期直播", "live", old, old, 0, old, old);

  let list = await call("GET", "/api/voice/live");
  let d = await list.json();
  assert.equal(d.items.length, 0);
  let row = db.prepare("SELECT status, ended_at FROM live_streams WHERE id = ?").get("stale-1");
  assert.equal(row.status, "ended");
  assert.ok(row.ended_at);

  // 再查一次：仍是 ended，不重复报错（幂等）
  list = await call("GET", "/api/voice/live");
  d = await list.json();
  assert.equal(d.items.length, 0);
  row = db.prepare("SELECT status FROM live_streams WHERE id = ?").get("stale-1");
  assert.equal(row.status, "ended");
});

await test("已结束直播上心跳 / 取令牌 → 404", async function () {
  const hb = await call("POST", "/api/voice/live/stale-1/heartbeat", {}, "u1");
  assert.equal(hb.status, 404);
  const tok = await call("POST", "/api/voice/live/stale-1/token", {}, "v1");
  assert.equal(tok.status, 404);
});

console.log("\n通过 " + pass + "，失败 " + fail + "\n");
process.exit(fail ? 1 : 0);
