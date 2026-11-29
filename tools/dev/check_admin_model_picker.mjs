/* 后台模型搜索选择框回归：拉取后搜索、高亮、点击/键盘选中
 * 用法：node tools/dev/check_admin_model_picker.mjs [port]（先启动 serve.cjs）
 * 说明：后台脚本包在 IIFE 里，内部函数不可直接调用，所以用「点拉取 + mock fetch」走真实路径。 */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8913);
const BASE = "http://127.0.0.1:" + PORT;
const MODELS = ["qwen2.5:3b", "qwen2.5vl:3b", "deepseek-chat", "sushi-coder:latest", "qwen2.5:0.5b"];
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail === undefined ? "" : "  — " + detail));
}

/* 模型请求拦截：必须在导航前注入，否则页面启动时的 /api/health 探测会先失败并缓存 null */
const MOCK_SRC = `(function(){
  var orig = window.fetch;
  function json(o){ return Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })); }
  window.fetch = function(url, opts){
    var s = String(url);
    if (s.indexOf('/api/admin/ai-settings/models') >= 0) return json(${JSON.stringify({ models: MODELS, latencyMs: 118 })});
    if (s.indexOf('/api/tags') >= 0) return json({ models: ${JSON.stringify(MODELS)}.map(function (n) { return { name: n }; }), latencyMs: 118 });
    if (s.indexOf('/api/admin/ai-settings') >= 0) return json({ ok: true, provider: 'ollama', hubUrl: location.origin, baseUrl: 'http://127.0.0.1:11434', llmModel: 'qwen2.5:3b', vlmModel: 'qwen2.5vl:3b', hasKey: false, updated: '', bridgeConfigured: true });
    if (s.indexOf('/api/') >= 0) return json({ ok: true, up: true, service: 'zfsn', works: 0, messages: 0, stats: {} });
    return orig.apply(window, arguments);
  };
})();`;

const browser = await launch({ port: 9346, url: "about:blank" });
const tab = await page(browser, "about:blank", { waitMs: 200 });
await tab.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await tab.call("Page.addScriptToEvaluateOnNewDocument", { source: MOCK_SRC });
await tab.call("Page.navigate", { url: BASE + "/admin/index.html" });
await new Promise((r) => setTimeout(r, 1600));

/* 显示应用面板；Ollama 的模型列表走浏览器→网关，测试里把网关指到本页同源 */
await tab.evaluate(`(function(){
  document.getElementById('app').classList.add('on');
  document.getElementById('login').classList.add('hide');
  document.getElementById('ai-hub-url').value = location.origin;
})()`);
/* 等接口探测（detectAPI）落定，否则点击会卡在“正在连接…” */
for (let i = 0; i < 40; i++) {
  const hint = await tab.evaluate("document.getElementById('apihint').textContent");
  if (hint && hint.indexOf('接口') >= 0) break;
  await new Promise((r) => setTimeout(r, 200));
}
await tab.evaluate(`(function(){
  var p = document.getElementById('ai-provider');
  p.value = 'ollama'; p.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('ai-hub-url').value = location.origin;
  document.getElementById('ai-base-url').value = 'http://127.0.0.1:11434';
})()`);
await tab.evaluate("document.getElementById('ai-test').click()");
let pulled = "";
for (let i = 0; i < 40; i++) {
  pulled = await tab.evaluate("document.getElementById('ai-msg').textContent");
  if (!/正在连接/.test(pulled)) break;
  await new Promise((r) => setTimeout(r, 150));
}
check("拉取模型后提示数量与操作方式", /5 个模型/.test(pulled) && /箭头/.test(pulled), pulled);

const filtered = await tab.evaluate(`(function(){
  var input = document.getElementById('ai-llm');
  input.focus();
  input.value = 'qwen';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  var list = document.getElementById('ai-llm-list');
  return { hidden: list.hidden, count: list.querySelectorAll('li[role="option"]').length,
    marks: list.querySelectorAll('mark').length,
    expanded: input.getAttribute('aria-expanded') };
})()`);
check("输入关键词即筛选出候选", filtered.hidden === false && filtered.count === 3 && filtered.expanded === "true", JSON.stringify(filtered));
check("匹配片段被高亮", filtered.marks === 3, filtered.marks + " 处");

const byClick = await tab.evaluate(`(function(){
  var list = document.getElementById('ai-llm-list');
  var input = document.getElementById('ai-llm');
  list.querySelectorAll('li[role="option"]')[1].dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  return { value: input.value, hidden: list.hidden };
})()`);
check("点击候选写入输入框并收起", byClick.value === 'qwen2.5vl:3b' && byClick.hidden === true, JSON.stringify(byClick));

const byKey = await tab.evaluate(`(function(){
  var input = document.getElementById('ai-llm');
  input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return { value: input.value, hidden: document.getElementById('ai-llm-list').hidden };
})()`);
check("方向键 + 回车可选中", byKey.value === 'qwen2.5:3b' && byKey.hidden === true, JSON.stringify(byKey));

/* 回归：输入框里是完整模型名时，点箭头应摊开全部候选（曾经会按旧值过滤成 1 条） */
const expandAll = await tab.evaluate(`(async function(){
  var wrap = document.querySelector('[data-pick]');
  var input = wrap.querySelector('input');
  var list = wrap.querySelector('.pick-list');
  var toggle = wrap.querySelector('.pick-btn');
  input.focus();
  input.value = 'qwen2.5:3b';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (!list.hidden) { toggle.click(); await new Promise(function (r) { setTimeout(r, 220); }); }
  toggle.click();
  await new Promise(function (r) { setTimeout(r, 120); });
  return { hidden: list.hidden, n: list.querySelectorAll('li[role="option"]').length };
})()`);
check("已选中值时点箭头能摊开全部候选", expandAll.hidden === false && expandAll.n === 5, JSON.stringify(expandAll));

const noMatch = await tab.evaluate(`(function(){
  var input = document.getElementById('ai-vlm');
  input.focus();
  input.value = 'zzz'; input.dispatchEvent(new Event('input', { bubbles: true }));
  var list = document.getElementById('ai-vlm-list');
  return { empty: list.querySelectorAll('.pick-empty').length, text: list.textContent.slice(0, 40) };
})()`);
check("无匹配给出提示", noMatch.empty === 1 && /没有匹配/.test(noMatch.text), noMatch.text);

const vlmPick = await tab.evaluate(`(function(){
  var input = document.getElementById('ai-vlm');
  input.value = 'vl'; input.dispatchEvent(new Event('input', { bubbles: true }));
  var li = document.getElementById('ai-vlm-list').querySelector('li[role="option"]');
  li.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  return { value: input.value };
})()`);
check("VLM 选择框独立可用", vlmPick.value === 'qwen2.5vl:3b', vlmPick.value);

/* 截图：切到 AI 面板，展开 LLM 候选 */
await tab.evaluate(`(function(){
  var tabBtn = document.querySelector('.tabs button[data-tab="ai"]');
  if (tabBtn) tabBtn.click();
  var input = document.getElementById('ai-llm');
  input.scrollIntoView({ block: 'center' });
  input.value = 'qwen';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
})()`);
await new Promise((r) => setTimeout(r, 250));
await tab.screenshot("D:/ZFSNwebsite/tools/dev/_visual_admin_picker.png");
console.log("errors:", JSON.stringify(tab.errors));
const failed = results.filter((r) => !r.pass).length;
console.log("\n结果：" + (results.length - failed) + "/" + results.length + " 通过");
await browser.close();
process.exit(failed ? 1 : 0);



