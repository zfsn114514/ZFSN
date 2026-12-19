// ZF ASMR · 单人核心交互（#1）
// 交互规则：工具栏点选=拿着跟随；工作区左键按住=使用（instant 型每次按下触发一次），松开停止；
// 右键=放置在该位置并自动持续使用；已放置工具左键=开关、右键=拿起；拿着工具点工具栏=放回；
// 滚轮调节手里/悬停工具速度 0.5x–1.5x；放置横向位置决定声像；点击工具齿轮=音量/速度弹窗；
// 右上角设备按钮切换输出扬声器（setSinkId）与输入麦克风（getUserMedia）；小音箱让麦克风只从音箱位置出声；
// 触屏：长按=右键（拿着时放置 / 已放置时拿起），速度用弹窗滑块。

import { AudioEngine, clamp } from './engine.js';
import { loadTools, groupTools } from './catalog.js';
import { loadPresets, savePresets, normalizePreset, encodeShareCode, decodeShareCode, uniquePresetName } from './presets.js';

const $ = (sel, root = document) => root.querySelector(sel);
const STORE_KEY = 'zfsn:asmr:prefs:v1';
const SPEAKER_HINT_KEY = 'zfsn:asmr:speaker-hint-shown:v1';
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
};

let prefs = loadPrefs();
let uidSeq = 0;

function loadPrefs() {
  const def = { tool: {}, ear: { L: 1, R: 1 }, master: 0.85, nsfw: false, scene: '', amb: 1, favorites: [], recent: [] };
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
    };
  } catch { return def; }
}
function savePrefs() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(prefs)); } catch {}
}
function toolMaxVolume(id) {
  const t = state.toolById?.get?.(id);
  const mv = t && Number.isFinite(t.maxVolume) ? t.maxVolume : 1.2;
  return clamp(mv, 0.1, 1.5);
}
function toolPref(id) {
  const p = prefs.tool[id] || {};
  return {
    volume: clamp(Number(p.volume ?? 0.8), 0, toolMaxVolume(id)),
    speed: clamp(Number(p.speed ?? 1), SPEED_MIN, SPEED_MAX),
    variant: p.variant ?? null,
  };
}
function setToolPref(id, patch) {
  const next = { ...toolPref(id), ...patch };
  next.volume = clamp(Number(next.volume ?? 0.8), 0, toolMaxVolume(id));
  next.speed = clamp(Number(next.speed ?? 1), SPEED_MIN, SPEED_MAX);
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
    if (state.locked) { showToast('AI 模式运行中，工具栏已锁定', 1400); return; }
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
  if (id === 'fav' || id === 'recent') {
    if (state.locked) { showToast('AI 模式运行中，工具栏已锁定', 1400); return; }
    state.activeCat = id;
    renderCats();
    renderPanel();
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
    });
    return;
  }
  state.activeCat = id;
  renderCats();
  renderPanel();
}

// ── 拿着工具（held）─────────────────────────────────────────────────
function showGhost() {
  const held = state.held;
  if (!held) { ghost.hidden = true; return; }
  const tool = state.toolById.get(held.toolId);
  ghostIcon.textContent = tool.icon || '🎛';
  ghostName.textContent = tool.name;
  ghost.hidden = false;
  moveGhost(state.pointer.x, state.pointer.y);
}

function moveGhost(x, y) {
  ghost.style.transform = `translate3d(${Math.round(x + 16)}px, ${Math.round(y + 14)}px, 0)`;
}

