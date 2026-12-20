/* ZF ASMR 多人房间（#7）：纯逻辑 / 校验函数单测。
 * 不依赖第三方库；DO 生命周期、WebSocket、alarm 由线上与 wrangler dev 冒烟覆盖。 */
import assert from "node:assert/strict";
import {
  validateRoomName,
  validateMaxMembers,
  validateRoomPassword,
  buildRoomRecord,
  publicRoom,
  publicMember,
  hashRoomPassword,
  verifyRoomPassword,
  emptyRoomAction,
  computeAlarmDelay,
  EMPTY_ROOM_TTL,
  AUTHOR_TTL
} from "../../src/asmr-room.js";

const author = { id: "u1", username: "demo", displayName: "演示用户" };

/* ── 房间名称 ────────────────────────────────────────────────── */
assert.equal(validateRoomName("").ok, false, "空名称必须拒绝");
assert.equal(validateRoomName("   ").ok, false, "纯空白名称必须拒绝");
assert.equal(validateRoomName("a".repeat(25)).ok, false, "超过 24 字必须拒绝");
const nameOk = validateRoomName("  深夜电台  ");
assert.equal(nameOk.ok, true);
assert.equal(nameOk.value, "深夜电台", "首尾空白应被裁剪");

/* ── 人数上限 ────────────────────────────────────────────────── */
assert.equal(validateMaxMembers(1).ok, false, "下限 2");
assert.equal(validateMaxMembers(17).ok, false, "上限 16");
assert.equal(validateMaxMembers(8.5).ok, false, "小数必须拒绝");
assert.equal(validateMaxMembers("10").ok, true, "数字字符串可接受");
assert.equal(validateMaxMembers(2).ok, true);
assert.equal(validateMaxMembers(16).ok, true);
const maxOk = validateMaxMembers(8);
assert.equal(maxOk.value, 8);

/* ── 房间密码 ────────────────────────────────────────────────── */
const pwEmpty = validateRoomPassword("");
assert.equal(pwEmpty.ok, true);
assert.equal(pwEmpty.locked, false, "无密码 = 公开房");
const pwOk = validateRoomPassword("secret123");
assert.equal(pwOk.ok, true);
assert.equal(pwOk.locked, true, "有密码 = 加密房");
assert.equal(validateRoomPassword("x".repeat(33)).ok, false, "密码超 32 字拒绝");

/* ── 房间记录构造 ────────────────────────────────────────────── */
const good = buildRoomRecord({ name: "树洞", maxMembers: 6, password: "pw" }, author);
assert.equal(good.ok, true);
assert.equal(good.room.name, "树洞");
assert.equal(good.room.maxMembers, 6);
assert.equal(good.room.locked, true);
assert.equal(good.room.authorId, "u1");
assert.equal(good.room.authorName, "演示用户");

const badName = buildRoomRecord({ name: "", maxMembers: 6 }, author);
assert.equal(badName.ok, false);
assert.match(badName.error, /房间名称/);

const badMax = buildRoomRecord({ name: "树洞", maxMembers: 99 }, author);
assert.equal(badMax.ok, false);
assert.match(badMax.error, /人数上限/);

const badPw = buildRoomRecord({ name: "树洞", maxMembers: 4, password: "y".repeat(40) }, author);
assert.equal(badPw.ok, false);
assert.match(badPw.error, /密码/);

/* ── 公开视图序列化 ───────────────────────────────────────────── */
const view = publicRoom({
  id: "a1", name: "树洞", maxMembers: 6, locked: true, authorName: "演示用户"
}, 3);
assert.deepEqual(view, {
  id: "a1", name: "树洞", maxMembers: 6, locked: true,
  authorName: "演示用户", online: 3
});

const memberAuthor = publicMember({ id: "u1", name: "演示用户", role: "author" });
assert.equal(memberAuthor.role, "author");
const memberListener = publicMember({ id: "u2", name: "路人", role: "listener" });
assert.equal(memberListener.role, "listener");
// 非法角色回落为 listener，不向前端暴露内部值
const memberWeird = publicMember({ id: "u3", name: "匿名", role: "admin" });
assert.equal(memberWeird.role, "listener");

/* ── 密码哈希 / 校验 ─────────────────────────────────────────── */
const hash = await hashRoomPassword("secret123");
assert.ok(hash && hash.length === 64, "SHA-256 hex 应为 64 位");
assert.equal(await verifyRoomPassword(hash, "secret123"), true, "正确密码通过");
assert.equal(await verifyRoomPassword(hash, "wrong"), false, "错误密码拒绝");
assert.equal(await verifyRoomPassword("", "anything"), true, "空哈希视为无密码房");

/* ── 空房 10 分钟决策（emptyRoomAction 纯函数）────────────────── */
assert.equal(EMPTY_ROOM_TTL, 10 * 60 * 1000, "空房保留 10 分钟");
const T0 = 1_700_000_000_000;

