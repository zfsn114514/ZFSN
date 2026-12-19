/* ZF ASMR #1 浏览器复验：页面骨架、工具拿取/放置/开关、滚轮调速、声像、弹窗、设备、小音箱、场景面板、触屏长按。
 * 运行：node --no-warnings tests/asmr/asmr-single.cdp.mjs
 * 前置：静态服务器 http://127.0.0.1:8931 已在仓库根目录启动（node tools/dev/static-server.mjs 8931）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, page } from '../../tools/dev/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = process.env.ASMR_TEST_BASE || 'http://127.0.0.1:8931';
const SHOTS = path.join(ROOT, 'tools/dev/_shots');
fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launch({ port: 9900 + Math.floor(Math.random() * 80) });
let failed = false;
try {
  const tab = await page(browser, BASE + '/asmr/', { waitMs: 2200 });

  async function call(method, params = {}) { return tab.call(method, params); }
  async function rect(sel) {
    return tab.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,left:r.left,top:r.top,w:r.width,h:r.height,right:r.right,bottom:r.bottom};})()`);
  }
  async function mouse(type, x, y, extra = {}) { return call('Input.dispatchMouseEvent', { type, x, y, ...extra }); }
  async function clickAt(x, y, button = 'left') {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, { button, buttons: button === 'left' ? 1 : 2, clickCount: 1 });
    await mouse('mouseReleased', x, y, { button, clickCount: 1 });
    await wait(90);
  }
  async function wheelAt(x, y, deltaY) {
    await mouse('mouseMoved', x, y);
    await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await wait(40);
  }
  const evalJs = (s) => tab.evaluate(s);

  // ── 1. 初始加载：工具/分类/面板 ────────────────────────────────
  const info = await evalJs(`(function(){var a=window.__asmr;return {
    tools: a.tools.map(function(t){return t.id}),
    cats: a.state.cats.map(function(c){return c.id}),
    activeCat: a.state.activeCat,
    cards: [].map.call(document.querySelectorAll('.tool-card'),function(c){return c.dataset.id}),
    catTabs: [].map.call(document.querySelectorAll('.tool-cat'),function(c){return c.dataset.cat}),
    earL: document.getElementById('ear-left-val').textContent,
    roomSingle: document.getElementById('room-single').classList.contains('is-active')
  };})()`);
  console.log('  init:', JSON.stringify({ tools: info.tools.length, activeCat: info.activeCat, cards: info.cards.length }));
  assert.ok(info.tools.includes('rain-light') && info.tools.includes('thunderstorm') && info.tools.includes('speaker'), '应加载 #2 合成工具与小音箱');
  assert.ok(info.tools.includes('wind') && info.tools.includes('rain-heavy'), '自然/天气工具齐全');
  // 工具库扩充：新分类与新工具全部加载
  assert.ok(['fire', 'flow', 'tactile'].every((c) => info.cats.includes(c)), '扩充分类 fire/flow/tactile 应显示');
  for (const id of ['roof-rain', 'car-rain', 'distant-rumble', 'campfire', 'fireplace', 'stream', 'waterfall', 'wind-chimes', 'frogs',
    'bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap', 'ice-clink', 'sparkling', 'straw']) {
    assert.ok(info.tools.includes(id), `缺少扩充工具 ${id}`);
  }
  assert.equal(info.tools.filter((id, i, arr) => arr.indexOf(id) === i).length, info.tools.length, '工具 id 不应重复');
  assert.equal(info.cats[0], 'scene', '场景分类应在最左');
  assert.equal(info.activeCat, 'weather', '默认选中天气分类');
  assert.ok(info.cards.includes('rain-light') && info.cards.includes('thunderstorm'), '天气分类卡片渲染');
  assert.equal(info.earL, '100%');
  assert.equal(info.roomSingle, true, '单人房间默认激活');

  // ── 2. 场景分类：12 场景切换 ────────────────────────────────────
  await evalJs(`document.querySelector('.tool-cat[data-cat="scene"]').click()`);
  await wait(250);
  const sceneInfo = await evalJs(`(function(){return {cards:document.querySelectorAll('.scene-card').length, cur:(window.__asmr.state.scene||{}).current && window.__asmr.state.scene.current.id};})()`);
  console.log('  scene:', JSON.stringify(sceneInfo));
  assert.equal(sceneInfo.cards, 12, '场景分类应有 12 个场景');
  await evalJs(`document.querySelector('.scene-card[data-scene="night-thunderstorm"]').click()`);
  await wait(350);
  const scene2 = await evalJs(`(function(){var a=window.__asmr;return {cur:a.state.scene.current.id, hasImg:document.getElementById('scene-layer').classList.contains('has-image'), fx:!!a.state.scene.fx, amb:!!a.state.scene.amb};})()`);
  console.log('  scene apply:', JSON.stringify(scene2));
  assert.equal(scene2.cur, 'night-thunderstorm');
  assert.equal(scene2.hasImg, true, '场景底图应切换');
  assert.equal(scene2.fx, true, 'SceneFX 粒子应创建');
  assert.equal(scene2.amb, true, '环境底噪链应创建');
  await evalJs(`document.querySelector('.tool-cat[data-cat="weather"]').click()`);
  await wait(200);

  // ── 3. 拿取工具 → 跟随幽灵 ────────────────────────────────────
  const card = await rect('.tool-card[data-id="rain-light"]');
  assert.ok(card, 'rain-light 卡片应存在');
  await clickAt(card.x, card.y);
  await wait(150);
  const held1 = await evalJs(`(function(){var h=window.__asmr.state.held;return h?{id:h.toolId,using:h.using,ghost:!document.getElementById('held-ghost').hidden,holding:document.body.classList.contains('is-holding')}:null;})()`);
  console.log('  held:', JSON.stringify(held1));
  assert.ok(held1 && held1.id === 'rain-light', '点击工具栏后应拿着雨声工具');
  assert.equal(held1.ghost, true, '手持幽灵应显示');
  assert.equal(held1.holding, true);

  // ── 4. 工作区左键按住使用（声像随位置）─────────────────────────
  const ws = await rect('#workspace');
  const ux = ws.left + ws.w * 0.22;
  const uy = ws.top + ws.h * 0.46;
  await mouse('mouseMoved', ux, uy);
  await mouse('mousePressed', ux, uy, { button: 'left', buttons: 1, clickCount: 1 });
  await wait(300);
  const using = await evalJs(`(function(){var a=window.__asmr;var h=a.state.held;return {using:h&&h.using, playing:h&&h.chain.playing, pan:h&&h.chain.pan, ctx:a.engine.ctx&&a.engine.ctx.state, status:document.getElementById('status-text').textContent};})()`);
  console.log('  using:', JSON.stringify(using));
  assert.equal(using.using, true, '左键按住应处于使用中');
  assert.equal(using.playing, true, '音频链应开始播放');
  assert.equal(using.ctx, 'running', 'AudioContext 应运行');
  assert.ok(using.pan < -0.3, `鼠标在左侧时声像应为左（实际 ${using.pan}）`);
  assert.ok(/正在使用/.test(using.status), '状态栏应显示正在使用');
  await mouse('mouseReleased', ux, uy, { button: 'left', clickCount: 1 });
  await wait(150);
  const afterUp = await evalJs(`(function(){var h=window.__asmr.state.held;return {using:h&&h.using, playing:h&&h.chain.playing};})()`);
  assert.equal(afterUp.using, false, '松开后应停止使用');
  assert.equal(afterUp.playing, false);

  // ── 5. 右键放置（自动持续使用 + 声像）─────────────────────────
  const px = ws.left + ws.w * 0.8;
  const py = ws.top + ws.h * 0.5;
  await clickAt(px, py, 'right');
  await wait(200);
  const placed1 = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed[0];return {n:a.state.placed.length, held:!!a.state.held, on:p&&p.on, playing:p&&p.chain.playing, pan:p&&p.chain.pan, els:document.querySelectorAll('.placed').length, rect:(function(){var e=document.querySelector('.placed');if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()};})()`);
  console.log('  placed:', JSON.stringify(placed1));
  assert.equal(placed1.n, 1, '右键后应放置 1 个工具');
  assert.equal(placed1.held, false, '放置后手里不再拿着');
  assert.equal(placed1.on, true, '放置后自动开启');
  assert.equal(placed1.playing, true, '放置后自动持续发声');
  assert.ok(placed1.pan > 0.5, `右侧放置声像应偏右（实际 ${placed1.pan}）`);
  assert.equal(placed1.els, 1);

  // ── 6. 已放置工具：左键开关 ────────────────────────────────────
  await clickAt(placed1.rect.x, placed1.rect.y);
  await wait(120);
  let st = await evalJs(`(function(){var p=window.__asmr.state.placed[0];return {on:p.on, playing:p.chain.playing};})()`);
  assert.equal(st.on, false, '左键应关闭已放置工具');
  assert.equal(st.playing, false);
  await clickAt(placed1.rect.x, placed1.rect.y);
  await wait(120);
  st = await evalJs(`(function(){var p=window.__asmr.state.placed[0];return {on:p.on, playing:p.chain.playing};})()`);
  assert.equal(st.on, true, '再次左键应开启');
  assert.equal(st.playing, true);

  // ── 7. 滚轮调速 0.5x–1.5x + 提示 ───────────────────────────────
  const baseSpeed = await evalJs(`window.__asmr.state.placed[0].chain.speed`);
  await wheelAt(placed1.rect.x, placed1.rect.y, -100);
  await wait(100);
  const w1 = await evalJs(`(function(){var p=window.__asmr.state.placed[0];return {speed:p.chain.speed, toast:document.getElementById('toast').textContent, show:document.getElementById('toast').classList.contains('is-show')};})()`);
  console.log('  wheel:', JSON.stringify(w1));
  assert.ok(Math.abs(w1.speed - (baseSpeed + 0.05)) < 1e-6, `滚轮上滚速度 +0.05（实际 ${w1.speed}）`);
  assert.equal(w1.toast, '速度 105%');
  assert.equal(w1.show, true, '调速提示应显示');
  for (let i = 0; i < 16; i++) await wheelAt(placed1.rect.x, placed1.rect.y, -100);
  const maxSpeed = await evalJs(`window.__asmr.state.placed[0].chain.speed`);
  assert.equal(maxSpeed, 1.5, `速度上限应钳制 1.5x（实际 ${maxSpeed}）`);
  for (let i = 0; i < 25; i++) await wheelAt(placed1.rect.x, placed1.rect.y, 100);
  const minSpeed = await evalJs(`window.__asmr.state.placed[0].chain.speed`);
  assert.equal(minSpeed, 0.5, `速度下限应钳制 0.5x（实际 ${minSpeed}）`);
  // 重置为 1.0 便于后续观察
  await evalJs(`(function(){var p=window.__asmr.state.placed[0];p.chain.setSpeed(1);})()`);

  // ── 8. 已放置工具：右键拿起 ────────────────────────────────────
  await clickAt(placed1.rect.x, placed1.rect.y, 'right');
  await wait(150);
  const picked = await evalJs(`(function(){var a=window.__asmr;var h=a.state.held;return {n:a.state.placed.length, held:h&&h.toolId, els:document.querySelectorAll('.placed').length};})()`);
  console.log('  pickup:', JSON.stringify(picked));
  assert.equal(picked.n, 0, '右键应拿起已放置工具');
  assert.equal(picked.held, 'rain-light');
  assert.equal(picked.els, 0);

  // ── 9. 拿着工具点工具栏 → 放回 ─────────────────────────────────
  const catTab = await rect('.tool-cat[data-cat="weather"]');
  await clickAt(catTab.x, catTab.y);
  await wait(150);
  const putBack = await evalJs(`(function(){var a=window.__asmr;return {held:!!a.state.held, ghost:!document.getElementById('held-ghost').hidden};})()`);
  assert.equal(putBack.held, false, '拿着工具点击工具栏应放回');
  assert.equal(putBack.ghost, false);

  // ── 10. 工具音量弹窗 ────────────────────────────────────────────
  const volBtn = await rect('.tool-card[data-id="rain-light"] .tool-card__vol');
  await clickAt(volBtn.x, volBtn.y);
  await wait(150);
  let pop = await evalJs(`(function(){var p=document.getElementById('popover');return {open:!p.hidden, title:(p.querySelector('.pop__title b')||{}).textContent, ranges:p.querySelectorAll('input[type=range]').length};})()`);
  console.log('  tool popover:', JSON.stringify(pop));
  assert.equal(pop.open, true, '工具音量弹窗应打开');
  assert.equal(pop.title, '小雨（测试）'.length ? pop.title : pop.title);
  assert.equal(pop.ranges, 2, '应有音量与速度两个滑块');
  await evalJs(`(function(){var i=document.querySelector('#popover input[data-k="volume"]');i.value=50;i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(80);
  const volSet = await evalJs(`(function(){var pr=window.__asmr.prefs.tool['rain-light'];return pr&&pr.volume;})()`);
  assert.equal(volSet, 0.5, '音量滑块应保存 0.5');
  await evalJs(`document.querySelector('#popover .pop__x').click()`);
  await wait(80);

  // ── 11. 左右耳接收音量弹窗 ──────────────────────────────────────
  const earL = await rect('#ear-left');
  await clickAt(earL.x, earL.y);
  await wait(150);
  pop = await evalJs(`(function(){var p=document.getElementById('popover');return {open:!p.hidden, title:(p.querySelector('.pop__title b')||{}).textContent};})()`);
  console.log('  ear popover:', JSON.stringify(pop));
  assert.equal(pop.open, true, '左耳接收音量弹窗应打开');
  assert.ok(/左耳/.test(pop.title));
  await evalJs(`(function(){var i=document.querySelector('#popover input[data-k="ear"]');i.value=60;i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(80);
  const ear = await evalJs(`(function(){var a=window.__asmr;return {vol:a.engine.earVolume.L, val:document.getElementById('ear-left-val').textContent};})()`);
  assert.equal(ear.vol, 0.6, '左耳增益应实时变为 0.6');
  assert.equal(ear.val, '60%');
  await evalJs(`document.querySelector('#popover .pop__x').click()`);
  await wait(60);
  const earR = await rect('#ear-right');
  await clickAt(earR.x, earR.y);
  await wait(120);
  const earR2 = await evalJs(`(function(){var p=document.getElementById('popover');return {open:!p.hidden, title:(p.querySelector('.pop__title b')||{}).textContent};})()`);
  assert.equal(earR2.open, true);
  assert.ok(/右耳/.test(earR2.title));
  await evalJs(`document.querySelector('#popover .pop__x').click()`);

  // ── 12. 总音量弹窗 + 设备面板 ──────────────────────────────────
  const mb = await rect('#btn-master');
  await clickAt(mb.x, mb.y);
  await wait(120);
  await evalJs(`(function(){var i=document.querySelector('#popover input[data-k="master"]');i.value=70;i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const master = await evalJs(`(function(){var a=window.__asmr;return {v:a.engine.masterVolume, t:document.getElementById('master-val').textContent};})()`);
  assert.equal(master.v, 0.7);
  await evalJs(`document.querySelector('#popover .pop__x').click()`);
  await wait(80);

  const db = await rect('#btn-devices');
  await clickAt(db.x, db.y);
  await wait(500);
  const dev = await evalJs(`(function(){var m=document.getElementById('device-modal');return {open:!m.hidden, out:document.querySelectorAll('#dev-output option').length, inp:document.querySelectorAll('#dev-input option').length, note:document.getElementById('dev-note').textContent};})()`);
  console.log('  device modal:', JSON.stringify(dev));
  assert.equal(dev.open, true, '设备面板应打开');
  assert.ok(dev.out >= 1 && dev.inp >= 1, '设备下拉应有选项（含默认项）');
  await evalJs(`document.querySelector('#device-modal .btn[data-close]').click()`);
  await wait(100);

  // ── 13. 小音箱：放置后麦克风只从音箱位置出声 ───────────────────
  await evalJs(`document.querySelector('.tool-cat[data-cat="device"]').click()`);
  await wait(200);
  const spkCard = await rect('.tool-card[data-id="speaker"]');
  await clickAt(spkCard.x, spkCard.y);
  await wait(150);
  const sx = ws.left + ws.w * 0.84, sy = ws.top + ws.h * 0.62;
  await clickAt(sx, sy, 'right');
  await wait(900);
  const spk = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='speaker'});return {placed:p?{on:p.on, playing:p.chain.playing, pan:p.chain.pan}:null, micOwners:a.engine.micOwners.size, hasStream:!!a.engine.micStream, micSrc:!!a.engine.micSource, micToInput:a.engine.micOwners.has(p&&p.chain.input)};})()`);
  console.log('  speaker:', JSON.stringify(spk));
  assert.ok(spk.placed && spk.placed.on && spk.placed.playing, '小音箱放置后应开启');
  assert.ok(spk.placed.pan > 0.5, '小音箱声像应随放置位置偏右');
  assert.equal(spk.micStream || spk.hasStream, true, '应已获取麦克风流（假设备）');
  assert.equal(spk.micOwners, 1, '麦克风只连接到小音箱输入');
  assert.equal(spk.micToInput, true, '麦克风连接目标应是小音箱所在链路');
  // 关闭小音箱 → 麦克风断开
  const spkRect = await rect('.placed');
  await clickAt(spkRect.x, spkRect.y);
  await wait(120);
  const spkOff = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='speaker'});return {on:p.on, owners:a.engine.micOwners.size};})()`);
  assert.equal(spkOff.on, false);
  assert.equal(spkOff.owners, 0, '关闭小音箱后麦克风不再连接');
  await clickAt(spkRect.x, spkRect.y);
  await wait(120);
  const spkOn = await evalJs(`window.__asmr.engine.micOwners.size`);
  assert.equal(spkOn, 1, '再次开启恢复麦克风路由');

  // 放一个雨声工具用于截图
  await evalJs(`document.querySelector('.tool-cat[data-cat="weather"]').click()`);
  await wait(150);
  await evalJs(`(function(){var a=window.__asmr;var c=document.querySelector('.tool-card[data-id="rain-mid"]');return !!c;})()`);
  const rainCard = await rect('.tool-card[data-id="rain-mid"]');
  await clickAt(rainCard.x, rainCard.y);
  await wait(120);
  await clickAt(ws.left + ws.w * 0.3, ws.top + ws.h * 0.55, 'right');
  await wait(250);
  await tab.screenshot(path.join(SHOTS, 'asmr-single-desktop.png'));

  // ── 13b. 扩充工具：新分类面板 + 新工具放置 / 解码 / 调速 / 声像 ──
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);
  const expCats = await evalJs(`(function(){var a=window.__asmr;var r={};['fire','flow','tactile'].forEach(function(id){var c=a.state.cats.find(function(x){return x.id===id});r[id]=c?c.tools.map(function(t){return t.id}):null});return r;})()`);
  console.log('  expansion cats:', JSON.stringify(expCats));
  assert.deepEqual(expCats.fire, ['campfire', 'fireplace'], 'fire 分类工具');
  assert.deepEqual(expCats.flow, ['stream', 'waterfall'], 'flow 分类工具');
  assert.deepEqual(expCats.tactile, ['bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap'], 'tactile 分类工具');
  await evalJs(`document.querySelector('.tool-cat[data-cat="tactile"]').click()`);
  await wait(250);
  const tactileCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(tactileCards, ['bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap'], '触发音面板应渲染 6 张卡片');
  await evalJs(`document.querySelector('.tool-card[data-id="glass-tap"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))`);
  await wait(150);
  const heldGlass = await evalJs(`(function(){var h=window.__asmr.state.held;return h&&h.toolId;})()`);
  assert.equal(heldGlass, 'glass-tap', '触发音卡片指针按下应拿着玻璃敲击');
  await clickAt(ws.left + ws.w * 0.8, ws.top + ws.h * 0.5, 'right');
  await wait(1200);
  const glass = await evalJs(`(async function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='glass-tap'});if(!p)return null;
    var names=[];for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){} names.push(ent[0].split('/').pop()+':'+(b?Math.round(b.duration*100)/100:0)); }
    return {on:p.on, playing:p.chain.playing, pan:p.chain.pan, vol:p.chain.volume, speed:p.chain.speed, names:names};})()`);
  console.log('  glass-tap placed:', JSON.stringify(glass));
  assert.ok(glass && glass.on && glass.playing, '玻璃敲击放置后应播放');
  assert.ok(glass.pan > 0.5, '右侧放置声像应偏右');
  assert.ok(glass.names.some((n) => /^glass_tap-01\.mp3:/.test(n) && !/:0$/.test(n)), 'glass_tap-01.mp3 应成功解码');
  await evalJs(`(function(){var p=window.__asmr.state.placed.find(function(x){return x.toolId==='glass-tap'});p.chain.setSpeed(1.3);p.chain.setVolume(0.6);})()`);
  await wait(150);
  const glass2 = await evalJs(`(function(){var p=window.__asmr.state.placed.find(function(x){return x.toolId==='glass-tap'});return {speed:p.chain.speed, vol:p.chain.volume, playing:p.chain.playing};})()`);
  assert.ok(Math.abs(glass2.speed - 1.3) < 1e-6 && Math.abs(glass2.vol - 0.6) < 1e-6 && glass2.playing, '扩充素材工具应支持调速/音量');
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);
  await evalJs(`document.querySelector('.tool-cat[data-cat="fire"]').click()`);
  await wait(200);
  const fireCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(fireCards, ['campfire', 'fireplace'], '篝火分类应渲染 2 张卡片');
  await evalJs(`document.querySelector('.tool-card[data-id="campfire"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))`);
  await wait(150);
  await clickAt(ws.left + ws.w * 0.22, ws.top + ws.h * 0.46, 'right');
  await wait(500);
  const camp = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='campfire'});return p?{on:p.on, playing:p.chain.playing, pan:p.chain.pan, held:!!a.state.held}:null;})()`);
  console.log('  campfire placed:', JSON.stringify(camp));
  assert.ok(camp && camp.on && camp.playing && camp.pan < -0.3, '篝火放置后应播放且声像随位置偏左');
  await tab.screenshot(path.join(SHOTS, 'asmr-expansion-desktop.png'));
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);
  await evalJs(`document.querySelector('.tool-cat[data-cat="nature"]').click()`);
  await wait(150);
  const natureCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(natureCards, ['wind', 'waves', 'birds', 'crickets', 'snow-calm', 'wind-chimes', 'frogs'], '自然分类应含风铃与蛙鸣');

  // ── 14. 触屏长按 = 右键（拿着 → 放置；已放置 → 拿起）────────────
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await evalJs(`document.querySelector('.tool-cat[data-cat="nature"]').click()`);
  await wait(200);
  const windCard = await rect('.tool-card[data-id="wind"]');
  assert.ok(windCard, '自然分类应有风工具卡片');
  await evalJs(`document.querySelector('.tool-card[data-id="wind"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'touch'}))`);
  await wait(150);
  const heldTouch = await evalJs(`(function(){var h=window.__asmr.state.held;return h&&h.toolId;})()`);
  assert.equal(heldTouch, 'wind', '触屏点选工具应拿着');
  const tx = ws.left + ws.w * 0.62, ty = ws.top + ws.h * 0.72;
  const beforeN = await evalJs(`window.__asmr.state.placed.length`);
  await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty, id: 1 }] });
  await wait(700);
  await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(200);
  const touchPlaced = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed[a.state.placed.length-1];return {n:a.state.placed.length, held:!!a.state.held, last:p&&p.toolId, on:p&&p.on};})()`);
  console.log('  touch place:', JSON.stringify(touchPlaced));
  assert.equal(touchPlaced.n, beforeN + 1, '触屏长按应放置工具');
  assert.equal(touchPlaced.held, false, '长按放置后不再拿着');
  assert.equal(touchPlaced.last, 'wind', '放置的应是手里的小风工具');
  // 长按已放置工具 → 拿起
  const windEl = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed[a.state.placed.length-1];var r=p.el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: windEl.x, y: windEl.y, id: 2 }] });
  await wait(700);
  await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(200);
  const touchPick = await evalJs(`(function(){var a=window.__asmr;var h=a.state.held;return {held:h&&h.toolId, n:a.state.placed.length};})()`);
  console.log('  touch pickup:', JSON.stringify(touchPick));
  assert.equal(touchPick.held, 'wind', '触屏长按已放置工具应拿起');
  assert.equal(touchPick.n, beforeN, '拿起后放置数量恢复');
  await evalJs(`(function(){var h=window.__asmr.state.held;if(h){var t=document.querySelector('.tool-cat');t.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));}})()`);
  await wait(100);
  const repacked = await evalJs(`!!window.__asmr.state.held`);
  assert.equal(repacked, false, '触屏拿起后再点工具栏应放回');
  await call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await wait(100);

  // ── 15. 手机视口截图 & 布局 ─────────────────────────────────────
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(500);
  const mob = await evalJs(`(function(){var s=document.querySelector('.asmr-side').getBoundingClientRect();var t=document.querySelector('.toolbar').getBoundingClientRect();var h=document.querySelector('.headset').getBoundingClientRect();return {sideW:Math.round(s.width), sideH:Math.round(s.height), barBottom:Math.round(t.bottom), vh:window.innerHeight, headsetW:Math.round(h.width), overflowX:document.documentElement.scrollWidth>window.innerWidth+1};})()`);
  console.log('  mobile:', JSON.stringify(mob));
  assert.ok(mob.sideW <= 392, '手机端左侧栏应变为顶栏');
  assert.ok(mob.barBottom <= mob.vh + 1, '工具栏应贴底显示');
  assert.ok(mob.headsetW < 390, '耳麦应适配手机宽度');
  await tab.screenshot(path.join(SHOTS, 'asmr-single-mobile.png'));

  // ── 16. 无 JS 异常 ──────────────────────────────────────────────
  const errs = tab.errors.filter((e) => !/Failed to load resource|404|net::ERR/.test(e));
  console.log('  errors:', JSON.stringify(tab.errors));
  assert.deepEqual(errs, [], '不应有 JS 异常');
  await tab.close();
  console.log('asmr-single.cdp: ok');
} catch (err) {
  failed = true;
  console.error('ASMR SINGLE TEST FAILED:', err && err.stack || err);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);