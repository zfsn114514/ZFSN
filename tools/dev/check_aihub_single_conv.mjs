/* AI Hub 单会话模型回归：一个人格 = 一条固定对话
 * 用法：node tools/dev/check_aihub_single_conv.mjs [port]（先 node tools/dev/serve.cjs <port>） */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8913);
const BASE = "http://127.0.0.1:" + PORT;
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail === undefined ? "" : "  — " + detail));
}

/* 页面加载前注入 mock：走新版 hub-config + 各接口，boot 时就能连上 */
const MOCK_SRC = `window.__mockReady = true; try { __mockReady(); } catch (_) {}
(function(){
  var BASE = '${BASE}';
  window.__deleted = []; window.__created = []; window.__messages = []; window.__uploads = [];
  window.confirm = function(){ return true; };
  var personas = { personas: [
    { id: 'p1', name: '人格一', model: 'm1' },
    { id: 'p2', name: '人格二', model: 'm2' },
    { id: 'p3', name: '人格三', model: 'm3' }
  ]};
  var convs = [
    { id: 'c1', persona_id: 'p1', title: '旧会话A', created_at: 1, updated_at: 100 },
    { id: 'c1b', persona_id: 'p1', title: '旧会话B', created_at: 2, updated_at: 50 },
    { id: 'c2', persona_id: 'p2', title: '旧会话C', created_at: 3, updated_at: 200 },
    { id: 'c3', persona_id: 'p3', title: '旧会话D', created_at: 4, updated_at: 300 }
  ];
  var msg = { c1: [{ id: 'a1', role: 'assistant', content: '人格一的历史' }],
              c2: [{ id: 'a2', role: 'assistant', content: '人格二的历史' }],
              c3: [{ id: 'a3', role: 'assistant', content: '人格三的历史' }] };
  function json(o, code){ return Promise.resolve(new Response(JSON.stringify(o), { status: code || 200, headers: { 'content-type': 'application/json' } })); }
  window.__origFetch = window.fetch;
  window.__fetchDescriptor = Object.getOwnPropertyDescriptor(window, 'fetch') ? 'own' : 'proto';
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    writable: true,
    value: function(url, opts){
    window.__fetchUrl = String(url);
    window.__fetchCount = (window.__fetchCount || 0) + 1;
    var u = String(url).replace('/api/ai/gw', ''), method = ((opts && opts.method) || 'GET').toUpperCase();
    if (u.indexOf('/api/ai/gw/auth/exchange') >= 0 || u.indexOf('/auth/exchange') >= 0) return json({ ok: true, user: { id: 'u1', name: '测试', role: 'user' } });
    if (u.indexOf('/api/voice/me') >= 0) return json({ ok: true, user: { id: 'u1', name: '测试', username: 'test', role: 'user' } });
    if (u.indexOf('/api/voice/ai-assertion') >= 0) return json({ assertion: 'mock.assertion.token' });
    if (u.indexOf('/api/ai/hub-config') >= 0) return json({ ok: true, hubUrl: BASE, provider: 'ollama', configured: true });
    if (u.indexOf('/api/ai/') >= 0) return json({ ok: true, hubUrl: BASE, provider: 'ollama', configured: true });
    if (u.indexOf('/api/files') >= 0 && method === 'POST') { window.__uploads.push({ name: 'mock.png' }); return json({ ok: true, file: { id: 'file-' + (window.__uploads.length), name: 'mock.png', mime: 'image/png', size: 1234 } }); }
    if (u.indexOf('/health') >= 0) return json({ ok: true, service: 'zfsn-local-ai', provider: 'ollama', configured: true });
    if (u.indexOf('/api/system/status') >= 0) return json({ provider: 'ollama', llmModel: 'm1', vlmModel: 'mv' });
    if (u.indexOf('/api/session') >= 0) return json({ ok: true, authenticated: true, user: { id: 'u1', name: '测试', role: 'user' } });
    if (u.indexOf('/api/personas') >= 0) return json(personas);
    var seg = (u.split('/api/conversations/')[1] || '').split('?')[0];
    var bits = seg ? seg.split('/') : [];
    if (bits.length === 1 && method === 'DELETE') { window.__deleted.push(bits[0]); convs = convs.filter(function(c){ return c.id !== bits[0]; }); return json({ ok: true }); }
    if (bits.length === 2 && bits[1] === 'messages') {
      if (method === 'POST') {
        window.__messages.push(JSON.parse(opts && opts.body || '{}'));
        const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('event: end\ndata: {"type":"end"}\n\n')); controller.close(); } });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return json({ messages: msg[bits[0]] || [] });
    }
    if (u.indexOf('/api/conversations/') >= 0 && method === 'GET') {
      var convId = seg;
      return json({ conversation: convs.filter(function(c){return c.id===convId;})[0] || null });
    }
    if (u.indexOf('/api/conversations') >= 0 && method === 'POST') {
      var body = JSON.parse((opts && opts.body) || '{}');
      var pid = body.persona_id || 'p1';
      var has = convs.filter(function(c){ return c.persona_id === pid; })[0];
      if (has) return json({ conversation: has, existing: true });
      var fresh = { id: 'new' + (convs.length + 1) + pid, persona_id: pid, title: '新会话' };
      convs.push(fresh); msg[fresh.id] = []; window.__created.push(fresh.id);
      return json({ conversation: fresh }, 201);
    }
    if (u.indexOf('/api/conversations') >= 0) return json({ conversations: convs });
    return json({ ok: true });
    }
  });
})();`;

