/* 玩家（校准者）：移动、无敌帧、冲刺。
 * 坐标单位是「逻辑像素」，与 Canvas 的 960×540 设计分辨率一致；
 * 速度配置按「每帧（1/60 秒）像素」写，所以乘 60×dt 换算成速度。
 */

import { clampToArena } from "./collision.js";

export class Player {
  constructor(cfg) {
    this.cfg = cfg;
    this.maxHp = cfg.hp;
    this.reset();
  }

  reset(x, y) {
    const c = this.cfg;
    this.x = x; this.y = y;
    this.px = x; this.py = y;
    this.hp = c.hp;
    this.invuln = 0;
    this.dashCd = 0;
    this.dashTime = 0;
    this.dashDir = { x: 0, y: 0 };
    this.lastDir = { x: 0, y: -1 }; // 没输入时朝最后移动方向冲刺（触屏松手后按 DASH 也能用）
    this.moving = false;
    this.dead = false;
    this.trail = [];
    this.hurtFlash = 0;
  }

  get canDash() { return this.dashCd <= 0 && this.dashTime <= 0; }

  update(dt, dir, arena, wantDash) {
    const c = this.cfg;
    if (this.invuln > 0) this.invuln -= dt;
    if (this.dashCd > 0) this.dashCd -= dt;
    if (this.hurtFlash > 0) this.hurtFlash -= dt;

    const dash = c.dash || { distance: 60, cooldown: 5, invuln: 0.2 };

    if (dir.x || dir.y) this.lastDir = { x: dir.x, y: dir.y };
    const dashDirX = (dir.x || dir.y) ? dir.x : this.lastDir.x;
    const dashDirY = (dir.x || dir.y) ? dir.y : this.lastDir.y;

    if (wantDash && this.canDash) {
      this.dashDir = { x: dashDirX, y: dashDirY };
      this.dashTime = 0.14;
      this.dashCd = dash.cooldown;
      this.invuln = Math.max(this.invuln, dash.invuln || 0.2);
    }

    this.px = this.x; this.py = this.y;

    if (this.dashTime > 0) {
      const step = dash.distance / 0.14 * dt;
      this.x += this.dashDir.x * step;
      this.y += this.dashDir.y * step;
      this.dashTime -= dt;
    } else {
      const step = c.speed * 60 * dt;
      this.x += dir.x * step;
      this.y += dir.y * step;
    }

    const p = clampToArena(this.x, this.y, c.hitRadius, arena);
    this.x = p.x; this.y = p.y;

    const moved = Math.hypot(this.x - this.px, this.y - this.py);
    this.moving = moved > (0.6 * 60 * dt) || Math.hypot(dir.x, dir.y) > 0.35;

    // 拖影（只保留最近 10 帧的位置，渲染用）
    this.trail.push({ x: this.x, y: this.y });
    if (this.trail.length > 10) this.trail.shift();
  }

  /** 返回 true 表示这次受击真的生效了 */
  hurt(amount) {
    if (this.invuln > 0 || this.dead) return false;
    this.hp = Math.max(0, this.hp - (amount || 1));
    this.invuln = this.cfg.iframes || 1;
    this.hurtFlash = 0.25;
    if (this.hp <= 0) this.dead = true;
    return true;
  }
}
