/**
 * bullets.js — 弹幕系统
 * 一切攻击都来自 JSON：每条 spawn 记录描述「什么图案、在哪、多快、多少根、多久重复」。
 * 这里只实现有限的几种运动函数 + 几种图案生成器，新增内容优先写数据；
 * 真要加全新运动方式，在 MOTIONS / PATTERNS 里加一条即可，其它模块不用改。
 */

const rand = (a, b) => a + Math.random() * (b - a);

/** 运动函数：每帧算出新的位置，签名 (bullet, dt, ctx) */
const MOTIONS = {
  linear(b, dt) {
    b.x += b.vx * dt;
    b.y += b.vy * dt;
  },
  accel(b, dt) {
    b.vx += b.ax * dt;
    b.vy += b.ay * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
  },
  sine(b, dt) {
    b.phase += dt * b.sineFreq * Math.PI * 2;
    b.x += b.vx * dt + Math.cos(b.phase) * b.sineAmp * dt * 6;
    b.y += b.vy * dt + Math.sin(b.phase) * b.sineAmp * dt * 6;
  },
  static(b) { /* 原地不动，靠生命周期消失 */ },
};

export class Bullet {
  constructor(o) {
    Object.assign(this, {
      kind: "bone",
      color: "white",
      x: 0, y: 0, w: 6, h: 40,
      vx: 0, vy: 0, ax: 0, ay: 0,
      motion: "linear",
      motionKey: "linear",
      sineAmp: 0, sineFreq: 1.2, phase: 0,
      t: 0,
      life: 4,
      damage: 3,
      angle: 0,
      // 骨墙/激光这类需要预热或停留的用 warn / hold
      warn: 0,
      hold: 0,
      // 音效名由图案给默认值，数据里可以覆盖（写 "" 就是静音）
      sound: null,
      _snd: false,
      dead: false,
    }, o);
    this.motionFn = MOTIONS[this.motion] || MOTIONS.linear;
    this.origin = { x: this.x, y: this.y };
  }

  update(dt, ctx) {
    this.t += dt;
    if (this.warn && this.t < this.warn) return; // 预警阶段不动
    this.motionFn(this, dt, ctx);
    const b = ctx.box.cur;
    // 出框太远就回收，避免越跑越多的对象堆着
    const m = 260;
    if (this.x + this.w < b.x - m || this.x > b.x + b.w + m || this.y + this.h < b.y - m || this.y > b.y + b.h + m) {
      this.dead = true;
      return;
    }
    // 寿命到了但还没完全滑出战斗框（留 24px 余量）就先别回收，否则骨头会在框里凭空消失
    if (this.t >= this.life) {
      const k = 24;
      const stillInside =
        this.x + this.w > b.x - k && this.x < b.x + b.w + k && this.y + this.h > b.y - k && this.y < b.y + b.h + k;
      const moving = this.vx !== 0 || this.vy !== 0;
      if (!moving || !stillInside || this.t >= this.life + 4) this.dead = true;
    }
  }

  get active() {
    return !this.dead && this.t >= this.warn;
  }

  /** 碰撞矩形（左上角 + 宽高） */
  get rect() {
    return { x: this.x, y: this.y, w: this.w, h: this.h };
  }
}

/**
 * 图案生成器：spec 里 pattern 对应这里的 key。
 * 约定：所有坐标都是 640×480 逻辑坐标，box 提供当前战斗框。
 */
