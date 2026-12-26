/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 站点 / 镜像双向同步（内部端点 + 事件推送）
 *
 *  · 权威源：本站 zfsn-db；镜像 Worker 通过事件钩子 + 定时对账保持一致。
 *  · 鉴权：HMAC-SHA256，头 X-ZF-Timestamp（毫秒）+ X-ZF-Signature（hex）；
 *    时间戳偏差 ±5 分钟，签名错误 / 缺失一律 403，不回显期望签名。
 *  · 幂等：事件按 eventId 去重；写入按 id + updated_at 比较，旧版本丢弃；
 *    updated_at 大者胜，同毫秒以网站为准；软删 deleted_at。
 *
 *  端点（挂载在 /api/internal/sync/*）：
 *    GET  /api/internal/sync/snapshot?since=<ms>  增量导出
 *    POST /api/internal/sync/apply                  镜像回写（幂等 upsert）
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";

const FIVE_MIN = 5 * 60 * 1000;

function enc(s) { return new TextEncoder().encode(String(s)); }

/* ── HMAC ─────────────────────────────────────────────────────── */

function syncSecret(env) { return env.VOICE_SYNC_SECRET || ""; }

async function hmacDigest(env, message) {
  const key = await crypto.subtle.importKey("raw", enc(syncSecret(env)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(message)));
}

/** 计算签名（hex）。供推送侧使用。 */
export async function signSync(env, timestamp, body) {
  const digest = await hmacDigest(env, String(timestamp) + "\n" + body);
  return L.bytesToHex(digest);
}

/**
 * 校验内部请求签名。返回 { ok:true } 或 { ok:false, reason }。
 * 不区分「缺签名 / 时间戳过期 / 签名错误」，外部只看到 403。
 */
export async function verifySyncRequest(env, request, bodyText) {
  const ts = request.headers.get("X-ZF-Timestamp");
  const sig = request.headers.get("X-ZF-Signature");
  if (!ts || !sig) return { ok: false, reason: "missing" };
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return { ok: false, reason: "bad-ts" };
  if (Math.abs(Date.now() - tsNum) > FIVE_MIN) return { ok: false, reason: "expired" };
  if (!syncSecret(env)) return { ok: false, reason: "not-configured" };
  const expected = await signSync(env, ts, bodyText);
  if (!L.safeEqual(expected, String(sig))) return { ok: false, reason: "bad-sig" };
  return { ok: true };
}

/* ── 实体投影（剔除密码 / 口令 / 密钥引用等敏感字段） ────────────── */

const ENTITIES = {
  voice_users: {
    table: "voice_users",
    idCol: "id",
    columns: ["id", "username", "display_name", "avatar_ref", "avatar_color",
      "role", "status", "created_at", "last_login_at", "token_epoch"],
    updatedCol: null // 用 COALESCE(last_login_at, created_at)
  },
  channels: {
    table: "channels",
    idCol: "id",
    columns: ["id", "name", "descr", "icon", "backend", "server_id", "visibility",
      "allowed_users", "owner_id", "ord", "join_scope", "join_roles", "max_users",
      "revision", "created_at", "updated_at"]
  },
  channel_settings: {
    table: "channel_settings",
    idCol: "channel_id",
    columns: ["channel_id", "audio_json", "screen_json", "updated_at"]
  },
  self_hosted_servers: {
    table: "self_hosted_servers",
    idCol: "id",
    columns: ["id", "name", "host", "port", "tls", "screen_host",
      "status", "created_by", "created_at"],
    updatedCol: "created_at"
  },
  live_streams: {
    table: "live_streams",
    idCol: "id",
    columns: ["id", "owner_id", "channel_id", "title", "cover_ref", "status",
      "started_at", "ended_at", "last_heartbeat", "viewer_peak", "created_at", "updated_at"]
  }
};

function pick(row, cols) {
  const out = {};
  for (const c of cols) out[c] = row[c] == null ? null : row[c];
  return out;
}

function updatedAt(row, entity) {
  const def = ENTITIES[entity];
  if (!def.updatedCol) return Number(row.last_login_at || row.created_at || 0);
  return Number(row[def.updatedCol] || row.updated_at || 0);
}

/* ── 增量快照 ─────────────────────────────────────────────────── */

async function snapshotSince(env, since) {
  const records = [];
  let maxAt = Number(since) || 0;

  // voice_users：updated_at 用 COALESCE(last_login_at, created_at)
  const users = await env.DB.prepare(
    "SELECT *, COALESCE(last_login_at, created_at) AS _upd FROM voice_users " +
    "WHERE COALESCE(last_login_at, created_at) > ? ORDER BY _upd"
  ).bind(Number(since) || 0).all();
  for (const row of (users.results || [])) {
    records.push({ entity: "voice_users", id: row.id, record: pick(row, ENTITIES.voice_users.columns),
      updated_at: Number(row._upd) });
    maxAt = Math.max(maxAt, Number(row._upd));
  }

  for (const entity of ["channels", "channel_settings", "self_hosted_servers", "live_streams"]) {
    const def = ENTITIES[entity];
    const upCol = def.updatedCol || "updated_at";
    const rows = await env.DB.prepare(
      "SELECT * FROM " + def.table + " WHERE " + upCol + " > ? ORDER BY " + upCol
    ).bind(Number(since) || 0).all();
    for (const row of (rows.results || [])) {
      records.push({ entity, id: row[def.idCol], record: pick(row, def.columns),
        updated_at: Number(row[upCol] || 0) });
      maxAt = Math.max(maxAt, Number(row[upCol] || 0));
    }
  }
  return { cursor: maxAt, records };
}

