// ZF ASMR · 混音预设：快照结构、本地存储与分享码（纯函数，可单测）
// 预设保存：场景 + 环境底噪 + 左右耳接收音量 + 总音量 + 已放置工具的位置 / 开关 / 音量 / 速度 / 变体

export const PRESET_STORAGE_KEY = 'zfsn:asmr:presets:v1';
export const PRESET_SHARE_PREFIX = 'ZFASMR1.';
export const PRESET_QUERY_PARAM = 'preset';
export const PRESET_VERSION = 1;
export const MAX_PRESETS = 60;
export const MAX_PLACED = 64;
export const PRESET_NAME_MAX = 40;

const AI_PURPOSES = ['sleep', 'relax', 'focus', 'unwind'];
const AI_INTENSITIES = ['soft', 'medium', 'strong'];
const AI_DURATIONS = ['10', '20', '30', '60', 'unlimited'];
const AI_EARS = ['L', 'R', 'both'];
const AI_CHIP_MAX = 24;

const SPEED_MIN = 0.5;
const SPEED_MAX = 1.5;
const TOOL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const VARIANT_RE = /^[A-Za-z0-9_-]{1,32}$/;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, lo, hi, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, lo, hi) : def;
};
const round = (v, digits = 3) => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};
const cleanName = (raw, fallback) => {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, PRESET_NAME_MAX);
  return s || fallback;
};

/** 归一化单个已放置工具快照；兼容对象与紧凑数组两种写法 */
export function normalizePlacedItem(raw) {
  let o;
  if (Array.isArray(raw)) {
    const [toolId, x, y, on, volume, speed, variant] = raw;
    o = { toolId, x, y, on: on !== 0 && on !== false, volume, speed, variant };
  } else if (raw && typeof raw === 'object') {
    o = raw;
  } else {
    return null;
  }
  const toolId = String(o.toolId ?? '').trim();
  if (!TOOL_ID_RE.test(toolId)) return null;
  const variant = typeof o.variant === 'string' && VARIANT_RE.test(o.variant) ? o.variant : null;
  return {
    toolId,
    x: round(clamp(num(o.x, 0, 1, 0.5), 0.04, 0.96), 4),
    y: round(clamp(num(o.y, 0, 1, 0.5), 0.1, 0.92), 4),
    on: o.on !== false && o.on !== 0,
    volume: round(num(o.volume, 0, 1.5, 0.8), 3),
    speed: round(num(o.speed, SPEED_MIN, SPEED_MAX, 1), 3),
    variant,
  };
}

