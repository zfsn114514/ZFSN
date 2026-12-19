// ZF ASMR · PWA 安装引导 + 离线可用提示（工作单 #8）
// 自包含模块：注入样式 / 顶栏「安装 / 离线」入口 / 安装引导弹窗 / 离线横幅与提示。
// 不修改 main.js 逻辑，不触碰 /api/* 请求；仅与 sw.js 通过 postMessage 通信。

const STYLE_ID = 'asmr-pwa-style';
const HINT_KEY = 'zfsn:asmr:pwa:offline-hinted:v1';

const ua = navigator.userAgent || '';
const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(ua);
const isFirefox = /Firefox|FxiOS/i.test(ua);
const isEdge = /Edg\//i.test(ua);

const isStandalone = () => {
  try {
    if (window.matchMedia && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: minimal-ui)').matches)) return true;
  } catch (_) { /* ignore */ }
  return navigator.standalone === true;
};

// ── 运行状态 ──────────────────────────────────────────────────
let swReg = null;
let swReady = false;
let deferredPrompt = null;
let swState = { version: '', shell: { done: 0, total: 0 }, media: { done: 0, total: 0 }, warming: false };
let warmProgress = null; // { total, done, failed, active }
let warmSent = false;
let autoWarmupRequested = false;
let updateRequested = false;
let reloading = false;
let toastTimer = 0;
let els = {};

