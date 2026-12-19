/* 固定时间步的玩法引擎。这里不读 DOM、不播音频，测试可以直接驱动。 */

import {
  angleDiff, clamp, normalizeAngle, sampleKeyframes
} from "./keyframes.js";
import { normalizeChart, validateChart } from "./schema.js";
import { countVisible, textLength } from "./text.js";

export const STEP = 1 / 120;

export const DIRECTION_ANGLES = {
  up: -Math.PI / 2,
  right: 0,
  down: Math.PI / 2,
  left: Math.PI
};

const SPEAR_ANGULAR_RADIUS = 0.11; // 矛头宽度带来的额外判定宽容，约 6.3°
const PARRY_WINDOW = 0.16;        // 命中前多久内再按一次方向键算“精准格挡”
const PARRY_GRACE = 0.03;         // 允许极短的输入延迟
const COMBO_CAP = 100;            // 连击倍率上限：100 连击时 2.0x
const PARRY_BONUS = 40;           // 精准格挡的固定加分
const ACCURACY_WEIGHT = { perfect: 1, great: .75, good: .5, bad: .25 };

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

/* 把任意来向映射到最近的四方向，用于给“再按一次同方向键”匹配精准格挡。 */
export function nearestDirection(angle) {
  let best = "up";
  let bestDiff = Infinity;
  for (const [dir, a] of Object.entries(DIRECTION_ANGLES)) {
    const d = Math.abs(angleDiff(angle, a));
    if (d < bestDiff) { bestDiff = d; best = dir; }
  }
  return best;
}

function freshStats() {
  return {
    blocks: 0,
    hits: 0,
    combo: 0,
    maxCombo: 0,
    score: 0,
    beamBlocks: 0,
    beamHits: 0,
    parries: 0,
    accuracySum: 0,
    accuracyCount: 0,
    grades: { perfect: 0, great: 0, good: 0, bad: 0 }
  };
}

/* 精准格挡只升一级：BAD → GOOD → GREAT → PERFECT，角度仍然决定基础判定。 */
function upgradeJudgement(grade) {
  const i = JUDGEMENTS.findIndex((g) => g.id === grade.id);
  return JUDGEMENTS[Math.max(0, i - 1)] || grade;
}

export class RhythmEngine {
  constructor(chart) {
    this.chart = chart;
    this.time = 0;
    this.alpha = 0;
    this.status = "playing";
    this.input = { dir: "up", free: false, pointerAngle: null, turn: 0 };
    this.parryEnabled = false;
    this.pressTimes = Object.create(null);
    this.comboFlash = 0;
    this.reducedMotion = false;
    this.particles = [];
    this.spears = [];
    this.judges = [];
    this.beams = chart.components
      .filter((c) => c.type === "beam")
      .map((c) => ({
        ...c,
        state: "waiting",
        timer: 0,
        angle: c.rotation ?? 0,
        visualScale: 0,
        alpha: 0,
        resolved: false
      }));
    this.spawned = new Set();
    this.events = [];
    this.warming = false; // 热身快进期间为 true：不举盾格挡，只让攻击在无敌帧内穿过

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
      color: frameDef.color || "#f5f5f5",
      shape: frameDef.shape || "rect",
      points: frameDef.points || null
    } : {
      x: 0, y: 0, px: 0, py: 0,
      w: stage.width, h: stage.height, pw: stage.width, ph: stage.height,
      lineWidth: 3, color: "#f5f5f5", shape: "rect", points: null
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
    this.texts = chart.components
      .filter((c) => c.type === "text")
      .map((c) => ({ ...c, visibleCount: 0, active: false, revealed: false }));
    this.images = chart.components
      .filter((c) => c.type === "image")
      .map((c) => ({ ...c, active: false }));
    this.skippedTexts = new Set();
    this.fx = {
      background: chart.stage.background,
      backgroundImage: chart.stage.backgroundImage || "",
      backgroundGradient: chart.stage.backgroundGradient || null,
      shakeX: 0,
      shakeY: 0,
      flash: 0,
      flashColor: "#ffffff",
      zoom: 1,
      hue: 0,
      vignette: 0
    };
    this.activeEffects = [];
    this.pendingEvents = [...(chart.events || [])].sort((a, b) => a.t - b.t);
    this.nextEvent = 0;
    this.stats = freshStats();
    this.result = null;
    this.applyAnimations(0, true);
    // 0 秒也可能有关键帧/背景事件/贴图；先跑一次可见性，编辑器首帧才不会空白。
    this.updateTexts();
    this.updateEffects();
  }

