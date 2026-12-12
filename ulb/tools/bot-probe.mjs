/**
 * ulb/tools/bot-probe.mjs — 难度探针
 *
 * 用一个「贪心躲弹幕」的机器人把每个阶段在无头 Chrome 里跑一遍，输出存活时间与剩余血量。
 * 它不追求人类水平，只用来回答一件事：某个阶段是否存在躲不掉、必死的布局。
 *
 * 用法：node --no-warnings ulb/tools/bot-probe.mjs [baseUrl] [runsPerPhase]
 * 前提：本地静态服务已起（node tools/dev/static-server.mjs 18791）
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const BASE = process.argv[2] || "http://127.0.0.1:18791";
const RUNS = Number(process.argv[3] || 3);
const PORT = 9341;
const USER_DIR = "D:\\ZFSNwebsite\\tools\\dev\\_chrome-bot";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

try { rmSync(USER_DIR, { recursive: true, force: true }); } catch {}

const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${USER_DIR}`,
  "--window-size=1280,860",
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
await new Promise((res, rej) => {
  ws.addEventListener("open", res, { once: true });
  ws.addEventListener("error", rej, { once: true });
});
let id = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise((res) => {
  const mid = ++id;
  pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(String(r.result.exceptionDetails.exception?.description || "eval error"));
  return r.result?.result?.value;
}

await send("Runtime.enable");
await send("Page.enable");
for (let i = 0; i < 80; i++) {
  if (await evalJs("!!(window.__ulb && window.__ulb.state === 'title')")) break;
  await sleep(250);
}

/** 机器人：朝「0.35 秒后最不危险的位置」走，兼顾蓝/橙规则与贴边惩罚 */
const BOT = `
window.__bot = function () {
  const g = window.__ulb;
  const b = g.battle;
  if (!b) return { x: 0, y: 0 };
  const p = b.player, box = b.box.cur, half = p.hitbox / 2, H = 0.35;
  const items = b.field.items;
  let best = { cost: 1e9, c: { x: 0, y: 0 } };
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const len = Math.hypot(dx, dy) || 1;
      const nx = p.x + (dx / len) * p.speed * H;
      const ny = p.y + (dy / len) * p.speed * H;
      const moving = Math.hypot(dx, dy) > 0;
      const cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      const r = {
        x: cl(nx, box.x + half, box.x + box.w - half) - half,
        y: cl(ny, box.y + half, box.y + box.h - half) - half,
        w: p.hitbox, h: p.hitbox,
      };
      const ov = (a, c) => a.x < c.x + c.w && a.x + a.w > c.x && a.y < c.y + c.h && a.y + a.h > c.y;
      let cost = 0;
      for (const bl of items) {
        if (!bl.active) continue;
        const br = bl.kind === "beam" ? bl.beamRect : bl.rect;
        if (!br) continue;
        const f = { x: br.x + (bl.vx || 0) * H, y: br.y + (bl.vy || 0) * H, w: br.w, h: br.h };
        // 现在压到 or 0.35s 后压到，都算危险
        const now = ov(r, br), soon = ov(r, f);
        if (!now && !soon) continue;
        if (bl.color === "blue" && moving) continue;
        if (bl.color === "orange" && !moving) continue;
        const cx = br.x + br.w / 2, cy = br.y + br.h / 2;
        const d = Math.hypot(cx - nx, cy - ny);
        cost += (now ? 400 : 160) * Math.exp(-d / 34);
      }
      // 贴边不占便宜，避免机器人被挤到墙角
      const edge = Math.min(nx - box.x, box.x + box.w - nx, ny - box.y, box.y + box.h - ny);
      if (edge < 16) cost += 6 * (16 - edge) / 16;
      if (cost < best.cost) best = { cost, c: { x: dx, y: dy } };
    }
  }
  // 蓝心：只在落地那一帧按上，之后松开，才会连续起跳
  if (p.mode === "blue") return { x: best.c.x, y: p.onGround ? -1 : 0 };
  return best.c;
};
true;`;