const PATTERNS = {
  /** 竖直骨：从下/上扫过框，可一次生成一排 */
  boneV(spec, ctx) {
    const box = ctx.box.cur;
    const color = spec.color || "white";
    const count = Math.max(1, spec.count || 1);
    const spacing = spec.spacing ?? 46;
    const len = spec.length ?? 72;
    const speed = spec.speed ?? 120;
    const fromBottom = (spec.from || "bottom") === "bottom";
    const out = [];
    for (let i = 0; i < count; i++) {
      const x = (spec.x ?? box.x + box.w * 0.5) + (i - (count - 1) / 2) * spacing;
      out.push(new Bullet({
        kind: "bone",
        axis: "v",
        color,
        x: x - 6,
        y: fromBottom ? box.y + box.h + len : box.y - len,
        w: 12,
        h: len,
        vy: fromBottom ? -speed : speed,
        motion: spec.motion || "linear",
        life: spec.life ?? 3.2,
        damage: spec.damage ?? 3,
      }));
    }
    return out;
  },

  /** 横骨：从左右扫过，长度可跨半个框 */
  boneH(spec, ctx) {
    const box = ctx.box.cur;
    const color = spec.color || "white";
    const count = Math.max(1, spec.count || 1);
    const spacing = spec.spacing ?? 40;
    const len = spec.length ?? 90;
    const speed = spec.speed ?? 150;
    const fromLeft = (spec.from || "left") === "left";
    const out = [];
    for (let i = 0; i < count; i++) {
      const y = (spec.y ?? box.y + box.h * 0.5) + (i - (count - 1) / 2) * spacing;
      out.push(new Bullet({
        kind: "bone",
        axis: "h",
        color,
        x: fromLeft ? box.x - len : box.x + box.w,
        y: y - 7,
        w: len,
        h: 14,
        vx: fromLeft ? speed : -speed,
        motion: spec.motion || "linear",
        life: spec.life ?? 4,
        damage: spec.damage ?? 3,
      }));
    }
    return out;
  },

  /** 骨墙：一整面墙带一个缺口横向推过来 */
  boneWall(spec, ctx) {
    const box = ctx.box.cur;
    const gap = spec.gap ?? 60;
    const gapY = spec.gapY !== undefined ? spec.gapY : rand(box.y + 20, box.y + box.h - gap - 20);
    const speed = spec.speed ?? 110;
    const fromLeft = (spec.from || "left") === "left";
    const thick = spec.thick ?? 26;
    const out = [];
    const topH = gapY - box.y;
    out.push(new Bullet({
      kind: "bone", axis: "v", color: spec.color || "white",
      x: fromLeft ? box.x - thick : box.x + box.w,
      y: box.y, w: thick, h: topH,
      vx: fromLeft ? speed : -speed,
      motion: "linear", life: spec.life ?? 4.2, damage: 3,
      sound: spec.sound ?? "slam",
    }));
    out.push(new Bullet({
      kind: "bone", axis: "v", color: spec.color || "white",
      x: fromLeft ? box.x - thick : box.x + box.w,
      y: gapY + gap, w: thick, h: box.y + box.h - (gapY + gap),
      vx: fromLeft ? speed : -speed,
      motion: "linear", life: spec.life ?? 4.2, damage: 3,
    }));
    return out;
  },

  /**
   * 加斯特冲击波：side 决定从哪条边射入，warn 为蓄力时间。
   * 蓄力期间只显示头骨，随后出现贯穿框的白色光柱。
   */
  /**
   * 刀：从上方落下，先出现「警告线」再实体坠落（Phase 1.5 的招牌）。
   */
  knife(spec, ctx) {
    const box = ctx.box.cur;
    const x = spec.x === "random" || spec.x === undefined
      ? box.x + 20 + Math.random() * (box.w - 40)
      : spec.x;
    const speed = spec.speed ?? 260;
    const count = Math.max(1, spec.count || 1);
    const spacing = spec.spacing ?? 70;
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push(new Bullet({
        kind: "knife",
        color: spec.color || "white",
        x: x - 13 + (i - (count - 1) / 2) * spacing,
        y: box.y - 110,
        w: 26,
        h: 110,
        vy: speed,
        ay: spec.accel ?? 220,
        motion: "accel",
        sound: spec.sound ?? "knife",
        warn: spec.warn ?? 0.45,
        life: spec.life ?? 3,
        damage: spec.damage ?? 5,
      }));
    }
    return out;
  },

  blaster(spec, ctx) {
    const box = ctx.box.cur;
    const side = spec.side || "top";
    const warn = spec.warn ?? 0.65;
    const fire = spec.fire ?? 0.45;
    const width = spec.width ?? 44;
    const offset = spec.offset ?? 0.5; // 沿边位置 0..1
    let x, y, angle, beamRect;
    // 贴图默认朝向「下」。头骨高 114，嘴沿要贴着战斗框边沿，不能压进框里，
    // 所以中心离边框 60px（114/2 + 一点余量）。
    const gap = 60;
    if (side === "top" || side === "bottom") {
      x = box.x + box.w * offset;
      y = side === "top" ? box.y - gap : box.y + box.h + gap;
      angle = side === "top" ? 0 : Math.PI;
      beamRect = side === "top"
        ? { x: x - width / 2, y: box.y, w: width, h: box.h }
        : { x: x - width / 2, y: box.y, w: width, h: box.h };
    } else {
      y = box.y + box.h * offset;
      x = side === "left" ? box.x - gap : box.x + box.w + gap;
      angle = side === "left" ? -Math.PI / 2 : Math.PI / 2;
      beamRect = side === "left"
        ? { x: box.x, y: y - width / 2, w: box.w, h: width }
        : { x: box.x, y: y - width / 2, w: box.w, h: width };
    }
    return [new Bullet({
      kind: "beam",
      color: spec.color || "white",
      x, y,
      w: 88, h: 114,
      angle,
      side,
      warn,
      fire,
      beamRect,
      motion: "static",
      sound: spec.sound ?? "blaster",
      life: warn + fire + 0.25,
      damage: spec.damage ?? 4,
    })];
  },
};

export class BulletField {
  constructor() {
    this.items = [];
  }

  clear() { this.items.length = 0; }

  spawnSpec(spec, ctx) {
    const fn = PATTERNS[spec.pattern];
    if (!fn) { console.warn("[ulb] 未知弹幕图案", spec.pattern); return; }
    const list = fn(spec, ctx);
    for (const b of list) this.items.push(b);
  }

  update(dt, ctx) {
    for (const b of this.items) b.update(dt, ctx);
    if (this.items.some((b) => b.dead)) this.items = this.items.filter((b) => !b.dead);
  }

  get count() { return this.items.length; }
}
