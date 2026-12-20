/* ══════════════════════════════════════════════════════════════
   ZF ASMR · Service Worker（PWA 离线缓存 · 工作单 #8）
   ────────────────────────────────────────────────────────────────
   作用域：/asmr/（本文件必须放在 /asmr/sw.js，scope 才是 /asmr/）
   职责：
     · 单机模式核心壳（页面 / JS / CSS / 图标 / 清单）安装时预缓存
     · 工具音频（/asmr/audio/*.mp3）与场景底图（/asmr/scenes/*.webp）
       首次使用即缓存；联网空闲时可一键 / 后台预热整包
     · 版本化缓存（缓存名带 VERSION），activate 时清理所有旧版本
     · 绝不拦截、绝不缓存 /api/*（登录、上传、房间、AI、文件接口）及
       任何带 Authorization 头 / Range 的请求
   ────────────────────────────────────────────────────────────────
   ⚠ 发布新版本、改了 asmr 前端静态文件后请递增 VERSION（并同步 pwa.js 无需改）。
   ══════════════════════════════════════════════════════════════ */

const VERSION = '1.5.0';
const CACHE_PREFIX = 'zf-asmr-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${VERSION}`;
const MEDIA_CACHE = `${CACHE_PREFIX}media-${VERSION}`;

// 作用域前缀：由 sw.js 自身位置推导 → '/asmr/'
const SCOPE = new URL('./', self.location.href).pathname;
const ORIGIN = self.location.origin;
const full = (rel) => ORIGIN + SCOPE + rel;
const SHELL_ROOT = full('');

// 单机模式核心壳：安装时预缓存。单个失败只记警告，不让整个安装失败。
// 其他同作用域静态文件（含后续新增的 JS 模块）走运行时缓存兜底。
const CORE_ASSETS = [
  '',
  'index.html',
  'manifest.webmanifest',
  'css/asmr.css',
  'css/rooms.css',
  'css/upload.css',
  'js/main.js',
  'js/engine.js',
  'js/catalog.js',
  'js/cms.js',
  'js/presets.js',
  'js/synth-tools.js',
  'js/sample-tools.js',
  'js/whisper-tools.js',
  'js/test-tones.js',
  'js/scenes.js',
  'js/scene-fx.js',
  'js/ai-mode.js',
  'js/rooms.js',
  'js/upload.js',
  'js/sleep-media.js',
  'js/visualizer.js',
  'js/pwa.js',
  'audio/manifest.json',
  'scenes/manifest.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
];

const MEDIA_RE = /^\/asmr\/(?:audio\/.+\.(?:mp3|ogg|wav|m4a)|scenes\/.+\.(?:webp|png|jpe?g))$/i;

let warming = null; // 进行中的资源包预热 Promise（防重复触发）

// ── 工具函数 ──────────────────────────────────────────────────

/**
 * 只缓存同源、200、非重定向的响应。
 * 说明：/api/*、鉴权头、Range 在上面的 fetch 入口已直接放行不接管；
 * 这里是纯静态 /asmr/ 资源，即使源站带 no-store（本地 dev 服务器常见）也允许写入离线缓存。
 */
function isCacheable(res) {
  if (!res || !res.ok || res.status !== 200 || res.type !== 'basic' || res.redirected) return false;
  return true;
}

/** 归一化缓存键：同源 + 路径，丢弃 ?v= 之类的查询串，避免同一文件多份缓存 */
function keyOf(url) {
  return url.origin + url.pathname;
}

function mediaPathOf(url) {
  return url.origin === ORIGIN && MEDIA_RE.test(url.pathname);
}

async function broadcast(payload) {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clients) {
      try { c.postMessage(payload); } catch (_) { /* 页面已关闭 */ }
    }
  } catch (_) { /* ignore */ }
}

// ── 安装：预缓存核心壳 + 自动发现 index.html / JS import 引用的额外模块 ──

async function cacheText(cache, url) {
  try {
    const hit = await cache.match(url);
    if (hit) return await hit.clone().text();
  } catch (_) { /* ignore */ }
  return '';
}

