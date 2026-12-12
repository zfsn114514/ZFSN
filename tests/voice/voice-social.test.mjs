/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 第三方登录（Google / Microsoft / Steam）集成测试
 *
 *  用真实 SQLite + D1 适配器跑 schema 0001 / 0003 / 0012；
 *  OAuth 平台的网络响应用最小 fetch stub 模拟，不访问外网。
 *  运行：npm run voice:social:test
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import * as C from "../../src/voice-core.js";
import { handleVoiceAPI } from "../../src/voice-auth.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const db = new DatabaseSync(":memory:");
db.exec(read("schema/0001_init.sql"));
db.exec(read("schema/0003_voice.sql"));
db.exec(read("schema/0012_voice_social.sql"));

function toBind(v) {
  if (v === undefined) return null;
  if (v instanceof Uint8Array || ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint") return v;
  return String(v);
}
const DB = {
  exec(sql) { db.exec(sql); },
  prepare(sql) {
    const stmt = db.prepare(sql);
    function withArgs(args) {
      const b = args.map(toBind);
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
  DB,
  TZ_OFFSET: "8",
  VOICE_CAPTCHA_SECRET: "test-secret",
  VOICE_GOOGLE_CLIENT_ID: "google-client",
  VOICE_GOOGLE_CLIENT_SECRET: "google-secret",
  VOICE_MICROSOFT_CLIENT_ID: "ms-client",
  VOICE_MICROSOFT_CLIENT_SECRET: "ms-secret",
  VOICE_MICROSOFT_TENANT: "common",
  VOICE_STEAM_LOGIN: "1"
};
const CTX = {};

function request(method, url, body, headers) {
  const h = new Headers(Object.assign({ "content-type": "application/json" }, headers || {}));
  h.set("cf-connecting-ip", "203.0.113.8");
  return new Request("http://127.0.0.1:8790" + url, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body)
  });
}
async function call(method, url, body, headers) {
  const r = request(method, url, body, headers);
  return handleVoiceAPI(r, env, CTX, new URL(r.url));
}
function setCookies(res) {
  return typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie") || ""];
}
function cookieValue(res, name) {
  for (const c of setCookies(res)) {
    if (c.startsWith(name + "=")) return c.split(";")[0].slice(name.length + 1);
  }
  return "";
}
function headerCookie(pairs) {
  return pairs.filter(Boolean).join("; ");
}

let seq = 0;
async function makeInvite() {
  const code = C.generateInviteCode();
  const id = "sinv" + (++seq);
  db.prepare(
    "INSERT INTO invite_codes (id, code_hash, code_mask, note, expires_at, max_uses, use_count, created_by, created_at, deleted_at) " +
    "VALUES (?,?,?,?,?,?,0,?,?,NULL)"
  ).run(id, await C.inviteHash(code), C.maskInvite(code), "social test", null, 10, "test", Date.now());
  return { id, code };
}
async function makeUser(username) {
  const id = "su" + (++seq);
  const rec = await C.hashPasswordRecord("ZfVoice2026");
  db.prepare(
    "INSERT INTO voice_users (id, username, display_name, avatar_ref, avatar_color, password_rec, role, status, created_at, last_login_at) " +
    "VALUES (?,?,?,NULL,?,?,?,?,?,?)"
  ).run(id, username, "已有用户", C.avatarColorFor(username), JSON.stringify(rec),
    "user", "active", Date.now(), null);
  return id;
}
async function captcha() {
  const id = "scap" + (++seq);
  const hash = await C.captchaHash(id, "12345", env.VOICE_CAPTCHA_SECRET);
  db.prepare("INSERT INTO captcha_challenges (id, answer_hash, exp, consumed, ip, created_at) VALUES (?,?,?,0,?,?)")
    .run(id, hash, Date.now() + 120000, "", Date.now());
  return { captchaId: id, captcha: "12345" };
}

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

console.log("\nZF语音 第三方登录测试（真实 SQLite + 模拟平台响应）\n");

const realFetch = globalThis.fetch;
let googleSubject = "g-123";
globalThis.fetch = async function (url) {
  const u = String(url);
  if (u.includes("oauth2.googleapis.com/token")) {
    return new Response(JSON.stringify({ access_token: "google-at", token_type: "Bearer" }), { status: 200 });
  }
  if (u.includes("openidconnect.googleapis.com")) {
    return new Response(JSON.stringify({
      sub: googleSubject, email: "alice@example.com", email_verified: true, name: "Alice"
    }), { status: 200 });
  }
  if (u.includes("login.microsoftonline.com") && u.endsWith("/token")) {
    return new Response(JSON.stringify({ access_token: "ms-at", token_type: "Bearer" }), { status: 200 });
  }
  if (u.includes("graph.microsoft.com/v1.0/me")) {
    return new Response(JSON.stringify({
      id: "ms-123", displayName: "Bob", mail: "bob@example.com", userPrincipalName: "bob@example.com"
    }), { status: 200 });
  }
  if (u.includes("steamcommunity.com/openid/login")) {
    return new Response("is_valid:true\nns:http://specs.openid.net/auth/2.0\n", { status: 200 });
  }
  throw new Error("unexpected fetch: " + u);
};

await test("config 只暴露已配置的平台，Steam 默认/显式启用", async function () {
  const res = await call("GET", "/api/voice/config");
  const d = await res.json();
  assert.equal(d.social.google, true);
  assert.equal(d.social.microsoft, true);
  assert.equal(d.social.steam, true);
});

await test("Google start：生成 state Cookie + PKCE，不带 client secret", async function () {
  const res = await call("GET", "/api/voice/social/google/start?invite=" + encodeURIComponent("ABC"));
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get("location"));
  assert.equal(loc.host, "accounts.google.com");
  assert.equal(loc.searchParams.get("client_id"), "google-client");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.ok(loc.searchParams.get("code_challenge"));
  assert.ok(loc.searchParams.get("state"));
  assert.equal(loc.searchParams.get("client_secret"), null);
  assert.match(cookieValue(res, "zf_voice_oauth_state"), /.+/);
});

