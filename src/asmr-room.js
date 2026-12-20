/* ══════════════════════════════════════════════════════════════
 *  ZF ASMR —— 多人房间基础设施（工单 #7）
 *
 *  架构与现有 VoiceRoomDO / GameMatchDO 保持一致：
 *    · 生产后端只有 Cloudflare Worker，用户电脑只跑浏览器客户端；
 *    · 每个多人房间一个 Durable Object 实例，WebSocket 走 Hibernation，
 *      成员状态挂在连接附件上，DO 休眠唤醒后无需重建内存表；
 *    · 另有一个固定名为 lobby 的实例集中维护房间目录，GET /api/asmr/rooms
 *      直接读 lobby 注册表，避免逐个房间 DO 回源；
 *    · 空房 10 分钟由 DO alarm 自动关闭，从 lobby 移除并通知在线连接。
 *
 *  鉴权复用 ZF 语音会话（voice-auth.js 的 currentUser），包含 role='guest'
 *  的游客账号；本模块不新造登录体系。
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import { currentUser } from "./voice-auth.js";
import { publicUser, avatarColorFor, sanitizeAvatarUrl } from "./voice-core.js";

/* ── 常量 ────────────────────────────────────────────────────── */

const ROOM_NAME_MAX = 24;
const MIN_MEMBERS = 2;
const MAX_MEMBERS = 16;
const PASSWORD_MAX = 32;
export const EMPTY_ROOM_TTL = 10 * 60 * 1000;   // 空房 10 分钟自动关闭
const HEARTBEAT_TIMEOUT = 3 * 60 * 1000; // 3 分钟毫无音信的连接视为失效
export const AUTHOR_TTL = 60 * 1000;           // 作者离开 60 秒未归则转移身份
const LOBBY_NAME = "lobby";
/** 大厅条目超过该时长既无房间同步也无复核 → 视为陈旧，向房间 DO 复核（空房 10 分钟 + 2 分钟宽限）。 */
export const LOBBY_STALE_MS = EMPTY_ROOM_TTL + 2 * 60 * 1000;
const LOBBY_VERIFY_LIMIT = 4;                 // 单次 /list 最多复核的陈旧条目数
const LOBBY_VERIFY_TIMEOUT_MS = 3000;         // 复核单个房间 DO 的超时

/* ══ 纯校验函数（可脱离 Worker 单测）═══════════════════════════ */

/** 房间名称：1~24 个字符，去除控制字符与首尾空白。 */
export function validateRoomName(raw) {
  const v = L.clean(raw, 0);
  if (!v) return { ok: false, error: "请填写房间名称" };
  if (v.length > ROOM_NAME_MAX) {
    return { ok: false, error: "房间名称不能超过 " + ROOM_NAME_MAX + " 个字符" };
  }
  return { ok: true, value: v };
}

/** 人数上限：2~16 的整数。 */
export function validateMaxMembers(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n)) return { ok: false, error: "人数上限需为整数" };
  if (n < MIN_MEMBERS || n > MAX_MEMBERS) {
    return { ok: false, error: "人数上限需在 " + MIN_MEMBERS + "~" + MAX_MEMBERS + " 之间" };
  }
  return { ok: true, value: n };
}

/** 房间密码：可空；非空时 1~32 个字符。locked 表示是否加密房。 */
export function validateRoomPassword(raw) {
  const v = String(raw == null ? "" : raw).replace(/\r\n?/g, "").trim();
  if (!v) return { ok: true, value: "", locked: false };
  if (v.length > PASSWORD_MAX) {
    return { ok: false, error: "房间密码不能超过 " + PASSWORD_MAX + " 个字符" };
  }
  return { ok: true, value: v, locked: true };
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return L.bytesToHex(new Uint8Array(buf));
}

/** 房间密码哈希（明文不落库、不返回前端）。 */
export async function hashRoomPassword(pw) {
  if (!pw) return "";
  return await sha256Hex("asmr-room::" + pw);
}

/** 校验明文密码是否与库内哈希一致。空哈希视为无密码房。 */
export async function verifyRoomPassword(hash, pw) {
  if (!hash) return true;
  const candidate = await hashRoomPassword(pw);
  return L.safeEqual(hash, candidate);
}

/** 房间对外公开视图（不泄露密码哈希 / 作者 id 之外的内部字段）。 */
export function publicRoom(meta, online) {
  return {
    id: meta.id,
    name: meta.name,
    maxMembers: meta.maxMembers,
    locked: !!meta.locked,
    authorName: meta.authorName,
    online: Number(online) || 0
  };
}

/** 房间 meta → 大厅条目里由房间维护的那部分字段。 */
export function lobbyMeta(meta) {
  return {
    id: meta.id,
    name: meta.name,
    maxMembers: meta.maxMembers,
    locked: !!meta.locked,
    authorId: meta.authorId,
    authorName: meta.authorName
  };
}

/** 大厅条目最近一次被确认有效的时间（updatedAt / checkedAt 取大者）。 */
export function lobbyEntrySeenAt(entry) {
  const a = Number(entry && entry.updatedAt);
  const b = Number(entry && entry.checkedAt);
  return Math.max(Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0);
}

/** 大厅条目是否已陈旧到需要向房间 DO 复核。 */
export function isLobbyEntryStale(entry, now, staleMs) {
  const ttl = Number(staleMs) > 0 ? Number(staleMs) : LOBBY_STALE_MS;
  const n = Number(now);
  if (!Number.isFinite(n)) return false;
  return n - lobbyEntrySeenAt(entry) >= ttl;
}

/** 成员对外公开视图。role 仅 author / listener 两种。 */
export function publicMember(m) {
  return {
    id: m.id,
    name: m.name,
    role: m.role === "author" ? "author" : "listener",
    avatarColor: m.avatarColor || "",
    avatarUrl: m.avatarUrl || null
  };
}

function clampNum(n, lo, hi, fb) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
}

/**
 * 作者转移人选：排除当前作者后，取最早加入且仍在线的听者。
 * members: [{ id, joinedAt, role }]；无候选返回 null。
 */