/** 从已缓存的 index.html 与 JS 模块的 import 语句递归发现同作用域静态资源 */
async function discoverFromCache(cache) {
  const extra = new Set();
  const visited = new Set();
  const jsQueue = [];

  const consider = (ref, base) => {
    let u;
    try { u = new URL(ref, base); } catch (_) { return; }
    if (u.origin !== ORIGIN) return;
    if (!u.pathname.startsWith(SCOPE)) return;
    if (u.pathname.includes('/api/')) return;
    if (!/\.(?:js|mjs|css|webmanifest|json|png|webp|svg|ico)$/i.test(u.pathname)) return;
    const key = keyOf(u);
    if (key === SHELL_ROOT || key === full('index.html')) return;
    extra.add(key);
    if (/\.m?js$/i.test(u.pathname) && !visited.has(key)) {
      visited.add(key);
      jsQueue.push(key);
    }
  };

  // 1) index.html 里的 <script src> / <link href>
  const html = (await cacheText(cache, full('index.html'))) || (await cacheText(cache, SHELL_ROOT));
  if (html) {
    const tagRe = /<(?:script|link)\b[^>]*?(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = tagRe.exec(html))) consider(m[1], SHELL_ROOT);
  }

  // 2) 已缓存 JS（核心清单 + 上面发现的）的静态 / 动态 import，递归一层层展开
  for (const rel of CORE_ASSETS) {
    const key = full(rel);
    if (/\.m?js$/i.test(key) && !visited.has(key)) {
      visited.add(key);
      jsQueue.push(key);
    }
  }
  const importRe = /(?:\bfrom\s*|import\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
  while (jsQueue.length) {
    const src = jsQueue.shift();
    const text = await cacheText(cache, src);
    if (!text) continue;
    importRe.lastIndex = 0;
    let m;
    while ((m = importRe.exec(text))) {
      const ref = m[1];
      if (!ref || (ref[0] !== '.' && ref[0] !== '/')) continue;
      consider(ref, src);
    }
  }
  return Array.from(extra);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const fetched = new Set();

    const fetchInto = async (url) => {
      if (fetched.has(url)) return;
      fetched.add(url);
      try {
        // cache:'reload' 绕过 HTTP 缓存，确保新版本拿到最新文件
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (isCacheable(res)) await cache.put(url, res);
        else if (res && res.ok) console.warn('[asmr/sw] 跳过不可缓存响应：', url, res.status, res.type);
      } catch (err) {
        console.warn('[asmr/sw] 预缓存失败：', url, err && err.message || err);
      }
    };

    await Promise.all(CORE_ASSETS.map((rel) => fetchInto(full(rel))));

    // 并行开发可能新增 JS 模块：从 index.html 与 import 关系自动补齐，无需每次手改清单
    try {
      const extra = await discoverFromCache(cache);
      await Promise.all(extra.filter((u) => !fetched.has(u)).map((u) => fetchInto(u)));
    } catch (err) {
      console.warn('[asmr/sw] 依赖发现失败（忽略）：', err);
    }
  })());
});

// ── 激活：清理旧版本缓存 + 接管现有页面 ───────────────────────

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => {
        if (k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== MEDIA_CACHE) {
          return caches.delete(k);
        }
        return false;
      }));
    } catch (err) {
      console.warn('[asmr/sw] 清理旧缓存失败：', err);
    }
    try {
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    } catch (_) { /* 不支持则忽略 */ }
    await self.clients.claim();
    await broadcast({ type: 'ASMR_SW_ACTIVATED', version: VERSION });
  })());
});

