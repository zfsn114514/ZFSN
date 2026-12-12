/* ============================================================
 * GameMatchDO：游戏 PK 匹配 + 同局数据 + 结果结算
 *
 * 为什么用 Durable Object：
 *   · Workers 请求之间不能共享内存，匹配队列必须有一个单点；
 *   · 双方必须拿到完全相同的词库 / 雷区，由 DO 生成一次再下发；
 *   · 结果先由 DO 合并，再一次性落 D1，避免两个客户端互相覆盖。
 *
 * 当前房间是内存态：DO 重启后未完成对局会丢，这是有意的取舍。
 * 已结束对局会立即写入 D1，公开榜不受影响。
 * ============================================================ */

import { buildTypingContent, buildMinesweeperContent } from "./game-content.js";
import { saveMatchResult } from "./games.js";

const TYPING_MODES = new Set([
  "pinyin", "zh-words", "zh-sentence",
  "words", "en-words", "sentence", "en-sentence"
]);
const MS_DIFFICULTIES = new Set(["beginner", "intermediate", "expert", "custom"]);
const RESULT_GRACE_MS = 30 * 1000;

function cleanText(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, "").trim().slice(0, max || 64);
}
function num(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
function uid() {
  return "m" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
}

function typingScore(m) {
  return {
    cpm: num(m.cpm, 0, 2000, 0),
    accuracy: num(m.accuracy, 0, 100, 0),
    combo: Math.round(num(m.combo, 0, 100000, 0)),
    elapsedMs: Math.round(num(m.elapsedMs, 0, 6 * 3600 * 1000, 0)),
    score: num(m.cpm, 0, 2000, 0)
  };
}
function minesweeperScore(m) {
  return {
    cpm: 0,
    accuracy: num(m.accuracy, 0, 100, 0),
    combo: 0,
    elapsedMs: Math.round(num(m.elapsedMs, 0, 24 * 3600 * 1000, 0)),
    score: Math.round(num(m.elapsedMs, 0, 24 * 3600 * 1000, 0)),
    won: !!m.won,
    progress: num(m.progress, 0, 1, 0),
    revealed: Math.round(num(m.revealed, 0, 100000, 0)),
    total: Math.round(num(m.total, 0, 100000, 0))
  };
}

export function outcomeForTyping(a, b) {  if (Math.abs(a.cpm - b.cpm) > 0.01) return a.cpm > b.cpm ? "a" : "b";
  if (Math.abs(a.accuracy - b.accuracy) > 0.01) return a.accuracy > b.accuracy ? "a" : "b";
  if (a.combo !== b.combo) return a.combo > b.combo ? "a" : "b";
  if (a.elapsedMs !== b.elapsedMs) return a.elapsedMs < b.elapsedMs ? "a" : "b";
  return "draw";
}

export function outcomeForMinesweeper(a, b) {
  if (a.won !== b.won) return a.won ? "a" : "b";
  if (a.won && b.won) {
    if (a.elapsedMs !== b.elapsedMs) return a.elapsedMs < b.elapsedMs ? "a" : "b";
    return "draw";
  }
  if (Math.abs(a.progress - b.progress) > 0.0001) return a.progress > b.progress ? "a" : "b";
  if (a.revealed !== b.revealed) return a.revealed > b.revealed ? "a" : "b";
  return "draw";
}

export class GameMatchDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.queue = [];
    this.rooms = new Map();
    this.sockets = new Map();
  }

  async fetch(request) {
    const upgrade = (request.headers.get("Upgrade") || "").toLowerCase();
    if (upgrade !== "websocket") {
      return new Response("GameMatchDO requires WebSocket", { status: 426 });
    }
    const user = {
      id: cleanText(request.headers.get("x-game-user-id") || "", 64),
      name: cleanText(decodeURIComponent(request.headers.get("x-game-user-name") || "ZFSN 玩家"), 24),
      color: cleanText(request.headers.get("x-game-user-avatar") || "#ff2d4a", 16)
    };
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(user.id)) {
      return new Response("missing user", { status: 401 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    server._user = user;
    server._roomId = "";
    server._queued = false;
    this.sockets.set(user.id, server);
    server.addEventListener("message", (event) => {
      this.onMessage(server, event.data).catch(() => {
        this.send(server, { type: "error", message: "服务器处理消息失败" });
      });
    });
    server.addEventListener("close", () => this.onClose(server));
    server.addEventListener("error", () => this.onClose(server));
    this.send(server, {
      type: "hello",
      user,
      online: this.onlineCount(),
      message: "已连接 PK 匹配服务"
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  onlineCount() {
    let n = 0;
    for (const ws of this.sockets.values()) if (ws.readyState === 1) n += 1;
    return n;
  }

  send(ws, data) {
    if (!ws || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(data)); } catch (_) {}
  }

  roomOf(ws) {
    return ws && ws._roomId ? this.rooms.get(ws._roomId) : null;
  }

  async onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { return; }
    if (!msg || typeof msg.type !== "string") return;
    const user = ws._user;
    if (!user) return;

    if (msg.type === "ping") {
      this.send(ws, { type: "pong", t: Date.now() });
      return;
    }
    if (msg.type === "leave") {
      this.removeFromQueue(ws);
      const room = this.roomOf(ws);
      if (room && room.status !== "finished") {
        this.finish(room, "abandoned", user.id).catch(() => {});
      } else if (!room) {
        this.send(ws, { type: "left" });
      }
      return;
    }
    if (msg.type === "join") {
      if (ws._roomId && this.rooms.has(ws._roomId)) {
        this.send(ws, { type: "error", message: "你已经在对局中" });
        return;
      }
      const game = msg.game === "minesweeper" ? "minesweeper" : "typing";
      const mode = cleanText(msg.mode || "", 32);
      const difficulty = cleanText(msg.difficulty || "beginner", 32);
      if (game === "typing" && !TYPING_MODES.has(mode)) {
        this.send(ws, { type: "error", message: "不支持的打字模式" });
        return;
      }
      if (game === "minesweeper" && !MS_DIFFICULTIES.has(difficulty)) {
        this.send(ws, { type: "error", message: "不支持的扫雷难度" });
        return;
      }
      const custom = game === "minesweeper" ? {
        rows: Math.round(num(msg.custom && msg.custom.rows, 5, 24, 12)),
        cols: Math.round(num(msg.custom && msg.custom.cols, 5, 40, 12)),
        mines: Math.round(num(msg.custom && msg.custom.mines, 1, 999, 24))
      } : null;
      const entry = {
        ws, user, game, mode,
        difficulty: game === "minesweeper" ? difficulty : "",
        custom, joinedAt: Date.now()
      };
      this.removeFromQueue(ws);
      this.queue.push(entry);
      ws._queued = true;
      this.send(ws, {
        type: "queued",
        game, mode, difficulty: entry.difficulty, custom,
        position: this.queue.filter((q) => q.game === game && q.mode === mode).length,
        online: this.onlineCount()
      });
      this.tryMatch(entry);
      return;
    }
    if (msg.type === "result") {
      const room = this.roomOf(ws);
      if (!room || room.status !== "playing") return;
      const p = room.players[user.id];
      if (!p || p.result) return;
      p.result = room.game === "typing"
        ? typingScore(msg.result || {})
        : minesweeperScore(msg.result || {});
      p.submittedAt = Date.now();
      this.send(ws, { type: "result_saved", waiting: !this.bothSubmitted(room) });
      const other = this.otherPlayer(room, user.id);
      if (other) this.send(other.ws, { type: "opponent_submitted" });
      if (this.bothSubmitted(room)) {
        await this.finish(room, "completed");
      } else {
        clearTimeout(room.timeout);
        room.timeout = setTimeout(() => {
          this.finish(room, "timeout", user.id).catch(() => {});
        }, RESULT_GRACE_MS);
      }
    }
  }

  sameQueueEntry(a, b) {
    if (a.user.id === b.user.id) return false;
    if (a.game !== b.game) return false;
    if (a.game === "typing") return a.mode === b.mode;
    if (a.difficulty !== b.difficulty) return false;
    if (a.difficulty !== "custom") return true;
    return a.custom && b.custom &&
      a.custom.rows === b.custom.rows &&
      a.custom.cols === b.custom.cols &&
      a.custom.mines === b.custom.mines;
  }

  tryMatch(entry) {
    if (!entry || entry.ws._roomId) return;
    for (let i = 0; i < this.queue.length; i += 1) {
      const other = this.queue[i];
      if (other === entry) continue;
      if (other.ws.readyState !== 1) continue;
      if (!this.sameQueueEntry(entry, other)) continue;
      this.queue = this.queue.filter((q) => q !== entry && q !== other);
      entry.ws._queued = false;
      other.ws._queued = false;
      this.createRoom(entry, other).catch(() => {
        this.send(entry.ws, { type: "error", message: "创建对局失败，请重试" });
        this.send(other.ws, { type: "error", message: "创建对局失败，请重试" });
      });
      return;
    }
  }

  removeFromQueue(ws) {
    this.queue = this.queue.filter((q) => q.ws !== ws);
    ws._queued = false;
  }

  bothSubmitted(room) {
    return Object.keys(room.players).every((id) => !!room.players[id].result);
  }

  otherPlayer(room, userId) {
    const id = Object.keys(room.players).find((k) => k !== userId);
    return id ? room.players[id] : null;
  }

  async createRoom(a, b) {
    const game = a.game;
    const content = game === "typing"
      ? buildTypingContent(a.mode)
      : buildMinesweeperContent(a.difficulty, a.custom);
    if (!content) throw new Error("unsupported content");
    const id = uid();
    const now = Date.now();
    const room = {
      id, game, mode: a.mode,
      difficulty: a.difficulty || "",
      variant: "",
      content,
      status: "countdown",
      createdAt: now,
      startedAt: now + 3000,
      players: {},
      timeout: null
    };
    for (const entry of [a, b]) {
      const ws = entry.ws;
      ws._roomId = id;
      room.players[entry.user.id] = {
        id: entry.user.id,
        name: entry.user.name,
        color: entry.user.color,
        ws,
        result: null
      };
    }
    this.rooms.set(id, room);
    const ids = Object.keys(room.players);
    for (const pid of ids) {
      const me = room.players[pid];
      const op = room.players[ids.find((x) => x !== pid)];
      this.send(me.ws, {
        type: "matched",
        matchId: id,
        game,
        mode: a.mode,
        difficulty: room.difficulty,
        content,
        opponent: op ? { id: op.id, displayName: op.name, avatarColor: op.color } : null,
        startAt: room.startedAt
      });
    }
    setTimeout(() => {
      if (room.status !== "countdown") return;
      room.status = "playing";
      for (const pid of ids) {
        const me = room.players[pid];
        this.send(me.ws, {
          type: "start",
          matchId: id,
          startAt: Date.now(),
          content
        });
      }
    }, Math.max(0, room.startedAt - Date.now()));
  }

  async finish(room, reason, leavingId) {
    if (!room || room.status === "finished") return;
    if (room.timeout) clearTimeout(room.timeout);
    room.status = "finished";
    const ids = Object.keys(room.players);
    const a = room.players[ids[0]];
    const b = room.players[ids[1]];
    let outcome = "draw";
    if (reason === "abandoned" && leavingId) {
      outcome = leavingId === a.id ? "b" : "a";
    } else if (reason === "timeout" && leavingId) {
      // leavingId 在这条路径上代表「已经交卷、等待超时」的那个人，应该判他赢。
      outcome = leavingId === a.id ? "a" : "b";
    } else if (a.result && b.result) {
      const r = room.game === "typing" ? outcomeForTyping(a.result, b.result) : outcomeForMinesweeper(a.result, b.result);
      outcome = r;
    } else if (a.result) {
      outcome = "a";
    } else if (b.result) {
      outcome = "b";
    }

    const results = {};
    for (const p of [a, b]) {
      let o;
      if (!p.result) o = "abandoned";
      else if (outcome === "draw") o = "draw";
      else o = outcome === "a" && p === a || outcome === "b" && p === b ? "win" : "loss";
      results[p.id] = {
        outcome: o,
        metrics: p.result || { cpm: 0, accuracy: 0, combo: 0, elapsedMs: 0 }
      };
      this.send(p.ws, {
        type: "finish",
        matchId: room.id,
        reason,
        outcome: o,
        winnerId: outcome === "a" ? a.id : outcome === "b" ? b.id : "",
        players: [a, b].map((x) => ({
          id: x.id,
          displayName: x.name,
          avatarColor: x.color,
          outcome: results[x.id].outcome,
          metrics: results[x.id].metrics
        })),
        result: results[p.id].metrics
      });
    }

    try {
      await saveMatchResult(this.env, {
        id: room.id,
        game: room.game,
        mode: room.mode,
        variant: room.variant,
        difficulty: room.difficulty,
        status: "finished",
        config: room.content && room.content.config || null,
        seed: "",
        players: Object.fromEntries([a, b].map((p) => [p.id, { id: p.id, displayName: p.name }])),
        winnerId: outcome === "a" ? a.id : outcome === "b" ? b.id : "",
        results,
        startedAt: room.startedAt,
        endedAt: Date.now(),
        createdAt: room.createdAt,
        ranked: true
      });
    } catch (_) {
      /* 战绩落库失败不回滚对局，客户端仍能看到结果 */
    }
    this.rooms.delete(room.id);
    setTimeout(() => {
      try { a.ws.close(1000, "match finished"); } catch (_) {}
      try { b.ws.close(1000, "match finished"); } catch (_) {}
    }, 2500);
  }

  onClose(ws) {
    this.removeFromQueue(ws);
    this.sockets.delete(ws._user && ws._user.id);
    const room = this.roomOf(ws);
    if (room && room.status !== "finished") {
      this.finish(room, "abandoned", ws._user && ws._user.id).catch(() => {});
    }
  }
}
