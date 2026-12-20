/* ZF ASMR 多人房间：大厅陈旧条目复核 / 空房回收 / 心跳存活的 DO 级单测。
 * 用内存版 state.storage + 假 WebSocket 直接驱动 AsmrRoomDO，不依赖 wrangler。
 * 覆盖线上出现过的「房间关了/没人了，大厅列表里却一直留着」问题：
 *   · 房间 DO 已无 meta（旧版 closeRoom 没摘干净）→ 大厅复核时直接删除；
 *   · 空房已超过 10 分钟保留期但闹钟丢失（旧版遗留僵尸房）→ 复核时立即关房并删除；
 *   · 房间 DO 仍有在线成员 → 只刷新在线数与时间，不误删；
 *   · 未陈旧的新条目 → 不发任何复核请求。 */
import assert from "node:assert/strict";
import {
  AsmrRoomDO,
  lobbyMeta,
  lobbyEntrySeenAt,
  isLobbyEntryStale,
  EMPTY_ROOM_TTL,
  LOBBY_STALE_MS
} from "../../src/asmr-room.js";

/* ── 纯函数 ─────────────────────────────────────────────────── */
const T0 = 1_700_000_000_000;
const meta = {
  id: "r1", name: "1", maxMembers: 2, locked: false,
  authorId: "u1", authorName: "ZFSN", passwordHash: "x"
};
const lm = lobbyMeta(meta);
assert.deepEqual(lm, {
  id: "r1", name: "1", maxMembers: 2, locked: false,
  authorId: "u1", authorName: "ZFSN"
}, "lobbyMeta 只带大厅需要的字段，不泄露 passwordHash 等内部字段");

assert.equal(lobbyEntrySeenAt({ updatedAt: T0, checkedAt: T0 + 5 }), T0 + 5, "取 updatedAt / checkedAt 较大者");
assert.equal(lobbyEntrySeenAt({}), 0, "缺失时间按 0 处理");
assert.equal(lobbyEntrySeenAt(null), 0);

assert.equal(isLobbyEntryStale({ updatedAt: T0 }, T0 + LOBBY_STALE_MS - 1), false, "未到阈值不算陈旧");
assert.equal(isLobbyEntryStale({ updatedAt: T0 }, T0 + LOBBY_STALE_MS), true, "刚好到阈值算陈旧");
assert.equal(isLobbyEntryStale({ updatedAt: T0, checkedAt: T0 + 60_000 }, T0 + LOBBY_STALE_MS), false,
  "checkedAt 较新则不算陈旧");
assert.equal(isLobbyEntryStale({}, T0 + 1), true, "旧版没有时间戳的条目立即视为陈旧");
assert.equal(isLobbyEntryStale({ updatedAt: T0 }, NaN), false, "非法 now 不误判");
assert.equal(LOBBY_STALE_MS, EMPTY_ROOM_TTL + 2 * 60 * 1000, "陈旧阈值 = 空房 10 分钟 + 2 分钟宽限");

/* ── 内存版 DO 环境 ─────────────────────────────────────────── */

class FakeStorage {
  constructor() { this.map = new Map(); this.alarm = null; }
  async get(k) { return this.map.get(k); }
  async put(k, v) { this.map.set(k, v); }
  async delete(k) { this.map.delete(k); }
  async deleteAll() { this.map.clear(); }
  async setAlarm(ts) { this.alarm = ts; }
  async getAlarm() { return this.alarm; }
  async deleteAlarm() { this.alarm = null; }
}

class FakeSocket {
  constructor(attachment) { this.att = attachment; this.closed = false; this.sent = []; }
  serializeAttachment(v) { this.att = v; }
  deserializeAttachment() { return this.att; }
  send(text) { this.sent.push(text); }
  close() { this.closed = true; }
}

function makeState(name) {
  const sockets = [];
  return {
    id: { name },
    storage: new FakeStorage(),
    _sockets: sockets,
    acceptWebSocket(ws) { sockets.push(ws); },
    getWebSockets() { return sockets.slice(); }
  };
}

function makeEnv() {
  const instances = new Map();
  const env = {};
  const ns = {
    idFromName(name) { return { name }; },
    get(id) {
      return {
        async fetch(req) {
          let obj = instances.get(id.name);
          if (!obj) {
            obj = new AsmrRoomDO(makeState(id.name), env);
            instances.set(id.name, obj);
          }
          return obj.fetch(req);
        }
      };
    }
  };
  env.ASMR_ROOM = ns;
  return { env, instances };
}

