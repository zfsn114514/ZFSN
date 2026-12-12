/* ============================================================
 * 管理后台「记住登录 / 自动登录」。
 *
 * 不保存明文密码：登录成功后签发一枚 30 天的随机令牌，
 * 浏览器只拿到 HttpOnly Cookie，D1 只保存 SHA-256 哈希。
 * 改密码时清空 sessions + admin_remember，所有设备立即失效。
 * ============================================================ */

import * as L from "./lib.js";
import { parseCookies, sha256Hex } from "./voice-core.js";

const COOKIE = "zf_admin_remember";
const TTL = 30 * 24 * 60 * 60 * 1000;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS admin_remember (
  token_hash   TEXT PRIMARY KEY,
  username     TEXT NOT NULL,
  ip           TEXT,
  ua           TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  exp          INTEGER NOT NULL,
  revoked      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_admin_remember_exp
  ON admin_remember(exp, revoked);
`;

let schemaPromise = null;

async function ensureSchema(env) {
  if (!env || !env.DB || typeof env.DB.exec !== "function") return false;
  if (schemaPromise) return schemaPromise;
  schemaPromise = env.DB.exec(SCHEMA_SQL)
    .then(function () { return true; })
    .catch(function (err) {
      schemaPromise = null;
      try { console.warn("admin remember schema failed:", err && err.message ? err.message : err); } catch (_) {}
      return false;
    });
  return schemaPromise;
}

function randomToken() {
  return "ar" + L.randomHex(32);
}

async function tokenHash(token) {
  return await sha256Hex("zfsn-admin-remember|" + String(token || ""));
}

function cookieDomain(request) {
  try {
    const host = new URL(request.url).hostname;
    if (host === "zfsnnb.dpdns.org" || host.endsWith(".zfsnnb.dpdns.org")) {
      return "; Domain=.zfsnnb.dpdns.org";
    }
  } catch (_) {}
  return "";
}

function secureCookie(request) {
  try { return new URL(request.url).protocol === "https:" ? "; Secure" : ""; }
  catch (_) { return ""; }
}

function cookie(request, token, ttl) {
  return COOKIE + "=" + encodeURIComponent(token) +
    "; Path=/; HttpOnly; SameSite=Lax" +
    (ttl ? "; Max-Age=" + Math.floor(ttl / 1000) : "; Max-Age=0") +
    cookieDomain(request) + secureCookie(request);
}

export function clearRememberCookie(request) {
  return cookie(request, "", 0);
}

export function rememberCookie(request, token, ttl) {
  return cookie(request, token, ttl || TTL);
}

export async function issueRemember(env, request, username, ua) {
  await ensureSchema(env);
  const token = randomToken();
  const hash = await tokenHash(token);
  const now = Date.now();
  const exp = now + TTL;
  await env.DB.prepare(
    "INSERT INTO admin_remember " +
    "(token_hash, username, ip, ua, created_at, last_used_at, exp, revoked) " +
    "VALUES (?,?,?,?,?,?,?,0)"
  ).bind(hash, String(username || "ZFSN"), L.clientIP(request) || "", String(ua || "").slice(0, 120), now, now, exp).run();
  try {
    await env.DB.prepare("DELETE FROM admin_remember WHERE exp < ? OR revoked = 1")
      .bind(now - 7 * 864e5).run();
  } catch (_) {}
  return { token, exp, ttl: TTL };
}

/**
 * 用长效 Cookie 换一张 12 小时的管理员会话。
 * 每次兑换都轮换令牌，旧令牌立即作废，降低被重放的风险。
 */
export async function consumeRemember(env, request, ua) {
  const token = parseCookies(request.headers.get("cookie"))[COOKIE];
  if (!token) return null;
  await ensureSchema(env);
  const hash = await tokenHash(token);
  const row = await env.DB.prepare(
    "SELECT username, exp, revoked FROM admin_remember WHERE token_hash = ?"
  ).bind(hash).first();
  if (!row || Number(row.revoked) || Number(row.exp) < Date.now()) return null;

  const now = Date.now();
  await env.DB.prepare(
    "UPDATE admin_remember SET revoked = 1, last_used_at = ? WHERE token_hash = ? AND revoked = 0"
  ).bind(now, hash).run();

  const nextToken = randomToken();
  const nextHash = await tokenHash(nextToken);
  const exp = now + TTL;
  await env.DB.prepare(
    "INSERT INTO admin_remember " +
    "(token_hash, username, ip, ua, created_at, last_used_at, exp, revoked) " +
    "VALUES (?,?,?,?,?,?,?,0)"
  ).bind(nextHash, row.username || "ZFSN", L.clientIP(request) || "", String(ua || "").slice(0, 120), now, now, exp).run();

  return { username: row.username || "ZFSN", token: nextToken, exp, ttl: TTL };
}

export async function revokeRemember(env, request) {
  const token = parseCookies(request.headers.get("cookie"))[COOKIE];
  if (!token) return;
  try {
    await ensureSchema(env);
    await env.DB.prepare("DELETE FROM admin_remember WHERE token_hash = ?")
      .bind(await tokenHash(token)).run();
  } catch (_) {}
}

export async function revokeAllRemember(env) {
  try {
    await ensureSchema(env);
    await env.DB.prepare("DELETE FROM admin_remember").run();
  } catch (_) {}
}

export { COOKIE as ADMIN_REMEMBER_COOKIE, TTL as ADMIN_REMEMBER_TTL };
