/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 第三方账号登录（Google / GitHub / Steam）
 *
 *  只负责 OAuth / OpenID 的协议细节与一次性 state / pending 票据；
 *  用户创建、会话签发仍留在 voice-auth.js，复用现有邀请码、Cookie、
 *  审计与封禁逻辑。社交账号第一次登录时：
 *    · 自动创建 voice_user 并绑定，邀请码可选（带了就记录来源）；
 *    · 不再要求先回登录页用已有账号密码绑定。
 *    旧版 pending 票据仍保留接收能力，便于升级期间平滑过渡。
 *
 *  Google 使用 OIDC 授权码 + PKCE；GitHub 使用 OAuth App 授权码；
 *  Steam 使用 OpenID 2.0 check_authentication，不依赖 Steam Web API Key
 *  （昵称只是可选的展示信息）。
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import * as C from "./voice-core.js";
import { normalizeLoopbackReturnTo } from "./voice-trust.js";

const STATE_COOKIE = "zf_voice_oauth_state";
const PENDING_COOKIE = "zf_voice_oauth_pending";
const STATE_TTL = 10 * 60 * 1000;
const PENDING_TTL = 10 * 60 * 1000;

const LABELS = {
  google: "Google",
  github: "GitHub",
  steam: "Steam"
};

export class SocialError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SocialError";
    this.status = status || 400;
  }
}

/* ── 配置 ────────────────────────────────────────────────────── */

export function socialProviderFlags(env) {
  return {
    google: !!(env.VOICE_GOOGLE_CLIENT_ID && env.VOICE_GOOGLE_CLIENT_SECRET),
    // GitHub OAuth App；需要 Client ID + Client Secret。
    github: !!(env.VOICE_GITHUB_CLIENT_ID && env.VOICE_GITHUB_CLIENT_SECRET),
    // Steam OpenID 不需要应用密钥；默认开启，可用 VOICE_STEAM_LOGIN=0 关掉。
    steam: env.VOICE_STEAM_LOGIN !== "0"
  };
}

function providerConfig(env, provider) {
  if (!LABELS[provider]) throw new SocialError("不支持的登录平台");
  if (!socialProviderFlags(env)[provider]) throw new SocialError(LABELS[provider] + " 登录尚未配置", 503);
  if (provider === "google") {
    return {
      clientId: env.VOICE_GOOGLE_CLIENT_ID,
      clientSecret: env.VOICE_GOOGLE_CLIENT_SECRET,
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      scope: "openid email profile"
    };
  }
  if (provider === "github") {
    return {
      clientId: env.VOICE_GITHUB_CLIENT_ID,
      clientSecret: env.VOICE_GITHUB_CLIENT_SECRET,
      authorize: "https://github.com/login/oauth/authorize",
      token: "https://github.com/login/oauth/access_token",
      scope: "read:user user:email"
    };
  }
  return { steam: true };
}

/* ── Cookie ──────────────────────────────────────────────────── */

function domainOf(request) {
  try {
    const host = new URL(request.url).hostname.toLowerCase();
    if (host === C.SITE_APEX || host === "www." + C.SITE_APEX || host.endsWith("." + C.SITE_APEX)) {
      return "; Domain=." + C.SITE_APEX;
    }
  } catch (_) {}
  return "";
}

function secureOf(request) {
  try { return new URL(request.url).protocol === "https:" ? "; Secure" : ""; }
  catch (_) { return "; Secure"; }
}

function stateCookie(request, value) {
  return STATE_COOKIE + "=" + encodeURIComponent(value) +
    "; HttpOnly; Path=/api/voice/social; SameSite=Lax; Max-Age=" +
    Math.floor(STATE_TTL / 1000) + domainOf(request) + secureOf(request);
}

export function clearStateCookie(request) {
  return STATE_COOKIE + "=; HttpOnly; Path=/api/voice/social; SameSite=Lax; Max-Age=0" +
    domainOf(request) + secureOf(request);
}

function pendingCookie(request, value) {
  return PENDING_COOKIE + "=" + encodeURIComponent(value) +
    "; HttpOnly; Path=/api/voice; SameSite=Lax; Max-Age=" +
    Math.floor(PENDING_TTL / 1000) + domainOf(request) + secureOf(request);
}

export function clearPendingCookie(request) {
  return PENDING_COOKIE + "=; HttpOnly; Path=/api/voice; SameSite=Lax; Max-Age=0" +
    domainOf(request) + secureOf(request);
}

/* ── D1 表 ───────────────────────────────────────────────────── */

