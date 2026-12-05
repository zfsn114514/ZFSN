/* ══════════════════════════════════════════════════════════════
 *  在线画板 —— Durable Object：公共画板的共享文档
 *
 *  一块板（idFromName("main")），所有人连同一个 DO：
 *    · 新连接进来先收全量记录（init），之后只收增量补丁（patch）
 *    · 浏览器把本地用户改动（source=user）打成补丁发上来，
 *      DO 合并后广播给其他连接 —— 每个人的记录 id 全局唯一，互不覆盖
 *    · 记录逐条落进 DO 的 SQLite（键 r:<id>），休眠/重启后自动恢复
 *
 *  为什么不用「整份快照互相覆盖」：两个人同时画，后上传的会把先画的冲掉。
 *  增量补丁按 id 合并，天然不打架，这是共享板能不能用的分界线。
 * ══════════════════════════════════════════════════════════════ */

import { applyPatch, patchIsEmpty, isSharedRecord } from "./board-store.js";

const SAVE_DEBOUNCE_MS = 700;

function safeSend(ws, payload) {
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}

export class BoardDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.doc = null;          // Map<id, record>，首次用到时才从存储读取
    this.pending = new Map(); // 待落盘的 键 → 记录（null 表示删除）
    this.saveTimer = null;
    /* 诊断计数：只放内存，供 /api/board/stats 观察同步是否真的发生 */
    this.stats = { msgs: 0, patches: 0, applied: 0, broadcastSent: 0, lastSockets: 0, lastAt: 0, lastError: "" };
  }

  /* 惰性加载：Hibernation 唤醒后内存会被清空，这里重新拼回文档 */
  async load() {
    if (this.doc) return this.doc;
    const doc = new Map();
    const stale = [];
    const stored = await this.state.storage.list({ prefix: "r:" });
    for (const [key, record] of stored) {
      /* 只认文档作用域记录；早先误存的 camera/instance 等会话记录顺手清掉，
         否则新客户端 put() 会报错，连带着整批 init 都应用不上 */
      if (record && typeof record.id === "string" && isSharedRecord(record)) doc.set(record.id, record);
      else stale.push(key);
    }
    this.doc = doc;
    if (stale.length) {
      try { await this.state.storage.delete(stale); } catch (_) { /* 清不掉也不影响读 */ }
    }
    return doc;
  }

  online() {
    try {
      return this.state.getWebSockets().length;
    } catch (_) {
      return 0;
    }
  }

  broadcast(payload, except) {
    let sent = 0;
    const all = this.state.getWebSockets();
    for (const ws of all) {
      if (ws === except) continue;
      if (safeSend(ws, payload)) sent++;
    }
    if (payload && payload.t === "patch") {
      this.stats.broadcastSent += sent;
      this.stats.lastSockets = all.length;
      this.stats.lastAt = Date.now();
    }
    return sent;
  }

  async fetch(request) {
    /* 清空整块板：只允许 Worker 侧校验过管理员身份后转发过来（POST /reset） */
    if (request.method === "POST") {
      const doc = await this.load();
      const keys = [...doc.keys()].map((id) => "r:" + id);
      doc.clear();
      this.pending.clear();
      if (this.saveTimer) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      if (keys.length) await this.state.storage.delete(keys);
      this.stats.applied = 0;
      this.broadcast({ t: "reload" });
      return new Response(JSON.stringify({ ok: true, cleared: keys.length }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    const upgrade = (request.headers.get("Upgrade") || "").toLowerCase();
    if (upgrade !== "websocket") {
      /* 普通 GET 给个健康检查/调试用的小结果，别把升级请求当 API 用 */
      const doc = await this.load();
      return new Response(JSON.stringify({ records: doc.size, online: this.online(), ...this.stats }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ joined: Date.now() });

    /* 先把 101 交回去，再发全量 init。
       之前是「读完存储 → 发 init → 才 return 101」：画板上图形一多，init
       有几百 KB，握手就要等好几秒，同时打开的第二、第三个标签页会直接
       被客户端当成「连接没建立就断了」——这正是“只有一个人能连上”的元凶。 */
    this.state.waitUntil((async () => {
      try {
        const doc = await this.load();
        safeSend(server, { t: "init", records: [...doc.values()], n: this.online() });
        this.broadcast({ t: "presence", n: this.online() }, server);
      } catch (_) { /* 发失败就等客户端重连 */ }
    })());

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    this.stats.msgs += 1;
    if (typeof message !== "string" || message.length > 8 * 1024 * 1024) return;
    let data;
    try {
      data = JSON.parse(message);
    } catch (_) {
      return;
    }
    if (!data || data.t !== "patch") {
      if (data && data.t === "ping") safeSend(ws, { t: "pong" });
      /* 客户端发现自己和服务端条数对不上时，单独要一份全量做对账 */
      else if (data && data.t === "resync") {
        const doc = await this.load();
        safeSend(ws, { t: "init", records: [...doc.values()], n: this.online(), resync: true });
      }
      return;
    }

    const doc = await this.load();
    const applied = applyPatch(doc, data);
    this.stats.patches += 1;
    if (!patchIsEmpty(applied)) this.stats.applied += 1;
    if (patchIsEmpty(applied)) return;

    /* 广播给其他人：只带真正生效的条目，坏了的那部分不会污染别人；
       size 让收端能自查有没有漏消息 */
    this.broadcast(
      { t: "patch", added: applied.added, updated: applied.updated, removed: applied.removed, size: doc.size },
      ws
    );
    if (applied.overflow) safeSend(ws, { t: "notice", msg: "画板记录数已达上限，最早的图形已被清理" });

    this.queueSave(applied);
  }

  async webSocketClose(ws) {
    this.broadcast({ t: "presence", n: this.online() });
    await this.flush();
  }

  async webSocketError(ws) {
    this.broadcast({ t: "presence", n: this.online() });
  }

  /* ── 落盘：合并同一次改动里的多条记录，一次性写出 ── */
  queueSave(applied) {
    for (const record of applied.added) this.pending.set("r:" + record.id, record);
    for (const record of applied.updated) this.pending.set("r:" + record.id, record);
    for (const id of applied.removed) this.pending.set("r:" + id, null);
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch(() => {});
    }, SAVE_DEBOUNCE_MS);
  }

  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();

    const puts = {};
    const deletes = [];
    for (const [key, value] of batch) {
      if (value === null) deletes.push(key);
      else puts[key] = value;
    }
    try {
      if (Object.keys(puts).length) await this.state.storage.put(puts);
      if (deletes.length) await this.state.storage.delete(deletes);
    } catch (_) {
      /* 写失败（比如单条太大）不该让连接断掉：把没写成功的放回队列，下次再试 */
      for (const [key, value] of batch) if (!this.pending.has(key)) this.pending.set(key, value);
    }
  }
}