  setInput(input = {}) {
    this.input = {
      dir: input.dir ?? this.input.dir ?? "up",
      free: !!input.free,
      pointerAngle: Number.isFinite(input.pointerAngle) ? input.pointerAngle : null,
      turn: Number.isFinite(input.turn) ? input.turn : 0
    };
  }

  /* 精准格挡是运行时规则，不写进谱面：同一份谱面可以开/关这个模式。 */
  setParryEnabled(on) {
    this.parryEnabled = !!on;
  }

  /* 记录一次“新按下”的方向键；按住不放不会重复记录。 */
  registerPress(dir) {
    if (DIRECTION_ANGLES[dir] === undefined) return;
    this.pressTimes[dir] = this.time;
  }

  accuracy() {
    const n = this.stats.accuracyCount;
    return n ? clamp(this.stats.accuracySum / n, 0, 1) : 1;
  }

  /* 连击加成封顶 2.0x，避免 350 连击时判定差异被完全淹没。 */
  comboMultiplier() {
    return 1 + Math.min(this.stats.combo, COMBO_CAP) * .01;
  }

  checkComboMilestone() {
    const c = this.stats.combo;
    if (c === 50 || c === 100 || c === 200) {
      this.comboFlash = 1;
      this.events.push({ type: "combo", combo: c });
    }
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
    for (const text of this.texts) {
      const sample = sampleKeyframes(text.keyframes, time, {
        x: text.x,
        y: text.y,
        scale: 1,
        opacity: text.opacity ?? 1,
        rotation: text.rotation ?? 0,
        color: text.color
      });
      if (Number.isFinite(sample.x)) text.x = sample.x;
      if (Number.isFinite(sample.y)) text.y = sample.y;
      if (Number.isFinite(sample.scale)) text.scale = sample.scale;
      if (Number.isFinite(sample.opacity)) text.opacity = sample.opacity;
      if (Number.isFinite(sample.rotation)) text.rotation = sample.rotation;
      if (sample.color) text.color = sample.color;
    }
    for (const im of this.images) {
      const sample = sampleKeyframes(im.keyframes, time, {
        x: im.x,
        y: im.y,
        w: im.w,
        h: im.h,
        rotation: im.rotation ?? 0,
        scale: im.scale ?? 1,
        opacity: im.opacity ?? 1
      });
      if (Number.isFinite(sample.x)) im.x = sample.x;
      if (Number.isFinite(sample.y)) im.y = sample.y;
      if (Number.isFinite(sample.w)) im.w = sample.w;
      if (Number.isFinite(sample.h)) im.h = sample.h;
      if (Number.isFinite(sample.rotation)) im.rotation = sample.rotation;
      if (Number.isFinite(sample.scale)) im.scale = sample.scale;
      if (Number.isFinite(sample.opacity)) im.opacity = sample.opacity;
    }
    for (const beam of this.beams) {
      const sample = sampleKeyframes(beam.keyframes, time, {
        x: beam.x,
        y: beam.y,
        rotation: beam.angle,
        scale: beam.scale ?? 1,
        opacity: beam.opacity ?? 1,
        color: beam.color
      });
      if (Number.isFinite(sample.x)) beam.x = sample.x;
      if (Number.isFinite(sample.y)) beam.y = sample.y;
      if (Number.isFinite(sample.rotation)) beam.angle = sample.rotation;
      if (Number.isFinite(sample.scale)) beam.scale = sample.scale;
      if (Number.isFinite(sample.opacity)) beam.opacity = sample.opacity;
      if (sample.color) beam.color = sample.color;
    }
  }

