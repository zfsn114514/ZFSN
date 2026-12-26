/* ══════════════════════════════════════════════════════════════
 *  互信 JWT（站点 / 镜像 Bearer）单元测试
 *
 *  覆盖：合法令牌、过期 exp、ep 不匹配、错误签名、iss 错误、
 *        PREV 旧密钥双密钥并存。
 *
 *  运行：node --no-warnings tests/voice/voice-trust-jwt.test.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  verifyTrustJwt, userFromTrustJwt, signTrustJwt, normalizeLoopbackReturnTo
} from "../../src/voice-trust.js";

const MAIN = "secret-main-0123456789";
const PREV = "secret-prev-abcdefghij";

/* ── 真实 SQLite + D1 适配器 ────────────────────────────────── */
const db = new DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE voice_users (" +
  "id TEXT PRIMARY KEY, username TEXT, display_name TEXT, avatar_ref TEXT, " +
  "avatar_color TEXT, role TEXT, status TEXT, token_epoch INTEGER DEFAULT 0, " +
  "created_at INTEGER, last_login_at INTEGER)"
);
db.prepare("INSERT INTO voice_users (id, username, display_name, role, status, token_epoch, created_at) " +
  "VALUES (?,?,?,?,?,?,?)").run("u1", "alice", "爱丽丝", "user", "active", 0, Date.now());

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

const env = { DB, VOICE_TRUST_SECRET: MAIN, VOICE_TRUST_SECRET_PREV: PREV };

function bearerRequest(token) {
  return new Request("https://www.zfsnnb.dpdns.org/api/voice/me", {
    headers: { authorization: "Bearer " + token }
  });
}

/* 本地签名器：可指定密钥与 claims 覆盖，便于构造错误样本。 */
function b64url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function localSign(secret, claims) {
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(header + "." + body)));
  return header + "." + body + "." + b64url(sig);
}

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

console.log("\n互信 JWT 测试\n");

await test("合法令牌：签名 / iss / exp / ep 全部通过，返回用户行", async function () {
  const user = db.prepare("SELECT * FROM voice_users WHERE id = 'u1'").get();
  const token = await signTrustJwt(env, user, { ttlMs: 3600000 });
  const claims = await verifyTrustJwt(env, token);
  assert.ok(claims);
  assert.equal(claims.sub, "u1");
  assert.equal(claims.iss, "zfvoice");
  const row = await userFromTrustJwt(env, bearerRequest(token));
  assert.ok(row);
  assert.equal(row.id, "u1");
});

await test("过期 exp：verifyTrustJwt 返回 null", async function () {
  const user = db.prepare("SELECT * FROM voice_users WHERE id = 'u1'").get();
  const token = await signTrustJwt(env, user, { ttlMs: -1000 });
  assert.equal(await verifyTrustJwt(env, token), null);
});

await test("ep 不匹配：账号纪元已 +1，旧令牌被拒（userFromTrustJwt 返回 null）", async function () {
  db.prepare("UPDATE voice_users SET token_epoch = 1 WHERE id = 'u1'").run();
  const claims = { iss: "zfvoice", sub: "u1", role: "user", name: "爱丽丝", ep: 0,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, jti: "x" };
  const token = await localSign(MAIN, claims);
  assert.equal(await userFromTrustJwt(env, bearerRequest(token)), null);
  db.prepare("UPDATE voice_users SET token_epoch = 0 WHERE id = 'u1'").run();
});

await test("错误签名：返回 null", async function () {
  const user = db.prepare("SELECT * FROM voice_users WHERE id = 'u1'").get();
  const token = await signTrustJwt(env, user, { ttlMs: 3600000 });
  const broken = token.slice(0, -6) + "ffffff";
  assert.equal(await verifyTrustJwt(env, broken), null);
});

await test("iss 错误：返回 null", async function () {
  const claims = { iss: "evil", sub: "u1", role: "user", ep: 0,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
  const token = await localSign(MAIN, claims);
  assert.equal(await verifyTrustJwt(env, token), null);
});

await test("PREV 旧密钥：双密钥并存时可校验；只剩主密钥时被拒", async function () {
  const claims = { iss: "zfvoice", sub: "u1", role: "user", ep: 0,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
  const prevToken = await localSign(PREV, claims);
  // 双密钥：通过
  assert.ok(await verifyTrustJwt(env, prevToken));
  // 只剩主密钥：拒绝
  const mainOnly = { DB, VOICE_TRUST_SECRET: MAIN };
  assert.equal(await verifyTrustJwt(mainOnly, prevToken), null);
});

await test("回环地址白名单：端口 49152–65535 合法，其余拒绝", function () {
  assert.equal(normalizeLoopbackReturnTo("http://127.0.0.1:52000/zfvoice/callback"),
    "http://127.0.0.1:52000/zfvoice/callback");
  assert.equal(normalizeLoopbackReturnTo("http://localhost:60000/zfvoice/callback"),
    "http://localhost:60000/zfvoice/callback");
  assert.equal(normalizeLoopbackReturnTo("http://127.0.0.1:3000/zfvoice/callback"), null);
  assert.equal(normalizeLoopbackReturnTo("http://127.0.0.1:70000/zfvoice/callback"), null);
  assert.equal(normalizeLoopbackReturnTo("https://evil.com/zfvoice/callback"), null);
  assert.equal(normalizeLoopbackReturnTo("http://127.0.0.1:52000/other"), null);
});

console.log("\n通过 " + pass + "，失败 " + fail + "\n");
process.exit(fail ? 1 : 0);