export function pickTransferAuthor(members, excludeId) {
  if (!Array.isArray(members)) return null;
  const candidates = members.filter((m) => m && m.id && m.id !== excludeId);
  if (!candidates.length) return null;
  candidates.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
  return candidates[0];
}

/** 作者离开是否已超过转移时限（60s）。 */
export function authorTimedOut(now, leftAt, ttl) {
  const t = Number(ttl || AUTHOR_TTL);
  return Number.isFinite(now) && Number.isFinite(leftAt) && now - leftAt >= t;
}

/**
 * 空房计时决策（纯函数，10 分钟规则）：
 *   · emptySince 缺失/非法：从现在开始计时，返回 wait（start=true），下次复查 now + ttl；
 *   · 未满 ttl：wait，下次复查 emptySince + ttl（截止时间从首次变空起算）；
 *   · 已满/超过 ttl：close（交给 alarm 关房并移出大厅）。
 * 返回 { action: "wait" | "close", at: 下次复查 / 截止时间戳, start: 是否需要记录 emptySince }。
 */
export function emptyRoomAction(now, emptySince, ttl) {
  const n = Number(now);
  const t = Number(ttl) > 0 ? Number(ttl) : EMPTY_ROOM_TTL;
  if (!Number.isFinite(n)) return { action: "wait", at: null, start: true };
  const since = emptySince == null ? NaN : Number(emptySince);
  if (!Number.isFinite(since)) return { action: "wait", at: n + t, start: true };
  const deadline = since + t;
  if (n - since < t) return { action: "wait", at: deadline, start: false };
  return { action: "close", at: deadline, start: false };
}

/**
 * 下一次 alarm 延迟（毫秒，纯函数）：
 *   · 有 authorLeftAt：距 60s 作者转移截止的剩余（优先）；
 *   · 否则有 emptySince：距 10 分钟空房到期剩余；
 *   · 否则：EMPTY_ROOM_TTL 作为维护检查。
 * 剩余不足 1s 时下限 1s，避免 0/负数导致 alarm 紧循环。
 */
export function computeAlarmDelay(now, authorLeftAt, emptySince) {
  const n = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  let deadline = null;
  if (authorLeftAt != null && Number.isFinite(Number(authorLeftAt))) {
    deadline = Number(authorLeftAt) + AUTHOR_TTL;
  } else if (emptySince != null && Number.isFinite(Number(emptySince))) {
    deadline = Number(emptySince) + EMPTY_ROOM_TTL;
  }
  if (deadline == null) return EMPTY_ROOM_TTL;
  return Math.max(1000, deadline - n);
}

function isRecord(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 只接受有限数值或非空数字字符串，其余（null / "" / 对象 / 数组）按缺省处理。 */
function numOrNaN(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return NaN;
}

/** 标识类字符串字段：仅接受字符串 / 数字，其余回落 ""，截断到 max。 */
function idField(v, max) {
  if (typeof v === "string" || typeof v === "number") return String(v).slice(0, max);
  return "";
}

/**
 * 校验并规范化作者状态快照（场景 id + 已放置工具列表 + 手持 / 指针 / 浮层）。
 * 返回 { ok, state: { sceneId, tools, category, held, pointer, popover, ts } }
 * 或 { ok:false, error }。旧快照缺新字段时全部补齐缺省值，保持向后兼容。
 */
export function normalizeAuthorState(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "作者状态缺失" };
  const sceneId = String(raw.sceneId == null ? "" : raw.sceneId).slice(0, 40);
  const list = Array.isArray(raw.tools) ? raw.tools.slice(0, 64) : [];
  const tools = [];
  for (const t of list) {
    if (!t || typeof t !== "object") continue;
    const toolId = String(t.toolId || "").slice(0, 40);
    if (!toolId) continue;
    tools.push({
      uid: String(t.uid || L.randomHex(6)).slice(0, 40),
      toolId,
      on: !!t.on,
      volume: clampNum(Number(t.volume), 0, 1.5, 0.8),
      speed: clampNum(Number(t.speed), 0.5, 1.5, 1),
      pan: clampNum(Number(t.pan), -1, 1, 0),
      variant: t.variant == null ? "" : String(t.variant).slice(0, 40),
      x: clampNum(Number(t.x), 0, 1, 0.5),
      y: clampNum(Number(t.y), 0, 1, 0.5)
    });
  }

  const category = String(raw.category ?? "").slice(0, 40);

  // 作者手持工具（拖拽 / 使用中）；held 非对象或 toolId 为空 → null
  let held = null;
  if (isRecord(raw.held)) {
    const toolId = idField(raw.held.toolId, 40);
    if (toolId) held = { toolId, using: !!raw.held.using };
  }

  // 作者在场景里的指针位置（归一化坐标 0..1）；非对象 → null
  let pointer = null;
  if (isRecord(raw.pointer)) {
    pointer = {
      x: clampNum(numOrNaN(raw.pointer.x), 0, 1, 0.5),
      y: clampNum(numOrNaN(raw.pointer.y), 0, 1, 0.5)
    };
  }

  // 工具浮层：kind 仅 tool / held / placed，toolId 为空或 kind 非法 → null
  let popover = null;
  if (isRecord(raw.popover)) {
    const p = raw.popover;
    const kind = p.kind === "tool" || p.kind === "held" || p.kind === "placed" ? p.kind : "";
    const toolId = idField(p.toolId, 40);
    if (kind && toolId) {
      popover = {
        kind,
        toolId,
        uid: idField(p.uid, 40),
        x: clampNum(numOrNaN(p.x), 0, 1, 0.5),
        y: clampNum(numOrNaN(p.y), 0, 1, 0.5),
        volume: clampNum(numOrNaN(p.volume), 0, 1.5, 0.8),
        speed: clampNum(numOrNaN(p.speed), 0.5, 1.5, 1),
        variant: idField(p.variant, 40),
        pan: clampNum(numOrNaN(p.pan), -1, 1, 0)
      };
    }
  }

  return {
    ok: true,
    state: { sceneId, tools, category, held, pointer, popover, ts: Date.now() }
  };
}

