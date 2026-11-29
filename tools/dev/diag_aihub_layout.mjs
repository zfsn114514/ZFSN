/* 诊断：主页「四周白边 / 缩放」问题 + AI Hub 前端绑定缺失
 * 用法：node tools/dev/diag_aihub_layout.mjs [port]
 * 需要先启动 tools/dev/serve.cjs。仅开发调试用，不参与部署。 */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const BASE = "http://127.0.0.1:" + PORT;

const browser = await launch({ port: 9333, url: "about:blank" });

try {
  /* ── 主页布局诊断 ── */
  const home = await page(browser, BASE + "/", { waitMs: 2200 });
  const layout = await home.evaluate(`(function(){
    var de = document.documentElement, body = document.body;
    var htmlBg = getComputedStyle(de).backgroundColor;
    return {
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      scrollHeight: de.scrollHeight,
      scrollWidth: de.scrollWidth,
      bodyOffsetHeight: body.offsetHeight,
      bodyScrollHeight: body.scrollHeight,
      htmlBg: htmlBg,
      bodyBg: getComputedStyle(body).backgroundColor,
      bodyHeightStyle: getComputedStyle(body).height,
      clientWidth: de.clientWidth,
      hasHScroll: de.scrollWidth > de.clientWidth,
      bodyGapBottom: de.scrollHeight - body.offsetHeight
    };
  })()`);

  /* 滚到底，再看 body 底边与文档底的间距（>0 即露 html 背景） */
  await home.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)");
  await new Promise((r) => setTimeout(r, 400));
  const atBottom = await home.evaluate(`(function(){
    var de = document.documentElement, body = document.body;
    return {
      scrollY: Math.round(window.scrollY),
      maxScroll: Math.round(de.scrollHeight - window.innerHeight),
      bodyBottomGap: Math.round(de.scrollHeight - (body.offsetTop + body.offsetHeight)),
      htmlBg: getComputedStyle(de).backgroundColor
    };
  })()`);
  await home.screenshot("tools/dev/_diag_home_bottom.png");

  /* 缩放到 175% / 67% 各测一次（浏览器 zoom 通过 Emulation.setPageScaleFactor 不模拟布局，
     这里改用 CSS zoom 检测内容是否被裁） */
  const zoomProbe = await home.evaluate(`(function(){
    document.documentElement.style.zoom = '150%';
    var de = document.documentElement;
    var out = { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth,
                overflowX: getComputedStyle(document.body).overflowX,
                hScroll: de.scrollWidth > de.clientWidth };
    document.documentElement.style.zoom = '';
    return out;
  })()`);

  console.log("=== 主页布局 ===");
  console.log(JSON.stringify(layout, null, 2));
  console.log("=== 滚到底 ===");
  console.log(JSON.stringify(atBottom, null, 2));
  console.log("=== 150% 缩放 ===");
  console.log(JSON.stringify(zoomProbe, null, 2));
  console.log("页面错误:", home.errors.length ? home.errors : "无");
  await home.close();

  /* ── AI Hub 绑定诊断 ── */
  const hub = await page(browser, BASE + "/ai/", { waitMs: 1800 });
  const hubProbe = await hub.evaluate(`(function(){
    var s = document.getElementById('server-form');
    var btnSave = document.getElementById('save-server');
    var btnLogin = document.getElementById('login-button');
    var btnUser = document.getElementById('user-info');
    // 判断元素是否真的绑了事件：通过 getEventListeners 不可用在页面内，
    // 改为模拟点击观察副作用（阻止默认提交由 submit 事件是否 preventDefault 决定）
    var prevented = null;
    var fired = false;
    var test = function(e){ prevented = e.defaultPrevented; fired = true; };
    s.addEventListener('submit', test, { once: true });
    var ev = new Event('submit', { bubbles: true, cancelable: true });
    s.dispatchEvent(ev);
    s.removeEventListener('submit', test);
    return {
      hasServerForm: !!s,
      formDefaultPrevented: prevented,
      saveBtnType: btnSave ? btnSave.type : null,
      saveBtnDisabled: btnSave ? btnSave.disabled : null,
      loginBtnDisabled: btnLogin ? btnLogin.disabled : null,
      userBtnDisabled: btnUser ? btnUser.disabled : null,
      apiConfiguredAtBoot: !!(window.ZFSNAIHubAPI && window.ZFSNAIHubAPI.configured()),
      storedEndpoint: localStorage.getItem('zfsn_ai_endpoint'),
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyGapBottom: Math.round(document.documentElement.scrollHeight - (document.body.offsetTop + document.body.offsetHeight)),
      docScrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight
    };
  })()`);
  console.log("=== AI Hub ===");
  console.log(JSON.stringify(hubProbe, null, 2));
  await hub.screenshot("tools/dev/_diag_aihub.png");
  console.log("AI Hub 错误:", hub.errors.length ? hub.errors : "无");
  await hub.close();
} finally {
  await browser.close();
}