let schemaReady = false;
export async function ensureSocialSchema(env) {
  if (schemaReady) return;
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS voice_identities (" +
    " provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL," +
    " email TEXT, display_name TEXT, created_at INTEGER NOT NULL, last_login_at INTEGER," +
    " PRIMARY KEY (provider, subject));" +
    "CREATE INDEX IF NOT EXISTS idx_vi_user ON voice_identities(user_id);" +
    "CREATE TABLE IF NOT EXISTS voice_oauth_states (" +
    " state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, invite TEXT," +
    " nonce TEXT, verifier TEXT, return_to TEXT, created_at INTEGER NOT NULL, exp INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS voice_oauth_pending (" +
    " ticket_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, subject TEXT NOT NULL," +
    " email TEXT, display_name TEXT, invite TEXT, created_at INTEGER NOT NULL, exp INTEGER NOT NULL," +
    " used INTEGER NOT NULL DEFAULT 0);"
  );
  schemaReady = true;
}

/* ── state ───────────────────────────────────────────────────── */

async function putState(env, request, provider, invite, extra) {
  const state = L.randomHex(24);
  const verifier = (provider === "steam" || provider === "github") ? "" : L.randomHex(32);
  const nonce = L.randomHex(16);
  const hash = await C.sha256Hex(state);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO voice_oauth_states (state_hash, provider, invite, nonce, verifier, return_to, created_at, exp) " +
    "VALUES (?,?,?,?,?,?,?,?)"
  ).bind(hash, provider, String(invite || "").slice(0, 64), nonce, verifier,
    String(extra.returnTo || ""), now, now + STATE_TTL).run();
  return { state, verifier, nonce, cookie: stateCookie(request, state) };
}

async function takeState(env, request, provider, state) {
  const cookie = C.parseCookies(request.headers.get("cookie") || "")[STATE_COOKIE] || "";
  if (!state || !cookie || cookie !== state) throw new SocialError("登录状态校验失败，请重新发起登录");
  const hash = await C.sha256Hex(state);
  const row = await env.DB.prepare(
    "SELECT * FROM voice_oauth_states WHERE state_hash = ? AND provider = ?"
  ).bind(hash, provider).first();
  if (!row) throw new SocialError("登录状态已失效，请重新发起登录");
  await env.DB.prepare("DELETE FROM voice_oauth_states WHERE state_hash = ?").bind(hash).run();
  if (Number(row.exp) <= Date.now()) throw new SocialError("登录状态已过期，请重新发起登录");
  return row;
}

/* ── 网络请求 ────────────────────────────────────────────────── */

async function readJson(res, what) {
  const text = await res.text().catch(function () { return ""; });
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {}
  if (!res.ok) {
    throw new SocialError(what + "失败（HTTP " + res.status + "）", 502);
  }
  return data;
}

async function postForm(url, fields) {
  return readJson(await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      // GitHub 的 token 端点只有在显式 Accept 时才回 JSON。
      accept: "application/json"
    },
    body: new URLSearchParams(fields).toString()
  }), "向平台换取令牌");
}

async function getUserInfo(url, accessToken) {
  return readJson(await fetch(url, {
    headers: {
      authorization: "Bearer " + accessToken,
      accept: "application/json",
      // GitHub API 强制要求 User-Agent，缺了会直接 403。
      "user-agent": "ZFSN-Voice/1.0"
    }
  }), "读取平台账号信息");
}

function safeName(value, fallback) {
  const v = C.validateDisplayName(String(value || "").trim());
  return v.ok ? v.value : fallback;
}

async function finishGoogle(env, cfg, code, redirectUri, verifier) {
  const token = await postForm(cfg.token, {
    grant_type: "authorization_code",
    code: code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code_verifier: verifier
  });
  if (!token.access_token) throw new SocialError("Google 没有返回访问令牌", 502);
  const me = await getUserInfo("https://openidconnect.googleapis.com/v1/userinfo", token.access_token);
  if (!me.sub) throw new SocialError("Google 没有返回账号标识", 502);
  if (me.email_verified === false) throw new SocialError("Google 邮箱尚未验证，不能登录", 403);
  return {
    provider: "google",
    subject: String(me.sub),
    email: String(me.email || ""),
    displayName: safeName(me.name || me.email, "Google 用户")
  };
}

async function githubPrimaryEmail(token) {
  try {
    const list = await getUserInfo("https://api.github.com/user/emails", token);
    if (!Array.isArray(list)) return "";
    const verified = list.filter(function (e) { return e && e.verified && e.email; });
    const primary = verified.filter(function (e) { return e.primary; })[0] || verified[0];
    return primary ? String(primary.email) : "";
  } catch (_) {
    // 用户没公开邮箱或没授权 user:email 时，邮箱只是可选资料，不影响登录。
    return "";
  }
}