  updateTexts() {
    for (const text of this.texts) {
      const start = text.start ?? 0;
      const end = text.end ?? this.chart.meta.duration;
      const visible = this.time >= start && this.time <= end;
      if (!visible) {
        text.active = false;
        text.visibleCount = 0;
        continue;
      }
      if (!text.active) {
        text.active = true;
        this.events.push({ type: "text", phase: "show", id: text.id });
      }
      const total = textLength(text.text);
      const tw = text.typewriter;
      if (!tw || !tw.enabled || this.skippedTexts.has(text.id)) {
        text.visibleCount = total;
      } else {
        text.visibleCount = countVisible(
          text.text,
          Math.max(0, this.time - start),
          tw.charsPerSecond,
          tw.punctuationPause
        );
      }
      if (tw?.sound && text.visibleCount > text.revealed && text.visibleCount > 0) {
        this.events.push({ type: "text", phase: "char", id: text.id });
      }
      text.revealed = text.visibleCount;
    }
    for (const im of this.images) {
      const start = im.start ?? 0;
      const end = im.end ?? this.chart.meta.duration;
      im.active = this.time >= start && this.time <= end;
    }
  }

  skipText() {
    for (const text of this.texts) {
      if (text.active || (this.time >= (text.start ?? 0) && this.time <= (text.end ?? this.chart.meta.duration))) {
        this.skippedTexts.add(text.id);
      }
    }
    this.updateTexts();
  }

  triggerEvent(e) {
    if (e.type === "background") {
      if (e.color !== undefined) this.fx.background = e.color;
      if (e.image !== undefined) this.fx.backgroundImage = e.image;
      if (e.gradient !== undefined) this.fx.backgroundGradient = e.gradient;
    } else if (e.type === "particles") {
      this.spawnSparks(e.x, e.y, e.color || "#f5f5f5", e.count || 18);
    } else if (e.type === "sound") {
      if (e.src) this.events.push({ type: "fx-url", src: e.src, volume: e.volume ?? .8 });
      else if (e.sfx) this.events.push({ type: "fx-sound", id: e.sfx, volume: e.volume ?? .8 });
      return;
    } else {
      this.activeEffects.push({
        ...e,
        start: this.time,
        end: this.time + Math.max(.01, e.duration || .2)
      });
    }
    if (e.sfx) this.events.push({ type: "fx-sound", id: e.sfx, volume: e.volume ?? .8 });
  }

