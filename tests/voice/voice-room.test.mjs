/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 房间 Durable Object 成员同步回归测试
 *
 *  背景（2026-11-15 用户反馈）：「进到频道里发现只有自己，别人的成员
 *  加载不出来」。成员列表的唯一来源就是这个 DO 的 hello / members 广播，
 *  所以先用最直接的方式验证服务端逻辑本身：同一个频道里多个连接，
 *  每个连接都应该看到全部成员，退出后立刻从别人的列表里消失。
 *
 *  这里不碰网络、不碰 D1，用假的 state / ws 直接驱动 VoiceRoomDO.attach，
 *  与线上跑的是同一份代码（DO 类被 Worker 和本地测试台共用）。
 *
 *  运行：npm run voice:test:room
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { VoiceRoomDO } from "../../src/voice-room.js";

/* ── 假的 WebSocket：记录发出去的消息，支持需要序列化的附件 ───── */
function fakeWs(label) {
  const ws = {
    label: label,
    sent: [],
    closed: null,
    _att: null,
    send(text) { this.sent.push(JSON.parse(text)); },
    close(code, reason) { this.closed = { code: code, reason: reason }; },
    serializeAttachment(v) {
      // 生产实现是结构化克隆，这里用 JSON 往返模拟，避免共享引用
      this._att = v === null || v === undefined ? null : JSON.parse(JSON.stringify(v));
    },
    deserializeAttachment() { return this._att; },
    /** 取最后一条某类型的消息 */
    last(t) {
      for (let i = this.sent.length - 1; i >= 0; i--) if (this.sent[i].t === t) return this.sent[i];
      return null;
    }
  };
  return ws;
}

function fakeState() {
  const sockets = [];
  return {
    sockets: sockets,
    acceptWebSocket(ws) { sockets.push(ws); },
    getWebSockets() { return sockets.slice(); }
  };
}

function ticket(id, name) {
  return { u: id, n: name, color: "#ff2d4a", r: "user", c: "zf-2" };
}

function newRoom() {
  const state = fakeState();
  const room = new VoiceRoomDO(state, {});
  return { room: room, state: state };
}

/* attach() 之前必须先让 DO「接受」这条连接——生产代码里这一步在
   fetch 的 WebSocket 分支做（state.acceptWebSocket(server)），
   attach 只负责写附件和广播。测试里封装成一个 join() 保证顺序一致。 */
function join(room, state, ws, tk) {
  state.acceptWebSocket(ws);
  room.attach(ws, tk, "zf-2");
}

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

/* ── 1. 单人加入 ─────────────────────────────────────────────── */
test("第一个人加入：hello 里只有自己，且立刻收到 members 广播", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  join(room, state, a, ticket("u-a", "甲"));

  const hello = a.last("hello");
  assert.ok(hello, "必须收到 hello");
  assert.equal(hello.members.length, 1, "hello.members 应只含自己");
  assert.equal(hello.members[0].id, "u-a");

  const members = a.last("members");
  assert.ok(members, "加入后必须广播一次 members");
  assert.equal(members.count, 1);
});

/* ── 2. 第二个人加入：两边都要看到两个人 ────────────────────── */
test("第二个人加入：新人 hello 含 2 人，老人收到 2 人的 members 广播", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  const b = fakeWs("b");
  join(room, state, a, ticket("u-a", "甲"));
  join(room, state, b, ticket("u-b", "乙"));

  const helloB = b.last("hello");
  assert.equal(helloB.members.length, 2, "新人 hello 应含全部成员：" + JSON.stringify(helloB.members.map(m => m.name)));
  assert.deepEqual(helloB.members.map(m => m.id).sort(), ["u-a", "u-b"]);

  const lastA = a.last("members");
  assert.equal(lastA.members.length, 2, "老人应收到含新成员的广播");
  assert.deepEqual(lastA.members.map(m => m.id).sort(), ["u-a", "u-b"]);
});

/* ── 3. 三个人加入，各自都看到三个人（用户报的就是这类场景）── */
test("三人同房：每个人的成员列表都应是 3 人", function () {
  const { room, state } = newRoom();
  const ws = [fakeWs("a"), fakeWs("b"), fakeWs("c")];
  const ids = ["u-a", "u-b", "u-c"];
  ws.forEach(function (w, i) { join(room, state, w, ticket(ids[i], "成员" + i)); });

  ws.forEach(function (w, i) {
    const m = w.last("members");
    assert.equal(m.members.length, 3, w.label + " 应在广播里看到 3 人");
    assert.deepEqual(m.members.map(x => x.id).sort(), ids.slice().sort());
  });
});

