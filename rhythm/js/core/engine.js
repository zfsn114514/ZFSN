/* 固定时间步的玩法引擎。这里不读 DOM、不播音频，测试可以直接驱动。 */

import {
  angleDiff, clamp, normalizeAngle, sampleKeyframes
} from "./keyframes.js";
import { normalizeChart, validateChart } from "./schema.js";

export const STEP = 1 / 120;

export const DIRECTION_ANGLES = {
  up: -Math.PI / 2,
  right: 0,
  down: Math.PI / 2,
  left: Math.PI
};

const SPEAR_ANGULAR_RADIUS = 0.11; // 矛头宽度带来的额外判定宽容，约 6.3°

/* 格挡判定只由“盾心与矛来向的夹角”决定，不额外引入时间窗：
 * 贴得越正，特效和分数越高；擦着盾边挡住就是 BAD。
 * ratio 是相对盾弧半宽的比例，所以换 60°/120° 盾时手感一致。 */
export const JUDGEMENTS = [
  { id: "perfect", label: "PERFECT", color: "#7dffe1", score: 150, ratio: .22, size: 10, sparks: 24 },
  { id: "great", label: "GREAT", color: "#8fe7ff", score: 120, ratio: .55, size: 9, sparks: 18 },
  { id: "good", label: "GOOD", color: "#ffe27a", score: 95, ratio: .9, size: 8, sparks: 14 },
  { id: "bad", label: "BAD", color: "#ff8a6a", score: 60, ratio: 1.2, size: 7, sparks: 9 }
];

export function judgeBlock(shieldWidth, deltaAngle) {
  const half = Math.max(0.001, shieldWidth / 2);
  const ratio = Math.abs(deltaAngle) / half;
  return JUDGEMENTS.find((g) => ratio <= g.ratio) || JUDGEMENTS[JUDGEMENTS.length - 1];
}

export class RhythmEngine {
  constructor(chart) {
    this.chart = chart;
    this.time = 0;
    this.alpha = 0;
    this.status = "playing";
    this.input = { dir: "up", free: false, pointerAngle: null, turn: 0 };
    this.particles = [];
    this.spears = [];
    this.judges = [];
    this.spawned = new Set();
    this.events = [];

    const soulDef = chart.components.find((c) => c.type === "soul");
    this.soulDef = soulDef;
    this.soulKeys = soulDef.keyframes || null;
    this.soul = {
      x: soulDef.x,
      y: soulDef.y,
      px: soulDef.x,
      py: soulDef.y,
      color: soulDef.color || "#5cff8a",
      hp: soulDef.hp,
      maxHp: soulDef.maxHp,
      hitRadius: soulDef.hitRadius || 17
    };

    const frameDef = chart.components.find((c) => c.type === "frame");
    const stage = chart.stage;
    this.frameDef = frameDef || null;
    this.frameKeys = frameDef?.keyframes || null;
    this.frame = frameDef ? {
      x: frameDef.x,
      y: frameDef.y,
      px: frameDef.x,
      py: frameDef.y,
      w: frameDef.w,
      h: frameDef.h,
      pw: frameDef.w,
      ph: frameDef.h,
      lineWidth: frameDef.lineWidth || 3,
      color: frameDef.color || "#f5f5f5"
    } : {
      x: 0, y: 0, px: 0, py: 0,
      w: stage.width, h: stage.height, pw: stage.width, ph: stage.height,
      lineWidth: 3, color: "#f5f5f5"
    };

    const shield = chart.settings.shield;
    this.shield = {
      angle: DIRECTION_ANGLES.up,
      target: DIRECTION_ANGLES.up,
      radius: shield.radius,
      width: shield.widthDeg * Math.PI / 180,
      transition: shield.transition
    };
    this.invincibleDuration = chart.settings.invincible;
    this.invincibleTimer = 0;
    this.hitFlash = 0;
    this.blockPulse = 0;
    this.stats = {
      blocks: 0,
      hits: 0,
      combo: 0,
      maxCombo: 0,
      score: 0,
      grades: { perfect: 0, great: 0, good: 0, bad: 0 }
    };
    this.result = null;
    this.applyAnimations(0, true);
  }