  updateEffects() {
    while (this.nextEvent < this.pendingEvents.length &&
           this.pendingEvents[this.nextEvent].t <= this.time + 1e-9) {
      this.triggerEvent(this.pendingEvents[this.nextEvent]);
      this.nextEvent++;
    }

    this.fx.shakeX = 0;
    this.fx.shakeY = 0;
    this.fx.flash = 0;
    this.fx.zoom = 1;
    this.fx.hue = 0;
    this.fx.vignette = 0;

    const keep = [];
    for (const e of this.activeEffects) {
      const span = Math.max(.001, e.end - e.start);
      const p = clamp((this.time - e.start) / span, 0, 1);
      if (p >= 1) continue;
      if (e.type === "shake") {
        const amp = (e.intensity || 0) * (1 - p);
        this.fx.shakeX += (Math.random() * 2 - 1) * amp;
        this.fx.shakeY += (Math.random() * 2 - 1) * amp;
      } else if (e.type === "flash") {
        this.fx.flash = Math.max(this.fx.flash, (e.alpha ?? .5) * (1 - p));
        this.fx.flashColor = e.color || "#ffffff";
      } else if (e.type === "zoom") {
        this.fx.zoom *= 1 + ((e.scale ?? 1.08) - 1) * Math.sin(Math.PI * p);
      } else if (e.type === "hue") {
        this.fx.hue += (e.degrees || 0) * Math.sin(Math.PI * p);
      } else if (e.type === "vignette") {
        this.fx.vignette += (e.intensity ?? .5) * (1 - p);
      }
      keep.push(e);
    }
    this.activeEffects = keep;
    this.fx.vignette = clamp(this.fx.vignette, 0, 1);
    this.fx.hue = clamp(this.fx.hue, -360, 360);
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
        speed: Number.isFinite(def.speed) && def.speed > 0 ? def.speed : 400,
        length: def.length,
        color: def.color,
        damage: def.damage,
        blockable: def.blockable,
        checked: false,
        passed: false,
        triggered: false,
        timer: 0,
        triggerDistance: Number.isFinite(def.triggerDistance) && def.triggerDistance > 0 ? def.triggerDistance : 150,
        pause: Number.isFinite(def.pause) && def.pause >= 0 ? def.pause : .45,
        turnDuration: Number.isFinite(def.turnDuration) && def.turnDuration > 0 ? def.turnDuration : .55,
        turnDirection: def.turnDirection === -1 ? -1 : 1,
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
        if (!this.warming && s.blockable && this.shieldCovers(incoming)) {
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

  addShake(intensity = 5, duration = .35) {
    this.activeEffects.push({
      type: "shake",
      intensity,
      start: this.time,
      end: this.time + Math.max(.01, duration)
    });
  }

  beamContainsSoul(b) {
    const dx = this.soul.x - b.x;
    const dy = this.soul.y - b.y;
    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    const along = dx * cos + dy * sin;
    const perp = -dx * sin + dy * cos;
    return along >= -this.soul.hitRadius &&
      along <= (b.beamLength || 900) + this.soul.hitRadius &&
      Math.abs(perp) <= (b.beamWidth || 34) / 2 + this.soul.hitRadius;
  }

  checkBeamHit(b) {
    if (!this.beamContainsSoul(b)) return false;
    const incoming = Math.atan2(b.y - this.soul.y, b.x - this.soul.x);
    b.resolved = true;
    if (!this.warming && b.blockable && this.shieldCovers(incoming)) {
      b.blocked = true;
      b.state = "fade";
      b.timer = 0;
      b.absorbLength = Math.max(0, Math.hypot(this.soul.x - b.x, this.soul.y - b.y) - this.shield.radius);
      this.stats.blocks++;
      this.stats.beamBlocks++;
      this.stats.combo++;
      this.stats.maxCombo = Math.max(this.stats.maxCombo, this.stats.combo);
      this.stats.accuracySum += 1;
      this.stats.accuracyCount++;
      this.checkComboMilestone();
      const gained = Math.round(320 * this.comboMultiplier());
      this.stats.score += gained;
      this.blockPulse = 1;
      const px = this.soul.x + Math.cos(incoming) * this.shield.radius;
      const py = this.soul.y + Math.sin(incoming) * this.shield.radius;
      this.spawnSparks(px, py, b.color || "#8fffe1", 26);
      this.judges.push({
        label: "ABSORB",
        id: "beam",
        color: b.color || "#8fffe1",
        size: 8,
        score: gained,
        x: px,
        y: py,
        age: 0,
        life: .9
      });
      this.events.push({
        type: "beam-block",
        x: px,
        y: py,
        id: b.id,
        score: gained
      });
      return true;
    }

    b.state = "fade";
    b.timer = 0;
    this.stats.beamHits++;
    this.damageSoul(this.soul.x, this.soul.y, b.damage || 8, "beam");
    this.events.push({
      type: "beam-hit",
      x: this.soul.x,
      y: this.soul.y,
      id: b.id,
      damage: b.damage || 8
    });
    return true;
  }

  updateBeams(dt) {
    for (const b of this.beams) {
      if (b.state === "waiting") {
        if (this.time < b.start) continue;
        b.state = "enter";
        b.timer = 0;
        if (b.aim === "soul") {
          b.angle = Math.atan2(this.soul.y - b.y, this.soul.x - b.x);
        }
        this.events.push({ type: "beam", phase: "enter", id: b.id });
      }

      if (b.state === "enter") {
        b.timer += dt;
        const p = clamp(b.timer / Math.max(.001, b.enterDuration ?? .45), 0, 1);
        b.visualScale = .2 + .8 * p;
        b.alpha = p;
        if (p >= 1) {
          b.state = "warning";
          b.timer = 0;
          b.visualScale = 1;
          b.alpha = 1;
          this.events.push({ type: "beam", phase: "warning", id: b.id });
        }
        continue;
      }

      if (b.state === "warning") {
        b.timer += dt;
        b.alpha = 1;
        if (b.timer >= (b.warningDuration ?? .45)) {
          b.state = "charge";
          b.timer = 0;
          this.events.push({ type: "beam", phase: "charge", id: b.id });
        }
        continue;
      }

      if (b.state === "charge") {
        b.timer += dt;
        b.alpha = 1;
        if (b.timer >= (b.chargeDuration ?? .65)) {
          b.state = "fire";
          b.timer = 0;
          b.resolved = false;
          this.addShake(5, .45);
          this.events.push({ type: "beam", phase: "fire", id: b.id });
        }
        continue;
      }

      if (b.state === "fire") {
        b.alpha = 1;
        b.visualScale = 1;
        if (!b.resolved) this.checkBeamHit(b);
        if (b.state !== "fire") continue;
        b.timer += dt;
        if (b.timer >= (b.fireDuration ?? .5)) {
          b.state = "fade";
          b.timer = 0;
        }
        continue;
      }

      if (b.state === "fade") {
        b.timer += dt;
        const p = clamp(b.timer / Math.max(.001, b.fadeDuration ?? .35), 0, 1);
        b.alpha = 1 - p;
        b.visualScale = 1 - p * .8;
        if (p >= 1) {
          b.state = "done";
          b.alpha = 0;
        }
      }
    }
  }

  blockSpear(s, incoming) {
    let grade = judgeBlock(this.shield.width, angleDiff(incoming, this.shield.angle));
    let parried = false;

    /* 开精准格挡后，单纯“举着盾”最高只能拿到 GREAT；
       命中前 160ms 内再按一次同方向键，才把判定升一级并给 PERFECT。 */
    if (this.parryEnabled) {
      const dir = nearestDirection(incoming);
      const pressAt = this.pressTimes[dir];
      const delta = Number.isFinite(pressAt) ? this.time - pressAt : Infinity;
      if (delta >= -PARRY_GRACE && delta <= PARRY_WINDOW) {
        parried = true;
        grade = upgradeJudgement(grade);
        this.stats.parries++;
        // 这次按键已被本次格挡消费，删掉后连续同方向的下一根矛不会复用同一次按压。
        delete this.pressTimes[dir];
      } else {
        // 按压早已过期或不在窗口内，清掉旧记录，避免长期残留。
        if (delta > PARRY_WINDOW) delete this.pressTimes[dir];
        if (grade.id === "perfect") grade = JUDGEMENTS[1];
      }
    }

    const x = this.soul.x + Math.cos(incoming) * this.shield.radius;
    const y = this.soul.y + Math.sin(incoming) * this.shield.radius;

    this.stats.blocks++;
    this.stats.combo++;
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.stats.combo);
    this.stats.grades[grade.id]++;
    this.stats.accuracySum += ACCURACY_WEIGHT[grade.id] ?? 0;
    this.stats.accuracyCount++;
    const gained = Math.round(grade.score * this.comboMultiplier()) + (parried ? PARRY_BONUS : 0);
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
      life: .86,
      parried
    });
    if (this.judges.length > 8) this.judges.splice(0, this.judges.length - 8);
    this.checkComboMilestone();

