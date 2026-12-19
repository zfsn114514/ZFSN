/* ZF ASMR 后台「ASMR 管理」CDP 回归测试
 * 用本地 mock 后端 + 无头 Chrome 真实鼠标点击，覆盖 5 个子页的主要按钮/弹窗/接口。
 * 运行：node --no-warnings tests/asmr/admin-asmr.cdp.mjs
 * 不依赖线上/本地 wrangler，测试自身只读仓库静态文件并提供管理员会话 mock。
 */
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, page } from "../../tools/dev/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 8560 + Math.floor(Math.random() * 80);
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, "asmr/data/cms-defaults.json"), "utf8"));

// 2x2 透明 PNG（场景压缩用）
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8DAwMDAxMDAwMAAAAwBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
// 0.25s 静音 WAV
function wavBuf() {
  const sr = 8000, n = 2000, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36);
  b.writeUInt32LE(n * 2, 40); return b;
}
const WAV = wavBuf();
const uploads = [{
  id: "up-1", name: "旧上传测试.mp3", category: "whisper", toolId: "", variantName: "",
  published: false, size: 12345, duration: 1.2, gain: 1, loopStart: null, loopEnd: null,
  createdAt: 1700000000000, fileUrl: "/api/asmr/uploads/up-1/file", mime: "audio/mpeg", authorName: "旧用户"
}];
const logs = [];
const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ico": "image/x-icon"
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1:" + PORT);
  const p = u.pathname;
  const send = (code, obj, ct = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": ct, "cache-control": "no-store" });
    res.end(Buffer.isBuffer(obj) ? obj : (typeof obj === "string" ? obj : JSON.stringify(obj)));
  };
  if (p === "/__logs") return send(200, logs);
  if (p.startsWith("/api/")) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const buf = Buffer.concat(chunks);
      let body = null;
      const ct = String(req.headers["content-type"] || "");
      if (ct.includes("application/json") && buf.length) { try { body = JSON.parse(buf.toString("utf8")); } catch (_) { body = null; } }
      logs.push({ method: req.method, path: p, body, size: buf.length });
      if (p === "/api/health") return send(200, { ok: true, service: "zfsn", time: Date.now() });
      if (p === "/api/admin/check") return send(200, { ok: true, valid: true });
      if (p === "/api/asmr/admin/cms" && req.method === "GET") return send(200, Object.assign({ ok: true }, defaults));
      if (p === "/api/asmr/admin/cms/tools" && req.method === "POST") return send(200, { ok: true, item: { id: "custom-test" } });
      if (p.startsWith("/api/asmr/admin/cms")) return send(200, { ok: true });
      if (p === "/api/asmr/admin/uploads" && req.method === "GET") return send(200, { ok: true, items: uploads });
      if (p === "/api/asmr/admin/uploads" && req.method === "POST") return send(200, { ok: true, item: { id: "up-new", name: "新上传.mp3", category: "mine", published: false, size: buf.length || 1000, gain: 1, loopStart: null, loopEnd: null } });
      if (p === "/api/asmr/admin/uploads/batch") return send(200, { ok: true, updated: 1, failed: [] });
      if (/^\/api\/asmr\/admin\/uploads\/[^/]+\/audio$/.test(p)) return send(200, WAV, "audio/wav");
      if (/^\/api\/asmr\/admin\/uploads\/[^/]+$/.test(p)) return send(200, { ok: true });
      if (p === "/api/asmr/config") return send(200, Object.assign({ ok: true }, defaults));
      if (p === "/api/voice/captcha") return send(200, { ok: true, captchaId: "mock", image: "data:image/svg+xml;base64,PHN2Zy8+" });
      if (p.startsWith("/api/admin/")) return send(200, { ok: true, items: [], valid: true });
      if (p === "/api/messages" || p === "/api/works") return send(200, { ok: true, items: [], total: 0 });
      return send(404, { ok: false, error: "mock 404" });
    });
    return;
  }
  let rel = decodeURIComponent(p);
  if (rel.endsWith("/")) rel += "index.html";
  if (rel === "/admin") rel = "/admin/index.html";
  const fp = path.join(ROOT, rel);
  if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return send(404, "not found", "text/plain");
  res.writeHead(200, { "content-type": mime[path.extname(fp)] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const browser = await launch({ port: 8560 + Math.floor(Math.random() * 80) });
let failed = false;
try {
  const tab = await page(browser, BASE + "/admin/", { waitMs: 1400 });
  const netErrors = [];
  browser.onEvent((m) => {
    if (m.method === "Network.responseReceived") {
      const r = m.params.response;
      if (r.url.includes("/api/asmr/") && r.status >= 400) netErrors.push(r.status + " " + r.url.replace(BASE, ""));
    }
  });
  await tab.call("Network.enable");
  await tab.evaluate(`localStorage.setItem('zfsn_admin_token','mock-token');localStorage.setItem('zfsn_admin_user','ZFSN');`);
  await tab.call("Page.reload");
  await wait(2200);
  assert.equal(await tab.evaluate(`document.getElementById('app').classList.contains('on')`), true, "应进入管理员会话");

  async function rc(sel, rootSel) {
    const info = await tab.evaluate(`(function(){
      var root = ${rootSel ? `document.querySelector(${JSON.stringify(rootSel)})` : "document"};
      var e = root && root.querySelector(${JSON.stringify(sel)});
      if (!e) return { err: "no el " + ${JSON.stringify(sel)} };
      e.scrollIntoView({block:"center"});
      var r = e.getBoundingClientRect(); var x = r.left + r.width/2, y = r.top + r.height/2;
      var top = document.elementFromPoint(x, y);
      return { x:x, y:y, w:r.width, h:r.height, top: top ? (top.tagName + "." + top.className + "#" + top.id) : "",
        same: !!(top && (top === e || e.contains(top))), disabled: !!e.disabled };
    })()`);
    assert.ok(!info.err && info.w > 0 && info.h > 0, "按钮不可见/不存在: " + sel + " " + JSON.stringify(info));
    assert.ok(info.same, "按钮被遮挡: " + sel + " top=" + info.top);
    await tab.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: info.x, y: info.y });
    await tab.call("Input.dispatchMouseEvent", { type: "mousePressed", x: info.x, y: info.y, button: "left", clickCount: 1 });
    await tab.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: info.x, y: info.y, button: "left", clickCount: 1 });
    await wait(100);
  }
  const txt = (sel) => tab.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});return e?e.textContent:"";})()`);
  const visible = (sel) => tab.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});return !!(e && !e.hidden && e.getClientRects().length);})()`);
  const waitFor = async (fn, msg, ms = 2500) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return; await wait(80); }
    throw new Error("等待超时: " + msg);
  };
  const lastLog = (method, pathPrefix) => logs.filter((l) => l.method === method && l.path.startsWith(pathPrefix)).slice(-1)[0];

  // ── 进入 ASMR 管理 + 5 个子页切换 ──
  await rc('[data-tab="asmr"]');
  await waitFor(() => tab.evaluate(`document.querySelectorAll('#asmr-tool-list .asmr-item').length === 63`), "工具列表加载 63 项");
  for (const [sub, sel, expect] of [
    ["categories", "#asmr-cat-list .asmr-item", 11],
    ["scenes", "#asmr-scene-list .asmr-scene-card", 12],
    ["uploads", "#asmr-list .asmr-row", 1],
    ["content", "#asmr-content-box [data-c=siteTitle]", 1],
    ["tools", "#asmr-tool-list .asmr-item", 63]
  ]) {
    await rc(`.asmr-sub[data-asub="${sub}"]`);
    await waitFor(() => tab.evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length >= ${expect}`), "子页 " + sub + " 内容");
  }

  // ── 工具子页：新建工具 / 添加变体 / 上传变体 / 保存 / 编辑 / 隐藏 / 排序 / 恢复默认 ──
  await rc("#asmr-tool-new");
  assert.equal(await visible(".asmr-modal__title"), true, "新建工具弹窗应打开");
  assert.match(await txt(".asmr-modal__title"), /新建工具/);
  // 填写名称
  await tab.evaluate(`(function(){var e=document.querySelector('[data-f=name]');e.value='回归测试工具';e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  // 真实点击「添加变体」：修复前此处抛 TypeError，行数始终 0
  await rc("[data-f=variants] > button");
  await waitFor(() => tab.evaluate(`document.querySelectorAll('.asmr-variant').length === 1`), "添加变体应出现 1 行");
  // 给新变体上传音频（mock 上传返回 up-new）
  const mp3 = path.join(ROOT, "asmr/audio/whisper/whisper_soft/whisper_soft-01.mp3");
  const fileInput = await tab.evaluate(`(function(){var e=document.querySelector('.asmr-variant [data-v=file]');return e?true:false;})()`);
  assert.equal(fileInput, true);
  const setFile = async (selector, filePath) => {
    await tab.call("DOM.enable");
    const doc = await tab.call("DOM.getDocument", { depth: -1 });
    const q = await tab.call("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
    assert.ok(q.nodeId, "找不到文件输入框 " + selector);
    await tab.call("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [filePath] });
  };
  await setFile(".asmr-variant [data-v=file]", mp3);
  await waitFor(() => tab.evaluate(`(function(){var r=document.querySelector('.asmr-variant');return !!(r && r.dataset.uploadId === 'up-new');})()`), "变体音频上传后应记录 uploadId");
  assert.equal(await tab.evaluate(`document.querySelector('.asmr-variant [data-v=src]').value`), "", "上传后应清旧 src");
  // 再添加一行并删除，验证删除按钮
  await rc("[data-f=variants] > button");
  await waitFor(() => tab.evaluate(`document.querySelectorAll('.asmr-variant').length === 2`), "第二次添加变体");
  await rc(".asmr-variant:nth-of-type(2) [data-v=del]");
  await waitFor(() => tab.evaluate(`document.querySelectorAll('.asmr-variant').length === 1`), "删除变体行");
  // 保存新工具
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/tools"), "新建工具应 POST /tools");
  const postTool = lastLog("POST", "/api/asmr/admin/cms/tools");
  assert.equal(postTool.body.name, "回归测试工具");
  assert.equal(postTool.body.variants.length, 1);
  assert.equal(postTool.body.variants[0].uploadId, "up-new", "保存应带上上传后的 uploadId");
  await waitFor(() => tab.evaluate(`!document.querySelector('.asmr-modal-mask')`), "保存后弹窗关闭");

  // 编辑素材工具（ear-pick）→ 变体可见 → 取消
  const sampleId = "ear-pick";
  await rc(`#asmr-tool-list .asmr-item[data-id="${sampleId}"] [data-act="edit"]`);
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "编辑工具弹窗");
  assert.ok((await tab.evaluate(`document.querySelectorAll('.asmr-variant').length`)) >= 1, "素材工具应有变体行");
  await rc('.asmr-modal [data-m="cancel"]');
  await waitFor(() => tab.evaluate(`!document.querySelector('.asmr-modal-mask')`), "取消关闭弹窗");
  // 再次编辑并保存：已有变体必须保留原 id（否则预设/随机 AI 引用的 variant id 失效）
  await rc(`#asmr-tool-list .asmr-item[data-id="${sampleId}"] [data-act="edit"]`);
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "编辑工具弹窗2");
  assert.equal(await tab.evaluate(`document.querySelector('[data-f=randomVariant]').disabled`), false, "多变体素材工具可开启随机变体");
  await rc('[data-f=randomVariant]');
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/cms/tools/ear-pick"), "保存编辑工具");
  assert.deepEqual(lastLog("PATCH", "/api/asmr/admin/cms/tools/ear-pick").body.variants.map((v) => v.id), ["a", "b"], "保存时应保留既有变体 id");
  assert.equal(lastLog("PATCH", "/api/asmr/admin/cms/tools/ear-pick").body.randomVariant, true, "保存应带上 randomVariant=true");
  // 合成类工具随机变体开关应禁用
  await rc(`#asmr-tool-list .asmr-item[data-id="rain-light"] [data-act="edit"]`);
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "编辑合成类工具弹窗");
  assert.equal(await tab.evaluate(`document.querySelector('[data-f=randomVariant]').disabled`), true, "合成类工具随机变体开关应禁用");
  await rc('.asmr-modal [data-m="cancel"]');
  await waitFor(() => tab.evaluate(`!document.querySelector('.asmr-modal-mask')`), "取消关闭合成工具弹窗");

  // 隐藏 / 显示（mock GET 仍返回未隐藏，但请求必须发出）
  await rc(`#asmr-tool-list .asmr-item[data-id="rain-light"] [data-act="hide"]`);
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/cms/tools/rain-light"), "隐藏请求");
  assert.equal(lastLog("PATCH", "/api/asmr/admin/cms/tools/rain-light").body.hidden, true);
  // 下移排序
  await rc(`#asmr-tool-list .asmr-item[data-id="rain-light"] [data-act="down"]`);
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/tools/reorder"), "工具排序请求");
  assert.ok(Array.isArray(lastLog("POST", "/api/asmr/admin/cms/tools/reorder").body.order));
  // 恢复默认（确认框）
  await rc(`#asmr-tool-list .asmr-item[data-id="rain-light"] [data-act="reset"]`);
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "恢复默认确认框");
  await rc("[data-cfm-yes]");
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/tools/rain-light/reset"), "工具恢复默认请求");
  // 整块恢复默认
  await rc("#asmr-tool-reset");
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "整块恢复默认确认框");
  await rc("[data-cfm-no]");
  await waitFor(() => tab.evaluate(`!document.querySelector('.cfm.on')`), "取消确认框");

  // ── 分类子页 ──
  await rc('.asmr-sub[data-asub="categories"]');
  await waitFor(() => tab.evaluate(`document.querySelectorAll('#asmr-cat-list .asmr-item').length === 11`), "分类列表");
  await rc("#asmr-cat-new");
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "新建分类弹窗");
  await tab.evaluate(`(function(){document.querySelector('[data-f=id]').value='cat-test';document.querySelector('[data-f=name]').value='测试分类';})()`);
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/categories"), "新建分类请求");
  assert.equal(lastLog("POST", "/api/asmr/admin/cms/categories").body.name, "测试分类");
  await rc('#asmr-cat-list .asmr-item[data-id="whisper"] [data-act="edit"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "编辑分类弹窗");
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/cms/categories/whisper"), "编辑分类请求");
  await rc('#asmr-cat-list .asmr-item[data-id="whisper"] [data-act="up"]');
  await waitFor(() => !!lastLog("PUT", "/api/asmr/admin/cms/categories"), "分类排序请求");
  await rc('#asmr-cat-list .asmr-item[data-id="whisper"] [data-act="del"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "删除分类确认框");
  await rc("[data-cfm-yes]");
  await waitFor(() => !!lastLog("DELETE", "/api/asmr/admin/cms/categories/whisper"), "删除分类请求");
  await rc("#asmr-cat-reset");
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "分类整块恢复确认");
  await rc("[data-cfm-no]");

  // ── 场景子页 ──
  await rc('.asmr-sub[data-asub="scenes"]');
  await waitFor(() => tab.evaluate(`document.querySelectorAll('#asmr-scene-list .asmr-scene-card').length === 12`), "场景列表");
  await rc('#asmr-scene-list .asmr-scene-card[data-id="day-sunny"] [data-act="edit"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "编辑场景弹窗");
  await tab.evaluate(`document.querySelector('[data-f=name]').value='晴天改名';`);
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/cms/scenes/day-sunny"), "编辑场景请求");
  assert.equal(lastLog("PATCH", "/api/asmr/admin/cms/scenes/day-sunny").body.name, "晴天改名");
  // 新建自定义场景（真实图片压缩上传）
  await rc("#asmr-scene-new");
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "新建场景弹窗");
  await tab.evaluate(`document.querySelector('[data-f=name]').value='自定义测试场景';`);
  const pngPath = path.join(ROOT, "asmr/icons/icon-192.png");
  await setFile('.asmr-modal [data-f=file]', pngPath);
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/scenes"), "新建场景 multipart 请求", 3500);
  assert.equal(lastLog("POST", "/api/asmr/admin/cms/scenes").size > 1000, true, "场景压缩图应上传");
  await waitFor(() => tab.evaluate(`!document.querySelector('.asmr-modal-mask')`), "创建场景后关闭弹窗");
  // 替换底图按钮应触发文件选择器（CDP 拦截确认）
  await tab.call("Page.setInterceptFileChooserDialog", { enabled: true });
  let chooser = null;
  const offChooser = browser.onEvent((m) => { if (m.method === "Page.fileChooserOpened") chooser = m.params; });
  await rc('#asmr-scene-list .asmr-scene-card[data-id="day-sunny"] [data-act="image"]');
  await waitFor(() => !!chooser, "替换底图应触发文件选择器");
  offChooser();
  if (chooser && chooser.backendNodeId) {
    await tab.call("DOM.setFileInputFiles", { files: [pngPath], backendNodeId: chooser.backendNodeId });
    await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/scenes/day-sunny/image"), "替换底图上传请求", 3500);
  }
  await tab.call("Page.setInterceptFileChooserDialog", { enabled: false });
  await rc('#asmr-scene-list .asmr-scene-card[data-id="day-sunny"] [data-act="reset"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "场景恢复确认框");
  await rc("[data-cfm-yes]");
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/scenes/day-sunny/reset"), "场景恢复默认请求");

  // ── 页面文案子页 ──
  await rc('.asmr-sub[data-asub="content"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('#asmr-content-box [data-c=siteTitle]')`), "文案表单");
  await tab.evaluate(`document.querySelector('#asmr-content-box [data-c=siteTitle]').value='测试标题';`);
  await rc("#asmr-content-save");
  await waitFor(() => !!lastLog("PUT", "/api/asmr/admin/cms/content"), "保存文案请求");
  assert.equal(lastLog("PUT", "/api/asmr/admin/cms/content").body.content.siteTitle, "测试标题");
  assert.equal(lastLog("PUT", "/api/asmr/admin/cms/content").body.content.onboardingSteps.length, 3);
  await rc("#asmr-content-reset");
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "文案恢复确认框");
  await rc("[data-cfm-yes]");
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/content/reset"), "文案恢复默认请求");

  // ── 音频上传子页 ──
  await rc('.asmr-sub[data-asub="uploads"]');
  await waitFor(() => tab.evaluate(`document.querySelectorAll('#asmr-list .asmr-row').length === 1`), "上传资源列表");
  // 上传音频按钮：真实触发文件选择并上传
  await tab.call("Page.setInterceptFileChooserDialog", { enabled: true });
  let uploadChooser = null;
  const offUploadChooser = browser.onEvent((m) => { if (m.method === "Page.fileChooserOpened") uploadChooser = m.params; });
  await rc("#upload-asmr");
  await waitFor(() => !!uploadChooser, "上传音频按钮应触发文件选择器");
  offUploadChooser();
  assert.ok(uploadChooser.backendNodeId, "文件选择器应带 backendNodeId");
  await tab.call("DOM.setFileInputFiles", { files: [path.join(ROOT, "asmr/audio/whisper/whisper_soft/whisper_soft-01.mp3")], backendNodeId: uploadChooser.backendNodeId });
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/uploads"), "上传音频应 POST /api/asmr/admin/uploads", 3500);
  await tab.call("Page.setInterceptFileChooserDialog", { enabled: false });
  await waitFor(() => tab.evaluate(`!!document.querySelector('#asmr-list .asmr-row[data-id="up-1"]') && !document.querySelector('#asmr-list .sk')`), "上传后刷新列表");
  // 试听 + 循环勾选
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-f=loop]');
  assert.equal(await tab.evaluate(`document.querySelector('#asmr-list .asmr-row[data-id="up-1"] audio').loop`), true, "循环勾选应作用到 audio");
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="play"]');
  await waitFor(() => tab.evaluate(`document.querySelector('#asmr-list .asmr-row[data-id="up-1"] audio').src.startsWith('blob:')`), "试听应加载 blob 音频");
  // 保存循环/增益
  await tab.evaluate(`(function(){var r=document.querySelector('#asmr-list .asmr-row[data-id="up-1"]');r.querySelector('[data-f=gain]').value='1.5';r.querySelector('[data-f=variantName]').value='变体A';})()`);
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="save"]');
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/uploads/up-1"), "保存上传资源");
  const upPatch = lastLog("PATCH", "/api/asmr/admin/uploads/up-1");
  assert.equal(upPatch.body.gain, 1.5);
  assert.equal(upPatch.body.variantName, "变体A");
  // 响度归一化
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="norm"]');
  await waitFor(() => tab.evaluate(`(document.querySelector('#toast')||{}).textContent.includes('建议增益')`), "响度归一化 toast", 3000);
  // 全选 + 批量应用
  await rc("#asmr-select-all");
  await tab.evaluate(`(function(){document.querySelector('#asmr-batch-variant').value='批量变体';})()`);
  await rc("#asmr-batch-apply");
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/uploads/batch"), "批量应用请求");
  assert.equal(lastLog("POST", "/api/asmr/admin/uploads/batch").body.ids[0], "up-1");
  // 升级为工具
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="upgrade"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "升级为工具弹窗");
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("POST", "/api/asmr/admin/cms/tools"), "升级为工具请求");
  assert.equal(lastLog("POST", "/api/asmr/admin/cms/tools").body.variants[0].uploadId, "up-1");
  // 追加为变体
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="append"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.asmr-modal-mask')`), "追加变体弹窗");
  await tab.evaluate(`document.querySelector('.asmr-modal [data-f=tool]').value='ear-pick';`);
  await rc('.asmr-modal [data-m="save"]');
  await waitFor(() => !!lastLog("PATCH", "/api/asmr/admin/cms/tools/ear-pick"), "追加变体请求");
  const appPatch = lastLog("PATCH", "/api/asmr/admin/cms/tools/ear-pick");
  assert.equal(appPatch.body.variants.some((v) => v.uploadId === "up-1"), true);
  // 删除资源
  await rc('#asmr-list .asmr-row[data-id="up-1"] [data-act="del"]');
  await waitFor(() => tab.evaluate(`!!document.querySelector('.cfm.on')`), "删除上传确认框");
  await rc("[data-cfm-yes]");
  await waitFor(() => !!lastLog("DELETE", "/api/asmr/admin/uploads/up-1"), "删除上传资源请求");

  const asmrErrors = tab.errors.filter((e) => !/\/api\/(messages|works|admin\/private-pin|admin\/stats|voice\/captcha)/.test(e) && !/Failed to load resource.*404/.test(e));
  assert.deepEqual(asmrErrors, [], "ASMR 管理不应有 JS 异常/控制台错误");
  assert.deepEqual(netErrors, [], "ASMR 管理不应有 ASMR API 4xx/5xx");
  console.log("admin-asmr.cdp: ok (5 子页按钮/弹窗/排序/变体上传/场景压缩/文案/上传资源均通过)");
} catch (e) {
  failed = true;
  console.log("ADMIN ASMR CDP FAILED:", e && e.stack || e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}