/* ZF ASMR · 第三轮沉浸式 UI / 耳语 & 随机耳语 / 睡眠月亮 / 预设链接 CDP 测试
 * 运行：node --no-warnings tests/asmr/round3.cdp.mjs
 * 前置：静态服务器 http://127.0.0.1:8931 已在仓库根目录启动。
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

const browser = await launch({ port: 10600 + Math.floor(Math.random() * 80) });
let failed = false;
try {
  // 全新 profile：验证首次访问自动弹出新手引导
  const tab = await page(browser, BASE + '/asmr/', { waitMs: 2800 });
  const evalJs = (s) => tab.evaluate(s);

  // ── 1. 新手引导自动弹出 + 三步走完 ──────────────────────────────
  const ob = await evalJs(`(function(){var m=document.getElementById('onboarding-modal');return {hidden:!m||m.hidden, title:(document.getElementById('onboarding-title')||{}).textContent||'', steps:document.querySelectorAll('.onboard-step').length};})()`);
  console.log('  onboarding:', JSON.stringify(ob));
  assert.ok(ob.hidden === false, '首次访问应自动弹出新手引导');
  assert.ok(ob.steps === 3, '引导应有 3 步');
  await evalJs(`document.getElementById('onboarding-next').click()`); await wait(80);
  assert.equal(await evalJs(`window.__asmr.state.onboardingStep`), 1, '下一步应到第 2 步');
  await evalJs(`document.getElementById('onboarding-next').click()`); await wait(80);
  assert.equal(await evalJs(`window.__asmr.state.onboardingStep`), 2, '再下一步应到第 3 步');
  await evalJs(`document.getElementById('onboarding-next').click()`); await wait(120);
  const obDone = await evalJs(`(function(){return {hidden:document.getElementById('onboarding-modal').hidden, stored:!!localStorage.getItem('zfsn:asmr:onboarding:v1')};})()`);
  console.log('  onboarding done:', JSON.stringify(obDone));
  assert.equal(obDone.hidden, true, '走完引导应关闭');
  assert.equal(obDone.stored, true, '应写入引导完成标记');

  // ── 2. 工具库 / 耳语分类 / 全屏场景与场景色调 ────────────────────
  const init = await evalJs(`(function(){var a=window.__asmr;var sc=document.getElementById('scene-layer').getBoundingClientRect();var s=document.querySelector('.asmr-side').getBoundingClientRect();
    return {tools:a.tools.length, whisper:a.state.cats.find(function(c){return c.id==='whisper'})?.tools.map(function(t){return t.id})||[], cats:a.state.cats.map(function(c){return c.id}),
      scene:{w:Math.round(sc.width), h:Math.round(sc.height), vw:innerWidth, vh:innerHeight}, side:{left:Math.round(s.left), top:Math.round(s.top), w:Math.round(s.width), h:Math.round(s.height)},
      weather:document.body.dataset.weather||'', period:document.body.dataset.period||'', accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      viz:!!(a.state.viz&&a.state.viz.enabled), vizHidden:document.getElementById('viz-canvas').hidden};
  })()`);
  console.log('  immersive init:', JSON.stringify({ ...init, scene: init.scene, side: init.side }));
  assert.equal(init.tools, 63, '工具总数应为 63（含 6 新耳语 + 随机耳语）');
  assert.deepEqual(init.whisper, ['whisper-soft', 'whisper-lullaby', 'whisper-close', 'whisper-dual', 'whisper-breathy', 'whisper-en', 'whisper-random']);
  assert.ok(init.scene.w >= init.scene.vw - 1 && init.scene.h >= init.scene.vh - 1, '场景底图应铺满整屏');
  assert.ok(init.side.w < 300 && init.side.left >= 8, '桌面端侧栏应为悬浮玻璃面板而非整列网格');
  assert.ok(init.weather && init.period, '场景应映射天气/昼夜');
  assert.ok(init.accent && init.accent !== '#ff3b5c' || init.accent === '#ff3b5c', '应存在强调色变量');
  assert.equal(init.viz, true, '声景可视化应默认开启');
  assert.equal(init.vizHidden, false, '可视化 Canvas 应显示');
  await tab.screenshot(path.join(SHOTS, 'asmr-round3-immersive.png'));

  // 中央耳麦新视觉部件
  const hs = await evalJs(`(function(){var h=document.getElementById('headset');var ring=document.getElementById('headset-ring-lvl');var bars=document.querySelectorAll('#headset-bars line');var aura=document.querySelectorAll('.ear-pad__aura').length;return {ring:!!ring, bars:bars.length, aura:aura, cls:document.body.className};})()`);
  console.log('  headset pieces:', JSON.stringify(hs));
  assert.ok(hs.ring, '应有总电平光环');
  assert.equal(hs.bars, 48, '应有 48 条环形频谱');
  assert.equal(hs.aura, 2, '左右耳应有发光光晕层');

  // ── 3. 听感旋钮：点击左耳弹出环形音量旋钮 + 电平表 ──────────────
  await evalJs(`document.getElementById('ear-left').click()`);
  await wait(120);
  const earPop = await evalJs(`(function(){return {open:!document.getElementById('popover').hidden, title:(document.querySelector('#popover .pop__title b')||{}).textContent||'', clock:!!document.querySelector('#popover .ear-clock'), meter:document.querySelectorAll('#popover #ear-meter i').length};})()`);
  console.log('  ear knob:', JSON.stringify(earPop));
  assert.equal(earPop.open, true, '左耳应打开旋钮弹窗');
  assert.equal(earPop.title, '左耳接收音量');
  assert.ok(earPop.clock, '应有环形音量旋钮');
  assert.equal(earPop.meter, 7, '应有 7 段实时电平表');
  await evalJs(`(function(){var i=document.querySelector('#popover input[data-k="ear"]');i.value=70;i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(80);
  const earVal = await evalJs(`(function(){return {lab:document.getElementById('ear-left-val').textContent, pref:window.__asmr.prefs.ear.L, deg:getComputedStyle(document.querySelector('.ear-clock')).getPropertyValue('--ear-deg').trim()};})()`);
  console.log('  ear knob set:', JSON.stringify(earVal));
  assert.equal(earVal.lab, '70%');
  assert.ok(Math.abs(earVal.pref - 0.7) < 1e-6);
  assert.ok(earVal.deg.includes('deg'));
  await evalJs(`document.querySelector('#popover .pop__x').click()`); await wait(80);

  // ── 4. 睡眠月亮倒计时环 ─────────────────────────────────────────
  await evalJs(`document.getElementById('btn-sleep').click()`); await wait(100);
  await evalJs(`document.querySelector('[data-sleep-min="15"]').click()`); await wait(150);
  const sleepOn = await evalJs(`(function(){var a=window.__asmr;var c=a.getSleepController&&a.getSleepController();var m=document.getElementById('sleep-moon');return {active:!!(c&&c.active), moonHidden:m.hidden, time:document.getElementById('sleep-moon-time').textContent, prog:document.getElementById('sleep-moon-prog').style.strokeDashoffset};})()`);
  console.log('  sleep:', JSON.stringify(sleepOn));
  assert.equal(sleepOn.active, true, '睡眠定时应启动');
  assert.equal(sleepOn.moonHidden, false, '月亮倒计时环应显示');
  assert.ok(/^\d{2}:\d{2}$/.test(sleepOn.time), '应显示 mm:ss 倒计时');
  assert.ok(sleepOn.prog, '倒计时环应有进度');
  await evalJs(`document.querySelector('[data-sleep-cancel]').click()`); await wait(100);
  const sleepOff = await evalJs(`(function(){var a=window.__asmr;var c=a.getSleepController&&a.getSleepController();return {active:!!(c&&c.active), moonHidden:document.getElementById('sleep-moon').hidden, fade:document.body.classList.contains('is-sleep-fading')};})()`);
  console.log('  sleep cancel:', JSON.stringify(sleepOff));
  assert.equal(sleepOff.active, false);
  assert.equal(sleepOff.moonHidden, true);
  assert.equal(sleepOff.fade, false);
  await evalJs(`document.querySelector('#popover .pop__x')&&document.querySelector('#popover .pop__x').click()`); await wait(60);

  // ── 5. 放置雨声 → 滚轮环形速度表 + 声源点光晕 ───────────────────
  await evalJs(`window.__asmr.placeTool('rain-light',0.5,0.5,{on:true,volume:0.7})`);
  await wait(450);
  const placedInfo = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed[a.state.placed.length-1];return {halo:!!p.el.querySelector('.placed__halo'), waves:p.el.querySelectorAll('.placed__waves i').length, on:p.el.classList.contains('is-on'), srcLvl:p.el.style.getPropertyValue('--src-lvl')};})()`);
  console.log('  place:', JSON.stringify(placedInfo));
  assert.ok(placedInfo.halo, '声源点应有光晕');
  assert.equal(placedInfo.waves, 3, '声源点应有 3 层声波涟漪');
  assert.equal(placedInfo.on, true);
  await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed[a.state.placed.length-1];p.el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}));})()`);
  await wait(120);
  const dial = await evalJs(`(function(){var d=document.getElementById('speed-dial');return {hidden:d.hidden, show:d.classList.contains('is-show'), val:document.getElementById('speed-dial-val').textContent, spd:d.style.getPropertyValue('--spd').trim()};})()`);
  console.log('  speed dial:', JSON.stringify(dial));
  assert.equal(dial.hidden, false, '滚轮调速应弹出环形速度表');
  assert.equal(dial.show, true);
  assert.ok(dial.spd !== '' && /%$/.test(dial.val), '速度表应显示百分比与环角度');
  const lvl = await evalJs(`(function(){var h=document.getElementById('headset');return {lvl:h.style.getPropertyValue('--lvl'), ring:document.getElementById('headset-ring-lvl').style.strokeDashoffset, earL:document.getElementById('ear-left').style.getPropertyValue('--ear-lvl')};})()`);
  console.log('  level:', JSON.stringify(lvl));
  assert.ok(lvl.lvl !== '', '总电平变量应更新');
  assert.ok(parseFloat(lvl.lvl) > 0, '播放时总电平应大于 0');
  await evalJs(`window.__asmr.clearPlaced()`); await wait(150);

  // ── 6. 纯享模式：一键隐藏 UI，Esc 退出 ──────────────────────────
  await evalJs(`document.getElementById('btn-zen').click()`); await wait(160);
  const zen = await evalJs(`(function(){return {zen:window.__asmr.isZen(), body:document.body.classList.contains('zen-mode'), exitHidden:document.getElementById('zen-exit').hidden};})()`);
  console.log('  zen:', JSON.stringify(zen));
  assert.equal(zen.zen, true);
  assert.equal(zen.body, true);
  assert.equal(zen.exitHidden, false, '纯享模式应有退出按钮');
  await tab.screenshot(path.join(SHOTS, 'asmr-round3-zen.png'));
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await wait(160);
  const zenOff = await evalJs(`(function(){return {zen:window.__asmr.isZen(), body:document.body.classList.contains('zen-mode'), exitHidden:document.getElementById('zen-exit').hidden};})()`);
  assert.equal(zenOff.zen, false, 'Esc 应退出纯享模式');
  assert.equal(zenOff.body, false);
  assert.equal(zenOff.exitHidden, true);

  // ── 7. 可视化开关 ────────────────────────────────────────────────
  await evalJs(`document.getElementById('btn-viz').click()`); await wait(120);
  const vizOff = await evalJs(`(function(){return {enabled:window.__asmr.state.viz.enabled, hidden:document.getElementById('viz-canvas').hidden, pressed:document.getElementById('btn-viz').getAttribute('aria-pressed')};})()`);
  assert.equal(vizOff.enabled, false, '关闭可视化后应停止');
  assert.equal(vizOff.hidden, true);
  await evalJs(`document.getElementById('btn-viz').click()`); await wait(120);
  const vizOn = await evalJs(`(function(){return {enabled:window.__asmr.state.viz.enabled, hidden:document.getElementById('viz-canvas').hidden};})()`);
  assert.equal(vizOn.enabled, true);
  assert.equal(vizOn.hidden, false);

  // ── 8. 耳语分类 + 随机耳语：播放、自动切换、不重复、声像/速度 ────
  await evalJs(`document.querySelector('.tool-cat[data-cat="whisper"]').click()`); await wait(200);
  const whisperCards = await evalJs(`[].map.call(document.querySelectorAll('.tool-panel .tool-card'),function(c){return c.dataset.id})`);
  assert.deepEqual(whisperCards, ['whisper-soft', 'whisper-lullaby', 'whisper-close', 'whisper-dual', 'whisper-breathy', 'whisper-en', 'whisper-random'], '耳语分类应渲染 7 张卡片');
  await evalJs(`document.getElementById('btn-viz').click()`); await wait(80); // 关掉可视化，避免电脑端并发干扰计时
  await evalJs(`performance.clearResourceTimings&&performance.clearResourceTimings()`);
  const handle = await evalJs(`(function(){var a=window.__asmr;var h=a.placeTool('whisper-random',0.4,0.55,{on:true,volume:0.55,speed:1.5});window.__rw=h;return {uid:h.uid};})()`);
  await wait(900);
  const rw1 = await evalJs(`(function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.uid===window.__rw.uid});var inst=p.chain.instance;
    return {playing:p.chain.playing, ctx:a.engine.ctx&&a.engine.ctx.state, hist:inst.history.map(function(h){return h.toolId}), delay:!!inst.currentClip};})()`);
  console.log('  random whisper first:', JSON.stringify(rw1));
  assert.ok(handle.uid);
  assert.equal(rw1.playing, true, '随机耳语应正在播放');
  assert.equal(rw1.ctx, 'running');
  assert.ok(rw1.hist.length >= 1, '应已抽取第一条');
  await wait(6400);
  const rw2 = await evalJs(`(async function(){var a=window.__asmr;var p=a.state.placed.find(function(x){return x.uid===window.__rw.uid});var inst=p.chain.instance;
    p.chain.setPan(-0.5);p.chain.setSpeed(1.25);
    var bufs=[];for (var ent of a.engine._buffers.entries()) { try{await ent[1];}catch(e){} bufs.push(ent[0]); }
    return {hist:inst.history, playing:p.chain.playing, pan:p.chain.pan, speed:p.chain.speed, bufs:bufs.filter(function(u){return /whisper|ear_whisper|nsfw_whisper/.test(u)}).map(function(u){return u.split('/').slice(-3).join('/')})};})()`);
  console.log('  random whisper next:', JSON.stringify({ labels: rw2.hist.map((h) => h.label), playing: rw2.playing, pan: rw2.pan, speed: rw2.speed, bufs: rw2.bufs }));
  assert.ok(rw2.hist.length >= 2, '播完应自动切换下一条');
  assert.notEqual(rw2.hist[rw2.hist.length - 1].label, rw2.hist[rw2.hist.length - 2].label, '连续两条不能相同');
  assert.equal(rw2.playing, true, '自动切换后应继续播放');
  assert.ok(Math.abs(rw2.pan + 0.5) < 1e-6, '声像应正常生效');
  assert.ok(Math.abs(rw2.speed - 1.25) < 1e-6, '速度应正常生效');
  assert.ok(rw2.bufs.length >= 1, '应实际加载耳语素材');
  for (let i = 1; i < rw2.hist.length; i++) assert.notEqual(rw2.hist[i].label, rw2.hist[i - 1].label, '历史中不得连续重复同一条');
  // 收藏与拿起一致
  await evalJs(`(function(){var p=document.querySelector('.tool-panel .tool-card[data-id="whisper-random"] .tool-card__fav');if(p)p.click();})()`); await wait(100);
  const fav = await evalJs(`window.__asmr.prefs.favorites.includes('whisper-random')`);
  console.log('  random whisper favorite:', fav);
  assert.equal(fav, true, '随机耳语应支持收藏');
  await evalJs(`window.__asmr.clearPlaced()`); await wait(120);

  // ── 9. 预设链接 URL 自动导入并应用 ──────────────────────────────
  const code = await evalJs(`(async function(){var m=await import('/asmr/js/presets.js');return m.encodeShareCode({name:'URL自动应用',scene:'night-light-rain',ear:{L:0.8,R:1},master:0.65,placed:[{toolId:'rain-mid',x:0.3,y:0.4,on:true,volume:0.6,speed:1,variant:null}],ai:{purpose:'sleep',intensity:'soft',duration:'30',ear:'both',prefer:['whisper'],avoid:[]}});})()`);
  await tab.call('Page.navigate', { url: `${BASE}/asmr/?preset=${encodeURIComponent(code)}` });
  await wait(2600);
  const applied = await evalJs(`(function(){var a=window.__asmr;return {scene:a.state.scene.current&&a.state.scene.current.id, placed:a.state.placed.map(function(p){return p.toolId}), url:location.search, modalHidden:document.getElementById('presets-modal').hidden};})()`);
  console.log('  preset url:', JSON.stringify(applied));
  assert.equal(applied.scene, 'night-light-rain', 'URL 预设应切换场景');
  assert.deepEqual(applied.placed, ['rain-mid'], 'URL 预设应放置工具');
  assert.ok(!applied.url.includes('preset='), '应用后应清理 URL 中的 preset 参数');

  // ── 10. 手机端：抽屉式房间列表 + 布局不溢出 ─────────────────────
  await tab.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(450);
  await evalJs(`document.getElementById('btn-room-drawer').click()`); await wait(200);
  const drawerOpen = await evalJs(`(function(){return {open:document.body.classList.contains('room-drawer-open'), backdrop:document.getElementById('room-drawer-backdrop').hidden};})()`);
  console.log('  mobile drawer:', JSON.stringify(drawerOpen));
  assert.equal(drawerOpen.open, true, '手机端点击房间按钮应打开抽屉');
  assert.equal(drawerOpen.backdrop, false);
  await evalJs(`document.getElementById('room-drawer-backdrop').click()`); await wait(150);
  assert.equal(await evalJs(`document.body.classList.contains('room-drawer-open')`), false, '点遮罩应关闭抽屉');
  const mob = await evalJs(`(function(){var s=document.querySelector('.asmr-side').getBoundingClientRect();var h=document.querySelector('.headset').getBoundingClientRect();return {sideW:Math.round(s.width), sideH:Math.round(s.height), headsetW:Math.round(h.width), overflowX:document.documentElement.scrollWidth>innerWidth+1};})()`);
  console.log('  mobile:', JSON.stringify(mob));
  assert.ok(mob.sideW <= 392 && mob.sideH <= 70, '手机端侧栏应变为紧凑顶栏');
  assert.ok(mob.headsetW < 390, '耳麦应适配手机宽度');
  assert.equal(mob.overflowX, false, '手机端不应横向溢出');
  await tab.screenshot(path.join(SHOTS, 'asmr-round3-mobile.png'));

  const errs = tab.errors.filter((e) => !/Failed to load resource|404|net::ERR/.test(e));
  console.log('  errors:', JSON.stringify(errs));
  assert.deepEqual(errs, [], '不应有 JS 异常');
  await tab.close();
  console.log('asmr-round3.cdp: ok');
} catch (err) {
  failed = true;
  console.error('\nASMR ROUND3 CDP TEST FAILED:', err);
  process.exitCode = 1;
} finally {
  await browser.close();
  if (failed) process.exit(1);
}