// 空房计时缺失：从“现在”开始计时，wait，下次复查 now + 10min
const emptyStart = emptyRoomAction(T0, null, EMPTY_ROOM_TTL);
assert.equal(emptyStart.action, "wait");
assert.equal(emptyStart.start, true, "首次变空需要记录 emptySince");
assert.equal(emptyStart.at, T0 + EMPTY_ROOM_TTL, "从首次变空起算 10 分钟");
const emptyUndef = emptyRoomAction(T0, undefined);
assert.equal(emptyUndef.action, "wait");
assert.equal(emptyUndef.start, true);
assert.equal(emptyUndef.at, T0 + EMPTY_ROOM_TTL);
assert.equal(emptyRoomAction(T0, NaN).start, true, "非法 emptySince 视为未开始");
assert.equal(emptyRoomAction(T0, NaN).at, T0 + EMPTY_ROOM_TTL);

// 未到 10 分钟 → wait，且下次时间 = 首次变空 + 10 分钟（不随 now 漂移）
const emptyWait = emptyRoomAction(T0 + 5 * 60 * 1000, T0, EMPTY_ROOM_TTL);
assert.equal(emptyWait.action, "wait", "未满 10 分钟不关房");
assert.equal(emptyWait.start, false, "已有 emptySince 不重置起点");
assert.equal(emptyWait.at, T0 + EMPTY_ROOM_TTL, "下次复查 = 首次变空 + 10 分钟");
const emptyAlmost = emptyRoomAction(T0 + EMPTY_ROOM_TTL - 1, T0);
assert.equal(emptyAlmost.action, "wait", "差 1ms 仍保留");
assert.equal(emptyAlmost.at, T0 + EMPTY_ROOM_TTL);
const emptyLate = emptyRoomAction(T0 + 9 * 60 * 1000, T0);
assert.equal(emptyLate.at, T0 + EMPTY_ROOM_TTL, "二次检查仍从首次变空起算");

// 到点 / 超时 → close
assert.equal(emptyRoomAction(T0 + EMPTY_ROOM_TTL, T0).action, "close", "刚好满 10 分钟关房");
assert.equal(emptyRoomAction(T0 + EMPTY_ROOM_TTL + 1, T0).action, "close", "超过 10 分钟关房");
assert.equal(emptyRoomAction(T0 + 30 * 60 * 1000, T0).action, "close", "长期空房关房");

// 再次变空（离开后有人重入再变空）：调用方传入新的 emptySince，从新的首次变空起算
const reEmpty = emptyRoomAction(T0 + 20 * 60 * 1000, T0 + 15 * 60 * 1000);
assert.equal(reEmpty.action, "wait");
assert.equal(reEmpty.at, T0 + 25 * 60 * 1000);

// 自定义 ttl 与非法 now 兜底
assert.equal(emptyRoomAction(T0 + 999, T0, 1000).action, "wait");
assert.equal(emptyRoomAction(T0 + 1000, T0, 1000).action, "close");
assert.equal(emptyRoomAction(NaN, T0).action, "wait", "非法 now 不关房");
assert.equal(emptyRoomAction(NaN, T0).at, null);

/* ── 下一次 alarm 延迟（computeAlarmDelay 纯函数）─────────────── */
assert.equal(computeAlarmDelay(T0, null, null), EMPTY_ROOM_TTL, "无特殊状态按 10 分钟维护");
assert.equal(computeAlarmDelay(T0, T0, null), AUTHOR_TTL, "作者离开 → 60s 后转移");
assert.equal(computeAlarmDelay(T0 + 15_000, T0, null), AUTHOR_TTL - 15_000, "距 60s 转移的剩余");
assert.equal(computeAlarmDelay(T0 + AUTHOR_TTL, T0, null), 1000, "到点下限 1s，避免紧循环");
assert.equal(computeAlarmDelay(T0 + AUTHOR_TTL + 5000, T0, null), 1000, "超时下限 1s");
assert.equal(computeAlarmDelay(T0 + 60_000, null, T0), EMPTY_ROOM_TTL - 60_000, "空房距 10 分钟到期剩余");
assert.equal(computeAlarmDelay(T0 + EMPTY_ROOM_TTL, null, T0), 1000, "空房到期下限 1s");
assert.equal(computeAlarmDelay(T0 + EMPTY_ROOM_TTL + 99, null, T0), 1000, "空房超时下限 1s");
assert.equal(computeAlarmDelay(T0 + 30_000, T0, T0), AUTHOR_TTL - 30_000, "作者离开计时优先于空房计时");
assert.equal(computeAlarmDelay(T0, null, T0), EMPTY_ROOM_TTL, "空房从首次变空起算");
assert.equal(computeAlarmDelay(NaN, null, null), EMPTY_ROOM_TTL, "非法 now 回落默认");

console.log("asmr-room.test.mjs: 全部通过");
