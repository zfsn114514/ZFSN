/* 碰撞与几何工具：判定一律用圆，显示图形可以更大。 */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export function circleHit(ax, ay, ar, bx, by, br) {
  const dx = ax - bx, dy = ay - by;
  const r = ar + br;
  return dx * dx + dy * dy <= r * r;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 把点限制在场地内（减去自身半径，保证整个判定框都在框里） */
export function clampToArena(x, y, r, arena) {
  return {
    x: clamp(x, arena.x + r, arena.x + arena.w - r),
    y: clamp(y, arena.y + r, arena.y + arena.h - r)
  };
}

export function angleOf(dx, dy) {
  return Math.atan2(dy, dx);
}

export function norm(dx, dy) {
  const d = Math.hypot(dx, dy) || 1;
  return { x: dx / d, y: dy / d };
}

/** 稳定的小随机数发生器（同一 seed 复现同一场弹幕，方便调试） */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
