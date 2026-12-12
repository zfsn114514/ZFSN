/**
 * player.js — 灵魂（玩家）
 * 位置是灵魂贴图的中心点；判定框比贴图小一圈（8×8），符合原版手感。
 */

const HITBOX = 8;

export class Player {
  constructor(cfg) {
    this.maxHp = cfg.hp;
    this.hp = cfg.hp;
    this.speed = cfg.speed;
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.hitbox = HITBOX;
    this.invuln = 0;
    this.dead = false;
    this.spawn = { x: 320, y: 312 };
  }

  reset(box) {
    this.hp = this.maxHp;
    this.x = box.cur.x + box.cur.w / 2;
    this.y = box.cur.y + box.cur.h / 2;
    this.vx = 0; this.vy = 0;
    this.invuln = 0;
    this.dead = false;
  }

  update(dt, axis, box) {
    const inner = box.inner(6);
    this.vx = axis.x * this.speed;
    this.vy = axis.y * this.speed;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    // 夹在框内
    const half = this.hitbox / 2;
    this.x = Math.min(inner.x + inner.w - half, Math.max(inner.x + half, this.x));
    this.y = Math.min(inner.y + inner.h - half, Math.max(inner.y + half, this.y));
    if (this.invuln > 0) this.invuln = Math.max(0, this.invuln - dt);
  }

  /** 是否处于「移动」状态：原版蓝/橙骨判定看的是摇杆输入而不是惯性 */
  get moving() {
    return Math.hypot(this.vx, this.vy) > 1;
  }

  hurt(amount) {
    if (this.invuln > 0 || this.dead) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.invuln = 1.15;
    if (this.hp <= 0) this.dead = true;
    return true;
  }

  get rect() {
    const h = this.hitbox;
    return { x: this.x - h / 2, y: this.y - h / 2, w: h, h };
  }
}
