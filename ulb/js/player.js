/**
 * player.js — 灵魂（玩家）
 * 位置是灵魂贴图的中心点；判定框比贴图小一圈（8×8），符合原版手感。
 * 两种形态：
 *   red  红心：八向自由移动（Phase 1 / 1.5）
 *   blue 蓝心：有重力、可跳（Phase 2 往后），空中仍可左右修正
 */

const HITBOX = 8;

export class Player {
  constructor(cfg, soul = {}) {
    this.maxHp = cfg.hp;
    this.hp = cfg.hp;
    this.speed = cfg.speed;
    this.mode = soul.mode || "red";
    this.gravity = soul.gravity ?? 1500;
    this.jumpPower = soul.jump ?? 430;
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.onGround = false;
    this._upHeld = false;
    this.hitbox = HITBOX;
    this.invuln = 0;
    this.dead = false;
    // 帧伤害：连续接触时按 dt 累计，满 1 点才在画面上跳一个数字
    this._dmgAcc = 0;
    // KR（业报）：一段时间内持续抽血，脱离接触后慢慢消退
    this.karma = 0;
    this.karmaMax = 0;
  }

  reset(box) {
    this.hp = this.maxHp;
    const inner = box.inner(6);
    this.x = inner.x + inner.w / 2;
    this.y = this.mode === "blue" ? inner.y + inner.h - 6 : inner.y + inner.h / 2;
    this.vx = 0; this.vy = 0;
    this.onGround = this.mode === "blue";
    this._upHeld = false;
    this.invuln = 0;
    this.dead = false;
  }

  update(dt, axis, box) {
    const inner = box.inner(6);
    const half = this.hitbox / 2;

    if (this.mode === "blue") {
      this.vx = axis.x * this.speed;
      this.x += this.vx * dt;
      const up = axis.y < -0.55;
      if (up && !this._upHeld && this.onGround) {
        this.vy = -this.jumpPower;
        this.onGround = false;
      }
      this._upHeld = up;

      this.vy += this.gravity * dt;
      this.y += this.vy * dt;

      const floor = inner.y + inner.h - half;
      if (this.y >= floor) {
        this.y = floor;
        this.vy = 0;
        this.onGround = true;
      } else {
        this.onGround = false;
      }
      // 顶部撞到框顶也不会穿出去
      if (this.y < inner.y + half) { this.y = inner.y + half; this.vy = Math.max(0, this.vy); }
    } else {
      this.vx = axis.x * this.speed;
      this.vy = axis.y * this.speed;
      this.x += this.vx * dt;
      this.y += this.vy * dt;
    }

    this.x = Math.min(inner.x + inner.w - half, Math.max(inner.x + half, this.x));
    if (this.mode !== "blue") {
      this.y = Math.min(inner.y + inner.h - half, Math.max(inner.y + half, this.y));
    }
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

  /**
   * 帧伤害：原版 Sans 的所有攻击都不给无敌时间，贴着就是每帧扣血。
   * dps 为每秒伤害，按固定步长 dt 结算；返回这一帧够 1 点的整数部分。
   */
  contact(dps, dt) {
    if (this.dead) return 0;
    const raw = dps * dt;
    this.hp = Math.max(0, this.hp - raw);
    this._dmgAcc += raw;
    let whole = 0;
    if (this._dmgAcc >= 1) {
      whole = Math.floor(this._dmgAcc);
      this._dmgAcc -= whole;
    }
    if (this.hp <= 0) this.dead = true;
    return whole;
  }

  /** 接触时累积 KR；karma 是「还会继续扣的血量池」 */
  addKarma(v, max) {
    this.karmaMax = Math.max(this.karmaMax, max ?? 20);
    this.karma = Math.min(this.karmaMax, this.karma + v);
  }

  /** 每步结算 KR：池子按 poolRate 消退，只要池子还在就持续按 hpRate 抽血 */
  tickKarma(dt, poolRate = 5, hpRate = 4) {
    if (this.karma <= 0) {
      this.karma = 0;
      return;
    }
    this.karma = Math.max(0, this.karma - poolRate * dt);
    this.hp = Math.max(0, this.hp - hpRate * dt);
    if (this.hp <= 0) this.dead = true;
  }

  get rect() {
    const h = this.hitbox;
    return { x: this.x - h / 2, y: this.y - h / 2, w: h, h };
  }
}