/* ── 应用（幂等 upsert，updated_at 大者胜，同毫秒站点为准） ─────── */

async function applyEvent(env, event) {
  const def = ENTITIES[event.entity];
  if (!def) return { applied: false, reason: "unknown-entity" };
  const id = event.id;
  if (!id) return { applied: false, reason: "no-id" };

  // 幂等：eventId 去重
  const dup = await env.DB.prepare("SELECT event_id FROM sync_events WHERE event_id = ?")
    .bind(String(event.eventId)).first();
  if (dup) return { applied: false, reason: "duplicate" };

  if (event.type === "delete") {
    await env.DB.prepare("UPDATE " + def.table + " SET deleted_at = ? WHERE " + def.idCol + " = ?")
      .bind(Date.now(), id).run().catch(() => {});
    await recordEvent(env, event);
    return { applied: true };
  }

  const rec = event.record || {};
  const existing = await env.DB.prepare("SELECT * FROM " + def.table + " WHERE " + def.idCol + " = ?")
    .bind(id).first();
  if (existing) {
    const oldAt = updatedAt(existing, event.entity);
    const newAt = Number(event.updated_at || 0);
    // 同毫秒以网站为准：existing >= newAt 则丢弃镜像写入
    if (oldAt >= newAt) {
      await recordEvent(env, event);
      return { applied: false, reason: "stale" };
    }
    const sets = [];
    const args = [];
    for (const c of def.columns) {
      if (c === def.idCol) continue;
      sets.push(c + " = ?");
      args.push(rec[c] == null ? null : rec[c]);
    }
    args.push(id);
    await env.DB.prepare("UPDATE " + def.table + " SET " + sets.join(", ") + " WHERE " + def.idCol + " = ?")
      .bind(...args).run();
  } else {
    const cols = def.columns;
    const marks = cols.map(() => "?").join(", ");
    const args = cols.map(c => (rec[c] == null ? null : rec[c]));
    let insertCols = cols;
    let insertArgs = args;
    // voice_users.password_rec 为 NOT NULL 且属敏感字段、不在快照投影列内；
    // 镜像回写的新游客账号补一个占位口令记录，站点侧从不以游客口令登录。
    if (event.entity === "voice_users") {
      insertCols = [...cols, "password_rec"];
      insertArgs = [...args, rec.password_rec == null ? '{"salt":"","hash":"guest","iter":0}' : rec.password_rec];
    }
    await env.DB.prepare("INSERT INTO " + def.table + " (" + insertCols.join(", ") + ") VALUES (" + insertCols.map(() => "?").join(", ") + ")")
      .bind(...insertArgs).run();
  }
  await recordEvent(env, event);
  return { applied: true };
}

async function recordEvent(env, event) {
  await env.DB.prepare(
    "INSERT INTO sync_events (event_id, entity, record_id, updated_at, received_at) " +
    "VALUES (?,?,?,?,?)"
  ).bind(String(event.eventId), event.entity, String(event.id || ""),
    Number(event.updated_at || 0), Date.now()).run().catch(() => {});
}

/* ── 对外：HTTP 分发 ────────────────────────────────────────────── */

function fail403() { return L.fail("内部同步请求未通过鉴权", 403); }

export async function handleSyncAPI(request, env, ctx, url) {
  const p = url.pathname;
  const m = request.method.toUpperCase();

  let bodyText = "";
  if (m === "POST") {
    bodyText = await request.text();
  }
  const auth = await verifySyncRequest(env, request, bodyText);
  if (!auth.ok) return fail403();

  if (p === "/api/internal/sync/snapshot" && m === "GET") {
    const since = Number(url.searchParams.get("since") || 0);
    const snap = await snapshotSince(env, since);
    return L.json({ ok: true, cursor: snap.cursor, records: snap.records });
  }

  if (p === "/api/internal/sync/apply" && m === "POST") {
    let body;
    try { body = JSON.parse(bodyText || "{}"); } catch (_) { return L.fail("请求内容无效", 400); }
    const events = Array.isArray(body.events) ? body.events : [];
    const applied = [];
    for (const ev of events) {
      const r = await applyEvent(env, ev);
      if (r.applied) applied.push(ev.eventId);
    }
    return L.json({ ok: true, applied: applied.length, skipped: events.length - applied.length });
  }

  return null;
}

/* ── 事件推送（本站写操作成功后挂载） ────────────────────────────── */

/** 构造一条同步事件（eventId 幂等键）。 */
export function buildSyncEvent(type, entity, id, record, updatedAt) {
  return {
    eventId: L.randomHex(16),
    type: type, // upsert | delete
    entity: entity,
    id: id,
    record: record,
    updated_at: Number(updatedAt) || Date.now(),
    at: Date.now()
  };
}

/**
 * 推送事件到镜像 Worker 的 /internal/sync/event。镜像地址未配置时静默跳过。
 * 生产用 ctx.waitUntil 不拖慢响应；本地测试传不带 waitUntil 的 ctx，同步等待便于断言。
 */
export async function pushSyncEvent(env, ctx, event) {
  const base = (env.VOICE_SYNC_MIRROR_BASE || "").replace(/\/+$/, "");
  if (!base) return;
  const body = JSON.stringify(event);
  const ts = String(Date.now());
  const sig = await signSync(env, ts, body);
  const job = fetch(base + "/internal/sync/event", {
    method: "POST",
    headers: { "content-type": "application/json", "X-ZF-Timestamp": ts, "X-ZF-Signature": sig },
    body
  }).catch(function (e) { console.warn("[voice-sync] 推送事件失败: %s", e && e.message); });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
  else await job;
}
