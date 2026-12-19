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

console.log("asmr-room-audio.test.mjs: 全部通过");