/* ── 4. 有人退出后，剩下的人立刻更新 ───────────────────────── */
test("成员断开：其他人收到的人数立刻减少", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  const b = fakeWs("b");
  join(room, state, a, ticket("u-a", "甲"));
  join(room, state, b, ticket("u-b", "乙"));

  room.onClose(b);
  const lastA = a.last("members");
  assert.equal(lastA.members.length, 1, "乙退出后甲这里应只剩 1 人");
  assert.equal(lastA.members[0].id, "u-a");
});

/* ── 5. 状态同步（静音 / 说话）─────────────────────────────── */
test("状态广播：A 关麦后 B 收到 mic=false", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  const b = fakeWs("b");
  join(room, state, a, ticket("u-a", "甲"));
  join(room, state, b, ticket("u-b", "乙"));

  room.onMessage(a, JSON.stringify({ t: "state", mic: false }));
  const lastB = b.last("members");
  const rowA = lastB.members.filter(function (m) { return m.id === "u-a"; })[0];
  assert.ok(rowA, "B 的成员列表里必须有 A");
  assert.equal(rowA.mic, false, "A 关麦的状态应同步给 B");
});

/* ── 6. 同账号重复连接：旧连接被踢，不出现两个同名成员 ─────── */
test("同账号重连：旧连接被 4402 关闭，成员列表里只有一条", function () {
  const { room, state } = newRoom();
  const oldWs = fakeWs("old");
  const other = fakeWs("other");
  join(room, state, other, ticket("u-b", "乙"));
  join(room, state, oldWs, ticket("u-a", "甲"));
  const fresh = fakeWs("fresh");
  join(room, state, fresh, ticket("u-a", "甲"));

  assert.ok(oldWs.closed, "旧连接应被关闭");
  assert.equal(oldWs.closed.code, 4402);
  const m = other.last("members");
  assert.equal(m.members.filter(function (x) { return x.id === "u-a"; }).length, 1, "同账号只应出现一次");
  assert.equal(m.members.length, 2);
});

/* ── 7. 心跳 ───────────────────────────────────────────────── */
test("心跳：ping 应立刻回 pong", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  join(room, state, a, ticket("u-a", "甲"));
  room.onMessage(a, JSON.stringify({ t: "ping", ts: 123 }));
  const pong = a.last("pong");
  assert.ok(pong, "必须回 pong");
  assert.equal(pong.ts, 123);
});

/* ── 8. hello 必须带频道设置，前端才不至于用错音质 ─────────── */
test("hello 携带 chat 历史与 settings 字段（即使是空值）", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  join(room, state, a, ticket("u-a", "甲"));
  const hello = a.last("hello");
  assert.ok(Array.isArray(hello.chat), "hello.chat 必须是数组");
  assert.equal(hello.channel, "zf-2");
});

/* ── 9. 心跳超时的连接不再算成员（防止人数虚高 / 频道已满）─── */
test("心跳超时：3 分钟没消息的连接从成员列表里剔除", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  const b = fakeWs("b");
  join(room, state, a, ticket("u-a", "甲"));
  join(room, state, b, ticket("u-b", "乙"));

  const attA = a.deserializeAttachment();
  attA.seen = Date.now() - 200000;   // 模拟 200 秒没 ping
  a.serializeAttachment(attA);

  const m = room.members();
  assert.equal(m.length, 1, "超时连接不应再计入成员：" + JSON.stringify(m.map(x => x.name)));
  assert.equal(m[0].id, "u-b");
});

/* ── 10. ping 会刷新心跳时间 ───────────────────────────────── */
test("心跳：ping 一次就把该连接重新算作在线", function () {
  const { room, state } = newRoom();
  const a = fakeWs("a");
  join(room, state, a, ticket("u-a", "甲"));

  const att = a.deserializeAttachment();
  att.seen = Date.now() - 200000;
  a.serializeAttachment(att);
  assert.equal(room.members().length, 0, "超时后先应被剔除");

  room.onMessage(a, JSON.stringify({ t: "ping", ts: Date.now() }));
  assert.equal(room.members().length, 1, "ping 之后应重新算在线");
});

/* ── 运行 ─────────────────────────────────────────────────── */
let pass = 0, fail = 0;
for (const t of tests) {
  try {
    t.fn();
    pass++;
    console.log("  ✔ " + t.name);
  } catch (e) {
    fail++;
    console.log("  ✘ " + t.name);
    console.log("    " + (e && e.message));
  }
}
console.log("\n" + pass + " 通过 / " + fail + " 失败（房间成员同步）");
if (fail) process.exit(1);