/**
 * 由创建请求体构造房间记录。author 为当前登录用户（DB 行或 publicUser）。
 * 返回 { ok, error, room }；room.id / passwordHash 由调用方补齐。
 */
export function buildRoomRecord(body, author) {
  const name = validateRoomName(body && body.name);
  if (!name.ok) return { ok: false, error: name.error };
  const max = validateMaxMembers(body && body.maxMembers);
  if (!max.ok) return { ok: false, error: max.error };
  const pw = validateRoomPassword(body && body.password);
  if (!pw.ok) return { ok: false, error: pw.error };
  return {
    ok: true,
    room: {
      id: "",
      name: name.value,
      maxMembers: max.value,
      locked: pw.locked,
      authorId: author.id,
      authorName: author.displayName || author.username || "成员",
      createdAt: Date.now(),
      lastActiveAt: Date.now()
    }
  };
}

/* ══ Durable Object ══════════════════════════════════════════ */

export class AsmrRoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.isLobby = !!(state.id && state.id.name === LOBBY_NAME);
    this.meta = null;
    this.authorState = null;
    this.authorLeftAt = null;
    this.emptySince = null;
    this._lobbyChain = null; // 大厅读-改-写串行队列
  }

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, "") || "/";
    if (this.isLobby) return await this.lobbyFetch(request, url, p);
    return await this.roomFetch(request, url, p);
  }

  /* ── 大厅（lobby）实例：集中房间目录 ─────────────────────── */

  async lobbyRead() {
    try { return (await this.state.storage.get("rooms")) || {}; }
    catch (_) { return {}; }
  }

  async lobbyWrite(rooms) {
    await this.state.storage.put("rooms", rooms);
  }

  /** 大厅读-改-写串行化：DO 请求会在 await 处交错，避免并发 upsert / remove / 复核互相覆盖。 */
  runLobbyExclusive(fn) {
    const prev = this._lobbyChain || Promise.resolve();
    const run = prev.then(fn, fn);
    this._lobbyChain = run.then(() => {}, () => {});
    return run;
  }

  /**
   * 向房间 DO 复核一个陈旧大厅条目：
   *   dead  → 房间 DO 已无 meta（或空房被立即回收），从大厅删除；
   *   alive → 返回房间真实 meta 与在线人数，刷新大厅条目；
   *   error → 复核超时/异常，只记 checkedAt，稍后重试。
   */
  async verifyLobbyRoom(id) {
    if (!this.env || !this.env.ASMR_ROOM) return { id: id, state: "error" };
    try {
      const stub = this.env.ASMR_ROOM.get(this.env.ASMR_ROOM.idFromName("room:" + id));
      const res = await withTimeout(
        stub.fetch(new Request("https://asmr.internal/alive?reap=1")),
        LOBBY_VERIFY_TIMEOUT_MS
      );
      if (!res || !res.ok) return { id: id, state: "error" };
      const body = await res.json();
      if (!body || !body.alive || !body.meta) return { id: id, state: "dead" };
      return { id: id, state: "alive", meta: body.meta, online: Number(body.online) || 0 };
    } catch (_) {
      return { id: id, state: "error" };
    }
  }

  async lobbyFetch(request, url, p) {
    const method = request.method.toUpperCase();

    if ((p.endsWith("/list") || p === "/lobby" || p === "/") && method === "GET") {
      const now = Date.now();
      // 1) 找出陈旧条目（只读快照，不阻塞其他大厅写入）
      const candidates = await this.runLobbyExclusive(async () => {
        const snapshot = await this.lobbyRead();
        return Object.values(snapshot)
          .filter((r) => r && r.id && isLobbyEntryStale(r, now))
          .sort((a, b) => lobbyEntrySeenAt(a) - lobbyEntrySeenAt(b))
          .slice(0, LOBBY_VERIFY_LIMIT)
          .map((r) => r.id);
      });
      // 2) 逐个向房间 DO 复核（在锁外做网络请求，避免死锁/长时间占锁）
      const verdicts = [];
      for (let i = 0; i < candidates.length; i++) {
        verdicts.push(await this.verifyLobbyRoom(candidates[i]));
      }
      // 3) 写回：删死条目、刷新活条目、失败条目只推进 checkedAt
      const rooms = await this.runLobbyExclusive(async () => {
        const cur = await this.lobbyRead();
        let changed = false;
        for (let i = 0; i < verdicts.length; i++) {
          const v = verdicts[i];
          const entry = cur[v.id];
          if (!entry) continue;
          const at = Date.now();
          if (v.state === "dead") {
            delete cur[v.id];
          } else if (v.state === "alive" && v.meta) {
            cur[v.id] = Object.assign({}, entry, lobbyMeta(v.meta), {
              online: v.online, updatedAt: at, checkedAt: at
            });
          } else {
            cur[v.id] = Object.assign({}, entry, { checkedAt: at });
          }
          changed = true;
        }
        if (changed) await this.lobbyWrite(cur);
        return cur;
      });
      return L.json({ rooms: Object.values(rooms).map((r) => publicRoom(r, r.online)) });
    }

    if (p.endsWith("/upsert") && method === "POST") {
      const body = await readBody(request);
      const meta = body && body.meta;
      if (!meta || !meta.id) return L.fail("房间信息缺失", 400);
      await this.runLobbyExclusive(async () => {
        const rooms = await this.lobbyRead();
        const now = Date.now();
        rooms[meta.id] = Object.assign(lobbyMeta(meta), {
          online: Number(body.online) || 0,
          updatedAt: now,
          checkedAt: now
        });
        await this.lobbyWrite(rooms);
      });
      return L.json({ ok: true });
    }

    if (p.endsWith("/remove") && method === "POST") {
      const body = await readBody(request);
      const id = String((body && body.id) || "");
      if (id) {
        await this.runLobbyExclusive(async () => {
          const rooms = await this.lobbyRead();
          if (!rooms[id]) return;
          delete rooms[id];
          await this.lobbyWrite(rooms);
        });
      }
      return L.json({ ok: true });
    }

    return L.fail("大厅接口不存在", 404);
  }

  /* ── 房间实例：成员状态 / 信令 / 生命周期 ────────────────── */

  async loadMeta() {
    if (!this.meta) {
      try { this.meta = await this.state.storage.get("meta"); }
      catch (_) { this.meta = null; }
    }
    if (!this.authorState) {
      try { this.authorState = await this.state.storage.get("authorState"); }
      catch (_) { this.authorState = null; }
    }
    if (this.authorLeftAt == null) {
      try {
        const left = await this.state.storage.get("authorLeft");
        this.authorLeftAt = left ? Number(left.leftAt) : null;
      } catch (_) { this.authorLeftAt = null; }
    }
    if (this.emptySince == null) {
      try {
        const since = await this.state.storage.get("emptySince");
        const n = since == null ? NaN : Number(since);
        this.emptySince = Number.isFinite(n) ? n : null;
      } catch (_) { this.emptySince = null; }
    }
    return this.meta;
  }

  /** 记录空房起始时间（内存 + storage），供 alarm 在唤醒后继续计时。 */
  async persistEmptySince(ts) {
    const n = Number(ts);
    this.emptySince = Number.isFinite(n) ? n : Date.now();
    try { await this.state.storage.put("emptySince", this.emptySince); } catch (_) {}
    return this.emptySince;
  }

  /** 清除空房计时（内存 + storage）；有人进房或房间重新有人时调用。 */
  async clearEmptySince() {
    this.emptySince = null;
    try { await this.state.storage.delete("emptySince"); } catch (_) {}
  }

  /** 写入 alarm；本地测试 / 无 alarm 实现的环境静默忽略，不阻断业务。 */
  setAlarmSafe(ts) {
    try {
      const p = this.state.storage.setAlarm(ts);
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (_) {}
  }

  async roomFetch(request, url, p) {
    const method = request.method.toUpperCase();

    if ((request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
      return await this.handleWebSocket(request, url);
    }

    if (p.endsWith("/init") && method === "POST") {
      const body = await readBody(request);
      if (!body || !body.id) return L.fail("房间初始化信息缺失", 400);
      this.meta = body;
      this.authorState = null;
      this.authorLeftAt = null;
      await this.state.storage.put("meta", body);
      await this.state.storage.delete("authorState");
      await this.state.storage.delete("authorLeft");
      // 新房间初始为空：从此刻开始计 10 分钟空房保留期。
      const now = Date.now();
      await this.persistEmptySince(now);
      this.setAlarmSafe(now + EMPTY_ROOM_TTL);
      return L.json({ ok: true, id: body.id });
    }

    if (p.endsWith("/alive") && method === "GET") {
      const meta = await this.loadMeta();
      if (!meta) {
        try { await this.state.storage.deleteAlarm(); } catch (_) {}
        return L.json({ alive: false });
      }
      await this.ensureEmptySince();
      const members = this.members();
      if (members.length === 0) {
        // 大厅判定该条目已陈旧（超过 10 分钟保留期仍无同步）：空房直接关房并摘除大厅条目
        if (url.searchParams.get("reap") === "1") {
          await this.closeRoom("房间已无人，自动关闭");
          return L.json({ alive: false });
        }
        if (this.emptySince == null) await this.persistEmptySince(Date.now());
        await this.ensureAlarmScheduled();
        return L.json({ alive: true, online: 0, meta: lobbyMeta(meta) });
      }
      if (this.emptySince != null) await this.clearEmptySince();
      await this.ensureAlarmScheduled();
      return L.json({ alive: true, online: members.length, meta: lobbyMeta(meta) });
    }

    if (p.endsWith("/meta") && method === "GET") {
      const meta = await this.loadMeta();
      if (!meta) return L.fail("房间不存在或已关闭", 404);
      return L.json({
        ok: true,
        room: publicRoom(meta, this.members().length),
        members: this.members().map(publicMember)
      });
    }

    if (p.endsWith("/close") && method === "POST") {
      const body = await readBody(request);
      const actor = await this.currentMember(request);
      if (!actor) return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
      const meta = await this.loadMeta();
      if (!meta) return L.fail("房间不存在或已关闭", 404);
      if (actor.id !== meta.authorId) return L.fail("只有房间作者可以关闭房间", 403);
      await this.closeRoom(String((body && body.reason) || "房间已被作者关闭"), "author");
      return L.json({ ok: true });
    }

    if (p.endsWith("/kick") && method === "POST") {
      const body = await readBody(request);
      const actor = await this.currentMember(request);
      if (!actor) return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
      const meta = await this.loadMeta();
      if (!meta) return L.fail("房间不存在或已关闭", 404);
      if (actor.id !== meta.authorId) return L.fail("只有房间作者可以踢出成员", 403);
      await this.kick(String((body && body.userId) || ""),
        String((body && body.reason) || "作者将你移出了房间"));
      return L.json({ ok: true });
    }

    if (p.endsWith("/leave") && method === "POST") {
      const body = await readBody(request);
      const target = this.find(String((body && body.userId) || ""));
      if (target) await this.onClose(target);
      return L.json({ ok: true });
    }

    return L.fail("房间接口不存在", 404);
  }

  /** 读取当前登录身份（含游客）；未登录或已封禁返回 null。返回 publicUser 视图。 */
  async currentMember(request) {
    const user = await currentUser(this.env, request);
    if (!user || user.status !== "active") return null;
    return publicUser(user);
  }

  async handleWebSocket(request, url) {
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.state.acceptWebSocket(server);
    // 失败先下发中文 error 消息再关闭，前端才能把原因展示出来
    // （浏览器在握手失败时不暴露响应体）。
    const fail = (code, text) => {
      this.send(server, { t: "error", text });
      try { server.close(code, text); } catch (_) {}
    };

    const user = await this.currentMember(request);
    if (!user) {
      fail(4401, "请先登录 ZF 语音（可使用游客登录）");
      return new Response(null, { status: 101, webSocket: client });
    }
    const meta = await this.loadMeta();
    if (!meta) {
      fail(4404, "房间不存在或已关闭");
      return new Response(null, { status: 101, webSocket: client });
    }
    if (this.members().length >= meta.maxMembers) {
      fail(4405, "房间已满员，请换一间试试");
      return new Response(null, { status: 101, webSocket: client });
    }
    if (meta.locked) {
      const pw = url.searchParams.get("password") || "";
      if (!(await verifyRoomPassword(meta.passwordHash, pw))) {
        fail(4406, "房间密码错误");
        return new Response(null, { status: 101, webSocket: client });
      }
    }

    await this.attach(server, user, meta);
    return new Response(null, { status: 101, webSocket: client });
  }

  async attach(ws, user, meta) {
    const self = this;
    // 同一账号只允许一条活跃连接：重复进房 / 多标签页残留先踢旧连接。
    this.sockets().forEach(function (other) {
      if (other === ws) return;
      const old = self.attachment(other);
      if (!old || old.id !== user.id) return;
      try { other.serializeAttachment(null); } catch (_) {}
      try { other.close(4402, "同一账号已在其他窗口进入房间"); } catch (_) {}
    });
    const member = {
      id: user.id,
      name: user.displayName || user.username || "成员",
      role: user.id === meta.authorId ? "author" : "listener",
      avatarColor: user.avatarColor || avatarColorFor(user.id),
      avatarUrl: sanitizeAvatarUrl(user.avatarUrl),
      joinedAt: Date.now(),
      seen: Date.now()
    };
    ws.serializeAttachment(member);
    // 作者本人断线重连：取消离开计时，身份仍是作者。
    if (member.role === "author" && this.authorLeftAt != null) {
      this.authorLeftAt = null;
      try { await this.state.storage.delete("authorLeft"); } catch (_) {}
    }
    // 有人进房：取消 10 分钟空房倒计时（内存 + storage），房间重新“有人”。
    await this.clearEmptySince();
    this.send(ws, {
      t: "hello",
      self: publicMember(member),
      members: this.members().map(publicMember),
      room: publicRoom(meta, this.members().length),
      authorId: meta.authorId,
      authorName: meta.authorName,
      authorState: this.authorState || null,
      serverTime: Date.now()
    });
    this.broadcastMembers();
    this.syncLobby();
    await this.rescheduleAlarm();
  }

  /* ── WebSocket Hibernation 回调 ──────────────────────────── */
  async webSocketMessage(ws, message) { await this.onMessage(ws, String(message || "")); }
  async webSocketClose(ws) { await this.onClose(ws); }
  async webSocketError(ws) { await this.onClose(ws); }

  async onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { return; }
    if (!msg || typeof msg.t !== "string") return;
    const me = this.attachment(ws);
    if (!me) return;
    me.seen = Date.now();
    ws.serializeAttachment(me);

    switch (msg.t) {
      case "ping":
        this.send(ws, { t: "pong", ts: msg.ts || 0, serverTime: Date.now() });
        return;
      case "leave":
        await this.onClose(ws);
        return;
      case "kick":
        await this.handleKick(ws, String(msg.userId || ""));
        return;
      case "close":
        await this.handleClose(ws);
        return;
      case "take_author":
        await this.promoteAuthor(ws, "take");
        return;
      case "author_state":
        this.handleAuthorState(ws, msg.state);
        return;
      case "profile": {
        if (typeof msg.name === "string" && msg.name.trim() && msg.name.trim().length <= 24) {
          me.name = msg.name.trim();
          ws.serializeAttachment(me);
          this.broadcastMembers();
        }
        return;
      }
      default:
        return;
    }
  }

  async handleKick(ws, targetId) {
    const meta = await this.loadMeta();
    const me = this.attachment(ws);
    if (!meta || !me) return;
    if (me.id !== meta.authorId) {
      this.send(ws, { t: "error", text: "只有房间作者可以踢出成员" });
      return;
    }
    await this.kick(targetId, "作者将你移出了房间");
  }

  async handleClose(ws) {
    const meta = await this.loadMeta();
    const me = this.attachment(ws);
    if (!meta || !me) return;
    if (me.id !== meta.authorId) {
      this.send(ws, { t: "error", text: "只有房间作者可以关闭房间" });
      return;
    }
    await this.closeRoom("房间已被作者关闭", "author");
  }

  /** 作者下发房间状态快照（场景 + 已放置工具），DO 留存并同步给其他成员。 */
  handleAuthorState(ws, raw) {
    const me = this.attachment(ws);
    if (!me) return;
    if (me.role !== "author") {
      this.send(ws, { t: "error", text: "只有作者可以同步房间状态" });
      return;
    }
    const norm = normalizeAuthorState(raw);
    if (!norm.ok) {
      this.send(ws, { t: "error", text: norm.error });
      return;
    }
    this.authorState = norm.state;
    this.state.storage.put("authorState", norm.state).catch(() => {});
    this.broadcast({ t: "author_state", state: norm.state }, ws);
  }

  /** 听者接管作者身份：同一时刻唯一作者，旧作者降为听者并收到广播。 */
  async promoteAuthor(ws, reason) {
    const meta = await this.loadMeta();
    const me = this.attachment(ws);
    if (!meta || !me) return;
    if (me.id === meta.authorId) return;
    const oldAuthorId = meta.authorId;

    const oldWs = this.find(oldAuthorId);
    if (oldWs) {
      const old = this.attachment(oldWs);
      if (old) { old.role = "listener"; oldWs.serializeAttachment(old); }
    }
    me.role = "author";
    ws.serializeAttachment(me);
    meta.authorId = me.id;
    meta.authorName = me.name;
    this.authorLeftAt = null;
    await this.state.storage.put("meta", meta);
    await this.state.storage.delete("authorLeft");

    this.broadcast({
      t: "author_changed", authorId: me.id, authorName: me.name, reason, fromId: oldAuthorId
    });
    this.broadcastMembers();
  }

  /** 作者离开 60 秒后，把身份转给最早加入且仍在线的听者；无其他成员则保留原身份。 */
  async transferAuthor(reason) {
    const meta = await this.loadMeta();
    if (!meta) return;
    const oldAuthorId = meta.authorId;
    const next = pickTransferAuthor(this.members(), oldAuthorId);
    this.authorLeftAt = null;
    try { await this.state.storage.delete("authorLeft"); } catch (_) {}
    if (!next) return;

    const nextWs = this.find(next.id);
    if (nextWs) {
      const nm = this.attachment(nextWs);
      if (nm) { nm.role = "author"; nextWs.serializeAttachment(nm); }
    }
    const oldWs = this.find(oldAuthorId);
    if (oldWs) {
      const om = this.attachment(oldWs);
      if (om) { om.role = "listener"; oldWs.serializeAttachment(om); }
    }
    meta.authorId = next.id;
    meta.authorName = next.name;
    await this.state.storage.put("meta", meta);

    this.broadcast({
      t: "author_changed", authorId: next.id, authorName: next.name, reason, fromId: oldAuthorId
    });
    this.broadcastMembers();
  }

  /** 休眠唤醒后内存 emptySince 为 null 时，从 storage 恢复上次记录的“首次变空”时间。 */
  async ensureEmptySince() {
    if (this.emptySince != null) return this.emptySince;
    try {
      const raw = await this.state.storage.get("emptySince");
      const n = raw == null ? NaN : Number(raw);
      if (Number.isFinite(n)) this.emptySince = n;
    } catch (_) {}
    return this.emptySince;
  }

  async onClose(ws) {
    const me = this.attachment(ws);
    try { ws.serializeAttachment(null); } catch (_) {}
    if (!me) return;
    // 先从 storage 兜底恢复空房起始时间，避免休眠唤醒后把“首次变空”误重置成现在。
    await this.ensureEmptySince();
    const now = Date.now();
    // 作者断线：记 60 秒离开计时，房内仍有听者时由 alarm() 转移身份；听者断线不影响作者。
    if (me.role === "author") {
      this.authorLeftAt = now;
      try { await this.state.storage.put("authorLeft", { leftAt: now }); } catch (_) {}
    }
    const remaining = this.members().length;
    if (remaining === 0) {
      // 房内无人（作者离开 / 最后一人离开 / 全员异常掉线）：统一保留 10 分钟。
      // emptySince 只在首次变空时记录，之后保持原值，到期时间始终从首次变空起算。
      if (this.emptySince == null) {
        this.emptySince = now;
        try { await this.state.storage.put("emptySince", now); } catch (_) {}
      }
      // 空房只等 10 分钟到期：作者离开计时不在这里触发 60 秒关房 / 转移。
      this.setAlarmSafe(this.emptySince + EMPTY_ROOM_TTL);
    } else {
      // 仍有人：清掉可能残留的空房计时，按作者离开剩余时间（60s 转移）或 10 分钟维护排闹钟。
      if (this.emptySince != null) await this.clearEmptySince();
      this.setAlarmSafe(now + this.nextAlarmDelay(now));
    }
    this.broadcastMembers();
    await this.syncLobby();
  }

  /** 下一次闹钟延迟：作者离开未归 → 距 60s 转移剩余；空房 → 距 10 分钟到期剩余；否则 10 分钟维护。 */
  nextAlarmDelay(now) {
    return computeAlarmDelay(now == null ? Date.now() : now, this.authorLeftAt, this.emptySince);
  }

  /* ── 成员 / 广播 ─────────────────────────────────────────── */
  attachment(ws) {
    try { return ws.deserializeAttachment() || null; } catch (_) { return null; }
  }
  sockets() {
    try { return this.state.getWebSockets() || []; } catch (_) { return []; }
  }
  members() {
    const byId = new Map();
    const self = this;
    const now = Date.now();
    this.sockets().forEach(function (ws) {
      const m = self.attachment(ws);
      if (!m || !m.id) return;
      if (m.seen && now - m.seen > HEARTBEAT_TIMEOUT) return;
      const prev = byId.get(m.id);
      if (prev && (prev.joinedAt || 0) > (m.joinedAt || 0)) return;
      byId.set(m.id, {
        id: m.id, name: m.name, role: m.role,
        avatarColor: m.avatarColor, avatarUrl: m.avatarUrl, joinedAt: m.joinedAt
      });
    });
    const out = Array.from(byId.values());
    out.sort(function (a, b) {
      const ja = a.joinedAt || 0, jb = b.joinedAt || 0;
      if (ja !== jb) return ja - jb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return out;
  }
  find(userId) {
    const list = this.sockets();
    let best = null, bestAt = -1;
    for (let i = 0; i < list.length; i++) {
      const m = this.attachment(list[i]);
      if (m && m.id === userId && (m.joinedAt || 0) >= bestAt) {
        best = list[i]; bestAt = m.joinedAt || 0;
      }
    }
    return best;
  }
  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }
  broadcast(obj, except) {
    const text = JSON.stringify(obj);
    this.sockets().forEach(function (ws) {
      if (ws === except) return;
      try { ws.send(text); } catch (_) {}
    });
  }
  broadcastMembers() {
    const members = this.members();
    this.broadcast({ t: "members", members: members, count: members.length, serverTime: Date.now() });
  }
  async kick(userId, reason) {
    const target = this.find(userId);
    if (!target) return false;
    this.send(target, { t: "kicked", reason: reason || "你已被移出房间" });
    try { target.close(4403, reason || "kicked"); } catch (_) {}
    await this.onClose(target);
    return true;
  }

  /* ── 大厅同步 / 闹钟 / 关房 ──────────────────────────────── */
  async syncLobby() {
    const meta = await this.loadMeta();
    if (!meta || !this.env.ASMR_ROOM) return;
    try {
      const lobby = this.env.ASMR_ROOM.get(this.env.ASMR_ROOM.idFromName(LOBBY_NAME));
      await lobby.fetch(new Request("https://asmr.internal/lobby/upsert", {
        method: "POST",
        body: JSON.stringify({
          meta: lobbyMeta(meta),
          online: this.members().length
        })
      }));
    } catch (_) { /* lobby 暂时不可达不阻断房间流程 */ }
  }

  /** alarm 缺失时补排一次（自愈旧版本遗留的、没有任何闹钟的僵尸房间）。 */
  async ensureAlarmScheduled() {
    try {
      const cur = await this.state.storage.getAlarm();
      if (cur == null) await this.rescheduleAlarm();
    } catch (_) { /* 本地测试环境无 getAlarm 时忽略 */ }
  }

  async rescheduleAlarm() {
    const now = Date.now();
    try { await this.state.storage.setAlarm(now + this.nextAlarmDelay(now)); }
    catch (_) { /* 本地测试环境无 alarm 实现时忽略 */ }
  }

  /**
   * DO alarm：Hibernation 唤醒后 this.meta 可能为 null，先 loadMeta() 再决策。
   *   · 房内无人：按持久化的 emptySince 计满 10 分钟才关房；未到点只顺延；
   *   · 房内有人：清空房计时；作者离开满 60s 则转移身份；再按下一截止时间排闹钟。
   */
  async alarm() {
    if (this.isLobby) return;
    const meta = await this.loadMeta();
    if (!meta) {
      // 房间不存在或已关闭：清掉残留内存与闹钟，避免空转。
      this.meta = null;
      this.authorState = null;
      this.authorLeftAt = null;
      this.emptySince = null;
      try { await this.state.storage.deleteAlarm(); } catch (_) {}
      return;
    }
    const now = Date.now();
    const members = this.members();
    if (members.length === 0) {
      const decision = emptyRoomAction(now, this.emptySince, EMPTY_ROOM_TTL);
      if (decision.action === "close") {
        await this.closeRoom("房间已无人，自动关闭");
        return;
      }
      if (decision.start) await this.persistEmptySince(now);
      if (decision.at != null) this.setAlarmSafe(decision.at);
      // 空房等待期内也刷新大厅：修正掉线/被回收后残留的错误在线人数
      await this.syncLobby();
      return;
    }
    // 房内有人：空房计时作废；作者离开超时则把身份转给最早加入的在线听者。
    if (this.emptySince != null) await this.clearEmptySince();
    if (this.authorLeftAt != null && authorTimedOut(now, this.authorLeftAt)) {
      await this.transferAuthor("timeout");
    }
    // 有人房间的维护闹钟顺带刷新大厅 updatedAt：证明房间 DO 仍在正常运转，
    // 避免被大厅当成陈旧条目；同时把在线人数修正为真实值。
    await this.syncLobby();
    const later = Date.now();
    this.setAlarmSafe(later + this.nextAlarmDelay(later));
  }

  /**
   * 关闭房间（幂等）：通知在线连接并断开 → 用真实房间 id 从大厅摘除 → 清 alarm / 存储 / 内存。
   * 休眠唤醒后 this.meta 可能为 null，必须先 loadMeta() 从 storage 取回 meta.id，
   * 否则会拿空 id 调 lobby /remove，导致大厅条目永远删不掉；meta 确实不存在则跳过摘除。
   */
  async closeRoom(reason, by) {
    const text = reason || "房间已关闭";
    const notice = { t: "closed", reason: text };
    if (by) notice.by = by;
    this.broadcast(notice);
    const sockets = this.sockets();
    for (let i = 0; i < sockets.length; i++) {
      const ws = sockets[i];
      // 先摘掉附件，避免随后触发的 webSocketClose → onClose 把已关房间重新写入空房计时 / 闹钟。
      try { ws.serializeAttachment(null); } catch (_) {}
      try { ws.close(4404, text); } catch (_) {}
    }

    let meta = this.meta;
    if (!meta) {
      try { meta = await this.loadMeta(); } catch (_) { meta = null; }
    }
    const roomId = meta && meta.id ? String(meta.id) : "";
    if (roomId && this.env && this.env.ASMR_ROOM) {
      try {
        const lobby = this.env.ASMR_ROOM.get(this.env.ASMR_ROOM.idFromName(LOBBY_NAME));
        await lobby.fetch(new Request("https://asmr.internal/lobby/remove", {
          method: "POST", body: JSON.stringify({ id: roomId })
        }));
      } catch (_) { /* lobby 暂时不可达不阻断本地清理 */ }
    }

    try { await this.state.storage.deleteAlarm(); } catch (_) {}
    try { await this.state.storage.deleteAll(); } catch (_) {}
    this.meta = null;
    this.authorState = null;
    this.authorLeftAt = null;
    this.emptySince = null;
  }
}

/* ══ Worker HTTP 分发：/api/asmr/* ════════════════════════════ */

async function readBody(request) {
  try { return await L.readJSON(request, 64 * 1024); }
  catch (_) { return null; }
}

/** 给 Promise 加超时（用于大厅向房间 DO 复核时的兜底，避免单个房间拖垮整个列表）。 */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

function b64url(obj) {
  const bytes = new TextEncoder().encode(typeof obj === "string" ? obj : JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 签发 ASMR 多人房间 LiveKit JWT（HS256）。
 * 作者 canPublish=true 推混音；听者 canPublish=false 仅订阅。
 * 逻辑与 voice-realtime.js 的 livekitToken 对齐，不改动语音模块。
 */
async function signAsmrToken(env, srv, user, channelId, canPublish) {
  const apiKey = env[srv.api_key_ref || "LIVEKIT_API_KEY"] || env.LIVEKIT_API_KEY || "";
  const secret = env[srv.secret_ref || "LIVEKIT_API_SECRET"] || env.LIVEKIT_API_SECRET || "";
  if (!apiKey || !secret) return { error: "未配置自建服务的 API Key / Secret（Worker 密钥）" };
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    iss: apiKey, sub: user.id, nbf: now - 10, exp: now + 3600,
    name: user.displayName || user.username || "成员",
    video: {
      roomJoin: true, room: channelId,
      canPublish: !!canPublish, canSubscribe: true,
      canPublishData: true, canUpdateOwnMetadata: true
    },
    metadata: JSON.stringify({ role: canPublish ? "author" : "listener" })
  }));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(header + "." + payload));
  const sigBytes = new Uint8Array(sig);
  let bin = "";
  for (let i = 0; i < sigBytes.length; i++) bin += String.fromCharCode(sigBytes[i]);
  const sigB64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { token: header + "." + payload + "." + sigB64 };
}

