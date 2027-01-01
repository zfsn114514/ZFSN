/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 站点 / 镜像互信 JWT（HS256）
 *
 *  本地客户端通过 Bearer 携带镜像（或站点）签发的互信令牌访问站点接口。
 *  本模块只负责 JWT 的签发与校验，不碰 Cookie 会话；Cookie 登录路径完全保留。
 *
 *  claims：{ iss:"zfvoice", sub:userId, role, name, ep, iat, exp, jti }
 *  · iss 必须为 "zfvoice"；
 *  · exp 必须未过期；
 *  · ep（令牌纪元）必须与 voice_users.token_epoch 一致，改密/封禁 +1 后旧令牌 401；
 *  · 轮换期允许 VOICE_TRUST_SECRET 与 VOICE_TRUST_SECRET_PREV 双密钥并存。
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import { avatarColorFor, guestDisplayName, validateDisplayName } from "./voice-core.js";

const TRUST_ISSUER = "zfvoice";
const LOCAL_ISSUER = "zfvoice-local";
const LOCAL_SCOPE = "local-token";
const LOCAL_TTL_SECONDS = 12 * 3600;
const SKEW_SECONDS = 60;

function enc(s) { return new TextEncoder().encode(String(s)); }

function b64urlEncode(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const t = String(s).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "===".slice((t.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 轮换期双密钥：主密钥在前，旧密钥在后。 */
function trustSecrets(env) {
  const secrets = [];
  if (env && env.VOICE_TRUST_SECRET) secrets.push(env.VOICE_TRUST_SECRET);
  if (env && env.VOICE_TRUST_SECRET_PREV) secrets.push(env.VOICE_TRUST_SECRET_PREV);
  return secrets;
}

/** 取出 Authorization: Bearer <token>；无 Bearer 返回 null。 */
export function bearerToken(request) {
  const h = String((request.headers.get("authorization") || "")).trim();
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1] : null;
}

/**
 * 校验互信 JWT，返回 claims；校验失败（签名/算法/iss/exp/nbf）返回 null。
 * 不做数据库查询，便于单测复用。
 */
export async function verifyTrustJwt(env, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch (_) { return null; }
  if (!header || !payload || header.alg !== "HS256") return null;

  const secrets = trustSecrets(env);
  if (!secrets.length) return null;
  const expected = b64urlDecode(parts[2]);
  let good = false;
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", enc(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (await crypto.subtle.verify("HMAC", key, expected, enc(parts[0] + "." + parts[1]))) {
      good = true; break;
    }
  }
  if (!good) return null;

  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== TRUST_ISSUER) return null;
  if (!payload.sub) return null;
  if (payload.exp != null && Number(payload.exp) <= now) return null;
  if (payload.nbf != null && Number(payload.nbf) > now + SKEW_SECONDS) return null;
  return payload;
}

/**
 * 镜像账号自动开户（兜底，2027-01）。
 *
 * 背景：镜像（控制平面）签发的互信 JWT 与站点共用 VOICE_TRUST_SECRET，
 * 签名本身即凭证。正常路径下镜像定时对账（reconcile）会把账号 upsert 进
 * voice_users，但最长要等一个对账周期（10 分钟），且依赖镜像侧同步密钥；
 * 新注册的用户登录后立刻调站点接口就会 401 被踢回登录页。
 *
 * 这里在「JWT 合法但站点还没有该用户」时按 JWT 声明即时开户，让客户端
 * 登录后立即可用；username 等资料随后由对账 upsert 修正（last_login_at
 * 留空保证 COALESCE(last_login_at, created_at) 不会压住镜像的写入）。
 * 只接受 user/guest 角色（镜像登录端点也只签发这两种），绝不自动授 admin。
 */
const MIRROR_PROVISION_PASSWORD_REC = '{"salt":"","hash":"guest","iter":0}';

async function provisionFromMirrorJwt(env, claims) {
  const sub = String(claims.sub || "");
  // 镜像账号 id 是 UUIDv7；站点自己签发的 JWT（社交回环交换）sub 一定已有
  // 用户行，不会走到这里。防御性校验一下格式，避免拿声明乱写库。
  if (!/^[0-9a-fA-F-]{10,64}$/.test(sub)) return null;
  const role = claims.role === "guest" ? "guest" : "user";
  const username = ("m_" + sub.replace(/[^0-9a-f]/gi, "").toLowerCase()).slice(0, 20);
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return null;
  const nameCheck = validateDisplayName(String(claims.name || "").trim());
  const displayName = nameCheck.ok ? nameCheck.value
    : (role === "guest" ? guestDisplayName() : "ZFVoice 用户");
  const epoch = Number(claims.ep) || 0;
  try {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO voice_users " +
      "(id, username, display_name, avatar_color, password_rec, role, status, " +
      " created_at, last_login_at, token_epoch) " +
      "VALUES (?,?,?,?,?,?, 'active', ?, NULL, ?)"
    ).bind(sub, username, displayName, avatarColorFor(username),
      MIRROR_PROVISION_PASSWORD_REC, role, Date.now(), epoch).run();
    console.log("[voice] mirror user provisioned:", username, "role=" + role,
      "sub=" + sub.slice(0, 8));
  } catch (e) {
    console.warn("[voice] mirror provision failed:", e && e.message);
    return null;
  }
  return env.DB.prepare("SELECT * FROM voice_users WHERE id = ?").bind(sub).first();
}

