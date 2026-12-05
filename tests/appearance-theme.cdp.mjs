/* ══════════════════════════════════════════════════════════════
 *  前台风格切换 —— 真实浏览器复验
 *
 *  复现并验证：
 *   1) 通过访客「切换风格」面板选主题，data-theme 与主题 CSS 是否稳定生效；
 *   2) 切换后等待站点设置接口返回，主题是否会被回弹成默认；
 *   3) 连续切换多个主题时最终主题是否正确。
 *
 *  前置：本地 Worker 预览已启动（默认 http://127.0.0.1:8911）。
 *  运行：node --no-warnings tests/appearance-theme.cdp.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, page } from "../tools/dev/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.THEME_TEST_BASE || "http://127.0.0.1:8911";

function wait(ms) { return new Promise((r) => { setTimeout(r, ms); }); }

let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.stack || e)); fail++; }
}

function snapshot(tab) {
  return tab.evaluate(`(function(){
    var cs = getComputedStyle(document.body);
    var links = Array.prototype.map.call(document.querySelectorAll('link[data-zfs-theme]'), function(l){
      return l.dataset.zfsTheme + '=' + (l.media || 'all');
    });
    return {
      theme: document.documentElement.dataset.theme || "",
      bg: document.documentElement.style.getPropertyValue('--bg'),
      bodyBg: cs.backgroundColor,
      links: links,
      active: Array.prototype.filter.call(document.querySelectorAll('link[data-zfs-theme]'), function(l){
        return (l.media || 'all') === 'all';
      }).map(function(l){ return l.dataset.zfsTheme; }),
      pref: localStorage.getItem('zfsn_visitor_theme_v1') || '',
      assetMeta: (document.querySelector('meta[name=theme-assets]') || {}).content || ''
    };
  })()`);
}

console.log("\n前台风格切换复验（" + BASE + "）\n");
const browser = await launch({ port: 9400 + Math.floor(Math.random() * 200) });

try {
  const tab = await page(browser, BASE + "/", { waitMs: 2600 });

  await step("首屏正确落地站点默认主题", async function () {
    const s = await snapshot(tab);
    assert.ok(s.theme, "data-theme 为空");
    assert.ok(s.assetMeta.indexOf("cyberpunk.css") > 0, "theme-assets 清单没被正确解析：" + s.assetMeta);
    console.log("    初始 theme=" + s.theme + " links=" + JSON.stringify(s.links));
  });

  await step("选择“2077 游戏主菜单”后 1.2 秒仍是该主题", async function () {
    await tab.evaluate(`window.ZFSNAppearance.chooseTheme('nightcity')`);
    await wait(400);
    const early = await snapshot(tab);
    await wait(1200);
    const late = await snapshot(tab);
    console.log("    400ms: theme=" + early.theme + " links=" + JSON.stringify(early.links));
    console.log("    1600ms: theme=" + late.theme + " links=" + JSON.stringify(late.links));
    assert.equal(early.theme, "nightcity", "点击后没有立即切到 nightcity");
    assert.equal(late.theme, "nightcity", "主题被回弹成 " + late.theme);
    assert.deepEqual(late.active, ["nightcity"], "生效中的主题样式表应为 nightcity，实际：" + JSON.stringify(late.active));
  });

  await step("切到“深潜协议”，旧主题样式表失活", async function () {
    await tab.evaluate(`window.ZFSNAppearance.chooseTheme('deepdive')`);
    await wait(900);
    const s = await snapshot(tab);
    console.log("    theme=" + s.theme + " links=" + JSON.stringify(s.links));
    assert.equal(s.theme, "deepdive");
    assert.deepEqual(s.active, ["deepdive"], "应只有 deepdive 生效，实际：" + JSON.stringify(s.active));
  });

  await step("切回已缓存主题仍然生效", async function () {
    await tab.evaluate(`window.ZFSNAppearance.chooseTheme('nightcity')`);
    await wait(700);
    const s = await snapshot(tab);
    console.log("    theme=" + s.theme + " links=" + JSON.stringify(s.links));
    assert.equal(s.theme, "nightcity");
    assert.deepEqual(s.active, ["nightcity"], "缓存主题回到 nightcity 未生效：" + JSON.stringify(s.active));
  });

  await step("点击访客面板按钮（真实 UI 路径）切到经典主题", async function () {
    await tab.evaluate(`(function(){
      var t = document.getElementById('visitor-theme-toggle');
      if (t) t.click();
    })()`);
    await wait(250);
    const opened = await tab.evaluate(`!!document.querySelector('#visitor-theme-panel[open]')`);
    assert.ok(opened, "风格面板没有打开");
    await tab.evaluate(`(function(){
      var b = document.querySelector('.vt-option[data-theme="classic"]');
      if (b) b.click();
    })()`);
    await wait(700);
    const s = await snapshot(tab);
    console.log("    theme=" + s.theme + " links=" + JSON.stringify(s.links));
    assert.equal(s.theme, "classic");
    assert.deepEqual(s.active, [], "经典主题不应有其他主题样式表生效：" + JSON.stringify(s.active));
  });

  await step("四份主题样式表都能 200 加载，且无脚本异常", async function () {
    const r = await tab.evaluate(`(function(){
      var bad = performance.getEntriesByType('resource')
        .filter(function(e){ return /cyberpunk|nightcity|deepdive|eldenring/.test(e.name) && e.initiatorType === 'link'; })
        .map(function(e){ return e.name + ':' + (e.responseStatus || '?'); });
      return bad;
    })()`);
    console.log("    主题资源：" + JSON.stringify(r));
    assert.ok(r.length >= 3, "主题样式表没有真正请求：" + JSON.stringify(r));
    r.forEach(function (item) {
      assert.ok(/:200$/.test(item), "主题样式表加载失败：" + item);
    });
    const jsErrors = tab.errors.filter(function (e) { return /JS 异常|Uncaught|TypeError|ReferenceError/.test(e); });
    assert.deepEqual(jsErrors, []);
  });

  await tab.close();

  /* ── 后台「实时预览」通道：/?appearance-preview=1 接收 postMessage ── */
  const preview = await page(browser, BASE + "/?appearance-preview=1", { waitMs: 2400 });

  await step("预览页收到后台消息后应用对应主题", async function () {
    await preview.evaluate(`(function(){
      window.postMessage({ type: 'zfsn:appearance-preview', settings: {
        theme: 'eldenring', accent: '#d8b46a', background: '#0a0805', motion: true,
        logoSize: 470, avatarSize: 200, backgroundImage: '', siteAvatar: '',
        danmaku: true, visitorThemeSwitcher: true,
        effects: { particles: true, trail: true, glow: true },
        menu: { home: '首页', works: '作品', bili: 'B站', steam: '游戏', guest: '留言' }
      } }, '*');
    })()`);
    await wait(900);
    const s = await snapshot(preview);
    console.log("    预览 theme=" + s.theme + " links=" + JSON.stringify(s.links));
    assert.equal(s.theme, "eldenring", "预览没有切到 eldenring");
    assert.deepEqual(s.active, ["eldenring"], "预览页生效主题不对：" + JSON.stringify(s.active));
  });

  await step("预览页再次接收新主题时切换正确", async function () {
    await preview.evaluate(`(function(){
      window.postMessage({ type: 'zfsn:appearance-preview', settings: {
        theme: 'cyberpunk', accent: '#f3e600', background: '#080c12', motion: true,
        logoSize: 470, avatarSize: 200, backgroundImage: '', siteAvatar: '',
        danmaku: true, visitorThemeSwitcher: true,
        effects: { particles: true, trail: true, glow: true },
        menu: { home: '首页', works: '作品', bili: 'B站', steam: '游戏', guest: '留言' }
      } }, '*');
    })()`);
    await wait(900);
    const s = await snapshot(preview);
    console.log("    预览 theme=" + s.theme + " links=" + JSON.stringify(s.links));
    assert.equal(s.theme, "cyberpunk");
    assert.deepEqual(s.active, ["cyberpunk"]);
  });

  await preview.close();
} finally {
  await browser.close();
}

console.log("\n通过 " + pass + " 项，失败 " + fail + " 项\n");
if (fail) process.exitCode = 1;
