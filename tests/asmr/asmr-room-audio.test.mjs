/* ZF ASMR 多人音频 / 作者玩法（#8）：纯逻辑单测。
 * 覆盖作者转移人选、60s 超时决策、author_state 快照校验与规范化；
 * LiveKit 连接 / WebAudio 链由浏览器与线上环境覆盖，不在 Node 内mock。 */
import assert from "node:assert/strict";
import {
  pickTransferAuthor,
  authorTimedOut,
  normalizeAuthorState
} from "../../src/asmr-room.js";

const NOW = 1_000_000_000_000;

/* ── 作者转移人选 ────────────────────────────────────────────── */
assert.equal(pickTransferAuthor([], "a"), null, "空成员列表无候选");
assert.equal(pickTransferAuthor(null, "a"), null, "null 列表无候选");

const onlyAuthor = [{ id: "a", joinedAt: 1, role: "author" }];
assert.equal(pickTransferAuthor(onlyAuthor, "a"), null, "只剩作者时不转移");

const members = [
  { id: "a", joinedAt: 1000, role: "author" },
  { id: "c", joinedAt: 3000, role: "listener" },
  { id: "b", joinedAt: 2000, role: "listener" }
];
const next = pickTransferAuthor(members, "a");
assert.equal(next.id, "b", "取最早加入的听者");
assert.equal(next.joinedAt, 2000);

// 排除作者后，候选里最早的优先，顺序乱序也成立
const shuffled = [
  { id: "x", joinedAt: 5000, role: "listener" },
  { id: "a", joinedAt: 1000, role: "author" },
  { id: "y", joinedAt: 4000, role: "listener" }
];
assert.equal(pickTransferAuthor(shuffled, "a").id, "y");

/* ── 60 秒超时决策 ───────────────────────────────────────────── */
assert.equal(authorTimedOut(NOW, NOW - 59_999), false, "不足 60s 不转移");
assert.equal(authorTimedOut(NOW, NOW - 60_000), true, "满 60s 转移");
assert.equal(authorTimedOut(NOW, NOW - 120_000), true, "超过 60s 转移");
assert.equal(authorTimedOut(NaN, NOW - 120_000), false, "非法时间不转移");
assert.equal(authorTimedOut(NOW, NaN), false, "非法离开时间不转移");
// 自定义 ttl 兜底
assert.equal(authorTimedOut(NOW, NOW - 30_000, 60_000), false);
assert.equal(authorTimedOut(NOW, NOW - 60_000, 30_000), true);

/* ── author_state 快照校验 / 规范化 ────────────────────────────── */
assert.equal(normalizeAuthorState(null).ok, false);
assert.equal(normalizeAuthorState("x").ok, false);
assert.match(normalizeAuthorState(undefined).error, /作者状态/);

const good = normalizeAuthorState({
  sceneId: "night-rain",
  tools: [
    { uid: "t1", toolId: "rain-mid", on: true, volume: 1.2, speed: 1.2, pan: -0.4, variant: "soft", x: 0.3, y: 0.7 },
    { uid: "t2", toolId: "waves", on: false, volume: 99, speed: 0.2, pan: 5, variant: "", x: 9, y: -3 },
    { toolId: "", on: true },              // 缺 toolId 丢弃
    { uid: "t4", toolId: "birds" }         // 缺省字段回填
  ]
});
assert.equal(good.ok, true);
assert.equal(good.state.sceneId, "night-rain");
assert.equal(good.state.tools.length, 3, "无效工具被过滤");

const [t1, t2, t3] = good.state.tools;
assert.equal(t1.toolId, "rain-mid");
assert.equal(t1.on, true);
assert.equal(t1.volume, 1.2, "音量上限 1.5");
assert.equal(t1.speed, 1.2);
assert.equal(t1.pan, -0.4);
assert.equal(t1.variant, "soft");
assert.equal(t1.x, 0.3);
assert.equal(t1.y, 0.7);

