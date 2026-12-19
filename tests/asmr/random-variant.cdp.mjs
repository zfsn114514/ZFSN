/* ZF ASMR · 后台随机变体播放前端 CDP 测试
 * 用本地 mock 后端（自定义 /api/asmr/config：ear-pick 开启 randomVariant + 3 个变体）+ 无头 Chrome，
 * 验证：忽略旧偏好、每次起播随机且不连续重复、手动点选锁定当前链、重新拿起恢复随机、
 * 非循环/重播、放置实例开关重抽、显式指定变体优先且不被随机覆盖。
 * 运行：node --no-warnings tests/asmr/random-variant.cdp.mjs
 */
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, page } from "../../tools/dev/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 8640 + Math.floor(Math.random() * 60);
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, "asmr/data/cms-defaults.json"), "utf8"));
const config = JSON.parse(JSON.stringify(defaults));
const earPick = config.tools.find((t) => t.id === "ear-pick");
earPick.randomVariant = true;
earPick.variants = earPick.variants.slice(0, 2).concat([{
  id: "c", name: "第三变体", src: earPick.variants[1].src, loop: true, loopStart: null, loopEnd: null, gain: 1, note: "",
}]);
const rainLight = config.tools.find((t) => t.id === "rain-light");
if (rainLight) rainLight.randomVariant = true; // 合成类：前台应强制忽略