function pickUpTool(toolId) {
  if (state.locked) { showToast('AI 模式运行中，工具栏已锁定', 1400); return; }
  const tool = state.toolById.get(toolId);
  if (!tool) return;
  if (tool.nsfw && !state.nsfwConfirmed) { selectCategory(tool.category); return; }
  if (state.held) putBackHeld(true);
  engine.resume();
  const pf = toolPref(tool.id);
  const chain = engine.createChain(tool, { volume: pf.volume, speed: pf.speed, variant: pf.variant ?? undefined });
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
    <span class="placed__icon" aria-hidden="true">${escapeHtml(tool.icon || '🎛')}</span>
    <span class="placed__name">${escapeHtml(tool.name)}</span>
    <button type="button" class="placed__badge" title="音量 / 速度 / 变体" aria-label="${escapeHtml(tool.name)} 设置">⚙</button>
  `;

  let lpTimer = null;
  const clearLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };

  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (state.locked) { showToast('AI 模式运行中，当前为自动调度', 1200); return; }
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
  if (!item) return;
  try { item.chain.dispose(); } catch {}
  try { item.el.remove(); } catch {}
  state.placed = state.placed.filter((p) => p !== item);
  updateStatus();
}

function togglePlaced(item) {
  if (!item) return;
  item.on = !item.on;
  item.el.classList.toggle('is-on', item.on);
  if (item.on) item.chain.start(); else item.chain.stop();
  updateStatus();
  showToast(`${item.on ? '开启' : '关闭'} ${state.toolById.get(item.toolId)?.name || ''}`.trim(), 900);
}

function pickupPlaced(item) {
  if (!item) return;
  item.chain.stop();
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
    uid: `p${++uidSeq}`,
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
  item.chain.start();
  markRecent(item.toolId);
  refreshToolCards();
  updateStatus();
  const tool = state.toolById.get(item.toolId);
  showToast(`已放置 ${tool?.name || ''} · ${panLabel(item.chain.pan)}`);
}

function startHeldUse(clientX) {
  const held = state.held;
  if (!held || held.using) return;
  engine.resume();
  held.using = true;
  held.chain.setPan(panFromClientX(clientX));
  if (held.chain.isInstant) held.chain.trigger();
  else held.chain.start();
  updateStatus();
}

function endHeldUse() {
  const held = state.held;
  if (!held || !held.using) return;
  held.using = false;
  held.chain.stop();
  updateStatus();
}

// ── 速度调节 ────────────────────────────────────────────────────────
function applySpeedToast(speed) {
  showToast(`速度 ${Math.round(speed * 100)}%`, 800);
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
  } else if (target.kind === 'tool') {
    const pf = toolPref(target.toolId);
    const next = Math.round(clamp(pf.speed + dir * SPEED_STEP, SPEED_MIN, SPEED_MAX) * 100) / 100;
    setToolPref(target.toolId, { speed: next });
    applySpeedToast(next);
    refreshToolCards();
  }
}

// ── 弹窗系统（popover）─────────────────────────────────────────────
let popoverClose = null;
function closePopover() {
  if (popover.hidden) return;
  popover.hidden = true;
  popover.innerHTML = '';
  if (popoverClose) { popoverClose(); popoverClose = null; }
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
}

/** 工具音量 / 速度 / 变体弹窗。target: {kind:'placed', item} | {kind:'held'} | {kind:'tool', tool} */
function openToolPopover(target, anchor) {
  let tool, getState, setState;
  if (target.kind === 'placed') {
    const item = target.item;
    tool = state.toolById.get(item.toolId);
    getState = () => ({ volume: item.chain.volume, speed: item.chain.speed, variant: item.chain.variant, pan: item.chain.pan });
    setState = (patch) => {
      if (patch.volume != null) { item.chain.setVolume(patch.volume); setToolPref(tool.id, { volume: patch.volume }); }
      if (patch.speed != null) { item.chain.setSpeed(patch.speed); setToolPref(tool.id, { speed: patch.speed }); }
      if (patch.variant != null) { item.chain.setVariant(patch.variant); setToolPref(tool.id, { variant: patch.variant }); }
      refreshToolCards();
    };
  } else if (target.kind === 'held') {
    if (!state.held) return;
    const held = state.held;
    tool = state.toolById.get(held.toolId);
    getState = () => ({ volume: held.volume, speed: held.speed, variant: held.variant, pan: held.chain.pan });
    setState = (patch) => {
      if (patch.volume != null) { held.volume = patch.volume; held.chain.setVolume(patch.volume); setToolPref(tool.id, { volume: patch.volume }); }
      if (patch.speed != null) { held.speed = patch.speed; held.chain.setSpeed(patch.speed); setToolPref(tool.id, { speed: patch.speed }); }
      if (patch.variant != null) { held.variant = patch.variant; held.chain.setVariant(patch.variant); setToolPref(tool.id, { variant: patch.variant }); }
      refreshToolCards();
    };
  } else {
    tool = target.tool;
    getState = () => ({ ...toolPref(tool.id), pan: null });
    setState = (patch) => {
      setToolPref(tool.id, patch);
      refreshToolCards();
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
  function applyVariantRefresh() { closePopover(); openToolPopover(target, anchor); }
}

function openEarPopover(side, anchor) {
  const key = side === 'L' ? 'L' : 'R';
  const title = key === 'L' ? '左耳' : '右耳';
  const val = prefs.ear[key];
  const html = `
    <div class="pop__head">
      <span class="pop__ico">🎧</span>
      <div class="pop__title"><b>${title}接收音量</b><small>只影响${title}这一侧的听感增益</small></div>
      <button type="button" class="pop__x" aria-label="关闭">✕</button>
    </div>
    <label class="pop__row">
      <span class="pop__k">接收</span>
      <input type="range" min="0" max="150" step="1" value="${Math.round(val * 100)}" data-k="ear" aria-label="${title}接收音量" />
      <output>${Math.round(val * 100)}%</output>
    </label>
    <div class="pop__quick">
      <button type="button" class="pop__chip" data-ear="0">静音</button>
      <button type="button" class="pop__chip" data-ear="1">100%</button>
      <button type="button" class="pop__chip" data-ear="1.25">125%</button>
    </div>
  `;
  openPopover(anchor, html, {
    onMount(el) {
      $('.pop__x', el).addEventListener('click', closePopover);
      const inp = el.querySelector('input[data-k="ear"]');
      const out = el.querySelector('output');
      const apply = (v) => {
        const nv = clamp(v, 0, 1.5);
        prefs.ear[key] = nv;
        savePrefs();
        engine.setEarVolume(key, nv);
        if (inp) inp.value = Math.round(nv * 100);
        if (out) out.textContent = `${Math.round(nv * 100)}%`;
        updateEarUI();
      };
      inp.addEventListener('input', () => apply(Number(inp.value) / 100));
      el.querySelectorAll('[data-ear]').forEach((b) => b.addEventListener('click', () => apply(Number(b.dataset.ear))));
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
    const meta = `${p.scene ? `场景 ${sceneDisplayName(p.scene)}` : '默认场景'} · ${p.placed.length} 个工具${p.placed.some((x) => !x.on) ? '（含关闭）' : ''}${presetTimeText(p.createdAt) ? ` · ${presetTimeText(p.createdAt)}` : ''}`;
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
          : `<button type="button" class="preset-btn preset-btn--primary" data-act="apply">应用</button><button type="button" class="preset-btn" data-act="rename">重命名</button><button type="button" class="preset-btn" data-act="share">分享码</button><button type="button" class="preset-btn preset-btn--danger" data-act="delete">删除</button>`}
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

/** 一键应用预设：恢复场景 / 耳音量 / 总音量 / 环境底噪 / 已放置工具 */
function applyPreset(preset) {
  const p = normalizePreset(preset);
  if (!p) { showToast('预设内容无效', 1800); return false; }
  if (state.locked) { showToast('AI 模式运行中，请先停止 AI 再应用预设', 2200); return false; }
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
  showToast(`已应用预设「${p.name}」· ${ok} 个工具${skipped ? `（${skipped} 个不可用已跳过）` : ''}`, 2200);
  return true;
}

async function sharePreset(p) {
  let code;
  try { code = encodeShareCode(p); } catch (err) { showToast(err?.message || '生成分享码失败', 2000); return ''; }
  const out = $('#preset-share-out');
  if (out) { out.value = code; try { out.focus(); out.select(); } catch {} }
  let copied = false;
  try { await navigator.clipboard?.writeText(code); copied = true; } catch { copied = false; }
  showToast(copied ? '分享码已复制，可发给朋友导入' : '分享码已生成，请从下方文本框手动复制', 2000);
  return code;
}

function importPresetCode(raw) {
  const text = String(raw ?? '').trim();
  if (!text) { showToast('请先粘贴分享码', 1600); return null; }
  try {
    const p = decodeShareCode(text);
    p.name = uniquePresetName(p.name, presetList);
    p.createdAt = new Date().toISOString();
    presetList.push(p);
    presetList = savePresets(presetList);
    renderPresetList();
    showToast(`已导入预设「${p.name}」`, 1800);
    return p;
  } catch (err) {
    showToast(err?.message || '分享码无法解析', 2400);
    return null;
  }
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

function updateStatus() {
  if (state.aiStatus) {
    statusText.textContent = state.aiStatus;
    statusDot.classList.add('is-on');
    document.body.classList.toggle('is-holding', !!state.held);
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
}

// ── 事件绑定 ────────────────────────────────────────────────────────
function bindEvents() {
  // 任意用户手势解锁 / 恢复 AudioContext
  window.addEventListener('pointerdown', () => { engine.resume(); }, { capture: true, passive: true });
  window.addEventListener('keydown', () => { engine.resume(); }, { capture: true, passive: true });

  // 指针位置
  window.addEventListener('pointermove', (e) => {
    state.pointer.x = e.clientX;
    state.pointer.y = e.clientY;
    if (state.held) moveGhost(e.clientX, e.clientY);
    if (state.held?.using) state.held.chain.setPan(panFromClientX(e.clientX));
    if (lpState.active) {
      const dx = e.clientX - lpState.x0, dy = e.clientY - lpState.y0;
      if (dx * dx + dy * dy > 144) cancelLp();
    }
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
    if (e.key === 'Escape') {
      if (!popover.hidden) { closePopover(); return; }
      const openModalEl = document.querySelector('.modal:not([hidden])');
      if (openModalEl && openModalEl.id !== 'nsfw-modal') { closeModal(openModalEl); return; }
      if (state.held) putBackHeld();
    }
  });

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
  });
  $('#room-ai').addEventListener('click', () => {
    if (state.ai?.open) { state.ai.open(); setRoom('ai'); }
    else showToast('AI 模式即将开放', 1400);
  });
  $('#room-multi').addEventListener('click', () => {
    setRoom('multi');
    // 桌面端侧栏常驻房间列表，点击直接弹创建；移动端先展开房间浮层（浮层里有「+ 创建房间」）。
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
function startMeter() {
  if (!engine.ctx) return;
  const lvlEl = headset;
  const tick = () => {
    if (engine.ctx && engine.ctx.state === 'running') {
      const lv = engine.getLevel();
      lvlEl.style.setProperty('--lvl', lvl.toFixed(3));
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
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
  /** 供 upload 模块创建与默认一致的工具栏卡片（拿取/放置/调速全部交互通用） */
  createToolCardEl(tool) { return createToolCard(tool); },

  /** 程序化放置工具（AI 模式 / 多人同步用）。返回可操作句柄 */
  placeTool(toolId, x, y, opts = {}) {
    const tool = state.toolById.get(toolId);
    if (!tool) return null;
    engine.resume();
    const xf = clamp(Number(x), 0.04, 0.96);
    const yf = clamp(Number(y), 0.1, 0.92);
    const volume = clamp(Number(opts.volume ?? 0.8), 0, 1.5);
    const speed = clamp(Number(opts.speed ?? 1), SPEED_MIN, SPEED_MAX);
    const variant = opts.variant ?? tool.variants?.[0]?.id ?? undefined;
    const chain = engine.createChain(tool, { volume, speed, variant, pan: clamp((xf - 0.5) * 2, -1, 1) });
    const item = { uid: `p${++uidSeq}`, toolId, x: xf, y: yf, on: opts.on !== false, chain };
    item.el = createPlacedEl(item);
    placedLayer.appendChild(item.el);
    state.placed.push(item);
    markRecent(toolId);
    if (item.on) chain.start();
    updateStatus();
    return {
      uid: item.uid,
      toolId,
      get item() { return item; },
      setOn(on) {
        const want = !!on;
        if (item.on === want) return;
        if (want) chain.start(); else chain.stop();
        item.on = want;
        item.el.classList.toggle('is-on', want);
        updateStatus();
      },
      setVolume(v) { chain.setVolume(v); },
      setSpeed(v) { chain.setSpeed(v); },
      setPan(pan) { chain.setPan(pan); },
      setVariant(id) { chain.setVariant(id); },
      remove() { removePlacedByUid(item.uid); },
    };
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
    const amb = state.scene?.amb?.chain;
    if (amb) amb.setVolume(state.listener ? 0 : prefs.amb);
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
    state.cats = groupTools(state.tools);
    renderCats();
    renderPanel();
  },
  removeTool(id) {
    state.tools = state.tools.filter((t) => t.id !== id);
    state.toolById.delete(id);
    state.cats = groupTools(state.tools);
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
function createSceneController(scenes, fxMod) {
  const ctrl = {
    scenes,
    current: null,
    amb: null,   // { chain, scene }
    fx: null,
    apply(scene) {
      if (!scene) return;
      ctrl.current = scene;
      prefs.scene = scene.id;
      savePrefs();
      // 底图过渡切换
      if (sceneLayer) {
        sceneLayer.classList.remove('has-image');
        sceneLayer.style.backgroundImage = `url("${scene.image}")`;
        void sceneLayer.offsetWidth; // 重启入场动画
        sceneLayer.classList.add('has-image');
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
  state.scene = createSceneController(mod.SCENES, fxMod);
  const saved = mod.SCENES.find((s) => s.id === prefs.scene);
  const initial = saved || mod.SCENES.find((s) => s.id === 'day-sunny') || mod.SCENES[0];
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

async function tryMountUpload() {
  let mod = null;
  try { mod = await import('./upload.js'); } catch { return; }
  if (typeof mod?.initUpload !== 'function') return;
  try {
    await mod.initUpload(appApi);
  } catch (err) {
    console.warn('[asmr] upload mount failed', err);
  }
}

async function tryMountOptional() {
  await tryMountScenes();
  await tryMountAI();
  await tryMountUpload();
  await tryMountRooms();
}

// ── 启动 ────────────────────────────────────────────────────────────
async function init() {
  state.tools = await loadTools();
  state.toolById = new Map(state.tools.map((t) => [t.id, t]));
  state.cats = groupTools(state.tools);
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
}

init().catch((err) => {
  console.error('[asmr] init failed', err);
  showToast(`初始化失败：${err?.message || err}`, 4000);
});