/**
 * 从 Bearer 头解析令牌并加载用户；ep 不匹配 / 账号不存在 / 已停用一律返回 null。
 * 返回 voice_users 行（含 token_epoch）。
 */
export async function userFromTrustJwt(env, request) {
  const token = bearerToken(request);
  if (!token) return null;
  const claims = await verifyTrustJwt(env, token);
  if (!claims) return null;
  let row = await env.DB.prepare("SELECT * FROM voice_users WHERE id = ?")
    .bind(String(claims.sub)).first();
  if (!row) row = await provisionFromMirrorJwt(env, claims);
  if (!row) return null;
  if (row.status !== "active") return null;
  const epoch = Number(row.token_epoch || 0);
  if (Number(claims.ep) !== epoch) return null;
  return row;
}

/**
 * 签发互信 JWT（社交回环交换 / 镜像登录场景使用）。
 * ttlMs 默认 30 天。
 */
export async function signTrustJwt(env, user, opts) {
  const secret = env.VOICE_TRUST_SECRET;
  if (!secret) throw new Error("VOICE_TRUST_SECRET 未配置");
  const now = Math.floor(Date.now() / 1000);
  const ttl = (opts && opts.ttlMs) || 30 * 24 * 3600 * 1000;
  const payload = {
    iss: TRUST_ISSUER,
    sub: user.id,
    role: user.role || "user",
    name: user.display_name || "",
    ep: Number(user.token_epoch || 0),
    iat: now,
    exp: now + Math.floor(ttl / 1000),
    jti: L.randomHex(16)
  };
  const header = b64urlEncode(enc(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64urlEncode(enc(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", enc(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(header + "." + body)));
  return header + "." + body + "." + b64urlEncode(sig);
}

/**
 * 签发「本机会话凭证」（给 127.0.0.1:7882 换 LiveKit 令牌用）。
 *
 * 与互信 JWT 共用 VOICE_TRUST_SECRET，但 iss / scope 独立，
 * 因此 verifyTrustJwt 会拒绝它，不能拿去访问站点 API。
 * 有效期 12 小时，只存客户端内存、不落盘；密钥缺失时返回 null
 * 而不是抛错，避免影响 /api/voice/me 的主流程。
 */
export async function signLocalSessionJwt(env, user) {
  const secret = env && env.VOICE_TRUST_SECRET;
  if (!secret || !user || !user.id) return null;
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: LOCAL_ISSUER,
    scope: LOCAL_SCOPE,
    sub: user.id,
    role: user.role || "user",
    name: user.display_name || "",
    ep: Number(user.token_epoch || 0),
    iat: now,
    exp: now + LOCAL_TTL_SECONDS,
    jti: L.randomHex(16)
  };
  const header = b64urlEncode(enc(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64urlEncode(enc(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", enc(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(header + "." + body)));
  return header + "." + body + "." + b64urlEncode(sig);
}

/** 校验本机会话凭证；轮换期兼容双密钥，失败返回 null。 */
export async function verifyLocalSessionJwt(env, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch (_) { return null; }
  if (!header || !payload || header.alg !== "HS256") return null;
  const secrets = trustSecrets(env);
  if (!secrets.length) return null;
  const expected = b64urlDecode(parts[2]);
  let good = false;
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", enc(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (await crypto.subtle.verify("HMAC", key, expected, enc(parts[0] + "." + parts[1]))) {
      good = true; break;
    }
  }
  if (!good) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== LOCAL_ISSUER) return null;
  if (payload.scope !== LOCAL_SCOPE) return null;
  if (!payload.sub) return null;
  if (!payload.exp || Number(payload.exp) <= now) return null;
  if (payload.iat != null && Number(payload.iat) > now + SKEW_SECONDS) return null;
  return payload;
}

/* ── 社交回环地址白名单 ──────────────────────────────────────── */

/**
 * 校验回环回调地址：仅允许 http://127.0.0.1:<port>/zfvoice/callback，
 * 端口必须在 49152–65535。合法返回规范化后的 origin+pathname，否则 null。
 */
export function normalizeLoopbackReturnTo(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(String(raw)); } catch (_) { return null; }
  if (u.protocol !== "http:") return null;
  if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return null;
  const port = Number(u.port);
  if (!Number.isFinite(port) || port < 49152 || port > 65535) return null;
  if (u.pathname !== "/zfvoice/callback") return null;
  return u.origin + u.pathname;
}
