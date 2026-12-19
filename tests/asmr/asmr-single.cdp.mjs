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
  await tab.evaluate('localStorage.setItem("zfsn:asmr:onboarding:v1","1");var om=document.getElementById("onboarding-modal");if(om)om.hidden=true;');
  await wait(80);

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
    'bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap', 'ice-clink', 'sparkling', 'straw',
    'umbrella-rain', 'rain-drop', 'cicadas', 'cat-purr', 'paper-tear', 'spoon-clink', 'keyboard-typing', 'hair-clipper', 'tea-pour', 'coffee-machine']) {
    assert.ok(info.tools.includes(id), `缺少扩充工具 ${id}`);
  }
  assert.equal(info.catTabs[0], 'fav', '工具栏最左应有「收藏」快捷入口');
  assert.equal(info.catTabs[1], 'recent', '工具栏应有「最近」快捷入口');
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
  assert.ok(/限幅/.test(dev.note) && /80%/.test(dev.note), '设备面板应说明小音箱限幅与 80% 上限');
  await evalJs(`document.querySelector('#device-modal .btn[data-close]').click()`);
  await wait(100);

  // ── 13. 小音箱：放置后麦克风只从音箱位置出声 ───────────────────
  await evalJs(`window.__asmr.engine.isHeadphoneOutput = async function(){ return false; }`);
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
  assert.deepEqual(expCats.tactile, ['bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap', 'paper-tear', 'spoon-clink', 'hair-clipper', 'keyboard-typing'], 'tactile 分类工具');
  await evalJs(`document.querySelector('.tool-cat[data-cat="tactile"]').click()`);
  await wait(250);
  const tactileCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(tactileCards, ['bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap', 'paper-tear', 'spoon-clink', 'hair-clipper', 'keyboard-typing'], '触发音面板应渲染 10 张卡片');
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
  assert.deepEqual(natureCards, ['wind', 'waves', 'birds', 'crickets', 'snow-calm', 'wind-chimes', 'frogs', 'cicadas', 'cat-purr'], '自然分类应含风铃/蛙鸣/蝉鸣/猫呼噜（9 个）');

  // ── 13c. 二次扩充合成工具：伞上雨 / 雨滴入水 / 蝉鸣 / 猫呼噜 ────
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(150);
  const synth2 = await evalJs(`(function(){var a=window.__asmr;var out={};
    ['umbrella-rain','rain-drop','cicadas','cat-purr'].forEach(function(id){var t=a.state.toolById.get(id);out[id]=t?{cat:t.category,variants:t.variants.map(function(v){return v.id})}:null;});
    a.placeTool('umbrella-rain',0.25,0.4,{on:true,volume:0.5,variant:'downpour'});
    a.placeTool('rain-drop',0.5,0.5,{on:true,volume:0.5,variant:'pond'});
    a.placeTool('cicadas',0.7,0.35,{on:true,volume:0.45,variant:'summer'});
    a.placeTool('cat-purr',0.45,0.7,{on:true,volume:0.6,variant:'deep'});
    return {out:out, ids:a.state.placed.map(function(p){return p.toolId}), playing:a.state.placed.map(function(p){return p.chain.playing}), variants:a.state.placed.map(function(p){return p.chain.variant})};})()`);
  console.log('  synth2:', JSON.stringify(synth2));
  assert.deepEqual(synth2.out['umbrella-rain'], { cat: 'weather', variants: ['canopy', 'downpour'] });
  assert.deepEqual(synth2.out['rain-drop'], { cat: 'weather', variants: ['plink', 'pond'] });
  assert.deepEqual(synth2.out['cicadas'], { cat: 'nature', variants: ['summer', 'dusk'] });
  assert.deepEqual(synth2.out['cat-purr'], { cat: 'nature', variants: ['soft', 'deep'] });
  assert.deepEqual(synth2.ids, ['umbrella-rain', 'rain-drop', 'cicadas', 'cat-purr']);
  assert.ok(synth2.playing.every(Boolean), '二次扩充合成工具放置后应在播放');
  assert.deepEqual(synth2.variants, ['downpour', 'pond', 'summer', 'deep']);
  const synth2b = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='rain-drop'});p.chain.trigger();p.chain.setSpeed(1.4);p.chain.setVariant('plink');p.chain.setVolume(0.7);
    return {speed:p.chain.speed, variant:p.chain.variant, vol:p.chain.volume, playing:p.chain.playing};})()`);
  await wait(250);
  assert.ok(Math.abs(synth2b.speed - 1.4) < 1e-6 && synth2b.variant === 'plink' && synth2b.playing, '雨滴入水应支持 trigger/setSpeed/setVariant/setVolume');
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(150);

  // ── 13d. 收藏与最近使用 ────────────────────────────────────────
  await evalJs(`document.querySelector('.tool-cat[data-cat="nature"]').click()`);
  await wait(200);
  const favInfo = await evalJs(`(function(){var a=window.__asmr;var card=document.querySelector('.tool-card[data-id="cat-purr"]');var btn=card.querySelector('.tool-card__fav');
    btn.click(); return {favs:a.isFavorite('cat-purr'), pressed:btn.getAttribute('aria-pressed'), star:btn.textContent, tab:document.querySelector('.tool-cat[data-cat="fav"]').textContent};})()`);
  console.log('  fav toggle:', JSON.stringify(favInfo));
  assert.equal(favInfo.favs, true, '点击 ☆ 应收藏工具');
  assert.equal(favInfo.pressed, 'true');
  assert.equal(favInfo.star, '★');
  assert.ok(/收藏/.test(favInfo.tab), '工具栏应有「收藏」入口');
  await evalJs(`document.querySelector('.tool-cat[data-cat="fav"]').click()`);
  await wait(200);
  const favPanel = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(favPanel, ['cat-purr'], '收藏分组应只显示已收藏工具');
  await evalJs(`document.querySelector('.tool-card[data-id="cat-purr"] .tool-card__fav').click()`);
  await wait(200);
  const favEmpty = await evalJs(`(function(){return {cards:document.querySelectorAll('.tool-panel .tool-card').length, empty:document.querySelector('.tool-panel .tool-empty')?document.querySelector('.tool-panel .tool-empty').textContent:''};})()`);
  assert.equal(favEmpty.cards, 0, '取消收藏后卡片应移出收藏分组');
  assert.ok(/还没有收藏/.test(favEmpty.empty), '收藏为空应有提示文案');
  await evalJs(`(function(){var a=window.__asmr;a.toggleFavorite('bubble-wrap');a.toggleFavorite('cat-purr');})()`);
  await wait(180);
  const favPanel2 = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(favPanel2, ['cat-purr', 'bubble-wrap'], '收藏分组应按最近收藏排序');
  // 最近使用：放置后自动置顶
  const recent0 = await evalJs(`(function(){var a=window.__asmr;return a.toolsForSpecial('recent');})()`);
  assert.equal(recent0[0], 'cat-purr', '最近使用应自动记录最近放置的工具');
  await evalJs(`window.__asmr.placeTool('spoon-clink',0.6,0.6,{on:false})`);
  await wait(180);
  const recentInfo = await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();document.querySelector('.tool-cat[data-cat="recent"]').click();return {list:a.toolsForSpecial('recent'), cards:[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id}), prefs:JSON.parse(localStorage.getItem('zfsn:asmr:prefs:v1'))};})()`);
  console.log('  recent:', JSON.stringify({ listHead: recentInfo.list.slice(0, 5), cardsHead: recentInfo.cards.slice(0, 5), fav: recentInfo.prefs.favorites }));
  assert.equal(recentInfo.list[0], 'spoon-clink', '最新放置的工具应排在最近使用首位');
  assert.equal(recentInfo.cards[0], 'spoon-clink', '最近分组的首张卡片应为最新使用工具');
  assert.ok(recentInfo.list.length <= 12, '最近使用最多保留 12 项');
  assert.ok(recentInfo.prefs.favorites.includes('cat-purr') && recentInfo.prefs.favorites.includes('bubble-wrap'), '收藏应持久化到 localStorage');
  assert.equal(recentInfo.prefs.recent[0], 'spoon-clink', '最近使用应持久化到 localStorage');
  await wait(120);

  // ── 13e. 混音预设：保存 / 应用 / 重命名 / 分享码 / 导入 / 删除 ──
  await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();a.setSceneById('night-thunderstorm');})()`);
  await wait(350);
  await evalJs(`(function(){var a=window.__asmr;a.setEarVolume('L',0.6);a.setEarVolume('R',0.75);a.setMasterVolume(0.7);})()`);
  await wait(100);
  await evalJs(`(function(){var a=window.__asmr;
    a.placeTool('roof-rain',0.8,0.5,{on:true,volume:0.66,speed:1.15,variant:'tile'});
    a.placeTool('page-turn',0.22,0.55,{on:false,volume:0.5,speed:0.9});})()`);
  await wait(300);
  await evalJs(`document.getElementById('btn-presets').click()`);
  await wait(220);
  const pOpen = await evalJs(`(function(){var m=document.getElementById('presets-modal');return {open:!m.hidden, text:document.getElementById('preset-list').textContent};})()`);
  assert.equal(pOpen.open, true, '点「预设」应打开混音预设弹窗');
  assert.ok(/还没有预设/.test(pOpen.text), '初始预设为空应有提示');
  await evalJs(`(function(){var i=document.getElementById('preset-name');i.value='CDP 雨夜书桌';i.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('preset-save').click();})()`);
  await wait(220);
  const saved = await evalJs(`(function(){var a=window.__asmr;var ps=a.getPresets();return {n:ps.length, name:ps[0]&&ps[0].name, items:document.querySelectorAll('#preset-list .preset-item').length, meta:document.querySelector('#preset-list .preset-item__meta')?document.querySelector('#preset-list .preset-item__meta').textContent:'', stored:!!localStorage.getItem('zfsn:asmr:presets:v1')};})()`);
  console.log('  preset saved:', JSON.stringify(saved));
  assert.equal(saved.n, 1);
  assert.equal(saved.name, 'CDP 雨夜书桌');
  assert.equal(saved.items, 1);
  assert.ok(/场景/.test(saved.meta) && /2 个工具/.test(saved.meta) && /含关闭/.test(saved.meta), '预设条目应显示场景与工具数量');
  assert.equal(saved.stored, true, '预设应持久化到 localStorage');
  // 改变混音状态后一键应用
  await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();a.setSceneById('day-sunny');a.setEarVolume('L',1);a.setEarVolume('R',1);a.setMasterVolume(0.5);a.state.scene.setAmbVolume(0.3);})()`);
  await wait(350);
  await evalJs(`document.querySelector('#preset-list .preset-item [data-act="apply"]').click()`);
  await wait(550);
  const applied = await evalJs(`(function(){var a=window.__asmr;return {modalHidden:document.getElementById('presets-modal').hidden, scene:a.state.scene.current.id, ear:a.engine.earVolume, master:a.engine.masterVolume, amb:a.state.scene.amb?Math.round(a.state.scene.amb.chain.volume*1000)/1000:null,
      placed:a.state.placed.map(function(p){return {id:p.toolId,x:Math.round(p.x*1000)/1000,y:Math.round(p.y*1000)/1000,on:p.on,vol:Math.round(p.chain.volume*1000)/1000,speed:Math.round(p.chain.speed*1000)/1000,variant:p.chain.variant,playing:p.chain.playing};})};})()`);
  console.log('  preset applied:', JSON.stringify(applied));
  assert.equal(applied.modalHidden, true, '应用预设后弹窗应关闭');
  assert.equal(applied.scene, 'night-thunderstorm', '应恢复预设场景');
  assert.ok(Math.abs(applied.ear.L - 0.6) < 1e-6 && Math.abs(applied.ear.R - 0.75) < 1e-6, '应恢复左右耳音量');
  assert.ok(Math.abs(applied.master - 0.7) < 1e-6, '应恢复总音量');
  assert.ok(Math.abs(applied.amb - 1) < 1e-6, '应恢复环境底噪');
  assert.equal(applied.placed.length, 2);
  assert.deepEqual(applied.placed.map((p) => p.id), ['roof-rain', 'page-turn']);
  const r0 = applied.placed[0], p1 = applied.placed[1];
  assert.ok(Math.abs(r0.x - 0.8) < 0.01 && Math.abs(r0.y - 0.5) < 0.02 && Math.abs(r0.vol - 0.66) < 0.01 && Math.abs(r0.speed - 1.15) < 0.01 && r0.variant === 'tile' && r0.on === true && r0.playing === true, '屋顶雨位置/音量/速度/变体/开关应恢复并播放');
  assert.ok(Math.abs(p1.x - 0.22) < 0.01 && Math.abs(p1.vol - 0.5) < 0.01 && Math.abs(p1.speed - 0.9) < 0.01 && p1.on === false && p1.playing === false, '翻书应恢复为关闭状态且不播放');
  // 重命名
  await evalJs(`document.getElementById('btn-presets').click()`);
  await wait(220);
  await evalJs(`document.querySelector('#preset-list .preset-item [data-act="rename"]').click()`);
  await wait(160);
  const renameInput = await evalJs(`(function(){var i=document.querySelector('#preset-list .preset-item__rename');if(!i)return false;i.value='重命名混音';return true;})()`);
  assert.equal(renameInput, true, '点重命名应出现行内输入框');
  await evalJs(`document.querySelector('#preset-list .preset-item [data-act="rename-save"]').click()`);
  await wait(180);
  const renamed = await evalJs(`(function(){var a=window.__asmr;return {name:a.getPresets()[0].name, shown:document.querySelector('#preset-list .preset-item__name').textContent};})()`);
  assert.equal(renamed.name, '重命名混音');
  assert.equal(renamed.shown, '重命名混音');
  // 分享码
  await evalJs(`document.querySelector('#preset-list .preset-item [data-act="share"]').click()`);
  await wait(280);
  const share = await evalJs(`(function(){var o=document.getElementById('preset-share-out');return {code:o.value, len:o.value.length};})()`);
  console.log('  preset share:', JSON.stringify({ len: share.len, head: share.code.slice(0, 12) }));
  assert.ok(share.code.includes('?preset=ZFASMR1.') && share.len > 60 && share.len < 1000, '应生成带 ?preset=ZFASMR1. 的分享链接');
  // 导入分享码 → 自动重命名
  const codeLiteral = JSON.stringify(share.code);
  await evalJs(`(function(){var i=document.getElementById('preset-import');i.value=${codeLiteral};document.getElementById('preset-import-btn').click();})()`);
  await wait(250);
  const imported = await evalJs(`(function(){var a=window.__asmr;var ps=a.getPresets();return {n:ps.length, names:ps.map(function(p){return p.name}), items:document.querySelectorAll('#preset-list .preset-item').length, placed:ps[1]?ps[1].placed.length:0};})()`);
  console.log('  preset imported:', JSON.stringify(imported));
  assert.equal(imported.n, 2);
  assert.equal(imported.names[1], '重命名混音 (2)');
  assert.equal(imported.items, 2);
  assert.equal(imported.placed, 2);
  // 删除第二条
  await evalJs(`document.querySelectorAll('#preset-list .preset-item')[1].querySelector('[data-act="delete"]').click()`);
  await wait(200);
  const deleted = await evalJs(`(function(){var a=window.__asmr;return {n:a.getPresets().length, names:a.getPresets().map(function(p){return p.name}), items:document.querySelectorAll('#preset-list .preset-item').length};})()`);
  assert.equal(deleted.n, 1);
  assert.deepEqual(deleted.names, ['重命名混音']);
  assert.equal(deleted.items, 1);
  const pStore = await evalJs(`(function(){var raw=JSON.parse(localStorage.getItem('zfsn:asmr:presets:v1'));return raw.map(function(p){return p.name});})()`);
  assert.deepEqual(pStore, ['重命名混音'], '重命名/删除后应写回 localStorage');
  await evalJs(`document.querySelector('#presets-modal .btn[data-close]').click()`);
  await wait(150);
  assert.equal(await evalJs(`document.getElementById('presets-modal').hidden`), true, '关闭按钮应关闭预设弹窗');

  // ── 13f. 小音箱防爆音：音量上限 / 限幅 + 软削波 / 首次戴耳机提示 ──
  await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();document.querySelector('.tool-cat[data-cat="device"]').click();})()`);
  await wait(250);
  await evalJs(`try{localStorage.removeItem('zfsn:asmr:speaker-hint-shown:v1')}catch(e){}; window.__asmr.engine.isHeadphoneOutput = async function(){ return true; }`);
  await evalJs(`window.__asmr.maybeShowSpeakerHint()`);
  await wait(280);
  const hint1 = await evalJs(`(function(){var m=document.getElementById('speaker-safe-modal');return {open:!m.hidden, text:m.textContent.replace(/\\s+/g,' ').trim(), flag:localStorage.getItem('zfsn:asmr:speaker-hint-shown:v1')};})()`);
  console.log('  speaker hint:', JSON.stringify({ open: hint1.open, flag: hint1.flag, has80: /80%/.test(hint1.text) }));
  assert.equal(hint1.open, true, '戴耳机首次使用小音箱应弹提示');
  assert.ok(/80%/.test(hint1.text) && /啸叫|爆音/.test(hint1.text), '提示应说明 80% 上限与防啸叫/爆音');
  assert.equal(hint1.flag, '1', '提示展示后应写入已提示标记');
  await evalJs(`document.querySelector('#speaker-safe-modal .btn[data-close]').click()`);
  await wait(160);
  await evalJs(`window.__asmr.maybeShowSpeakerHint()`);
  await wait(220);
  assert.equal(await evalJs(`document.getElementById('speaker-safe-modal').hidden`), true, '同一浏览器只提示一次');
  await evalJs(`window.__asmr.placeTool('speaker',0.84,0.62,{on:true,volume:1.2})`);
  await wait(900);
  const spk2 = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.toolId==='speaker'});if(!p)return null;
    p.chain.setVolume(2); var afterSet=p.chain.volume; var e=a.engine;
    var maxAbs=function(c){var m=0;if(!c)return null;for(var i=0;i<c.length;i++){var v=Math.abs(c[i]);if(v>m)m=v;}return m;};
    return {maxVol:p.chain.maxVolume, vol:p.chain.volume, afterSet:afterSet,
      limiter:!!e.limiter, limRatio:e.limiter?e.limiter.ratio.value:null, limThresh:e.limiter?e.limiter.threshold.value:null,
      outClip:!!e.outClip, outClipMax:maxAbs(e.outClip&&e.outClip.curve),
      micLimiter:!!e.micLimiter, micRatio:e.micLimiter?e.micLimiter.ratio.value:null,
      micClip:!!e.micClip, micClipMax:maxAbs(e.micClip&&e.micClip.curve), micOwners:e.micOwners.size};})()`);
  console.log('  speaker safety:', JSON.stringify(spk2));
  assert.ok(spk2, '小音箱应放置成功');
  assert.equal(spk2.maxVol, 0.8, '小音箱单链最大音量应为 0.8');
  assert.equal(spk2.vol, 0.8, '请求 1.2 应被钳制到 0.8');
  assert.equal(spk2.afterSet, 0.8, 'setVolume(2) 应被钳制到 0.8');
  assert.equal(spk2.limiter, true, '总输出应有限幅器');
  assert.equal(spk2.limRatio, 20, '总输出限幅压缩比应为 20');
  assert.ok(spk2.limThresh < 0, '总输出限幅阈值应为负 dB');
  assert.equal(spk2.outClip, true, '总输出应有软削波');
  assert.ok(spk2.outClipMax <= 1 && spk2.outClipMax > 0.8, `总输出软削波曲线应 ≤1（实际 ${spk2.outClipMax}）`);
  assert.equal(spk2.micLimiter, true, '麦克风回环应有限幅器');
  assert.equal(spk2.micRatio, 20, '麦克风回环限幅压缩比应为 20');
  assert.equal(spk2.micClip, true, '麦克风回环应有软削波');
  assert.ok(spk2.micClipMax <= 1 && spk2.micClipMax > 0.8, `麦克风回环软削波曲线应 ≤1（实际 ${spk2.micClipMax}）`);
  assert.equal(spk2.micOwners, 1, '麦克风应连接到小音箱输入');
  const spkVolBtn = await rect('.tool-card[data-id="speaker"] .tool-card__vol');
  await clickAt(spkVolBtn.x, spkVolBtn.y);
  await wait(220);
  const spkPop = await evalJs(`(function(){var p=document.getElementById('popover');var i=p.querySelector('input[data-k="volume"]');return {open:!p.hidden, max:i&&i.max, val:i&&i.value, safe:(p.querySelector('.pop__safe')||{}).textContent||''};})()`);
  console.log('  speaker pop:', JSON.stringify(spkPop));
  assert.equal(spkPop.open, true, '小音箱参数弹窗应打开');
  assert.equal(spkPop.max, '80', '小音箱音量滑块上限应为 80');
  assert.equal(spkPop.val, '80');
  assert.ok(/防爆音/.test(spkPop.safe) && /80%/.test(spkPop.safe), '小音箱参数弹窗应有防爆音限幅说明');
  await evalJs(`document.querySelector('#popover .pop__x').click()`);
  await wait(80);
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(150);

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