  setInput(input = {}) {
    this.input = {
      dir: input.dir ?? this.input.dir ?? "up",
      free: !!input.free,
      pointerAngle: Number.isFinite(input.pointerAngle) ? input.pointerAngle : null,
      turn: Number.isFinite(input.turn) ? input.turn : 0
    };
  }

  applyAnimations(time, initial = false) {
    if (this.soulKeys) {
      if (!initial) {
        this.soul.px = this.soul.x;
        this.soul.py = this.soul.y;
      }
      const sample = sampleKeyframes(this.soulKeys, time, {
        x: this.soulDef.x,
        y: this.soulDef.y,
        color: this.soulDef.color,
        opacity: 1,
        scale: 1
      });
      if (Number.isFinite(sample.x)) this.soul.x = sample.x;
      if (Number.isFinite(sample.y)) this.soul.y = sample.y;
      if (sample.color) this.soul.color = sample.color;
    }
    if (this.frameKeys) {
      if (!initial) {
        this.frame.px = this.frame.x;
        this.frame.py = this.frame.y;
        this.frame.pw = this.frame.w;
        this.frame.ph = this.frame.h;
      }
      const sample = sampleKeyframes(this.frameKeys, time, {
        x: this.frame.x, y: this.frame.y, w: this.frame.w, h: this.frame.h
      });
      if (Number.isFinite(sample.x)) this.frame.x = sample.x;
      if (Number.isFinite(sample.y)) this.frame.y = sample.y;
      if (Number.isFinite(sample.w)) this.frame.w = sample.w;
      if (Number.isFinite(sample.h)) this.frame.h = sample.h;
    }
  }

  updateShield(dt) {
    let target = this.shield.target;
    if (this.input.free) {
      if (this.input.pointerAngle !== null) target = this.input.pointerAngle;
      else if (this.input.turn) target = this.shield.target + this.input.turn * 3.4 * dt;
    } else if (this.input.dir && DIRECTION_ANGLES[this.input.dir] !== undefined) {
      target = DIRECTION_ANGLES[this.input.dir];
    }
    this.shield.target = normalizeAngle(target);
    const k = clamp((dt / Math.max(this.shield.transition, 0.001)) * 3, 0, 1);
    this.shield.angle = normalizeAngle(this.shield.angle + angleDiff(this.shield.target, this.shield.angle) * k);
  }

  shieldCovers(angle) {
    return Math.abs(angleDiff(angle, this.shield.angle)) <= this.shield.width / 2 + SPEAR_ANGULAR_RADIUS;
  }

  spawnDue() {
    for (const def of this.chart.components) {
      if (def.type !== "spear" || this.spawned.has(def.id)) continue;
      if (this.time < def.start) continue;
      this.spawned.add(def.id);
      const dx = this.soul.x - def.from.x;
      const dy = this.soul.y - def.from.y;
      const dist = Math.hypot(dx, dy) || 1;
      const angle = def.aim === "soul" || def.aim === undefined
        ? Math.atan2(dy, dx)
        : def.aim;
      this.spears.push({
        id: def.id,
        kind: def.kind,
        state: "approach",
        x: def.from.x,
        y: def.from.y,
        px: def.from.x,
        py: def.from.y,
        angle,
        speed: def.speed,
        length: def.length,
        color: def.color,
        damage: def.damage,
        blockable: def.blockable,
        checked: false,
        passed: false,
        triggered: false,
        timer: 0,
        triggerDistance: def.triggerDistance,
        pause: def.pause,
        turnDuration: def.turnDuration,
        turnDirection: def.turnDirection,
        orbitRadius: 0,
        orbitAngle: 0,
        turnFrom: 0,
        distanceAtSpawn: dist
      });
    }
  }

