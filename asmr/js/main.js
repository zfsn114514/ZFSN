// ZF ASMR · 单人核心交互（#1）
// 交互规则：工具栏点选=拿着跟随；工作区左键按住=使用（instant 型每次按下触发一次），松开停止；
// 右键=放置在该位置并自动持续使用；已放置工具左键=开关、右键=拿起；拿着工具点工具栏=放回；
// 滚轮调节手里/悬停工具速度 0.5x–1.5x；放置横向位置决定声像；点击工具齿轮=音量/速度弹窗；
// 右上角设备按钮切换输出扬声器（setSinkId）与输入麦克风（getUserMedia）；小音箱让麦克风只从音箱位置出声；
// 触屏：长按=右键（拿着时放置 / 已放置时拿起），速度用弹窗滑块。

import { AudioEngine, clamp } from './engine.js';
import { loadTools, groupTools, getActiveCategories } from './catalog.js';
import { getCmsConfig, applyCmsContent, applySceneConfig } from './cms.js';
import {
  loadPresets, savePresets, normalizePreset, encodeShareCode, decodeShareCode, uniquePresetName,
  buildShareUrl, extractShareCode, readPresetCodeFromHref, normalizeAiPrefs, PRESET_QUERY_PARAM,
} from './presets.js';
import {
  SleepController, SLEEP_PRESETS, SLEEP_MIN_MINUTES, SLEEP_MAX_MINUTES,
  parseSleepMinutes, formatRemaining, createMediaSession, initAudioSessionType,
} from './sleep-media.js';
import { createVisualizer, computePanEnergy } from './visualizer.js';

const $ = (sel, root = document) => root.querySelector(sel);
const STORE_KEY = 'zfsn:asmr:prefs:v1';
const SPEAKER_HINT_KEY = 'zfsn:asmr:speaker-hint-shown:v1';
const ONBOARDING_KEY = 'zfsn:asmr:onboarding:v1';
const RECENT_MAX = 12;
const SPEED_MIN = 0.5, SPEED_MAX = 1.5, SPEED_STEP = 0.05;
const LONG_PRESS_MS = 480;

const engine = new AudioEngine();

const state = {
  tools: [],
  toolById: new Map(),
  cats: [],
  activeCat: null,
  held: null,          // { toolId, chain, using, volume, speed, variant }
  placed: [],          // [{ uid, toolId, x, y, on, chain, el }]
  nsfwConfirmed: false,
  mode: 'single',
  locked: false,       // AI 模式运行中锁定手动操作
  aiStatus: null,      // AI 模式的「AI 正在…」状态文案
  pointer: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  scene: null,         // 由场景模块挂载
  rooms: null,         // 由多人模块挂载
  ai: null,            // 由 AI 模式模块挂载
  listener: false,     // 多人房间听者：本地环境底噪静音，只播远端混音
  mirror: null,        // 听者镜像：作者下发的展示快照（分类 / 光标 / 手持 / 弹窗）
  mirrorStatus: null,  // 听者镜像：顶部状态文案（作者正在做什么）
  sleep: null,         // 睡眠定时控制器
  media: null,         // Media Session 控制器
  viz: null,           // 声景可视化控制器
  userActivated: false, // 用户是否已通过手势解锁过音频
  ctxEverRunning: false,
  interrupted: false,  // 音频被系统中断、待恢复
  onboardingStep: 0,
  zen: false,          // 纯享模式
  vizSmooth: 0,
};

let prefs = loadPrefs();
let uidSeq = 0;

function loadPrefs() {
  const def = { tool: {}, ear: { L: 1, R: 1 }, master: 0.85, nsfw: false, scene: '', amb: 1, favorites: [], recent: [], viz: true };
  const cleanIds = (arr, max) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const x of arr) {
      if (typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x) && !out.includes(x)) out.push(x);
      if (out.length >= max) break;
    }
    return out;
  };
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return def;
    return {
      tool: raw.tool && typeof raw.tool === 'object' ? raw.tool : {},
      ear: { L: clamp(Number(raw.ear?.L ?? 1), 0, 1.5), R: clamp(Number(raw.ear?.R ?? 1), 0, 1.5) },
      master: clamp(Number(raw.master ?? 0.85), 0, 1.5),
      nsfw: !!raw.nsfw,
      scene: typeof raw.scene === 'string' ? raw.scene : '',
      amb: clamp(Number(raw.amb ?? 1), 0, 1.5),
      favorites: cleanIds(raw.favorites, 200),
      recent: cleanIds(raw.recent, RECENT_MAX),
      viz: raw.viz !== false,
    };
  } catch { return def; }
}
function savePrefs() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(prefs)); } catch {}
}
function isRandomVariantTool(tool) {
  return !!(tool && tool.randomVariant && tool.kind === 'sample' && !tool.special
    && Array.isArray(tool.variants) && tool.variants.length > 1);
}
function toolMaxVolume(id) {
  const t = state.toolById?.get?.(id);
  const mv = t && Number.isFinite(t.maxVolume) ? t.maxVolume : 1.2;
  return clamp(mv, 0.1, 1.5);
}
function toolPref(id) {
  const p = prefs.tool[id] || {};
  const tool = state.toolById.get(id);
  const defVolume = Number.isFinite(tool?.defaultVolume) ? tool.defaultVolume : 0.8;
  const defSpeed = Number.isFinite(tool?.defaultSpeed) ? tool.defaultSpeed : 1;
  return {
    volume: clamp(Number(p.volume ?? defVolume), 0, toolMaxVolume(id)),
    speed: clamp(Number(p.speed ?? defSpeed), SPEED_MIN, SPEED_MAX),
    variant: p.variant ?? null,
  };
}
function setToolPref(id, patch) {
  const next = { ...toolPref(id), ...patch };
  const tool = state.toolById.get(id);
  const defVolume = Number.isFinite(tool?.defaultVolume) ? tool.defaultVolume : 0.8;
  const defSpeed = Number.isFinite(tool?.defaultSpeed) ? tool.defaultSpeed : 1;
  next.volume = clamp(Number(next.volume ?? defVolume), 0, toolMaxVolume(id));
  next.speed = clamp(Number(next.speed ?? defSpeed), SPEED_MIN, SPEED_MAX);
  prefs.tool[id] = next;
  if (prefs.tool[id].variant == null) delete prefs.tool[id].variant;
  savePrefs();
}

// ── 收藏 / 最近使用 ─────────────────────────────────────────────────
function isFavorite(id) { return prefs.favorites.includes(id); }
function toggleFavorite(id) {
  const tool = state.toolById.get(id);
  if (!tool) return;
  const idx = prefs.favorites.indexOf(id);
  if (idx >= 0) prefs.favorites.splice(idx, 1);
  else prefs.favorites.unshift(id);
  savePrefs();
  if (state.activeCat === 'fav') renderPanel();
  else refreshToolCards();
  showToast(`${idx >= 0 ? '已取消收藏' : '已收藏'}「${tool.name}」`, 1000);
}
function markRecent(id) {
  if (!id || !state.toolById.has(id)) return;
  const next = [id, ...prefs.recent.filter((x) => x !== id)].slice(0, RECENT_MAX);
  prefs.recent = next;
  savePrefs();
}

// ── DOM ───────────────────────────────────────────────────────────
const workspace = $('#workspace');
const placedLayer = $('#placed-layer');
const toolbar = $('#toolbar');
const catsEl = $('#tool-cats');
const panelEl = $('#tool-panel');
const ghost = $('#held-ghost');
const ghostIcon = $('#held-icon');
const ghostName = $('#held-name');
const ghostBadge = $('#held-badge');
const popover = $('#popover');
const toastEl = $('#toast');
const flashEl = $('#flash');
const statusText = $('#status-text');
const statusDot = $('#status-dot');
const headset = $('#headset');
const sceneLayer = $('#scene-layer');
const sceneFxCanvas = $('#scene-fx');
const vizCanvas = $('#viz-canvas');
const ghostTrailLayer = $('#ghost-trail-layer');
const speedDial = $('#speed-dial');
const speedDialVal = $('#speed-dial-val');
const sleepMoon = $('#sleep-moon');
const sleepMoonTime = $('#sleep-moon-time');
const sleepMoonProg = $('#sleep-moon-prog');
const sceneTransition = $('#scene-transition');
const sceneBadgeName = $('#scene-badge-name');
const sceneBadgeMeta = $('#scene-badge-meta');
const headsetRingLvl = $('#headset-ring-lvl');
const headsetBars = $('#headset-bars');
const zenExit = $('#zen-exit');

// ── Toast ─────────────────────────────────────────────────────────
let toastTimer = null;
function showToast(text, ms = 1400) {
  if (!text) return;
  toastEl.textContent = text;
  toastEl.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), ms);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pct(v) { return `${Math.round(v * 100)}%`; }

// ── 坐标 / 声像 ──────────────────────────────────────────────────
function workspaceRect() { return workspace.getBoundingClientRect(); }
function panFromClientX(clientX) {
  const r = workspaceRect();
  const x = clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
  return clamp((x - 0.5) * 2, -1, 1);
}
function panLabel(pan) {
  if (pan < -0.08) return `左 ${Math.round(Math.abs(pan) * 100)}%`;
  if (pan > 0.08) return `右 ${Math.round(pan * 100)}%`;
  return '居中';
}

// ── 工具栏：分类 & 工具卡片 ───────────────────────────────────────
// 工具栏快捷入口（不是真实工具分类，仅用于过滤展示）
const SPECIAL_TABS = [
  { id: 'fav', name: '收藏', icon: '⭐', special: true },
  { id: 'recent', name: '最近', icon: '🕘', special: true },
];

function renderCats() {
  catsEl.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const c of [...SPECIAL_TABS, ...state.cats]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tool-cat${c.id === state.activeCat ? ' is-active' : ''}${c.nsfw ? ' is-nsfw' : ''}${c.special ? ' tool-cat--special' : ''}`;
    btn.dataset.cat = c.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', c.id === state.activeCat ? 'true' : 'false');
    if (c.id === 'fav') btn.title = '收藏的工具';
    else if (c.id === 'recent') btn.title = '最近拿取 / 放置过的工具';
    btn.innerHTML = `<span class="tool-cat__ico">${escapeHtml(c.icon || '')}</span><span>${escapeHtml(c.name)}</span>`;
    btn.addEventListener('click', () => selectCategory(c.id));
    frag.appendChild(btn);
  }
  catsEl.appendChild(frag);
}

const catRenderers = new Map(); // 自定义分类面板渲染器（#6「我的音频」等）

/** 收藏 / 最近使用面板 */
function renderSpecialPanel(kind) {
  panelEl.classList.remove('is-scene');
  const ids = kind === 'fav' ? prefs.favorites : prefs.recent;
  const tools = ids.map((id) => state.toolById.get(id)).filter(Boolean);
  if (!tools.length) {
    panelEl.innerHTML = `<div class="tool-empty">${kind === 'fav'
      ? '还没有收藏：点击工具卡片左上角的 ☆ 即可收藏，常用工具会出现在这里'
      : '还没有最近使用：拿取或放置过的工具会自动记录在这里'}</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  for (const t of tools) frag.appendChild(createToolCard(t));
  panelEl.appendChild(frag);
}

function renderPanel() {
  renderPanelInner();
  // 镜像卡片高亮（听者跟随作者时）需在每次重渲染后重新应用
  applyMirrorDecorations();
}

