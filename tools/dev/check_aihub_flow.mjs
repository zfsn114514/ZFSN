/* AI Hub 交互回归：地址保存/刷新恢复、侧栏、SSE 流式渲染（mock 后端）
 * 用法：node tools/dev/check_aihub_flow.mjs [port]   （先启动 serve.cjs） */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const BASE = "http://127.0.0.1:" + PORT;
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log((pass ? "✔ " : "✘ ") + name + (detail ? "  — " + detail : ""));
}

const browser = await launch({ port: 9335, url: "about:blank" });

/* ── 1. 保存地址：不应触发表单默认提交（页面导航） ── */
const tab = await page(browser, BASE + "/ai/", { waitMs: 1600 });
const navBefore = await tab.evaluate("location.href");

await tab.evaluate(`(function(){
  window.__fetchLog = [];
  var realFetch = window.fetch;
  window.fetch = function(url, opts){
    window.__fetchLog.push(String(url));
    return Promise.resolve(new Response(JSON.stringify({ok:true}), {status:200, headers:{'content-type':'application/json'}}));
  };
  document.getElementById('server-url').value = 'http://127.0.0.1:' + ${PORT};
  document.getElementById('save-server').click();
})()`);
await new Promise((r) => setTimeout(r, 600));

const afterSave = await tab.evaluate(`({
  href: location.href,
  stored: localStorage.getItem('zfsn_ai_endpoint'),
  configured: window.ZFSNAIHubAPI.configured(),
  toast: document.getElementById('toast').textContent,
  toastHidden: document.getElementById('toast').hidden
})`);
check("保存地址不触发页面跳转", afterSave.href === navBefore, afterSave.href);
check("地址写入 localStorage", afterSave.stored === "http://127.0.0.1:" + PORT, String(afterSave.stored));
check("API.configured() 为 true", afterSave.configured === true);
check("出现保存提示", afterSave.toastHidden === false && /已保存/.test(afterSave.toast), afterSave.toast);

/* ── 2. 刷新后自动恢复地址 ── */
await tab.call("Page.reload", {});
await new Promise((r) => setTimeout(r, 1800));
const afterReload = await tab.evaluate(`({
  configured: window.ZFSNAIHubAPI.configured(),
  baseUrl: window.ZFSNAIHubAPI.baseUrl,
  inputValue: document.getElementById('server-url').value
})`);
check("刷新后自动恢复服务地址", afterReload.configured === true && afterReload.baseUrl === "http://127.0.0.1:" + PORT, afterReload.baseUrl);
check("表单回填地址", afterReload.inputValue === "http://127.0.0.1:" + PORT, afterReload.inputValue);

/* ── 3. 侧栏 / skip-link（此前 hub.js 崩溃导致绑定全部失效） ── */
await tab.evaluate("document.getElementById('sidebar-open').click()");
await new Promise((r) => setTimeout(r, 300));
const sidebarOpen = await tab.evaluate(`({
  open: document.getElementById('sidebar').classList.contains('is-open'),
  expanded: document.getElementById('sidebar-open').getAttribute('aria-expanded'),
  scrimHidden: document.getElementById('sidebar-scrim').hidden
})`);
check("侧栏可打开", sidebarOpen.open === true && sidebarOpen.expanded === "true" && sidebarOpen.scrimHidden === false, JSON.stringify(sidebarOpen));

await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
await new Promise((r) => setTimeout(r, 300));
const sidebarClosed = await tab.evaluate("!document.getElementById('sidebar').classList.contains('is-open')");
check("Esc 可关闭侧栏", sidebarClosed === true);

const skipLink = await tab.evaluate(`(function(){
  var el = document.querySelector('.skip-link');
  var st = getComputedStyle(el);
  return { transform: st.transform, position: st.position, inViewport: el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < 0 };
})()`);
check("skip-link 默认不可见", skipLink.transform !== "none", JSON.stringify(skipLink));

/* ── 4. SSE 流式渲染（mock 后端，验证 event: token → delta 映射） ── */
await tab.evaluate(`(function(){
  var personas = { personas: [{ id: 'p1', name: '测试人格', model: 'm' }] };
  var conv = { id: 'c1', persona_id: 'p1', title: '新会话' };
  function sseResponse(chunks){
    var stream = new ReadableStream({
      start: function(c){
        var enc = new TextEncoder();
        chunks.forEach(function(c2){ c.enqueue(enc.encode(c2)); });
        c.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  window.__sseSeen = 0;
  window.fetch = function(url, opts){
    var u = String(url), method = (opts && opts.method) || 'GET';
    if (u.indexOf('/health') >= 0) return Promise.resolve(new Response('{"ok":true}', {status:200}));
    if (u.indexOf('/api/session') >= 0) return Promise.resolve(new Response('{"ok":true,"authenticated":true,"user":{"id":"u1","name":"测试用户","role":"user"}}', {status:200}));
    if (u.indexOf('/api/personas') >= 0) return Promise.resolve(new Response(JSON.stringify(personas), {status:200}));
    if (u.indexOf('/api/conversations/c1/messages') >= 0 && method === 'POST') {
      window.__sseSeen++;
      return Promise.resolve(sseResponse([
        'event: token\\ndata: {"content":"你好，"}\\n\\n',
        'event: token\\ndata: {"content":"这是"}\\n\\n',
        'event: token\\ndata: {"content":"流式回复"}\\n\\n',
        'event: done\\ndata: {"ok":true}\\n\\n'
      ]));
    }
    if (u.indexOf('/api/conversations/c1/messages') >= 0) return Promise.resolve(new Response('{"messages":[]}', {status:200}));
    if (u.indexOf('/api/conversations') >= 0 && method === 'POST') return Promise.resolve(new Response(JSON.stringify({conversation:conv}), {status:201}));
    if (u.indexOf('/api/conversations') >= 0) return Promise.resolve(new Response('{"conversations":[]}', {status:200}));
    return Promise.resolve(new Response('{"ok":true}', {status:200}));
  };
  document.getElementById('server-url').value = 'http://127.0.0.1:' + ${PORT};
  document.getElementById('save-server').click();
})()`);
await new Promise((r) => setTimeout(r, 900));

