/* 扫雷页最小浏览器复验：渲染、PK 面板、无 JS 异常。
 * 运行：node --no-warnings tests/minesweeper.cdp.mjs
 * 前置：静态服务器 http://127.0.0.1:8911 已在仓库根目录启动。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, page } from '../tools/dev/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.MS_TEST_BASE || 'http://127.0.0.1:8911';
const SHOTS = path.join(ROOT, 'tools/dev/_shots');
fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launch({ port: 9800 + Math.floor(Math.random() * 100) });
try {
  const tab = await page(browser, BASE + '/gamehub/games/puzzle/minesweeper/', { waitMs: 1800 });
  const cells = await tab.evaluate(`document.querySelectorAll('#board .cell').length`);
  assert.equal(cells, 81, '初级棋盘应有 81 格');
  const hud = await tab.evaluate(`(function(){
    return { mines: document.getElementById('mineCounter').textContent,
      timer: document.getElementById('timer').textContent,
      status: document.getElementById('statusText').textContent };
  })()`);
  console.log('  board:', JSON.stringify({ cells, ...hud }));
  assert.equal(hud.mines, '010');
  assert.equal(hud.timer, '00:00.0');

  await tab.evaluate(`document.getElementById('pkBtn').click()`);
  await wait(500);
  const pk = await tab.evaluate(`(function(){
    var p = document.getElementById('msPkPanel');
    var login = document.getElementById('msPkLogin');
    return { open: !p.hidden, login: !login.hidden,
      status: document.getElementById('msPkStatus').textContent };
  })()`);
  console.log('  pk:', JSON.stringify(pk));
  assert.equal(pk.open, true, 'PK 面板应打开');
  assert.equal(pk.login, true, '未登录时应提示登录');

  await tab.evaluate(`document.querySelector('[data-close="pk"]').click()`);
  await wait(250);
  const closed = await tab.evaluate(`document.getElementById('msPkPanel').hidden`);
  assert.equal(closed, true, 'PK 面板应关闭');

  const errs = tab.errors.filter((e) => /异常|Uncaught|TypeError|ReferenceError/.test(e));
  assert.deepEqual(errs, []);
  await tab.screenshot(path.join(SHOTS, 'minesweeper-pk.png'));
  await tab.close();

  const records = await page(browser, BASE + '/records/?game=minesweeper', { waitMs: 1200 });
  const gate = await records.evaluate(`(function(){
    return { visible: !document.getElementById('rc-gate').hidden,
      content: !document.getElementById('rc-content').hidden };
  })()`);
  assert.equal(gate.visible, true, '未登录时战绩榜应显示登录门');
  assert.equal(gate.content, false, '未登录时不应展示榜单数据');
  const rerrs = records.errors.filter((e) => /异常|Uncaught|TypeError|ReferenceError/.test(e));
  assert.deepEqual(rerrs, []);
  await records.screenshot(path.join(SHOTS, 'records-gate.png'));
  await records.close();
  console.log('minesweeper.test: ok');
} finally {
  await browser.close();
}
