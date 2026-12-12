/* ============================================================
 * 游戏公共底座：ZF 语音登录、跨子域游戏会话、战绩榜、PK WebSocket 入口
 *
 * 身份策略：
 *   · 浏览器在 www / apex 登录 ZF 语音后，/api/games/session 会额外下发
 *     一个 Domain=.zfsnnb.dpdns.org 的 zf_game_sid；
 *   · games.zfsnnb.dpdns.org 也能带这个 Cookie 调 /api/games/*，
 *     这样打字页和扫雷页共用同一个公开战绩身份；
 *   · 不改 voice 的登录 Cookie，避免影响语音链路。
 * ============================================================ */

import * as L from "./lib.js";
import { publicUser } from "./voice-core.js";
import { SITE_APEX, parseCookies, sha256Hex } from "./voice-core.js";
import { currentUser } from "./voice-auth.js";
import { ensureGameSchema } from "./game-schema.js";

const GAME_COOKIE = "zf_game_sid";
const GAME_TTL = 30 * 24 * 60 * 60 * 1000;
const GAME_HOST = "games." + SITE_APEX;
const GAME_HOSTS = [SITE_APEX, "www." + SITE_APEX, GAME_HOST];
const GAME_NAMES = new Set(["typing", "minesweeper"]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function jsonWithCookie(data, cookie, status) {
  const res = L.ok(data, status);
  if (cookie) res.headers.append("Set-Cookie", cookie);
  return res;
}

function sameSiteGameHost(hostname) {
  return GAME_HOSTS.indexOf(hostname) >= 0;
}

/** 游戏写接口的 Origin 校验：主站 + games 子域，仍拒绝其他站点。 */
export function gameOriginOK(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const a = new URL(origin);
    const b = new URL(request.url);
    return a.protocol === b.protocol && sameSiteGameHost(a.hostname) && sameSiteGameHost(b.hostname);
  } catch (_) {
    return false;
  }
}

function cookieDomain(request) {
  try {
    const host = new URL(request.url).hostname;
    if (host === SITE_APEX || host === "www." + SITE_APEX || host === GAME_HOST) {
      return "; Domain=." + SITE_APEX;
    }
  } catch (_) {}
  return "";
}

function secureCookie(request) {
  try { return new URL(request.url).protocol === "https:" ? "; Secure" : ""; }
  catch (_) { return ""; }
}

function gameCookie(request, token, ttl) {
  return GAME_COOKIE + "=" + encodeURIComponent(token) +
    "; Path=/; HttpOnly; SameSite=Lax" +
    (ttl ? "; Max-Age=" + Math.floor(ttl / 1000) : "; Max-Age=0") +
    cookieDomain(request) + secureCookie(request);
}

function newGameToken() {
  return "g" + L.randomHex(32);
}

async function issueGameSession(env, request, user) {
  const token = newGameToken();
  const hash = await sha256Hex(token);
  const exp = Date.now() + GAME_TTL;
  try { await env.DB.prepare("DELETE FROM game_sessions WHERE exp < ?").bind(Date.now()).run(); } catch (_) {}
  await env.DB.prepare(
    "INSERT INTO game_sessions (token_hash, user_id, exp, created_at, ip, ua) VALUES (?,?,?,?,?,?)"
  ).bind(hash, user.id, exp, Date.now(), L.clientIP(request) || "",
    L.clean(request.headers.get("user-agent") || "", 160)).run();
  return { token, exp, user };
}

async function clearGameSession(env, request) {
  const token = parseCookies(request.headers.get("cookie"))[GAME_COOKIE];
  if (token) {
    try { await env.DB.prepare("DELETE FROM game_sessions WHERE token_hash = ?")
      .bind(await sha256Hex(token)).run(); } catch (_) {}
  }
}

/** 只认游戏 Cookie；不读取语音 Cookie，避免跨子域时误判。 */
export async function currentGameUser(env, request) {
  if (!env.DB) return null;
  const token = parseCookies(request.headers.get("cookie"))[GAME_COOKIE];
  if (!token) return null;
  try {
    const hash = await sha256Hex(token);
    const row = await env.DB.prepare(
      "SELECT u.* FROM game_sessions s JOIN voice_users u ON u.id = s.user_id " +
      "WHERE s.token_hash = ? AND s.exp > ? AND u.status = 'active'"
    ).bind(hash, Date.now()).first();
    return row || null;
  } catch (_) {
    return null;
  }
}