const loaded = await tab.evaluate(`({
  personaCount: document.querySelectorAll('#persona-list .side-entry').length,
  online: document.getElementById('service-label').textContent,
  newChatDisabled: document.getElementById('new-chat').disabled
})`);
check("人格列表加载", loaded.personaCount === 1, JSON.stringify(loaded));

await tab.evaluate("document.querySelector('#persona-list .side-entry').click()");
await new Promise((r) => setTimeout(r, 300));
await tab.evaluate("document.getElementById('new-chat').click()");
await new Promise((r) => setTimeout(r, 600));
const afterCreate = await tab.evaluate(`({
  welcomeHidden: document.getElementById('welcome').hidden,
  messagesHidden: document.getElementById('messages').hidden,
  inputDisabled: document.getElementById('message-input').disabled,
  personaChip: document.getElementById('persona-chip').textContent
})`);
check("新建会话后进入会话视图", afterCreate.welcomeHidden === true && afterCreate.messagesHidden === false, JSON.stringify(afterCreate));
check("输入框可用", afterCreate.inputDisabled === false);
check("人格指示可见", /测试人格/.test(afterCreate.personaChip), afterCreate.personaChip);

await tab.evaluate(`(function(){
  var input = document.getElementById('message-input');
  input.value = '你好';
  input.dispatchEvent(new Event('input', {bubbles:true}));
  document.getElementById('send-button').click();
})()`);
await new Promise((r) => setTimeout(r, 900));

const afterSend = await tab.evaluate(`(function(){
  var items = document.querySelectorAll('#messages .message');
  var last = items[items.length-1];
  return {
    total: items.length,
    lastRole: last ? last.className : '',
    lastText: last ? last.querySelector('.message-body').textContent : '',
    sseSeen: window.__sseSeen,
    stopHidden: document.getElementById('stop-button').hidden,
    errorHidden: document.getElementById('inline-error').hidden,
    errorText: document.getElementById('inline-error').textContent
  };
})()`);
check("发送后出现用户+AI 两条消息", afterSend.total === 2, String(afterSend.total));
check("AI 流式内容渲染成功", afterSend.lastRole.indexOf("assistant") >= 0 && afterSend.lastText === "你好，这是流式回复", JSON.stringify({ text: afterSend.lastText }));
check("生成结束后停止按钮隐藏", afterSend.stopHidden === true);
check("无残留错误提示", afterSend.errorHidden === true, afterSend.errorText);

/* ── 5. 列表渲染（markdown） ── */
const listRender = await tab.evaluate(`(function(){
  var box = document.createElement('div');
  document.body.appendChild(box);
  window.__mdProbe = box;
  return true;
})()`);
// 直接调用不可见，改用发送一条含列表的 mock 回复验证
await tab.evaluate(`(function(){
  window.fetch = function(url, opts){
    var u = String(url), method = (opts && opts.method) || 'GET';
    if (u.indexOf('/api/conversations/c1/messages') >= 0 && method === 'POST') {
      var stream = new ReadableStream({ start: function(c){
        var enc = new TextEncoder();
        c.enqueue(enc.encode('event: token\\ndata: ' + JSON.stringify({content:'要点：\\n- 第一条\\n- 第二条\\n\\n1. 甲\\n2. 乙'}) + '\\n\\n'));
        c.enqueue(enc.encode('event: done\\ndata: {"ok":true}\\n\\n'));
        c.close();
      }});
      return Promise.resolve(new Response(stream, {status:200, headers:{'content-type':'text/event-stream'}}));
    }
    return Promise.resolve(new Response('{"ok":true}', {status:200}));
  };
  document.getElementById('message-input').value = '给我列表';
  document.getElementById('message-input').dispatchEvent(new Event('input', {bubbles:true}));
  document.getElementById('send-button').click();
})()`);
await new Promise((r) => setTimeout(r, 700));
const listCheck = await tab.evaluate(`(function(){
  var items = document.querySelectorAll('#messages .message.assistant .message-body');
  var last = items[items.length-1];
  return { ul: last.querySelectorAll('ul li').length, ol: last.querySelectorAll('ol li').length, text: last.textContent };
})()`);
check("markdown 无序列表渲染", listCheck.ul === 2, String(listCheck.ul));
check("markdown 有序列表渲染", listCheck.ol === 2, String(listCheck.ol));

console.log("\n结果：" + results.filter(r => r.pass).length + "/" + results.length + " 通过");
await tab.close();
await browser.close();
process.exit(results.every(r => r.pass) ? 0 : 1);
