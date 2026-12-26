/* ══════════════════════════════════════════════════════════════
 *  直播模块四链路测试：开播 / 列表 / 观众令牌 / 结束 + 权限拦截
 *
 *  运行：node --no-warnings tests/voice/voice-live.test.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleLiveAPI } from "../../src/voice-live.js";
import { signTrustJwt } from "../../src/voice-trust.js";

const db = new DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE voice_users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT, " +
  "avatar_ref TEXT, avatar_color TEXT, role TEXT, status TEXT, token_epoch INTEGER DEFAULT 0, " +
  "created_at INTEGER, last_login_at INTEGER);" +
  "CREATE TABLE live_streams (id TEXT PRIMARY KEY, owner_id TEXT, channel_id TEXT, title TEXT, " +
  "cover_ref TEXT, status TEXT, started_at INTEGER, ended_at INTEGER, last_heartbeat INTEGER, " +
  "viewer_peak INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);" +
  "CREATE TABLE audit_logs (id TEXT PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT, " +
  "target TEXT, detail TEXT, ip TEXT);"
);

db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
  "VALUES (?,?,?,?,?,?,?)").run("u1", "alice", "爱丽丝", "user", "active", 0, Date.now());
db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
  "VALUES (?,?,?,?,?,?,?)").run("g1", "guest", "游客", "guest", "active", 0, Date.now());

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

await test("列表包含该直播；同一主播重复开播 → 409", async function () {
  const r = await call("GET", "/api/voice/live");
  const d = await r.json();
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].liveId, liveId);
  const r2 = await call("POST", "/api/voice/live", { title: "第二路" }, "u1");
  assert.equal(r2.status, 409);
});

await test("观众令牌 → 200，仅订阅（subscriber=true）", async function () {
  const r = await call("POST", "/api/voice/live/" + encodeURIComponent(liveId) + "/token", {}, "g1");
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.subscriber, true);
  assert.equal(d.room, "live-" + liveId);
  assert.ok(d.token);
});

await test("非主播 PATCH → 403；主播结束 → 200；列表消失", async function () {
  const forbidden = await call("PATCH", "/api/voice/live/" + encodeURIComponent(liveId), {}, "g1");
  assert.equal(forbidden.status, 403);
  const owner = await call("PATCH", "/api/voice/live/" + encodeURIComponent(liveId), {}, "u1");
  assert.equal(owner.status, 200);
  const list = await call("GET", "/api/voice/live");
  const d = await list.json();
  assert.equal(d.items.length, 0);
});

console.log("\n通过 " + pass + "，失败 " + fail + "\n");
process.exit(fail ? 1 : 0);
