/* ══════════════════════════════════════════════════════════════
 *  樱花甜心主题 —— 真实浏览器复验
 *
 *  覆盖：
 *   1) 访客风格面板里能选到「樱花甜心」，选完落地 data-theme / data-block-skin；
 *   2) sakura 需要 block 骨架 + sakura.css 覆盖层，四份样式表按序全部激活；
 *   3) sakura 不写方块贴图内联变量、不画金块 Logo、不挂 MC 版权行；
 *   4) sakura ↔ blockcraft 互切没有残留（贴图内联变量 / 皮肤标记 / 子页面材质）；
 *   5) 切到非方块主题时 data-block-skin 被清空，方块引擎卸载；
 *   6) 首页在 1366×768 下不需要滚动就能看到全部节点。
 *
 *  前置：本地预览已启动（默认 http://127.0.0.1:8803）。
 *  运行：node --no-warnings tests/sakura-theme.cdp.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import { launch, page } from "../tools/dev/cdp.mjs";

const BASE = process.env.SAKURA_TEST_BASE || "http://127.0.0.1:8803";
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); console.log("  ✔ " + name); pass++; }
  catch (e) { console.error("  ✘ " + name + "\n    " + (e && e.message || e)); fail++; }
}

function snapshot(tab) {
  return tab.evaluate(`(function(){
    var root=document.documentElement;
    var tex=[];
    for(var i=0;i<root.style.length;i++){
      var p=root.style[i];
      if(p.indexOf('--mc-tex-')===0)tex.push(p);
    }
    var links=Array.prototype.filter.call(document.querySelectorAll('link[data-zfs-theme]'),function(l){
      return (l.media||'all')==='all';
    }).map(function(l){return l.getAttribute('href').split('/').pop().replace(/\\.[0-9a-f]{8}\\./,'.');});
    var name=document.querySelector('#page-home .name');
    var world=document.querySelector('.mc-world');
    var card=document.querySelector('#page-home .links a');
    var ns=document.querySelectorAll('#page-home .links a');
    return {
      theme:root.dataset.theme||'',
      block:root.dataset.blockTheme||'',
      skin:root.dataset.blockSkin||'',
      textures:tex,
      links:links,
      logo:!!document.querySelector('#page-home .name canvas.mc-logo'),
      legal:!!document.querySelector('footer .mc-legal'),
      engineOn:!!(window.ZFSNBlockTheme&&window.ZFSNBlockTheme.isOn()),
      wallpaper:world?getComputedStyle(world).backgroundImage:'',
      nameFont:name?getComputedStyle(name).fontFamily:'',
      cardRadius:card?getComputedStyle(card).borderTopLeftRadius:'',
      inner:window.innerHeight,
      lastNode:ns.length?Math.round(ns[ns.length-1].getBoundingClientRect().bottom):null
    };
  })()`);
}

async function choose(tab, theme) {
  await tab.evaluate(`(function(){
    document.getElementById('visitor-theme-toggle').click();
    var b=document.querySelector('#visitor-theme-panel .vt-option[data-theme=${JSON.stringify(theme)}]');
    if(!b)throw new Error('面板里没有 '+${JSON.stringify(theme)});
    b.click();
  })()`);
  await wait(1600);
}

console.log("\n樱花甜心主题复验（" + BASE + "）\n");
const browser = await launch({ port: 9460 + Math.floor(Math.random() * 120) });
const tab = await page(browser, BASE + "/", { waitMs: 2500 });
await tab.call("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
await wait(1200);

let snap;

await step("访客风格面板里有「樱花甜心」，选中后皮肤标记落地", async () => {
  await choose(tab, "sakura");
  snap = await snapshot(tab);
  assert.equal(snap.theme, "sakura");
  assert.equal(snap.skin, "sakura");
  assert.equal(snap.block, "on");
});

await step("四份样式表按序激活：tokens → components → world → sakura", async () => {
  assert.deepEqual(snap.links, ["tokens.css", "components.css", "world.css", "sakura.css"]);
});

await step("壁纸换成樱花插画，站名用圆润字体、节点卡是圆角", async () => {
  assert.match(snap.wallpaper, /sakura-world/, "壁纸仍是方块世界背景：" + snap.wallpaper);
  assert.match(snap.nameFont, /Quicksand|Arial Rounded/i);
  assert.ok(parseFloat(snap.cardRadius) >= 10, "节点卡圆角=" + snap.cardRadius);
});

await step("sakura 不画金块 Logo、不挂 Minecraft 版权行、不写方块贴图变量", async () => {
  assert.equal(snap.logo, false);
  assert.equal(snap.legal, false);
  assert.deepEqual(snap.textures, []);
});

await step("1366×768 首屏能看到最后一个节点，无需滚动", async () => {
  assert.ok(snap.lastNode !== null, "没有节点");
  assert.ok(snap.lastNode <= snap.inner, "最后一个节点底部 " + snap.lastNode + " 超出视口 " + snap.inner);
});

await step("切到方块世界：恢复金块 Logo / 版权行 / 方块贴图", async () => {
  await choose(tab, "blockcraft");
  const s = await snapshot(tab);
  assert.equal(s.skin, "blockcraft");
  assert.equal(s.logo, true);
  assert.equal(s.legal, true);
  assert.ok(s.textures.length > 0, "方块贴图内联变量没有写回");
  assert.ok(!s.links.some((h) => h === "sakura.css"), "sakura.css 没有失活");
});

await step("再切回樱花甜心：方块贴图内联变量被清干净", async () => {
  await choose(tab, "sakura");
  const s = await snapshot(tab);
  assert.equal(s.skin, "sakura");
  assert.equal(s.logo, false);
  assert.deepEqual(s.textures, [], "残留贴图：" + s.textures.join(","));
});

await step("切到星空银河：方块引擎停用，皮肤标记清空", async () => {
  await choose(tab, "galaxy");
  const s = await snapshot(tab);
  assert.equal(s.theme, "galaxy");
  assert.equal(s.skin, "");
  assert.equal(s.block, "");
  assert.equal(s.engineOn, false);
});

await step("作品页在 sakura 下不继承方块木牌材质", async () => {
  await choose(tab, "sakura");
  await tab.call("Page.navigate", { url: BASE + "/#works" });
  await wait(2200);
  const r = await tab.evaluate(`(function(){
    var t=document.querySelector('#page-works .phead h2');
    var f=document.querySelector('#page-works .gfilter');
    return {
      title:t?getComputedStyle(t).backgroundImage:'MISSING',
      titleBorder:t?getComputedStyle(t).borderTopWidth:'',
      filterBg:f?getComputedStyle(f).backgroundColor:'MISSING',
      filterRadius:f?getComputedStyle(f).borderTopLeftRadius:''
    };
  })()`);
  assert.notEqual(r.title, "MISSING", "没找到作品页标题");
  assert.ok(!/url\(/.test(r.title), "作品页标题仍是木牌贴图：" + r.title);
  assert.equal(r.titleBorder, "0px");
  assert.notEqual(r.filterBg, "MISSING", "没找到筛选条");
  assert.ok(parseFloat(r.filterRadius) >= 10, "筛选条仍是方块直角：" + r.filterRadius);
});

await tab.close();
browser.close();
console.log("\n通过 " + pass + " 项，失败 " + fail + " 项\n");
process.exit(fail ? 1 : 0);