function renderPanelInner() {
  panelEl.innerHTML = '';
  if (state.activeCat === 'fav' || state.activeCat === 'recent') {
    renderSpecialPanel(state.activeCat);
    return;
  }
  const c = state.cats.find((x) => x.id === state.activeCat);
  if (!c) return;
  panelEl.classList.toggle('is-scene', !!c.scene);
  if (c.scene) {
    // 场景分类由 scene 控制器接管渲染
    if (state.scene?.renderPanel) {
      state.scene.renderPanel(panelEl);
      return;
    }
    panelEl.innerHTML = `<div class="tool-empty">场景系统加载中…（白天 / 黑夜 × 晴 · 小雨 · 中雨 · 大雨 · 雷雨 · 雪）</div>`;
    return;
  }
  if (catRenderers.has(c.id)) {
    // 自定义面板（如「我的音频」带上传按钮）
    const host = document.createElement('div');
    host.className = 'tool-custom';
    panelEl.appendChild(host);
    catRenderers.get(c.id)(host);
    return;
  }
  if (!c.tools.length) {
    panelEl.innerHTML = `<div class="tool-empty">该分类暂无可用工具</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  for (const t of c.tools) frag.appendChild(createToolCard(t));
  panelEl.appendChild(frag);
}

function createToolCard(tool) {
  const pf = toolPref(tool.id);
  const fav = isFavorite(tool.id);
  const card = document.createElement('div');
  card.className = `tool-card${state.held?.toolId === tool.id ? ' is-held' : ''}${tool.nsfw ? ' is-nsfw' : ''}${fav ? ' is-fav' : ''}`;
  card.dataset.id = tool.id;
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `${tool.name}：点击拿取`);
  card.title = tool.desc || `${tool.name} · 点击拿取，右键放置，滚轮调速`;
  card.innerHTML = `
    <span class="tool-card__icon">${escapeHtml(tool.icon || '🎛')}</span>
    <span class="tool-card__name">${escapeHtml(tool.name)}</span>
    <span class="tool-card__meta" data-meta></span>
    <button type="button" class="tool-card__fav" title="收藏 / 取消收藏" aria-label="${escapeHtml(tool.name)} 收藏" aria-pressed="${fav ? 'true' : 'false'}">${fav ? '★' : '☆'}</button>
    <button type="button" class="tool-card__vol" title="音量 / 速度 / 变体" aria-label="${escapeHtml(tool.name)} 的音量与速度">⚙</button>
  `;
  updateCardMeta(card, pf);
  const metaEl = $('[data-meta]', card);

  card.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.tool-card__vol')) return;
    if (e.target.closest('.tool-card__fav')) return;
    if (e.button === 0 || e.pointerType === 'touch') {
      e.preventDefault();
      pickUpTool(tool.id);
    }
  });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickUpTool(tool.id); }
  });
  const favBtn = $('.tool-card__fav', card);
  favBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  favBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.locked) { showToast(state.listener ? '听者模式下仅可观看作者操作' : 'AI 模式运行中，工具栏已锁定', 1400); return; }
    toggleFavorite(tool.id);
  });
  const volBtn = $('.tool-card__vol', card);
  volBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  volBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openToolPopover({ kind: 'tool', tool }, volBtn);
  });
  card.addEventListener('wheel', (e) => {
    // 由全局 wheel 统一处理（避免重复触发）
  }, { passive: true });
  return card;
}

function updateCardMeta(card, pf) {
  const metaEl = card.querySelector('[data-meta]');
  if (!metaEl) return;
  const parts = [];
  if (Math.abs(pf.speed - 1) > 0.001) parts.push(`${pf.speed.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`);
  if (Math.abs(pf.volume - 0.8) > 0.01) parts.push(`🔉${Math.round(pf.volume * 100)}`);
  metaEl.textContent = parts.join(' · ');
}

function refreshToolCards() {
  for (const card of panelEl.querySelectorAll('.tool-card')) {
    const id = card.dataset.id;
    card.classList.toggle('is-held', state.held?.toolId === id);
    const fav = isFavorite(id);
    card.classList.toggle('is-fav', fav);
    const favBtn = card.querySelector('.tool-card__fav');
    if (favBtn) {
      favBtn.textContent = fav ? '★' : '☆';
      favBtn.setAttribute('aria-pressed', fav ? 'true' : 'false');
    }
    updateCardMeta(card, toolPref(id));
  }
}

function selectCategory(id) {
  if (state.locked) {
    showToast(state.listener ? '听者模式下跟随作者分类' : 'AI 模式运行中，工具栏已锁定', 1400);
    return;
  }
  if (id === 'fav' || id === 'recent') {
    state.activeCat = id;
    renderCats();
    renderPanel();
    notifyStateChange('category');
    return;
  }
  const c = state.cats.find((x) => x.id === id);
  if (!c) return;
  if (c.nsfw && !state.nsfwConfirmed) {
    openNsfwGate(() => {
      state.nsfwConfirmed = true;
      prefs.nsfw = true;
      savePrefs();
      state.activeCat = id;
      renderCats();
      renderPanel();
      notifyStateChange('category');
    });
    return;
  }
  state.activeCat = id;
  renderCats();
  renderPanel();
  notifyStateChange('category');
}

// ── 拿着工具（held）─────────────────────────────────────────────────
function showGhost() {
  const held = state.held;
  if (!held) { ghost.hidden = true; clearGhostTrails(); return; }
  const tool = state.toolById.get(held.toolId);
  ghostIcon.textContent = tool.icon || '🎛';
  ghostName.textContent = tool.name;
  ghost.hidden = false;
  moveGhost(state.pointer.x, state.pointer.y);
}

// 半透明悬浮拖影：移动时在幽灵身后留下几枚快速消散的图标残影
let lastTrailAt = 0;
const trailNodes = [];
function clearGhostTrails() {
  while (trailNodes.length) { try { trailNodes.pop().remove(); } catch {} }
}
function spawnGhostTrail(x, y) {
  if (!ghostTrailLayer || !state.held) return;
  const now = performance.now();
  if (now - lastTrailAt < 58) return;
  lastTrailAt = now;
  const tool = state.toolById.get(state.held.toolId);
  const n = document.createElement('span');
  n.className = 'ghost-trail';
  n.textContent = tool?.icon || '🎛';
  n.style.transform = `translate3d(${Math.round(x + 16)}px, ${Math.round(y + 14)}px, 0)`;
  ghostTrailLayer.appendChild(n);
  trailNodes.push(n);
  while (trailNodes.length > 7) { try { trailNodes.shift().remove(); } catch {} }
  setTimeout(() => {
    n.classList.add('is-gone');
    setTimeout(() => { try { n.remove(); } catch {} const i = trailNodes.indexOf(n); if (i >= 0) trailNodes.splice(i, 1); }, 420);
  }, 40);
}

function moveGhost(x, y) {
  ghost.style.transform = `translate3d(${Math.round(x + 16)}px, ${Math.round(y + 14)}px, 0)`;
  spawnGhostTrail(x, y);
}

function pickUpTool(toolId) {
  if (state.locked) { showToast(state.listener ? '听者模式下仅可观看作者操作' : 'AI 模式运行中，工具栏已锁定', 1400); return; }
  const tool = state.toolById.get(toolId);
  if (!tool) return;
  if (tool.nsfw && !state.nsfwConfirmed) { selectCategory(tool.category); return; }
  if (state.held) putBackHeld(true);
  ensureTransportPlay();
  engine.resume();
  const pf = toolPref(tool.id);
  // 随机变体工具忽略本地旧变体偏好，起播时再随机抽取
  const variant = isRandomVariantTool(tool) ? undefined : (pf.variant ?? undefined);
  const chain = engine.createChain(tool, { volume: pf.volume, speed: pf.speed, variant });
  state.held = { toolId: tool.id, chain, using: false, volume: pf.volume, speed: pf.speed, variant: chain.variant };
  markRecent(tool.id);
  showGhost();
  refreshToolCards();
  updateStatus();
}

function putBackHeld(silent = false) {
  const held = state.held;
  if (!held) return;
  held.using = false;
  try { held.chain.dispose(); } catch {}
  state.held = null;
  ghost.hidden = true;
  ghost.classList.remove('is-using');
  document.body.classList.remove('is-using');
  clearGhostTrails();
  refreshToolCards();
  updateStatus();
  if (!silent) showToast('已放回工具栏');
}

// ── 放置（placed instances）─────────────────────────────────────────
function createPlacedEl(item) {
  const tool = state.toolById.get(item.toolId) || { name: item.toolId, icon: '🎛' };
  const el = document.createElement('div');
  el.className = `placed${item.on ? ' is-on' : ''}`;
  el.dataset.uid = item.uid;
  el.style.left = `${(item.x * 100).toFixed(2)}%`;
  el.style.top = `${(item.y * 100).toFixed(2)}%`;
  el.title = `${tool.name} · 左键开关 · 右键拿起 · 滚轮调速`;
  el.innerHTML = `
    <span class="placed__glow" aria-hidden="true"></span>
    <span class="placed__halo" aria-hidden="true"></span>
    <span class="placed__waves" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="placed__icon" aria-hidden="true">${escapeHtml(tool.icon || '🎛')}</span>
    <span class="placed__name">${escapeHtml(tool.name)}</span>
    <button type="button" class="placed__badge" title="音量 / 速度 / 变体" aria-label="${escapeHtml(tool.name)} 设置">⚙</button>
  `;

  let lpTimer = null;
  const clearLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };

  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (state.locked) { showToast(state.listener ? '听者模式下仅可观看作者操作' : 'AI 模式运行中，当前为自动调度', 1200); return; }
    if (item._mirror) return; // 只读镜像项：不可交互
    if (e.target.closest('.placed__badge')) return;
    if (e.button === 2) { e.preventDefault(); pickupPlaced(item); return; }
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    if (e.pointerType === 'touch') {
      clearLp();
      lpTimer = setTimeout(() => {
        lpTimer = null;
        item._suppressTap = true;
        pickupPlaced(item);
      }, LONG_PRESS_MS);
    } else {
      togglePlaced(item);
    }
  });
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') return;
    if (item._suppressTap) { item._suppressTap = false; clearLp(); return; }
    if (lpTimer) { clearLp(); togglePlaced(item); }
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') clearLp(); // 手指滑动 = 取消长按
  });
  el.addEventListener('pointercancel', () => { clearLp(); item._suppressTap = false; });
  el.addEventListener('pointerleave', () => { clearLp(); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  const badge = $('.placed__badge', el);
  badge.addEventListener('pointerdown', (e) => e.stopPropagation());
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openToolPopover({ kind: 'placed', item }, badge);
  });
  return el;
}

function removePlacedByUid(uid) {
  const item = state.placed.find((p) => p.uid === uid);
  if (!item) return false;
  const mirror = !!item._mirror;
  try { item.chain.dispose(); } catch {}
  try { item.el.remove(); } catch {}
  state.placed = state.placed.filter((p) => p !== item);
  // 镜像项：静默移除（不派发同步事件；仅在镜像态刷新顶部状态）
  if (mirror) { if (state.mirror) updateStatus(true); }
  else { updateStatus(); notifyStateChange('remove'); }
  return true;
}

/** 已放置项的统一句柄（placeTool / updatePlaced 共用；mirror 项只切视觉、不发声、不回环通知） */
function makePlacedHandle(item) {
  if (item._handle) return item._handle;
  const isMirror = () => !!item._mirror;
  const refresh = () => { if (!isMirror() || state.mirror) updateStatus(true); };
  const h = {
    uid: item.uid,
    toolId: item.toolId,
    get item() { return item; },
    get mirror() { return !!item._mirror; },
    setOn(on) {
      const want = !!on;
      if (item.on === want) { item.el?.classList.toggle('is-on', want); return; }
      if (!isMirror()) {
        if (want) { ensureTransportPlay(); item.chain.start(); } else item.chain.stop();
      }
      item.on = want;
      item.el?.classList.toggle('is-on', want);
      refresh();
      if (!isMirror()) notifyStateChange('set-on');
    },
    setVolume(v) { item.chain.setVolume(isMirror() ? 0 : v); if (!isMirror()) notifyStateChange('set-volume'); },
    setSpeed(v) { item.chain.setSpeed(v); if (!isMirror()) notifyStateChange('set-speed'); },
    setPan(pan) { item.chain.setPan(pan); if (!isMirror()) notifyStateChange('set-pan'); },
    setVariant(id) { item.chain.setVariant(id); if (!isMirror()) notifyStateChange('set-variant'); },
    remove() { return removePlacedByUid(item.uid); },
  };
  item._handle = h;
  return h;
}

/** 生成不与现有实例冲突的本地 uid（外部同步可能已占用 pN） */
function nextPlacedUid() {
  let uid = '';
  do { uid = `p${++uidSeq}`; } while (state.placed.some((p) => p && p.uid === uid));
  return uid;
}

function togglePlaced(item) {
  if (!item || item._mirror) return;
  item.on = !item.on;
  item.el.classList.toggle('is-on', item.on);
  if (item.on) { ensureTransportPlay(); item.chain.start(); } else item.chain.stop();
  updateStatus();
  notifyStateChange('toggle');
  showToast(`${item.on ? '开启' : '关闭'} ${state.toolById.get(item.toolId)?.name || ''}`.trim(), 900);
}

function pickupPlaced(item) {
  if (!item || item._mirror) return;
  item.chain.stop();
  item.chain.unlockRandomVariant?.();
  item.chain.setPan(0);
  item.el.remove();
  state.placed = state.placed.filter((p) => p !== item);
  state.held = {
    toolId: item.toolId,
    chain: item.chain,
    using: false,
    volume: item.chain.volume,
    speed: item.chain.speed,
    variant: item.chain.variant,
  };
  showGhost();
  refreshToolCards();
  updateStatus();
  notifyStateChange('pickup');
  showToast('已拿起，右键放置');
}

function placeHeldAt(clientX, clientY) {
  const held = state.held;
  if (!held) return;
  const r = workspaceRect();
  if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return;
  const x = clamp((clientX - r.left) / Math.max(1, r.width), 0.04, 0.96);
  const y = clamp((clientY - r.top) / Math.max(1, r.height), 0.1, 0.92);
  held.chain.stop();
  held.chain.setPan(clamp((x - 0.5) * 2, -1, 1));
  const item = {
    uid: nextPlacedUid(),
    toolId: held.toolId,
    x, y,
    on: true,
    chain: held.chain,
  };
  item.el = createPlacedEl(item);
  placedLayer.appendChild(item.el);
  state.placed.push(item);
  state.held = null;
  ghost.hidden = true;
  ghost.classList.remove('is-using');
  document.body.classList.remove('is-using');
  clearGhostTrails();
  ensureTransportPlay();
  item.chain.start();
  markRecent(item.toolId);
  refreshToolCards();
  updateStatus();
  notifyStateChange('place');
  const tool = state.toolById.get(item.toolId);
  showToast(`已放置 ${tool?.name || ''} · ${panLabel(item.chain.pan)}`);
}

function startHeldUse(clientX) {
  const held = state.held;
  if (!held || held.using) return;
  ensureTransportPlay();
  engine.resume();
  held.using = true;
  ghost.classList.add('is-using');
  document.body.classList.add('is-using');
  held.chain.setPan(panFromClientX(clientX));
  if (held.chain.isInstant) held.chain.trigger();
  else held.chain.start();
  updateStatus();
}

function endHeldUse() {
  const held = state.held;
  if (!held || !held.using) return;
  held.using = false;
  ghost.classList.remove('is-using');
  document.body.classList.remove('is-using');
  held.chain.stop();
  updateStatus();
}

// ── 速度调节 ────────────────────────────────────────────────────────
// 滚轮调速时的环形速度表（跟随光标附近短暂出现）
let speedDialTimer = null;
function showSpeedDial(speed) {
  if (!speedDial) return;
  const p = clamp((speed - SPEED_MIN) / (SPEED_MAX - SPEED_MIN), 0, 1);
  const x = clamp(state.pointer.x + 28, 70, window.innerWidth - 70);
  const y = clamp(state.pointer.y - 64, 84, window.innerHeight - 84);
  speedDial.style.setProperty('--spd', p.toFixed(3));
  speedDial.style.transform = `translate3d(${Math.round(x - 44)}px, ${Math.round(y - 44)}px, 0)`;
  if (speedDialVal) speedDialVal.textContent = `${Math.round(speed * 100)}%`;
  speedDial.hidden = false;
  speedDial.classList.add('is-show');
  clearTimeout(speedDialTimer);
  speedDialTimer = setTimeout(() => {
    speedDial.classList.remove('is-show');
    setTimeout(() => { if (!speedDial.classList.contains('is-show')) speedDial.hidden = true; }, 220);
  }, 900);
}

function applySpeedToast(speed) {
  showToast(`速度 ${Math.round(speed * 100)}%`, 800);
  showSpeedDial(speed);
}

function adjustSpeedTarget(target, deltaY) {
  const dir = deltaY < 0 ? 1 : -1;
  if (target.kind === 'held') {
    const held = state.held;
    if (!held) return;
    const next = Math.round(clamp(held.speed + dir * SPEED_STEP, SPEED_MIN, SPEED_MAX) * 100) / 100;
    held.speed = next;
    held.chain.setSpeed(next);
    setToolPref(held.toolId, { speed: next });
    applySpeedToast(next);
    refreshToolCards();
  } else if (target.kind === 'placed') {
    const item = target.item;
    const next = Math.round(clamp(item.chain.speed + dir * SPEED_STEP, SPEED_MIN, SPEED_MAX) * 100) / 100;
    item.chain.setSpeed(next);
    setToolPref(item.toolId, { speed: next });
    applySpeedToast(next);
    refreshToolCards();
    notifyStateChange('speed');
  } else if (target.kind === 'tool') {
    const pf = toolPref(target.toolId);
    const next = Math.round(clamp(pf.speed + dir * SPEED_STEP, SPEED_MIN, SPEED_MAX) * 100) / 100;
    setToolPref(target.toolId, { speed: next });
    applySpeedToast(next);
    refreshToolCards();
    notifyStateChange('speed');
  }
}

// ── 弹窗系统（popover）─────────────────────────────────────────────
let popoverClose = null;
let popoverToolId = null;
// 当前打开的工具参数弹窗上下文（作者侧镜像同步用）：{ kind, toolId, uid, getState }
let popoverCtx = null;
function closePopover() {
  popoverCtx = null;
  if (popover.hidden) return;
  popover.hidden = true;
  popover.innerHTML = '';
  popoverToolId = null;
  if (popoverClose) { popoverClose(); popoverClose = null; }
  notifyStateChange('popover');
}

function openPopover(anchor, html, { onMount, onClose } = {}) {
  closePopover();
  popover.innerHTML = html;
  popover.hidden = false;
  // 先显示再量尺寸，做视口内定位
  const pr = popover.getBoundingClientRect();
  const ar = anchor?.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: window.innerWidth / 2, right: window.innerWidth / 2, top: window.innerHeight / 2, bottom: window.innerHeight / 2 };
  let left = ar.left + ar.width / 2 - pr.width / 2;
  let top = ar.top - pr.height - 12;
  if (top < 8) top = ar.bottom + 12;
  left = clamp(left, 8, Math.max(8, window.innerWidth - pr.width - 8));
  top = clamp(top, 8, Math.max(8, window.innerHeight - pr.height - 8));
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  onMount?.(popover);
  popoverClose = onClose || null;
  notifyStateChange('popover');
}

/** 工具音量 / 速度 / 变体弹窗。target: {kind:'placed', item} | {kind:'held'} | {kind:'tool', tool} */
function openToolPopover(target, anchor) {
  if (state.locked) {
    showToast(state.listener ? '听者模式下仅可观看，不能调节工具' : 'AI 模式运行中，工具栏已锁定', 1400);
    return;
  }
  let tool, getState, setState;
  if (target.kind === 'placed') {
    const item = target.item;
    tool = state.toolById.get(item.toolId);
    getState = () => ({ volume: item.chain.volume, speed: item.chain.speed, variant: item.chain.variant, pan: item.chain.pan });
    setState = (patch) => {
      if (patch.volume != null) { item.chain.setVolume(patch.volume); setToolPref(tool.id, { volume: patch.volume }); }
      if (patch.speed != null) { item.chain.setSpeed(patch.speed); setToolPref(tool.id, { speed: patch.speed }); }
      if (patch.variant != null) {
        item.chain.setVariant(patch.variant);
        if (!isRandomVariantTool(tool)) setToolPref(tool.id, { variant: patch.variant });
      }
      refreshToolCards();
      notifyStateChange('tool-param');
    };
  } else if (target.kind === 'held') {
    if (!state.held) return;
    const held = state.held;
    tool = state.toolById.get(held.toolId);
    getState = () => ({ volume: held.volume, speed: held.speed, variant: held.variant, pan: held.chain.pan });
    setState = (patch) => {
      if (patch.volume != null) { held.volume = patch.volume; held.chain.setVolume(patch.volume); setToolPref(tool.id, { volume: patch.volume }); }
      if (patch.speed != null) { held.speed = patch.speed; held.chain.setSpeed(patch.speed); setToolPref(tool.id, { speed: patch.speed }); }
      if (patch.variant != null) {
        held.variant = patch.variant;
        held.chain.setVariant(patch.variant);
        if (!isRandomVariantTool(tool)) setToolPref(tool.id, { variant: patch.variant });
      }
      refreshToolCards();
      notifyStateChange('tool-param');
    };
  } else {
    tool = target.tool;
    getState = () => ({ ...toolPref(tool.id), pan: null });
    setState = (patch) => {
      // 随机变体工具忽略手动点选写入的长期偏好
      if (patch.variant != null && isRandomVariantTool(tool)) return;
      setToolPref(tool.id, patch);
      refreshToolCards();
      notifyStateChange('tool-param');
    };
  }
  if (!tool) return;
  if (!getState) return;
  if (tool.nsfw && !state.nsfwConfirmed) { selectCategory(tool.category); return; }
  const st = getState();
  const variants = Array.isArray(tool.variants) && tool.variants.length > 1 ? tool.variants : null;
  const variantHtml = variants ? `
    <div class="pop__variants" role="group" aria-label="变体">
      ${variants.map((v) => `<button type="button" class="pop__chip${v.id === st.variant ? ' is-on' : ''}" data-variant="${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>`).join('')}
    </div>` : '';
  const volMax = Math.round((tool.maxVolume != null ? Math.min(tool.maxVolume, 1.2) : 1.2) * 100);
  const volSafeNote = tool.maxVolume != null
    ? `<div class="pop__safe">🛡 已启用防爆音限幅保护：音量上限 ${volMax}%${tool.id === 'speaker' ? '（麦克风回环已加限幅 + 软削波）' : ''}</div>`
    : '';
  const hint = target.kind === 'placed'
    ? `<div class="pop__foot"><span>${panLabel(st.pan ?? 0)}</span><span>左键开关 · 右键拿起 · 滚轮调速</span></div>`
    : target.kind === 'held'
      ? `<div class="pop__foot"><span>左键按住使用 · 右键放置</span><span>滚轮调速</span></div>`
      : `<div class="pop__foot"><span>已保存为该工具默认参数</span></div>`;

  const html = `
    <div class="pop__head">
      <span class="pop__ico">${escapeHtml(tool.icon || '🎛')}</span>
      <div class="pop__title"><b>${escapeHtml(tool.name)}</b><small>${escapeHtml(tool.desc || (tool.category === 'nsfw' ? '亲密暗示向 · 仅限 18+' : '工具参数'))}</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <label class="pop__row">
      <span class="pop__k">音量</span>
      <input type="range" min="0" max="${volMax}" step="1" value="${Math.min(volMax, Math.round(st.volume * 100))}" data-k="volume" aria-label="音量" />
      <output>${Math.min(volMax, Math.round(st.volume * 100))}%</output>
    </label>
    <label class="pop__row">
      <span class="pop__k">速度</span>
      <input type="range" min="${SPEED_MIN * 100}" max="${SPEED_MAX * 100}" step="${SPEED_STEP * 100}" value="${Math.round(st.speed * 100)}" data-k="speed" aria-label="速度" />
      <output>${Math.round(st.speed * 100)}%</output>
    </label>
    ${variantHtml}
    ${volSafeNote}
    ${hint}
  `;
  openPopover(anchor, html, {
    onMount(el) {
      $('.pop__x', el).addEventListener('click', closePopover);
      el.querySelectorAll('input[type="range"]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const k = inp.dataset.k;
          const v = Number(inp.value) / 100;
          setState({ [k]: v });
          const out = inp.parentElement.querySelector('output');
          if (out) out.textContent = `${Math.round(v * 100)}%`;
        });
      });
      el.querySelectorAll('.pop__chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          el.querySelectorAll('.pop__chip').forEach((c) => c.classList.remove('is-on'));
          chip.classList.add('is-on');
          setState({ variant: chip.dataset.variant });
          const cur = getState();
          if (st.variant !== cur.variant) applyVariantRefresh();
        });
      });
    },
  });
  popoverToolId = tool.id;
  popoverCtx = {
    kind: target.kind,
    toolId: tool.id,
    uid: target.kind === 'placed' ? (target.item?.uid || '') : '',
    getState,
  };
  function applyVariantRefresh() { closePopover(); openToolPopover(target, anchor); }
}

function openEarPopover(side, anchor) {
  const key = side === 'L' ? 'L' : 'R';
  const title = key === 'L' ? '左耳' : '右耳';
  const val = prefs.ear[key];
  const initialDeg = Math.round(clamp(val / 1.5, 0, 1) * 360);
  const html = `
    <div class="pop__head">
      <span class="pop__ico">🎧</span>
      <div class="pop__title"><b>${title}接收音量</b><small>只影响${title}这一侧的听感增益</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <div class="ear-pop">
      <div class="ear-clock" id="ear-clock" role="slider" tabindex="0" aria-label="${title}环形音量旋钮" aria-valuemin="0" aria-valuemax="150" aria-valuenow="${Math.round(val * 100)}" style="--ear-deg:${initialDeg}deg">
        <div class="ear-clock__ring" aria-hidden="true"></div>
        <div class="ear-clock__ticks" aria-hidden="true"></div>
        <div class="ear-clock__core"><b id="ear-clock-val">${Math.round(val * 100)}%</b><small>${key} · 接收</small></div>
      </div>
      <div class="ear-pop__side">
        <div class="ear-meter" id="ear-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <div class="ear-meter__k">实时电平</div>
        <div class="pop__quick ear-pop__quick">
          <button type="button" class="pop__chip" data-ear="0">静音</button>
          <button type="button" class="pop__chip" data-ear="0.75">75%</button>
          <button type="button" class="pop__chip" data-ear="1">100%</button>
          <button type="button" class="pop__chip" data-ear="1.25">125%</button>
        </div>
      </div>
    </div>
    <label class="pop__row ear-pop__row">
      <span class="pop__k">微调</span>
      <input class="ear-knob__range" type="range" min="0" max="150" step="1" value="${Math.round(val * 100)}" data-k="ear" aria-label="${title}接收音量" />
      <output>${Math.round(val * 100)}%</output>
    </label>
  `;
  openPopover(anchor, html, {
    onMount(el) {
      $('.pop__x', el).addEventListener('click', closePopover);
      const inp = el.querySelector('input[data-k="ear"]');
      const out = el.querySelector('output');
      const clock = el.querySelector('#ear-clock');
      const clockVal = el.querySelector('#ear-clock-val');
      const meterBars = [...el.querySelectorAll('#ear-meter i')];
      const apply = (v) => {
        const nv = clamp(v, 0, 1.5);
        prefs.ear[key] = nv;
        savePrefs();
        engine.setEarVolume(key, nv);
        if (inp) inp.value = Math.round(nv * 100);
        if (out) out.textContent = `${Math.round(nv * 100)}%`;
        if (clockVal) clockVal.textContent = `${Math.round(nv * 100)}%`;
        if (clock) {
          clock.style.setProperty('--ear-deg', `${Math.round((nv / 1.5) * 360)}deg`);
          clock.setAttribute('aria-valuenow', String(Math.round(nv * 100)));
        }
        el.querySelectorAll('[data-ear]').forEach((b) => b.classList.toggle('is-on', Math.abs(Number(b.dataset.ear) - nv) < 0.01));
        updateEarUI();
      };
      inp.addEventListener('input', () => apply(Number(inp.value) / 100));
      el.querySelectorAll('[data-ear]').forEach((b) => b.addEventListener('click', () => apply(Number(b.dataset.ear))));
      el.querySelectorAll('[data-ear]').forEach((b) => b.classList.toggle('is-on', Math.abs(Number(b.dataset.ear) - val) < 0.01));
      // 环形旋钮：按住拖动按角度调整（顶部为 0，顺时针 0–150%）
      if (clock) {
        const fromPointer = (e) => {
          const r = clock.getBoundingClientRect();
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          const ang = Math.atan2(e.clientX - cx, -(e.clientY - cy)); // 顶部=0，顺时针为正
          const deg = (ang < 0 ? ang + Math.PI * 2 : ang) * 180 / Math.PI;
          apply((deg / 360) * 1.5);
        };
        let dragging = false;
        clock.addEventListener('pointerdown', (e) => { e.preventDefault(); dragging = true; try { clock.setPointerCapture(e.pointerId); } catch {} fromPointer(e); });
        clock.addEventListener('pointermove', (e) => { if (dragging) fromPointer(e); });
        const end = () => { dragging = false; };
        clock.addEventListener('pointerup', end);
        clock.addEventListener('pointercancel', end);
        clock.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); apply(prefs.ear[key] - 0.05); }
          else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); apply(prefs.ear[key] + 0.05); }
          else if (e.key === 'Home') { e.preventDefault(); apply(0); }
          else if (e.key === 'End') { e.preventDefault(); apply(1.5); }
        });
      }
      // 实时电平表：仅在弹窗打开时循环，关闭即停
      let raf = 0;
      let smooth = 0;
      const meterTick = () => {
        raf = requestAnimationFrame(meterTick);
        let raw = 0;
        try { raw = engine.getLevel(); } catch {}
        const panInfo = computePanEnergy(state.placed, state.held);
        const sideShare = key === 'L' ? panInfo.left : panInfo.right;
        const target = clamp(raw * 4.2 * (0.35 + sideShare) * clamp(prefs.ear[key] / 1.0, 0, 1.5), 0, 1);
        smooth += (target - smooth) * (target > smooth ? 0.45 : 0.12);
        meterBars.forEach((b, i) => {
          const h = clamp(smooth * (0.55 + 0.45 * Math.sin(performance.now() / 190 + i * 0.9)) * (1 - i * 0.06), 0, 1);
          b.style.setProperty('--h', h.toFixed(3));
          b.classList.toggle('is-lit', h > (i + 1) / (meterBars.length + 2));
        });
      };
      raf = requestAnimationFrame(meterTick);
      el._earStop = () => { if (raf) cancelAnimationFrame(raf); };
    },
    onClose: () => {
      try { popover._earStop?.(); } catch {}
    },
  });
}

function openMasterPopover(anchor) {
  const val = prefs.master;
  const html = `
    <div class="pop__head">
      <span class="pop__ico">🔊</span>
      <div class="pop__title"><b>总音量</b><small>所有声音的最终输出电平</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <label class="pop__row">
      <span class="pop__k">总输出</span>
      <input type="range" min="0" max="150" step="1" value="${Math.round(val * 100)}" data-k="master" aria-label="总音量" />
      <output>${Math.round(val * 100)}%</output>
    </label>
  `;
  openPopover(anchor, html, {
    onMount(el) {
      $('.pop__x', el).addEventListener('click', closePopover);
      const inp = el.querySelector('input');
      const out = el.querySelector('output');
      inp.addEventListener('input', () => {
        const nv = clamp(Number(inp.value) / 100, 0, 1.5);
        prefs.master = nv;
        savePrefs();
        engine.setMasterVolume(nv);
        out.textContent = `${Math.round(nv * 100)}%`;
        updateMasterUI();
      });
    },
  });
}

// ── 混音预设（保存 / 应用 / 重命名 / 删除 / 分享码）──────────────────
let presetList = loadPresets();
let presetEditingIdx = -1;

function presetTimeText(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p2 = (n) => String(n).padStart(2, '0');
    return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  } catch { return ''; }
}

function sceneDisplayName(id) {
  return state.scene?.scenes?.find((s) => s.id === id)?.name || id;
}

const AI_PURPOSE_CN = { sleep: '助眠', relax: '放松', focus: '专注', unwind: '解压' };
const AI_INTENSITY_CN = { soft: '轻柔', medium: '适中', strong: '强烈' };
const AI_EAR_CN = { L: '左耳', R: '右耳', both: '双耳均衡' };
function aiPrefsSummary(ai) {
  if (!ai) return '';
  const dur = ai.duration === 'unlimited' ? '不限时长' : `${ai.duration} 分钟`;
  return `${AI_PURPOSE_CN[ai.purpose] || ai.purpose} · ${AI_INTENSITY_CN[ai.intensity] || ai.intensity} · ${dur} · ${AI_EAR_CN[ai.ear] || ai.ear}`;
}
function aiPresetDefaultName(ai) {
  return `AI ${AI_PURPOSE_CN[ai.purpose] || '偏好'} · ${AI_INTENSITY_CN[ai.intensity] || '适中'} · ${ai.duration === 'unlimited' ? '不限' : ai.duration + ' 分钟'}`;
}

/** 采集当前混音快照：场景 + 环境底噪 + 左右耳音量 + 总音量 + 已放置工具位置/开关/音量/速度/变体 */
function buildCurrentPreset(name) {
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const auto = `混音 ${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
  return normalizePreset({
    name: String(name ?? '').trim() || auto,
    createdAt: now.toISOString(),
    scene: state.scene?.current?.id || null,
    amb: prefs.amb,
    ear: { ...prefs.ear },
    master: prefs.master,
    placed: state.placed.map((p) => ({
      toolId: p.toolId,
      x: p.x,
      y: p.y,
      on: !!p.on,
      volume: p.chain.volume,
      speed: p.chain.speed,
      variant: p.chain.variant || null,
    })),
  });
}

function renderPresetList() {
  const listEl = $('#preset-list');
  if (!listEl) return;
  if (!presetList.length) {
    listEl.innerHTML = '<div class="preset-empty">还没有预设：先把场景和工具摆好，再点「保存当前混音」。</div>';
    return;
  }
  listEl.innerHTML = '';
  presetList.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'preset-item';
    row.dataset.idx = String(idx);
    const editing = presetEditingIdx === idx;
    const metaParts = [];
    if (p.ai) metaParts.push(`AI 偏好：${aiPrefsSummary(p.ai)}`);
    if (p.scene || !p.ai) metaParts.push(p.scene ? `场景 ${sceneDisplayName(p.scene)}` : '默认场景');
    if (p.placed.length || !p.ai) metaParts.push(`${p.placed.length} 个工具${p.placed.some((x) => !x.on) ? '（含关闭）' : ''}`);
    if (presetTimeText(p.createdAt)) metaParts.push(presetTimeText(p.createdAt));
    const meta = metaParts.join(' · ');
    row.innerHTML = `
      <div class="preset-item__main">
        ${editing
          ? `<input type="text" class="preset-item__rename" maxlength="40" value="${escapeHtml(p.name)}" aria-label="预设新名称" />`
          : `<b class="preset-item__name">${escapeHtml(p.name)}</b>`}
        <small class="preset-item__meta">${escapeHtml(meta)}</small>
      </div>
      <div class="preset-item__ops">
        ${editing
          ? `<button type="button" class="preset-btn preset-btn--primary" data-act="rename-save">保存</button><button type="button" class="preset-btn" data-act="rename-cancel">取消</button>`
          : `<button type="button" class="preset-btn preset-btn--primary" data-act="apply">应用</button><button type="button" class="preset-btn" data-act="rename">重命名</button><button type="button" class="preset-btn" data-act="share">分享链接</button><button type="button" class="preset-btn preset-btn--danger" data-act="delete">删除</button>`}
      </div>`;
    listEl.appendChild(row);
  });
  if (presetEditingIdx >= 0) {
    const inp = listEl.querySelector('.preset-item__rename');
    if (inp) { inp.focus(); inp.select(); }
  }
}

function refreshPresetsUI() {
  presetList = loadPresets();
  presetEditingIdx = -1;
  renderPresetList();
}

function openPresetsModal() {
  refreshPresetsUI();
  openModal($('#presets-modal'));
}

function saveCurrentPreset() {
  if (state.locked) { showToast('AI 模式运行中，请先停止 AI 再保存预设', 2000); return null; }
  const inp = $('#preset-name');
  const p = buildCurrentPreset(inp?.value || '');
  if (!p) { showToast('保存预设失败', 1800); return null; }
  p.name = uniquePresetName(p.name, presetList);
  presetList.push(p);
  presetList = savePresets(presetList);
  if (inp) inp.value = '';
  renderPresetList();
  showToast(`已保存预设「${p.name}」`, 1600);
  return p;
}

/** 一键应用预设：恢复场景 / 耳音量 / 总音量 / 环境底噪 / 已放置工具；AI 偏好预设则载入 AI 弹窗 */
function applyPreset(preset) {
  const p = normalizePreset(preset);
  if (!p) { showToast('预设内容无效', 1800); return false; }
  const aiOnly = !!p.ai && !p.placed.length && !p.scene;
  if (aiOnly) {
    if (!state.ai?.openWithPrefs) { showToast('AI 模式尚未加载，暂时无法应用 AI 偏好预设', 2000); return false; }
    putBackHeld(true);
    closePopover();
    const okAI = state.ai.openWithPrefs(p.ai);
    showToast(okAI ? `已载入 AI 偏好预设「${p.name}」` : 'AI 偏好预设无效', 2200);
    return okAI;
  }
  if (state.locked) { showToast('AI 模式运行中，请先停止 AI 再应用预设', 2200); return false; }
  ensureTransportPlay();
  engine.resume();
  putBackHeld(true);
  closePopover();
  if (p.scene) {
    const sc = state.scene?.scenes?.find((s) => s.id === p.scene);
    if (sc) state.scene.apply(sc);
  }
  for (const side of ['L', 'R']) {
    const nv = clamp(p.ear[side], 0, 1.5);
    prefs.ear[side] = nv;
    engine.setEarVolume(side, nv);
  }
  updateEarUI();
  prefs.master = clamp(p.master, 0, 1.5);
  engine.setMasterVolume(prefs.master);
  state.sleep?.onMasterChange?.();
  updateMasterUI();
  state.scene?.setAmbVolume?.(p.amb);
  for (const item of [...state.placed]) removePlacedByUid(item.uid);
  let ok = 0, skipped = 0;
  for (const it of p.placed) {
    if (!state.toolById.has(it.toolId)) { skipped++; continue; }
    const h = appApi.placeTool(it.toolId, it.x, it.y, { on: it.on, volume: it.volume, speed: it.speed, variant: it.variant ?? undefined });
    if (h) ok++; else skipped++;
  }
  updateStatus();
  notifyStateChange('preset');
  let aiHint = '';
  if (p.ai && state.ai?.openWithPrefs) {
    if (state.ai.openWithPrefs(p.ai)) aiHint = ' · 已载入 AI 偏好';
  }
  showToast(`已应用预设「${p.name}」· ${ok} 个工具${skipped ? `（${skipped} 个不可用已跳过）` : ''}${aiHint}`, 2200);
  return true;
}

/** 保存 AI 模式偏好为预设（仅保存偏好，不清空当前混音） */
function saveAiPreset(rawPrefs) {
  const ai = normalizeAiPrefs(rawPrefs || state.ai?.getPrefs?.());
  if (!ai) return null;
  const p = normalizePreset({
    name: aiPresetDefaultName(ai),
    createdAt: new Date().toISOString(),
    scene: null,
    amb: 1,
    ear: { L: 1, R: 1 },
    master: 0.85,
    placed: [],
    ai,
  });
  if (!p) return null;
  p.name = uniquePresetName(p.name, presetList);
  presetList.push(p);
  presetList = savePresets(presetList);
  if ($('#presets-modal') && !$('#presets-modal').hidden) renderPresetList();
  return p;
}

async function sharePreset(p) {
  let code, url;
  try {
    code = encodeShareCode(p);
    url = buildShareUrl(code, location.href);
  } catch (err) { showToast(err?.message || '生成分享链接失败', 2000); return ''; }
  const out = $('#preset-share-out');
  if (out) { out.value = url; try { out.focus(); out.select(); } catch {} }
  let copied = false;
  try { await navigator.clipboard?.writeText(url); copied = true; } catch { copied = false; }
  showToast(copied ? '分享链接已复制，打开链接即可自动导入并应用' : '分享链接已生成，请从下方文本框手动复制', 2400);
  return url;
}

function importPresetCode(raw, opts = {}) {
  const text = extractShareCode(raw);
  if (!text) { showToast('请先粘贴分享链接或分享码', 1600); return null; }
  try {
    const p = decodeShareCode(text);
    p.name = uniquePresetName(p.name, presetList);
    p.createdAt = new Date().toISOString();
    presetList.push(p);
    presetList = savePresets(presetList);
    renderPresetList();
    if (opts.autoApply) {
      const ok = applyPreset(p);
      showToast(ok ? `已从链接导入并应用预设「${p.name}」` : `已导入预设「${p.name}」，但应用失败`, 2400);
      return ok ? p : null;
    }
    showToast(`已导入预设「${p.name}」`, 1800);
    return p;
  } catch (err) {
    showToast(err?.message || '分享链接无法解析', 2400);
    return null;
  }
}

/** 页面通过 ?preset=ZFASMR1.… 打开时：自动导入、应用并清理地址栏参数 */
async function applyPresetFromUrl() {
  let code = '';
  try { code = readPresetCodeFromHref(location.href); } catch { code = ''; }
  if (!code) return false;
  let ok = false;
  try {
    const p = decodeShareCode(code);
    p.name = uniquePresetName(p.name, presetList);
    p.createdAt = new Date().toISOString();
    presetList.push(p);
    presetList = savePresets(presetList);
    ok = applyPreset(p);
    showToast(ok ? `已从链接导入并应用预设「${p.name}」` : `已导入预设「${p.name}」，但应用失败`, 2600);
  } catch (err) {
    showToast(err?.message || '预设分享链接无效', 2600);
  }
  try {
    const u = new URL(location.href);
    if (u.searchParams.has(PRESET_QUERY_PARAM)) {
      u.searchParams.delete(PRESET_QUERY_PARAM);
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  } catch {}
  return ok;
}

function bindPresetsEvents() {
  $('#btn-presets')?.addEventListener('click', openPresetsModal);
  $('#preset-save')?.addEventListener('click', () => saveCurrentPreset());
  $('#preset-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrentPreset(); } });
  $('#preset-import-btn')?.addEventListener('click', () => {
    const inp = $('#preset-import');
    const p = importPresetCode(inp?.value || '');
    if (p && inp) inp.value = '';
  });
  $('#preset-import')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#preset-import-btn')?.click(); }
  });
  $('#preset-share-out')?.addEventListener('click', (e) => { try { e.target.select(); } catch {} });
  const listEl = $('#preset-list');
  if (!listEl) return;
  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const itemEl = btn.closest('.preset-item');
    const idx = Number(itemEl?.dataset.idx);
    const p = presetList[idx];
    if (!p) return;
    const act = btn.dataset.act;
    if (act === 'apply') {
      if (applyPreset(p)) closeModal($('#presets-modal'));
    } else if (act === 'rename') {
      presetEditingIdx = idx;
      renderPresetList();
    } else if (act === 'rename-cancel') {
      presetEditingIdx = -1;
      renderPresetList();
    } else if (act === 'rename-save') {
      const inp = $('.preset-item__rename', itemEl);
      const name = inp?.value.trim();
      if (!name) { showToast('名称不能为空', 1400); return; }
      p.name = uniquePresetName(name, presetList.filter((_, i) => i !== idx));
      presetList = savePresets(presetList);
      presetEditingIdx = -1;
      renderPresetList();
      showToast(`已重命名为「${p.name}」`, 1400);
    } else if (act === 'delete') {
      const nm = p.name;
      presetList.splice(idx, 1);
      presetList = savePresets(presetList);
      presetEditingIdx = -1;
      renderPresetList();
      showToast(`已删除预设「${nm}」`, 1400);
    } else if (act === 'share') {
      sharePreset(p);
    }
  });
  listEl.addEventListener('keydown', (e) => {
    const inp = e.target.closest?.('.preset-item__rename');
    if (!inp) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      inp.closest('.preset-item')?.querySelector('[data-act="rename-save"]')?.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      presetEditingIdx = -1;
      renderPresetList();
    }
  });
}

