/* 关键帧采样与缓动。纯函数，渲染和编辑器共用。 */

export const TAU = Math.PI * 2;

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function normalizeAngle(a) {
  a %= TAU;
  return a < 0 ? a + TAU : a;
}

export function angleDiff(a, b) {
  let d = normalizeAngle(a) - normalizeAngle(b);
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

export function angleLerp(a, b, t) {
  return normalizeAngle(a + angleDiff(b, a) * t);
}

export const EASING = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - (1 - t) * (1 - t),
  step: (t) => (t < 1 ? 0 : 1)
};

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(rgb) {
  return "#" + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
}

export function lerpColor(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex([lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t), lerp(ca[2], cb[2], t)]);
}

function propertiesOf(key) {
  const out = {};
  for (const k of ["x", "y", "w", "h", "rotation", "scale", "opacity", "color"]) {
    if (key[k] !== undefined) out[k] = key[k];
  }
  return out;
}

/**
 * 在关键帧之间采样。ease 采用“左关键帧到右关键帧”的段缓动，
 * 与编辑器时间轴上的菱形标记一致。
 */
export function sampleKeyframes(keys, time, fallback = {}) {
  if (!Array.isArray(keys) || keys.length === 0) return { ...fallback };
  // 过滤掉非对象、时间为 NaN/非有限值的坏关键帧，避免直接访问 .t 崩溃。
  const valid = keys.filter((k) => k !== null && typeof k === "object" &&
    !Array.isArray(k) && Number.isFinite(k.t));
  if (valid.length === 0) return { ...fallback };
  const first = valid[0];
  if (!(time > first.t)) return { ...fallback, ...propertiesOf(first) };
  const last = valid[valid.length - 1];
  if (!(time < last.t)) return { ...fallback, ...propertiesOf(last) };

  let i = 0;
  while (i < valid.length - 1 && valid[i + 1].t <= time) i++;
  const a = valid[i];
  const b = valid[i + 1] || a;
  const span = b.t - a.t;
  const raw = span <= 0 ? 1 : (time - a.t) / span;
  const ease = EASING[a.ease] || EASING.linear;
  const u = ease(clamp(raw, 0, 1));
  const out = { ...fallback };

  for (const k of ["x", "y", "w", "h", "rotation", "scale", "opacity"]) {
    const av = a[k] ?? fallback[k];
    const bv = b[k] ?? fallback[k];
    if (typeof av === "number" && typeof bv === "number") out[k] = lerp(av, bv, u);
    else if (typeof av === "number") out[k] = av;
    else if (typeof bv === "number") out[k] = bv;
  }
  const ac = a.color ?? fallback.color;
  const bc = b.color ?? fallback.color;
  if (ac && bc) out.color = lerpColor(ac, bc, u);
  return out;
}
