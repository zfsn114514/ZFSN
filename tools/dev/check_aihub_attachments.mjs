/* AI Hub 第二轮回归：图片附件全链路 + 会话改名/删除 + 心跳
 * 用法：node tools/dev/check_aihub_attachments.mjs [port]（先启动 serve.cjs） */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const BASE = "http://127.0.0.1:" + PORT;
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail ? "  — " + detail : ""));
}

const browser = await launch({ port: 9340, url: "about:blank" });
const tab = await page(browser, BASE + "/ai/", { waitMs: 1600 });

/* mock 后端：files 上传、messages 带 attachments、SSE 含 vision/ping/image */
await tab.evaluate(`(function(){
  window.__calls = { upload: 0, send: null };
  var conversations = [{ id: 'c1', persona_id: 'p1', title: '旧标题' }];
  function sseResponse(chunks){
    var stream = new ReadableStream({ start: function(c){
      var enc = new TextEncoder(); chunks.forEach(function(x){ c.enqueue(enc.encode(x)); }); c.close();
    }});
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  window.fetch = async function(url, opts){
    var u = String(url), method = (opts && opts.method) || 'GET';
    if (u.indexOf('/health') >= 0) return new Response('{"ok":true}', {status:200});
    if (u.indexOf('/api/session') >= 0) return new Response('{"ok":true,"authenticated":true,"user":{"id":"u1","name":"测试用户","role":"user"}}', {status:200});
    if (u.indexOf('/api/personas') >= 0) return new Response('{"personas":[{"id":"p1","name":"测试人格","model":"m"}]}', {status:200});
    if (u.indexOf('/api/files') >= 0 && method === 'POST') {
      window.__calls.upload++;
      return new Response('{"file":{"id":"a1b2c3d4e5f60718293a4b5c6d7e8f90","name":"cat.png","mime":"image/png","size":1200}}', {status:201});
    }
    if (/\\/api\\/conversations\\/c1$/.test(u) && method === 'PATCH') {
      return new Response('{"ok":true,"conversation":{"id":"c1","title":"新标题"}}', {status:200});
    }
    if (/\\/api\\/conversations\\/c1$/.test(u) && method === 'DELETE') {
      conversations = [];
      return new Response('{"ok":true}', {status:200});
    }
    if (u.indexOf('/api/conversations/c1/messages') >= 0 && method === 'POST') {
      window.__calls.send = JSON.parse((opts && opts.body) || '{}');
      return sseResponse([
        'event: ping\\ndata: {}\\n\\n',
        'event: vision_start\\ndata: {"count":1}\\n\\n',
        'event: vision\\ndata: {"summary":"一只橘猫坐在窗台上"}\\n\\n',
        'event: delta\\ndata: {"content":"我看到了"}\\n\\n',
        'event: delta\\ndata: {"content":"一只橘猫"}\\n\\n',
        'event: image\\ndata: {"id":"ffff0000ffff0000ffff0000ffff0000","name":"样例图","url":"/api/images/ffff0000ffff0000ffff0000ffff0000"}\\n\\n',
        'event: done\\ndata: {"ok":true}\\n\\n'
      ]);
    }
    if (u.indexOf('/api/conversations/c1/messages') >= 0) {
      return new Response(JSON.stringify({messages:[
        {id:'m1',role:'user',content:'这张图是什么',created_at:1,meta:{images:[{id:'a1b2c3d4e5f60718293a4b5c6d7e8f90',name:'cat.png',mime:'image/png'}],vision:'一只橘猫坐在窗台上'}},
        {id:'m2',role:'assistant',content:'一只橘猫',created_at:2}
      ]}), {status:200});
    }
    if (u.indexOf('/api/conversations') >= 0 && method === 'POST') return new Response('{"conversation":{"id":"c1","persona_id":"p1","title":"新会话"}}', {status:201});
    if (u.indexOf('/api/conversations') >= 0) return new Response(JSON.stringify({conversations}), {status:200});
    return new Response('{"ok":true}', {status:200});
  };
  document.getElementById('server-url').value = 'http://127.0.0.1:' + ${PORT};
  document.getElementById('save-server').click();
})()`);
await new Promise((r) => setTimeout(r, 900));

/* 1. 历史消息：meta.images 应渲染成缩略图，vision 摘要应显示 */
await tab.evaluate("document.querySelector('#conversation-list .side-entry').click()");
await new Promise((r) => setTimeout(r, 700));
const history = await tab.evaluate(`(function(){
  var imgs = document.querySelectorAll('#messages .message-attachments img');
  var notes = document.querySelectorAll('#messages .vision-note');
  return { imgs: imgs.length, src: imgs[0] ? imgs[0].getAttribute('src') : '', notes: notes.length, noteText: notes[0] ? notes[0].textContent : '' };
})()`);
check("历史附件渲染为缩略图", history.imgs === 1 && /\/api\/files\/a1b2c3d4e5f60718293a4b5c6d7e8f90/.test(history.src), history.src);
check("历史 VLM 摘要可见", history.notes === 1 && /橘猫/.test(history.noteText), history.noteText);

