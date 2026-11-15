/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 两个真实客户端同频道联调（成员加载回归）
 *
 *  用户反馈：「进到频道里发现只有自己，别人的成员加载不出来」。
 *  服务端 DO 的逻辑已经有单元测试（voice-room.test.mjs）覆盖，
 *  这里补最后一环：**两个独立的浏览器**分别用两个账号进同一个频道，
 *  双方都必须看到 2 个人；一方关掉后另一方必须回到 1 个人。
 *
 *  走的是真实的 /voice/ 页面 + 真实 WebSocket + 真实 DO，
 *  不是 preview 模式，所以能复现线上那条链路。
 *
 *  前置：先起 node tools/dev/voice-dev-server.mjs（8790）
 *  运行：npm run voice:test:multi
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { launch, page } from "../../tools/dev/cdp.mjs";
import * as C from "../../src/voice-core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = process.env.VOICE_BASE || "http://127.0.0.1:8790";
const SHOTS = path.join(ROOT, "tools/dev/_shots");
const DB_FILE = path.join(ROOT, "tools/dev/.voice-dev.sqlite");
const CHANNEL = "cf-2";

function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

/** 给指定 username 补一条有效 session，返回可写的 cookie 值。 */
async function sessionFor(username, ua) {
  const db = new DatabaseSync(DB_FILE);
  db.exec("PRAGMA busy_timeout = 5000;");
  const u = db.prepare("SELECT id FROM voice_users WHERE username = ?").get(username);
  if (!u) { db.close(); throw new Error("本地库里没有用户 " + username + "，请先启动 dev server"); }
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT OR REPLACE INTO voice_sessions (token_hash,user_id,exp,ip,ua,created_at) VALUES (?,?,?,?,?,?)")
    .run(await C.sha256Hex(token), u.id, Date.now() + 3600000, "127.0.0.1", ua, Date.now());
  db.close();
  return { token: token, userId: u.id };
}

async function openClient(port, session, label) {
  const b = await launch({ port: port });
  const p = await page(b, "about:blank", { waitMs: 100 });
  await p.call("Network.setCookie", {
    name: "zf_voice_sid", value: session.token, url: BASE + "/voice/",
    httpOnly: true, sameSite: "Lax", secure: false
  });
  await p.call("Page.navigate", { url: BASE + "/voice/" });
  await wait(2600);
  const ok = await p.evaluate('document.getElementById("app-view") && !document.getElementById("app-view").hidden');
  if (!ok) throw new Error(label + " 没有进入应用页（登录态无效或页面报错）");
  return { browser: b, page: p };
}

/** 进频道：点列表里的频道行，等成员列表稳定。 */
async function enterChannel(p) {
  await p.evaluate(`(function(){
    var row = document.querySelector('#channel-list .channel-row[data-channel="${CHANNEL}"]');
    if (!row) throw new Error("找不到 ${CHANNEL} 的频道行");
    row.click();
    return true;
  })()`);
  await wait(3200);
}

function memberCount(p) {
  return p.evaluate(`(function(){
    var t = document.getElementById("member-count");
    var cards = document.querySelectorAll("#member-grid .member-card");
    var names = [].map.call(cards, function (c) {
      var n = c.querySelector(".name");
      return n ? n.textContent.trim() : "";
    });
    return { text: t ? t.textContent.trim() : "", cards: cards.length, names: names,
             room: !document.getElementById("room").hidden };
  })()`);
}

/** 等某个条件成立，最多等 timeout 毫秒。 */
async function until(fn, timeout, label) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await fn();
    if (last && last.done) return last.value;
    await wait(300);
  }
  throw new Error("等待超时：" + label + "，最后状态 " + JSON.stringify(last));
}

console.log("\nZF语音 双客户端同频道联调（" + BASE + "）\n");