function getStub(env, name) {
  return env.ASMR_ROOM.get(env.ASMR_ROOM.idFromName(name));
}

function jsonPost(url, body) {
  return new Request(url, { method: "POST", body: JSON.stringify(body) });
}

async function listRooms(env) {
  const res = await getStub(env, "lobby").fetch(new Request("https://asmr.internal/lobby/list"));
  const data = await res.json();
  return data.rooms || [];
}

/** 让房间 DO 走一遍真实的 /init（写 meta、emptySince、闹钟）。 */
async function initRoom(env, roomMeta) {
  const res = await getStub(env, "room:" + roomMeta.id)
    .fetch(jsonPost("https://asmr.internal/init", roomMeta));
  assert.equal(res.ok, true, "/init 成功");
}

/** 创建后立刻进大厅（模拟 POST /api/asmr/rooms 的 upsert）。 */
async function createRoom(env, roomMeta, online) {
  await initRoom(env, roomMeta);
  await getStub(env, "lobby").fetch(jsonPost("https://asmr.internal/lobby/upsert", {
    meta: lobbyMeta(roomMeta), online: online == null ? 0 : online
  }));
}

/* ── 场景 1：新条目未被判陈旧时，/list 不做任何复核 ───────────── */
{
  const { env, instances } = makeEnv();
  await createRoom(env, meta, 1);
  const lobby = instances.get("lobby");
  const rooms = await lobby.state.storage.get("rooms");
  assert.ok(rooms.r1 && rooms.r1.updatedAt > 0 && rooms.r1.checkedAt > 0, "upsert 写入 updatedAt / checkedAt");
  // 删掉房间 DO 模拟它不存在：如果 /list 误复核就会把条目删掉
  instances.delete("room:r1");
  const list = await listRooms(env);
  assert.equal(list.length, 1, "未陈旧的条目不应被复核/删除");
  assert.equal(list[0].online, 1);
}

/* ── 场景 2：房间 DO 已无 meta（旧版遗留）→ /list 直接摘除 ─────── */
{
  const { env, instances } = makeEnv();
  // 只写大厅、不初始化房间 DO：模拟旧版关房删了 storage 却没删大厅条目
  await getStub(env, "lobby").fetch(jsonPost("https://asmr.internal/lobby/upsert", {
    meta: { id: "ghost", name: "ZFSN", maxMembers: 3, locked: false, authorId: "u1", authorName: "ZFSN" },
    online: 1
  }));
  const lobby = instances.get("lobby");
  const rooms = await lobby.state.storage.get("rooms");
  rooms.ghost.updatedAt = Date.now() - 20 * 60 * 1000;
  rooms.ghost.checkedAt = rooms.ghost.updatedAt;
  await lobby.state.storage.put("rooms", rooms);
  const list = await listRooms(env);
  assert.equal(list.length, 0, "无 meta 的僵尸条目必须被摘除");
  const after = await lobby.state.storage.get("rooms");
  assert.equal(Object.keys(after).length, 0, "大厅存储里也要删掉");
}

/* ── 场景 3：空房陈旧 + 无成员 → /list 复核时立即关房并摘除 ───── */
{
  const { env, instances } = makeEnv();
  const m = { ...meta, id: "r2", name: "无人房" };
  await createRoom(env, m, 1);
  const lobby = instances.get("lobby");
  const rooms = await lobby.state.storage.get("rooms");
  rooms.r2.updatedAt = Date.now() - 20 * 60 * 1000;
  rooms.r2.checkedAt = rooms.r2.updatedAt;
  await lobby.state.storage.put("rooms", rooms);

  const list = await listRooms(env);
  assert.equal(list.length, 0, "超过保留期的空房应从大厅消失");

  const roomDO = instances.get("room:r2");
  assert.equal(await roomDO.state.storage.get("meta"), undefined, "房间 DO 的存储已被清空");
  assert.equal(roomDO.state.storage.alarm, null, "房间 DO 的闹钟已被清除");
}

