/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 直播（客户端内推 LiveKit，网页端可观看）
 *
 *  · 房间名前缀 live-<id>，与语音频道 channelId 不冲突。
 *  · 开播：POST /api/voice/live              登记，返回 { liveId, room }
 *  · 心跳：POST /api/voice/live/{id}/heartbeat 仅主播 / 管理员，刷新 last_heartbeat
 *  · 列表：GET  /api/voice/live             在线直播（断流 90 秒判结束）
 *  · 观众令牌：POST /api/voice/live/{id}/token  仅订阅（canPublish=false）
 *  · 结束：PATCH /api/voice/live/{id}        仅主播 / 管理员
 *
 *  媒体链路（LiveKit 令牌参数）与语音房间保持一致，本模块只做登记与观众令牌。
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import * as C from "./voice-core.js";
import { currentUser, getSettings, audit } from "./voice-auth.js";

const STALE_MS = 90 * 1000;            // 断流 90 秒判结束
const VIEWER_SOFT_CAP = 20;            // 观众软上限（服务端在签发令牌时拦截）
const VIEWER_TTL_MS = 90 * 1000;       // 活跃观众判定窗口（与断流窗口一致）

function err(msg, status) { return L.fail(msg, status || 400); }
function ok(data, status) {
  return L.json(Object.assign({ ok: true }, data || {}), status || 200);
}

function enc(s) { return new TextEncoder().encode(String(s)); }

function b64url(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 观众令牌：仅订阅，不发布、不传数据。 */
async function viewerLivekitToken(env, user, room) {
  const apiKey = env.LIVEKIT_API_KEY || "";
  const secret = env.LIVEKIT_API_SECRET || "";
  if (!apiKey || !secret) return { error: "未配置 LiveKit API Key / Secret" };
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    iss: apiKey, sub: user.id, nbf: now - 10, exp: now + 3600,
    name: user.display_name,
    video: { roomJoin: true, room: room, canPublish: false, canSubscribe: true,
      canPublishData: false, canUpdateOwnMetadata: false },
    metadata: JSON.stringify({ role: user.role, liveViewer: true })
  }));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(header + "." + payload)));
  let bin = "";
  for (let i = 0; i < sig.length; i++) bin += String.fromCharCode(sig[i]);
  return { token: header + "." + payload + "." + btoa(bin)
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
}

function publicStream(row) {
  return {
    liveId: row.id,
    room: "live-" + row.id,
    title: row.title,
    ownerId: row.owner_id,
    ownerName: row.owner_name || "",
    channelId: row.channel_id || null,
    startedAt: Number(row.started_at || 0),
    viewerPeak: Number(row.viewer_peak || 0),
    viewerSoftCap: VIEWER_SOFT_CAP
  };
}

/**
 * 把超过 90 秒未心跳、仍标 live 的行真正置为 ended。
 * 列表 / 详情查询前调用；重复查询幂等（已 ended 的行不会再被更新）。
 */
async function expireStale(env, now) {
  await env.DB.prepare(
    "UPDATE live_streams SET status = 'ended', ended_at = ?, updated_at = ? " +
    "WHERE status = 'live' AND (last_heartbeat IS NULL OR last_heartbeat < ?)"
  ).bind(now, now, now - STALE_MS).run();
  // 清理已结束直播的观众登记（只删 ended 行对应的记录）。
  await env.DB.prepare(
    "DELETE FROM live_viewers WHERE live_id IN (" +
    "SELECT id FROM live_streams WHERE status = 'ended' AND ended_at IS NOT NULL)"
  ).run();
}

async function activeStream(env, id) {
  const now = Date.now();
  await expireStale(env, now);
  const row = await env.DB.prepare(
    "SELECT s.*, u.display_name AS owner_name FROM live_streams s " +
    "LEFT JOIN voice_users u ON u.id = s.owner_id " +
    "WHERE s.id = ? AND s.deleted_at IS NULL"
  ).bind(id).first();
  if (!row) return null;
  if (row.status !== "live") return null;
  return row;
}

async function activeViewerCount(env, liveId, now) {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM live_viewers WHERE live_id = ? AND last_seen > ?"
  ).bind(liveId, now - VIEWER_TTL_MS).first();
  return Number(r && r.c || 0);
}