// ── 注入样式（独立维护，避免与其它并行改动抢 asmr.css）─────────
function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.pwa-btn { position: relative; }
.pwa-btn__dot { display: none; width: 7px; height: 7px; margin-left: 2px; border-radius: 50%; flex: none; }
.pwa-btn__dot.is-ready { display: inline-block; background: #3ddc84; box-shadow: 0 0 8px rgba(61, 220, 132, 0.85); }
.pwa-btn__dot.is-partial { display: inline-block; background: #ffb347; box-shadow: 0 0 8px rgba(255, 179, 71, 0.7); }
.pwa-btn.is-offline { border-color: rgba(255, 179, 71, 0.65); color: #ffd9a3; }

.pwa-offline-bar { position: fixed; top: calc(10px + env(safe-area-inset-top, 0px)); left: 50%; transform: translateX(-50%);
  z-index: 95; display: inline-flex; align-items: center; gap: 7px; max-width: calc(100vw - 24px);
  padding: 5px 13px; border-radius: 999px; border: 1px solid rgba(255, 179, 71, 0.55);
  background: rgba(24, 16, 6, 0.92); color: #ffd9a3; font-family: var(--mono, ui-monospace, Consolas, monospace);
  font-size: 11px; letter-spacing: 0.4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); pointer-events: none;
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.45); }
.pwa-offline-bar__dot { width: 7px; height: 7px; border-radius: 50%; background: #ffb347; box-shadow: 0 0 8px #ffb347; flex: none; }

.pwa-modal { position: fixed; inset: 0; z-index: 110; display: flex; align-items: center; justify-content: center;
  padding: 16px; background: rgba(3, 3, 8, 0.68); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); }
.pwa-card { width: min(520px, 100%); max-height: 90vh; overflow-y: auto; border-radius: 18px;
  border: 1px solid rgba(255, 59, 92, 0.38); background: #10101a; box-shadow: 0 26px 70px rgba(0, 0, 0, 0.68); }
.pwa-card .modal__head { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
.pwa-card .modal__head h3 { margin: 0; font-size: 15px; font-weight: 700; }
.pwa-card .modal__x { width: 28px; height: 28px; border: none; border-radius: 9px; background: transparent; color: #9a9ab5; cursor: pointer; font-size: 14px; }
.pwa-card .modal__x:hover { background: rgba(255, 255, 255, 0.08); color: #fff; }
.pwa-card .modal__body { display: flex; flex-direction: column; gap: 12px; padding: 16px 18px 6px; }
.pwa-card .modal__foot { display: flex; justify-content: flex-end; gap: 10px; padding: 14px 18px 16px; }

.pwa-status { display: flex; flex-direction: column; gap: 8px; padding: 12px 13px; border-radius: 13px;
  border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.03); }
.pwa-status__row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 12.5px; }
.pwa-status__k { color: #8f8fa8; flex: none; font-family: var(--mono, ui-monospace, Consolas, monospace); font-size: 10.5px; letter-spacing: 1px; }
.pwa-status__v { color: #e9e9f2; text-align: right; word-break: break-word; }
.pwa-status__v.is-ok { color: #7ce3a6; }
.pwa-status__v.is-warn { color: #ffcf9a; }
.pwa-bar { height: 5px; border-radius: 99px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
.pwa-bar__fill { display: block; height: 100%; width: 0%; border-radius: 99px;
  background: linear-gradient(90deg, var(--red-deep, #c81e45), var(--red, #ff3b5c));
  box-shadow: 0 0 10px rgba(255, 59, 92, 0.55); transition: width 0.25s ease; }
.pwa-bar__fill.is-ok { background: linear-gradient(90deg, #1f9d5c, #3ddc84); box-shadow: 0 0 10px rgba(61, 220, 132, 0.55); }

.pwa-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.pwa-actions .btn { padding: 8px 16px; border-radius: 11px; border: 1px solid rgba(255, 59, 92, 0.75);
  background: linear-gradient(135deg, var(--red, #ff3b5c), var(--red-deep, #c81e45)); color: #fff;
  font-size: 13px; font-weight: 600; cursor: pointer; transition: filter 0.15s, transform 0.1s, opacity 0.15s; }
.pwa-actions .btn:hover { filter: brightness(1.1); }
.pwa-actions .btn:active { transform: scale(0.97); }
.pwa-actions .btn:disabled { opacity: 0.45; cursor: default; filter: none; transform: none; }
.pwa-actions .btn--ghost { border-color: rgba(255, 255, 255, 0.16); background: transparent; color: #c9c9dc; font-weight: 500; }
.pwa-actions .btn--ghost:hover { background: rgba(255, 255, 255, 0.07); }

.pwa-guide { padding: 11px 13px; border-radius: 13px; border: 1px dashed rgba(255, 255, 255, 0.12);
  font-size: 12px; line-height: 1.7; color: #a9a9c0; }
.pwa-guide__title { margin-bottom: 4px; font-family: var(--mono, ui-monospace, Consolas, monospace);
  font-size: 10.5px; letter-spacing: 1.4px; color: var(--red-soft, #ff8fa3); }
.pwa-guide ol { margin: 0; padding-left: 18px; }
.pwa-guide b { color: #e9e9f2; font-weight: 600; }
.pwa-guide p { margin: 6px 0 0; color: #8c8ca6; }
.pwa-note { margin: 0; font-size: 12px; line-height: 1.65; color: #8c8ca6; }

.pwa-toast { position: fixed; left: 50%; bottom: 176px; z-index: 130; max-width: 88vw; padding: 9px 18px;
  border-radius: 999px; border: 1px solid rgba(255, 59, 92, 0.55); background: rgba(15, 15, 25, 0.95);
  color: #fff; font-size: 12.5px; text-align: center; pointer-events: none; opacity: 0;
  transform: translate(-50%, 8px); transition: opacity 0.2s, transform 0.2s; }
.pwa-toast.is-show { opacity: 1; transform: translate(-50%, 0); }

.pwa-update-chip { position: fixed; right: 16px; bottom: 20px; z-index: 125; display: inline-flex; align-items: center; gap: 7px;
  padding: 9px 15px; border-radius: 999px; border: 1px solid rgba(255, 59, 92, 0.8);
  background: linear-gradient(135deg, var(--red, #ff3b5c), var(--red-deep, #c81e45)); color: #fff;
  font-size: 12.5px; font-weight: 600; cursor: pointer; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
  animation: pwaPop 0.25s ease; }
.pwa-update-chip:hover { filter: brightness(1.1); }
@keyframes pwaPop { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }

@media (max-width: 860px) {
  .pwa-toast { bottom: 150px; }
  .pwa-update-chip { right: 12px; bottom: calc(14px + env(safe-area-inset-bottom, 0px)); }
}
@media (prefers-reduced-motion: reduce) {
  .pwa-bar__fill, .pwa-toast, .pwa-update-chip { transition: none !important; animation: none !important; }
}`;
  document.head.appendChild(style);
}

// ── 轻量提示 ──────────────────────────────────────────────────
function notify(text, ms = 2600) {
  if (!text) return;
  let el = document.getElementById('pwa-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pwa-toast';
    el.className = 'pwa-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-show'), ms);
}

// ── DOM：顶栏入口 / 离线横幅 / 安装引导弹窗 ─────────────────────
function buildUi() {
  // 1) 顶栏按钮：优先挂到 .stage-top__actions，缺失时退回左上角浮动按钮
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-pwa';
  btn.className = 'tbtn pwa-btn';
  btn.title = '安装 ZF ASMR 到桌面 / 离线使用';
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.innerHTML = '<span class="tbtn__ico" aria-hidden="true">📲</span><span>安装 / 离线</span><i class="pwa-btn__dot" id="pwa-btn-dot" aria-hidden="true"></i>';
  const actions = document.querySelector('.stage-top__actions');
  if (actions) actions.appendChild(btn);
  else {
    btn.style.cssText = 'position:fixed;top:12px;right:12px;z-index:90;';
    document.body.appendChild(btn);
  }

  // 2) 离线横幅
  const bar = document.createElement('div');
  bar.id = 'pwa-offline-bar';
  bar.className = 'pwa-offline-bar';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  bar.hidden = true;
  bar.innerHTML = '<span class="pwa-offline-bar__dot" aria-hidden="true"></span><span id="pwa-offline-text">当前离线 · 单机模式可正常使用</span>';
  document.body.appendChild(bar);

  // 3) 安装引导弹窗
  const modal = document.createElement('div');
  modal.id = 'pwa-modal';
  modal.className = 'modal pwa-modal';
  modal.hidden = true;
  modal.innerHTML = `
    <div class="modal__card pwa-card" role="dialog" aria-modal="true" aria-labelledby="pwa-title">
      <div class="modal__head">
        <h3 id="pwa-title">📲 安装与离线使用</h3>
        <button type="button" class="modal__x" data-pwa-close aria-label="关闭">✕</button>
      </div>
      <div class="modal__body">
        <div class="pwa-status">
          <div class="pwa-status__row">
            <span class="pwa-status__k">离线缓存</span>
            <span class="pwa-status__v" id="pwa-shell-state">检测中…</span>
          </div>
          <div class="pwa-status__row">
            <span class="pwa-status__k">声音 / 场景</span>
            <span class="pwa-status__v" id="pwa-media-state">检测中…</span>
          </div>
          <div class="pwa-bar" aria-hidden="true"><span class="pwa-bar__fill" id="pwa-media-bar"></span></div>
          <div class="pwa-status__row">
            <span class="pwa-status__k">应用状态</span>
            <span class="pwa-status__v" id="pwa-app-state">—</span>
          </div>
        </div>
        <div class="pwa-actions">
          <button type="button" class="btn" id="pwa-install-btn" hidden>安装到桌面 / 主屏幕</button>
          <button type="button" class="btn btn--ghost" id="pwa-warmup-btn">下载离线资源包</button>
        </div>
        <p class="pwa-note">安装为应用后可独立窗口全屏运行；单机模式（场景、雨雷、拟声素材、预设）断网也能用，AI 模式与多人房间需要联网。</p>
        <div class="pwa-guide" id="pwa-guide"></div>
      </div>
      <div class="modal__foot">
        <button type="button" class="btn btn--ghost" data-pwa-close>关闭</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  els = {
    btn,
    dot: btn.querySelector('#pwa-btn-dot'),
    bar,
    barText: bar.querySelector('#pwa-offline-text'),
    modal,
    shellState: modal.querySelector('#pwa-shell-state'),
    mediaState: modal.querySelector('#pwa-media-state'),
    mediaBar: modal.querySelector('#pwa-media-bar'),
    appState: modal.querySelector('#pwa-app-state'),
    installBtn: modal.querySelector('#pwa-install-btn'),
    warmupBtn: modal.querySelector('#pwa-warmup-btn'),
    guide: modal.querySelector('#pwa-guide'),
  };

  btn.addEventListener('click', openModal);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeModal(); });
  modal.querySelectorAll('[data-pwa-close]').forEach((b) => b.addEventListener('click', closeModal));
  els.installBtn.addEventListener('click', doInstall);
  els.warmupBtn.addEventListener('click', () => startWarmup(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  });
  syncConnectivity();
}

function openModal() {
  if (!els.modal) return;
  els.modal.hidden = false;
  requestState();
  render();
}
function closeModal() {
  if (els.modal) els.modal.hidden = true;
}

// ── 渲染 ──────────────────────────────────────────────────────
function currentMediaDone() {
  if (warmProgress && warmProgress.active) return warmProgress.done;
  return swState.media ? swState.media.done : 0;
}
function isWarming() {
  return !!((warmProgress && warmProgress.active) || (warmSent && swState.warming));
}

function guideHtml() {
  if (isStandalone()) {
    return '<div class="pwa-guide__title">已安装</div><p>当前正运行在独立应用窗口中。断网后仍可使用单机模式：场景底图、雨雷与拟声素材（已缓存的）、预设与本地偏好。</p>';
  }
  if (deferredPrompt) {
    return '<div class="pwa-guide__title">一键安装</div><p>点击上方「安装到桌面 / 主屏幕」，确认后 ZF ASMR 会以独立窗口打开，并出现在桌面 / 开始菜单 / 应用列表。</p>';
  }
  if (isIOS) {
    return '<div class="pwa-guide__title">iPhone / iPad · Safari</div><ol><li>点击浏览器底部（或地址栏）的「分享」按钮 <b>⬆️</b></li><li>在菜单中下滑，选择「添加到主屏幕」</li><li>点击右上角「添加」</li></ol><p>需使用 Safari 打开本页；添加到主屏幕后即可全屏运行并离线使用单机模式。</p>';
  }
  if (isAndroid) {
    return '<div class="pwa-guide__title">Android · Chrome / Edge / 系统浏览器</div><ol><li>点击浏览器右上角菜单 <b>⋮</b></li><li>选择「安装应用」或「添加到主屏幕」</li><li>确认安装</li></ol><p>若暂时没有安装选项，请先联网打开本页并等待几秒，刷新后菜单中会出现。</p>';
  }
  if (isFirefox) {
    return '<div class="pwa-guide__title">Firefox 桌面版</div><ol><li>Firefox 桌面版不提供 PWA 安装，但离线缓存照常生效</li><li>如需安装为独立应用，建议改用 Chrome / Edge 打开本页</li></ol>';
  }
  const menuName = isEdge ? '「应用」→「将此站点作为应用安装」' : '「投放、保存和分享」→「安装 ZF ASMR…」';
  return `<div class="pwa-guide__title">Chrome / Edge 桌面版</div><ol><li>点击地址栏右侧的「安装」图标并确认</li><li>或打开浏览器菜单 <b>⋮</b> → ${menuName}</li><li>安装后可从桌面 / 开始菜单直接打开</li></ol><p>若地址栏未出现安装图标：先联网完整打开本页并稍等片刻，刷新后再试。</p>`;
}

function render() {
  if (!els.modal) return;
  const shell = swState.shell || { done: 0, total: 0 };
  const media = swState.media || { done: 0, total: 0 };
  const offline = navigator.onLine === false;
  const warming = isWarming();
  const shellCached = shell.total > 0 && shell.done >= shell.total;

  // 离线横幅文案：核心壳已缓存 → 单机模式可正常使用；否则提示部分功能需联网
  if (els.bar && !els.bar.hidden && els.barText) {
    els.barText.textContent = shellCached ? '当前离线 · 单机模式可正常使用' : '当前离线 · 部分功能需联网';
  }

  // 顶栏状态点：绿 = 全部离线就绪；黄 = 核心已缓存、资源包未全
  if (els.dot) {
    els.dot.classList.toggle('is-ready', shellCached && media.total > 0 && media.done >= media.total);
    els.dot.classList.toggle('is-partial', shellCached && !(media.total > 0 && media.done >= media.total));
  }
  if (els.btn) {
    els.btn.title = shellCached
      ? (media.total > 0 && media.done >= media.total ? '离线可用已就绪 · 点击查看安装与离线设置' : '已支持离线 · 点击查看安装与离线设置')
      : '安装 ZF ASMR 到桌面 / 离线使用';
  }

  // 离线缓存
  if (!swReady || !shell.total) {
    els.shellState.textContent = ('serviceWorker' in navigator) ? '正在初始化离线缓存…' : '当前浏览器不支持 Service Worker';
    els.shellState.className = 'pwa-status__v';
  } else if (shellCached) {
    els.shellState.textContent = `核心页面已就绪（${shell.done}/${shell.total}）· v${swState.version || '—'}`;
    els.shellState.className = 'pwa-status__v is-ok';
  } else {
    els.shellState.textContent = `已缓存 ${shell.done}/${shell.total} 项`;
    els.shellState.className = 'pwa-status__v is-warn';
  }

  // 声音 / 场景资源
  const total = media.total || 0;
  const done = Math.min(total || currentMediaDone(), total || currentMediaDone());
  if (!total) {
    els.mediaState.textContent = swReady ? '清单读取中…' : '等待离线缓存初始化…';
    els.mediaState.className = 'pwa-status__v';
  } else if (warming) {
    const pct = Math.round((done / total) * 100);
    els.mediaState.textContent = `正在下载 ${pct}%（${done}/${total}）`;
    els.mediaState.className = 'pwa-status__v is-warn';
  } else if (done >= total) {
    els.mediaState.textContent = `全部已缓存（${done}/${total}）· 单机模式可完全离线`;
    els.mediaState.className = 'pwa-status__v is-ok';
  } else {
    const failed = warmProgress && !warmProgress.active && warmProgress.failed ? ` · 上次失败 ${warmProgress.failed} 项` : '';
    els.mediaState.textContent = `已缓存 ${done}/${total} · 未缓存的首次使用需联网${failed}`;
    els.mediaState.className = 'pwa-status__v';
  }
  if (els.mediaBar) {
    els.mediaBar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
    els.mediaBar.classList.toggle('is-ok', total > 0 && done >= total && !warming);
  }

  // 应用状态
  els.appState.textContent = isStandalone() ? '已作为独立应用运行' : deferredPrompt ? '可一键安装' : '可通过浏览器菜单手动安装';
  els.appState.className = 'pwa-status__v' + (isStandalone() ? ' is-ok' : '');

  // 按钮
  els.installBtn.hidden = !deferredPrompt;
  els.warmupBtn.disabled = !swReady || !total || warming || offline || done >= total;
  if (done >= total && total > 0) els.warmupBtn.textContent = '离线资源包已就绪 ✓';
  else if (warming) els.warmupBtn.textContent = `正在下载… ${Math.round((done / total) * 100)}%`;
  else if (offline) els.warmupBtn.textContent = '离线中 · 恢复联网后可下载';
  else els.warmupBtn.textContent = '下载离线资源包（约 10 MB）';

  els.guide.innerHTML = guideHtml();
}

// ── 安装 ──────────────────────────────────────────────────────
async function doInstall() {
  if (!deferredPrompt) return;
  const ev = deferredPrompt;
  deferredPrompt = null;
  try {
    ev.prompt();
    const choice = await ev.userChoice;
    if (choice && choice.outcome === 'accepted') notify('正在安装 ZF ASMR…');
    else notify('已取消安装 · 可随时从浏览器菜单安装');
  } catch (_) { /* 用户关闭或环境不支持 */ }
  render();
}

// ── Service Worker 通信 ───────────────────────────────────────
function postToSw(msg) {
  try {
    const worker = (swReg && (swReg.active || swReg.waiting)) || navigator.serviceWorker.controller;
    if (worker) worker.postMessage(msg);
  } catch (_) { /* ignore */ }
}
function requestState() {
  postToSw({ type: 'ASMR_GET_STATE' });
}

function connectionAllowsAutoWarmup() {
  if (navigator.onLine === false) return false;
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!c) return true;
  if (c.saveData) return false;
  if (/^(slow-2g|2g|3g)$/i.test(c.effectiveType || '')) return false;
  return true;
}

function startWarmup(manual) {
  if (!swReady || isWarming()) return;
  if (!navigator.onLine) {
    if (manual) notify('当前离线 · 恢复联网后再下载离线资源包');
    return;
  }
  warmSent = true;
  warmProgress = null;
  postToSw({ type: 'ASMR_WARMUP' });
  render();
}

function maybeAutoWarmup() {
  if (autoWarmupRequested || !swReady || !swState.media || !swState.media.total) return;
  if (isWarming() || swState.media.done >= swState.media.total) return;
  if (!connectionAllowsAutoWarmup()) return;
  autoWarmupRequested = true;
  startWarmup(false);
}

function maybeHintOfflineReady() {
  if (!swState.shell || !swState.media) return;
  const ready = swState.shell.total > 0 && swState.shell.done >= swState.shell.total
    && swState.media.total > 0 && swState.media.done >= swState.media.total;
  if (!ready) return;
  try {
    if (localStorage.getItem(HINT_KEY)) return;
    localStorage.setItem(HINT_KEY, '1');
  } catch (_) { return; }
  notify('离线可用已就绪 · 断网也能使用单机模式', 3200);
}

function onSwMessage(event) {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'ASMR_STATE') {
    swState = data;
    if (!data.warming) warmSent = false;
    if (data.warming) warmSent = true;
    render();
    maybeHintOfflineReady();
    maybeAutoWarmup();
  } else if (data.type === 'ASMR_WARMUP_PROGRESS') {
    warmProgress = data;
    if (!data.active) {
      warmSent = false;
      requestState();
      if (data.failed) notify(`离线资源包下载完成，${data.failed} 项失败（联网后可重试）`, 3000);
    }
    render();
  } else if (data.type === 'ASMR_SW_ACTIVATED') {
    requestState();
  }
}

// ── 新版本提示 ────────────────────────────────────────────────
function showUpdateChip(worker) {
  if (!worker || document.getElementById('pwa-update-chip')) return;
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.id = 'pwa-update-chip';
  chip.className = 'pwa-update-chip';
  chip.textContent = '🔄 发现新版本 · 点击更新';
  chip.addEventListener('click', () => {
    updateRequested = true;
    chip.remove();
    try { worker.postMessage({ type: 'ASMR_SKIP_WAITING' }); } catch (_) { location.reload(); }
  });
  document.body.appendChild(chip);
}

function watchUpdate(reg) {
  if (!reg) return;
  if (reg.waiting && navigator.serviceWorker.controller) showUpdateChip(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const nw = reg.installing;
    if (!nw) return;
    nw.addEventListener('statechange', () => {
      if (nw.state === 'installed' && navigator.serviceWorker.controller) {
        showUpdateChip(reg.waiting || nw);
      }
    });
  });
}

// ── 在线 / 离线提示 ───────────────────────────────────────────
function syncConnectivity() {
  const offline = navigator.onLine === false;
  if (els.bar) els.bar.hidden = !offline;
  if (els.btn) els.btn.classList.toggle('is-offline', offline);
  render();
}

function bindNetworkEvents() {
  window.addEventListener('online', () => {
    syncConnectivity();
    notify('网络已恢复 · AI 模式与多人房间可用');
    requestState();
    autoWarmupRequested = false;
    maybeAutoWarmup();
  });
  window.addEventListener('offline', () => {
    syncConnectivity();
    notify('已离线 · 单机模式仍可使用', 2800);
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    render();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify('已安装 ZF ASMR');
    render();
  });
}

// ── 初始化 ────────────────────────────────────────────────────
function initPwa() {
  injectStyles();
  buildUi();
  bindNetworkEvents();
  render();

  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', onSwMessage);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateRequested || reloading) return;
    reloading = true;
    location.reload();
  });
  // 与 index.html 中内联注册同一 scope；重复调用幂等，同时兜底内联被移除的情况
  navigator.serviceWorker.register('sw.js', { scope: './' })
    .then((reg) => { swReg = reg; watchUpdate(reg); return navigator.serviceWorker.ready; })
    .then((reg) => {
      swReg = reg;
      swReady = true;
      requestState();
      render();
    })
    .catch((err) => {
      console.warn('[asmr] PWA Service Worker 不可用：', err);
      render();
    });
}

try {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initPwa, { once: true });
  else initPwa();
} catch (err) {
  console.warn('[asmr] PWA 模块初始化失败：', err);
}