// ── 请求拦截 ──────────────────────────────────────────────────

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (_) { return; }
  if (url.origin !== ORIGIN) return;

  // ★ 绝不接管 / 缓存 API、鉴权、上传、房间、AI 接口
  if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname.includes('/api/')) return;
  // 带鉴权头或 Range 的请求直接放行
  if (req.headers.has('authorization') || req.headers.has('range')) return;
  // 只接管 /asmr/ 作用域内的静态资源
  if (!url.pathname.startsWith(SCOPE)) return;
  // Service Worker 自身脚本不拦截（浏览器更新检查必须直连）
  if (url.pathname === SCOPE + 'sw.js') return;

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigate(event));
    return;
  }
  if (mediaPathOf(url)) {
    event.respondWith(handleMedia(event, url));
    return;
  }
  event.respondWith(handleAsset(event, url));
});

// ── 页面导航：网络优先（4s 超时），离线 / 超时回落缓存壳 ──────

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('network-timeout')), ms);
    fetch(req).then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

async function handleNavigate(event) {
  const req = event.request;
  const cache = await caches.open(SHELL_CACHE);
  try {
    let res = null;
    if (self.registration.navigationPreload) {
      try { res = await event.preloadResponse; } catch (_) { res = null; }
    }
    if (!res) res = await fetchWithTimeout(req, 4000);
    if (res && res.redirected) {
      // 返回重定向响应给导航请求可能被浏览器拒绝，交给浏览器重新导航
      return Response.redirect(res.url, 302);
    }
    if (res && isCacheable(res)) {
      event.waitUntil(cache.put(SHELL_ROOT, res.clone()).catch(() => {}));
    }
    if (res) return res;
    throw new Error('empty-response');
  } catch (_) {
    const cached = (await cache.match(SHELL_ROOT)) || (await cache.match(full('index.html')));
    if (cached) return cached;
    return offlinePage();
  }
}