/* 2. 附件类型拦截：非图片被拒 */
const reject = await tab.evaluate(`(function(){
  var before = document.querySelectorAll('#attachment-strip .attachment-chip').length;
  var dt = new DataTransfer();
  dt.items.add(new File(['x'], 'doc.pdf', {type:'application/pdf'}));
  var input = document.getElementById('file-input');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', {bubbles:true}));
  return { before, after: document.querySelectorAll('#attachment-strip .attachment-chip').length, toast: document.getElementById('toast').textContent };
})()`);
check("非图片附件被拦截", reject.after === reject.before && /PNG\s*\/\s*JPEG\s*\/\s*WebP/.test(reject.toast), reject.toast);

/* 3. 上传 + 发送：attachments 出现在请求体里，vision/ping/image 事件被正确处理 */
const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AABQMBgACfHwHwAAAAAElFTkSuQmCC";
await tab.evaluate(`(function(){
  var bin = atob('${pngBase64}');
  var arr = new Uint8Array(bin.length); for (var i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
  var dt = new DataTransfer();
  dt.items.add(new File([arr], 'cat.png', {type:'image/png'}));
  var input = document.getElementById('file-input');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', {bubbles:true}));
  document.getElementById('message-input').value = '这张图是什么';
  document.getElementById('message-input').dispatchEvent(new Event('input', {bubbles:true}));
  document.getElementById('send-button').click();
})()`);
await new Promise((r) => setTimeout(r, 1200));

const sent = await tab.evaluate(`(function(){
  var items = document.querySelectorAll('#messages .message');
  var last = items[items.length-1];
  return {
    uploads: window.__calls.upload,
    payload: window.__calls.send,
    total: items.length,
    lastText: last ? last.querySelector('.message-body').textContent : '',
    visionNotes: document.querySelectorAll('#messages .vision-note').length,
    images: document.querySelectorAll('#messages .message-attachments img').length,
    stopHidden: document.getElementById('stop-button').hidden,
    errorHidden: document.getElementById('inline-error').hidden
  };
})()`);
check("图片先上传再随消息发送", sent.uploads >= 1 && sent.payload && Array.isArray(sent.payload.attachments) && sent.payload.attachments.length === 1, JSON.stringify(sent.payload && sent.payload.attachments));
check("attachments 传的是服务端文件 ID", sent.payload && sent.payload.attachments && sent.payload.attachments[0] && sent.payload.attachments[0].file_id === "a1b2c3d4e5f60718293a4b5c6d7e8f90");
check("vision 摘要追加到用户消息", sent.visionNotes >= 1, String(sent.visionNotes));
check("流式文本正常（ping 未截断流）", /我看到了/.test(sent.lastText), sent.lastText);
check("tool 图片事件也渲染", sent.images >= 2, String(sent.images));
check("生成结束无错误", sent.stopHidden === true && sent.errorHidden === true);

/* 4. 会话改名：内联输入框提交，不弹 prompt */
await tab.evaluate(`(function(){
  var act = document.querySelector('#conversation-list .side-action');
  act.click();
})()`);
await new Promise((r) => setTimeout(r, 250));
const afterMenu = await tab.evaluate("!!document.querySelector('.conv-actions')");
check("会话操作菜单可打开", afterMenu === true);

await tab.evaluate(`(function(){
  document.querySelector('.conv-action').click();
})()`);
await new Promise((r) => setTimeout(r, 300));
const renameInput = await tab.evaluate("!!document.querySelector('.conv-rename')");
check("改名进入内联输入", renameInput === true);

await tab.evaluate(`(function(){
  var input = document.querySelector('.conv-rename');
  input.value = '新标题';
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
})()`);
await new Promise((r) => setTimeout(r, 500));
const renamed = await tab.evaluate(`(function(){
  var t = document.querySelector('#conversation-list .side-entry');
  return { text: t ? t.textContent : '', inputGone: !document.querySelector('.conv-rename') };
})()`);
check("改名后列表显示新标题", /新标题/.test(renamed.text) && renamed.inputGone, renamed.text);

/* 5. 删除：confirm 由 mock 返回 true */
await tab.evaluate(`(function(){
  window.confirm = function(){ return true; };
  document.querySelector('#conversation-list .side-action').click();
})()`);
await new Promise((r) => setTimeout(r, 250));
await tab.evaluate(`(function(){
  document.querySelector('.conv-action.danger').click();
})()`);
await new Promise((r) => setTimeout(r, 700));
const deleted = await tab.evaluate(`({
  rows: document.querySelectorAll('#conversation-list .side-row').length,
  welcomeVisible: document.getElementById('welcome').hidden === false,
  toast: document.getElementById('toast').textContent
})`);
check("删除后列表为空并回到欢迎页", deleted.rows === 0 && deleted.welcomeVisible === true, JSON.stringify(deleted));

console.log("\n结果：" + results.filter(r => r.pass).length + "/" + results.length + " 通过");
await tab.close();
await browser.close();
process.exit(results.every(r => r.pass) ? 0 : 1);