// ── 小音箱首次戴耳机使用提示 ────────────────────────────────────────
async function maybeShowSpeakerHint() {
  try { if (localStorage.getItem(SPEAKER_HINT_KEY)) return; } catch {}
  let hp = false;
  try { hp = await engine.isHeadphoneOutput(); } catch { hp = false; }
  if (!hp) return;
  try { localStorage.setItem(SPEAKER_HINT_KEY, '1'); } catch {}
  const modal = $('#speaker-safe-modal');
  if (modal) openModal(modal);
}

// ── 状态更新 ────────────────────────────────────────────────────────
function updateEarUI() {
  for (const side of ['L', 'R']) {
    const key = side.toLowerCase();
    const el = $(`#ear-${key === 'l' ? 'left' : 'right'}-val`);
    const pad = $(`#ear-${key === 'l' ? 'left' : 'right'}`);
    if (el) el.textContent = pct(prefs.ear[side]);
    if (pad) {
      pad.style.setProperty('--ear-fill', `${Math.round(clamp(prefs.ear[side] / 1.5, 0, 1) * 100)}%`);
      pad.classList.toggle('is-muted', prefs.ear[side] <= 0.001);
    }
  }
}

function updateMasterUI() {
  const el = $('#master-val');
  if (el) el.textContent = pct(prefs.master);
}

