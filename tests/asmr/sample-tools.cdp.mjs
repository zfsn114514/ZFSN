/* ZF ASMR 拟声素材工具浏览器复验（37 个：原有 16 + 扩充 15 + 耳语 6）：加载、解码播放、变体切换、调速、分类归属。
 * 运行：node --no-warnings tests/asmr/sample-tools.cdp.mjs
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

const EXPECT = {
  pleasure: ['ear-pick', 'ear-cotton', 'ear-feather', 'ear-brush', 'ear-blow', 'ear-tap', 'ear-whisper'],
  bottle: ['water-pour', 'bottle-glug', 'bottle-stir', 'ice-clink', 'sparkling', 'straw', 'tea-pour', 'coffee-machine'],
  tactile: ['bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap', 'paper-tear', 'spoon-clink', 'hair-clipper', 'keyboard-typing'],
  whisper: ['whisper-soft', 'whisper-lullaby', 'whisper-close', 'whisper-dual', 'whisper-breathy', 'whisper-en', 'whisper-random'],
  nsfw: ['nsfw-whisper', 'nsfw-breath', 'nsfw-blow', 'nsfw-kiss', 'nsfw-heartbeat', 'nsfw-sheets'],
};

const browser = await launch({ port: 10100 + Math.floor(Math.random() * 80) });
let failed = false;
try {
  const tab = await page(browser, BASE + '/asmr/', { waitMs: 2200 });
  await tab.evaluate('localStorage.setItem("zfsn:asmr:onboarding:v1","1");var om=document.getElementById("onboarding-modal");if(om)om.hidden=true;');
  await wait(80);
  const evalJs = (s) => tab.evaluate(s);

  // ── 1. 工具清单与分类 ───────────────────────────────────────────
  const info = await evalJs(`(function(){var a=window.__asmr;var by={};a.state.cats.forEach(function(c){by[c.id]=c.tools.map(function(t){return t.id})});
    return {total:a.tools.length, ids:a.tools.map(function(t){return t.id}), by:by,
      nsfwFlags:a.tools.filter(function(t){return t.nsfw}).map(function(t){return t.id})};})()`);
  const sampleIds = [...EXPECT.pleasure, ...EXPECT.bottle, ...EXPECT.tactile, ...EXPECT.whisper, ...EXPECT.nsfw];
  for (const id of sampleIds) assert.ok(info.ids.includes(id), `缺少素材工具 ${id}`);
  console.log('  init:', JSON.stringify({ total: info.total, pleasure: info.by.pleasure?.length, bottle: info.by.bottle?.length, tactile: info.by.tactile?.length, nsfw: info.by.nsfw?.length }));
  assert.deepEqual(info.by.pleasure, EXPECT.pleasure, 'pleasure 分类 7 工具');
  assert.deepEqual(info.by.bottle, EXPECT.bottle, 'bottle 分类 8 工具（3 原有 + 冰块 / 气泡水 / 吸管 + 倒茶 / 咖啡机）');
  assert.deepEqual(info.by.tactile, EXPECT.tactile, 'tactile 分类 10 工具（6 + 撕纸 / 金属勺轻碰 / 键盘打字 / 理发推子）');
  assert.deepEqual(info.by.whisper, EXPECT.whisper, 'whisper 分类 7 工具（6 新耳语 + 随机耳语）');
  assert.deepEqual(info.by.nsfw, EXPECT.nsfw, 'nsfw 分类 6 工具');
  assert.deepEqual([...info.nsfwFlags].sort(), [...EXPECT.nsfw].sort(), 'nsfw 工具必须带 nsfw:true');
  assert.equal(info.total, 63, '内置工具总数应为 63（24 合成 + 37 素材 + 随机耳语 + 小音箱）');

  // ── 2. 分类面板渲染 + 截图 ──────────────────────────────────────
  await evalJs(`document.querySelector('.tool-cat[data-cat="pleasure"]').click()`);
  await wait(300);
  const cards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(cards, EXPECT.pleasure, '掏耳朵面板应渲染 7 张卡片');
  await tab.screenshot(path.join(SHOTS, 'asmr-sample-pleasure.png'));

  // ── 3. 放置耳勺 → 解码播放 ──────────────────────────────────────
  await evalJs(`performance.clearResourceTimings && performance.clearResourceTimings()`);
  const placed = await evalJs(`(function(){var a=window.__asmr;var h=a.placeTool('ear-pick',0.5,0.5,{on:true,volume:0.8});
    window.__sampleHandle=h;return {uid:h.uid, n:a.state.placed.length};})()`);
  console.log('  placed:', JSON.stringify(placed));
  assert.ok(placed.uid && placed.n >= 1, '耳勺应放置成功');
  await wait(1600);
  const play = await evalJs(`(async function(){var a=window.__asmr;var item=a.state.placed.find(function(p){return p.uid===window.__sampleHandle.uid});
    var bufs=[];for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){}
      bufs.push({url:ent[0].split('/').slice(-3).join('/'), dur:b?Math.round(b.duration*100)/100:0, ch:b?b.numberOfChannels:0, sr:b?b.sampleRate:0}); }
    return {playing:item.chain.playing, chainVol:item.chain.volume, variant:item.chain.variant, ctx:a.engine.ctx.state, bufs:bufs};})()`);
  console.log('  play:', JSON.stringify(play));
  assert.equal(play.playing, true, '素材工具应在播放');
  assert.equal(play.ctx, 'running', 'AudioContext 应处于 running');
  assert.ok(play.bufs.length === 1 && /ear_pick-01\.mp3$/.test(play.bufs[0].url) && play.bufs[0].dur > 3, '主素材 ear_pick-01.mp3 应成功解码且时长>3s');
  assert.equal(play.variant, 'a', '默认变体 a');

  // ── 4. 切换变体 b → 解码 02 文件 ─────────────────────────────────
  await evalJs(`window.__sampleHandle.setVariant('b')`);
  await wait(1600);
  const v2 = await evalJs(`(async function(){var a=window.__asmr;var item=a.state.placed.find(function(p){return p.uid===window.__sampleHandle.uid});
    var bufs=[];for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){}
      bufs.push({url:ent[0].split('/').pop(), dur:b?Math.round(b.duration*100)/100:0}); }
    return {variant:item.chain.variant, playing:item.chain.playing, bufs:bufs};})()`);
  console.log('  variant b:', JSON.stringify(v2));
  assert.equal(v2.variant, 'b');
  assert.equal(v2.playing, true, '切换变体后仍应播放');
  assert.ok(v2.bufs.some((b) => /ear_pick-02\.mp3$/.test(b.url) && b.dur > 3), '备选 ear_pick-02.mp3 应成功解码');

  // ── 5. 调速 + 关闭 ──────────────────────────────────────────────
  await evalJs(`window.__sampleHandle.setSpeed(1.35)`);
  await wait(200);
  await evalJs(`window.__sampleHandle.setOn(false)`);
  await wait(300);
  const after = await evalJs(`(function(){var a=window.__asmr;var item=a.state.placed.find(function(p){return p.uid===window.__sampleHandle.uid});
    return {playing:item.chain.playing, on:item.on, speed:item.chain.speed};})()`);
  console.log('  after off:', JSON.stringify(after));
  assert.equal(after.playing, false, '关闭后应停止播放');
  assert.equal(after.on, false);
  assert.equal(after.speed, 1.35);

  // ── 6. 其他分类素材能解码（抽样：nsfw-kiss、bottle-glug 各一秒内解码）──
  const others = await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();
    var h1=a.placeTool('bottle-glug',0.4,0.5,{on:true,volume:0.5});
    var h2=a.placeTool('nsfw-kiss',0.6,0.5,{on:true,volume:0.5});
    window.__h2=[h1,h2];return {n:a.state.placed.length};})()`);
  assert.equal(others.n, 2);
  await wait(1500);
  const otherRes = await evalJs(`(async function(){var a=window.__asmr;var names=[];
    for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){}
      names.push(ent[0].split('/').pop()+\":\"+(b?Math.round(b.duration*100)/100:0)); }
    return {playing:a.state.placed.map(function(p){return p.chain.playing}), names:names};})()`);
  console.log('  others:', JSON.stringify(otherRes));
  assert.ok(otherRes.playing.every(Boolean));
  assert.ok(otherRes.names.some((n) => /^water_glug-01\.mp3:/.test(n) && !/:0$/.test(n)), '水瓶咕嘟主文件应成功解码');
  assert.ok(otherRes.names.some((n) => /^nsfw_kiss-01\.mp3:/.test(n) && !/:0$/.test(n)), '轻吻主文件应成功解码');

  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);

  // ── 7. 扩充素材：触发音面板 + 气泡纸 / 冰块 / 气泡水 解码播放 ──────
  await evalJs(`document.querySelector('.tool-cat[data-cat="tactile"]').click()`);
  await wait(300);
  const tactileCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(tactileCards, EXPECT.tactile, '触发音面板应渲染 10 张卡片');
  await tab.screenshot(path.join(SHOTS, 'asmr-sample-tactile.png'));
  await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();
    window.__exp=[a.placeTool('bubble-wrap',0.3,0.5,{on:true,volume:0.6}),a.placeTool('ice-clink',0.5,0.5,{on:true,volume:0.6}),a.placeTool('sparkling',0.7,0.5,{on:true,volume:0.6})];})()`);
  await wait(2000);
  const expRes = await evalJs(`(async function(){var a=window.__asmr;var names=[];
    for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){}
      names.push(ent[0].split('/').pop()+":"+(b?Math.round(b.duration*100)/100:0)); }
    return {playing:a.state.placed.map(function(p){return p.chain.playing}), ids:a.state.placed.map(function(p){return p.toolId}), names:names};})()`);
  console.log('  expansion:', JSON.stringify(expRes));
  assert.deepEqual(expRes.ids, ['bubble-wrap', 'ice-clink', 'sparkling'], '扩充素材工具应可放置');
  assert.ok(expRes.playing.every(Boolean), '扩充素材工具放置后应在播放');
  assert.ok(expRes.names.some((n) => /^bubble_wrap-01\.mp3:/.test(n) && !/:0$/.test(n)), '气泡纸主文件应成功解码');
  assert.ok(expRes.names.some((n) => /^ice_clink-01\.mp3:/.test(n) && !/:0$/.test(n)), '冰块主文件应成功解码');
  assert.ok(expRes.names.some((n) => /^sparkling-01\.mp3:/.test(n) && !/:0$/.test(n)), '气泡水主文件应成功解码');
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);

  // ── 8. 二次扩充素材：撕纸 / 勺 / 键盘 / 推子 / 倒茶 / 咖啡机 解码播放 ──
  await evalJs(`(function(){var a=window.__asmr;a.clearPlaced();
    window.__exp2=['paper-tear','spoon-clink','keyboard-typing','hair-clipper','tea-pour','coffee-machine'].map(function(id,i){
      return a.placeTool(id, 0.25 + i*0.1, 0.5, {on:true,volume:0.55});});})()`);
  await wait(2400);
  const exp2Res = await evalJs(`(async function(){var a=window.__asmr;var names=[];
    for (var ent of a.engine._buffers.entries()) { var b=null;try{b=await ent[1];}catch(e){}
      names.push(ent[0].split('/').pop()+":"+(b?Math.round(b.duration*100)/100:0)); }
    return {playing:a.state.placed.map(function(p){return p.chain.playing}), ids:a.state.placed.map(function(p){return p.toolId}), names:names};})()`);
  console.log('  expansion2:', JSON.stringify(exp2Res));
  assert.deepEqual(exp2Res.ids, ['paper-tear', 'spoon-clink', 'keyboard-typing', 'hair-clipper', 'tea-pour', 'coffee-machine']);
  assert.ok(exp2Res.playing.every(Boolean), '二次扩充素材放置后应在播放');
  for (const f of ['paper_tear-01.mp3', 'spoon_clink-01.mp3', 'keyboard_typing-01.mp3', 'hair_clipper-01.mp3', 'tea_pour-01.mp3', 'coffee_machine-01.mp3']) {
    assert.ok(exp2Res.names.some((n) => n.startsWith(f + ':') && !n.endsWith(':0')), `${f} 应成功解码`);
  }
  await evalJs(`window.__asmr.clearPlaced()`);
  await wait(200);
  console.log('sample-tools.cdp: ok');
} catch (err) {
  failed = true;
  console.error('sample-tools.cdp FAILED:', err);
} finally {
  await browser.close?.().catch(() => {});
  if (failed) process.exit(1);
}