async function finishGithub(env, cfg, code, redirectUri) {
  const token = await postForm(cfg.token, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code: code,
    redirect_uri: redirectUri
  });
  if (!token.access_token) {
    throw new SocialError("GitHub 没有返回访问令牌" +
      (token.error_description ? "：" + String(token.error_description).slice(0, 80) : ""), 502);
  }
  const me = await getUserInfo("https://api.github.com/user", token.access_token);
  if (!me.id) throw new SocialError("GitHub 没有返回账号标识", 502);
  let email = typeof me.email === "string" ? me.email : "";
  if (!email) email = await githubPrimaryEmail(token.access_token);
  return {
    provider: "github",
    subject: String(me.id),
    email: email,
    displayName: safeName(me.name || me.login, "GitHub 用户")
  };
}

async function finishSteam(env, url) {
  const params = url.searchParams;
  if (params.get("openid.mode") !== "id_res") throw new SocialError("Steam 登录被取消或返回不完整");
  const form = new URLSearchParams();
  for (const [k, v] of params) {
    if (k.indexOf("openid.") === 0) form.append(k, v);
  }
  form.set("openid.mode", "check_authentication");
  const text = await (await fetch("https://steamcommunity.com/openid/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString()
  })).text();
  if (!/(^|\n)is_valid:true(\n|$)/.test(text)) throw new SocialError("Steam 登录校验失败", 403);
  const claimed = params.get("openid.claimed_id") || "";
  const m = /\/id\/(\d{17})$/.exec(claimed);
  if (!m) throw new SocialError("Steam 没有返回有效的 SteamID", 502);
  let name = "Steam 用户";
  // 可选：配置 Steam Web API Key 后读取昵称；失败不影响登录。
  if (env.STEAM_API_KEY) {
    try {
      const d = await readJson(await fetch(
        "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=" +
        encodeURIComponent(env.STEAM_API_KEY) + "&steamids=" + m[1]
      ), "读取 Steam 资料");
      const p = d && d.response && d.response.players && d.response.players[0];
      if (p && p.personaname) name = safeName(p.personaname, name);
    } catch (_) {}
  }
  return { provider: "steam", subject: m[1], email: "", displayName: name };
}

/* ── 对外：发起 / 完成 ───────────────────────────────────────── */

export async function startSocialLogin(env, request, provider, invite, returnTo) {
  await ensureSocialSchema(env);
  const cfg = providerConfig(env, provider);
  const callback = new URL(request.url);
  callback.pathname = "/api/voice/social/" + provider + "/callback";
  callback.search = "";
  const redirectUri = callback.toString();
  // 回环回调（客户端）只存规范化后的白名单地址；网页登录不传该参数。
  const loopback = normalizeLoopbackReturnTo(returnTo) || "";
  const stateInfo = await putState(env, request, provider, invite, { returnTo: loopback });
  let target;

  if (provider === "google") {
    const u = new URL(cfg.authorize);
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", cfg.scope);
    u.searchParams.set("state", stateInfo.state);
    u.searchParams.set("code_challenge", await pkceChallenge(stateInfo.verifier));
    u.searchParams.set("code_challenge_method", "S256");
    u.searchParams.set("prompt", "select_account");
    target = u.toString();
  } else if (provider === "github") {
    const u = new URL(cfg.authorize);
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("scope", cfg.scope);
    u.searchParams.set("state", stateInfo.state);
    u.searchParams.set("allow_signup", "true");
    target = u.toString();
  } else {
    const returnTo = redirectUri + "?state=" + encodeURIComponent(stateInfo.state);
    const u = new URL("https://steamcommunity.com/openid/login");
    u.searchParams.set("openid.ns", "http://specs.openid.net/auth/2.0");
    u.searchParams.set("openid.mode", "checkid_setup");
    u.searchParams.set("openid.return_to", returnTo);
    u.searchParams.set("openid.realm", callback.origin);
    u.searchParams.set("openid.identity", "http://specs.openid.net/auth/2.0/identifier_select");
    u.searchParams.set("openid.claimed_id", "http://specs.openid.net/auth/2.0/identifier_select");
    target = u.toString();
  }
  return { url: target, cookie: stateInfo.cookie };
}