const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ico": "image/x-icon",
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1:" + PORT);
  const p = u.pathname;
  const send = (code, obj, ct = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": ct, "cache-control": "no-store" });
    res.end(Buffer.isBuffer(obj) ? obj : (typeof obj === "string" ? obj : JSON.stringify(obj)));
  };
  if (p.startsWith("/api/")) {
    if (p === "/api/health") return send(200, { ok: true, service: "zfsn", time: Date.now() });
    if (p === "/api/asmr/config") return send(200, Object.assign({ ok: true }, config));
    if (p === "/api/asmr/me") return send(200, { ok: true, user: null });
    if (p === "/api/asmr/rooms") return send(200, { ok: true, rooms: [] });
    if (p === "/api/asmr/library") return send(200, { ok: true, items: [] });
    if (p === "/api/messages" || p === "/api/works") return send(200, { ok: true, items: [], total: 0 });
    if (p.startsWith("/api/voice/")) return send(200, { ok: true });
    if (p.startsWith("/api/admin/")) return send(200, { ok: true, items: [], valid: true });
    return send(404, { ok: false, error: "mock 404" });
  }
  let rel = decodeURIComponent(p);
  if (rel.endsWith("/")) rel += "index.html";
  const fp = path.join(ROOT, rel);
  if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return send(404, "not found", "text/plain");
  res.writeHead(200, { "content-type": mime[path.extname(fp)] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const browser = await launch({ port: 8640 + Math.floor(Math.random() * 60) });
let failed = false;
try {
  const tab = await page(browser, BASE + "/asmr/", { waitMs: 2200 });
  await tab.evaluate(`localStorage.setItem('zfsn:asmr:onboarding:v1','1');
    localStorage.setItem('zfsn:asmr:prefs:v1', JSON.stringify({ tool: { 'ear-pick': { variant: 'b' } } }));`);
  await tab.call("Page.reload");
  await wait(2200);

  const evalJs = (s) => tab.evaluate(s);
  async function rect(sel) {
    const r = await tab.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,left:r.left,top:r.top,w:r.width,h:r.height};})()`);
    assert.ok(r && r.w > 0 && r.h > 0, "元素不可见: " + sel);
    return r;
  }
  async function clickAt(x, y) {
    await tab.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    await wait(120);
  }
  async function clickSel(sel) {
    const r = await rect(sel);
    await clickAt(r.x, r.y);
  }
  const waitFor = async (fn, msg, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn()) return;
      await wait(80);
    }
    throw new Error("等待超时: " + msg);
  };

  const resolved = await evalJs(`(function(){var a=window.__asmr;
    var pick=a.state.toolById.get('ear-pick'); var rain=a.state.toolById.get('rain-light');
    return {pickRandom:pick&&pick.randomVariant, pickIds:pick&&pick.variants.map(function(v){return v.id}),
      rainRandom:rain&&rain.randomVariant, prefsVariant:(a.prefs.tool['ear-pick']||{}).variant};})()`);
  console.log("  resolved:", JSON.stringify(resolved));
  assert.equal(resolved.pickRandom, true, "ear-pick 应透传 randomVariant=true");
  assert.deepEqual(resolved.pickIds, ["a", "b", "c"]);
  assert.equal(resolved.rainRandom, false, "合成类工具 randomVariant 应强制 false");
  assert.equal(resolved.prefsVariant, "b", "本地旧偏好应初始为 b");

  // 页内固定随机数，保证可重复断言
  await evalJs(`Math.random = function(){ return 0; };`);

  // 1) 拿取随机工具：忽略旧偏好，起播随机抽 a
  await evalJs(`document.querySelector('.tool-cat[data-cat="pleasure"]').click()`);
  await wait(200);
  await clickSel('.tool-card[data-id="ear-pick"]');
  await wait(150);
  let held = await evalJs(`(function(){var h=window.__asmr.state.held;return h?{id:h.toolId,variant:h.variant,chainVariant:h.chain.variant}:null;})()`);
  console.log("  picked:", JSON.stringify(held));
  assert.equal(held && held.id, "ear-pick");
  assert.equal(held.variant, null, "随机模式忽略旧偏好，起播前不预设变体");

  // 避开左右耳罩热区，选工作区下部空白处
  const ws = await rect("#workspace");
  const wx = ws.left + ws.w * 0.5, wy = ws.top + ws.h * 0.86;
  await tab.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: wx, y: wy });
  await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x: wx, y: wy, button: "left", buttons: 1, clickCount: 1 });
    await waitFor(async () => (await evalJs(`window.__asmr.state.held && window.__asmr.state.held.variant`)) === "a", "首次起播随机抽 a");
  held = await evalJs(`(function(){var h=window.__asmr.state.held;return {variant:h.variant,chainVariant:h.chain.variant};})()`);
  assert.equal(held.variant, "a");
  assert.equal(held.chainVariant, "a", "链上变体应同步为随机结果");
  await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: wx, y: wy, button: "left", clickCount: 1 });
  await wait(150);

  // 2) 再次按下：避开上一次，抽到 b
  await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x: wx, y: wy, button: "left", buttons: 1, clickCount: 1 });
  await waitFor(async () => (await evalJs(`window.__asmr.state.held && window.__asmr.state.held.variant`)) === "b", "第二次起播避开 a 抽 b");
  await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: wx, y: wy, button: "left", clickCount: 1 });
  await wait(150);

  // 3) 弹窗：当前变体高亮；手动点选 c 只锁定当前链，不写旧偏好
  // 幽灵跟随指针移动，直接对徽标派发 click 避免鼠标移过去后徽标跟着漂移
  await evalJs(`document.getElementById('held-badge').click()`);
  await wait(150);
  const pop = await evalJs(`(function(){var p=document.getElementById('popover');return {open:!p.hidden, chips:[].map.call(p.querySelectorAll('.pop__chip'),function(c){return c.dataset.variant}), on:[].filter.call(p.querySelectorAll('.pop__chip.is-on'),function(c){return true}).map(function(c){return c.dataset.variant})};})()`);
  console.log("  held popover:", JSON.stringify(pop));
  assert.equal(pop.open, true, "手持变体弹窗应打开");
  assert.deepEqual(pop.chips, ["a", "b", "c"]);
  assert.deepEqual(pop.on, ["b"], "当前随机抽中的变体应高亮");
  await clickSel('#popover .pop__chip[data-variant="c"]');
  await wait(200);
  held = await evalJs(`(function(){var a=window.__asmr;var h=a.state.held;return {variant:h.variant, chainVariant:h.chain.variant, pref:(a.prefs.tool['ear-pick']||{}).variant};})()`);
  console.log("  manual lock:", JSON.stringify(held));
  assert.equal(held.chainVariant, "c", "手动点选应切到 c");
  assert.equal(held.pref, "b", "手动点选不写入长期偏好，旧偏好仍为 b");
  await evalJs(`(function(){var x=document.querySelector('#popover .pop__x'); if(x) x.click();})()`);
  await wait(80);

  // 4) 手动锁定后同一链再次起播保持 c（若非锁定会随机抽到 a）
  await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x: wx, y: wy, button: "left", buttons: 1, clickCount: 1 });
  await wait(400);
  held = await evalJs(`(function(){var h=window.__asmr.state.held;return {variant:h.variant,chainVariant:h.chain.variant,using:h.using};})()`);
  assert.equal(held.chainVariant, "c", "手动选后锁定，重播/再起播不随机");
  await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: wx, y: wy, button: "left", clickCount: 1 });
  await wait(150);

  // 5) 放回再重新拿起：恢复随机（上一次随机为 b，避开后抽 a）
  await clickSel('.tool-cat[data-cat="pleasure"]');
  await wait(150);
  assert.equal(await evalJs(`!!window.__asmr.state.held`), false, "点工具栏应放回工具");
  await clickSel('.tool-card[data-id="ear-pick"]');
  await wait(150);
  await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x: wx, y: wy, button: "left", buttons: 1, clickCount: 1 });
  await waitFor(async () => (await evalJs(`window.__asmr.state.held && window.__asmr.state.held.variant`)) === "a", "重新拿起后恢复随机（避开 b 抽 a）");
  await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: wx, y: wy, button: "left", clickCount: 1 });
  await wait(150);
  await clickSel('.tool-cat[data-cat="pleasure"]');
  await wait(120);

  // 6) 放置实例：程序化放置（无显式变体）每次开启重抽；显式 variant 优先并锁定
  const placed1 = await evalJs(`(function(){var h=window.__asmr.placeTool('ear-pick',0.5,0.5,{on:true});window.__h1=h;return {uid:h.uid, variant:h.item.chain.variant};})()`);
  console.log("  placed random:", JSON.stringify(placed1));
  assert.equal(placed1.variant, "b", "放置实例首次随机（避开 a 抽 b）");
  await evalJs(`window.__h1.setOn(false)`); await wait(120);
  await evalJs(`window.__h1.setOn(true)`); await wait(350);
  assert.equal(await evalJs(`window.__h1.item.chain.variant`), "a", "再次打开放置实例应重抽（避开 b 抽 a）");
  await evalJs(`window.__asmr.clearPlaced()`); await wait(120);

  const placed2 = await evalJs(`(function(){var h=window.__asmr.placeTool('ear-pick',0.6,0.5,{on:true,variant:'c'});window.__h2=h;return {variant:h.item.chain.variant};})()`);
  console.log("  placed explicit:", JSON.stringify(placed2));
  assert.equal(placed2.variant, "c", "显式指定变体优先");
  await evalJs(`window.__h2.setOn(false)`); await wait(120);
  await evalJs(`window.__h2.setOn(true)`); await wait(350);
  assert.equal(await evalJs(`window.__h2.item.chain.variant`), "c", "显式指定的变体不被随机覆盖");
  await evalJs(`window.__asmr.clearPlaced()`); await wait(120);

  // 7) 旧偏好未被任何随机/手动操作改写
  assert.equal(await evalJs(`(window.__asmr.prefs.tool['ear-pick']||{}).variant`), "b", "长期偏好始终保持 b");

  const errs = tab.errors.filter((e) => !/Failed to load resource.*404/.test(e));
  assert.deepEqual(errs, [], "页面不应有 JS 异常");
  console.log("random-variant.cdp: ok (忽略旧偏好/起播重抽/不连续重复/手动锁定/重新拿起恢复/放置开关重抽/显式优先均通过)");
} catch (e) {
  failed = true;
  console.log("RANDOM VARIANT CDP FAILED:", e && e.stack || e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}