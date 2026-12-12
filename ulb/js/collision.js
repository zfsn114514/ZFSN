/**
 * collision.js — 碰撞
 * 灵魂 8×8 判定框 vs 弹幕矩形。差异只有一处规则：
 *   蓝色弹幕：只有「移动中」才受伤（停下来是安全的）
 *   橙色弹幕：只有「静止」才受伤（必须一直动）
 *   白色弹幕：碰到就受伤
 */

function overlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** 返回是否命中 */
export function hitTest(soulRect, bullet, playerMoving) {
  if (bullet.damage <= 0) return false;
  if (!overlap(soulRect, bullet.rect)) return false;
  if (bullet.color === "blue") return playerMoving;
  if (bullet.color === "orange") return !playerMoving;
  return true;
}
