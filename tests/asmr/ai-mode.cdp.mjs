/* ZF ASMR #5 浏览器复验：AI 偏好弹窗 → 自动调度 → 锁定 → 暂停/继续 → 停止/重选。
 * 运行：node --no-warnings tests/asmr/ai-mode.cdp.mjs
 * 前置：静态服务器已在仓库根目录启动（node tools/dev/static-server.mjs 8932）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, page } from '../../tools/dev/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = process.env.ASMR_TEST_BASE || 'http://127.0.0.1:8932';
const SHOTS = path.join(ROOT, 'tools/dev/_shots');
fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launch({ port: 9910 + Math.floor(Math.random() * 80) });
let failed = false;
try {
  const tab = await page(browser, BASE + '/asmr/', { waitMs: 2200 });
  await tab.evaluate('localStorage.setItem("zfsn:asmr:onboarding:v1","1");var om=document.getElementById("onboarding-modal");if(om)om.hidden=true;');
  await wait(80);
  const evalJs = (s) => tab.evaluate(s);
  const call = (method, params = {}) => tab.call(method, params);

  async function rect(sel) {
    return tab.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,left:r.left,top:r.top,w:r.width,h:r.height};})()`);
  }
  async function clickAt(x, y, button = 'left') {
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'left' ? 1 : 2, clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
    await wait(90);
  }

  // ── 1. 初始：AI 弹窗隐藏 ────────────────────────────────────────
  const init = await evalJs(`(function(){var a=window.__asmr;var m=document.querySelector('.ai-modal');var p=document.querySelector('.ai-panel');return {
    ai: !!a.state.ai,
    modalHidden: !m || m.hidden,
    panelHidden: !p || p.hidden,
    locked: a.state.locked
  };})()`);
  console.log('  init:', JSON.stringify(init));
  assert.ok(init.ai, 'AI 模块应已挂载');
  assert.equal(init.modalHidden, true, '初始偏好弹窗应隐藏');
  assert.equal(init.panelHidden, true, '初始控制面板应隐藏');
  assert.equal(init.locked, false);

  // ── 2. 点「AI」→ 弹出六组偏好 ──────────────────────────────────
  await evalJs(`document.getElementById('room-ai').click()`);
  await wait(300);
  const modal = await evalJs(`(function(){var m=document.querySelector('.ai-modal');if(!m)return null;return {
    hidden: m.hidden,
    groups: [].map.call(m.querySelectorAll('.ai-group__label'), function(g){return g.textContent}),
    chips: m.querySelectorAll('.ai-chip').length
  };})()`);
  console.log('  modal:', JSON.stringify(modal));
  assert.ok(modal, 'AI 弹窗应存在');
  assert.equal(modal.hidden, false, '点 AI 后弹窗应打开');
  assert.equal(modal.groups.length, 6, '应有六组偏好');
  assert.ok(modal.chips >= 12, '选项芯片数量充足');

  // ── 3. 选完开始 → 自动调度 ────────────────────────────────────
  await evalJs(`document.querySelector('.ai-modal [data-act="start"]').click()`);
  await wait(900);
  const running = await evalJs(`(function(){var a=window.__asmr;return {
    locked: a.state.locked,
    mode: a.state.mode,
    placed: a.state.placed.length,
    status: document.getElementById('status-text').textContent,
    panelVisible: !document.querySelector('.ai-panel').hidden,
    aiStatus: a.state.aiStatus
  };})()`);
  console.log('  running:', JSON.stringify(running));
  assert.equal(running.locked, true, '运行中工具栏应锁定');
  assert.equal(running.mode, 'ai', '应进入 AI 房间');
  assert.ok(running.placed > 0, 'AI 应已放置工具');
  assert.ok(/AI 正在/.test(running.status), `状态栏应显示「AI 正在…」（实际 ${running.status}）`);
  assert.equal(running.panelVisible, true, '控制面板应显示');
  await tab.screenshot(path.join(SHOTS, 'asmr-ai-running.png'));

  // ── 4. 锁定校验：点工具卡片不会拿到 ─────────────────────────────
  const card = await rect('.tool-card');
  assert.ok(card, '应存在工具卡片');
  await clickAt(card.x, card.y);
  await wait(150);
  const heldAfterLock = await evalJs(`(function(){var a=window.__asmr;return {held:!!a.state.held, locked:a.state.locked};})()`);
  console.log('  locked pick:', JSON.stringify(heldAfterLock));
  assert.equal(heldAfterLock.held, false, '锁定状态下点卡片不应拿到工具');
  assert.equal(heldAfterLock.locked, true);

  // ── 5. 暂停 → 回单人解锁 ────────────────────────────────────────
  await evalJs(`document.querySelector('.ai-panel [data-act="pause"]').click()`);
  await wait(300);
  const paused = await evalJs(`(function(){var a=window.__asmr;return {
    locked: a.state.locked, mode: a.state.mode,
    onCount: a.state.placed.filter(function(p){return p.on}).length,
    status: document.getElementById('status-text').textContent
  };})()`);
  console.log('  paused:', JSON.stringify(paused));
  assert.equal(paused.locked, false, '暂停后应解锁');
  assert.equal(paused.mode, 'single', '暂停后回到单人模式');
  assert.equal(paused.onCount, 0, '暂停后 AI 工具应全部静音');
  assert.ok(/暂停/.test(paused.status));

  // ── 6. 继续 → 恢复锁定发声 ─────────────────────────────────────
  await evalJs(`document.querySelector('.ai-panel [data-act="pause"]').click()`);
  await wait(300);
  const resumed = await evalJs(`(function(){var a=window.__asmr;return {
    locked: a.state.locked, mode: a.state.mode,
    onCount: a.state.placed.filter(function(p){return p.on}).length
  };})()`);
  console.log('  resumed:', JSON.stringify(resumed));
  assert.equal(resumed.locked, true);
  assert.equal(resumed.mode, 'ai');
  assert.ok(resumed.onCount > 0, '继续后工具应恢复发声');

  // ── 7. 停止 → 清场回单人 ───────────────────────────────────────
  await evalJs(`document.querySelector('.ai-panel [data-act="stop"]').click()`);
  await wait(2200); // 等待渐弱淡出
  const stopped = await evalJs(`(function(){var a=window.__asmr;return {
    locked: a.state.locked, mode: a.state.mode,
    placed: a.state.placed.length,
    aiStatus: a.state.aiStatus,
    panelHidden: document.querySelector('.ai-panel').hidden
  };})()`);
  console.log('  stopped:', JSON.stringify(stopped));
  assert.equal(stopped.locked, false);
  assert.equal(stopped.mode, 'single');
  assert.equal(stopped.placed, 0, '停止后应清场');
  assert.equal(stopped.aiStatus, null, '停止后状态栏文案应清除');
  assert.equal(stopped.panelHidden, true, '面板应隐藏');

  // ── 8. 重选偏好：从面板打开偏好弹窗 ──────────────────────────────
  await evalJs(`document.getElementById('room-ai').click()`);
  await wait(250);
  const modal2 = await evalJs(`(function(){var m=document.querySelector('.ai-modal');return {hidden:!m||m.hidden, groups:m?m.querySelectorAll('.ai-group').length:0};})()`);
  console.log('  reselect:', JSON.stringify(modal2));
  assert.equal(modal2.hidden, false, '重选偏好应重新打开弹窗');
  assert.equal(modal2.groups, 6);

  // 取消弹窗 → 干净回到单人
  await evalJs(`document.querySelector('.ai-modal [data-act="cancel"]').click()`);
  await wait(150);
  const afterCancel = await evalJs(`(function(){var a=window.__asmr;return {mode:a.state.mode, locked:a.state.locked, placed:a.state.placed.length};})()`);
  console.log('  cancel:', JSON.stringify(afterCancel));
  assert.equal(afterCancel.mode, 'single');
  assert.equal(afterCancel.locked, false);

  // ── 9. 无 JS 异常 ──────────────────────────────────────────────
  const errs = tab.errors.filter((e) => !/Failed to load resource|404|net::ERR/.test(e));
  console.log('  errors:', JSON.stringify(tab.errors));
  assert.deepEqual(errs, [], '不应有 JS 异常');
  await tab.close();
  console.log('ai-mode.cdp: ok');
} catch (err) {
  failed = true;
  console.error('AI MODE TEST FAILED:', err && err.stack || err);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