export async function handleLiveAPI(request, env, ctx, url) {
  const p = url.pathname;
  const m = request.method.toUpperCase();

  /* ── 列表（匿名可读，先收敛过期直播） ────────────────────────── */
  if (p === "/api/voice/live" && m === "GET") {
    await expireStale(env, Date.now());
    const rows = await env.DB.prepare(
      "SELECT s.*, u.display_name AS owner_name FROM live_streams s " +
      "LEFT JOIN voice_users u ON u.id = s.owner_id " +
      "WHERE s.status = 'live' AND s.deleted_at IS NULL " +
      "AND (s.last_heartbeat IS NULL OR s.last_heartbeat > ?) " +
      "ORDER BY s.started_at DESC"
    ).bind(Date.now() - STALE_MS).all();
    const items = (rows.results || []).map(publicStream);
    return ok({ items });
  }

  /* ── 其余接口都需要登录 ─────────────────────────────────────── */
  const user = await currentUser(env, request);
  if (!user || user.status !== "active") return err("请先登录 ZF语音", 401);

  const settings = await getSettings(env);
  if (settings.allowUserLive === false) return err("当前未开放直播", 403);

  /* ── 开播登记 ──────────────────────────────────────────────── */
  if (p === "/api/voice/live" && m === "POST") {
    if (user.role === "guest") return err("游客身份不能开播", 403);
    const body = await L.readJSON(request, 512 * 1024).catch(() => null);
    const title = C.validateDisplayName(body && body.title);
    if (!title.ok) return err("请填写直播标题");
    // 每人同时 1 路
    const ongoing = await env.DB.prepare(
      "SELECT id FROM live_streams WHERE owner_id = ? AND status = 'live' AND deleted_at IS NULL " +
      "AND (last_heartbeat IS NULL OR last_heartbeat > ?)"
    ).bind(user.id, Date.now() - STALE_MS).first();
    if (ongoing) return err("你已经在直播中，请先结束当前直播", 409);

    const id = L.randomHex(16);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO live_streams (id, owner_id, channel_id, title, status, started_at, " +
      "last_heartbeat, viewer_peak, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
    ).bind(id, user.id, body && body.channelId ? String(body.channelId).slice(0, 64) : null,
      title.value, "live", now, now, 0, now, now).run();
    await audit(env, ctx, request, user.username, "live.start", id, { title: title.value });
    return ok({ liveId: id, room: "live-" + id }, 201);
  }

  const hbMatch = p.match(/^\/api\/voice\/live\/([^/]+)\/heartbeat$/);
  const tokMatch = p.match(/^\/api\/voice\/live\/([^/]+)\/token$/);
  const patchMatch = p.match(/^\/api\/voice\/live\/([^/]+)$/);
  if (!hbMatch && !tokMatch && !patchMatch) return null;
  const id = decodeURIComponent((hbMatch && hbMatch[1]) || (tokMatch && tokMatch[1]) || patchMatch[1]);

  const stream = await activeStream(env, id);
  if (!stream) return err("直播不存在或已结束", 404);

  /* ── 心跳上报（仅主播 / 管理员；游客 403） ──────────────────── */
  if (hbMatch && m === "POST") {
    if (stream.owner_id !== user.id && user.role !== "admin") {
      return err("只有主播或管理员可以上报心跳", 403);
    }
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE live_streams SET last_heartbeat = ?, updated_at = ? WHERE id = ?"
    ).bind(now, now, id).run();
    return ok({ liveId: id, heartbeat: now });
  }

  /* ── 结束直播（仅主播 / 管理员） ────────────────────────────── */
  if (patchMatch && m === "PATCH") {
    if (stream.owner_id !== user.id && user.role !== "admin") {
      return err("只有主播或管理员可以结束直播", 403);
    }
    await env.DB.prepare(
      "UPDATE live_streams SET status = 'ended', ended_at = ?, updated_at = ? WHERE id = ?"
    ).bind(Date.now(), Date.now(), id).run();
    await env.DB.prepare("DELETE FROM live_viewers WHERE live_id = ?").bind(id).run();
    await audit(env, ctx, request, user.username, "live.end", id, {});
    return ok({ liveId: id });
  }

  /* ── 观众令牌（仅订阅，软上限 20） ──────────────────────────── */
  if (tokMatch && m === "POST") {
    const now = Date.now();
    const existing = await env.DB.prepare(
      "SELECT 1 AS x FROM live_viewers WHERE live_id = ? AND user_id = ?"
    ).bind(id, user.id).first();
    const count = await activeViewerCount(env, id, now);
    if (!existing && count >= VIEWER_SOFT_CAP) {
      return err("本场直播观众已达上限（" + VIEWER_SOFT_CAP + " 人），请稍后再试", 429);
    }
    await env.DB.prepare(
      "INSERT INTO live_viewers (live_id, user_id, last_seen) VALUES (?,?,?) " +
      "ON CONFLICT(live_id, user_id) DO UPDATE SET last_seen = excluded.last_seen"
    ).bind(id, user.id, now).run();
    const newCount = existing ? count : count + 1;
    await env.DB.prepare(
      "UPDATE live_streams SET viewer_peak = MAX(viewer_peak, ?) WHERE id = ?"
    ).bind(newCount, id).run();

    const tok = await viewerLivekitToken(env, user, "live-" + id);
    if (tok.error) return err(tok.error, 503);
    const livekitUrl = env.VOICE_LIVEKIT_URL || "wss://voice.zfsnnb.dpdns.org";
    return ok({ token: tok.token, room: "live-" + id, subscriber: true, livekitUrl: livekitUrl,
      viewerCount: newCount, viewerSoftCap: VIEWER_SOFT_CAP });
  }

  return null;
}
