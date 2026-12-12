/**
 * box.js — 战斗框
 * 原版战斗框是白色直角/圆角矩形，会随攻击类型缩放（例如横向变窄）。
 * 这里用一个带缓动的矩形描述，渲染时用四角 + 边线手绘，避免依赖图片拉伸。
 */

export class BattleBox {
  constructor(rect) {
    this.base = { ...rect };
    this.cur = { ...rect };
    this.target = { ...rect };
    this.speed = 8; // 缓动速度（每秒收敛比例）
  }

  reset() {
    this.cur = { ...this.base };
    this.target = { ...this.base };
  }

  setTarget(partial) {
    Object.assign(this.target, partial);
  }

  update(dt) {
    const k = 1 - Math.exp(-this.speed * dt);
    for (const key of ["x", "y", "w", "h"]) {
      this.cur[key] += (this.target[key] - this.cur[key]) * k;
    }
  }

  /** 玩家允许活动区域：框内再内缩 4px，避免贴边视觉穿模 */
  inner(pad = 4) {
    return {
      x: this.cur.x + pad,
      y: this.cur.y + pad,
      w: this.cur.w - pad * 2,
      h: this.cur.h - pad * 2,
    };
  }
}

/**
 * 画战斗框：外圈 6px 白边 + 内圈 2px，和原版那种厚白框更接近。
 * 圆角靠 4 段小圆弧，纯 canvas 绘制，不依赖贴图。
 */
export function drawBox(ctx, box) {
  const { x, y, w, h } = box.cur;
  const r = 10;
  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}