  updateSpears(dt) {
    for (let i = this.spears.length - 1; i >= 0; i--) {
      const s = this.spears[i];
      s.px = s.x;
      s.py = s.y;

      /* 黄矛触发后先在原地停顿，再沿着以心为圆心的半圆转到对侧。
         转动期间不参与格挡判定，转完只冲锋一次。 */
      if (s.state === "pause") {
        s.timer += dt;
        if (s.timer >= s.pause) {
          s.state = "turn";
          s.timer = 0;
          s.turnFrom = s.orbitAngle;
          this.events.push({
            type: "reversal", phase: "turn", x: s.x, y: s.y, id: s.id
          });
        }
        continue;
      }
      if (s.state === "turn") {
        s.timer += dt;
        const t = clamp(s.timer / s.turnDuration, 0, 1);
        const eased = t * t * (3 - 2 * t);
        s.orbitAngle = normalizeAngle(s.turnFrom + s.turnDirection * Math.PI * eased);
        s.x = this.soul.x + Math.cos(s.orbitAngle) * s.orbitRadius;
        s.y = this.soul.y + Math.sin(s.orbitAngle) * s.orbitRadius;
        s.angle = normalizeAngle(s.orbitAngle + Math.PI);
        if (t >= 1) {
          s.state = "charge";
          s.orbitAngle = normalizeAngle(s.turnFrom + s.turnDirection * Math.PI);
          s.x = this.soul.x + Math.cos(s.orbitAngle) * s.orbitRadius;
          s.y = this.soul.y + Math.sin(s.orbitAngle) * s.orbitRadius;
          s.angle = normalizeAngle(s.turnFrom);
          this.events.push({
            type: "reversal", phase: "charge", x: s.x, y: s.y, id: s.id
          });
        }
        continue;
      }

      s.x += Math.cos(s.angle) * s.speed * dt;
      s.y += Math.sin(s.angle) * s.speed * dt;
      const d = Math.hypot(s.x - this.soul.x, s.y - this.soul.y);

      if (s.kind === "reversal" && !s.triggered && s.state === "approach" && d <= s.triggerDistance) {
        s.triggered = true;
        s.state = "pause";
        s.timer = 0;
        s.orbitRadius = clamp(s.triggerDistance, 1, 1000);
        s.orbitAngle = Math.atan2(s.y - this.soul.y, s.x - this.soul.x);
        s.turnFrom = s.orbitAngle;
        s.x = this.soul.x + Math.cos(s.orbitAngle) * s.orbitRadius;
        s.y = this.soul.y + Math.sin(s.orbitAngle) * s.orbitRadius;
        s.px = s.x;
        s.py = s.y;
        s.angle = normalizeAngle(s.orbitAngle + Math.PI);
        this.events.push({
          type: "reversal", phase: "trigger", x: s.x, y: s.y, id: s.id
        });
        continue;
      }

      if (!s.checked && d <= this.shield.radius) {
        s.checked = true;
        const incoming = Math.atan2(s.y - this.soul.y, s.x - this.soul.x);
        if (s.blockable && this.shieldCovers(incoming)) {
          this.blockSpear(s, incoming);
          this.spears.splice(i, 1);
          continue;
        }
        s.passed = true;
      }

      if (s.passed && d <= this.soul.hitRadius) {
        this.hitSoul(s);
        this.spears.splice(i, 1);
        continue;
      }

      // 已经越过心、飞出画面的矛不再保留。
      if (d > 1000) this.spears.splice(i, 1);
    }
  }

  blockSpear(s, incoming) {
    const grade = judgeBlock(this.shield.width, angleDiff(incoming, this.shield.angle));
    const x = this.soul.x + Math.cos(incoming) * this.shield.radius;
    const y = this.soul.y + Math.sin(incoming) * this.shield.radius;

    this.stats.blocks++;
    this.stats.combo++;
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.stats.combo);
    this.stats.grades[grade.id]++;
    const gained = grade.score + this.stats.combo * 5;
    this.stats.score += gained;
    this.blockPulse = 1;

    this.spawnSparks(x, y, grade.color, grade.sparks);
    this.judges.push({
      label: grade.label,
      id: grade.id,
      color: grade.color,
      size: grade.size,
      score: gained,
      x,
      y,
      age: 0,
      life: .86
    });
    if (this.judges.length > 8) this.judges.splice(0, this.judges.length - 8);