async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let bin = "";
  new Uint8Array(digest).forEach(function (b) { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export async function finishSocialLogin(env, request, provider, url) {
  await ensureSocialSchema(env);
  const cfg = providerConfig(env, provider);
  const state = url.searchParams.get("state") || "";
  const stateRow = await takeState(env, request, provider, state);
  if (url.searchParams.get("error")) {
    throw new SocialError("平台登录被取消：" + String(url.searchParams.get("error_description") || url.searchParams.get("error")).slice(0, 120));
  }
  const callback = new URL(request.url);
  callback.pathname = "/api/voice/social/" + provider + "/callback";
  callback.search = "";
  const redirectUri = callback.toString();

  if (provider === "steam") {
    return { identity: await finishSteam(env, url), invite: stateRow.invite || "",
      returnTo: stateRow.return_to || "", stateCookie: clearStateCookie(request) };
  }
  if (provider === "github") {
    const code = url.searchParams.get("code");
    if (!code) throw new SocialError("GitHub 没有返回授权码");
    return { identity: await finishGithub(env, cfg, code, redirectUri), invite: stateRow.invite || "",
      returnTo: stateRow.return_to || "", stateCookie: clearStateCookie(request) };
  }
  const code = url.searchParams.get("code");
  if (!code) throw new SocialError("平台没有返回授权码");
  const verifier = stateRow.verifier || "";
  const identity = await finishGoogle(env, cfg, code, redirectUri, verifier);
  return { identity, invite: stateRow.invite || "", returnTo: stateRow.return_to || "",
    stateCookie: clearStateCookie(request) };
}

/* ── 身份 / pending ──────────────────────────────────────────── */

export async function findIdentity(env, identity) {
  return env.DB.prepare(
    "SELECT u.*, i.provider AS identity_provider, i.subject AS identity_subject, " +
    "i.email AS identity_email, i.display_name AS identity_display_name " +
    "FROM voice_identities i JOIN voice_users u ON u.id = i.user_id " +
    "WHERE i.provider = ? AND i.subject = ?"
  ).bind(identity.provider, identity.subject).first();
}

export async function linkIdentity(env, userId, identity) {
  const existing = await env.DB.prepare(
    "SELECT user_id FROM voice_identities WHERE provider = ? AND subject = ?"
  ).bind(identity.provider, identity.subject).first();
  if (existing && existing.user_id !== userId) {
    return { ok: false, conflict: true };
  }
  await env.DB.prepare(
    "INSERT INTO voice_identities (provider, subject, user_id, email, display_name, created_at, last_login_at) " +
    "VALUES (?,?,?,?,?,?,?) " +
    "ON CONFLICT(provider, subject) DO UPDATE SET " +
    " email = excluded.email, display_name = excluded.display_name, last_login_at = excluded.last_login_at"
  ).bind(identity.provider, identity.subject, userId, identity.email || "",
    identity.displayName || "", Date.now(), Date.now()).run();
  return { ok: true };
}

export async function issuePending(env, request, identity, invite) {
  await ensureSocialSchema(env);
  const ticket = L.randomHex(24);
  const hash = await C.sha256Hex(ticket);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO voice_oauth_pending (ticket_hash, provider, subject, email, display_name, invite, created_at, exp, used) " +
    "VALUES (?,?,?,?,?,?,?,?,0)"
  ).bind(hash, identity.provider, identity.subject, identity.email || "",
    identity.displayName || "", String(invite || "").slice(0, 64), now, now + PENDING_TTL).run();
  return { cookie: pendingCookie(request, ticket) };
}

export async function takePending(env, request) {
  const ticket = C.parseCookies(request.headers.get("cookie") || "")[PENDING_COOKIE] || "";
  if (!ticket) return null;
  const hash = await C.sha256Hex(ticket);
  const row = await env.DB.prepare("SELECT * FROM voice_oauth_pending WHERE ticket_hash = ?")
    .bind(hash).first();
  if (!row || row.used || Number(row.exp) <= Date.now()) return null;
  const claimed = await env.DB.prepare(
    "UPDATE voice_oauth_pending SET used = 1 WHERE ticket_hash = ? AND used = 0"
  ).bind(hash).run();
  const changed = claimed && claimed.meta ? claimed.meta.changes : claimed && claimed.changes;
  if (!changed) return null;
  return {
    identity: {
      provider: row.provider,
      subject: row.subject,
      email: row.email || "",
      displayName: row.display_name || ""
    },
    invite: row.invite || ""
  };
}

/* 仅用于测试 / 诊断：不暴露到 HTTP。 */
export { STATE_COOKIE, PENDING_COOKIE, LABELS };
