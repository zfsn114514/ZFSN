/* AI Hub 渲染回归：消息时间 / Markdown 表格 / 链接可点 / 断线自动重连
 * 用法：node tools/dev/check_aihub_render.mjs [port]（先 node tools/dev/serve.cjs <port>） */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8913);
const BASE = "http://127.0.0.1:" + PORT;
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail === undefined ? "" : "  — " + detail));
}

const CONTENT = [
  "## 对比表",
  "项目 | 状态 | 备注",
  "--- | --- | ---",
  "时间显示 | 已加 | 09:30",
  "断线重连 | 已加 | 09:31",
  "",
  "详见 [官方文档](https://example.com/docs)，或直接看 https://example.org/page?id=1 。"
].join("\n");

const TS = 1730000000000; /* 2024-11-27 左右，固定可断言 */

const MOCK_SRC = `(function(){
  var BASE = '${BASE}';
  window.__deleted = []; window.__created = []; window.__messages = [];
  window.confirm = function(){ return true; };
  var personas = { personas: [{ id: 'p1', name: '人格一', model: 'm1' }] };
  var convs = [{ id: 'c1', persona_id: 'p1', title: '会话A', created_at: 1, updated_at: 100 }];
  var CONTENT = ${JSON.stringify(CONTENT)};
  var msg = { c1: [
    { id: 'm1', role: 'user', content: '来张对比表', created_at: ${TS} - 60000 },
    { id: 'm2', role: 'assistant', content: CONTENT, created_at: ${TS} }
  ]};
  function json(o, code){ return Promise.resolve(new Response(JSON.stringify(o), { status: code || 200, headers: { 'content-type': 'application/json' } })); }
  window.__body = {};
  Object.defineProperty(window, 'fetch', {
    configurable: true, writable: true,
    value: function(url, opts){
      var u = String(url).replace('/api/ai/gw', ''), method = ((opts && opts.method) || 'GET').toUpperCase();
      if (u.indexOf('/auth/exchange') >= 0) return json({ ok: true, user: { id: 'u1', name: '测试', role: 'user' } });
      if (u.indexOf('/api/voice/me') >= 0) return json({ ok: true, user: { id: 'u1', name: '测试', username: 'test', role: 'user' } });
      if (u.indexOf('/api/voice/ai-assertion') >= 0) return json({ assertion: 'mock.assertion.token' });
      if (u.indexOf('/api/ai/hub-config') >= 0) return json({ ok: true, hubUrl: BASE, provider: 'ollama', configured: true });
      if (u.indexOf('/api/ai/') >= 0) return json({ ok: true, hubUrl: BASE, provider: 'ollama', configured: true });
      if (u.indexOf('/health') >= 0) return json({ ok: true, service: 'zfsn-local-ai', provider: 'ollama', configured: true });
      if (u.indexOf('/api/system/status') >= 0) return json({ provider: 'ollama', llmModel: 'm1', vlmModel: 'mv' });
      if (u.indexOf('/api/session') >= 0) return json({ ok: true, authenticated: true, user: { id: 'u1', name: '测试', role: 'user' } });
      if (u.indexOf('/api/personas') >= 0) return json(personas);
      if (u.indexOf('/api/images/search') >= 0) return json({ images: [{ id: 'abc123', name: 'cat.png', size: 10, thumbnail: '/api/images/abc123' }] });
      var seg = (u.split('/api/conversations/')[1] || '').split('?')[0];
      var bits = seg ? seg.split('/') : [];
      if (bits.length === 1 && method === 'DELETE') { window.__deleted.push(bits[0]); convs = convs.filter(function(c){ return c.id !== bits[0]; }); return json({ ok: true }); }
      if (bits.length === 2 && bits[1] === 'messages') {
        if (method === 'POST') {
          var body = JSON.parse((opts && opts.body) || '{}'); window.__messages.push(body);
          window.__streamMode = window.__streamMode || 'end';
          var stream;
          if (window.__streamMode === 'drop') {
            /* 模拟断线：先推一段内容，然后异常中断（不给 done） */
            stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: delta\\ndata: {"content":"半句"}\\n\\n')); c.error(new Error('network lost')); } });
          } else if (window.__streamMode === 'recover') {
            /* 断线后 300ms，服务端把完整回复写进历史，前端轮询应能恢复 */
            msg['c1'] = msg['c1'].concat([{ id: 'm3', role: 'assistant', content: '我说完了', created_at: Date.now() }]);
            stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: delta\\ndata: {"content":"半句"}\\n\\n')); c.error(new Error('network lost')); } });
          } else {
            stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: end\\ndata: {"type":"end"}\\n\\n')); c.close(); } });
          }
          return new Promise(function(resolve){ resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })); });
        }
        return json({ messages: msg[bits[0]] || [] });
      }
      if (u.indexOf('/api/conversations') >= 0 && method === 'POST') { var f = { id: 'c9', persona_id: 'p1', title: '新会话' }; convs.push(f); msg['c9'] = []; return json({ conversation: f }, 201); }
      if (u.indexOf('/api/conversations') >= 0) return json({ conversations: convs });
      return json({ ok: true });
    }
  });
})();`;