let A = null, B = null;
try {
  const sa = await sessionFor("admin", "cdp-room-a");
  const sb = await sessionFor("test", "cdp-room-b");

  A = await openClient(9411, sa, "客户端A");
  B = await openClient(9412, sb, "客户端B");

  await step("两个账号分别进入 cf-2 频道", async function () {
    await enterChannel(A.page);
    await enterChannel(B.page);
    const a = await memberCount(A.page);
    const b = await memberCount(B.page);
    assert.equal(a.room, true, "A 没有进入房间视图：" + JSON.stringify(a));
    assert.equal(b.room, true, "B 没有进入房间视图：" + JSON.stringify(b));
  });

  await step("A 能看到 2 个成员（自己 + 对方）", async function () {
    const v = await until(async function () {
      const r = await memberCount(A.page);
      return { done: r.cards >= 2, value: r };
    }, 8000, "A 的成员数到 2");
    assert.equal(v.cards, 2, "A 的成员卡片数不对：" + JSON.stringify(v));
    assert.equal(v.text, "2", "A 的成员计数不对：" + JSON.stringify(v));
  });

  await step("B 也能看到 2 个成员", async function () {
    const v = await until(async function () {
      const r = await memberCount(B.page);
      return { done: r.cards >= 2, value: r };
    }, 8000, "B 的成员数到 2");
    assert.equal(v.cards, 2, "B 的成员卡片数不对：" + JSON.stringify(v));
  });

  await step("双方看到的成员名字集合一致", async function () {
    const a = await memberCount(A.page);
    const b = await memberCount(B.page);
    const sa2 = a.names.slice().sort();
    const sb2 = b.names.slice().sort();
    assert.deepEqual(sa2, sb2, "两个客户端看到的成员不一致：A=" + JSON.stringify(sa2) + " B=" + JSON.stringify(sb2));
  });

  await step("在线人数文案跟着变（2 / 20 人在线）", async function () {
    const t = await A.page.evaluate('document.getElementById("room-online").textContent');
    assert.match(t, /^2 \/ 20/, "在线人数文案不对：" + t);
  });

  await A.page.screenshot(path.join(SHOTS, "voice-room-multi-a.png"));

  /* 这一段是这次修复的核心：以前 B 断网时重连 6 次失败就彻底放弃，
     网络恢复后页面看着还在频道里，实际永远收不到成员广播——
     回到 A 那边看是 2 人，B 自己却只剩 1 人，而且再也回不来。 */
  await step("B 断网 8 秒：A 仍看到 2 人（不立刻消失）", async function () {
    await B.page.call("Network.enable", {});
    await B.page.call("Network.emulateNetworkConditions", {
      offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1
    });
    await wait(8000);
    const a = await memberCount(A.page);
    assert.equal(a.cards, 2, "B 只是断网 8 秒，A 不应立刻把 B 移除：" + JSON.stringify(a));
  });

  await step("B 网络恢复后自动重连，重新看到 2 人", async function () {
    await B.page.call("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1
    });
    const v = await until(async function () {
      const r = await memberCount(B.page);
      return { done: r.cards >= 2, value: r };
    }, 45000, "B 网络恢复后重新看到 2 人");
    assert.equal(v.cards, 2, "B 没有自动恢复成员列表：" + JSON.stringify(v));
  });

  await step("B 关闭页面后，A 的成员数回到 1", async function () {
    await B.page.close();
    const v = await until(async function () {
      const r = await memberCount(A.page);
      return { done: r.cards <= 1, value: r };
    }, 12000, "A 的成员数回落到 1");
    assert.equal(v.cards, 1, "B 离开后 A 仍看到多余成员：" + JSON.stringify(v));
  });

  await step("A 页面无 JS 异常", async function () {
    const errs = (A.page.errors || []).filter(function (e) { return e.indexOf("favicon") < 0; });
    assert.deepEqual(errs, [], "控制台报错：" + errs.join(" | "));
  });
} finally {
  try { if (A) await A.browser.close(); } catch (_) {}
  try { if (B) await B.browser.close(); } catch (_) {}
}

console.log("\n" + pass + " 通过 / " + fail + " 失败（双客户端成员同步）\n");
if (fail) process.exit(1);