function gameUserPayload(row) {
  if (!row) return null;
  const u = publicUser(row);
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    avatarColor: u.avatarColor,
    avatarUrl: u.avatarUrl
  };
}

function loginUrl() {
  return "https://www." + SITE_APEX + "/typing/?gameLogin=1";
}

function safeText(v, max) {
  return L.clean(String(v == null ? "" : v), max);
}

function safeNumber(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeMode(v) {
  const s = String(v || "").trim();
  return /^[a-z0-9-]{1,32}$/.test(s) ? s : "";
}

function normalizeMetrics(game, body) {
  const src = body && typeof body === "object" ? body : {};
  if (game === "typing") {
    const cpm = safeNumber(src.cpm, 0, 2000, 0);
    return {
      cpm,
      accuracy: safeNumber(src.accuracy, 0, 100, 0),
      combo: Math.round(safeNumber(src.combo, 0, 100000, 0)),
      elapsedMs: Math.round(safeNumber(src.elapsedMs, 0, 6 * 60 * 60 * 1000, 0)),
      score: cpm
    };
  }
  const elapsedMs = Math.round(safeNumber(src.elapsedMs, 0, 24 * 60 * 60 * 1000, 0));
  return {
    cpm: 0,
    accuracy: safeNumber(src.accuracy, 0, 100, 0),
    combo: Math.round(safeNumber(src.combo, 0, 100000, 0)),
    elapsedMs,
    score: elapsedMs
  };
}

function recordRow(row) {
  return {
    id: row.id,
    game: row.game,
    mode: row.mode,
    variant: row.variant || "",
    difficulty: row.difficulty || "",
    score: Number(row.score) || 0,
    cpm: Number(row.cpm) || 0,
    accuracy: Number(row.accuracy) || 0,
    combo: Number(row.combo) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    result: row.result || "solo",
    createdAt: Number(row.created_at) || 0,
    player: {
      displayName: row.display_name || "ZFSN 玩家",
      avatarColor: row.avatar_color || "#ff2d4a",
      avatarUrl: row.avatar_url || null
    },
    metrics: (function () {
      try { return row.metrics ? JSON.parse(row.metrics) : null; } catch (_) { return null; }
    })()
  };
}

export async function saveSoloRecord(env, user, body) {
  const game = String(body && body.game || "");
  if (!GAME_NAMES.has(game)) return { error: "未知游戏" };
  if (game === "minesweeper" && !(body && body.metrics && body.metrics.won === true)) {
    return { error: "只有通关的扫雷对局才能保存到公开榜" };
  }
  const mode = safeMode(body && body.mode);
  if (!mode) return { error: "缺少模式" };
  const metrics = normalizeMetrics(game, body);
  const id = "r" + L.randomHex(12);
  const createdAt = Date.now();
  await env.DB.prepare(
    "INSERT INTO game_records " +
    "(id, user_id, game, mode, variant, difficulty, score, cpm, accuracy, combo, elapsed_ms, result, is_public, match_id, metrics, created_at) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    id, user.id, game, mode, safeText(body && body.variant, 32),
    safeText(body && body.difficulty, 32), metrics.score, metrics.cpm, metrics.accuracy,
    metrics.combo, metrics.elapsedMs, "solo", 1, "",
    JSON.stringify({ source: "solo", extra: body && body.metrics || null }), createdAt
  ).run();
  return { id, metrics, createdAt };
}

/**
 * PK DO 结算时把对局和双方记录落 D1。
 * 用 matchId + userId 生成稳定记录 id，重复调用不会产生重复记录。
 */
export async function saveMatchResult(env, match) {
  if (!env || !env.DB || !match || !match.id) return;
  await ensureGameSchema(env);
  const players = match.players || {};
  const entries = Object.keys(players).map(function (id) { return players[id]; });
  if (entries.length !== 2) return;
  const ranked = match.ranked !== false;
  const endedAt = Number(match.endedAt) || Date.now();
  await env.DB.prepare(
    "INSERT INTO game_matches " +
    "(id, game, mode, variant, difficulty, status, config, seed, player_a, player_b, winner_id, result, started_at, ended_at, created_at) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(id) DO UPDATE SET status=excluded.status, winner_id=excluded.winner_id, " +
    "result=excluded.result, ended_at=excluded.ended_at"
  ).bind(
    match.id, match.game, match.mode, match.variant || "", match.difficulty || "",
    match.status || "finished", JSON.stringify(match.config || null), match.seed || "",
    entries[0].id, entries[1].id, match.winnerId || "",
    JSON.stringify(match.results || {}), Number(match.startedAt) || endedAt, endedAt,
    Number(match.createdAt) || endedAt
  ).run();

  for (const p of entries) {
    const result = match.results && match.results[p.id] ? match.results[p.id] : {};
    const outcome = result.outcome || "draw";
    const metrics = normalizeMetrics(match.game, result.metrics || {});
    await env.DB.prepare(
      "INSERT OR REPLACE INTO game_match_players " +
      "(match_id, user_id, display_name, score, cpm, accuracy, combo, elapsed_ms, result, metrics) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      match.id, p.id, p.displayName || "ZFSN 玩家", metrics.score, metrics.cpm,
      metrics.accuracy, metrics.combo, metrics.elapsedMs, outcome,
      JSON.stringify(result.metrics || {})
    ).run();
    if (ranked) {
      const recordId = "m" + match.id + ":" + p.id;
      await env.DB.prepare(
        "INSERT OR REPLACE INTO game_records " +
        "(id, user_id, game, mode, variant, difficulty, score, cpm, accuracy, combo, elapsed_ms, result, is_public, match_id, metrics, created_at) " +
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(
        recordId, p.id, match.game, match.mode, match.variant || "", match.difficulty || "",
        metrics.score, metrics.cpm, metrics.accuracy, metrics.combo, metrics.elapsedMs,
        outcome, 1, match.id, JSON.stringify({ source: "pk", matchId: match.id }), endedAt
      ).run();
    }
  }
}

export async function handleGameAPI(request, env, ctx, url) {
  const p = url.pathname;
  if (p.indexOf("/api/games/") !== 0) return null;
  const method = request.method;
  // 远程 D1 尚未执行 0010 时，首个游戏请求顺手幂等补齐，避免直接 500。
  await ensureGameSchema(env);

  /* ── 游戏登录态 ────────────────────────────────────────────── */
  if (p === "/api/games/session" && method === "GET") {
    const existing = await currentGameUser(env, request).catch(function () { return null; });
    if (existing) return L.ok({ loggedIn: true, user: gameUserPayload(existing) });
    const voice = await currentUser(env, request).catch(function () { return null; });
    if (voice && voice.status === "active") {
      const issued = await issueGameSession(env, request, voice);
      return jsonWithCookie(
        { loggedIn: true, user: gameUserPayload(issued.user) },
        gameCookie(request, issued.token, GAME_TTL)
      );
    }
    return L.ok({ loggedIn: false, loginUrl: loginUrl() });
  }

  if (p === "/api/games/session/logout" && method === "POST") {
    await clearGameSession(env, request);
    return jsonWithCookie({ ok: true }, gameCookie(request, "", 0));
  }

  /* ── 公开榜单 / 对战记录 ──────────────────────────────────── */
  if (p === "/api/games/leaderboard" && method === "GET") {
    const viewer = await currentGameUser(env, request).catch(function () { return null; });
    if (!viewer) return L.fail("请先登录 ZF 语音后查看公开榜", 401);
    const game = url.searchParams.get("game") || "typing";
    if (!GAME_NAMES.has(game)) return L.fail("未知游戏", 400);
    const mode = safeMode(url.searchParams.get("mode") || "");
    const difficulty = safeText(url.searchParams.get("difficulty") || "", 32);
    const period = url.searchParams.get("period") === "week" ? "week" : "all";
    const where = ["r.is_public = 1", "r.game = ?", "r.result != 'abandoned'"];
    const args = [game];
    if (mode) { where.push("r.mode = ?"); args.push(mode); }
    if (difficulty) { where.push("r.difficulty = ?"); args.push(difficulty); }
    if (period === "week") { where.push("r.created_at >= ?"); args.push(Date.now() - 7 * 864e5); }
    if (game === "minesweeper") where.push("r.result IN ('solo','win')");
    const order = game === "minesweeper"
      ? "r.score ASC, r.accuracy DESC, r.created_at DESC"
      : "r.score DESC, r.accuracy DESC, r.combo DESC, r.created_at DESC";
    const rs = await env.DB.prepare(
      "SELECT r.*, u.display_name, u.avatar_color FROM game_records r " +
      "JOIN voice_users u ON u.id = r.user_id WHERE " + where.join(" AND ") +
      " ORDER BY " + order + " LIMIT 50"
    ).bind(...args).all();
    return L.ok({ records: (rs.results || []).map(recordRow), period: period });
  }

  if (p === "/api/games/matches" && method === "GET") {
    const viewer = await currentGameUser(env, request).catch(function () { return null; });
    if (!viewer) return L.fail("请先登录 ZF 语音后查看对战记录", 401);
    const game = url.searchParams.get("game") || "";
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 15));
    const args = [];
    let sql = "SELECT m.*, a.display_name AS a_name, b.display_name AS b_name " +
      "FROM game_matches m " +
      "LEFT JOIN voice_users a ON a.id = m.player_a " +
      "LEFT JOIN voice_users b ON b.id = m.player_b " +
      "WHERE m.status = 'finished'";
    if (GAME_NAMES.has(game)) { sql += " AND m.game = ?"; args.push(game); }
    sql += " ORDER BY m.ended_at DESC LIMIT ?"; args.push(limit);
    const rs = await env.DB.prepare(sql).bind(...args).all();
    return L.ok({ matches: (rs.results || []).map(function (m) {
      let result = null;
      try { result = m.result ? JSON.parse(m.result) : null; } catch (_) {}
      return {
        id: m.id, game: m.game, mode: m.mode, variant: m.variant || "",
        difficulty: m.difficulty || "", winnerId: m.winner_id || "",
        createdAt: Number(m.created_at) || 0, endedAt: Number(m.ended_at) || 0,
        players: [
          { id: m.player_a, displayName: m.a_name || "ZFSN 玩家" },
          { id: m.player_b, displayName: m.b_name || "ZFSN 玩家" }
        ],
        result: result
      };
    }) });
  }

  /* ── 需要登录的接口 ───────────────────────────────────────── */
  const user = await currentGameUser(env, request).catch(function () { return null; });
  if (p === "/api/games/me" && method === "GET") {
    if (!user) return L.fail("请先登录 ZF 语音", 401);
    const rs = await env.DB.prepare(
      "SELECT r.*, u.display_name, u.avatar_color FROM game_records r " +
      "JOIN voice_users u ON u.id = r.user_id WHERE r.user_id = ? " +
      "ORDER BY r.created_at DESC LIMIT 30"
    ).bind(user.id).all();
    return L.ok({ user: gameUserPayload(user), records: (rs.results || []).map(recordRow) });
  }

  if (p === "/api/games/records" && method === "POST") {
    if (!gameOriginOK(request)) return L.fail("请求来源不合法（跨站请求已被拒绝）", 403);
    if (!user) return L.fail("请先登录 ZF 语音", 401);
    let body;
    try { body = await L.readJSON(request, 20000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const saved = await saveSoloRecord(env, user, body);
    if (saved.error) return L.fail(saved.error, 400);
    return L.ok({ record: { id: saved.id, metrics: saved.metrics } });
  }

  /* ── PK WebSocket：身份在 Worker 校验，再交给 Durable Object ── */
  if (p === "/api/games/pk/ws" && method === "GET") {
    if (!user) return L.fail("请先登录 ZF 语音后再参与 PK", 401);
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return L.fail("PK 需要 WebSocket 连接", 426);
    }
    if (!gameOriginOK(request)) return L.fail("请求来源不合法", 403);
    if (!env.GAME_MATCH) return L.fail("PK 匹配服务尚未部署", 503);
    const toDO = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set("x-game-user-id", user.id);
    headers.set("x-game-user-name", user.display_name || user.username || "ZFSN 玩家");
    headers.set("x-game-user-avatar", user.avatar_color || "#ff2d4a");
    const doId = env.GAME_MATCH.idFromName("main");
    return await env.GAME_MATCH.get(doId).fetch(new Request(toDO.toString(), {
      method: "GET", headers: headers
    }));
  }

  return null;
}

export { GAME_HOST, GAME_COOKIE, gameUserPayload, normalizeMetrics, safeMode, safeText, recordRow };
