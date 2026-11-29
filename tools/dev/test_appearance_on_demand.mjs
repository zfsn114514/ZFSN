/* 轻量模拟环境测试 appearance.js 的按需加载机制。
 * 运行：node tools/dev/test_appearance_on_demand.mjs
 * 不依赖 jsdom，手动构造最小 document/window/localStorage 桩。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = fs.readFileSync(path.join(root, 'assets/js/appearance.js'), 'utf-8');

// ── 可注入的加载行为 ──────────────────────────────────────────────
let cssBehavior = 'load'; // 'load' | 'fail' | 'slow'
const cssRequests = [];   // 记录每次真实发起的 <link> 请求

function makeEnv({ search = '', storedPref = null, themeMeta = null } = {}) {
  const listeners = {};
  const rootEl = {
    dataset: {},
    style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
  };
  const headChildren = [];
  const events = [];
  const storage = storedPref !== null ? { 'zfsn_visitor_theme_v1': storedPref } : {};

  const document = {
    documentElement: rootEl,
    createElement: () => ({ rel: '', href: '', listeners: {}, addEventListener(ev, fn) { this.listeners[ev] = fn; }, removed: false, remove() { this.removed = true; } }),
    head: {
      appendChild(link) {
        headChildren.push(link);
        cssRequests.push(link.href);
        if (cssBehavior === 'load') queueMicrotask(() => link.listeners.load && link.listeners.load(link));
        else if (cssBehavior === 'fail') queueMicrotask(() => link.listeners.error && link.listeners.error(new Error('404')));
        // 'slow'：不 resolve，用于竞态验证
      },
      querySelectorAll: () => [],
    },
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === 'meta[name="theme-assets"]' ? themeMeta : null),
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(ev) { events.push(ev); return true; },
  };
  const window = {
    ZFSNSiteSettings: null,
    ZFSN: null,
    parent: null,
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
  };
  window.parent = window;
  document.window = window;
  window.document = document;
  const localStorage = {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; },
  };
  const params = Object.fromEntries((search.replace(/^\?/, '').split('&').filter(Boolean)).map(p => p.split('=')));
  const sandbox = {
    document, window, localStorage,
    location: { search },
    URLSearchParams: class { constructor() {} get(k) { return params[k] ?? null; } },
    console, JSON, Promise, Error, queueMicrotask,
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: 'appearance.js' });
  return { appearance: sandbox.window.ZFSNAppearance, document, window, storage, headChildren, events, listeners };
}

const tick = () => new Promise(r => setTimeout(r, 0));

// 1. 首次加载：默认 classic → 不发起任何主题 CSS 请求
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  assert.equal(cssRequests.length, 0, 'classic 不加载任何主题包');
  assert.equal(env.appearance.siteTheme(), 'classic');
  // classic 未调用 apply，dataset.theme 保持空（与原行为一致，兜底即 classic）
  assert.ok(!env.document.documentElement.dataset.theme || env.document.documentElement.dataset.theme === 'classic');
  console.log('✓ 首次加载 classic：无主题 CSS 请求');
}

// 2. 首次加载：localStorage 有 cyberpunk 偏好 → 只请求 cyberpunk 一次
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv({ storedPref: 'cyberpunk' });
  await tick();
  assert.ok(cssRequests.some(h => /cyberpunk\.css$/.test(h)), '应请求 cyberpunk.css');
  assert.equal(cssRequests.filter(h => /cyberpunk\.css$/.test(h)).length, 1, '同一主题只请求一次');
  assert.equal(env.document.documentElement.dataset.theme, 'cyberpunk');
  console.log('✓ 首次加载读取 localStorage 偏好，按需加载且不重复请求');
}

// 3. 切换主题：classic → nightcity 动态加载；再切回 classic 卸载主题包
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  env.appearance.chooseTheme('nightcity');
  await tick();
  assert.ok(cssRequests.some(h => /nightcity\.css$/.test(h)));
  assert.equal(env.document.documentElement.dataset.theme, 'nightcity');
  env.appearance.chooseTheme('classic');
  await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'classic');
  assert.equal(env.headChildren.filter(l => !l.removed).length, 0, 'classic 下无挂载主题包');
  console.log('✓ 切换 nightcity 成功，切回 classic 卸载主题包');
}

// 4. 缓存：同一主题二次切换不重复请求
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  env.appearance.chooseTheme('deepdive'); await tick();
  const once = cssRequests.filter(h => /deepdive\.css$/.test(h)).length;
  env.appearance.chooseTheme('classic'); await tick();
  env.appearance.chooseTheme('deepdive'); await tick();
  const twice = cssRequests.filter(h => /deepdive\.css$/.test(h)).length;
  assert.equal(once, 1);
  assert.equal(twice, 1, '二次使用缓存，不重复请求');
  console.log('✓ Promise 缓存：重复切换不重复请求');
}

// 5. 竞态：cyberpunk(慢) 先发起，随后 eldenring(快) 后发起 → 最终落 eldenring
{
  cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  cssBehavior = 'slow';
  env.appearance.chooseTheme('cyberpunk');
  cssBehavior = 'load';
  env.appearance.chooseTheme('eldenring');
  await tick(); await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'eldenring', '最后一次选择必须生效');
  console.log('✓ 快速连续切换：最后一次选择生效（旧请求被序号丢弃）');
}

// 6. 加载失败：保留当前主题，页面不破坏
{
  cssBehavior = 'fail'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  env.appearance.chooseTheme('eldenring');
  await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'classic', '失败时保留当前主题');
  assert.ok(env.document.documentElement.style.props['--bg'], '基础变量仍在，页面不破坏');
  console.log('✓ 主题 CSS 加载失败：保留当前主题，不破坏页面');
}

// 7. 重复 apply：相同配置不重复派发事件
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  const before = env.events.length;
  env.appearance.apply(env.appearance.defaults('classic'));
  await tick();
  const afterFirst = env.events.length;
  env.appearance.apply(env.appearance.defaults('classic'));
  await tick();
  assert.equal(env.events.length, afterFirst, '相同配置跳过重复 apply');
  console.log('✓ 相同配置不重复执行 apply');
}

// 8. 预览模式：忽略 localStorage，接受 postMessage 设置
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv({ search: '?appearance-preview=1', storedPref: 'cyberpunk' });
  await tick();
  assert.equal(env.appearance.isPreview, true);
  const msgHandler = env.listeners.message?.[0];
  assert.ok(msgHandler, '预览模式挂载 message 监听');
  msgHandler({ source: env.window, data: { type: 'zfsn:appearance-preview', settings: env.appearance.defaults('deepdive') } });
  await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'deepdive', 'postMessage 下发预览主题');
  console.log('✓ 后台预览模式：postMessage 下发主题，忽略本地偏好');
}

// 9. 跨标签页 storage 事件同步
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  const storageHandler = env.listeners.storage?.[0];
  assert.ok(storageHandler);
  storageHandler({ key: 'zfsn_visitor_theme_v1', newValue: 'nightcity' });
  await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'nightcity');
  storageHandler({ key: 'zfsn_visitor_theme_v1', newValue: null });
  await tick();
  assert.equal(env.document.documentElement.dataset.theme, 'classic', '清空偏好回退站点默认');
  console.log('✓ storage 跨标签页同步正常');
}

// 10. 哈希清单：meta 提供哈希映射时，动态注入的是哈希文件名（保留 immutable 缓存）
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv({
    themeMeta: { content: '{"deepdive.css":"deepdive.79048109.css"}' }
  });
  await tick();
  env.appearance.chooseTheme('deepdive');
  await tick();
  assert.ok(/deepdive\.79048109\.css$/.test(cssRequests[0]), '应使用 meta 清单里的哈希文件名: ' + cssRequests[0]);
  console.log('✓ 主题包按哈希清单加载，保留长缓存');
}

// 11. 无清单时回退无哈希源文件（本地/测试环境）
{
  cssBehavior = 'load'; cssRequests.length = 0;
  const env = makeEnv();
  await tick();
  env.appearance.chooseTheme('eldenring');
  await tick();
  assert.ok(/eldenring\.css$/.test(cssRequests[0]) && !/[0-9a-f]{8}\.css$/.test(cssRequests[0]), '回退无哈希路径: ' + cssRequests[0]);
  console.log('✓ 无哈希清单时回退源文件路径');
}

console.log('\n全部通过：按需加载 / 缓存 / 竞态 / 失败回退 / 去重 / 预览 / 跨标签同步 / 哈希映射');