function updateStatus(silent = false) {
  // silent=true：仅刷新 UI，不派发同步事件（更新接口避免回环时使用）
  // 听者镜像：状态文案跟随作者（见 applyAuthorMirrorState）
  if (state.mirror) refreshMirrorStatus();
  if (state.mirrorStatus != null) {
    statusText.textContent = state.mirrorStatus;
    statusDot.classList.toggle('is-on', /正在使用/.test(state.mirrorStatus));
    document.body.classList.toggle('is-holding', !!state.mirror?.held);
    return;
  }
  if (state.aiStatus) {
    statusText.textContent = state.aiStatus;
    statusDot.classList.add('is-on');
    document.body.classList.toggle('is-holding', !!state.held);
    if (!silent) notifyStateChange('status');
    return;
  }
  const names = [];
  for (const p of state.placed) {
    if (p.on) names.push(state.toolById.get(p.toolId)?.name || p.toolId);
  }
  if (state.held?.using) names.push(`${state.toolById.get(state.held.toolId)?.name || ''}（手持）`);
  if (names.length) {
    statusText.textContent = `正在使用：${names.join(' · ')}`;
    statusDot.classList.add('is-on');
  } else if (state.held) {
    statusText.textContent = `拿着：${state.toolById.get(state.held.toolId)?.name || ''} — 左键按住使用，右键放置`;
    statusDot.classList.remove('is-on');
  } else {
    statusText.textContent = '点击下方工具开始';
    statusDot.classList.remove('is-on');
  }
  document.body.classList.toggle('is-holding', !!state.held);
  if (!silent) notifyStateChange('status');
}

/** 通知多人房间等监听方：作者混音状态发生变化（实时同步用） */
function notifyStateChange(reason = '') {
  try { window.dispatchEvent(new CustomEvent('asmr:state-dirty', { detail: { reason, ts: Date.now() } })); } catch {}
}

// ── 听者镜像（多人房间 · 只读跟随作者）────────────────────────────────
// 展示层：#author-mirror-layer（fixed inset 0 / pointer-events none），只读展示作者光标、
// 手持幽灵条、只读参数弹窗；不拦截任何本地交互。
let mirrorUi = null; // { layer, cursor, ghost, ghostIcon, ghostName, ghostHint, pop, popKey, ... }

/** 计算听者顶部状态文案：作者正在使用 / 拿着 / 仅观看 */
function computeMirrorStatus(mirror) {
  if (!mirror) return null;
  const names = [];
  const placedOnIds = new Set();
  for (const p of state.placed || []) {
    if (!p || !p.on) continue;
    placedOnIds.add(p.toolId);
    names.push(state.toolById.get(p.toolId)?.name || p.toolId);
  }
  // 容错：兼容把 on 标记挂在工具定义上的场景
  for (const t of state.tools || []) {
    if (t && t.on === true && !placedOnIds.has(t.id)) names.push(t.name || t.id);
  }
  if (mirror.held?.using && mirror.held.toolId) {
    names.push(`${state.toolById.get(mirror.held.toolId)?.name || mirror.held.toolId}（手持）`);
  }
  if (names.length) return `正在使用：${names.join(' · ')}`;
  if (mirror.held?.toolId) {
    const hname = state.toolById.get(mirror.held.toolId)?.name || mirror.held.toolId;
    return `拿着：${hname} — 左键按住使用，右键放置`;
  }
  return '听者模式 · 正在观看作者操作';
}

function refreshMirrorStatus() {
  if (!state.mirror) { state.mirrorStatus = null; return null; }
  state.mirrorStatus = computeMirrorStatus(state.mirror);
  return state.mirrorStatus;
}

/** 给工具栏卡片 / 已放置项加只读镜像高亮（不拦截点击） */
function applyMirrorDecorations() {
  const mirror = state.mirror;
  const heldId = mirror?.held?.toolId || '';
  const using = !!mirror?.held?.using;
  const pop = mirror?.popover || null;
  const popKind = pop ? pop.kind : '';
  const popToolId = pop ? pop.toolId : '';
  if (panelEl) {
    for (const card of panelEl.querySelectorAll('.tool-card')) {
      const id = card.dataset.id;
      card.classList.toggle('is-mirror-held', !!heldId && id === heldId);
      card.classList.toggle('is-mirror-using', !!heldId && id === heldId && using);
      card.classList.toggle('is-mirror-active', !!popToolId && id === popToolId && (popKind === 'tool' || popKind === 'held'));
    }
  }
  if (placedLayer) {
    for (const el of placedLayer.querySelectorAll('.placed.is-mirror-active')) el.classList.remove('is-mirror-active');
    if (popKind === 'placed' && pop?.uid) {
      const target = state.placed.find((p) => p.uid === pop.uid && p.el);
      if (target) target.el.classList.add('is-mirror-active');
    }
  }
}

function ensureMirrorLayer() {
  if (mirrorUi && mirrorUi.layer && mirrorUi.layer.isConnected) return mirrorUi;
  let layer = document.getElementById('author-mirror-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'author-mirror-layer';
    layer.className = 'author-mirror-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
  }
  layer.hidden = false;
  layer.innerHTML = '';
  const cursor = document.createElement('div');
  cursor.className = 'author-cursor';
  cursor.hidden = true;
  cursor.innerHTML = '<span class="author-cursor__dot"></span><span class="author-cursor__label">作者</span>';
  const ghostEl = document.createElement('div');
  ghostEl.className = 'author-ghost';
  ghostEl.hidden = true;
  ghostEl.innerHTML = '<span class="author-ghost__icon"></span><span class="author-ghost__name"></span><span class="author-ghost__tag">作者</span><span class="author-ghost__hint"></span>';
  layer.append(cursor, ghostEl);
  mirrorUi = {
    layer,
    cursor,
    ghost: ghostEl,
    ghostIcon: ghostEl.querySelector('.author-ghost__icon'),
    ghostName: ghostEl.querySelector('.author-ghost__name'),
    ghostHint: ghostEl.querySelector('.author-ghost__hint'),
    pop: null,
    popKey: '',
    popVolOut: null,
    popVolBar: null,
    popSpdOut: null,
    popSpdBar: null,
    popPan: null,
    popChips: [],
  };
  return mirrorUi;
}

function destroyMirrorPopover(ui) {
  if (!ui) return;
  if (ui.pop) { try { ui.pop.remove(); } catch {} }
  ui.pop = null;
  ui.popKey = '';
  ui.popVolOut = null;
  ui.popVolBar = null;
  ui.popSpdOut = null;
  ui.popSpdBar = null;
  ui.popPan = null;
  ui.popChips = [];
}

function buildMirrorPopover(ui, pop, tool, key) {
  destroyMirrorPopover(ui);
  const el = document.createElement('div');
  el.className = 'author-mirror-pop';
  el.dataset.mirrorKey = key;
  const variants = Array.isArray(tool.variants) && tool.variants.length > 1 ? tool.variants : null;
  const variantHtml = variants ? `
    <div class="pop__variants author-mirror-pop__variants" role="group" aria-label="变体（只读）">
      ${variants.map((v) => `<span class="pop__chip author-mirror-chip" data-variant="${escapeHtml(v.id)}">${escapeHtml(v.name)}</span>`).join('')}
    </div>` : '';
  const footLeft = pop.kind === 'placed'
    ? '<span class="author-mirror-pop__pan" data-pan>居中</span>'
    : pop.kind === 'held' ? '<span>手持中</span>' : '<span>该工具默认参数</span>';
  const footRight = pop.kind === 'placed'
    ? '<span>作者已放置 · 仅观看</span>'
    : pop.kind === 'held' ? '<span>作者正在调节</span>' : '<span>作者正在调节</span>';
  el.innerHTML = `
    <div class="pop__head">
      <span class="pop__ico">${escapeHtml(tool.icon || '🎛')}</span>
      <div class="pop__title"><b>${escapeHtml(tool.name)}</b><small>作者正在调节 · 只读镜像</small></div>
      <span class="author-mirror-pop__ro" title="只读镜像，不可操作">只读</span>
    </div>
    <div class="pop__row author-mirror-pop__row" aria-label="作者音量">
      <span class="pop__k">音量</span>
      <div class="author-mirror-bar author-mirror-bar--vol"><i data-vol-bar></i></div>
      <output data-vol-out>0%</output>
    </div>
    <div class="pop__row author-mirror-pop__row" aria-label="作者速度">
      <span class="pop__k">速度</span>
      <div class="author-mirror-bar author-mirror-bar--spd"><i data-spd-bar></i></div>
      <output data-spd-out>100%</output>
    </div>
    ${variantHtml}
    <div class="pop__foot">${footLeft}${footRight}</div>
  `;
  ui.layer.appendChild(el);
  ui.pop = el;
  ui.popKey = key;
  ui.popVolOut = el.querySelector('[data-vol-out]');
  ui.popVolBar = el.querySelector('[data-vol-bar]');
  ui.popSpdOut = el.querySelector('[data-spd-out]');
  ui.popSpdBar = el.querySelector('[data-spd-bar]');
  ui.popPan = el.querySelector('[data-pan]');
  ui.popChips = [...el.querySelectorAll('.author-mirror-chip')];
}

