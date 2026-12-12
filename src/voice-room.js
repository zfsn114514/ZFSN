/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— Durable Object：房间信令 / 成员状态 / 设置实时下发
 *
 *  架构约束（2026-11-14 用户追加）：
 *    生产后端只有 Cloudflare Worker。本 DO 就是 Worker 的一部分，
 *    用户电脑不需要跑任何常驻服务；浏览器只连 wss 到这个 DO。
 *
 *  用 WebSocket Hibernation API：
 *    state.acceptWebSocket(ws) + ws.serializeAttachment(member)
 *    成员状态挂在连接附件上，DO 被休眠唤醒后无需重建内存表也能恢复。
 *
 *  同一个类同时被本地开发测试台（tools/dev/voice-dev-server.mjs）复用：
 *    那里用 ws 包包一层 NodeWebSocket 提供同名方法，
 *    于是本地与线上跑的是完全相同的房间逻辑。
 * ══════════════════════════════════════════════════════════════ */

import * as C from "./voice-core.js";

const STATE_FIELDS = ["mic", "deaf", "speaking", "sharing", "quality", "ptt"];

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

function channelOf(request) {
  const u = new URL(request.url);
  const m = u.pathname.match(/\/rooms\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : (u.searchParams.get("channel") || "");
}

export class VoiceRoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.chatMessages = [];
  }

  /* ── Cloudflare 入口：WebSocket 升级 / 内部 HTTP ─────────────── */
  async fetch(request) {
    if ((request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0], server = pair[1];
      // Hibernation：必须先 accept，之后的 async 校验不会让连接断掉
      this.state.acceptWebSocket(server);
      const url = new URL(request.url);
      const channel = url.searchParams.get("channel") || channelOf(request);
      const ticket = await C.verifyRoomTicket(this.env, url.searchParams.get("ticket"), channel);
      if (!ticket) {
        try { server.close(4401, "房间票据无效或已过期"); } catch (_) {}
        return new Response(null, { status: 401 });
      }
      this.attach(server, ticket, channel);
      return new Response(null, { status: 101, webSocket: client });
    }
    return await this.http(request);
  }

  /* ── 连接附着（线上 / 本地共用） ───────────────────────────── */
  attach(ws, ticket, channel) {
    // 同一账号只允许一条活跃连接。
    // 来回切频道、重复点选、断线重连残留、多标签页都会让旧 WebSocket 留在
    // getWebSockets() 里，成员列表就会堆出一堆同名管理员（2026-11-14 线上 bug）。
    // 这里在新连接附着前先踢掉同 id 的旧连接，前端的 joinSeq 则是第一道防线。
    const self = this;
    this.sockets().forEach(function (other) {
      if (other === ws) return;
      const old = self.attachment(other);
      if (!old || old.id !== ticket.u) return;
      try { other.serializeAttachment(null); } catch (_) {}
      try { other.close(4402, "同一账号已在其他频道或窗口连接"); } catch (_) {}
    });
    const member = {
      id: ticket.u,
      name: ticket.n || "成员",
      color: ticket.color || C.avatarColorFor(ticket.u),
      avatarUrl: C.sanitizeAvatarUrl(ticket.avatarUrl),
      role: ticket.r || "user",
      mic: true, deaf: false, speaking: false, sharing: false,
      quality: "", publications: [],
      channel: channel,
      joinedAt: Date.now(),
      seen: Date.now()
    };
    ws.serializeAttachment(member);
    this.send(ws, {
      t: "hello", self: member, members: this.members(),
      settings: this.settings, revision: this.revision || 1,
      chat: this.chatMessages.slice(-50), channel: channel, serverTime: Date.now()
    });
    this.broadcastMembers();
    this.broadcast({ t: "notice", text: member.name + " 加入了频道" }, ws);
  }

  /* ── WebSocket Hibernation 回调 ────────────────────────────── */
  async webSocketMessage(ws, message) { this.onMessage(ws, String(message || "")); }
  async webSocketClose(ws) { this.onClose(ws); }
  async webSocketError(ws) { this.onClose(ws); }

  /** 本地测试台也会直接调用这个方法（ws 包没有 Hibernation 回调）。 */
  onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { return; }
    if (!msg || typeof msg.t !== "string") return;
    const me = this.attachment(ws);
    if (!me) return;
    /* 任何上行消息（尤其是每 4 秒一次的 ping）都算一次「还活着」。
       没有这条，被平台/中间设备静默回收的连接会永远留在成员列表里，
       表现为人数虚高、房间明明没人却提示「频道已满」。 */
    me.seen = Date.now();

    switch (msg.t) {
      case "state": {
        const patch = {};
        STATE_FIELDS.forEach(function (k) {
          if (msg[k] !== undefined) patch[k] = !!msg[k];
        });
        if (msg.quality !== undefined) patch.quality = String(msg.quality).slice(0, 40);
        Object.assign(me, patch);
        ws.serializeAttachment(me);
        this.broadcastMembers();
        return;
      }
      case "profile": {
        if (typeof msg.name === "string" && msg.name.trim() && msg.name.length <= 24) me.name = msg.name.trim();
        // avatarUrl 必须过白名单：只允许本站头像路径 / 位图 base64，
        // 拒绝 svg data URI、外链与可注入 CSS 的任意字符串。
        const safeAvatar = C.sanitizeAvatarUrl(msg.avatarUrl);
        if (safeAvatar !== null) me.avatarUrl = safeAvatar;
        ws.serializeAttachment(me);
        this.broadcastMembers();
        return;
      }
      case "pub": {
        const list = Array.isArray(msg.tracks) ? msg.tracks.slice(0, 8) : [];
        me.publications = list.map(function (x) {
          return {
            sessionId: String(x.sessionId || "").slice(0, 80),
            trackName: String(x.trackName || "").slice(0, 40),
            kind: x.kind === "video" ? "video" : "audio"
          };
        }).filter(function (x) { return x.sessionId && x.trackName; });
        me.sharing = me.publications.some(function (x) { return x.kind === "video"; });
        ws.serializeAttachment(me);
        this.broadcastMembers();
        return;
      }
      case "signal": {
        // 本地 Mesh 传输的 SDP / ICE 中继：只转发给指定成员，不广播
        const target = this.find(String(msg.to || ""));
        if (target) this.send(target, { t: "signal", from: me.id, data: msg.data });
        return;
      }
      case "chat": {
        const rawText = typeof msg.text === "string" ? msg.text.trim() : "";
        let file = null;
        if (msg.file && typeof msg.file === "object") {
          // 文件元数据只信服务端上传接口的 id；URL 永远由 id 拼出来，
          // 不接受客户端塞进来的任意地址（防止聊天里出现 javascript: 或外链）。
          const fid = String(msg.file.id || "");
          const fname = String(msg.file.name || "").replace(/[\r\n"<>]/g, "").slice(0, 120);
          const ftype = String(msg.file.type || "").slice(0, 80);
          const fsize = Number(msg.file.size) || 0;
          if (!/^[a-f0-9]{16,64}$/i.test(fid) || !fname || fsize < 1 || fsize > 8 * 1024 * 1024) {
            this.send(ws, { t: "error", text: "附件信息不合法" });
            return;
          }
          file = { id: fid, name: fname, size: fsize, type: ftype,
            url: "/api/voice/files/" + fid };
        }
        if ((!rawText && !file) || rawText.length > 500) {
          this.send(ws, { t: "error", text: "消息需为 1~500 个字符，或附带一个附件" });
          return;
        }
        const now = Date.now();
        const recent = (me.chatSentAt || []).filter(function (at) { return now - at < 3000; });
        if (recent.length >= 5) { this.send(ws, { t: "error", text: "发送太快，请稍后再试" }); return; }
        recent.push(now);
        me.chatSentAt = recent;
        ws.serializeAttachment(me);
        const message = { t: "chat", id: C.randomHexString(12), memberId: me.id,
          name: me.name, color: me.color, avatarUrl: me.avatarUrl || null, text: rawText,
          file: file, ts: now };
        this.chatMessages.push(message);
        if (this.chatMessages.length > 100) this.chatMessages.shift();
        this.broadcast(message);
        return;
      }
      case "ping":
        this.send(ws, { t: "pong", ts: msg.ts || 0, serverTime: Date.now() });
        return;
      case "kick": {
        if (me.role !== "admin") { this.send(ws, { t: "error", text: "只有管理员可以踢出成员" }); return; }
        this.kick(String(msg.userId || ""), "管理员将你移出了频道", ws);
        return;
      }
      case "mute": {
        if (me.role !== "admin") { this.send(ws, { t: "error", text: "只有管理员可以禁言成员" }); return; }
        const t = this.find(String(msg.userId || ""));
        if (!t) return;
        const tm = this.attachment(t);
        tm.mic = false;
        t.serializeAttachment(tm);
        this.send(t, { t: "forcedMute", muted: true, by: me.name });
        this.broadcastMembers();
        return;
      }
      default:
        return;
    }
  }

  onClose(ws) {
    const me = this.attachment(ws);
    try { ws.serializeAttachment(null); } catch (_) {}
    if (!me) return;
    // 切换频道时新旧连接可能短暂重叠；同一账号还有连接时不算真正离开，
    // 避免刷屏「admin 离开了频道」+「admin 加入了频道」。
    const stillHere = this.members().some(function (x) { return x.id === me.id; });
    if (!stillHere) this.broadcast({ t: "notice", text: me.name + " 离开了频道" }, ws);
    this.broadcastMembers();
  }

  /* ── 成员 / 广播 ───────────────────────────────────────────── */
  attachment(ws) {
    try { return ws.deserializeAttachment() || null; } catch (_) { return null; }
  }
  sockets() {
    try { return this.state.getWebSockets() || []; } catch (_) { return []; }
  }
  members() {
    // 按用户 id 去重：即便旧连接短暂残留（Hibernation 的 close 回调是异步的），
    // 同一个人在成员列表里也只会出现一次，保留 joinedAt 最新的那条状态。
    const byId = new Map();
    const self = this;
    const now = Date.now();
    this.sockets().forEach(function (ws) {
      const m = self.attachment(ws);
      if (!m || !m.id) return;
      // 心跳超时：客户端每 4 秒 ping 一次，3 分钟毫无音信的连接视为已失效。
      // 阈值给得宽松，是为了兼容后台标签页被浏览器节流（可能一分钟才 ping 一次）。
      if (m.seen && now - m.seen > 180000) return;
      const prev = byId.get(m.id);
      if (prev && (prev.joinedAt || 0) > (m.joinedAt || 0)) return;
      byId.set(m.id, {
        id: m.id, name: m.name, color: m.color, avatarUrl: C.sanitizeAvatarUrl(m.avatarUrl),
        role: m.role, mic: m.mic, deaf: m.deaf, speaking: m.speaking,
        sharing: m.sharing, quality: m.quality,
        publications: m.publications || [], joinedAt: m.joinedAt
      });
    });
    const out = Array.from(byId.values());
    // 稳定排序，避免每次广播顺序跳动导致前端重复渲染
    out.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
    return out;
  }
  find(userId) {
    // 有多条残留连接时优先操作最新的一条，避免踢人 / 禁言 / 信令发错对象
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
  kick(userId, reason, byWs) {
    const target = this.find(userId);
    if (!target) return false;
    this.send(target, { t: "kicked", reason: reason || "你已被移出频道" });
    try { target.close(4403, reason || "kicked"); } catch (_) {}
    this.onClose(target);
    if (byWs) this.send(byWs, { t: "notice", text: "已移出该成员" });
    return true;
  }

  /* ── 内部 HTTP（只由 Worker 通过 DO binding 调用） ─────────── */
  async http(request) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const p = url.pathname.replace(/\/+$/, "");

    if (p.endsWith("/state") && method === "GET") {
      return json({
        ok: true, channel: channelOf(request),
        members: this.members(), count: this.members().length,
        settings: this.settings || null, revision: this.revision || 1
      });
    }
    if (p.endsWith("/channel") && method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      this.broadcast({ t: "channel", name: String(body.name || "频道").slice(0, 24) });
      return json({ ok: true });
    }
    if (p.endsWith("/settings") && method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      this.settings = body.settings || null;
      this.revision = Number(body.revision) || (this.revision || 1) + 1;
      this.broadcast({ t: "settings", settings: this.settings, revision: this.revision, serverTime: Date.now() });
      return json({ ok: true, revision: this.revision });
    }
    if (p.endsWith("/kick") && method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      return json({ ok: this.kick(String(body.userId || ""), body.reason || "管理员将你移出了频道") });
    }
    if (p.endsWith("/mute") && method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      const target = this.find(String(body.userId || ""));
      if (target) {
        const m = this.attachment(target);
        m.mic = false;
        target.serializeAttachment(m);
        this.send(target, { t: "forcedMute", muted: true, by: "管理员" });
        this.broadcastMembers();
      }
      return json({ ok: !!target });
    }
    if (p.endsWith("/notice") && method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      this.broadcast({ t: "notice", text: String(body.text || "").slice(0, 200) });
      return json({ ok: true });
    }
    if (p.endsWith("/close") && method === "POST") {
      this.broadcast({ t: "kicked", reason: "该频道已被删除" });
      this.sockets().forEach(function (ws) {
        try { ws.close(4404, "channel deleted"); } catch (_) {}
      });
      return json({ ok: true });
    }
    return json({ ok: false, error: "DO 内部接口不存在" }, 404);
  }
}