/* ── 场景 4：陈旧但有成员在线 → 只刷新，不误删 ────────────────── */
{
  const { env, instances } = makeEnv();
  const m = { ...meta, id: "r3", name: "有人房", maxMembers: 4 };
  await createRoom(env, m, 1);
  const lobby = instances.get("lobby");
  const rooms = await lobby.state.storage.get("rooms");
  rooms.r3.updatedAt = Date.now() - 20 * 60 * 1000;
  rooms.r3.checkedAt = rooms.r3.updatedAt;
  rooms.r3.online = 0; // 故意写错，验证会被真实人数纠正
  await lobby.state.storage.put("rooms", rooms);

  const roomDO = instances.get("room:r3");
  const now = Date.now();
  roomDO.state._sockets.push(new FakeSocket({
    id: "u1", name: "ZFSN", role: "author", joinedAt: now, seen: now
  }));

  const list = await listRooms(env);
  assert.equal(list.length, 1, "有人的房间不能被当成僵尸删掉");
  assert.equal(list[0].id, "r3");
  assert.equal(list[0].online, 1, "在线人数被纠正为真实值");
  const refreshed = (await lobby.state.storage.get("rooms")).r3;
  assert.ok(Date.now() - refreshed.updatedAt < 5000, "updatedAt 被刷新");
  assert.equal(await roomDO.state.storage.get("meta") !== undefined, true, "房间 meta 保留");
  assert.ok(roomDO.state.storage.alarm != null, "缺失的闹钟被补排");
}

/* ── 场景 5：/alive 自愈（不回收）────────────────────────────── */
{
  const { env, instances } = makeEnv();
  const m = { ...meta, id: "r4", name: "自愈房" };
  await initRoom(env, m);
  const roomDO = instances.get("room:r4");
  // 模拟旧版留下的僵尸：有 meta、没有 emptySince、没有闹钟
  await roomDO.state.storage.delete("emptySince");
  roomDO.emptySince = null;
  roomDO.state.storage.alarm = null;

  const res = await getStub(env, "room:r4").fetch(new Request("https://asmr.internal/alive"));
  const body = await res.json();
  assert.equal(body.alive, true, "有 meta 视为存活");
  assert.equal(body.online, 0);
  assert.ok(body.meta && body.meta.id === "r4" && !("passwordHash" in body.meta), "返回大厅所需的干净 meta");
  assert.ok(await roomDO.state.storage.get("emptySince") > 0, "空房起点被补记");
  assert.ok(roomDO.state.storage.alarm > Date.now(), "闹钟被补排");
  assert.equal(await roomDO.state.storage.get("meta") !== undefined, true, "没有 reap 参数时不关房");
}

/* ── 场景 6：空房心跳超时（3 分钟无消息）视为不在线 ────────────── */
{
  const { env, instances } = makeEnv();
  const m = { ...meta, id: "r5", name: "超时房" };
  await createRoom(env, m, 1);
  const roomDO = instances.get("room:r5");
  const staleSeen = Date.now() - 4 * 60 * 1000;
  roomDO.state._sockets.push(new FakeSocket({
    id: "u1", name: "ZFSN", role: "author", joinedAt: staleSeen, seen: staleSeen
  }));
  const res = await getStub(env, "room:r5").fetch(new Request("https://asmr.internal/alive"));
  const body = await res.json();
  assert.equal(body.online, 0, "超过 3 分钟无心跳的连接不再计入在线");

  // 收到一次心跳消息（ping）后 seen 被刷新 → 重新计入在线
  await roomDO.onMessage(roomDO.state._sockets[0], JSON.stringify({ t: "ping", ts: 1 }));
  assert.equal(roomDO.members().length, 1, "ping 之后 seen 刷新，成员恢复在线");
}

/* ── 场景 7：作者显式关房 → 大厅同步摘除 ─────────────────────── */
{
  const { env, instances } = makeEnv();
  const m = { ...meta, id: "r6", name: "关房测试" };
  await createRoom(env, m, 1);
  const roomDO = instances.get("room:r6");
  const now = Date.now();
  const sock = new FakeSocket({ id: "u1", name: "ZFSN", role: "author", joinedAt: now, seen: now });
  roomDO.state._sockets.push(sock);
  await roomDO.closeRoom("房间已被作者关闭", "author");
  assert.equal(sock.closed, true, "在线连接被断开");
  const list = await listRooms(env);
  assert.equal(list.length, 0, "关房后大厅立即没有该房间");
  assert.equal(roomDO.state.storage.alarm, null, "闹钟被清除");
}

console.log("asmr-room-lobby.test.mjs: 全部通过");
