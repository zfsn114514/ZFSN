/* 弹幕系统：模板 → 对象 → 更新（移动器）→ 判定 → 绘制。
 *
 * 设计要点：
 * 1) 弹幕的「外观 / 规则 / 移动方式」全部来自 templates.json，攻击只决定发射时机与数量。
 * 2) mover 用「每颗弹幕一个闭包」实现，简单、可读、不受继承层级困扰。
 * 3) 判定半径 = size × 0.72，显示半径 = size，所以视觉上总是「擦边不死」。
 */

import { TAU, DEG, circleHit, mulberry32, norm } from "./collision.js";

const HIT_SCALE = 0.72;
const MAX_BULLETS = 1100;

function makeMover(type, cfg, bullet, rng) {
  switch (type) {
    case "accel": {
      const ax = cfg.ax || 0, ay = cfg.ay || 0;
      return (b, dt) => {
        b.vx += ax * dt; b.vy += ay * dt;
        b.x += b.vx * dt; b.y += b.vy * dt;
      };
    }
    case "sine": {
      const amp = cfg.amp ?? 24, freq = cfg.freq ?? 0.5;
      const u = norm(bullet.vx, bullet.vy);
      const n = { x: -u.y, y: u.x };
      const speed = Math.hypot(bullet.vx, bullet.vy);
      const phase = rng() * TAU;
      return (b, dt) => {
        b.t += dt;
        const along = speed * b.t;
        const off = Math.sin(b.t * freq * TAU + phase) * amp;
        b.x = b.ox + u.x * along + n.x * off;
        b.y = b.oy + u.y * along + n.y * off;
      };
    }
    case "homing": {
      const turn = (cfg.turn ?? 90) * DEG;
      const maxSpeed = cfg.maxSpeed ?? 160;
      let ang = Math.atan2(bullet.vy, bullet.vx);
      return (b, dt, world) => {
        const want = Math.atan2(world.py - b.y, world.px - b.x);
        let d = ((want - ang + Math.PI * 3) % TAU) - Math.PI;
        const step = Math.min(Math.abs(d), turn * dt) * Math.sign(d);
        ang += step;
        const sp = Math.min(Math.hypot(b.vx, b.vy) + 20 * dt, maxSpeed);
        b.vx = Math.cos(ang) * sp;
        b.vy = Math.sin(ang) * sp;
        b.x += b.vx * dt; b.y += b.vy * dt;
      };
    }
    case "ring": {
      const sp = cfg.speed ?? 30, ang0 = cfg.angular ?? 0.8;
      let ang = rng() * TAU;
      let dist = 0;
      return (b, dt) => {
        dist += sp * dt;
        ang += ang0 * dt;
        b.x = b.ox + Math.cos(ang) * dist;
        b.y = b.oy + Math.sin(ang) * dist;
        b.vx = Math.cos(ang) * sp; b.vy = Math.sin(ang) * sp;
      };
    }
    case "orbit": {
      const sp = cfg.speed ?? 28, ang0 = cfg.angular ?? 1.2;
      const rMax = cfg.radius ?? 92;
      let ang = Math.atan2(bullet.vy, bullet.vx);
      let r = 18;
      return (b, dt) => {
        r = Math.min(rMax, r + sp * 2 * dt);
        ang += ang0 * dt;
        b.x = b.ox + Math.cos(ang) * r;
        b.y = b.oy + Math.sin(ang) * r;
        b.vx = Math.cos(ang) * sp; b.vy = Math.sin(ang) * sp;
      };
    }
    case "linear":
    default:
      return (b, dt) => { b.x += b.vx * dt; b.y += b.vy * dt; };
  }
}

export class BulletSystem {
  constructor(arena) {
    this.arena = arena;
    this.list = [];
    this.pool = [];
    this.rng = mulberry32(20261212);
  }

  reset(seed) {
    if (seed != null) this.rng = mulberry32(seed);
    this.list.length = 0;
  }

  get count() { return this.list.length; }

  _alloc() {
    const b = this.pool.pop() || {};
    b.t = 0; b.dead = false;
    return b;
  }

  /** 解析发射位置 */
  _origin(spawn, world) {
    const a = this.arena, r = this.rng;
    const jitter = spawn.jitter ?? 0;
    const j = () => (r() * 2 - 1) * jitter;

    switch (spawn.from) {
      case "boss":
        // Boss 悬在战斗框正上方，它的弹幕从框顶中线出现（被框裁切，看起来就是「它打进来的」）
        return { x: a.x + a.w / 2, y: a.y - 6 };
      case "center":
        return { x: a.x + a.w / 2, y: a.y + a.h / 2 };
      case "point":
        return { x: spawn.x ?? a.x + a.w / 2, y: spawn.y ?? a.y + a.h / 2 };
      case "edge":
      default: {
        const e = spawn.edge || "top";
        if (e === "top") return { x: a.x + a.w / 2 + j(), y: a.y - 16 };
        if (e === "bottom") return { x: a.x + a.w / 2 + j(), y: a.y + a.h + 16 };
        if (e === "left") return { x: a.x - 16, y: a.y + a.h / 2 + j() };
        return { x: a.x + a.w + 16, y: a.y + a.h / 2 + j() };
      }
    }
  }

