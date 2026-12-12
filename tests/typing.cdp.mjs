/* ══════════════════════════════════════════════════════════════
 *  打字练习场 /typing/ —— 真实浏览器复验
 *
 *  验证：初始渲染、正确/错误输入反馈、回删、模式切换、
 *        自定义整段跑到结算、无 JS 异常。
 *
 *  前置：本地 Worker 预览已启动（默认 http://127.0.0.1:8911）。
 *  运行：node --no-warnings tests/typing.cdp.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, page } from '../tools/dev/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.TYPING_TEST_BASE || 'http://127.0.0.1:8911';
const SHOTS = path.join(ROOT, 'tools/dev/_shots');
fs.mkdirSync(SHOTS, { recursive: true });

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); console.log('  ✔ ' + name); pass++; }
  catch (e) { console.error('  ✘ ' + name + '\n    ' + (e && e.stack || e)); fail++; }
}

const READ_CHARS = `(function(){
  return Array.prototype.map.call(document.querySelectorAll('#ty-lines .ch'), function (el) {
    return el.classList.contains('space') ? ' ' : (el.textContent || '');
  });
})()`;

const TYPE = (text) => `(function(){
  var i = document.getElementById('ty-input');
  i.value = ${JSON.stringify(text)};
  i.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

const STAT = `(function(){
  return {
    wpm: (document.getElementById('ty-wpm')||{}).textContent,
    acc: (document.getElementById('ty-acc')||{}).textContent,
    combo: (document.getElementById('ty-combo')||{}).textContent,
    time: (document.getElementById('ty-time')||{}).textContent,
    ok: document.querySelectorAll('#ty-lines .ch.ok').length,
    bad: document.querySelectorAll('#ty-lines .ch.bad').length,
    resultOpen: document.getElementById('ty-result').classList.contains('show'),
    caret: (document.getElementById('ty-caret')||{}).className,
    caretOpacity: Number(getComputedStyle(document.getElementById('ty-caret')).opacity),
    han: document.querySelectorAll('#ty-lines .ty-han').length
  };
})()`;

console.log('\n打字练习场复验（' + BASE + '）\n');
const browser = await launch({ port: 9600 + Math.floor(Math.random() * 200) });

try {
  const tab = await page(browser, BASE + '/typing/', { waitMs: 2400 });

  await step('页面加载完成：打字单元已渲染、默认拼音模式带汉字提示', async function () {
    const s = await tab.evaluate(STAT);
    const units = await tab.evaluate(`document.querySelectorAll('#ty-lines .ty-unit').length`);
    const chars = await tab.evaluate(READ_CHARS);
    console.log('    单元=' + units + ' 汉字提示=' + s.han + ' 字符=' + chars.length);
    assert.ok(units > 20, '词条数量太少：' + units);
    assert.ok(s.han > 0, '拼音模式应显示汉字提示');
    assert.ok(chars.length > 60, '字符数量太少：' + chars.length);
  });

  await step('正确输入前 8 个字符：变绿、光标移动、速度不再为 0', async function () {
    const chars = await tab.evaluate(READ_CHARS);
    const text = chars.slice(0, 8).join('');
    await tab.evaluate(TYPE(text));
    await wait(400);
    const s = await tab.evaluate(STAT);
    console.log('    ' + JSON.stringify(s));
    assert.equal(s.ok, 8, '正确字符数应为 8，实际 ' + s.ok);
    assert.equal(s.bad, 0, '不应有错误字符');
    assert.notEqual(s.wpm, '0', '速度应已开始统计');
    assert.ok(/ready/.test(s.caret), '光标应进入 ready 状态');
    assert.ok(s.caretOpacity > 0.5, '光标应可见，实际 opacity=' + s.caretOpacity);
    assert.ok(Number(s.combo) >= 8, '连击应累计');
  });

  await step('输入错误字符：标红并降低准确率', async function () {
    await tab.evaluate(TYPE('~'));
    await wait(250);
    const s = await tab.evaluate(STAT);
    console.log('    ' + JSON.stringify(s));
    assert.equal(s.bad, 1, '应出现 1 个错误字符');
    assert.ok(parseInt(s.acc, 10) < 100, '准确率应低于 100%');
  });

  await step('Backspace 回删：错误状态被撤销', async function () {
    await tab.evaluate(`(function(){
      var i = document.getElementById('ty-input');
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    })()`);
    await wait(220);
    const s = await tab.evaluate(STAT);
    console.log('    ' + JSON.stringify(s));
    assert.equal(s.bad, 0, '回删后不应残留错误字符');
    assert.equal(s.ok, 8, '回删只撤销最后一个字符');
  });

  await step('切到「中文单句」：汉字字号明显大于旧版，且句内拼音连续', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="zh-sentence"]').click()`);
    await wait(500);
    const info = await tab.evaluate(`(function(){
      var han = document.querySelector('#ty-lines .ty-han');
      var chars = Array.prototype.map.call(document.querySelectorAll('#ty-lines .ch'), function (el) {
        return el.classList.contains('space') ? ' ' : (el.textContent || '');
      }).join('');
      return { fontSize: han ? parseFloat(getComputedStyle(han).fontSize) : 0,
        han: document.querySelectorAll('#ty-lines .ty-han').length,
        chars: chars };
    })()`);
    console.log('    ' + JSON.stringify({ fontSize: info.fontSize, han: info.han, head: info.chars.slice(0, 40) }));
    assert.ok(info.han > 0, '中文单句应显示汉字提示');
    assert.ok(info.fontSize >= 16, '汉字字号应放大到至少 16px，实际 ' + info.fontSize);
    assert.equal(info.chars.slice(0, 10).indexOf(' '), -1, '中文单句句内不应插入空格');
  });

  await step('PK 面板可打开，并提示登录 ZF 语音', async function () {
    await tab.evaluate(`document.getElementById('ty-pk-open').click()`);
    await wait(500);
    const state = await tab.evaluate(`(function(){
      var p = document.getElementById('ty-pk-panel');
      var login = document.getElementById('ty-pk-login');
      return { open: !p.hidden, loginVisible: !login.hidden, status: document.getElementById('ty-pk-status').textContent };
    })()`);
    console.log('    ' + JSON.stringify(state));
    assert.equal(state.open, true, 'PK 面板应打开');
    assert.equal(state.loginVisible, true, '未登录时应显示登录提示');
    await tab.evaluate(`document.getElementById('ty-pk-close').click()`);
  });

  await step('切到「英文单词」：汉字提示消失、内容重建', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="words"]').click()`);
    await wait(500);
    const s = await tab.evaluate(STAT);
    const units = await tab.evaluate(`document.querySelectorAll('#ty-lines .ty-unit').length`);
    console.log('    汉字提示=' + s.han + ' 单元=' + units);
    assert.equal(s.han, 0, '英文模式不应有汉字提示');
    assert.ok(units > 20, '英文模式词条太少：' + units);
    assert.equal(s.ok, 0, '切换模式应重置进度');
  });

  await step('「符号代码」模式可正常渲染与输入', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="symbol"]').click()`);
    await wait(400);
    const chars = await tab.evaluate(READ_CHARS);
    assert.ok(chars.length > 40, '符号模式字符太少');
    await tab.evaluate(TYPE(chars.slice(0, 3).join('')));
    await wait(300);
    const s = await tab.evaluate(STAT);
    assert.equal(s.ok, 3, '符号模式应有 3 个正确字符');
  });

  await step('自定义整段文本跑到结算面板', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="custom"]').click()`);
    await wait(250);
    await tab.evaluate(`document.querySelector('[data-duration="0"]').click()`);
    await wait(250);
    await tab.evaluate(`(function(){
      var t = document.getElementById('ty-custom-text');
      t.value = 'hello world';
      document.getElementById('ty-custom-apply').click();
    })()`);
    await wait(400);
    const chars = await tab.evaluate(READ_CHARS);
    console.log('    目标字符：' + JSON.stringify(chars.join('')));
    assert.equal(chars.join(''), 'hello world', '自定义文本应被拆成单词流');
    await tab.evaluate(TYPE('hello world'));
    await wait(600);
    const s = await tab.evaluate(STAT);
    console.log('    ' + JSON.stringify(s));
    assert.ok(s.resultOpen, '打完后应弹出结算面板');
    const wpm = await tab.evaluate(`document.getElementById('tr-wpm').textContent`);
    assert.ok(Number(wpm) > 0, '结算应显示速度');
    const save = await tab.evaluate(`(function(){
      return { checked: document.getElementById('tr-public').checked,
        rowHidden: document.getElementById('tr-save-row').hidden,
        text: document.getElementById('tr-save-state').textContent };
    })()`);
    assert.equal(save.checked, false, '公开保存应默认关闭');
    assert.equal(save.rowHidden, false, '单人结算应显示保存入口');
  });

  await step('再来一局可重置', async function () {
    await tab.evaluate(`document.getElementById('ty-again').click()`);
    await wait(400);
    const s = await tab.evaluate(STAT);
    assert.equal(s.resultOpen, false, '结算面板应关闭');
    assert.equal(s.ok, 0, '进度应清零');
  });

  await step('背景风格切换：网格生效并记住选择', async function () {
    const before = await tab.evaluate(`document.body.dataset.tyBg`);
    await tab.evaluate(`document.querySelector('[data-bg="grid"]').click()`);
    await wait(260);
    const after = await tab.evaluate(`(function(){
      return { bg: document.body.dataset.tyBg,
        pressed: document.querySelector('[data-bg="grid"]').getAttribute('aria-pressed'),
        saved: JSON.parse(localStorage.getItem('zfsn_typing_pref_v1')||'{}').bg };
    })()`);
    console.log('    ' + before + ' → ' + JSON.stringify(after));
    assert.equal(after.bg, 'grid', '背景应切到网格');
    assert.equal(after.pressed, 'true', '网格按钮应为选中态');
    assert.equal(after.saved, 'grid', '选择应写入本地偏好');
    await tab.evaluate(`document.querySelector('[data-bg="aurora"]').click()`);
    await wait(200);
  });

  await step('字号调节：A+ 放大并写入 --ty-font', async function () {
    const start = await tab.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--ty-font').trim()`);
    await tab.evaluate(`document.getElementById('ty-font-inc').click()`);
    await tab.evaluate(`document.getElementById('ty-font-inc').click()`);
    await wait(600);
    const after = await tab.evaluate(`(function(){
      return { css: getComputedStyle(document.documentElement).getPropertyValue('--ty-font').trim(),
        label: document.getElementById('ty-font-val').textContent,
        size: getComputedStyle(document.getElementById('ty-lines')).fontSize };
    })()`);
    console.log('    ' + start + ' → ' + JSON.stringify(after));
    assert.equal(after.css, '31px', '两次 +2 应到 31px');
    assert.equal(after.label, '31', '数字应同步');
    assert.equal(after.size, '31px', '打字区字号应生效');
    await tab.evaluate(`document.getElementById('ty-font-reset').click()`);
    await wait(600);
    const reset = await tab.evaluate(`JSON.stringify({
      v: getComputedStyle(document.documentElement).getPropertyValue('--ty-font').trim(),
      size: getComputedStyle(document.getElementById('ty-lines')).fontSize })`);
    console.log('    重置后 ' + reset);
    assert.ok(/"v":"27px"/.test(reset), '重置应回到站点默认 27px');
  });

  await step('文章模式：预设文章一键载入并可开始打', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="custom"]').click()`);
    await wait(300);
    const count = await tab.evaluate(`document.querySelectorAll('#ty-articles button').length`);
    assert.ok(count >= 3, '预设文章至少 3 篇，实际 ' + count);
    await tab.evaluate(`document.querySelectorAll('#ty-articles button')[0].click()`);
    await wait(500);
    const chars = await tab.evaluate(READ_CHARS);
    const text = chars.join('');
    console.log('    文章开头：' + JSON.stringify(text.slice(0, 42)));
    assert.ok(text.indexOf('The quick brown fox') === 0, '应载入第一篇预设文章');
    assert.ok(chars.length > 200, '文章字符数偏少：' + chars.length);
  });

  await step('中文输入被拦截：不计入进度并弹提示', async function () {
    await tab.evaluate(`document.querySelector('[data-mode="words"]').click()`);
    await wait(400);
    const beforeOk = await tab.evaluate(`document.querySelectorAll('#ty-lines .ch.ok').length`);
    await tab.evaluate(`(function(){
      var i = document.getElementById('ty-input');
      i.value = '你好世界';
      i.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(400);
    const after = await tab.evaluate(`(function(){
      return { ok: document.querySelectorAll('#ty-lines .ch.ok').length,
        bad: document.querySelectorAll('#ty-lines .ch.bad').length,
        toast: document.getElementById('ty-toast').classList.contains('show'),
        text: document.getElementById('ty-toast').textContent };
    })()`);
    console.log('    ' + JSON.stringify(after));
    assert.equal(after.ok, beforeOk, '中文不应被算作正确字符');
    assert.equal(after.bad, 0, '中文也不应算错，直接忽略');
    assert.ok(after.toast, '应弹出「锁定英文输入」提示');
    assert.ok(/英文/.test(after.text), '提示应说明切英文输入法');
  });

  await step('页面无 JS 异常', async function () {
    const errs = tab.errors.filter((e) => /异常|Uncaught|TypeError|ReferenceError/.test(e));
    assert.deepEqual(errs, []);
  });

  await tab.screenshot(path.join(SHOTS, 'typing.png'));
  await tab.close();
} finally {
  await browser.close();
}

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项\n');
if (fail) process.exitCode = 1;