function placeMirrorPopover(ui, pop) {
  const el = ui.pop;
  if (!el) return;
  const vw = Math.max(1, window.innerWidth || 1);
  const vh = Math.max(1, window.innerHeight || 1);
  const nx = clamp(Number.isFinite(Number(pop.x)) ? Number(pop.x) : 0.5, 0, 1);
  const ny = clamp(Number.isFinite(Number(pop.y)) ? Number(pop.y) : 0.5, 0, 1);
  const r = el.getBoundingClientRect();
  let left = nx * vw;
  let top = ny * vh;
  left = clamp(left, 8, Math.max(8, vw - r.width - 8));
  top = clamp(top, 8, Math.max(8, vh - r.height - 8));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function updateMirrorPopover(ui, pop, tool) {
  const key = `${pop.kind}|${pop.toolId}|${pop.uid || ''}`;
  // 仅当 kind|toolId|uid 变化时重建 DOM；其余原地更新数值/进度条/chip/位置
  if (ui.popKey !== key || !ui.pop || !ui.pop.isConnected) buildMirrorPopover(ui, pop, tool, key);
  const maxVolRaw = tool.maxVolume != null ? Math.min(Math.max(Number(tool.maxVolume) || 1.2, 0.1), 1.2) : 1.2;
  const vol = clamp(Number.isFinite(Number(pop.volume)) ? Number(pop.volume) : 0, 0, maxVolRaw);
  const volPct = Math.min(Math.round(maxVolRaw * 100), Math.round(vol * 100));
  if (ui.popVolOut) ui.popVolOut.textContent = `${volPct}%`;
  if (ui.popVolBar) ui.popVolBar.style.width = `${(clamp(vol / maxVolRaw, 0, 1) * 100).toFixed(1)}%`;
  const spd = clamp(Number.isFinite(Number(pop.speed)) ? Number(pop.speed) : 1, SPEED_MIN, SPEED_MAX);
  if (ui.popSpdOut) ui.popSpdOut.textContent = `${Math.round(spd * 100)}%`;
  if (ui.popSpdBar) ui.popSpdBar.style.width = `${(clamp((spd - SPEED_MIN) / (SPEED_MAX - SPEED_MIN), 0, 1) * 100).toFixed(1)}%`;
  const activeVariant = typeof pop.variant === 'string' ? pop.variant : '';
  for (const chip of ui.popChips) chip.classList.toggle('is-on', chip.dataset.variant === activeVariant);
  if (ui.popPan) {
    const pan = clamp(Number.isFinite(Number(pop.pan)) ? Number(pop.pan) : 0, -1, 1);
    ui.popPan.textContent = panLabel(pan);
  }
  placeMirrorPopover(ui, pop);
}

/** 按 state.mirror 渲染全部镜像 UI（光标 / 幽灵条 / 只读弹窗 / 卡片高亮） */
function renderAuthorMirror() {
  const mirror = state.mirror;
  if (!mirror) return;
  const ui = ensureMirrorLayer();
  ui.layer.hidden = false;

  // 作者光标（pointer 缺失则隐藏）
  const vw = Math.max(1, window.innerWidth || 1);
  const vh = Math.max(1, window.innerHeight || 1);
  const ptr = mirror.pointer;
  const hasPtr = !!(ptr && Number.isFinite(Number(ptr.x)) && Number.isFinite(Number(ptr.y)));
  const px = hasPtr ? clamp(Number(ptr.x), 0, 1) * vw : 0;
  const py = hasPtr ? clamp(Number(ptr.y), 0, 1) * vh : 0;
  ui.cursor.hidden = !hasPtr;
  if (hasPtr) ui.cursor.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0)`;

  // 作者手持幽灵条（只读）
  const held = mirror.held;
  if (held && held.toolId) {
    const tool = state.toolById.get(held.toolId);
    const icon = tool?.icon || '🎛';
    const name = tool?.name || held.toolId;
    if (ui.ghostIcon.textContent !== icon) ui.ghostIcon.textContent = icon;
    if (ui.ghostName.textContent !== name) ui.ghostName.textContent = name;
    ui.ghostHint.textContent = held.using ? '使用中' : '手持中';
    ui.ghost.classList.toggle('is-using', !!held.using);
    ui.ghost.hidden = !hasPtr;
    if (hasPtr) ui.ghost.style.transform = `translate3d(${Math.round(px + 16)}px, ${Math.round(py + 14)}px, 0)`;
  } else {
    ui.ghost.hidden = true;
    ui.ghost.classList.remove('is-using');
  }

  // 作者只读参数弹窗
  const pop = mirror.popover;
  if (pop && pop.toolId) {
    const tool = state.toolById.get(pop.toolId);
    if (tool) updateMirrorPopover(ui, pop, tool);
    else destroyMirrorPopover(ui);
  } else {
    destroyMirrorPopover(ui);
  }

  applyMirrorDecorations();
}

/**
 * 听者镜像入口：快照 state.listener === true 时渲染；否则清除全部镜像 UI 与状态。
 * 兼容：服务器下发的 authorState 快照不带 listener 字段时，以本地 state.listener 为准
 * （听者进房/切角色时 rooms.js 会先 setListenerMode(true) 再 applyAuthorMirror）。
 */
function applyAuthorMirrorState(author) {
  const wanted = !!author && typeof author === 'object' &&
    (author.listener === true || (author.listener !== false && state.listener === true));
  if (!wanted) {
    clearAuthorMirror();
    return;
  }
  const category = typeof author.category === 'string' ? author.category : '';
  let held = null;
  if (author.held && typeof author.held === 'object' && typeof author.held.toolId === 'string' && author.held.toolId) {
    held = { toolId: author.held.toolId, using: !!author.held.using };
  }
  let pointer = null;
  if (author.pointer && typeof author.pointer === 'object') {
    const px = Number(author.pointer.x), py = Number(author.pointer.y);
    if (Number.isFinite(px) && Number.isFinite(py)) pointer = { x: clamp(px, 0, 1), y: clamp(py, 0, 1) };
  }
  let popover = null;
  const rawPop = author.popover;
  if (rawPop && typeof rawPop === 'object' && typeof rawPop.toolId === 'string' && rawPop.toolId) {
    const kind = rawPop.kind === 'placed' || rawPop.kind === 'held' ? rawPop.kind : 'tool';
    const nx = Number(rawPop.x), ny = Number(rawPop.y);
    popover = {
      kind,
      toolId: rawPop.toolId,
      uid: typeof rawPop.uid === 'string' ? rawPop.uid : '',
      x: Number.isFinite(nx) ? clamp(nx, 0, 1) : 0.5,
      y: Number.isFinite(ny) ? clamp(ny, 0, 1) : 0.5,
      volume: Number.isFinite(Number(rawPop.volume)) ? clamp(Number(rawPop.volume), 0, 1.5) : 0.8,
      speed: Number.isFinite(Number(rawPop.speed)) ? clamp(Number(rawPop.speed), SPEED_MIN, SPEED_MAX) : 1,
      variant: typeof rawPop.variant === 'string' ? rawPop.variant : '',
      pan: Number.isFinite(Number(rawPop.pan)) ? clamp(Number(rawPop.pan), -1, 1) : 0,
    };
    if (kind === 'held' && !held) popover = null; // 作者已放下工具，忽略陈旧弹窗
  }
  state.mirror = {
    sceneId: typeof author.sceneId === 'string' ? author.sceneId : '',
    category,
    held,
    pointer,
    popover,
    ts: Number.isFinite(Number(author.ts)) ? Number(author.ts) : 0,
  };
  document.body.classList.add('is-mirroring');

  // 跟随作者分类（合法分类且与当前不同；18+ 分类不绕过年龄门）
  if (category && category !== state.activeCat) {
    let cat = null;
    if (category === 'fav' || category === 'recent') cat = { id: category, special: true };
    else cat = state.cats.find((c) => c.id === category) || null;
    if (cat && !(cat.nsfw && !state.nsfwConfirmed)) {
      state.activeCat = category;
      renderCats();
      renderPanel(); // 内部会重新应用卡片镜像高亮
    }
  }

  refreshMirrorStatus();
  renderAuthorMirror();
  updateStatus();
}

/** 清除全部镜像 UI 与状态（重复调用安全） */
function clearAuthorMirror() {
  state.mirror = null;
  state.mirrorStatus = null;
  document.body.classList.remove('is-mirroring');
  if (mirrorUi) {
    destroyMirrorPopover(mirrorUi);
    try { mirrorUi.layer.innerHTML = ''; mirrorUi.layer.hidden = true; } catch {}
    mirrorUi = null;
  }
  const layer = document.getElementById('author-mirror-layer');
  if (layer) {
    layer.innerHTML = '';
    layer.hidden = true;
  }
  // 清掉只读镜像的已放置项（听者本地不保留作者的工具实例）
  const mirrorItems = state.placed.filter((p) => p && p._mirror);
  if (mirrorItems.length) {
    for (const item of mirrorItems) {
      try { item.chain.dispose(); } catch {}
      try { item.el?.remove(); } catch {}
    }
    state.placed = state.placed.filter((p) => !(p && p._mirror));
  }
  applyMirrorDecorations();
  updateStatus();
}

// ── 全局播放 / 暂停 + 睡眠定时 + 锁屏 Media Session ──────────────────
function updateTransportUI() {
  const paused = !!engine.transportPaused;
  document.body.classList.toggle('is-transport-paused', paused);
  const btn = $('#btn-sleep');
  if (btn) btn.classList.toggle('is-paused', paused);
}
function updateMediaMetadata() {
  if (!state.media) return;
  const sc = state.scene?.current;
  const artwork = [];
  try {
    if (sc?.image) artwork.push({ src: new URL(sc.image, location.href).toString(), sizes: '2560x1440', type: 'image/webp' });
    artwork.push({ src: new URL('/favicon-32.png', location.href).toString(), sizes: '32x32', type: 'image/png' });
    artwork.push({ src: new URL('icons/icon-192.png', location.href).toString(), sizes: '192x192', type: 'image/png' });
    artwork.push({ src: new URL('icons/apple-touch-icon.png', location.href).toString(), sizes: '180x180', type: 'image/png' });
  } catch {}
  state.media.setMetadata({
    title: 'ZF ASMR · 沉浸式声音工作台',
    artist: sc ? `ZFSN · ${sc.name}` : 'ZFSN',
    album: 'ZF ASMR · 声音场景',
    artwork,
  });
}
function updateMediaPlayback() {
  if (!state.media) return;
  let st = 'none';
  if (state.userActivated) {
    const running = !!engine.ctx && engine.ctx.state === 'running';
    st = engine.transportPaused ? 'paused' : (running ? 'playing' : 'paused');
  }
  state.media.setPlaybackState(st);
}
function resumeTransport() {
  state.userActivated = true;
  engine.resumeTransport();
  updateTransportUI();
  updateMediaPlayback();
}
function pauseTransportByUser() {
  state.userActivated = true;
  if (state.sleep?.active) state.sleep.cancel();
  if (!engine.ctx) engine.ensure();
  engine.pauseTransport();
  updateTransportUI();
  updateMediaPlayback();
}
function toggleTransport() {
  state.userActivated = true;
  if (engine.transportPaused) {
    resumeTransport();
    showToast('已继续播放', 1000);
  } else {
    pauseTransportByUser();
    showToast('已暂停 · 空格或锁屏播放键继续', 1600);
  }
}
/** 用户主动操作工具 / 场景 / 预设时自动解除播放暂停 */
function ensureTransportPlay() {
  if (engine.transportPaused) {
    engine.resumeTransport();
    updateTransportUI();
    updateMediaPlayback();
  }
}
/** 系统音频中断恢复：页面回到前台 / 聚焦 / 再次手势时尝试恢复 AudioContext */
function tryRecoverInterrupted() {
  if (!state.userActivated || engine.transportPaused) return;
  const ctx = engine.ctx;
  if (!ctx) return;
  if (ctx.state === 'running') {
    if (state.interrupted) { state.interrupted = false; showToast('音频已恢复播放', 1600); }
    updateMediaPlayback();
    return;
  }
  if (!state.interrupted && !state.ctxEverRunning) return;
  try {
    const p = ctx.resume();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {}
}

function renderSleepUI(s) {
  if (!s) return;
  const btn = $('#btn-sleep');
  if (btn) {
    btn.classList.toggle('is-on', !!s.active);
    btn.setAttribute('aria-pressed', s.active ? 'true' : 'false');
    btn.title = s.active ? `睡眠定时：${s.ending ? '渐弱中' : formatRemaining(s.remainingMs)}（点击修改）` : '睡眠定时：15 / 30 / 60 分钟或自定义';
  }
  const badge = $('#sleep-val');
  if (badge) {
    badge.hidden = !s.active;
    badge.textContent = s.active ? (s.ending ? '渐弱' : formatRemaining(s.remainingMs)) : '';
  }
  const rem = $('#sleep-remaining');
  if (rem) rem.textContent = s.active ? (s.ending ? '正在渐弱淡出…' : formatRemaining(s.remainingMs)) : '';
  const box = $('#sleep-active');
  if (box) box.hidden = !s.active;
  const minEl = $('#sleep-min-label');
  if (minEl) minEl.textContent = s.active ? `${s.minutes} 分钟定时` : '';
  // 月亮倒计时环 + 渐弱画面渐暗
  const moon = $('#sleep-moon');
  if (moon) {
    moon.hidden = !s.active;
    moon.classList.toggle('is-ending', !!s.ending);
  }
  if (s.active) {
    const timeEl = $('#sleep-moon-time');
    if (timeEl) timeEl.textContent = s.ending ? '渐弱' : formatRemaining(s.remainingMs);
    const total = Math.max(1, Number(state.sleep?.totalMs) || Number(s.minutes || 1) * 60000);
    const frac = s.ending ? 0 : clamp(s.remainingMs / total, 0, 1);
    if (sleepMoonProg) {
      const C = 2 * Math.PI * 27;
      sleepMoonProg.style.strokeDasharray = `${C.toFixed(2)}`;
      sleepMoonProg.style.strokeDashoffset = `${(C * (1 - frac)).toFixed(2)}`;
    }
    if (moon) moon.style.setProperty('--sleep-prog', frac.toFixed(3));
  } else if (sleepMoonProg) {
    const C = 2 * Math.PI * 27;
    sleepMoonProg.style.strokeDasharray = `${C.toFixed(2)}`;
    sleepMoonProg.style.strokeDashoffset = `${C.toFixed(2)}`;
  }
  document.body.classList.toggle('is-sleep-fading', !!s.ending);
}

function openSleepPopover(anchor) {
  const html = `
    <div class="pop__head">
      <span class="pop__ico">🌙</span>
      <div class="pop__title"><b>睡眠定时</b><small>到点后 5 秒渐弱淡出并暂停播放</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <div class="sleep-active" id="sleep-active" hidden>
      <div><span id="sleep-min-label" class="sleep-active__k"></span><b id="sleep-remaining" class="sleep-active__t">00:00</b></div>
      <button type="button" class="pop__chip sleep-cancel" data-sleep-cancel>取消定时</button>
    </div>
    <div class="sleep-presets" role="group" aria-label="睡眠定时时长">
      ${SLEEP_PRESETS.map((m) => `<button type="button" class="sleep-preset" data-sleep-min="${m}"><b>${m}</b><small>分钟</small></button>`).join('')}
    </div>
    <div class="sleep-custom">
      <input type="number" id="sleep-custom" min="${SLEEP_MIN_MINUTES}" max="${SLEEP_MAX_MINUTES}" step="1" inputmode="numeric" placeholder="自定义 ${SLEEP_MIN_MINUTES}–${SLEEP_MAX_MINUTES} 分钟" aria-label="自定义睡眠定时分钟数" />
      <button type="button" class="btn" data-sleep-custom>开始</button>
    </div>
    <div class="pop__foot"><span>锁屏 / 切后台继续播放与计时</span><span>系统媒体控制可暂停</span></div>
  `;
  openPopover(anchor, html, {
    onMount(el) {
      $('.pop__x', el)?.addEventListener('click', closePopover);
      el.querySelectorAll('[data-sleep-min]').forEach((b) => b.addEventListener('click', () => {
        const m = Number(b.dataset.sleepMin);
        if (state.sleep?.start(m)) {
          showToast(`睡眠定时：${m} 分钟后开始渐弱淡出`, 1800);
          renderSleepUI({ active: true, ending: false, minutes: m, remainingMs: m * 60000 });
        }
      }));
      const customBtn = el.querySelector('[data-sleep-custom]');
      const customInp = el.querySelector('#sleep-custom');
      const startCustom = () => {
        const m = parseSleepMinutes(customInp.value);
        if (m == null) { showToast(`请输入 ${SLEEP_MIN_MINUTES}–${SLEEP_MAX_MINUTES} 之间的分钟数`, 1800); return; }
        if (state.sleep?.start(m)) {
          showToast(`睡眠定时：${m} 分钟后开始渐弱淡出`, 1800);
          renderSleepUI({ active: true, ending: false, minutes: m, remainingMs: m * 60000 });
        }
      };
      customBtn?.addEventListener('click', startCustom);
      customInp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); startCustom(); } });
      el.querySelector('[data-sleep-cancel]')?.addEventListener('click', () => {
        state.sleep?.cancel();
        showToast('已取消睡眠定时', 1400);
      });
      if (state.sleep) renderSleepUI({ active: state.sleep.active, ending: state.sleep.ending, minutes: state.sleep.minutes, remainingMs: state.sleep.remainingMs });
    },
  });
}

function initSleepMedia() {
  initAudioSessionType();
  state.media = createMediaSession({
    onPlay: () => { resumeTransport(); },
    onPause: () => { pauseTransportByUser(); },
    onStop: () => { pauseTransportByUser(); },
  });
  state.sleep = new SleepController({
    engine,
    onState: renderSleepUI,
    onFinish: () => {
      state.userActivated = true;
      updateTransportUI();
      updateMediaPlayback();
      showToast('睡眠定时结束，已渐弱淡出并暂停播放', 2400);
    },
  });
  $('#btn-sleep')?.addEventListener('click', (e) => { e.stopPropagation(); openSleepPopover($('#btn-sleep')); });
  $('#sleep-moon')?.addEventListener('click', (e) => { e.stopPropagation(); openSleepPopover($('#sleep-moon')); });
  updateTransportUI();
  updateMediaMetadata();
  updateMediaPlayback();
  // 音频中断 / 挂起恢复
  window.addEventListener('asmr:ctx-state', (e) => {
    const st = e.detail?.state;
    if (st === 'running') {
      state.ctxEverRunning = true;
      if (state.interrupted) { state.interrupted = false; showToast('音频已恢复播放', 1600); }
    } else if (st && st !== 'closed' && state.userActivated && state.ctxEverRunning && !engine.transportPaused && !state.sleep?.ending) {
      state.interrupted = true;
    }
    updateMediaPlayback();
  });
  // 随机变体：实例起播抽到新变体后同步链状态、弹窗高亮与房间快照
  window.addEventListener('asmr:tool-event', (e) => {
    const d = e.detail;
    if (!d || d.type !== 'variant') return;
    const det = d.detail || {};
    const vid = det.variant;
    if (!vid) return;
    if (state.held && state.held.chain.uid === d.uid) state.held.variant = vid;
    notifyStateChange('set-variant');
    if (!popover.hidden && popoverToolId && popoverToolId === det.toolId) {
      popover.querySelectorAll('.pop__chip').forEach((c) => c.classList.toggle('is-on', c.dataset.variant === vid));
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tryRecoverInterrupted(); });
  window.addEventListener('focus', () => tryRecoverInterrupted());
  window.addEventListener('pageshow', () => tryRecoverInterrupted());
  try {
    navigator.audioSession?.addEventListener?.('statechange', () => {
      if (navigator.audioSession.state === 'interrupted') state.interrupted = true;
      else tryRecoverInterrupted();
    });
  } catch {}
}

// ── 声景可视化 ──────────────────────────────────────────────────────
function updateVizBtn() {
  const b = $('#btn-viz');
  if (!b) return;
  const on = prefs.viz !== false;
  b.classList.toggle('is-on', on);
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = on ? '声景可视化：开（雨丝 / 光晕 / 声像律动）' : '声景可视化：关';
}
function toggleVisualizer(force) {
  const on = typeof force === 'boolean' ? force : !(prefs.viz !== false);
  prefs.viz = on;
  savePrefs();
  state.viz?.setEnabled(on);
  updateVizBtn();
  showToast(on ? '已开启声景可视化' : '已关闭声景可视化', 1200);
}
function initVisualizer() {
  if (!vizCanvas) return;
  state.viz = createVisualizer({ canvas: vizCanvas, engine, api: appApi });
  state.viz.setWeather(state.scene?.current?.weather || 'sunny');
  state.viz.setEnabled(prefs.viz !== false);
  updateVizBtn();
  $('#btn-viz')?.addEventListener('click', (e) => { e.stopPropagation(); toggleVisualizer(); });
  window.addEventListener('asmr:scene-change', (e) => state.viz?.setWeather(e.detail?.scene?.weather));
}

// ── 沉浸舞台增强：环形频谱、纯享模式、全屏 ──────────────────────────
const spectrumBars = [];
function initSpectrumBars() {
  if (!headsetBars || spectrumBars.length) return;
  const NS = 'http://www.w3.org/2000/svg';
  const N = 48, cx = 230, cy = 224, r1 = 150;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 - Math.PI / 2;
    const ln = document.createElementNS(NS, 'line');
    ln.setAttribute('x1', (cx + Math.cos(a) * r1).toFixed(2));
    ln.setAttribute('y1', (cy + Math.sin(a) * r1).toFixed(2));
    ln.setAttribute('x2', (cx + Math.cos(a) * (r1 + 8)).toFixed(2));
    ln.setAttribute('y2', (cy + Math.sin(a) * (r1 + 8)).toFixed(2));
    ln.setAttribute('stroke', 'currentColor');
    ln.setAttribute('stroke-width', '2');
    ln.setAttribute('stroke-linecap', 'round');
    ln.setAttribute('opacity', '0.16');
    headsetBars.appendChild(ln);
    spectrumBars.push({ el: ln, a, phase: i * 0.61 });
  }
}

let zenIdleTimer = null;
function noteZenActivity() {
  document.body.classList.remove('zen-idle');
  if (zenIdleTimer) clearTimeout(zenIdleTimer);
  if (state.zen) zenIdleTimer = setTimeout(() => document.body.classList.add('zen-idle'), 2400);
}
function setZen(force) {
  const on = typeof force === 'boolean' ? force : !state.zen;
  state.zen = on;
  document.body.classList.toggle('zen-mode', on);
  if (zenExit) zenExit.hidden = !on;
  const btn = $('#btn-zen');
  if (btn) { btn.classList.toggle('is-on', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  if (on) {
    closePopover();
    document.body.classList.remove('room-drawer-open');
    showToast('纯享模式 · 只留场景与耳麦；Esc / Z 退出', 1900);
    noteZenActivity();
  } else {
    document.body.classList.remove('zen-idle');
    clearTimeout(zenIdleTimer);
  }
  try { window.dispatchEvent(new CustomEvent('asmr:zen-change', { detail: { zen: on } })); } catch {}
  return on;
}
function syncFullscreenBtn() {
  const on = !!document.fullscreenElement;
  const btn = $('#btn-fullscreen');
  if (btn) {
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? '退出全屏' : '全屏沉浸';
  }
}
async function toggleFullscreen(force) {
  const want = typeof force === 'boolean' ? force : !document.fullscreenElement;
  try {
    if (want) await (document.documentElement.requestFullscreen?.() || Promise.reject(new Error('当前浏览器不支持全屏')));
    else if (document.fullscreenElement) await document.exitFullscreen();
  } catch (err) {
    showToast(`全屏不可用：${err?.message || err}`, 1800);
  }
  syncFullscreenBtn();
}
function initImmersiveControls() {
  initSpectrumBars();
  $('#btn-zen')?.addEventListener('click', (e) => { e.stopPropagation(); setZen(!state.zen); });
  zenExit?.addEventListener('click', () => setZen(false));
  $('#btn-fullscreen')?.addEventListener('click', (e) => { e.stopPropagation(); toggleFullscreen(); });
  document.addEventListener('fullscreenchange', syncFullscreenBtn);
  syncFullscreenBtn();
}

// ── 新手引导 / 快捷键 ───────────────────────────────────────────────
const ONBOARD_STEPS = 3;
function renderOnboarding() {
  const modal = $('#onboarding-modal');
  if (!modal) return;
  const step = clamp(state.onboardingStep, 0, ONBOARD_STEPS - 1);
  modal.querySelectorAll('.onboard-step').forEach((el) => { el.hidden = Number(el.dataset.step) !== step; });
  modal.querySelectorAll('.onboard-dot').forEach((el, i) => el.classList.toggle('is-on', i === step));
  const prev = $('#onboarding-prev');
  const next = $('#onboarding-next');
  if (prev) { prev.disabled = step === 0; prev.textContent = step === 0 ? '跳过' : '上一步'; }
  if (next) next.textContent = step === ONBOARD_STEPS - 1 ? '开始使用' : '下一步';
}
function openOnboarding(step = 0) {
  const modal = $('#onboarding-modal');
  if (!modal) return;
  state.onboardingStep = clamp(Number(step) || 0, 0, ONBOARD_STEPS - 1);
  renderOnboarding();
  openModal(modal);
}
function finishOnboarding(toast = true) {
  try { localStorage.setItem(ONBOARDING_KEY, '1'); } catch {}
  const modal = $('#onboarding-modal');
  if (modal) closeModal(modal);
  if (toast) showToast('提示：按 ? 或点右上角「引导」可随时重看', 2200);
}
function maybeShowOnboarding() {
  try { if (localStorage.getItem(ONBOARDING_KEY)) return; } catch { return; }
  setTimeout(() => {
    try { if (localStorage.getItem(ONBOARDING_KEY)) return; } catch { return; }
    const om = $('#onboarding-modal');
    if (om && !om.hidden) return;
    if (document.querySelector('.modal:not([hidden]), .ai-modal:not([hidden])')) return;
    openOnboarding(0);
  }, 700);
}
function initOnboarding() {
  const modal = $('#onboarding-modal');
  if (!modal) return;
  $('#onboarding-prev')?.addEventListener('click', () => {
    if (state.onboardingStep <= 0) { finishOnboarding(false); return; }
    state.onboardingStep -= 1;
    renderOnboarding();
  });
  $('#onboarding-next')?.addEventListener('click', () => {
    if (state.onboardingStep >= ONBOARD_STEPS - 1) { finishOnboarding(true); return; }
    state.onboardingStep += 1;
    renderOnboarding();
  });
  $('#onboarding-skip')?.addEventListener('click', () => finishOnboarding(false));
  $('#btn-help')?.addEventListener('click', (e) => { e.stopPropagation(); openOnboarding(0); });
  const drawerHelp = $('#btn-drawer-help');
  if (drawerHelp) drawerHelp.addEventListener('click', () => { setRoomDrawer(false); openOnboarding(0); });
  const drawerOnboard = $('#btn-drawer-onboard');
  if (drawerOnboard) drawerOnboard.addEventListener('click', () => { setRoomDrawer(false); openOnboarding(0); });
  const drawerShort = $('#btn-drawer-shortcuts');
  if (drawerShort) drawerShort.addEventListener('click', () => { setRoomDrawer(false); openOnboarding(2); });
}

// ── 手机端房间抽屉 ──────────────────────────────────────────────────
function setRoomDrawer(open) {
  const on = !!open;
  document.body.classList.toggle('room-drawer-open', on);
  const btn = $('#btn-room-drawer');
  if (btn) btn.setAttribute('aria-expanded', on ? 'true' : 'false');
}
function isAnyModalOpen() {
  return !!document.querySelector('.modal:not([hidden]), .ai-modal:not([hidden]), .asmr-room-modal-backdrop');
}
function isEditableTarget(t) {
  if (!(t instanceof Element)) return false;
  if (t.closest('input, textarea, select, [contenteditable="true"]')) return true;
  return !!t.closest('button, a, [role="button"], [tabindex]');
}

// ── 事件绑定 ────────────────────────────────────────────────────────
function bindEvents() {
  // 任意用户手势解锁 / 恢复 AudioContext（播放暂停时不自动解除，避免误恢复）
  const onUserGesture = () => {
    state.userActivated = true;
    if (!engine.transportPaused) engine.resume();
    if (state.interrupted) tryRecoverInterrupted();
  };
  window.addEventListener('pointerdown', onUserGesture, { capture: true, passive: true });
  window.addEventListener('keydown', onUserGesture, { capture: true, passive: true });

  // 指针位置
  window.addEventListener('pointermove', (e) => {
    state.pointer.x = e.clientX;
    state.pointer.y = e.clientY;
    noteZenActivity();
    // 场景景深视差（极轻微，减少晕动）
    if (!document.body.classList.contains('zen-idle')) {
      const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      document.documentElement.style.setProperty('--px', nx.toFixed(3));
      document.documentElement.style.setProperty('--py', ny.toFixed(3));
    }
    if (state.held) moveGhost(e.clientX, e.clientY);
    if (state.held?.using) state.held.chain.setPan(panFromClientX(e.clientX));
    if (lpState.active) {
      const dx = e.clientX - lpState.x0, dy = e.clientY - lpState.y0;
      if (dx * dx + dy * dy > 144) cancelLp();
    }
  }, { passive: true });

  // 视口尺寸变化：按归一化坐标重排听者镜像（光标 / 幽灵条 / 只读弹窗）
  window.addEventListener('resize', () => {
    if (state.mirror) renderAuthorMirror();
  }, { passive: true });

  // 工作区：左键按住使用 / 右键放置 / 触屏长按=放置
  workspace.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.ear-pad')) return;
    if (e.target.closest('.placed')) return;
    if (e.button === 2) {
      e.preventDefault();
      if (state.held) placeHeldAt(e.clientX, e.clientY);
      return;
    }
    if (!state.held) {
      if (e.button === 0) closePopover();
      return;
    }
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    e.preventDefault();
    if (e.pointerType === 'touch') {
      startLp(e, () => {
        if (state.held) { endHeldUse(); placeHeldAt(e.clientX, e.clientY); }
      });
    }
    startHeldUse(e.clientX);
  });

  window.addEventListener('pointerup', (e) => {
    cancelLp();
    if (e.button === 0 || e.pointerType === 'touch' || e.button === -1) endHeldUse();
  });
  window.addEventListener('pointercancel', () => { cancelLp(); endHeldUse(); });
  window.addEventListener('blur', () => { cancelLp(); endHeldUse(); });

  // 禁用工作区右键菜单
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('#app, .held-ghost')) e.preventDefault();
  });

  // 工具栏空白处点击 = 放回手里工具
  toolbar.addEventListener('pointerdown', (e) => {
    if (!state.held) return;
    if (e.target.closest('.tool-card')) return; // 点工具卡片会自己 putBack + 拿新工具
    if (e.target.closest('.popover')) return;
    putBackHeld();
  }, true);

  // 滚轮：手里 > 悬停已放置 > 悬停工具卡片
  window.addEventListener('wheel', (e) => {
    if (e.target.closest('.modal, .popover')) return;
    if (state.locked) return;
    if (state.held) {
      e.preventDefault();
      adjustSpeedTarget({ kind: 'held' }, e.deltaY);
      return;
    }
    const placedEl = e.target.closest?.('.placed');
    if (placedEl) {
      e.preventDefault();
      const item = state.placed.find((p) => p.uid === placedEl.dataset.uid);
      if (item) adjustSpeedTarget({ kind: 'placed', item }, e.deltaY);
      return;
    }
    const card = e.target.closest?.('.tool-card');
    if (card) {
      e.preventDefault();
      adjustSpeedTarget({ kind: 'tool', toolId: card.dataset.id }, e.deltaY);
    }
  }, { passive: false });

  // 点击空白关弹窗
  document.addEventListener('pointerdown', (e) => {
    if (popover.hidden) return;
    if (e.target.closest('.popover') || e.target.closest('.tool-card__vol') || e.target.closest('.placed__badge') || e.target.closest('.ear-pad') || e.target.closest('.held-ghost__badge') || e.target.closest('#btn-master')) return;
    closePopover();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const editable = (() => {
      const t = e.target;
      if (!(t instanceof Element)) return false;
      return !!t.closest('input, textarea, select, [contenteditable="true"]');
    })();
    if (e.key === 'Escape') {
      if (state.zen) { setZen(false); return; }
      if (!popover.hidden) { closePopover(); return; }
      const openModalEl = document.querySelector('.modal:not([hidden])');
      if (openModalEl && openModalEl.id !== 'nsfw-modal') { closeModal(openModalEl); return; }
      if (document.body.classList.contains('room-drawer-open')) { setRoomDrawer(false); return; }
      if (state.held) putBackHeld();
      return;
    }
    if (editable) return;
    const interactive = (() => {
      const t = e.target;
      if (!(t instanceof Element)) return false;
      return !!t.closest('button, a, [role="button"], [tabindex]');
    })();
    if (e.key === ' ' || e.code === 'Space') {
      if (isAnyModalOpen() || document.body.classList.contains('room-drawer-open') || interactive) return;
      e.preventDefault();
      toggleTransport();
      return;
    }
    if (e.key === 'z' || e.key === 'Z') {
      if (isAnyModalOpen()) return;
      e.preventDefault();
      setZen(!state.zen);
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      if (isAnyModalOpen()) return;
      e.preventDefault();
      toggleFullscreen();
      return;
    }
    if (/^[0-9]$/.test(e.key)) {
      if (isAnyModalOpen() || document.body.classList.contains('room-drawer-open')) return;
      const tabs = [...SPECIAL_TABS, ...state.cats];
      const idx = e.key === '0' ? 9 : Number(e.key) - 1;
      const target = tabs[idx];
      if (target) {
        e.preventDefault();
        selectCategory(target.id);
        if (!(target.nsfw && !state.nsfwConfirmed)) showToast(`切换分类：${target.name}`, 800);
      }
      return;
    }
    if (e.key === '?' || e.key === 'h' || e.key === 'H') {
      if (isAnyModalOpen()) return;
      e.preventDefault();
      openOnboarding(e.key === '?' ? 2 : 0);
    }
  });

  // 手机端房间抽屉
  $('#btn-room-drawer')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setRoomDrawer(!document.body.classList.contains('room-drawer-open'));
  });
  $('#room-drawer-backdrop')?.addEventListener('click', () => setRoomDrawer(false));

  // 耳麦左右耳
  $('#ear-left').addEventListener('pointerdown', (e) => e.stopPropagation());
  $('#ear-right').addEventListener('pointerdown', (e) => e.stopPropagation());
  $('#ear-left').addEventListener('click', (e) => { e.stopPropagation(); openEarPopover('L', $('#ear-left')); });
  $('#ear-right').addEventListener('click', (e) => { e.stopPropagation(); openEarPopover('R', $('#ear-right')); });

  // 拿着工具时点幽灵上的齿轮
  ghostBadge.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); });
  ghostBadge.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.held) openToolPopover({ kind: 'held' }, ghostBadge);
  });

  // 总音量
  $('#btn-master').addEventListener('click', (e) => { e.stopPropagation(); openMasterPopover($('#btn-master')); });

  // 设备面板
  $('#btn-devices').addEventListener('click', openDeviceModal);
  initModals();
  bindPresetsEvents();

  // 引擎事件
  window.addEventListener('asmr:mic-error', (e) => {
    showToast(e.detail?.message || '麦克风不可用', 2600);
  });
  window.addEventListener('asmr:speaker-active', () => { maybeShowSpeakerHint(); });
  window.addEventListener('asmr:lightning', (e) => {
    flashLightning(e.detail?.strength ?? 0.7);
    state.scene?.flash?.(e.detail?.strength ?? 0.7);
  });

  // 左侧房间（#1 占位；#5 AI / #7 多人模块接入）
  $('#room-single').addEventListener('click', () => {
    if (state.ai?.close) state.ai.close();
    setRoom('single');
    if (isNarrowScreen()) setRoomDrawer(false);
  });
  $('#room-ai').addEventListener('click', () => {
    if (state.ai?.open) { state.ai.open(); setRoom('ai'); }
    else showToast('AI 模式即将开放', 1400);
    if (isNarrowScreen()) setRoomDrawer(false);
  });
  $('#room-multi').addEventListener('click', () => {
    setRoom('multi');
    // 桌面端侧栏常驻房间列表，点击直接弹创建；移动端在抽屉内展开多人房间面板。
    if (state.rooms?.open && !isNarrowScreen()) state.rooms.open();
    else if (!state.rooms) showToast('多人房间加载中…', 1400);
  });
  // 移动端：点击浮层外部关闭多人房间浮层
  document.addEventListener('pointerdown', (e) => {
    if (!isNarrowScreen()) return;
    const ro = document.getElementById('room-online');
    if (!ro || !ro.classList.contains('is-open')) return;
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('#room-online') || t.closest('#room-multi') || t.closest('.asmr-room-modal-backdrop')) return;
    if (state.mode === 'multi') setRoom('single');
  });
}

function isNarrowScreen() {
  return typeof matchMedia === 'function' && matchMedia('(max-width: 860px)').matches;
}

function setRoom(mode) {
  state.mode = mode;
  document.querySelectorAll('.room-item[data-room]').forEach((b) => b.classList.toggle('is-active', b.dataset.room === mode));
  const ro = document.getElementById('room-online');
  if (ro) ro.classList.toggle('is-open', mode === 'multi');
}

// ── 触屏长按辅助 ────────────────────────────────────────────────────
const lpState = { active: false, timer: null, x0: 0, y0: 0, cb: null, fired: false };
function startLp(e, cb) {
  cancelLp();
  lpState.active = true; lpState.x0 = e.clientX; lpState.y0 = e.clientY; lpState.cb = cb; lpState.fired = false;
  lpState.timer = setTimeout(() => {
    if (!lpState.active) return;
    lpState.fired = true;
    const fn = lpState.cb;
    lpState.active = false; lpState.timer = null; lpState.cb = null;
    try { fn?.(); } catch (err) { console.warn(err); }
  }, LONG_PRESS_MS);
}
function cancelLp() {
  if (lpState.timer) clearTimeout(lpState.timer);
  lpState.active = false; lpState.timer = null; lpState.cb = null;
}

// ── 闪电闪屏 ────────────────────────────────────────────────────────
function flashLightning(strength = 0.7) {
  const s = clamp(Number(strength) || 0.7, 0.2, 1);
  flashEl.style.setProperty('--flash', String(s));
  flashEl.classList.remove('is-flash');
  // 强制重排以重启动画
  void flashEl.offsetWidth;
  flashEl.classList.add('is-flash');
}

// ── 弹窗（设备 / 18+）──────────────────────────────────────────────
function openModal(modal) { modal.hidden = false; }
function closeModal(modal) { modal.hidden = true; }
function initModals() {
  document.querySelectorAll('.modal').forEach((m) => {
    m.addEventListener('pointerdown', (e) => { if (e.target === m) closeModal(m); });
    m.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(m)));
  });

  // 18+ 确认
  $('#nsfw-cancel').addEventListener('click', () => { closeModal($('#nsfw-modal')); nsfwPending = null; });
  $('#nsfw-ok').addEventListener('click', () => {
    closeModal($('#nsfw-modal'));
    const cb = nsfwPending; nsfwPending = null;
    cb?.();
  });

  // 设备面板
  $('#dev-refresh').addEventListener('click', () => refreshDevices(true));
  $('#dev-output').addEventListener('change', async (e) => {
    const id = e.target.value;
    try {
      await engine.setOutputDevice(id);
      showToast(id ? `输出设备：${e.target.selectedOptions[0]?.textContent || '已切换'}` : '已恢复系统默认输出');
      if (engine.micOwners.size) maybeShowSpeakerHint();
    } catch (err) {
      showToast(err?.message || '切换输出设备失败', 2400);
      e.target.value = engine.outputDeviceId || '';
    }
  });
  $('#dev-input').addEventListener('change', async (e) => {
    const id = e.target.value;
    try {
      await engine.setInputDevice(id);
      showToast(id ? `输入麦克风：${e.target.selectedOptions[0]?.textContent || '已切换'}` : '已恢复系统默认麦克风');
    } catch (err) {
      showToast(err?.message || '切换输入设备失败', 2400);
    }
  });
}

let nsfwPending = null;
function openNsfwGate(onConfirm) {
  nsfwPending = onConfirm;
  openModal($('#nsfw-modal'));
}

async function openDeviceModal() {
  engine.ensure();
  engine.resume();
  $('#device-modal').hidden = false;
  await refreshDevices(false);
}

async function refreshDevices(requestPerm = false) {
  const outSel = $('#dev-output');
  const inSel = $('#dev-input');
  const note = $('#dev-note');
  if (requestPerm) {
    // 申请一次麦克风以解锁设备名称（用户主动点刷新）
    try { await engine.acquireMic(); } catch (err) { showToast(micErrText(err), 2200); }
  }
  const { outputs, inputs } = await engine.listDevices();
  fillSelect(outSel, outputs, engine.outputDeviceId, '系统默认输出');
  fillSelect(inSel, inputs, engine.inputDeviceId, '系统默认麦克风');
  const hasSink = !!(engine.ctx && typeof engine.ctx.setSinkId === 'function');
  note.textContent = hasSink
    ? '输出切换依赖浏览器 AudioContext.setSinkId（Chrome / Edge 110+）。麦克风声音只在放置「小音箱」工具后从音箱所在位置放出，不会直接进耳机；小音箱已加限幅 + 软削波保护，音量上限 80%，防止爆音/啸叫。'
    : '当前浏览器不支持切换输出扬声器（需 Chrome / Edge 110+），输入麦克风仍可切换。麦克风声音只在放置「小音箱」工具后从音箱位置放出；小音箱已加限幅 + 软削波保护，音量上限 80%。';
  if (!outputs.length && !inputs.length) note.textContent += ' 设备列表为空：请检查浏览器音频权限或点击「刷新设备」。';
  function fillSelect(sel, list, current, defLabel) {
    sel.innerHTML = '';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = defLabel;
    sel.appendChild(defOpt);
    for (const d of list) {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.label;
      sel.appendChild(o);
    }
    sel.value = current || '';
    if (sel.value !== (current || '')) sel.value = '';
  }
  function micErrText(err) {
    if (err?.name === 'NotAllowedError') return '麦克风权限被拒绝';
    if (err?.name === 'NotFoundError') return '未找到麦克风';
    return `无法获取麦克风：${err?.message || ''}`;
  }
}

// ── 音量电平脉冲（视觉）───────────────────────────────────────────
let meterRaf = 0;
let meterSmooth = 0;
let meterStarted = false;
function startMeter() {
  if (meterStarted) return;
  meterStarted = true;
  const lvlEl = headset;
  const earL = $('#ear-left'), earR = $('#ear-right');
  const RING_C = 2 * Math.PI * 186;
  let tickCount = 0;
  const tick = () => {
    meterRaf = requestAnimationFrame(tick);
    tickCount++;
    let raw = 0;
    if (engine.ctx && engine.ctx.state === 'running' && !engine.transportPaused) {
      try { raw = engine.getLevel(); } catch { raw = 0; }
    }
    const target = clamp(raw * 3.4, 0, 1);
    meterSmooth += (target - meterSmooth) * (target > meterSmooth ? 0.42 : 0.08);
    const lvl = meterSmooth;
    state.vizSmooth = lvl;
    lvlEl.style.setProperty('--lvl', lvl.toFixed(3));
    document.body.style.setProperty('--lvl', lvl.toFixed(3));
    // 中央总电平光环
    if (headsetRingLvl) {
      headsetRingLvl.style.strokeDashoffset = (RING_C * (1 - lvl * 0.92)).toFixed(2);
      headsetRingLvl.style.strokeWidth = (3 + lvl * 3.5).toFixed(2);
      headsetRingLvl.style.opacity = (0.35 + lvl * 0.65).toFixed(3);
    }
    // 环绕频谱柱：随总电平与节拍起伏（每 2 帧更新更省）
    if (spectrumBars.length && (tickCount & 1) === 0) {
      const now = performance.now() / 1000;
      for (let i = 0; i < spectrumBars.length; i++) {
        const b = spectrumBars[i];
        const wave = 0.5 + 0.5 * Math.sin(now * (2.2 + (i % 5) * 0.5) + b.phase);
        const band = 0.55 + 0.45 * Math.sin(i * 1.31 + now * 1.7);
        const len = 5 + lvl * 26 * (0.35 + wave * 0.65) * (0.6 + band * 0.5);
        const r2 = 150 + len;
        b.el.setAttribute('x2', (230 + Math.cos(b.a) * r2).toFixed(2));
        b.el.setAttribute('y2', (224 + Math.sin(b.a) * r2).toFixed(2));
        b.el.setAttribute('opacity', (0.12 + lvl * 0.62 * (0.45 + wave * 0.55)).toFixed(3));
      }
    }
    // 左右耳瓣：各自声道能量发光 / 脉动
    const panInfo = computePanEnergy(state.placed, state.held);
    const lNorm = panInfo.total > 0.001 ? panInfo.left * 2 : 1; // 居中时左右各 1
    const rNorm = panInfo.total > 0.001 ? panInfo.right * 2 : 1;
    const eL = clamp(lvl * (0.18 + lNorm * 0.9) * clamp(prefs.ear.L, 0, 1.5), 0, 1);
    const eR = clamp(lvl * (0.18 + rNorm * 0.9) * clamp(prefs.ear.R, 0, 1.5), 0, 1);
    if (earL) { earL.style.setProperty('--ear-lvl', eL.toFixed(3)); earL.classList.toggle('is-live', eL > 0.035); }
    if (earR) { earR.style.setProperty('--ear-lvl', eR.toFixed(3)); earR.classList.toggle('is-live', eR > 0.035); }
    // 已放置声源点：光晕随音量脉动
    for (const item of state.placed) {
      if (!item.el) continue;
      const v = item.on ? clamp((Number(item.chain?.volume) || 0) * (0.35 + lvl * 1.7), 0, 1) : 0;
      item.el.style.setProperty('--src-lvl', v.toFixed(3));
    }
  };
  tick();
  void meterRaf;
}

// ── 可选模块挂载（场景 #4 / AI #5 / 多人 #7 / 上传 #6 / 多人音频 #8）────────
const appApi = {
  engine,
  get state() { return state; },
  get tools() { return state.tools; },
  get toolById() { return state.toolById; },
  get cats() { return state.cats; },
  prefs,
  savePrefs,
  showToast,
  setCategory: selectCategory,
  setRoom,
  openPopover,
  closePopover,
  panicClosePopover: closePopover,
  flashLightning,
  renderPanel,
  refreshPanel() { renderPanel(); },
  setCategoryRenderer(id, fn) {
    if (typeof fn === 'function') catRenderers.set(id, fn); else catRenderers.delete(id);
    if (state.activeCat === id) renderPanel();
  },
  /** 创建与默认一致的工具栏卡片（拿取/放置/调速全部交互通用） */
  createToolCardEl(tool) { return createToolCard(tool); },

  /**
   * 作者侧镜像数据：当前要同步给听者的展示状态（分类 / 手持 / 指针 / 当前打开的工具弹窗）
   * @returns {{category:string, held:null|{toolId:string,using:boolean}, pointer:{x:number,y:number}, popover:null|{kind:'tool'|'held'|'placed',toolId:string,uid:string,x:number,y:number,volume:number,speed:number,variant:string,pan:number}}}
   */
  getMirrorData() {
    const vw = Math.max(1, window.innerWidth || 1);
    const vh = Math.max(1, window.innerHeight || 1);
    const rawX = Number(state.pointer?.x), rawY = Number(state.pointer?.y);
    const pointer = {
      x: clamp(Number.isFinite(rawX) ? rawX / vw : 0.5, 0, 1),
      y: clamp(Number.isFinite(rawY) ? rawY / vh : 0.5, 0, 1),
    };
    const held = state.held ? { toolId: state.held.toolId, using: !!state.held.using } : null;
    let pop = null;
    if (popoverCtx && !popover.hidden) {
      const ctx = popoverCtx;
      const tool = state.toolById.get(ctx.toolId);
      let alive = !!tool && typeof ctx.getState === 'function';
      if (alive && ctx.kind === 'held') alive = !!state.held && state.held.toolId === ctx.toolId;
      if (alive && ctx.kind === 'placed') alive = state.placed.some((p) => p.uid === ctx.uid);
      if (alive) {
        let st = {};
        try { st = ctx.getState() || {}; } catch { st = {}; }
        const r = popover.getBoundingClientRect();
        const posOk = Number.isFinite(r.left) && Number.isFinite(r.top);
        const volume = Number(st.volume), speed = Number(st.speed), pan = Number(st.pan);
        pop = {
          kind: ctx.kind,
          toolId: ctx.toolId,
          uid: ctx.uid || '',
          x: clamp(posOk ? r.left / vw : 0.5, 0, 1),
          y: clamp(posOk ? r.top / vh : 0.5, 0, 1),
          volume: clamp(Number.isFinite(volume) ? volume : 0.8, 0, 1.5),
          speed: clamp(Number.isFinite(speed) ? speed : 1, SPEED_MIN, SPEED_MAX),
          variant: typeof st.variant === 'string' ? st.variant : '',
          pan: clamp(Number.isFinite(pan) ? pan : 0, -1, 1),
        };
      }
    }
    return { category: state.activeCat || '', held, pointer, popover: pop };
  },

  /**
   * 听者镜像：按服务器下发的作者快照渲染只读画面。
   * 仅当 state 非空且 state.listener === true 时渲染；否则清除全部镜像 UI 与状态。
   * （快照未带 listener 字段时回退看本地 state.listener；显式 listener:false 一律清除）
   */
  applyAuthorMirror(stateOrNull) {
    applyAuthorMirrorState(stateOrNull);
  },

  /**
   * 程序化放置工具（AI 模式 / 多人同步用）。返回可操作句柄。
   * opts: { on, volume, speed, variant, pan, uid, mirror }
   *   - uid：有效且不重复时用作用实例 uid
   *   - pan：显式声像（缺省沿用 (x-0.5)*2）
   *   - mirror：听者镜像项——不唤醒音频、不 start、不记最近、不派发同步事件、volume 恒 0
   */
  placeTool(toolId, x, y, opts = {}) {
    const tool = state.toolById.get(toolId);
    if (!tool) return null;
    const mirror = opts.mirror === true;
    if (!mirror) {
      ensureTransportPlay();
      engine.resume();
    }
    const xf = clamp(Number.isFinite(Number(x)) ? Number(x) : 0.5, 0.04, 0.96);
    const yf = clamp(Number.isFinite(Number(y)) ? Number(y) : 0.5, 0.1, 0.92);
    const volIn = opts.volume ?? tool.defaultVolume ?? 0.8;
    const spdIn = opts.speed ?? tool.defaultSpeed ?? 1;
    const rawVolume = clamp(Number.isFinite(Number(volIn)) ? Number(volIn) : 0.8, 0, 1.5);
    const volume = mirror ? 0 : rawVolume; // 镜像项静音：只展示，不发声
    const speed = clamp(Number.isFinite(Number(spdIn)) ? Number(spdIn) : 1, SPEED_MIN, SPEED_MAX);
    const explicitVariant = typeof opts.variant === 'string' && opts.variant ? opts.variant : undefined;
    const variant = explicitVariant || (isRandomVariantTool(tool) ? undefined : (tool.variants?.[0]?.id ?? undefined));
    const pan = Number.isFinite(Number(opts.pan)) ? clamp(Number(opts.pan), -1, 1) : clamp((xf - 0.5) * 2, -1, 1);
    const chain = engine.createChain(tool, { volume, speed, variant, pan });
    const wantUid = typeof opts.uid === 'string' && opts.uid && !state.placed.some((p) => p.uid === opts.uid) ? opts.uid : '';
    const item = { uid: wantUid || nextPlacedUid(), toolId, x: xf, y: yf, on: opts.on !== false, chain };
    if (mirror) item._mirror = true;
    item.el = createPlacedEl(item);
    placedLayer.appendChild(item.el);
    state.placed.push(item);
    if (item.on) {
      if (mirror) item.el.classList.add('is-on'); // 镜像项只切视觉，不 start 音频
      else chain.start();
    }
    if (!mirror) markRecent(toolId);
    if (mirror) { if (state.mirror) updateStatus(true); }
    else { updateStatus(); notifyStateChange('place-tool'); }
    return makePlacedHandle(item);
  },

  /**
   * 增量更新已放置项（听者镜像增量同步用）。按 uid 查找，不存在返回 null。
   * patch: { x, y, on, volume, speed, pan, variant }；不派发 notifyStateChange（避免回环）
   */
  updatePlaced(uid, patch = {}) {
    const item = state.placed.find((p) => p.uid === uid);
    if (!item) return null;
    const mirror = !!item._mirror;
    const p = patch && typeof patch === 'object' ? patch : {};
    let statusDirty = false;
    if (p.x != null && Number.isFinite(Number(p.x))) {
      item.x = clamp(Number(p.x), 0.04, 0.96);
      if (item.el) item.el.style.left = `${(item.x * 100).toFixed(2)}%`;
      statusDirty = true;
    }
    if (p.y != null && Number.isFinite(Number(p.y))) {
      item.y = clamp(Number(p.y), 0.1, 0.92);
      if (item.el) item.el.style.top = `${(item.y * 100).toFixed(2)}%`;
      statusDirty = true;
    }
    if (p.on != null) {
      const want = !!p.on;
      if (item.on !== want) {
        item.on = want;
        item.el?.classList.toggle('is-on', want);
        if (!mirror) {
          if (want) { ensureTransportPlay(); item.chain.start(); } else item.chain.stop();
        }
      } else {
        item.el?.classList.toggle('is-on', want);
      }
      statusDirty = true;
    }
    if (p.volume != null && Number.isFinite(Number(p.volume))) {
      item.chain.setVolume(mirror ? 0 : clamp(Number(p.volume), 0, 1.5));
    }
    if (p.speed != null && Number.isFinite(Number(p.speed))) {
      item.chain.setSpeed(clamp(Number(p.speed), SPEED_MIN, SPEED_MAX));
    }
    if (p.pan != null && Number.isFinite(Number(p.pan))) {
      item.chain.setPan(clamp(Number(p.pan), -1, 1));
    }
    if (typeof p.variant === 'string') {
      // 空串同样落到链上（还原默认变体）；忽略空串会让 rooms.js 的增量 diff 永远判定为脏
      item.chain.setVariant(p.variant);
    }
    // 不调用 notifyStateChange：镜像项仅在镜像态刷新顶部作者状态
    if (mirror) { if (state.mirror) updateStatus(true); }
    else if (statusDirty) updateStatus(true);
    return makePlacedHandle(item);
  },

  /** 按 uid 移除已放置项（镜像项静默：无 toast、不派发同步事件） */
  removePlaced(uid) {
    return removePlacedByUid(uid);
  },
  clearPlaced() {
    for (const item of [...state.placed]) removePlacedByUid(item.uid);
  },
  setLocked(v) {
    state.locked = !!v;
    document.body.classList.toggle('is-locked', state.locked);
    if (state.locked) {
      putBackHeld(true);
      closePopover();
    }
    updateStatus();
  },
  /** 多人房间听者模式：静音本地场景环境底噪（工具链由 rooms.js 负责静音）；作者/离房还原。 */
  setListenerMode(v) {
    state.listener = !!v;
    document.body.classList.toggle('is-listener', state.listener);
    const amb = state.scene?.amb?.chain;
    if (amb) amb.setVolume(state.listener ? 0 : prefs.amb);
    // 退出听者模式：清除镜像展示（只读 UI / 只读已放置项）
    if (!state.listener) clearAuthorMirror();
    updateStatus();
    return state.listener;
  },
  setEarVolume(side, v) {
    const s = side === 'L' ? 'L' : 'R';
    const nv = clamp(Number(v), 0, 1.5);
    prefs.ear[s] = nv;
    savePrefs();
    engine.setEarVolume(s, nv);
    updateEarUI();
  },
  setMasterVolume(v) {
    const nv = clamp(Number(v), 0, 1.5);
    prefs.master = nv;
    savePrefs();
    engine.setMasterVolume(nv);
    state.sleep?.onMasterChange?.();
    updateMasterUI();
  },
  setAiStatus(text) {
    state.aiStatus = text || null;
    updateStatus();
  },
  setSceneById(id) {
    const sc = state.scene?.scenes?.find((s) => s.id === id);
    if (sc) state.scene.apply(sc);
    return !!sc;
  },
  /** 混音预设：保存 / 应用 / 分享码 / 列表 */
  openPresets: openPresetsModal,
  refreshPresets: refreshPresetsUI,
  getPresets() { return presetList.slice(); },
  buildCurrentPreset,
  saveCurrentPreset,
  applyPreset,
  sharePreset,
  importPresetCode,
  applyPresetFromUrl,
  saveAiPreset,
  /** 睡眠定时 / 媒体控制 / 声景可视化 / 新手引导 */
  toggleTransport,
  isTransportPaused() { return !!engine.transportPaused; },
  getSleepController() { return state.sleep; },
  getMediaSessionController() { return state.media; },
  toggleVisualizer,
  getVisualizer() { return state.viz; },
  openOnboarding,
  setZen,
  toggleFullscreen,
  isZen() { return state.zen; },
  showSpeedDial,
  openEarPopover,
  /** 收藏 / 最近使用 */
  toggleFavorite,
  isFavorite,
  markRecent,
  /** 小音箱首次戴耳机提示（测试可直接触发） */
  maybeShowSpeakerHint,
  toolsForSpecial(kind) {
    const ids = kind === 'fav' ? prefs.favorites : prefs.recent;
    return ids.map((id) => state.toolById.get(id)).filter(Boolean).map((t) => t.id);
  },
  /** 18+ 确认门：返回 Promise，确认后 resolve(true)，取消 resolve(false) */
  ensureNsfw() {
    if (state.nsfwConfirmed) return Promise.resolve(true);
    return new Promise((resolve) => {
      openNsfwGate(() => {
        state.nsfwConfirmed = true;
        prefs.nsfw = true;
        savePrefs();
        resolve(true);
      });
      if (nsfwPending) nsfwPending = () => {
        state.nsfwConfirmed = true;
        prefs.nsfw = true;
        savePrefs();
        resolve(true);
      };
    });
  },

  addTools(extra) {
    // 动态追加工具（#6 上传音频 / 管理员公开）
    for (const t of extra || []) {
      if (!t || !t.id || state.toolById.has(t.id)) continue;
      state.tools.push(t);
      state.toolById.set(t.id, t);
    }
    state.cats = groupTools(state.tools, getActiveCategories(getCmsConfig()));
    renderCats();
    renderPanel();
  },
  removeTool(id) {
    state.tools = state.tools.filter((t) => t.id !== id);
    state.toolById.delete(id);
    state.cats = groupTools(state.tools, getActiveCategories(getCmsConfig()));
    renderCats();
    renderPanel();
  },
  setBackground(url) {
    if (!sceneLayer) return;
    if (url) {
      sceneLayer.style.backgroundImage = `url("${url}")`;
      sceneLayer.classList.add('has-image');
    } else {
      sceneLayer.classList.remove('has-image');
      sceneLayer.style.backgroundImage = '';
    }
  },
  get workspace() { return workspace; },
  get placedLayer() { return placedLayer; },
  get toolbar() { return toolbar; },
  get sceneFxCanvas() { return sceneFxCanvas; },
};
window.__asmr = appApi; // 便于调试与可选模块接入
window.dispatchEvent(new CustomEvent('asmr:ready', { detail: appApi }));

// ── 场景系统（#4）：12 张底图 × 昼夜天气切换 + Canvas 粒子 + 环境底噪 ─────────
const SCENE_TONES = {
  sunny: { day: ['#ff9a3c', '#ffd2a6', '#c8641e', '#ff5c7a'], night: ['#8aa4ff', '#c9d5ff', '#3e55c8', '#a07cff'] },
  rain: { day: ['#47c4f5', '#b8e8ff', '#1976a8', '#6b7dff'], night: ['#7c9cff', '#c4d4ff', '#3f55c8', '#a17aff'] },
  thunder: { day: ['#a184ff', '#d9ceff', '#5a3cc8', '#55c8ff'], night: ['#b594ff', '#e2d6ff', '#603cd4', '#63d0ff'] },
  snow: { day: ['#7fd4ff', '#d9f3ff', '#3a8fc0', '#a7b8ff'], night: ['#a3bdff', '#dbe6ff', '#4a65c8', '#c8b2ff'] },
};
function toneForScene(scene) {
  const w = String(scene?.weather || 'sunny');
  const kind = /thunder/.test(w) ? 'thunder' : /rain/.test(w) ? 'rain' : /snow/.test(w) ? 'snow' : 'sunny';
  const period = scene?.period === 'night' ? 'night' : 'day';
  return SCENE_TONES[kind][period];
}
function applySceneTone(scene) {
  const [accent, soft, deep, accent2] = toneForScene(scene);
  const root = document.documentElement;
  root.style.setProperty('--red', accent);
  root.style.setProperty('--red-soft', soft);
  root.style.setProperty('--red-deep', deep);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-soft', soft);
  root.style.setProperty('--accent-2', accent2);
  const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16)).join(', ');
  root.style.setProperty('--accent-rgb', rgb);
  document.body.dataset.weather = scene?.weather || 'sunny';
  document.body.dataset.period = scene?.period || 'day';
  document.body.dataset.scene = scene?.id || '';
}

function createSceneController(scenes, fxMod) {
  const ctrl = {
    scenes,
    current: null,
    amb: null,   // { chain, scene }
    fx: null,
    _transTimer: null,
    apply(scene) {
      if (!scene) return;
      const prev = ctrl.current;
      ctrl.current = scene;
      prefs.scene = scene.id;
      savePrefs();
      // 场景色调映射 UI 强调色
      applySceneTone(scene);
      if (sceneBadgeName) sceneBadgeName.textContent = scene.name;
      if (sceneBadgeMeta) sceneBadgeMeta.textContent = `${scene.period === 'night' ? 'NIGHT' : 'DAY'} // ${String(scene.weather || '').toUpperCase()}`;
      // 底图电影感转场
      if (sceneLayer) {
        sceneLayer.classList.remove('has-image');
        sceneLayer.classList.add('is-switching');
        sceneLayer.style.backgroundImage = `url("${scene.image}")`;
        void sceneLayer.offsetWidth; // 重启入场动画
        sceneLayer.classList.add('has-image');
        setTimeout(() => sceneLayer.classList.remove('is-switching'), 950);
      }
      if (sceneTransition) {
        sceneTransition.classList.remove('is-switching');
        void sceneTransition.offsetWidth;
        if (prev && prev.id !== scene.id) sceneTransition.classList.add('is-switching');
      }
      // Canvas 粒子 / 光效
      try {
        if (!ctrl.fx && fxMod?.SceneFX) {
          ctrl.fx = new fxMod.SceneFX(sceneFxCanvas);
          ctrl.fx.start();
        }
        ctrl.fx?.setWeather?.(scene.weather);
      } catch (err) { console.warn('[asmr] scene fx', err); }
      // 环境底噪（程序合成，独立 ToolChain）
      try {
        ctrl.amb?.chain?.dispose();
        const tool = {
          id: `scene-amb-${scene.id}`,
          name: `${scene.name} · 环境底噪`,
          icon: '🌫',
          kind: 'synth',
          category: 'scene',
          desc: '很轻的环境底噪，随场景切换',
          create: (env) => scene.createAmbience(env),
        };
        const chain = engine.createChain(tool, { volume: state.listener ? 0 : prefs.amb, speed: 1, pan: 0 });
        chain.start();
        ctrl.amb = { chain, scene };
      } catch (err) { console.warn('[asmr] scene ambience', err); }
      if (state.activeCat === 'scene') renderPanel();
      try { window.dispatchEvent(new CustomEvent('asmr:scene-change', { detail: { scene } })); } catch {}
      updateMediaMetadata();
      notifyStateChange('scene');
      showToast(`场景：${scene.name}`);
    },
    flash(strength) { try { ctrl.fx?.flash?.(strength); } catch {} },
    setAmbVolume(v) {
      prefs.amb = clamp(v, 0, 1.5);
      savePrefs();
      ctrl.amb?.chain?.setVolume(state.listener ? 0 : prefs.amb);
    },
    renderPanel(container) {
      const cur = ctrl.current;
      const wrap = document.createElement('div');
      wrap.className = 'scene-panel';
      for (const period of ['day', 'night']) {
        const group = document.createElement('div');
        group.className = 'scene-group';
        const k = document.createElement('div');
        k.className = 'scene-group__k';
        k.textContent = period === 'day' ? '白天' : '夜晚';
        group.appendChild(k);
        const grid = document.createElement('div');
        grid.className = 'scene-grid';
        for (const sc of scenes.filter((s) => s.period === period)) {
          const card = document.createElement('div');
          card.className = `scene-card${cur && cur.id === sc.id ? ' is-active' : ''}`;
          card.dataset.scene = sc.id;
          card.tabIndex = 0;
          card.setAttribute('role', 'button');
          card.setAttribute('aria-label', `场景：${sc.name}`);
          card.setAttribute('aria-pressed', cur && cur.id === sc.id ? 'true' : 'false');
          card.title = `${sc.name} · 点击切换场景`;
          card.innerHTML = `
            <img class="scene-card__img" src="${escapeHtml(sc.image)}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none'" />
            <span class="scene-card__name">${escapeHtml(sc.name)}</span>
            <button type="button" class="scene-card__vol" title="环境底噪音量" aria-label="${escapeHtml(sc.name)} 环境底噪音量">🌫</button>
          `;
          card.addEventListener('click', (e) => {
            if (e.target.closest('.scene-card__vol')) return;
            ctrl.apply(sc);
          });
          card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctrl.apply(sc); }
          });
          const volBtn = card.querySelector('.scene-card__vol');
          volBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openAmbPopover(volBtn, sc);
          });
          grid.appendChild(card);
        }
        group.appendChild(grid);
        wrap.appendChild(group);
      }
      // 底图来源与授权清单入口（当前 12 张底图均为 AI 生成、无第三方版权）
      const credits = document.createElement('div');
      credits.className = 'scene-credits';
      credits.innerHTML = '底图来源：AI 生成（Doubao / Seedream 5.5），无第三方版权 · <a href="/asmr/scenes/SOURCES.md" target="_blank" rel="noopener">来源与授权清单</a>';
      wrap.appendChild(credits);
      container.appendChild(wrap);
    },
  };
  return ctrl;
}

