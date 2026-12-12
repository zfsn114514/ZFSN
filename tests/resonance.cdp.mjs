/* ══════════════════════════════════════════════════════════════
 *  残响协议 /resonance/ —— 真实浏览器复验
 *
 *  覆盖：数据加载、开始、键盘移动、冲刺、暂停/恢复、调试开关、
 *        阶段推进与胜利、失败重开、模组加载、移动端摇杆、JS 异常。
 *
 *  前置：静态目录可访问（本地 IIS 镜像 https://zfsnnb.dpdns.org:8443，
 *        或 wrangler dev 起在 127.0.0.1:8787）。
 *  运行：node --no-warnings tests/resonance.cdp.mjs
 *  指定地址：RESONANCE_TEST_BASE=https://xxx node ...
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, page } from "../tools/dev/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.RESONANCE_TEST_BASE || "https://zfsnnb.dpdns.org:8443";
const SHOTS = path.join(ROOT, "tools/dev/_shots");
fs.mkdirSync(SHOTS, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + ((e && e.stack) || e)); fail++; }
}

const STATE = `(function(){
  var r = window.__resonance; if (!r) return {ready:false};
  var e = r.engine;
  return {
    ready: true,
    state: e.state,
    hp: e.player.hp,
    maxHp: e.player.maxHp,
    x: +e.player.x.toFixed(2),
    y: +e.player.y.toFixed(2),
    bullets: e.bullets.count,
    phase: e.runner.pi,
    phases: e.bundle.boss.phases.length,
    t: +e.runner.t.toFixed(2),
    debug: e.debug,
    dashCd: +e.player.dashCd.toFixed(2),
    hudHidden: document.getElementById('hud').hidden,
    start: document.getElementById('scStart').classList.contains('on'),
    pause: document.getElementById('scPause').classList.contains('on'),
    win: document.getElementById('scWin').classList.contains('on'),
    lose: document.getElementById('scLose').classList.contains('on'),
    err: document.getElementById('scErr').classList.contains('on'),
    cueOn: document.getElementById('cue').classList.contains('on'),
    winStat: (document.getElementById('winStat')||{}).textContent,
    loseStat: (document.getElementById('loseStat')||{}).textContent
  };
})()`;

async function key(tab, type, k, code, vk) {
  await tab.call("Input.dispatchKeyEvent", {
    type, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk
  });
}

async function press(tab, k, code, vk, holdMs = 60) {
  await key(tab, "keyDown", k, code, vk);
  await wait(holdMs);
  await key(tab, "keyUp", k, code, vk);
}

console.log("\n残响协议复验（" + BASE + "）\n");
const browser = await launch({ port: 9700 + Math.floor(Math.random() * 200), extraArgs: ["--ignore-certificate-errors"] });

try {
  /* ── 1. 桌面：加载与开始 ───────────────────────────── */
  const tab = await page(browser, BASE + "/resonance/", { waitMs: 2600 });
  let s = await tab.evaluate(STATE);

  await step("数据加载成功，停在开始界面", async () => {
    assert.equal(s.ready, true, "引擎未初始化（可能数据或脚本报错）");
    assert.equal(s.err, false, "出现了数据错误界面");
    assert.equal(s.start, true, "开始界面未显示");
    assert.equal(s.phases, 3, "阶段数应为 3，实际 " + s.phases);
    await tab.screenshot(path.join(SHOTS, "resonance-01-start.png"));
  });

  await step("点击开始进入战斗，弹幕开始生成", async () => {
    await tab.click("#btnStart");
    await wait(2900);
    s = await tab.evaluate(STATE);
    assert.equal(s.state, "playing");
    assert.equal(s.hudHidden, false, "HUD 未显示");
    assert.ok(s.bullets > 0, "没有生成弹幕：" + s.bullets);
    console.log("    弹幕=" + s.bullets + " HP=" + s.hp + " 阶段=" + s.phase);
    await tab.screenshot(path.join(SHOTS, "resonance-02-play.png"));
  });

  await step("键盘移动生效（按住左方向键，x 变小）", async () => {
    const before = (await tab.evaluate(STATE)).x;
    await key(tab, "keyDown", "ArrowLeft", "ArrowLeft", 37);
    await wait(420);
    await key(tab, "keyUp", "ArrowLeft", "ArrowLeft", 37);
    const after = (await tab.evaluate(STATE)).x;
    assert.ok(after < before - 4, `x 未左移：${before} → ${after}`);
  });

  await step("Shift 冲刺进入冷却（按住方向时）", async () => {
    await key(tab, "keyDown", "ArrowRight", "ArrowRight", 39);
    await wait(80);
    await press(tab, "Shift", "ShiftLeft", 16, 40);
    await wait(140);
    await key(tab, "keyUp", "ArrowRight", "ArrowRight", 39);
    const d = await tab.evaluate(STATE);
    assert.ok(d.dashCd > 0, "冲刺未触发冷却：" + d.dashCd);
  });

  await step("无方向输入时也能朝上次方向冲刺", async () => {
    await tab.evaluate(`(function(){ var e = window.__resonance.engine; e.player.dashCd = 0; })()`);
    await press(tab, "Shift", "ShiftLeft", 16, 40);
    await wait(120);
    const d = await tab.evaluate(STATE);
    assert.ok(d.dashCd > 0, "静止状态下冲刺未触发：" + d.dashCd);
  });

  await step("空格暂停 → 再按继续", async () => {
    await press(tab, " ", "Space", 32);
    await wait(220);
    let d = await tab.evaluate(STATE);
    assert.equal(d.state, "paused");
    assert.equal(d.pause, true, "暂停面板未显示");
    await tab.screenshot(path.join(SHOTS, "resonance-03-pause.png"));
    await press(tab, " ", "Space", 32);
    await wait(260);
    d = await tab.evaluate(STATE);
    assert.equal(d.state, "playing");
    assert.equal(d.pause, false);
  });

  await step("F1 打开调试（判定框 / FPS / 时间轴）", async () => {
    await press(tab, "F1", "F1", 112);
    await wait(300);
    const d = await tab.evaluate(STATE);
    assert.equal(d.debug, true);
    await tab.screenshot(path.join(SHOTS, "resonance-04-debug.png"));
  });

  await step("推进到第三阶段末，触发胜利结算", async () => {
    await tab.evaluate(`(function(){
      var e = window.__resonance.engine;
      var ps = e.bundle.boss.phases;
      e.player.invuln = 99;
      e.runner.pi = ps.length - 1;
      e.runner.t = ps[ps.length - 1].duration - 0.2;
      e.runner._build(); e.runner.ei = 0;
    })()`);
    await wait(900);
    const d = await tab.evaluate(STATE);
    assert.equal(d.state, "win", "状态应为 win，实际 " + d.state);
    assert.equal(d.win, true, "胜利面板未显示");
    assert.ok(/用时/.test(d.winStat || ""), "胜利统计为空：" + d.winStat);
    await tab.screenshot(path.join(SHOTS, "resonance-05-win.png"));
  });

  await step("再来一次：状态复位、血量回满", async () => {
    await tab.click("#btnAgain");
    await wait(700);
    const d = await tab.evaluate(STATE);
    assert.equal(d.state, "playing");
    assert.equal(d.hp, d.maxHp, `血量未回满：${d.hp}/${d.maxHp}`);
    assert.equal(d.phase, 0, "阶段未回到第一段");
  });

  await step("血量归零触发失败面板，立即重开可用", async () => {
    await tab.evaluate(`(function(){
      var e = window.__resonance.engine;
      e.player.invuln = 0; e.player.hurt(99);
    })()`);
    await wait(500);
    let d = await tab.evaluate(STATE);
    assert.equal(d.state, "lose", "状态应为 lose，实际 " + d.state);
    assert.equal(d.lose, true, "失败面板未显示");
    assert.ok(/坚持/.test(d.loseStat || ""), "失败统计为空：" + d.loseStat);
    await tab.click("#btnRetry");
    await wait(600);
    d = await tab.evaluate(STATE);
    assert.equal(d.state, "playing");
  });

  await step("失焦自动暂停", async () => {
    await tab.evaluate(`window.dispatchEvent(new Event('blur'))`);
    await wait(260);
    const d = await tab.evaluate(STATE);
    assert.equal(d.state, "paused");
    assert.equal(d.pause, true);
  });

  await step("无 JS 异常 / console.error", async () => {
    const errs = tab.errors.filter((e) => !/favicon|net::ERR/i.test(e));
    assert.equal(errs.length, 0, "页面报错：\n" + errs.join("\n"));
  });
  await tab.close();

  /* ── 2. 模组加载 ──────────────────────────────────── */
  const modTab = await page(browser, BASE + "/resonance/?mod=example-mod&nocache=1", { waitMs: 2600 });
  await step("?mod=example-mod 生效：4 个阶段、第二阶段被改短", async () => {
    const info = await modTab.evaluate(`(function(){
      var r = window.__resonance; if (!r) return null;
      var b = r.engine.bundle;
      return {
        phases: b.phases ? 0 : b.boss.phases.length,
        ids: b.boss.phases.map(function(p){return p.id;}),
        p2: b.boss.phases.filter(function(p){return p.id==='p2_phase_shift';})[0].duration,
        tpl: !!b.templates.t_lancet,
        atk: !!b.attacks.a_lancet_fan,
        err: document.getElementById('scErr').classList.contains('on')
      };
    })()`);
    assert.ok(info, "引擎未初始化");
    assert.equal(info.err, false);
    assert.equal(info.phases, 4, "阶段数应为 4，实际 " + info.phases);
    assert.equal(info.p2, 26, "第二阶段时长应为 26，实际 " + info.p2);
    assert.ok(info.tpl && info.atk, "模组新增的模板/攻击未合入");
    await modTab.screenshot(path.join(SHOTS, "resonance-06-mod.png"));
  });

  await step("模组页仍无 JS 异常", async () => {
    const errs = modTab.errors.filter((e) => !/favicon|net::ERR/i.test(e));
    assert.equal(errs.length, 0, errs.join("\n"));
  });
  await modTab.close();

  /* ── 3. 移动端 ────────────────────────────────────── */
  const mTab = await page(browser, BASE + "/resonance/", { waitMs: 2400 });
  await mTab.call("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true
  });
  await mTab.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await mTab.call("Page.reload", { ignoreCache: false });
  await wait(2600);

  await step("手机尺寸：摇杆显隐、无横向溢出、开始可玩", async () => {
    const m = await mTab.evaluate(`(function(){
      var t = document.getElementById('touch');
      return {
        touchOn: t.classList.contains('on'),
        stick: !!document.getElementById('stick'),
        dash: !!document.getElementById('btnDash'),
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        ready: !!window.__resonance
      };
    })()`);
    assert.equal(m.ready, true);
    assert.equal(m.touchOn, true, "移动端应显示触屏控件");
    assert.ok(m.stick && m.dash, "摇杆/DASH 按钮缺失");
    assert.ok(m.scrollW <= m.clientW + 1, `横向溢出 ${m.scrollW} > ${m.clientW}`);
    await mTab.click("#btnStart");
    await wait(2900);
    const d = await mTab.evaluate(STATE);
    assert.equal(d.state, "playing");
    assert.ok(d.bullets > 0, "移动端未生成弹幕");
    await mTab.screenshot(path.join(SHOTS, "resonance-07-mobile.png"));
  });

  await step("移动端无 JS 异常", async () => {
    const errs = mTab.errors.filter((e) => !/favicon|net::ERR/i.test(e));
    assert.equal(errs.length, 0, errs.join("\n"));
  });

  await step("手机横屏（844×390）：画面保持 16:9、不溢出", async () => {
    await mTab.call("Emulation.setDeviceMetricsOverride", {
      width: 844, height: 390, deviceScaleFactor: 2, mobile: true
    });
    await mTab.call("Page.reload", { ignoreCache: false });
    await wait(2200);
    const m = await mTab.evaluate(`(function(){
      var f = document.getElementById('frame').getBoundingClientRect();
      return {
        w: Math.round(f.width), h: Math.round(f.height),
        ratio: +(f.width / f.height).toFixed(2),
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        touchOn: document.getElementById('touch').classList.contains('on')
      };
    })()`);
    assert.ok(Math.abs(m.ratio - 16 / 9) < 0.06, "横屏画面比例异常：" + m.ratio);
    assert.ok(m.scrollW <= m.clientW + 1, `横向溢出 ${m.scrollW} > ${m.clientW}`);
    assert.equal(m.touchOn, true);
    await mTab.screenshot(path.join(SHOTS, "resonance-08-landscape.png"));
  });
  await mTab.close();
} finally {
  await browser.close();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败（截图在 tools/dev/_shots/）\n`);
process.exit(fail ? 1 : 0);
