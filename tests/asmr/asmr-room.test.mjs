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
  verifyRoomPassword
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

console.log("asmr-room.test.mjs: 全部通过");