    this.events.push({
      type: "block",
      grade: grade.id,
      label: grade.label,
      color: grade.color,
      x,
      y,
      combo: this.stats.combo,
      score: gained
    });
  }

  hitSoul(s) {
    this.spawnSparks(s.x, s.y, "#ff4f68", 18);
    if (this.invincibleTimer > 0) {
      this.events.push({ type: "immune", x: s.x, y: s.y });
      return;
    }
    this.soul.hp = Math.max(0, this.soul.hp - s.damage);
    this.stats.hits++;
    this.stats.combo = 0;
    this.invincibleTimer = this.invincibleDuration;
    this.hitFlash = 1;
    this.events.push({ type: "hit", x: s.x, y: s.y, hp: this.soul.hp, damage: s.damage });
    if (this.soul.hp <= 0) this.finish(false);
  }

  spawnSparks(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 40 + Math.random() * 160;
      const life = 0.18 + Math.random() * 0.35;
      this.particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life,
        maxLife: life,
        color,
        size: 2 + Math.random() * 3,
        gravity: 120
      });
    }
  }

  updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  updateJudges(dt) {
    for (let i = this.judges.length - 1; i >= 0; i--) {
      const j = this.judges[i];
      j.age += dt;
      if (j.age >= j.life) this.judges.splice(i, 1);
    }
    if (this.blockPulse > 0) this.blockPulse = Math.max(0, this.blockPulse - dt * 6.5);
  }

  updateTimers(dt) {
    if (this.invincibleTimer > 0) this.invincibleTimer = Math.max(0, this.invincibleTimer - dt);
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 5);
  }

  step(dt) {
    if (this.status !== "playing") return;
    this.time += dt;
    this.applyAnimations(this.time);
    this.updateShield(dt);
    this.spawnDue();
    this.updateSpears(dt);
    this.updateParticles(dt);
    this.updateJudges(dt);
    this.updateTimers(dt);
    if (this.status === "playing" && this.time >= this.chart.meta.duration) this.finish(true);
  }

  advanceTo(targetTime, input) {
    if (input) this.setInput(input);
    if (!Number.isFinite(targetTime)) return;
    const target = Math.max(0, targetTime);
    let guard = 0;
    while (this.time + STEP <= target + 1e-7 && guard++ < 20000) {
      this.step(STEP);
      if (this.status !== "playing") break;
    }
    this.alpha = this.status === "playing"
      ? clamp((target - this.time) / STEP, 0, 1)
      : 0;
  }

  drainEvents() {
    if (!this.events.length) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  finish(cleared) {
    if (this.status !== "playing") return;
    this.status = cleared ? "cleared" : "failed";
    this.alpha = 0;
    const rating = this.rating(cleared);
    this.result = {
      cleared,
      rating,
      blocks: this.stats.blocks,
      hits: this.stats.hits,
      maxCombo: this.stats.maxCombo,
      score: this.stats.score,
      grades: { ...this.stats.grades },
      hp: this.soul.hp,
      maxHp: this.soul.maxHp,
      duration: this.chart.meta.duration
    };
    this.events.push({ type: cleared ? "clear" : "fail", result: this.result });
  }

  rating(cleared) {
    if (!cleared || this.soul.hp <= 0) return "F";
    if (this.stats.hits === 0) return "S";
    if (this.stats.hits <= 2) return "A";
    if (this.stats.hits <= 5) return "B";
    return "C";
  }

  hud() {
    return {
      hp: this.soul.hp,
      maxHp: this.soul.maxHp,
      blocks: this.stats.blocks,
      hits: this.stats.hits,
      combo: this.stats.combo,
      maxCombo: this.stats.maxCombo,
      score: this.stats.score,
      grades: { ...this.stats.grades },
      time: Math.min(this.time, this.chart.meta.duration),
      duration: this.chart.meta.duration,
      status: this.status,
      invincible: this.invincibleTimer
    };
  }
}

/**
 * 游戏入口比 schema 多一道“本期引擎是否实现”的检查。
 * 这样未来字段可以先写进 DATA.md，但不会在 P1 里悄悄播错。
 */
export function assertPlayable(raw) {
  const v = validateChart(raw);
  if (!v.ok) {
    const err = new Error("谱面校验失败：" + v.errors.map((e) => `${e.path} ${e.message}`).join("；"));
    err.name = "ChartValidationError";
    err.errors = v.errors;
    throw err;
  }
  for (const c of raw.components) {
    if (c.type === "spear" && Array.isArray(c.keyframes) && c.keyframes.length) {
      throw new Error(`组件 ${c.id}：当前矛使用程序化运动，关键帧控制将在编辑器批次加入`);
    }
  }
  if (Array.isArray(raw.events) && raw.events.length) {
    throw new Error("P1 引擎尚未实现全局事件，请先把 events 留空");
  }
  return normalizeChart(raw);
}