/**
 * /api/asmr/* 路由入口。未命中返回 null，交回主 Worker 404。
 * 所有写操作与 WebSocket 都先在 Worker 侧用 ZF 语音会话鉴权（含游客），
 * DO 内部会再校验一次身份（纵深防御）。
 */
export async function handleAsmrAPI(request, env, ctx, url) {
  const p = url.pathname;
  if (p.indexOf("/api/asmr/") !== 0) return null;
  if (!env.ASMR_ROOM) {
    return L.fail("ASMR 房间服务尚未部署，请先在 wrangler.toml 添加 DO 绑定与迁移", 503);
  }
  const method = request.method.toUpperCase();

  /* GET /api/asmr/me —— 当前登录身份（含游客），供页面判断是否需要跳转登录 */
  if (p === "/api/asmr/me" && method === "GET") {
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    return L.json({ ok: true, user: publicUser(user) });
  }

  /* GET /api/asmr/rooms —— 公开房间目录 */
  if (p === "/api/asmr/rooms" && method === "GET") {
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    const lobby = env.ASMR_ROOM.get(env.ASMR_ROOM.idFromName(LOBBY_NAME));
    return await lobby.fetch(new Request("https://asmr.internal/lobby/list"));
  }

  /* POST /api/asmr/rooms —— 创建房间（创建者为作者，其余为听者） */
  if (p === "/api/asmr/rooms" && method === "POST") {
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    const body = await readBody(request) || {};
    const built = buildRoomRecord(body, publicUser(user));
    if (!built.ok) return L.fail(built.error, 400);
    const room = built.room;
    room.id = "a" + L.randomHex(12);
    const pwCheck = validateRoomPassword(body.password);
    room.passwordHash = await hashRoomPassword(pwCheck.ok ? pwCheck.value : "");

    const roomId = env.ASMR_ROOM.idFromName("room:" + room.id);
    const initRes = await env.ASMR_ROOM.get(roomId).fetch(new Request("https://asmr.internal/init", {
      method: "POST", body: JSON.stringify(room)
    }));
    if (!initRes.ok) return L.fail("创建房间失败，请重试", 500);

    const lobby = env.ASMR_ROOM.get(env.ASMR_ROOM.idFromName(LOBBY_NAME));
    await lobby.fetch(new Request("https://asmr.internal/lobby/upsert", {
      method: "POST",
      body: JSON.stringify({
        meta: lobbyMeta(room),
        online: 0
      })
    }));
    return L.json({ ok: true, room: publicRoom(room, 0) });
  }

  /* GET /api/asmr/rooms/:id/ws?password=... —— WebSocket 加入房间 */
  const wsMatch = /^\/api\/asmr\/rooms\/([^/]+)\/ws$/.exec(p);
  if (wsMatch) {
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return L.fail("房间连接需要 WebSocket", 426);
    }
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    const roomId = env.ASMR_ROOM.idFromName("room:" + decodeURIComponent(wsMatch[1]));
    return await env.ASMR_ROOM.get(roomId).fetch(new Request(request.url, request));
  }

  /* POST /api/asmr/rooms/:id/livekit-token —— 多人音频令牌（作者可推流，听者仅订阅） */
  const tokenMatch = /^\/api\/asmr\/rooms\/([^/]+)\/livekit-token$/.exec(p);
  if (tokenMatch && method === "POST") {
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    const roomId = env.ASMR_ROOM.idFromName("room:" + decodeURIComponent(tokenMatch[1]));
    const metaRes = await env.ASMR_ROOM.get(roomId).fetch(new Request("https://asmr.internal/meta"));
    if (!metaRes.ok) return L.fail("房间不存在或已关闭", 404);
    const metaBody = await metaRes.json();
    const me = (metaBody.members || []).find((m) => m.id === user.id);
    if (!me) return L.fail("你不在该房间内", 403);
    const canPublish = me.role === "author";

    const srv = await env.DB.prepare(
      "SELECT * FROM self_hosted_servers ORDER BY COALESCE(status='active',1) DESC, created_at DESC LIMIT 1"
    ).first();
    if (!srv) {
      return L.fail("本机语音后端尚未就绪（未配置 LiveKit 服务），多人音频暂不可用", 503);
    }
    const tk = await signAsmrToken(env, srv, publicUser(user), "asmr-" + metaBody.room.id, canPublish);
    if (tk.error) return L.fail(tk.error, 503);
    const url = (srv.tls ? "wss://" : "ws://") + srv.host + ":" + srv.port;
    return L.json({ ok: true, token: tk.token, url, canPublish });
  }

  /* POST /api/asmr/rooms/:id/{leave,kick,close} —— 离开 / 踢人 / 关闭 */
  const actMatch = /^\/api\/asmr\/rooms\/([^/]+)\/(leave|kick|close)$/.exec(p);
  if (actMatch && method === "POST") {
    const user = await currentUser(env, request);
    if (!user || user.status !== "active") {
      return L.fail("请先登录 ZF 语音（可使用游客登录）", 401);
    }
    const roomId = env.ASMR_ROOM.idFromName("room:" + decodeURIComponent(actMatch[1]));
    const toDO = new Request("https://asmr.internal/" + actMatch[2], request);
    return await env.ASMR_ROOM.get(roomId).fetch(toDO);
  }

  return null;
}