await test("Google callback + 邀请码：建号、绑定身份、消耗邀请码、发会话", async function () {
  const inv = await makeInvite();
  const start = await call("GET", "/api/voice/social/google/start?invite=" + encodeURIComponent(inv.code));
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const res = await call("GET",
    "/api/voice/social/google/callback?state=" + encodeURIComponent(state) + "&code=abc",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/voice/");
  assert.ok(cookieValue(res, "zf_voice_sid"), "应下发语音会话");
  const idRow = db.prepare("SELECT * FROM voice_identities WHERE provider='google' AND subject='g-123'").get();
  assert.ok(idRow && idRow.user_id);
  const user = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(idRow.user_id);
  assert.equal(user.username.startsWith("g_"), true);
  assert.equal(user.display_name, "Alice");
  assert.equal(db.prepare("SELECT use_count FROM invite_codes WHERE id = ?").get(inv.id).use_count, 1);
});

await test("无邀请码时进入 pending；用已有账号密码登录后自动绑定", async function () {
  googleSubject = "g-pending";
  const uid = await makeUser("existing");
  const start = await call("GET", "/api/voice/social/google/start");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const cb = await call("GET",
    "/api/voice/social/google/callback?state=" + encodeURIComponent(state) + "&code=abc",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get("location"), /^\/voice\/login\?oauth=link/);
  const pending = cookieValue(cb, "zf_voice_oauth_pending");
  assert.ok(pending);

  const cap = await captcha();
  const login = await call("POST", "/api/voice/login", Object.assign({
    username: "existing", password: "ZfVoice2026", remember: true
  }, cap), { cookie: "zf_voice_oauth_pending=" + pending });
  assert.equal(login.status, 200);
  const linked = db.prepare("SELECT * FROM voice_identities WHERE provider='google' AND subject='g-pending'").get();
  assert.equal(linked.user_id, uid);
  assert.ok(cookieValue(login, "zf_voice_oauth_pending").indexOf("Max-Age=0") >= 0 ||
    setCookies(login).some((c) => c.includes("zf_voice_oauth_pending=;") && c.includes("Max-Age=0")));
});

await test("Microsoft start 使用 OIDC + User.Read scope", async function () {
  const res = await call("GET", "/api/voice/social/microsoft/start");
  const loc = new URL(res.headers.get("location"));
  assert.match(loc.host, /login\.microsoftonline\.com/);
  assert.match(loc.searchParams.get("scope"), /User\.Read/);
  assert.equal(loc.searchParams.get("client_id"), "ms-client");
});

await test("Microsoft callback + 邀请码：建号并绑定", async function () {
  const inv = await makeInvite();
  const start = await call("GET", "/api/voice/social/microsoft/start?invite=" + encodeURIComponent(inv.code));
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const res = await call("GET",
    "/api/voice/social/microsoft/callback?state=" + encodeURIComponent(state) + "&code=ms-code",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/voice/");
  const linked = db.prepare("SELECT * FROM voice_identities WHERE provider='microsoft' AND subject='ms-123'").get();
  assert.ok(linked && linked.user_id);
  const user = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(linked.user_id);
  assert.equal(user.display_name, "Bob");
  assert.match(user.username, /^ms_/);
});

await test("Steam start / callback：OpenID 校验成功并进入 pending", async function () {
  const start = await call("GET", "/api/voice/social/steam/start");
  const loc = new URL(start.headers.get("location"));
  assert.equal(loc.host, "steamcommunity.com");
  assert.equal(loc.searchParams.get("openid.mode"), "checkid_setup");
  const state = new URL(loc.searchParams.get("openid.return_to")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const cb = await call("GET",
    "/api/voice/social/steam/callback?openid.mode=id_res&openid.claimed_id=" +
    encodeURIComponent("https://steamcommunity.com/openid/id/76561198000000000") +
    "&state=" + encodeURIComponent(state),
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get("location"), /oauth=link/);
  assert.ok(cookieValue(cb, "zf_voice_oauth_pending"));
});

await test("state 不匹配 / 未配置平台都拒绝", async function () {
  const res = await call("GET", "/api/voice/social/google/callback?state=bad&code=abc");
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location"), /oauth_error=/);

  const old = env.VOICE_GOOGLE_CLIENT_ID;
  env.VOICE_GOOGLE_CLIENT_ID = "";
  const no = await call("GET", "/api/voice/social/google/start");
  assert.equal(no.status, 503);
  env.VOICE_GOOGLE_CLIENT_ID = old;
});

globalThis.fetch = realFetch;
console.log("\n结果：" + pass + " 通过 / " + fail + " 失败\n");
if (fail) process.exitCode = 1;