const browser = await launch({ port: 9354, url: "about:blank" });
const tab = await page(browser, "about:blank", { waitMs: 200 });
await tab.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await tab.call("Page.addScriptToEvaluateOnNewDocument", { source: MOCK_SRC });
await tab.call("Page.navigate", { url: BASE + "/ai/" });
for (let i = 0; i < 60; i++) {
  const n = await tab.evaluate("document.querySelectorAll('#messages .message-body').length");
  if (n > 0) break;
  await new Promise((r) => setTimeout(r, 300));
}
await new Promise((r) => setTimeout(r, 500));

/* 1. 表格渲染 */
const table = await tab.evaluate(`JSON.stringify({
  tables: document.querySelectorAll('#messages .message-body table').length,
  ths: (document.querySelectorAll('#messages .message-body table thead th') || []).length,
  tds: (document.querySelectorAll('#messages .message-body table tbody td') || []).length,
  rows: (document.querySelectorAll('#messages .message-body table tbody tr') || []).length,
  raw: (document.querySelector('#messages .message-body') || {}).innerHTML ? document.querySelectorAll('#messages .message-body')[1].innerHTML.slice(0, 400) : ''
})`);
const t = JSON.parse(table);
check("Markdown 表格渲染成 table", t.tables >= 1 && t.ths === 3 && t.rows === 2, table.slice(0, 220));
check("表格分隔行没有被当成数据行", t.tds === 6, 'td=' + t.tds);

/* 2. 链接可点 */
const links = await tab.evaluate(`JSON.stringify({
  md: (function(){ var a=document.querySelectorAll('#messages .message-body a'); for (var i=0;i<a.length;i++) if (a[i].href.indexOf('https://example.com/docs')===0 && a[i].textContent==='官方文档' && a[i].target==='_blank') return true; return false; })(),
  bare: (function(){ var a=document.querySelectorAll('#messages .message-body a'); for (var i=0;i<a.length;i++) if (a[i].href.indexOf('https://example.org/page')===0) return true; return false; })(),
  js: (function(){ var a=document.querySelectorAll('#messages .message-body a'); for (var i=0;i<a.length;i++) if ((a[i].getAttribute('href')||'').indexOf('javascript:')===0) return true; return false; })()
})`);
const l = JSON.parse(links);
check("[文字](链接) 渲染为可点链接", l.md === true, links);
check("裸链接也可点", l.bare === true, links);
check("不生成 javascript: 伪协议链接", l.js === false, links);

/* 3. 消息时间 */
const times = await tab.evaluate(`JSON.stringify({
  count: document.querySelectorAll('#messages .msg-time').length,
  first: (document.querySelector('#messages .msg-time') || {}).textContent || '',
  iso: (document.querySelector('#messages .msg-time') || {}).getAttribute ? document.querySelector('#messages .msg-time').getAttribute('datetime') : ''
})`);
const tm = JSON.parse(times);
check("每条消息都有时间", tm.count >= 2, JSON.stringify(tm));
check("时间格式为 MM-DD HH:mm（跨年带年份）", /^(?:\d{4}-)?\d{2}-\d{2} \d{2}:\d{2}$/.test(tm.first.trim()), JSON.stringify(tm.first));
check("time 元素带 ISO dateTime", !!tm.iso && !isNaN(new Date(tm.iso).getTime()), tm.iso);

/* 4. 本地图片面板 */
await tab.evaluate(`document.querySelector('.composer-tools .sticker-toggle[aria-label="从本机图片库选图"]') ? document.querySelector('.composer-tools .sticker-toggle[aria-label="从本机图片库选图"]').click() : (document.querySelectorAll('.composer-tools .icon-btn')[document.querySelectorAll('.composer-tools .icon-btn').length-1]||{}).click && document.querySelectorAll('.composer-tools .icon-btn')[document.querySelectorAll('.composer-tools .icon-btn').length-1].click()`);
await new Promise((r) => setTimeout(r, 700));
const panel = await tab.evaluate(`JSON.stringify({
  visible: (function(){ var p=document.querySelectorAll('#composer-wrap .sticker-panel'); for (var i=0;i<p.length;i++) if (p[i].querySelector('.sticker-grid') && !p[i].hidden) return true; return false; })(),
  items: (function(){ var p=document.querySelectorAll('#composer-wrap .sticker-panel'); for (var i=0;i<p.length;i++) if (!p[i].hidden) return p[i].querySelectorAll('.sticker-item').length; return 0; })()
})`);
check("本地图片面板能打开并拉到图片", JSON.parse(panel).visible === true && JSON.parse(panel).items >= 1, panel);

/* 5. 断线：拿不到回复 → 提示可重发；能拿到落库回复 → 自动恢复 */
await tab.evaluate("window.__streamMode='recover'");
await tab.evaluate(`document.getElementById('message-input').value='断线测试'; document.getElementById('message-input').dispatchEvent(new Event('input',{bubbles:true})); document.getElementById('send-button').click()`);
await new Promise((r) => setTimeout(r, 9000));
const rec = await tab.evaluate(`JSON.stringify({
  text: Array.prototype.map.call(document.querySelectorAll('#messages .message-body'), function(b){ return b.textContent; }).pop() || '',
  error: (document.getElementById('error-banner')||{}).hidden === false ? document.getElementById('error-banner').textContent : '',
  toast: (document.querySelector('#toast')||{}).textContent || ''
})`);
const r2 = JSON.parse(rec);
check("断线后轮询恢复出完整回复", /我说完了/.test(r2.text), rec.slice(0, 200));

const failed = results.filter((r) => !r.pass).length;
console.log("\n" + (results.length - failed) + "/" + results.length + " 通过");
process.exit(failed ? 1 : 0);