assert.equal(t2.toolId, "waves");
assert.equal(t2.on, false);
assert.equal(t2.volume, 1.5, "超界音量截到 1.5");
assert.equal(t2.speed, 0.5, "速度下限 0.5");
assert.equal(t2.pan, 1, "声像截到 1");
assert.equal(t2.variant, "");
assert.equal(t2.x, 1, "x 截到 1");
assert.equal(t2.y, 0, "y 截到 0");

assert.equal(t3.toolId, "birds");
assert.equal(t3.on, false, "on 缺省回落 false");
assert.equal(t3.volume, 0.8, "音量缺省 0.8");
assert.equal(t3.speed, 1, "速度缺省 1");
assert.equal(t3.pan, 0, "声像缺省 0");
assert.equal(t3.x, 0.5, "x 缺省 0.5");
assert.equal(t3.y, 0.5, "y 缺省 0.5");
assert.ok(t3.uid, "缺 uid 自动生成");

// 超长字段截断，不抛错
const long = normalizeAuthorState({ sceneId: "s".repeat(80), tools: [] });
assert.equal(long.state.sceneId.length, 40);

/* ── author_state 新字段：category / held / pointer / popover ──── */

// 向后兼容：旧快照没有新字段，返回仍补齐全部键且缺省为 "" / null
const legacy = normalizeAuthorState({ sceneId: "old-scene", tools: [{ toolId: "rain", on: true }] });
assert.equal(legacy.ok, true);
assert.equal(legacy.state.sceneId, "old-scene");
assert.equal(legacy.state.tools.length, 1, "旧 tools 仍正常规范化");
assert.equal(legacy.state.category, "", "category 缺省为空串");
assert.equal(legacy.state.held, null, "held 缺省为 null");
assert.equal(legacy.state.pointer, null, "pointer 缺省为 null");
assert.equal(legacy.state.popover, null, "popover 缺省为 null");
assert.equal(typeof legacy.state.ts, "number", "ts 仍为时间戳");

// 空对象快照同样补齐缺省键
const bare = normalizeAuthorState({});
assert.equal(bare.ok, true);
assert.equal(bare.state.category, "");
assert.equal(bare.state.held, null);
assert.equal(bare.state.pointer, null);
assert.equal(bare.state.popover, null);
assert.deepEqual(bare.state.tools, []);

// 合法值：category / held / pointer 越界 clamp / popover 各字段
const rich = normalizeAuthorState({
  sceneId: "night-rain",
  category: "助眠",
  held: { toolId: "rain-heavy", using: true },
  pointer: { x: 0.25, y: 1.4 },
  popover: {
    kind: "placed", toolId: "waves", uid: "t2",
    x: -0.3, y: 0.6, volume: 2.2, speed: 0.1, variant: "soft", pan: -3
  },
  tools: []
});
assert.equal(rich.ok, true);
assert.equal(rich.state.category, "助眠");
assert.deepEqual(rich.state.held, { toolId: "rain-heavy", using: true });
assert.deepEqual(rich.state.pointer, { x: 0.25, y: 1 }, "pointer 上限截到 1");
assert.deepEqual(rich.state.popover, {
  kind: "placed", toolId: "waves", uid: "t2",
  x: 0, y: 0.6, volume: 1.5, speed: 0.5, variant: "soft", pan: -1
});

// 另一侧越界 + 数字字符串可用；held.using 按布尔归一
const rich2 = normalizeAuthorState({
  held: { toolId: "lamp", using: 0 },
  pointer: { x: "-1", y: "2" },
  popover: {
    kind: "held", toolId: "lamp",
    x: "2", y: "-1", volume: "-0.5", speed: "9", pan: "5"
  }
});
assert.deepEqual(rich2.state.held, { toolId: "lamp", using: false }, "using 缺省/假值归一为 false");
assert.deepEqual(rich2.state.pointer, { x: 0, y: 1 }, "pointer 下限截到 0、上限截到 1");
assert.equal(rich2.state.popover.x, 1, "popover.x 上限截到 1");
assert.equal(rich2.state.popover.y, 0, "popover.y 下限截到 0");
assert.equal(rich2.state.popover.volume, 0, "popover.volume 下限截到 0");
assert.equal(rich2.state.popover.speed, 1.5, "popover.speed 上限截到 1.5");
assert.equal(rich2.state.popover.pan, 1, "popover.pan 上限截到 1");