function openAmbPopover(anchor, scene) {
  const val = prefs.amb;
  const active = state.scene?.current;
  const html = `
    <div class="pop__head">
      <span class="pop__ico">🌫</span>
      <div class="pop__title"><b>环境底噪</b><small>${escapeHtml(scene?.name || active?.name || '当前场景')} · 很轻的一层环境音</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <label class="pop__row">
      <span class="pop__k">音量</span>
      <input type="range" min="0" max="150" step="1" value="${Math.round(val * 100)}" data-k="amb" aria-label="环境底噪音量" />
      <output>${Math.round(val * 100)}%</output>
    </label>
    <div class="pop__quick">
      <button type="button" class="pop__chip" data-amb="0">静音</button>
      <button type="button" class="pop__chip" data-amb="1">100%</button>
      <button type="button" class="pop__chip" data-amb="1.3">130%</button>
    </div>
    <div class="pop__foot"><span>点击场景卡片可切换</span><span>切换后底噪随之变化</span></div>
  `;
  openPopover(anchor, html, {
    onMount(el) {
      el.querySelector('.pop__x').addEventListener('click', closePopover);
      const inp = el.querySelector('input[data-k="amb"]');
      const out = el.querySelector('output');
      const apply = (v) => {
        const nv = clamp(v, 0, 1.5);
        state.scene?.setAmbVolume?.(nv);
        if (inp) inp.value = Math.round(nv * 100);
        if (out) out.textContent = `${Math.round(nv * 100)}%`;
      };
      inp.addEventListener('input', () => apply(Number(inp.value) / 100));
      el.querySelectorAll('[data-amb]').forEach((b) => b.addEventListener('click', () => apply(Number(b.dataset.amb))));
    },
  });
}

