/**
 * tests/ulb.cdp.mjs — 用真实 Chrome（CDP）跑一遍网页版三个阶段
 * 用法：node --no-warnings tests/ulb.cdp.mjs [baseUrl]
 * 截图输出到 tools/dev/_shots/ulb-*.png
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const BASE = process.argv[2] || "http://127.0.0.1:18791";
const PORT = Number(process.env.ULB_CDP_PORT || 9444);
const USER_DIR = "D:\\ZFSNwebsite\\tools\\dev\\_chrome-ulb";
const SHOTS = "D:\\ZFSNwebsite\\tools\\dev\\_shots";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

mkdirSync(SHOTS, { recursive: true });
try { rmSync(USER_DIR, { recursive: true, force: true }); } catch {}

const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${USER_DIR}`,
  "--window-size=1280,860",
  "--autoplay-policy=no-user-gesture-required",
  "--mute-audio",
  "--no-first-run",
  "--no-default-browser-check",
  "about:blank",
], { stdio: "ignore" });

for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
  await sleep(200);
}

const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(BASE + "/ulb/")}`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);

let id = 0;
const pending = new Map();
const errors = [];
const logs = [];

ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else if (msg.method === "Runtime.exceptionThrown") {
    errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  } else if (msg.method === "Log.entryAdded") {
    const e = msg.params.entry;
    if (e.level === "error") errors.push(e.text);
    else logs.push(e.text);
  } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  }
});

function send(method, params = {}) {
  return new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}

async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails));
  return r.result?.result?.value;
}

async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const p = `${SHOTS}\\${name}.png`;
  writeFileSync(p, Buffer.from(r.result.data, "base64"));
  return p;
}

async function waitFor(expr, tries = 60, gap = 200) {
  for (let i = 0; i < tries; i++) {
    if (await evalJs(expr)) return true;
    await sleep(gap);
  }
  return false;
}

await new Promise((res) => ws.addEventListener("open", res));
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");

const ready = await waitFor("!!(window.__ulb && window.__ulb.state === 'title')");
console.log("标题就绪:", ready);
console.log("shot:", await shot("ulb-01-title"));

// 标题 → 选阶段
await evalJs("document.getElementById('btnStart').click()");
await waitFor("window.__ulb.state === 'select'");
console.log("阶段数:", await evalJs("document.querySelectorAll('#phaseList button').length"));
console.log("shot:", await shot("ulb-02-select"));

// 进 Phase 1
await evalJs("document.querySelector('#phaseList button[data-phase=\"p1\"]').click()");
await waitFor("!!(window.__ulb.battle)");
await sleep(600);
console.log("phase1 state:", await evalJs("window.__ulb.state"), "runner:", await evalJs("window.__ulb.battle.runner.phase"));

for (let i = 0; i < 12; i++) {
  if ((await evalJs("window.__ulb.battle?.runner.phase")) === "wave") break;
  await evalJs("document.getElementById('cv').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await sleep(400);
}
await evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{code:'ArrowRight'}))");
await sleep(1500);
await evalJs("window.dispatchEvent(new KeyboardEvent('keyup',{code:'ArrowRight'}))");
console.log("phase1 bullets:", await evalJs("window.__ulb.battle.field.count"));
console.log("shot:", await shot("ulb-03-battle"));

// 帧伤害验证：把灵魂按在一颗弹幕上，看 HP 是否按时间连续掉
await evalJs("(()=>{const b=window.__ulb.battle; b.player.hp=92; b.player.karma=0;})()");
const hpBefore = await evalJs("+window.__ulb.battle.player.hp.toFixed(2)");
const placed = await evalJs(`(()=>{const b=window.__ulb.battle;
  const inner=b.box.inner(10);
  const pick=b.field.items.find(o=>{const r=o.kind==='beam'?o.beamRect:o.rect; if(!o.active||!r||!(o.damage>0)) return false;
    return r.x+r.w/2>inner.x&&r.x+r.w/2<inner.x+inner.w&&r.y+r.h/2>inner.y&&r.y+r.h/2<inner.y+inner.h;});
  if(!pick) return 'no-bullet';
  const r=pick.kind==='beam'?pick.beamRect:pick.rect;
  b.player.mode='red'; b.player.x=r.x+r.w/2; b.player.y=r.y+r.h/2;
  // 把这颗弹幕定住并延长寿命，别让它在这 320ms 里滑走/到期，否则测的是"接触了多久"而不是"帧伤害生效"
  b.field.items.forEach(o=>{o.vx=0;o.vy=0;o.life=999;});
  return 'ok';})()`);
await sleep(320);
const hpAfter = await evalJs("+window.__ulb.battle.player.hp.toFixed(2)");
const kAfter = await evalJs("+window.__ulb.battle.player.karma.toFixed(2)");
console.log("frame dmg:", placed, hpBefore, "->", hpAfter, "karma:", kAfter,
  "mode:", await evalJs("window.__ulb.battle.damage.mode"));
if (placed !== "ok" || !(hpBefore - hpAfter >= 2)) errors.push("帧伤害没有按时间生效");
if (!(kAfter > 0)) errors.push("KR 没有累积");
console.log("shot:", await shot("ulb-09-kr"));
await evalJs("(()=>{const b=window.__ulb.battle; b.player.hp=92; b.player.karma=0; b.player.x=320; b.player.y=270;})()");

await evalJs("window.__ulb.debug = true");
await sleep(400);
console.log("shot:", await shot("ulb-04-debug"));
await evalJs("window.__ulb.debug = false");

// 暂停
await evalJs("window.__ulb.togglePause()");
await sleep(250);
console.log("paused:", await evalJs("window.__ulb.paused"));
console.log("shot:", await shot("ulb-05-pause"));
await evalJs("window.__ulb.togglePause()");

// 结算
await evalJs("window.__ulb.skipToEnd()");
await sleep(500);
console.log("result state:", await evalJs("window.__ulb.state"), "next hidden:", await evalJs("document.getElementById('btnNext').hidden"));
console.log("shot:", await shot("ulb-06-result"));

// 回菜单，从选阶段界面直接进 Phase 2（蓝心）
await evalJs("document.getElementById('btnHome').click()");
await waitFor("window.__ulb.state === 'title'");
await evalJs("document.getElementById('btnStart').click()");
await waitFor("window.__ulb.state === 'select'");
await evalJs("document.querySelector('#phaseList button[data-phase=\"p2\"]').click()");
await waitFor("window.__ulb.currentPhaseId === 'p2' && !!window.__ulb.battle");
await sleep(600);
for (let i = 0; i < 12; i++) {
  if ((await evalJs("window.__ulb.battle?.runner.phase")) === "wave") break;
  await evalJs("document.getElementById('cv').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await sleep(400);
}
await sleep(1400);
await evalJs("window.__ulb.battle.player.hp = 92; window.__ulb.battle.player.karma = 0;");
console.log("p2 soul:", await evalJs("window.__ulb.battle.player.mode"),
  "onGround:", await evalJs("window.__ulb.battle.player.onGround"),
  "y:", await evalJs("Math.round(window.__ulb.battle.player.y)"));
// 起跳（CDN 冷启动时偶发按键没生效，允许重试两次）
for (let i = 0; i < 3; i++) {
  await evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{code:'ArrowUp'}))");
  await sleep(160);
  const vy = await evalJs("Math.round(window.__ulb.battle.player.vy)");
  await evalJs("window.dispatchEvent(new KeyboardEvent('keyup',{code:'ArrowUp'}))");
  if (i === 2 || vy < -100) { console.log("jump vy:", vy); break; }
  await sleep(300);
}
await sleep(500);
console.log("shot:", await shot("ulb-08-phase2"));

// 最终阶段：确认可选、能进战斗、弹幕真的在生成
await evalJs("document.getElementById('btnHome')?.click()");
await waitFor("window.__ulb.state === 'title'");
await evalJs("document.getElementById('btnStart').click()");
await waitFor("window.__ulb.state === 'select'");
await evalJs("document.querySelector('#phaseList button[data-phase=\"p3\"]').click()");
await waitFor("window.__ulb.currentPhaseId === 'p3' && !!window.__ulb.battle");
for (let i = 0; i < 14; i++) {
  if ((await evalJs("window.__ulb.battle?.runner.phase")) === "wave") break;
  await evalJs("document.getElementById('cv').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await sleep(400);
}
await sleep(2200);
await evalJs("window.__ulb.battle.player.hp = 92; window.__ulb.battle.player.karma = 0;");
const p3bullets = await evalJs("window.__ulb.battle.field.count");
console.log("p3 wave:", await evalJs("window.__ulb.battle.runner.waveName"), "bullets:", p3bullets);
if (!(p3bullets > 0)) errors.push("Phase 3 没有生成弹幕");
await sleep(1200);
const p3bgm = await evalJs("window.__ulb.audio.music ? window.__ulb.audio.music.src.split('/').pop() : null");
const p3bgmErr = await evalJs("window.__ulb.audio.music ? !!window.__ulb.audio.music.error : true");
const p3bgmLoop = await evalJs("window.__ulb.audio.music ? window.__ulb.audio.music.loop : false");
console.log("p3 bgm:", p3bgm, "loop:", p3bgmLoop, "error:", p3bgmErr);
if (p3bgm !== "bgm_phase3.ogg") errors.push("Phase 3 没有切到自己的 BGM");
if (p3bgmErr) errors.push("Phase 3 BGM 载入失败");
if (!p3bgmLoop) errors.push("Phase 3 BGM 没有单曲循环");
const sfxKeys = await evalJs("Object.keys(window.__ulb.audio.buffers).sort().join(',')");
console.log("sfx loaded:", sfxKeys);
for (const k of ["blaster", "knife", "slam"]) {
  if (!sfxKeys.split(",").includes(k)) errors.push(`攻击音效 ${k} 没有预载`);
}
console.log("shot:", await shot("ulb-10-phase3"));

// 收尾演出：白闪后 1.2s 才结算，标题是 THE END
await evalJs("window.__ulb.skipToEnd()");
await evalJs("window.__ulb.battle && (window.__ulb.battle.runner.index = window.__ulb.battle.runner.steps.length - 1)");
await sleep(300);
console.log("finale flash:", await evalJs("window.__ulb.state"), await evalJs("window.__ulb.battle ? Math.round(window.__ulb.battle.flash * 100) : -1"));
await sleep(1500);
const endTitle = await evalJs("document.getElementById('resTitle').textContent");
const endText = await evalJs("document.getElementById('resText').textContent");
console.log("p3 end:", endTitle, "|", endText);
if (endTitle !== "THE END") errors.push("Phase 3 通关没有进入 THE END 收尾");
console.log("shot:", await shot("ulb-12-end"));

// 连战模式：START -> FULL RUN，过关后自动接下一段并继承血量
await evalJs("document.getElementById('btnHome')?.click()");
await waitFor("window.__ulb.state === 'title'");
await evalJs("document.getElementById('btnStart').click()");
await waitFor("window.__ulb.state === 'select'");
console.log("shot:", await shot("ulb-11-select-run"));
await evalJs("document.getElementById('btnRun').click()");
await waitFor("window.__ulb.state === 'battle' && window.__ulb.currentPhaseId === 'p1'");
console.log("run tag:", await evalJs("!!window.__ulb.run"), "order:", await evalJs("window.__ulb.run.order.join(',')"));
await sleep(300);
await evalJs("window.__ulb.battle.player.hp = 70");
await evalJs("window.__ulb.skipToEnd()");
await sleep(400);
console.log("run result:", await evalJs("document.getElementById('resTitle').textContent"),
  "|", await evalJs("document.getElementById('resText').textContent"));
await sleep(2200);
const runNext = await evalJs("window.__ulb.currentPhaseId");
const runHp = await evalJs("window.__ulb.battle ? Math.ceil(window.__ulb.battle.player.hp) : -1");
console.log("run auto next:", runNext, "carried hp:", runHp);
if (runNext !== "p15") errors.push("连战没有自动进入下一段");
if (!(runHp > 70)) errors.push("连战没有继承血量（应带补给后的血量）");

// 模板展开 / 模组补丁 / debug 热重载
await evalJs("document.getElementById('btnHome').click()");
await waitFor("window.__ulb.state === 'title'");
await evalJs("window.__ulb.setMod('easy.json')");
await sleep(500);
console.log("mod chip:", await evalJs("document.querySelector('.modbar .modchip.on')?.textContent"));
await evalJs("window.__ulb.startBattle('p3')");
await waitFor("window.__ulb.currentPhaseId === 'p3' && window.__ulb.state === 'battle'");
await sleep(500);
const modHp = await evalJs("window.__ulb.battle.player.maxHp");
const modDps = await evalJs("window.__ulb.battle.damage.dps");
const tplOk = await evalJs("window.__ulb.battle.runner.steps.some(s => (s.events || []).some(e => (e.spawn || (e.spawns || [])[0] || {}).pattern === 'knife'))");
const tplLeft = await evalJs("window.__ulb.battle.runner.steps.some(s => (s.events || []).some(e => JSON.stringify(e).includes('\\\"template\\\"')))");
console.log("mod hp/dps:", modHp, modDps, "模板展开:", tplOk, "残留template:", tplLeft);
if (modHp !== 200) errors.push("模组没有改到血量");
if (modDps !== 10) errors.push("模组没有改到帧伤害");
if (!tplOk) errors.push("模板没有被展开成具体弹幕");
if (tplLeft) errors.push("阶段数据里还残留 template 引用");
console.log("shot:", await shot("ulb-13-mod"));
// debug 下按 R 热重载：从头再开这一段，模组仍然生效
await evalJs("window.__ulb.debug = true");
await evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyR'}))");
await sleep(800);
const reHp = await evalJs("window.__ulb.battle ? window.__ulb.battle.player.maxHp : -1");
const reTime = await evalJs("window.__ulb.battle ? +window.__ulb.battle.time.toFixed(2) : -1");
console.log("hot reload hp/time:", reHp, reTime);
if (reHp !== 200) errors.push("热重载后模组丢失");
if (!(reTime >= 0 && reTime < 1.5)) errors.push("热重载没有重开这一段");
await evalJs("window.__ulb.debug = false; window.__ulb.setMod(null)");
await sleep(400);

// 手机横屏
await send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true });
await send("Page.reload");
await waitFor("!!(window.__ulb && window.__ulb.state === 'title')");
await sleep(300);
console.log("shot:", await shot("ulb-07-mobile"));

console.log("\nERRORS:", errors.length ? errors : "none");
if (logs.length) console.log("LOGS:", logs.slice(0, 5));

ws.close();
chrome.kill();
process.exit(errors.length ? 1 : 0);