    this.events.push({
      type: "block",
      grade: grade.id,
      label: grade.label,
      color: grade.color,
      x,
      y,
      combo: this.stats.combo,
      score: gained,
      parried
    });
  }

  hitSoul(s) {
    this.damageSoul(s.x, s.y, s.damage, "spear");
  }

  damageSoul(x, y, damage, source = "spear") {
    // 已经失败/结算后，同帧剩余的攻击不再重复扣血、不再抛特效。
    if (this.status !== "playing") return;
    this.spawnSparks(x, y, "#ff4f68", source === "beam" ? 28 : 18);
    if (this.invincibleTimer > 0) {
      this.events.push({ type: "immune", x, y, source });
      return;
    }
    this.soul.hp = Math.max(0, this.soul.hp - damage);
    this.stats.hits++;
    this.stats.combo = 0;
    this.stats.accuracyCount++;
    this.invincibleTimer = this.invincibleDuration;
    this.hitFlash = 1;
    this.events.push({ type: "hit", x, y, hp: this.soul.hp, damage, source });
    if (this.soul.hp <= 0) this.finish(false);
  }

  spawnSparks(x, y, color, count) {
    if (this.reducedMotion) return;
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
    if (this.comboFlash > 0) this.comboFlash = Math.max(0, this.comboFlash - dt * 2.2);
  }

  step(dt) {
    if (this.status !== "playing") return;
    this.time += dt;
    this.applyAnimations(this.time);
    this.updateTexts();
    this.updateEffects();
    this.updateShield(dt);
    this.spawnDue();
    this.updateBeams(dt);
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
    if (target > this.time) {
      // 按目标时间推算所需步数：长曲和热身快进都不会被固定步长上限截断。
      // 再加一个安全上限，防止帧步长异常时进入死循环。
      const maxSteps = Math.ceil((target - this.time) / STEP) + 2;
      let guard = 0;
      while (this.time + STEP <= target + 1e-7 && guard++ <= maxSteps) {
        this.step(STEP);
        if (this.status !== "playing") break;
      }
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

  /* 练习模式“从指定时间开始 / 段落循环”：无伤快进到 targetTime，
     再清空统计、判定与事件。矛/黄矛/光束仍按真实时间推进，
     所以每个组件在 targetTime 的位置和整曲从头播放时一致。 */
  warmUpTo(targetTime) {
    const duration = Number(this.chart?.meta?.duration) || 0;
    const limit = Math.max(0, duration - STEP);
    const target = Math.max(this.time, Math.min(Number(targetTime) || 0, limit));
    if (target > this.time) {
      // 热身期间处于无敌帧，且不举盾：攻击在无敌帧内穿过，
      // 避免默认朝上的盾把本该留给练习段的矛提前格挡移除。
      this.warming = true;
      this.invincibleTimer = 1e9;
      this.advanceTo(target);
      this.warming = false;
    }
    this.status = "playing";
    this.alpha = 0;
    this.stats = freshStats();
    this.result = null;
    this.events.length = 0;
    this.judges.length = 0;
    this.particles.length = 0;
    this.activeEffects.length = 0; // 清掉快进期间残留的震动/闪白/缩放等特效
    this.pressTimes = Object.create(null);
    this.skippedTexts = new Set();
    this.comboFlash = 0;
    this.hitFlash = 0;
    this.blockPulse = 0;
    this.invincibleTimer = 0;
    for (const text of this.texts) {
      text.active = false;
      text.visibleCount = 0;
      text.revealed = 0;
    }
    for (const im of this.images) im.active = false;
    this.updateTexts();
    this.events.length = 0;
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
      beamBlocks: this.stats.beamBlocks,
      beamHits: this.stats.beamHits,
      maxCombo: this.stats.maxCombo,
      score: this.stats.score,
      parries: this.stats.parries,
      accuracy: this.accuracy(),
      grades: { ...this.stats.grades },
      hp: this.soul.hp,
      maxHp: this.soul.maxHp,
      duration: this.chart.meta.duration
    };
    this.events.push({ type: cleared ? "clear" : "fail", result: this.result });
  }

  rating(cleared) {
    if (!cleared || this.soul.hp <= 0) return "F";
    const acc = this.accuracy();
    if (this.stats.hits === 0 && acc >= .9) return "S";
    if (acc >= .75 && this.stats.hits <= 2) return "A";
    if (acc >= .55 && this.stats.hits <= 5) return "B";
    return "C";
  }

  hud() {
    return {
      hp: this.soul.hp,
      maxHp: this.soul.maxHp,
      blocks: this.stats.blocks,
      hits: this.stats.hits,
      beamBlocks: this.stats.beamBlocks,
      beamHits: this.stats.beamHits,
      combo: this.stats.combo,
      maxCombo: this.stats.maxCombo,
      score: this.stats.score,
      parries: this.stats.parries,
      accuracy: this.accuracy(),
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
 * 这样未来字段可以先写进 DATA.md，但不会在引擎里悄悄播错。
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
      throw new Error(`组件 ${c.id}：矛使用程序化弹道，不支持关键帧；请改用起点、速度和反转参数`);
    }
  }
  return normalizeChart(raw);
}