// 缺省值：只给最小必填字段，其余回填默认
const dflt = normalizeAuthorState({
  held: { toolId: "waves" },
  pointer: {},
  popover: { kind: "tool", toolId: "lamp" }
});
assert.deepEqual(dflt.state.held, { toolId: "waves", using: false });
assert.deepEqual(dflt.state.pointer, { x: 0.5, y: 0.5 }, "pointer 缺省回填 0.5");
assert.deepEqual(dflt.state.popover, {
  kind: "tool", toolId: "lamp", uid: "",
  x: 0.5, y: 0.5, volume: 0.8, speed: 1, variant: "", pan: 0
});
// pointer 字段为 null / 非数字 → 各自回退 0.5
assert.deepEqual(normalizeAuthorState({ pointer: { x: null, y: "abc" } }).state.pointer, { x: 0.5, y: 0.5 });

// 三种合法 kind 均接受
for (const kind of ["tool", "held", "placed"]) {
  const r = normalizeAuthorState({ popover: { kind, toolId: "lamp" } });
  assert.equal(r.state.popover.kind, kind, "合法 kind: " + kind);
}

// 非法 kind → popover=null
for (const kind of ["scene", "TOOL", "", null, undefined, 1, {}]) {
  assert.equal(normalizeAuthorState({ popover: { kind, toolId: "lamp" } }).state.popover, null,
    "非法 kind 必须丢弃: " + String(kind));
}
assert.equal(normalizeAuthorState({ popover: { toolId: "lamp" } }).state.popover, null, "缺 kind → null");

// toolId 为空 / 非对象 popover → null
assert.equal(normalizeAuthorState({ popover: { kind: "held", toolId: "" } }).state.popover, null);
assert.equal(normalizeAuthorState({ popover: { kind: "held" } }).state.popover, null);
assert.equal(normalizeAuthorState({ popover: "popover" }).state.popover, null);
assert.equal(normalizeAuthorState({ popover: [] }).state.popover, null);

// held 非法形态 → null
assert.equal(normalizeAuthorState({ held: { toolId: "" } }).state.held, null, "toolId 为空 → null");
assert.equal(normalizeAuthorState({ held: {} }).state.held, null);
assert.equal(normalizeAuthorState({ held: "rain" }).state.held, null);
assert.equal(normalizeAuthorState({ held: [] }).state.held, null);
assert.equal(normalizeAuthorState({ held: { toolId: { a: 1 } } }).state.held, null, "对象 toolId 视为非法");

// pointer 非对象 → null
assert.equal(normalizeAuthorState({ pointer: "0.5,0.5" }).state.pointer, null);
assert.equal(normalizeAuthorState({ pointer: [0.1, 0.2] }).state.pointer, null);
assert.equal(normalizeAuthorState({ pointer: 1 }).state.pointer, null);

// 超长字段统一截到 40 字符
const trunc = normalizeAuthorState({
  category: "c".repeat(80),
  held: { toolId: "h".repeat(80) },
  popover: { kind: "tool", toolId: "p".repeat(80), uid: "u".repeat(80), variant: "v".repeat(80) }
});
assert.equal(trunc.state.category.length, 40);
assert.equal(trunc.state.held.toolId.length, 40);
assert.equal(trunc.state.popover.toolId.length, 40);
assert.equal(trunc.state.popover.uid.length, 40);
assert.equal(trunc.state.popover.variant.length, 40);

console.log("asmr-room-audio.test.mjs: 全部通过");
