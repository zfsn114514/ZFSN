/* 公共画板 —— 同步逻辑单测
 * 运行：node --no-warnings tests/board-sync.test.mjs
 *
 * 两个层面：
 *   1) board-store.js 的补丁合并（纯函数，边界最多）
 *   2) BoardDO 本身（用假 storage / 假 WebSocket 模拟两个客户端互通）
 */
import assert from "node:assert/strict";
import { applyPatch, patchIsEmpty, BOARD_MAX_RECORDS } from "../src/board-store.js";
import { BoardDO } from "../src/board.js";

const shape = (id, extra = {}) => ({ id, typeName: "shape", type: "geo", x: 0, y: 0, ...extra });

/* ── 1. 纯函数 ───────────────────────────────────────────── */
{
  const doc = new Map();
  const r1 = applyPatch(doc, { added: [shape("shape:1"), shape("shape:2")] });
  assert.equal(doc.size, 2);
  assert.equal(r1.added.length, 2);
  console.log("  ✔ 新记录写入并标记为 added");

  // 同一 id 再「添加」应当算更新，不能重复计数
  const r2 = applyPatch(doc, { added: [shape("shape:1", { x: 40 })] });
  assert.equal(doc.size, 2);
  assert.equal(doc.get("shape:1").x, 40);
  assert.equal(r2.updated.length, 1);
  assert.equal(r2.added.length, 0);
  console.log("  ✔ 重复 add 视为 update，不产生重复记录");

  // 删除不存在的记录要静默跳过
  const r3 = applyPatch(doc, { removed: ["shape:nope", "shape:2"] });
  assert.deepEqual(r3.removed, ["shape:2"]);
  assert.equal(doc.size, 1);
  console.log("  ✔ 删除：不存在的忽略，存在的生效");

  // 坏数据一律丢弃
  const r4 = applyPatch(doc, {
    added: [null, {}, { id: 5, typeName: "shape" }, { id: "shape:3" }, { id: "shape:4", typeName: "shape", blob: "x".repeat(1024 * 1024) }],
    updated: "not-an-array",
    removed: [null, 42]
  });
  assert.equal(doc.size, 1);
  assert.equal(r4.added.length, 0);
  console.log("  ✔ 畸形记录 / 超大记录 / 非数组字段都不会进文档");

  // 空补丁判定
  assert.equal(patchIsEmpty(applyPatch(doc, { added: [] })), true);
  console.log("  ✔ 空补丁不触发广播");

  // 会话类记录（相机/选中态/指针）不是共享内容，必须挡在外面
  const r5 = applyPatch(doc, {
    added: [
      { id: "camera:page:page", typeName: "camera", x: 0, y: 0, z: 1 },
      { id: "instance:instance", typeName: "instance", screenBounds: {} },
      { id: "instance_page_state:page:page", typeName: "instance_page_state", selectedShapeIds: [] },
      { id: "page:page", typeName: "page", name: "Page 1" }
    ]
  });
  assert.equal(doc.has("camera:page:page"), false);
  assert.equal(doc.has("instance:instance"), false);
  assert.equal(doc.has("instance_page_state:page:page"), false);
  assert.equal(doc.has("page:page"), true);
  assert.equal(r5.added.length, 1);
  console.log("  ✔ 只共享文档作用域记录，相机/会话状态被丢弃");
}

/* ── 2. 容量上限 ─────────────────────────────────────────── */
{
  const doc = new Map();
  const many = Array.from({ length: BOARD_MAX_RECORDS + 3 }, (_, i) => shape("shape:" + i));
  const out = applyPatch(doc, { added: many });
  assert.equal(doc.size, BOARD_MAX_RECORDS);
  assert.equal(out.overflow, true);
  assert.equal(doc.has("shape:0"), false, "最早的记录应被淘汰");
  assert.equal(doc.has("shape:" + (BOARD_MAX_RECORDS + 2)), true, "最新的记录要保留");
  console.log("  ✔ 超过 " + BOARD_MAX_RECORDS + " 条时按插入顺序淘汰最早的记录");
}

