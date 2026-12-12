/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 第三方登录（Google / Steam）集成测试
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
  VOICE_GITHUB_CLIENT_ID: "github-client",
  VOICE_GITHUB_CLIENT_SECRET: "github-secret",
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
  if (u.includes("github.com/login/oauth/access_token")) {
    return new Response(JSON.stringify({
      access_token: "github-at", token_type: "bearer", scope: "read:user,user:email"
    }), { status: 200 });
  }
  if (u === "https://api.github.com/user") {
    return new Response(JSON.stringify({
      id: 424242, login: "octocat", name: "Octo Cat", email: null
    }), { status: 200 });
  }
  if (u === "https://api.github.com/user/emails") {
    return new Response(JSON.stringify([
      { email: "octo@example.com", primary: true, verified: true }
    ]), { status: 200 });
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
  assert.equal(d.social.github, true);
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

await test("Google callback 无邀请码：自动建号、绑定身份、发会话", async function () {
  googleSubject = "g-auto";
  const start = await call("GET", "/api/voice/social/google/start");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const res = await call("GET",
    "/api/voice/social/google/callback?state=" + encodeURIComponent(state) + "&code=abc",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/voice/");
  assert.ok(cookieValue(res, "zf_voice_sid"), "应下发语音会话");
  assert.equal(cookieValue(res, "zf_voice_oauth_pending"), "", "不应再进入 pending");
  const idRow = db.prepare("SELECT * FROM voice_identities WHERE provider='google' AND subject='g-auto'").get();
  assert.ok(idRow && idRow.user_id);
  const user = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(idRow.user_id);
  assert.equal(user.username.startsWith("g_"), true);
  assert.equal(user.display_name, "Alice");
});

await test("Google callback + 邀请码：建号时可选消耗邀请码", async function () {
  googleSubject = "g-invite";
  const inv = await makeInvite();
  const start = await call("GET", "/api/voice/social/google/start?invite=" + encodeURIComponent(inv.code));
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const res = await call("GET",
    "/api/voice/social/google/callback?state=" + encodeURIComponent(state) + "&code=abc",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/voice/");
  const idRow = db.prepare("SELECT * FROM voice_identities WHERE provider='google' AND subject='g-invite'").get();
  assert.ok(idRow && idRow.user_id);
  assert.equal(db.prepare("SELECT use_count FROM invite_codes WHERE id = ?").get(inv.id).use_count, 1);
});

await test("Google 已绑定身份：再次登录复用原账号，不重复建号", async function () {
  googleSubject = "g-auto";
  const before = db.prepare("SELECT user_id FROM voice_identities WHERE provider='google' AND subject='g-auto'").get();
  const usersBefore = db.prepare("SELECT COUNT(*) AS n FROM voice_users").get().n;
  const start = await call("GET", "/api/voice/social/google/start");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const res = await call("GET",
    "/api/voice/social/google/callback?state=" + encodeURIComponent(state) + "&code=abc",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/voice/");
  const after = db.prepare("SELECT user_id FROM voice_identities WHERE provider='google' AND subject='g-auto'").get();
  assert.equal(after.user_id, before.user_id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM voice_users").get().n, usersBefore);
});

await test("GitHub start / callback：首次登录自动建号并绑定", async function () {
  const start = await call("GET", "/api/voice/social/github/start");
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get("location"));
  assert.equal(loc.host, "github.com");
  assert.equal(loc.pathname, "/login/oauth/authorize");
  assert.equal(loc.searchParams.get("client_id"), "github-client");
  assert.equal(loc.searchParams.get("scope"), "read:user user:email");
  assert.ok(loc.searchParams.get("state"));
  assert.equal(loc.searchParams.get("code_challenge"), null);
  const state = loc.searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const cb = await call("GET",
    "/api/voice/social/github/callback?state=" + encodeURIComponent(state) + "&code=gh-code",
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get("location"), "/voice/");
  assert.ok(cookieValue(cb, "zf_voice_sid"));
  const idRow = db.prepare("SELECT * FROM voice_identities WHERE provider='github' AND subject='424242'").get();
  assert.ok(idRow && idRow.user_id);
  assert.equal(idRow.email, "octo@example.com");
  const user = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(idRow.user_id);
  assert.equal(user.username.startsWith("gh_"), true);
  assert.equal(user.display_name, "Octo Cat");
});

await test("Steam callback 无邀请码：自动建号并进入语音页", async function () {
  const start = await call("GET", "/api/voice/social/steam/start");
  const loc = new URL(start.headers.get("location"));
  assert.equal(loc.host, "steamcommunity.com");
  assert.equal(loc.searchParams.get("openid.mode"), "checkid_setup");
  const state = new URL(loc.searchParams.get("openid.return_to")).searchParams.get("state");
  const sc = cookieValue(start, "zf_voice_oauth_state");
  const cb = await call("GET",
    "/api/voice/social/steam/callback?openid.mode=id_res&openid.claimed_id=" +
    encodeURIComponent("https://steamcommunity.com/openid/id/76561198000000001") +
    "&state=" + encodeURIComponent(state),
    undefined, { cookie: "zf_voice_oauth_state=" + sc });
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get("location"), "/voice/");
  assert.ok(cookieValue(cb, "zf_voice_sid"));
  const idRow = db.prepare("SELECT * FROM voice_identities WHERE provider='steam' AND subject='76561198000000001'").get();
  assert.ok(idRow && idRow.user_id);
  const user = db.prepare("SELECT * FROM voice_users WHERE id = ?").get(idRow.user_id);
  assert.equal(user.username.startsWith("st_"), true);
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
