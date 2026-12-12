/**
 * tests/ulb.cdp.mjs — 用真实 Chrome（CDP）跑一遍网页版第一阶段
 * 用法：node --no-warnings tests/ulb.cdp.mjs [baseUrl]
 * 会输出截图到 tools/dev/_shots/ulb-*.png，并在控制台报告每步状态。
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const BASE = process.argv[2] || "http://127.0.0.1:18791";
const PORT = 9333;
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

async function waitVersion() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome 调试端口未就绪");
}

const version = await waitVersion();
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(BASE + "/ulb/")}`, { method: "PUT" })).json();
const ws = new WebSocket(list.webSocketDebuggerUrl);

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
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}

async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const p = `${SHOTS}\\${name}.png`;
  writeFileSync(p, Buffer.from(r.result.data, "base64"));
  return p;
}

await new Promise((res) => ws.addEventListener("open", res));
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");

await sleep(800);
// 线上首屏可能更慢，等到标题界面真正就绪
for (let i = 0; i < 60; i++) {
  if (await evalJs("window.__ulb && window.__ulb.state === 'title'")) break;
  await sleep(250);
}
const ready = await evalJs("!!(window.__ulb && window.__ulb.state === 'title')");
console.log("title ready:", ready);
console.log("shot:", await shot("ulb-01-title"));

await evalJs("document.getElementById('btnStart').click()");
for (let i = 0; i < 40; i++) {
  if (await evalJs("!!(window.__ulb && window.__ulb.battle)")) break;
  await sleep(150);
}
await sleep(900);
console.log("state:", await evalJs("window.__ulb.state"));
console.log("phase:", await evalJs("window.__ulb.battle?.runner.phase"));
console.log("shot:", await shot("ulb-02-dialogue"));

// 点掉对话直到进入 wave
for (let i = 0; i < 12; i++) {
  const phase = await evalJs("window.__ulb.battle?.runner.phase");
  if (phase === "wave") break;
  await evalJs("document.getElementById('cv').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await sleep(450);
}
console.log("phase now:", await evalJs("window.__ulb.battle?.runner.phase"));

// 移动一下，让灵魂不在正中
await evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{code:'ArrowRight'}))");
await sleep(1600);
await evalJs("window.dispatchEvent(new KeyboardEvent('keyup',{code:'ArrowRight'}))");
console.log("bullets:", await evalJs("window.__ulb.battle.field.count"));
console.log("shot:", await shot("ulb-03-battle"));

// 调试面板
await evalJs("window.__ulb.debug = true");
await sleep(500);
console.log("shot:", await shot("ulb-04-debug"));

// 触发暂停
await evalJs("window.__ulb.togglePause()");
await sleep(300);
console.log("paused:", await evalJs("window.__ulb.paused"));
console.log("shot:", await shot("ulb-05-pause"));
await evalJs("window.__ulb.togglePause()");

// 跳过到结尾 → 结算
await evalJs("window.__ulb.skipToEnd()");
await sleep(600);
console.log("state:", await evalJs("window.__ulb.state"));
console.log("shot:", await shot("ulb-06-result"));

// 手机横屏
await send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true });
await send("Page.reload");
await sleep(1500);
console.log("shot:", await shot("ulb-07-mobile"));

console.log("\nERRORS:", errors.length ? errors : "none");
if (logs.length) console.log("LOGS:", logs.slice(0, 5));

ws.close();
chrome.kill();
process.exit(errors.length ? 1 : 0);