async function tryMountScenes() {
  let mod = null;
  try { mod = await import('./scenes.js'); } catch { /* 场景模块尚未就绪 */ }
  if (!mod?.SCENES?.length) return;
  let fxMod = null;
  try { fxMod = await import('./scene-fx.js'); } catch { /* 粒子模块可选 */ }
  const scenes = applySceneConfig(mod.SCENES, getCmsConfig());
  state.scene = createSceneController(scenes, fxMod);
  const saved = scenes.find((s) => s.id === prefs.scene);
  const initial = saved || scenes.find((s) => s.id === 'day-sunny') || scenes[0];
  if (initial) state.scene.apply(initial);
  if (state.activeCat === 'scene') renderPanel();
}

async function tryMountRooms() {
  let mod = null;
  try { mod = await import('./rooms.js'); } catch { return; }
  if (typeof mod?.initRooms !== 'function') return;
  try {
    const ctrl = await mod.initRooms({
      listEl: document.getElementById('room-online'),
      createBtn: document.getElementById('room-multi'),
      toast: showToast,
      api: appApi,
      onJoin(room, info) { state.rooms = { room, info }; setRoom('multi'); },
      onLeave() { state.rooms = null; setRoom('single'); },
    });
    state.rooms = ctrl || true;
    const multiBtn = document.getElementById('room-multi');
    if (multiBtn) multiBtn.classList.remove('room-item--placeholder');
  } catch (err) {
    console.warn('[asmr] rooms mount failed', err);
  }
}