const browser = await launch({ port: 9353, url: "about:blank" });
const tab = await page(browser, "about:blank", { waitMs: 200 });
await tab.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await tab.call("Page.navigate", { url: "about:blank" });
await tab.call("Runtime.addBinding", { name: "__mockReady" });
await tab.call("Runtime.evaluate", { expression: "window.__manualFetch = typeof window.fetch" });
await tab.call("Page.addScriptToEvaluateOnNewDocument", { source: MOCK_SRC });
await tab.call("Page.navigate", { url: BASE + "/ai/" });
for (let i = 0; i < 60; i++) {
  const stateText = await tab.evaluate("(document.getElementById('persona-state')||{}).textContent || ''");
  const n = await tab.evaluate("document.querySelectorAll('#persona-list .side-entry').length");
  if (n > 0 || /加载失败/.test(stateText)) break;
  await new Promise((r) => setTimeout(r, 250));
}
await new Promise((r) => setTimeout(r, 800));

/* 1. 打开页面自动落到第一个人格的对话 */
const auto = await tab.evaluate(`JSON.stringify({
  welcomeHidden: !!(document.getElementById('welcome')||{}).hidden,
  firstMsg: (document.querySelector('#messages .message-body') || {}).textContent || '',
  deleted: (window.__deleted || []).slice(),
  historyVisible: (function(){ var list=document.querySelector('#conversation-list'); var section=list&&list.closest?list.closest('.side-section'):null; return section? !section.hidden : false; })(),
  personaCount: document.querySelectorAll('#persona-list .side-entry').length
})`);
const autoObj = JSON.parse(auto);
const bodyText = await tab.evaluate("document.body.innerText");
const mockReady = await tab.evaluate("!!window.__mockReady");
const fetchUrl = await tab.evaluate("(window.__fetchUrl || '') + ' count=' + (window.__fetchCount || 0) + ' desc=' + (window.__fetchDescriptor || '') + ' fetchType=' + (typeof window.fetch)");
console.log("DEBUG_BODY=" + bodyText.slice(0, 500));
console.log("DEBUG_MOCK=" + mockReady);
console.log("DEBUG_FETCH=" + fetchUrl);
check("打开即进入第一个人格的对话", autoObj.welcomeHidden === true && /人格一的历史/.test(autoObj.firstMsg) && autoObj.personaCount === 3, auto);
check("同人格多余会话被清理掉", autoObj.deleted.indexOf('c1b') >= 0, JSON.stringify(autoObj.deleted));
check("左侧会话历史区已隐藏", autoObj.historyVisible === false, String(autoObj.historyVisible));

/* 2. 点第二个人格 → 切到它自己的对话 */
await tab.evaluate("document.querySelectorAll('#persona-list .side-entry')[1].click()");
await new Promise((r) => setTimeout(r, 600));
const second = await tab.evaluate(`JSON.stringify({
  firstMsg: (document.querySelector('#messages .message-body') || {}).textContent || '',
  chip: document.getElementById('persona-chip').textContent
})`);
check("切换人格进入该人格的历史", /人格二的历史/.test(JSON.parse(second).firstMsg), second);

/* 3. 同一人格再点一次不会多建会话 */
await tab.evaluate("document.querySelectorAll('#persona-list .side-entry')[1].click()");
await new Promise((r) => setTimeout(r, 600));
const again = await tab.evaluate("JSON.stringify({ created: (window.__created||[]).length })");
check("重复点同一人格不会新增会话", JSON.parse(again).created === 0, again);

/* 4. 图片草稿提交后立即清空，再次回车不会重复带上同一张图 */
await tab.evaluate(`(function(){ var f = new File([new Uint8Array([137,80,78,71])], 'mock.png', {type:'image/png'}); window.__testFile = f; var dt = new DataTransfer(); dt.items.add(f); document.getElementById('file-input').files = dt.files; document.getElementById('file-input').dispatchEvent(new Event('change', { bubbles: true })); })()`);
await new Promise((r) => setTimeout(r, 300));
await tab.evaluate(`document.getElementById('message-input').value = '这是什么'; document.getElementById('message-input').dispatchEvent(new Event('input', { bubbles: true }));`);
await tab.evaluate(`document.getElementById('send-button').click()`);
await new Promise((r) => setTimeout(r, 500));
const afterFirst = await tab.evaluate(`JSON.stringify({ messages: window.__messages.slice(), uploads: window.__uploads.slice(), files: document.querySelectorAll('#attachment-strip .attachment-chip').length, lastText: (document.querySelectorAll('#messages .message-body')[document.querySelectorAll('#messages .message-body').length - 1]||{}).textContent || '' })`);
let firstObj = JSON.parse(afterFirst);
check("首次发送只提交一条带图消息", firstObj.messages.length === 1 && (firstObj.messages[0].attachments || []).length === 1, afterFirst);
check("提交后附件草稿已清空", firstObj.files === 0, afterFirst);
await tab.evaluate(`document.getElementById('message-input').value = '再问一句'; document.getElementById('message-input').dispatchEvent(new Event('input', { bubbles: true }));`);
await new Promise((r) => setTimeout(r, 200));
await tab.evaluate(`document.getElementById('message-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));`);
await new Promise((r) => setTimeout(r, 500));
const afterSecond = await tab.evaluate(`JSON.stringify({ messages: window.__messages.slice(), uploads: window.__uploads.slice(), files: document.querySelectorAll('#attachment-strip .attachment-chip').length })`);
let secondObj = JSON.parse(afterSecond);
check("生成中再次回车不重复发图片消息", secondObj.messages.length === firstObj.messages.length && secondObj.uploads.length === firstObj.uploads.length, afterSecond);

const failed = results.filter((r) => !r.pass).length;
console.log("\n" + (results.length - failed) + "/" + results.length + " 通过");
process.exit(failed ? 1 : 0);
