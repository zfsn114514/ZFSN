/* 截图：AI Hub 图片附件气泡 + 会话 ⋯ 操作菜单（桌面端）
 * 用法：node tools/dev/capture_aihub_attachments.mjs 8913 */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8913);
const BASE = "http://127.0.0.1:" + PORT;

const browser = await launch({ port: 9341, url: "about:blank" });
const tab = await page(browser, BASE + "/ai/", { waitMs: 1600 });
await tab.call("Emulation.setDeviceMetricsOverride", {
  width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
});

await tab.evaluate(`(function(){
  var conversations = [{ id: 'c1', persona_id: 'p1', title: '参考图讨论' }, { id: 'c2', persona_id: 'p1', title: '配色方案' }];
  window.fetch = async function(url, opts){
    var u = String(url), method = (opts && opts.method) || 'GET';
    if (u.indexOf('/health') >= 0) return new Response('{"ok":true}', {status:200});
    if (u.indexOf('/api/session') >= 0) return new Response('{"ok":true,"authenticated":true,"user":{"id":"u1","name":"站长","role":"admin"}}', {status:200});
    if (u.indexOf('/api/personas') >= 0) return new Response('{"personas":[{"id":"p1","name":"站点助手","model":"m"}]}', {status:200});
    if (u.indexOf('/api/system/status') >= 0) return new Response('{"provider":"ollama","llmModel":"qwen3","vlmModel":"qwen-vl"}', {status:200});
    if (u.indexOf('/api/conversations/c1/messages') >= 0) {
      return new Response(JSON.stringify({messages:[
        {id:'m1',role:'user',content:'这张图的配色适合首页吗？',created_at:1,meta:{images:[{id:'a1b2c3d4e5f60718293a4b5c6d7e8f90',name:'reference.png',mime:'image/png'}],vision:'一张深色底、暖橙主色的界面参考图'}},
        {id:'m2',role:'assistant',content:'整体可以，但建议调整两处：\\n\\n- 主色饱和度降到 80%，避免大面积橙色发闷\\n- 正文对比度提升到 7:1，夜间阅读更稳\\n\\n其余留白与圆角保持一致即可。',created_at:2}
      ]}), {status:200});
    }
    if (u.indexOf('/api/conversations') >= 0) return new Response(JSON.stringify({conversations}), {status:200});
    return new Response('{"ok":true}', {status:200});
  };
  document.getElementById('server-url').value = 'http://127.0.0.1:${PORT}';
  document.getElementById('save-server').click();
})()`);
await new Promise((r) => setTimeout(r, 900));

await tab.evaluate("document.querySelector('#conversation-list .side-entry').click()");
await new Promise((r) => setTimeout(r, 800));

/* 把缩略图换成 canvas 生成的示意图（真实 /api/files 在静态服务上不存在，会破图） */
await tab.evaluate(`(function(){
  var c = document.createElement('canvas'); c.width = 320; c.height = 200;
  var g = c.getContext('2d');
  var grad = g.createLinearGradient(0, 0, 320, 200);
  grad.addColorStop(0, '#141018'); grad.addColorStop(1, '#2a1a10');
  g.fillStyle = grad; g.fillRect(0, 0, 320, 200);
  g.fillStyle = '#f4823c'; g.beginPath(); g.arc(160, 96, 46, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(244,130,60,0.35)'; g.fillRect(36, 158, 248, 6);
  g.fillStyle = '#f6f3ee'; g.font = '13px sans-serif'; g.fillText('reference · 1440×900', 18, 190);
  var url = c.toDataURL();
  document.querySelectorAll('#messages .message-attachments img').forEach(function(img){ img.src = url; });
})()`);
await new Promise((r) => setTimeout(r, 400));
await tab.screenshot("D:/ZFSNwebsite/tools/dev/_visual_hub_attachments.png");

/* 打开会话操作菜单 */
await tab.evaluate(`(function(){
  var act = document.querySelector('#conversation-list .side-row .side-action');
  if (act) act.click();
})()`);
await new Promise((r) => setTimeout(r, 400));
await tab.screenshot("D:/ZFSNwebsite/tools/dev/_visual_hub_conv_actions.png");

console.log("errors:", JSON.stringify(tab.errors));
console.log("saved: _visual_hub_attachments.png, _visual_hub_conv_actions.png");
await browser.close();