/** 归一化 AI 模式偏好（目的 / 强度 / 时长 / 耳侧 / 偏好分类 / 避开分类） */
export function normalizeAiPrefs(raw) {
  let o = raw;
  if (Array.isArray(raw)) {
    const [purpose, intensity, duration, ear, prefer, avoid] = raw;
    o = { purpose, intensity, duration, ear, prefer, avoid };
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const purpose = AI_PURPOSES.includes(o.purpose) ? o.purpose : 'relax';
  const intensity = AI_INTENSITIES.includes(o.intensity) ? o.intensity : 'medium';
  const duration = AI_DURATIONS.includes(String(o.duration)) ? String(o.duration) : '20';
  const ear = AI_EARS.includes(o.ear) ? o.ear : 'both';
  const cleanList = (arr) => {
    const out = [];
    for (const x of Array.isArray(arr) ? arr : []) {
      const id = String(x ?? '').trim();
      if (TOOL_ID_RE.test(id) && !out.includes(id)) out.push(id);
      if (out.length >= AI_CHIP_MAX) break;
    }
    return out;
  };
  const prefer = cleanList(o.prefer);
  const avoid = cleanList(o.avoid).filter((id) => !prefer.includes(id));
  return { purpose, intensity, duration, ear, prefer, avoid };
}

/** 归一化完整预设（verbose / compact 均可） */
export function normalizePreset(raw, opts = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fallbackName = opts.fallbackName || '未命名混音';
  const now = opts.now || new Date().toISOString();
  const name = cleanName(raw.name ?? raw.n, fallbackName);
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt
    ? raw.createdAt
    : (typeof raw.t === 'string' && raw.t ? raw.t : now);
  const sceneRaw = raw.scene ?? raw.s;
  const scene = typeof sceneRaw === 'string' && sceneRaw ? sceneRaw.slice(0, 64) : null;
  const amb = round(num(raw.amb ?? raw.a, 0, 1.5, 1), 3);
  const earRaw = raw.ear ?? raw.e;
  const ear = Array.isArray(earRaw)
    ? { L: round(num(earRaw[0], 0, 1.5, 1), 3), R: round(num(earRaw[1], 0, 1.5, 1), 3) }
    : { L: round(num(earRaw?.L, 0, 1.5, 1), 3), R: round(num(earRaw?.R, 0, 1.5, 1), 3) };
  const master = round(num(raw.master ?? raw.m, 0, 1.5, 0.85), 3);
  const listRaw = Array.isArray(raw.placed) ? raw.placed : (Array.isArray(raw.p) ? raw.p : []);
  const placed = [];
  for (const item of listRaw) {
    if (placed.length >= MAX_PLACED) break;
    const n = normalizePlacedItem(item);
    if (n) placed.push(n);
  }
  const ai = normalizeAiPrefs(raw.ai ?? raw.aiPrefs ?? null);
  const out = { v: PRESET_VERSION, name, createdAt, scene, amb, ear, master, placed };
  if (ai) out.ai = ai;
  return out;
}

function bytesToB64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlToBytes(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 把预设编码为可粘贴分享的分享码：ZFASMR1.<base64url(紧凑 UTF-8 JSON)> */
export function encodeShareCode(preset) {
  const p = normalizePreset(preset);
  if (!p) throw new Error('无法编码该预设');
  const compact = {
    v: PRESET_VERSION,
    n: p.name,
    t: p.createdAt,
    s: p.scene,
    a: p.amb,
    e: [p.ear.L, p.ear.R],
    m: p.master,
    p: p.placed.map((it) => [
      it.toolId, round(it.x, 3), round(it.y, 3), it.on ? 1 : 0, round(it.volume, 2), round(it.speed, 2), it.variant || '',
    ]),
  };
  if (p.ai) compact.ai = [p.ai.purpose, p.ai.intensity, p.ai.duration, p.ai.ear, p.ai.prefer, p.ai.avoid];
  const json = JSON.stringify(compact);
  return PRESET_SHARE_PREFIX + bytesToB64Url(new TextEncoder().encode(json));
}

/** 生成预设分享链接：<当前页面>?preset=<ZFASMR1.…>（保留其它查询参数） */
export function buildShareUrl(presetOrCode, baseUrl = globalThis.location?.href || 'https://www.zfsnnb.dpdns.org/asmr/') {
  const code = typeof presetOrCode === 'string' && presetOrCode.startsWith(PRESET_SHARE_PREFIX)
    ? presetOrCode
    : encodeShareCode(presetOrCode);
  try {
    const u = new URL(baseUrl);
    u.searchParams.set(PRESET_QUERY_PARAM, code);
    u.hash = '';
    return u.toString();
  } catch {
    const clean = String(baseUrl).split('#')[0];
    return clean + (clean.includes('?') ? '&' : '?') + PRESET_QUERY_PARAM + '=' + encodeURIComponent(code);
  }
}

/** 从链接 / 文本中提取分享码：支持完整 URL、?preset= / #preset=、纯分享码、完整 JSON */
export function extractShareCode(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('{') || s.toUpperCase().startsWith(PRESET_SHARE_PREFIX)) return s;
  // 可能是 URL 或带查询串的链接
  try {
    const u = new URL(s, 'https://www.zfsnnb.dpdns.org/asmr/');
    const q = u.searchParams.get(PRESET_QUERY_PARAM);
    if (q) return q.trim();
    if (u.hash) {
      const h = u.hash.replace(/^#/, '');
      if (h.toUpperCase().startsWith(PRESET_SHARE_PREFIX)) return h;
      const hp = new URLSearchParams(h);
      const hq = hp.get(PRESET_QUERY_PARAM);
      if (hq) return hq.trim();
    }
  } catch { /* 非 URL，按原样返回 */ }
  return s;
}

/** 从页面地址栏读取预设分享码（?preset= 或 #preset=） */
export function readPresetCodeFromHref(href = globalThis.location?.href || '') {
  if (!href) return '';
  const code = extractShareCode(href);
  return code && code !== String(href).trim() && (code.toUpperCase().startsWith(PRESET_SHARE_PREFIX) || code.startsWith('{')) ? code : '';
}

/** 解析分享码（也接受完整预设 JSON），失败抛出带中文说明的错误 */
export function decodeShareCode(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new Error('请先粘贴分享码');
  let jsonText;
  if (s.startsWith('{')) {
    jsonText = s;
  } else {
    if (s.toUpperCase().startsWith(PRESET_SHARE_PREFIX)) s = s.slice(PRESET_SHARE_PREFIX.length);
    else throw new Error('分享码应以 ZFASMR1. 开头');
    if (!s) throw new Error('分享码内容为空');
    try {
      jsonText = new TextDecoder().decode(b64UrlToBytes(s));
    } catch {
      throw new Error('分享码无法解析，请检查是否完整复制');
    }
  }
  let raw;
  try { raw = JSON.parse(jsonText); } catch { throw new Error('分享码内容损坏，无法解析'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('分享码内容不是有效的混音预设');
  const hasAny = ['name', 'n', 'placed', 'p', 'scene', 's'].some((k) => k in raw);
  if (!hasAny) throw new Error('分享码内容不是有效的混音预设');
  const p = normalizePreset(raw, { fallbackName: '导入的混音' });
  if (!p) throw new Error('分享码内容不是有效的混音预设');
  return p;
}

/** 读取本地预设列表（损坏数据自动跳过） */
export function loadPresets(storage = globalThis.localStorage) {
  try {
    const arr = JSON.parse(storage?.getItem?.(PRESET_STORAGE_KEY) || '[]');
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const x of arr) {
      const n = normalizePreset(x);
      if (n) out.push(n);
      if (out.length >= MAX_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** 写回本地预设列表，返回清洗后的列表 */
export function savePresets(list, storage = globalThis.localStorage) {
  const clean = [];
  for (const x of Array.isArray(list) ? list : []) {
    const n = normalizePreset(x);
    if (n) clean.push(n);
    if (clean.length >= MAX_PRESETS) break;
  }
  try { storage?.setItem?.(PRESET_STORAGE_KEY, JSON.stringify(clean)); } catch { /* 存储不可用时静默 */ }
  return clean;
}

/** 重名时追加「 (2)」「 (3)」等后缀，保证预设名称在列表中唯一 */
export function uniquePresetName(name, list) {
  const base = cleanName(name, '未命名混音');
  const names = new Set((Array.isArray(list) ? list : []).map((p) => p?.name));
  if (!names.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, PRESET_NAME_MAX - suffix.length)}${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
  return base;
}