  /**
   * 按一条攻击定义发射一次。
   * @param {object} atk attacks.json 里的一条（已合并重复计数）
   * @param {object} tpl templates.json 里的模板（已合并参数覆盖）
   * @param {object} world {bossX,bossY}
   */
  fire(atk, tpl, world) {
    const p = atk.params || {};
    const count = Math.max(1, Math.min(64, p.count ?? 1));
    const spread = p.spread ?? 0;
    const base = (p.angle ?? 90) * DEG;
    const speed = p.speed ?? 100;
    const speedVar = p.speedVar ?? 0;
    const life = p.life ?? tpl.life ?? 8;
    const size = p.size ?? tpl.size ?? 6;
    const o = this._origin(atk.spawn || { from: "boss" }, world);

    for (let i = 0; i < count; i++) {
      if (this.list.length >= MAX_BULLETS) break;
      let ang;
      if (spread >= 359.5) ang = base + (i / count) * TAU;
      else if (count === 1) ang = base;
      else ang = base + (-spread / 2 + (spread * i) / (count - 1)) * DEG;

      const sp = speed + (this.rng() * 2 - 1) * speedVar;
      const b = this._alloc();
      b.x = o.x; b.y = o.y; b.ox = o.x; b.oy = o.y;
      b.vx = Math.cos(ang) * sp;
      b.vy = Math.sin(ang) * sp;
      b.size = size;
      b.hitR = size * HIT_SCALE;
      b.life = life;
      b.age = 0;
      b.color = tpl.color || "#ff5a7a";
      b.shape = tpl.shape || "dot";
      b.harm = tpl.harm || "touch";
      b.damage = tpl.damage ?? 1;
      b.rotate = ang;
      b.move = makeMover(tpl.mover?.type || "linear", tpl.mover || {}, b, this.rng);
      this.list.push(b);
    }
  }

  /** 返回本帧造成的伤害次数（用于闪屏/音效） */
  update(dt, player) {
    const a = this.arena;
    const world = { px: player.x, py: player.y };
    const pvx = player.x - player.px, pvy = player.y - player.py;
    const pMoving = player.moving;
    let hits = 0;

    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      b.age += dt;
      b.move(b, dt, world);

      if (b.age > b.life
        || b.x < a.x - 160 || b.x > a.x + a.w + 160
        || b.y < a.y - 160 || b.y > a.y + a.h + 160) {
        this._free(i);
        continue;
      }

      if (b.age < 0.05) continue;
      if (!circleHit(b.x, b.y, b.hitR, player.x, player.y, player.cfg.hitRadius)) continue;
      if (player.invuln > 0) continue;

      let harmful = true;
      if (b.harm === "move") harmful = pMoving;          // 静默场：动才受伤
      else if (b.harm === "idle") harmful = !pMoving;     // 脉冲场：不动才受伤
      else if (b.harm === "dir") {
        // 单向幕：只有「逆着/横穿」它运动时才受伤，顺着走是安全的
        if (!pMoving) harmful = true;
        else {
          const sp = Math.hypot(pvx, pvy) || 1;
          const sb = Math.hypot(b.vx, b.vy) || 1;
          harmful = (pvx / sp) * (b.vx / sb) + (pvy / sp) * (b.vy / sb) < 0.5;
        }
      }
      if (!harmful) continue;

      if (player.hurt(b.damage)) hits++;
    }
    return hits;
  }

  _free(i) {
    const b = this.list[i];
    this.list[i] = this.list[this.list.length - 1];
    this.list.pop();
    if (this.pool.length < MAX_BULLETS) this.pool.push(b);
  }

  draw(ctx, debug) {
    const a = this.arena;
    ctx.save();
    ctx.beginPath();
    ctx.rect(a.x, a.y, a.w, a.h);
    ctx.clip();

    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      const s = b.size;
      // 外层柔光（大一圈、低透明），比 shadowBlur 便宜得多
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, s * 2.1, 0, TAU);
      ctx.fill();

      ctx.globalAlpha = 1;
      ctx.fillStyle = b.color;
      ctx.strokeStyle = b.color;

      switch (b.shape) {
        case "ring":
          ctx.lineWidth = Math.max(1.6, s * 0.42);
          ctx.beginPath();
          ctx.arc(b.x, b.y, s * 0.86, 0, TAU);
          ctx.stroke();
          break;
        case "cross":
          ctx.lineWidth = Math.max(1.8, s * 0.36);
          ctx.beginPath();
          ctx.moveTo(b.x - s, b.y); ctx.lineTo(b.x + s, b.y);
          ctx.moveTo(b.x, b.y - s); ctx.lineTo(b.x, b.y + s);
          ctx.stroke();
          break;
        case "chevron": {
          ctx.save();
          ctx.translate(b.x, b.y);
          ctx.rotate(Math.atan2(b.vy, b.vx));
          ctx.beginPath();
          ctx.moveTo(s, 0);
          ctx.lineTo(-s * 0.8, s * 0.9);
          ctx.lineTo(-s * 0.35, 0);
          ctx.lineTo(-s * 0.8, -s * 0.9);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          break;
        }
        case "diamond": {
          ctx.save();
          ctx.translate(b.x, b.y);
          ctx.rotate(b.rotate || 0);
          ctx.beginPath();
          ctx.moveTo(0, -s); ctx.lineTo(s * 0.8, 0);
          ctx.lineTo(0, s); ctx.lineTo(-s * 0.8, 0);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          break;
        }
        case "dot":
        default:
          ctx.beginPath();
          ctx.arc(b.x, b.y, s * 0.92, 0, TAU);
          ctx.fill();
          break;
      }

      if (b.shape === "dot" || b.shape === "ring" || b.shape === "cross") {
        // 高光内核：小一号的白点，让弹幕看起来是「热的」，也更容易在密集时被辨认
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = "rgba(255,255,255,.9)";
        ctx.beginPath();
        ctx.arc(b.x, b.y, Math.max(1, s * 0.28), 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      if (debug) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = "#00ff88";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.hitR, 0, TAU);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
  }
}