/* ── 3. BoardDO：两个客户端互通 ──────────────────────────── */
function fakeEnv() {
  const store = new Map();
  const storage = {
    async list({ prefix = "" } = {}) {
      const out = new Map();
      for (const [k, v] of store) if (k.startsWith(prefix)) out.set(k, v);
      return out;
    },
    async put(obj, value) {
      if (typeof obj === "string") store.set(obj, value);
      else for (const k of Object.keys(obj)) store.set(k, obj[k]);
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }
  };
  const sockets = [];
  const pending = [];
  const state = {
    storage,
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => sockets.push(ws),
    waitUntil: (p) => pending.push(p)
  };
  return { state, sockets, store, pending };
}

function fakeSocket(name) {
  return {
    name,
    sent: [],
    closed: false,
    send(text) { this.sent.push(JSON.parse(text)); },
    close() { this.closed = true; },
    serializeAttachment() {}
  };
}

const take = (ws, type) => ws.sent.filter((m) => m.t === type).pop();

{
  const { state, sockets, store } = fakeEnv();
  const board = new BoardDO(state, {});
  const a = fakeSocket("A");
  const b = fakeSocket("B");
  state.acceptWebSocket(a);
  state.acceptWebSocket(b);

  await board.webSocketMessage(a, JSON.stringify({ t: "patch", added: [shape("shape:hi")] }));
  assert.ok(take(b, "patch"), "B 应该收到 A 的补丁");
  assert.equal(take(b, "patch").added[0].id, "shape:hi");
  assert.equal(a.sent.filter((m) => m.t === "patch").length, 0, "A 不该收到自己的补丁");

  await board.flush();
  assert.ok(store.get("r:shape:hi"), "记录应已落盘");
  console.log("  ✔ 补丁广播给其他连接、且当次落盘");

  // 模拟 DO 重启：新实例从存储恢复文档
  const revived = new BoardDO(state, {});
  const doc = await revived.load();
  assert.equal(doc.size, 1);
  assert.equal(doc.get("shape:hi").id, "shape:hi");
  console.log("  ✔ DO 重启后从 SQLite 恢复文档");

  // 删除也要落盘
  await revived.webSocketMessage(b, JSON.stringify({ t: "patch", removed: ["shape:hi"] }));
  await revived.flush();
  assert.equal(store.has("r:shape:hi"), false);
  assert.ok(take(a, "patch").removed.includes("shape:hi"));
  console.log("  ✔ 删除会同步给其他人并清掉存储");

  // 垃圾消息不应炸
  await revived.webSocketMessage(a, "not json");
  await revived.webSocketMessage(a, JSON.stringify({ t: "whatever" }));
  await revived.webSocketMessage(a, JSON.stringify({ t: "patch", added: [{ id: 1 }] }));
  console.log("  ✔ 非 JSON / 未知类型 / 畸形补丁都被安全忽略");
}

/* ── 4. 会话记录不进共享板 + 对账 ─────────────────────────── */
{
  const { state, store } = fakeEnv();
  /* 预置一条历史误存（旧版本把相机也存了进去）：load 时应被清掉 */
  store.set("r:camera:page:page", { id: "camera:page:page", typeName: "camera" });
  const board = new BoardDO(state, {});
  const a = fakeSocket("A");
  const b = fakeSocket("B");
  state.acceptWebSocket(a);
  state.acceptWebSocket(b);

  await board.webSocketMessage(a, JSON.stringify({
    t: "patch",
    added: [
      { id: "camera:page:page", typeName: "camera", x: 9 },
      { id: "shape:s1", typeName: "shape", type: "geo" }
    ]
  }));
  const toB = take(b, "patch");
  assert.equal(toB.added.length, 1, "只有图形会被广播");
  assert.equal(toB.added[0].id, "shape:s1");
  assert.equal(typeof toB.size, "number", "补丁带总数，供收端自查漏消息");
  assert.equal(store.has("r:camera:page:page"), false, "历史误存的会话记录被清掉");
  console.log("  ✔ 相机等会话记录既不广播也不落盘，旧数据自动清理");

  /* 对账：resync 只回全量，不改数据 */
  await board.webSocketMessage(b, JSON.stringify({ t: "resync" }));
  const init = take(b, "init");
  assert.ok(init && init.resync, "resync 返回 init 标记");
  assert.deepEqual(init.records.map((r) => r.id), ["shape:s1"]);
  console.log("  ✔ resync 返回完整共享文档");
}

console.log("\n公共画板同步单测通过\n");