function offlinePage() {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ZF ASMR · 离线</title>
<style>
  html,body{height:100%;margin:0}
  body{display:flex;align-items:center;justify-content:center;background:#07070b;color:#e9e9f2;
    font:14px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:24px}
  .box{max-width:420px;text-align:center;border:1px solid rgba(255,59,92,.4);border-radius:18px;
    padding:26px 22px;background:#10101a;box-shadow:0 26px 70px rgba(0,0,0,.6)}
  h1{margin:0 0 8px;font-size:18px;color:#ff8fa3}
  p{margin:6px 0;color:#9a9ab5}
  a{display:inline-block;margin-top:14px;padding:8px 18px;border-radius:999px;background:linear-gradient(135deg,#ff3b5c,#c81e45);
    color:#fff;text-decoration:none;font-weight:600}
</style></head><body><div class="box">
<h1>ZF ASMR · 当前离线</h1>
<p>页面尚未缓存到本机，请联网后重新打开一次 <b>/asmr/</b>，之后单机模式即可离线使用。</p>
<a href="${SCOPE}">重新加载</a>
</div></body></html>`;
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// ── 音频 / 场景图：缓存优先（首次命中网络后写入媒体缓存） ─────

async function handleMedia(event, url) {
  const cache = await caches.open(MEDIA_CACHE);
  const key = keyOf(url);
  const cached = await cache.match(key);
  if (cached) return cached;
  try {
    const res = await fetch(event.request);
    if (isCacheable(res)) {
      event.waitUntil(cache.put(key, res.clone()).catch(() => {}));
    }
    return res;
  } catch (_) {
    // 离线且还没缓存到本机：明确返回 504，避免请求长时间挂起
    return new Response('', { status: 504, statusText: 'Offline (not cached)' });
  }
}

// ── 其余同作用域静态资源（JS / CSS / 图标 / JSON）：SWR ────────

async function handleAsset(event, url) {
  const cache = await caches.open(SHELL_CACHE);
  const key = keyOf(url);
  const cached = await cache.match(key);
  const refresh = fetch(event.request).then(async (res) => {
    if (isCacheable(res)) {
      try { await cache.put(key, res.clone()); } catch (_) { /* 配额等异常忽略 */ }
    }
    return res;
  });
  if (cached) {
    // 先返回缓存保证快 / 离线可用，后台静默刷新，下次访问生效
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  try {
    return await refresh;
  } catch (_) {
    return new Response('', { status: 504, statusText: 'Offline (not cached)' });
  }
}

// ── 媒体清单（从缓存 / 网络读取两份 JSON 清单，动态得到音频 + 场景 URL）──

async function readCachedJson(rel) {
  try {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(full(rel));
    if (hit) return await hit.json();
  } catch (_) { /* ignore */ }
  try {
    const res = await fetch(full(rel));
    if (res.ok) return await res.json();
  } catch (_) { /* ignore */ }
  return null;
}

async function getMediaList() {
  const out = new Set();
  const audio = await readCachedJson('audio/manifest.json');
  if (audio && Array.isArray(audio.tools)) {
    for (const t of audio.tools) {
      const files = Array.isArray(t && t.files) ? t.files : [];
      for (const f of files) {
        if (f && typeof f.path === 'string') {
          out.add(full('audio/' + f.path.replace(/^\/+/, '')));
        }
      }
    }
  }
  const scenes = await readCachedJson('scenes/manifest.json');
  if (scenes) {
    const files = [];
    if (Array.isArray(scenes.scenes)) {
      for (const s of scenes.scenes) if (s && typeof s.file === 'string') files.push(s.file);
    }
    if (!files.length && scenes.byScene && typeof scenes.byScene === 'object') {
      for (const v of Object.values(scenes.byScene)) if (typeof v === 'string') files.push(v);
    }
    for (const f of files) out.add(full('scenes/' + f.replace(/^\/+/, '')));
  }
  return Array.from(out);
}

// ── 状态查询 + 资源包预热（页面通过 postMessage 触发） ────────

async function getState() {
  const shell = await caches.open(SHELL_CACHE);
  const media = await caches.open(MEDIA_CACHE);
  let shellDone = 0;
  for (const rel of CORE_ASSETS) {
    if (await shell.match(full(rel))) shellDone++;
  }
  const list = await getMediaList();
  let mediaDone = 0;
  for (const url of list) {
    if (await media.match(url)) mediaDone++;
  }
  return {
    type: 'ASMR_STATE',
    version: VERSION,
    shell: { done: shellDone, total: CORE_ASSETS.length },
    media: { done: mediaDone, total: list.length },
    warming: !!warming,
  };
}

async function warmupMedia() {
  if (warming) return warming;
  warming = (async () => {
    const list = await getMediaList();
    const total = list.length;
    const cache = await caches.open(MEDIA_CACHE);
    const missing = [];
    let done = 0;
    for (const url of list) {
      if (await cache.match(url)) done++;
      else missing.push(url);
    }
    let failed = 0;
    await broadcast({ type: 'ASMR_WARMUP_PROGRESS', total, done, failed, active: true });

    const queue = missing.slice();
    const CONCURRENCY = 3;
    const worker = async () => {
      while (queue.length) {
        const url = queue.shift();
        try {
          const res = await fetch(new Request(url, { cache: 'force-cache' }));
          if (isCacheable(res)) await cache.put(url, res.clone());
          else failed++;
        } catch (_) {
          failed++;
        }
        done++;
        await broadcast({ type: 'ASMR_WARMUP_PROGRESS', total, done, failed, active: true });
      }
    };
    const n = Math.min(CONCURRENCY, Math.max(1, queue.length));
    await Promise.all(Array.from({ length: n }, () => worker()));
    await broadcast({ type: 'ASMR_WARMUP_PROGRESS', total, done, failed, active: false });
    return { total, done, failed };
  })().catch((err) => {
    console.warn('[asmr/sw] 离线资源包预热失败：', err);
    return null;
  }).finally(() => { warming = null; });
  return warming;
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ASMR_GET_STATE') {
    event.waitUntil((async () => {
      const state = await getState();
      if (event.source && event.source.postMessage) {
        try { event.source.postMessage(state); } catch (_) { await broadcast(state); }
      } else {
        await broadcast(state);
      }
    })());
  } else if (msg.type === 'ASMR_WARMUP') {
    event.waitUntil(warmupMedia());
  } else if (msg.type === 'ASMR_SKIP_WAITING') {
    self.skipWaiting();
  }
});