/** 同步跑一整段：直接以 1/60 步长推进逻辑，不依赖真实时间 */
const SIM = `
window.__sim = async function (phaseId, startHp) {
  const g = window.__ulb;
  const bx = g.battle;
  if (bx) { g.stopBattle(); }
  g.state = "title";
  await g.startBattle(phaseId);
  if (startHp) g.battle.player.hp = Math.min(g.battle.player.maxHp, startHp);
  g.paused = true;            // 关掉 rAF 的步进，由我们手动推进
  let t = 0, minHp = g.battle.player.hp, firstHit = null, maxBullets = 0;
  const trace = [];
  let nextMark = 0;
  while (g.state === "battle" && t < 150) {
    g.step(1 / 60);
    t += 1 / 60;
    // paused=true 只用来关掉 rAF 的步进，通关判定得自己补一次
    if (g.state === "battle" && g.battle && g.battle.runner.done) g.endBattle(true);
    if (g.battle) {
      const p = g.battle.player;
      if (firstHit === null && p.hp < p.maxHp) firstHit = +t.toFixed(1);
      if (p.hp < minHp) minHp = p.hp;
      if (g.battle.field.count > maxBullets) maxBullets = g.battle.field.count;
      if (t >= nextMark) {
        trace.push([+t.toFixed(0), g.battle.runner.phase, g.battle.runner.index, +p.hp.toFixed(0), g.battle.field.count]);
        nextMark += 5;
      }
    }
  }
  const out = {
    phase: phaseId,
    win: !!(g.lastResult && g.lastResult.win),
    time: +t.toFixed(1),
    hp: g.lastResult ? g.lastResult.hp : 0,
    minHp: +minHp.toFixed(1),
    firstHit,
    maxBullets,
    trace,
  };
  g.state = "title";
  g.battle = null;
  return out;
};
true;`;

await evalJs(BOT);
await evalJs(SIM);

const phases = await evalJs("window.__ulb.manifest.phases.map(p => p.id)");
const rows = [];
for (const pid of phases) {
  for (let k = 0; k < RUNS; k++) {
    const r = await evalJs(`window.__ulb.input.read = function(){ return window.__bot(); }; window.__sim(${JSON.stringify(pid)})`);
    rows.push(r);
  }
}

const byPhase = {};
for (const r of rows) (byPhase[r.phase] ||= []).push(r);
console.log("phase | 通关率 | 平均剩余HP | 平均存活 | 首次受击 | 同屏最多弹幕");
for (const [pid, list] of Object.entries(byPhase)) {
  const wins = list.filter((r) => r.win).length;
  const avg = (f) => (list.reduce((s, r) => s + (f(r) || 0), 0) / list.length).toFixed(1);
  const fh = list.map((r) => r.firstHit).filter((v) => v !== null);
  console.log(
    `${pid} | ${wins}/${list.length} | ${avg((r) => r.hp)} | ${avg((r) => r.time)}s | ` +
    `${fh.length ? (fh.reduce((s, v) => s + v, 0) / fh.length).toFixed(1) + "s" : "未受伤"} | ${Math.max(...list.map((r) => r.maxBullets))}`
  );
}

const only = process.argv[4];
if (only) { for (const r of rows.filter((x) => x.phase === only)) console.log(r.phase, JSON.stringify(r.trace)); }

// 连战模拟：按 FULL RUN 的继承规则（每过一段上限的 20% 补给）把四段串起来
const order = ["p1", "p15", "p2", "p3"];
for (let attempt = 1; attempt <= 3; attempt++) {
  let hp = 92, cleared = 0;
  const log = [];
  for (const pid of order) {
    const r = await evalJs(`window.__sim(${JSON.stringify(pid)}, ${hp})`);
    log.push(`${pid}:${r.win ? "过" : "倒"}(${r.hp})`);
    if (!r.win) break;
    cleared += 1;
    hp = Math.min(92, Math.max(r.hp + 18, 55));   // 每段至少补给到 55
  }
  console.log(`连战第 ${attempt} 次：${cleared}/${order.length} 段  ` + log.join(" -> "));
}
const dead = Object.entries(byPhase).filter(([, l]) => l.every((r) => !r.win));
if (dead.length) {
  console.log("\n⚠ 机器人一次都没通关的阶段（可能存在必死布局，也可能只是机器人太笨）：", dead.map(([p]) => p).join(", "));
} else {
  console.log("\n✅ 所有阶段机器人都至少通关一次");
}

ws.close();
chrome.kill();
process.exit(0);