async function tryMountAI() {
  let mod = null;
  try { mod = await import('./ai-mode.js'); } catch { return; }
  if (typeof mod?.initAiMode !== 'function') return;
  try {
    state.ai = mod.initAiMode(appApi);
  } catch (err) {
    console.warn('[asmr] ai-mode mount failed', err);
  }
}

async function tryMountOptional() {
  await tryMountScenes();
  await tryMountAI();
  await tryMountRooms();
}

// ── 启动 ────────────────────────────────────────────────────────────
async function init() {
  state.tools = await loadTools();
  state.toolById = new Map(state.tools.map((t) => [t.id, t]));
  state.cats = groupTools(state.tools, getActiveCategories(getCmsConfig()));
  applyCmsContent(getCmsConfig()?.content);
  state.nsfwConfirmed = !!prefs.nsfw;
  engine.masterVolume = prefs.master;
  engine.earVolume = { ...prefs.ear };

  const first = state.cats.find((c) => c.tools.length && !c.nsfw && c.id !== 'scene' && c.id !== 'device')
    || state.cats.find((c) => c.tools.length && !c.nsfw)
    || state.cats[0];
  state.activeCat = first?.id || null;

  renderCats();
  renderPanel();
  bindEvents();
  updateEarUI();
  updateMasterUI();
  updateStatus();
  startMeter();
  await tryMountOptional();
  initSleepMedia();
  initVisualizer();
  initImmersiveControls();
  initOnboarding();
  await applyPresetFromUrl();
  maybeShowOnboarding();
}

init().catch((err) => {
  console.error('[asmr] init failed', err);
  showToast(`初始化失败：${err?.message || err}`, 4000);
});