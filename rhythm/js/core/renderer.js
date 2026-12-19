/* Canvas 渲染器：游戏和以后的编辑器预览共用同一套画法。 */

import { clamp, lerp } from "./keyframes.js";
import { splitVisibleLines, TEXT_FONTS } from "./text.js";

/* 素材图片缓存：限制容量，按插入顺序淘汰最旧条目，避免长时间运行后无限增长。
   加载失败的条目保留在缓存中，下次同一路径复用其失败状态，不在每帧重复发起请求。 */
const ASSET_IMAGES = new Map();
const ASSET_MAX = 64;
const CUSTOM_FONTS = new Map();

function assetImage(src) {
  if (!src) return null;
  let rec = ASSET_IMAGES.get(src);
  if (!rec) {
    if (ASSET_IMAGES.size >= ASSET_MAX) {
      const oldest = ASSET_IMAGES.keys().next().value;
      ASSET_IMAGES.delete(oldest);
    }
    if (typeof Image === "undefined") return null;
    const img = new Image();
    rec = { img, loaded: false, failed: false };
    img.onload = () => { rec.loaded = true; };
    img.onerror = () => { rec.failed = true; };
    img.src = src;
    ASSET_IMAGES.set(src, rec);
  }
  return rec;
}

/* 离屏画布工厂：优先 OffscreenCanvas，不可用时回退 document.createElement('canvas')；
   两者都不存在（如 Node 测试环境）时返回 null，调用方降级为直接绘制。 */
function createCanvas(width, height) {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    return document.createElement("canvas");
  }
  return null;
}

function hashText(value) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function customFontFamily(url) {
  if (!url) return TEXT_FONTS.mc;
  const family = `ZFSNCustom_${hashText(url)}`;
  if (!CUSTOM_FONTS.has(family)) {
    CUSTOM_FONTS.set(family, true);
    if (typeof FontFace === "function" && document.fonts?.add) {
      try {
        const face = new FontFace(family, `url("${url}")`, { display: "swap" });
        document.fonts.add(face);
        face.load().catch(() => {});
      } catch { /* 字体加载失败时回退到像素字体 */ }
    }
  }
  return `"${family}", ${TEXT_FONTS.mc}`;
}

function fontFor(text) {
  if (text.font === "custom") return customFontFamily(text.fontUrl);
  return TEXT_FONTS[text.font] || TEXT_FONTS.mc;
}

function drawCover(ctx, img, x, y, w, h) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

const HEART = [
  "01100000110",
  "11110001111",
  "11111111111",
  "11111111111",
  "11111111111",
  "11111111111",
  "01111111110",
  "00111111100",
  "00011111000",
  "00001110000",
  "00000100000"
];

function drawPixelHeart(ctx, cx, cy, color, scale = 3, alpha = 1) {
  const w = HEART[0].length * scale;
  const h = HEART.length * scale;
  const x0 = Math.round(cx - w / 2);
  const y0 = Math.round(cy - h / 2);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  for (let y = 0; y < HEART.length; y++) {
    for (let x = 0; x < HEART[y].length; x++) {
      if (HEART[y][x] === "1") ctx.fillRect(x0 + x * scale, y0 + y * scale, scale, scale);
    }
  }
  // 左上角一块高光，仍然是像素块，不引入图片。
  ctx.fillStyle = "rgba(255,255,255,.55)";
  ctx.fillRect(x0 + 3 * scale, y0 + 2 * scale, scale, scale);
  ctx.restore();
}

export class Renderer {
  constructor(canvas, stage) {
    this.canvas = canvas;
    this.stage = stage;
    this.ctx = canvas.getContext("2d");
    /* 背景离屏缓存：{ key, canvas }，尺寸/dpr/底色/渐变/贴图加载状态变化后失效重建。 */
    this._bgCache = null;
    /* 逐字文本行缓存：按文本对象记录 visibleCount 与拆行结果，避免每帧重复切分。 */
    this._textLineCache = new WeakMap();
    /* 光束渐变缓存：键为 颜色|长度|宽度，容量有限，防止帧间重复创建渐变对象。 */
    this._gradCache = new Map();
    this._gradCacheMax = 8;
    this._reduceMotion = false;
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.stage.width * dpr);
    this.canvas.height = Math.round(this.stage.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    // 尺寸或 dpr 变化后，旧的背景缓存不再适用。
    this._bgCache = null;
  }

  /* 背景缓存键：汇总所有会改变静态画面的输入。贴图加载完成/失败会改变 loaded/failed，
     从而触发重建。 */
  _backgroundKey(engine) {
    const fx = engine?.fx || {};
    const background = fx.background || this.stage.background;
    const image = fx.backgroundImage || this.stage.backgroundImage;
    const gradient = fx.backgroundGradient || this.stage.backgroundGradient;
    const rec = image ? assetImage(image) : null;
    const gradKey = gradient?.from && gradient?.to
      ? `${gradient.from}|${gradient.to}|${Number(gradient.angle) || 0}`
      : "";
    return [
      this.stage.width, this.stage.height, this.dpr,
      background || "",
      gradKey,
      image || "",
      rec ? `${rec.loaded}|${rec.failed}` : ""
    ].join("|");
  }

  /* 把静态背景（底色、渐变、贴图、网格、静态暗角）绘制到给定上下文。 */
  _paintBackground(ctx, engine) {
    const { width, height } = this.stage;
    const fx = engine?.fx || {};
    const background = fx.background || this.stage.background;
    const image = fx.backgroundImage || this.stage.backgroundImage;
    const gradient = fx.backgroundGradient || this.stage.backgroundGradient;

    ctx.fillStyle = background || "#07070b";
    ctx.fillRect(0, 0, width, height);

    if (gradient?.from && gradient?.to) {
      const angle = (Number(gradient.angle) || 0) * Math.PI / 180;
      const reach = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle));
      const cx = width / 2;
      const cy = height / 2;
      const g = ctx.createLinearGradient(
        cx - Math.cos(angle) * reach / 2, cy - Math.sin(angle) * reach / 2,
        cx + Math.cos(angle) * reach / 2, cy + Math.sin(angle) * reach / 2
      );
      g.addColorStop(0, gradient.from);
      g.addColorStop(1, gradient.to);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }

    const rec = image ? assetImage(image) : null;
    if (rec?.loaded) {
      ctx.save();
      drawCover(ctx, rec.img, 0, 0, width, height);
      ctx.fillStyle = "rgba(0,0,0,.28)";
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    } else if (rec && !rec.failed) {
      // 图片还在加载时保留底色，避免第一帧黑屏闪一下。
      ctx.fillStyle = "rgba(255,255,255,.02)";
      ctx.fillRect(0, 0, width, height);
    }

    // 很淡的像素网格，给黑色画面一点空间感。
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,.028)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x + .5, 0);
      ctx.lineTo(x + .5, height);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y + .5);
      ctx.lineTo(width, y + .5);
      ctx.stroke();
    }
    ctx.restore();

    const g = ctx.createRadialGradient(width / 2, height / 2, 80, width / 2, height / 2, width * .66);
    g.addColorStop(0, "rgba(20,40,38,.15)");
    g.addColorStop(.65, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,.55)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  }

  drawBackground(engine) {
    const key = this._backgroundKey(engine);
    if (this._bgCache && this._bgCache.key === key) {
      this.ctx.drawImage(this._bgCache.canvas, 0, 0, this.stage.width, this.stage.height);
      return;
    }
    const cached = createCanvas(this.canvas.width, this.canvas.height);
    const c = cached?.getContext ? cached.getContext("2d") : null;
    if (cached && c) {
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.imageSmoothingEnabled = false;
      this._paintBackground(c, engine);
      this._bgCache = { key, canvas: cached };
      this.ctx.drawImage(cached, 0, 0, this.stage.width, this.stage.height);
      return;
    }
    // 无离屏画布环境（Node 测试等）：直接绘制，不崩。
    this._paintBackground(this.ctx, engine);
  }

  /* 阴影模糊倍率：高 dpr 或减弱动效时减半，降低低端设备的填充开销；
     常规 dpr=1 且未减弱动效时保持原值，画面不变。 */
  _blur(base) {
    return Math.round(base * ((this.dpr > 1 || this._reduceMotion) ? .5 : 1));
  }

  drawFrame(engine) {
    const ctx = this.ctx;
    const f = engine.frame;
    const a = engine.alpha ?? 0;
    const x = lerp(f.px, f.x, a);
    const y = lerp(f.py, f.y, a);
    const w = lerp(f.pw, f.w, a);
    const h = lerp(f.ph, f.h, a);
    const shape = f.shape || "rect";

    ctx.save();
    ctx.beginPath();
    if (shape === "ellipse") {
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else if (shape === "polygon" && Array.isArray(f.points) && f.points.length >= 3) {
      f.points.forEach((pt, i) => {
        const px = x + pt.x * w;
        const py = y + pt.y * h;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
    } else {
      ctx.rect(x, y, w, h);
    }

    ctx.fillStyle = "rgba(2,2,6,.82)";
    ctx.fill();

    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.strokeStyle = f.color;
    ctx.lineWidth = f.lineWidth;
    ctx.stroke();

    // 随 BPM 呼吸的战斗框；不用节拍器也能感到拍点。
    if (!this._reduceMotion) {
      const bpm = Number(engine.chart?.meta?.bpm) || 0;
      if (bpm > 0) {
        const beat = 60 / bpm;
        const phase = (engine.time % beat) / beat;
        const pulse = Math.max(0, 1 - phase * 2.8);
        if (pulse > .01) {
          ctx.strokeStyle = `rgba(140,255,235,${(pulse * .22).toFixed(3)})`;
          ctx.lineWidth = 6 + pulse * 2;
          ctx.stroke();
        }
      }
    }

    // 矩形战斗框保留四个角的短刻度；椭圆/多边形只保留干净描边。
    if (shape === "rect") {
      const tick = Math.min(22, w * .06);
      ctx.strokeStyle = "rgba(255,255,255,.55)";
      ctx.lineWidth = 2;
      const corners = [
        [x, y, 1, 1], [x + w, y, -1, 1],
        [x, y + h, 1, -1], [x + w, y + h, -1, -1]
      ];
      for (const [cx, cy, sx, sy] of corners) {
        ctx.beginPath();
        ctx.moveTo(cx + sx * tick, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + sy * tick);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawShield(engine, cx, cy) {
    const ctx = this.ctx;
    const half = engine.shield.width / 2;
    const angle = engine.shield.angle;
    const radius = engine.shield.radius;

    ctx.save();
    ctx.lineCap = "butt";
    ctx.shadowColor = "rgba(110,255,235,.8)";
    ctx.shadowBlur = this._blur(16);
    ctx.strokeStyle = "rgba(140,255,235,.22)";
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angle - half, angle + half);
    ctx.stroke();

    ctx.shadowBlur = this._blur(8);
    ctx.strokeStyle = "rgba(215,255,250,.9)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angle - half, angle + half);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(90,220,205,.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 5, angle - half, angle + half);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 5, angle - half, angle + half);
    ctx.stroke();

    // 格挡瞬间给盾弧一次短促的白热脉冲；PERFECT 更亮。
    if (engine.blockPulse > 0) {
      ctx.globalAlpha = clamp(engine.blockPulse, 0, 1);
      ctx.shadowColor = "rgba(210,255,250,.95)";
      ctx.shadowBlur = this._blur(8);
      ctx.strokeStyle = "#f2fffd";
      ctx.lineWidth = Math.max(1, .7 + engine.blockPulse * 2);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, angle - half, angle + half);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawJudgements(engine) {
    const ctx = this.ctx;
    for (const j of engine.judges) {
      const progress = clamp(j.age / j.life, 0, 1);
      const fade = progress < .62 ? 1 : 1 - (progress - .62) / .38;
      const pop = this._reduceMotion ? 1 : progress < .16 ? 1.1 - (progress / .16) * .1 : 1;
      const rise = 12 + 18 * (1 - (1 - progress) * (1 - progress));
      const alpha = Math.max(0, fade);
      const x = j.x;
      const y = j.y - rise;

      ctx.save();
      ctx.globalAlpha = alpha;

      // 命中点的扩散环：像素风的粗圆弧 + 内环，和护盾的弧线呼应。
      // 减弱动效时不做扩张动画，只画一圈固定半径的静态环。
      if (!this._reduceMotion) {
        const ring = 3 + 11 * progress;
        ctx.strokeStyle = j.color;
        ctx.lineWidth = Math.max(.7, 1.2 - progress * .8);
        ctx.globalAlpha = alpha * (1 - progress) * .75;
        ctx.beginPath();
        ctx.arc(j.x, j.y, ring, 0, Math.PI * 2);
        ctx.stroke();
        if (j.id === "perfect") {
          ctx.beginPath();
          ctx.arc(j.x, j.y, ring * .62, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (j.parried) {
          ctx.globalAlpha = alpha * (1 - progress) * .9;
          ctx.strokeStyle = "#ffffff";
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.arc(j.x, j.y, ring * 1.28, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else {
        ctx.strokeStyle = j.color;
        ctx.lineWidth = 1;
        ctx.globalAlpha = alpha * .5;
        ctx.beginPath();
        ctx.arc(j.x, j.y, 12, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.scale(pop, pop);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `${j.size}px MCBitmap, monospace`;
      ctx.fillStyle = "rgba(0,0,0,.82)";
      ctx.fillText(j.label, 2, 2);
      if (j.id === "perfect") {
        ctx.shadowColor = j.color;
        ctx.shadowBlur = this._blur(5);
      }
      ctx.fillStyle = j.color;
      ctx.fillText(j.label, 0, 0);
      ctx.shadowBlur = 0;
      ctx.font = "5px MCBitmap, monospace";
      ctx.fillStyle = "rgba(255,255,255,.68)";
      ctx.fillText(`+${j.score}`, 0, -j.size * 1.15);
      ctx.restore();
    }
  }

  /* 黄矛的“回身轨道”：虚线画出它会扫过的半圆，转动时亮起已经走过的部分。
     只是提示，不参与判定；判定仍由引擎在冲锋阶段完成。 */
  drawReversalGuide(engine, s, sx, sy) {
    if (s.kind !== "reversal" || !s.orbitRadius) return;
    const ctx = this.ctx;
    const dir = s.turnDirection || 1;
    const from = s.turnFrom;
    const to = from + dir * Math.PI;
    const anticlockwise = dir < 0;

    ctx.save();
    ctx.lineCap = "butt";
    ctx.strokeStyle = "rgba(255,212,71,.22)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(sx, sy, s.orbitRadius, from, to, anticlockwise);
    ctx.stroke();
    ctx.setLineDash([]);

    if (s.state === "turn") {
      const t = clamp(s.timer / Math.max(.001, s.turnDuration), 0, 1);
      ctx.strokeStyle = "rgba(255,224,120,.9)";
      ctx.lineWidth = 3;
      ctx.shadowColor = "rgba(255,196,50,.75)";
      ctx.shadowBlur = this._blur(8);
      ctx.beginPath();
      ctx.arc(sx, sy, s.orbitRadius, from, from + dir * Math.PI * t, anticlockwise);
      ctx.stroke();
    } else if (s.state === "pause") {
      // 减弱动效时去掉正弦脉动，使用固定透明度，避免提示线闪烁。
      const pulse = this._reduceMotion ? .6 : .55 + Math.sin(engine.time * 18) * .2;
      ctx.strokeStyle = `rgba(255,220,110,${pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, s.orbitRadius, from, to, anticlockwise);
      ctx.stroke();
    }

    // 起点和终点各放一个短刻度，方便玩家预判它会从哪一侧冲回来。
    for (const angle of [from, to]) {
      const x = sx + Math.cos(angle) * s.orbitRadius;
      const y = sy + Math.sin(angle) * s.orbitRadius;
      ctx.strokeStyle = "rgba(255,224,120,.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(angle) * 7, y - Math.sin(angle) * 7);
      ctx.lineTo(x + Math.cos(angle) * 7, y + Math.sin(angle) * 7);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawBeamWarning(b, alpha) {
    if (b.state !== "warning" && b.state !== "charge") return;
    const ctx = this.ctx;
    const length = b.beamLength || 900;
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    ctx.globalAlpha = alpha * (b.state === "warning" ? .7 : .35);
    ctx.strokeStyle = b.color || "#8fffe1";
    ctx.lineWidth = b.state === "warning" ? 2 : 1;
    ctx.setLineDash([8, 9]);
    ctx.beginPath();
    ctx.moveTo(18, 0);
    ctx.lineTo(length, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    // 末端的菱形落点，让预警线不是一条没有目标的虚线。
    ctx.fillStyle = b.color || "#8fffe1";
    ctx.beginPath();
    ctx.moveTo(length + 8, 0);
    ctx.lineTo(length, -7);
    ctx.lineTo(length - 8, 0);
    ctx.lineTo(length, 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /* 原创的“龙骨炮”炮头：暗色楔形炮身 + 两枚向后掠的骨刺 + 三道肋骨环。
     没有复刻任何作品的头骨/炮口造型；炮口在局部坐标 (0,0)，向 +x 方向发射。 */
  drawBeamCannon(b, alpha) {
    const ctx = this.ctx;
    const scale = Math.max(.01, (b.scale ?? 1) * (b.visualScale ?? 1));
    const color = b.color || "#8fffe1";
    const firing = b.state === "fire";

    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    ctx.scale(scale, scale);
    ctx.globalAlpha = alpha;
    ctx.lineJoin = "round";
    ctx.shadowColor = color;
    ctx.shadowBlur = this._blur(firing ? 24 : b.state === "charge" ? 15 : 6);

    // 向后伸出的两枚骨刺，先画，让炮身压住它们的根部。
    ctx.fillStyle = "#dfe9e0";
    ctx.strokeStyle = "#10171a";
    ctx.lineWidth = 3;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-58, side * 16);
      ctx.lineTo(-92, side * 48);
      ctx.lineTo(-72, side * 34);
      ctx.lineTo(-28, side * 20);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 楔形炮身。
    const body = [
      [-96, -28], [-16, -18], [-4, -11], [-4, 11], [-16, 18], [-96, 28]
    ];
    ctx.beginPath();
    body.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath();
    ctx.fillStyle = "#11191c";
    ctx.fill();
    ctx.strokeStyle = "#dfe9e0";
    ctx.lineWidth = 3;
    ctx.stroke();

    // 三道肋骨环；它们让炮身像一截龙骨，而不是普通圆筒。
    for (const x of [-24, -43, -62]) {
      ctx.beginPath();
      ctx.moveTo(x, -16);
      ctx.quadraticCurveTo(x + 8, 0, x, 16);
      ctx.strokeStyle = "rgba(200,218,208,.72)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 炮口：深色环 + 发光内芯；蓄力时内芯变大。
    const charge = b.state === "charge"
      ? .5 + .5 * Math.sin((b.timer || 0) * 24)
      : b.state === "fire" ? 1 : .55;
    ctx.beginPath();
    ctx.arc(0, 0, 15, 0, Math.PI * 2);
    ctx.fillStyle = "#070b0d";
    ctx.fill();
    ctx.strokeStyle = "#dfe9e0";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 7 + charge * 3, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha * (.55 + charge * .45);
    ctx.fill();
    ctx.globalAlpha = alpha;

    // 侧面的一枚“眼”形符文，纯装饰，不构成头骨。
    ctx.beginPath();
    ctx.moveTo(-35, 0);
    ctx.lineTo(-43, -5);
    ctx.lineTo(-50, 0);
    ctx.lineTo(-43, 5);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha * .85;
    ctx.fill();
    ctx.globalAlpha = alpha;

    if (b.state === "charge") {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, 22 + charge * 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /* 取光束填充渐变：按 颜色|长度|宽度 缓存，避免每一帧为每条光束新建渐变。 */
  _beamGradient(color, length) {
    const key = `${color}|${length}`;
    let g = this._gradCache.get(key);
    if (!g) {
      g = this.ctx.createLinearGradient(0, 0, length, 0);
      g.addColorStop(0, color);
      g.addColorStop(.12, color);
      g.addColorStop(.72, "rgba(140,255,230,.34)");
      g.addColorStop(1, "rgba(140,255,230,0)");
      if (this._gradCache.size >= this._gradCacheMax) {
        this._gradCache.delete(this._gradCache.keys().next().value);
      }
      this._gradCache.set(key, g);
    }
    return g;
  }

  drawBeamBlast(b, alpha) {
    if (b.state !== "fire" && !(b.state === "fade" && b.resolved)) return;
    const ctx = this.ctx;
    const maxLength = b.beamLength || 900;
    // 被盾吸收时，光束在盾弧处截断，而不是整条穿过心。
    const length = b.blocked && b.absorbLength
      ? Math.max(8, Math.min(maxLength, b.absorbLength))
      : maxLength;
    const width = b.beamWidth || 34;
    const color = b.color || "#8fffe1";

    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.shadowColor = color;
    ctx.shadowBlur = this._blur(26);

    ctx.fillStyle = this._beamGradient(color, length);
    ctx.fillRect(0, -width / 2, length, width);

    ctx.fillStyle = "#f4ffff";
    ctx.globalAlpha = alpha * .9;
    ctx.fillRect(0, -width * .12, length, width * .24);

    // 炮口和末端各有一团光晕，避免光束像一条生硬的矩形。
    for (const [x, r] of [[0, width * .9], [length, width * .55]]) {
      const g = ctx.createRadialGradient(x, 0, 1, x, 0, r);
      g.addColorStop(0, "rgba(255,255,255,.95)");
      g.addColorStop(.35, color);
      g.addColorStop(1, "rgba(140,255,230,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawBeams(engine) {
    for (const b of engine.beams) {
      if (b.state === "waiting" || b.state === "done" || !b.alpha) continue;
      const alpha = clamp(b.alpha * (b.opacity ?? 1), 0, 1);
      if (!alpha) continue;
      this.drawBeamWarning(b, alpha);
      this.drawBeamCannon(b, alpha);
      this.drawBeamBlast(b, alpha);
    }
  }

  /* 矛的位置用插值后的 ix/iy 绘制，避免每帧为每根矛展开临时对象。 */
  drawSpear(s, ix, iy) {
    const ctx = this.ctx;
    // 矛的碰撞仍然用谱面里的 length；这里只放大视觉，让箭头在战斗框里更清楚。
    const visualLength = Math.max(68, s.length * 2);
    const headLength = Math.max(29, visualLength * .42);
    const headHalfWidth = 13.5;
    const tailX = ix - Math.cos(s.angle) * visualLength;
    const tailY = iy - Math.sin(s.angle) * visualLength;
    const baseX = ix - Math.cos(s.angle) * headLength;
    const baseY = iy - Math.sin(s.angle) * headLength;
    const nx = -Math.sin(s.angle);
    const ny = Math.cos(s.angle);

    ctx.save();
    if (s.kind === "reversal") {
      ctx.shadowColor = s.color;
      ctx.shadowBlur = this._blur(s.state === "turn" ? 14 : 8);
    }
    ctx.strokeStyle = "rgba(0,0,0,.78)";
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(ix, iy);
    ctx.stroke();

    ctx.strokeStyle = s.color;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(baseX, baseY);
    ctx.stroke();

    // 箭头：深色描边 + 实心三角，尺寸放大后仍然有清晰的轮廓。
    ctx.fillStyle = s.color;
    ctx.strokeStyle = "rgba(0,0,0,.85)";
    ctx.lineJoin = "miter";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ix, iy);
    ctx.lineTo(baseX + nx * headHalfWidth, baseY + ny * headHalfWidth);
    ctx.lineTo(baseX - nx * headHalfWidth, baseY - ny * headHalfWidth);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();

    // 尾端一小段亮色，方便看清矛的朝向。
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.fillRect(tailX - 2, tailY - 2, 4, 4);
    ctx.restore();
  }

  drawImages(engine) {
    const ctx = this.ctx;
    for (const im of engine.images || []) {
      if (!im.active || !im.opacity) continue;
      const rec = assetImage(im.src);
      const w = Math.max(1, Number(im.w) || 1);
      const h = Math.max(1, Number(im.h) || 1);
      const scale = Number(im.scale) || 1;
      ctx.save();
      ctx.globalAlpha = clamp(im.opacity ?? 1, 0, 1);
      ctx.translate(im.x, im.y);
      ctx.rotate(im.rotation || 0);
      ctx.scale(scale, scale);
      if (rec?.loaded) {
        ctx.drawImage(rec.img, -w / 2, -h / 2, w, h);
      } else {
        ctx.fillStyle = "rgba(255,255,255,.035)";
        ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.strokeStyle = "rgba(140,255,235,.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.strokeRect(-w / 2 + .5, -h / 2 + .5, w - 1, h - 1);
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(220,255,250,.62)";
        ctx.font = "10px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(rec?.failed ? "图片加载失败" : (im.src ? "图片加载中" : "贴图占位"), 0, 0);
      }
      ctx.restore();
    }
  }

  /* 按文本对象缓存逐字拆行结果：visibleCount 不变就复用，不再每帧重复切分。 */
  _linesFor(t) {
    const entry = this._textLineCache.get(t);
    if (entry && entry.count === t.visibleCount) return entry.lines;
    const lines = splitVisibleLines(t.text, t.visibleCount);
    this._textLineCache.set(t, { count: t.visibleCount, lines });
    return lines;
  }

  drawTexts(engine) {
    const ctx = this.ctx;
    for (const t of engine.texts) {
      if (!t.active || t.visibleCount <= 0) continue;
      const lines = this._linesFor(t);
      if (!lines.length) continue;
      const size = t.size || 28;
      const lineHeight = size * 1.25;
      const totalHeight = Math.max(0, lines.length - 1) * lineHeight;
      const font = fontFor(t);
      const scale = t.scale || 1;

      ctx.save();
      ctx.globalAlpha = clamp(t.opacity ?? 1, 0, 1);
      ctx.translate(t.x, t.y);
      ctx.rotate(t.rotation || 0);
      ctx.scale(scale, scale);
      ctx.font = `${size}px ${font}`;
      ctx.textAlign = t.align || "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(2, size * .16);
      ctx.strokeStyle = "rgba(0,0,0,.88)";
      ctx.fillStyle = t.color || "#f5f5f5";

      lines.forEach((line, i) => {
        const y = -totalHeight / 2 + i * lineHeight;
        ctx.strokeText(line, 0, y);
        ctx.fillText(line, 0, y);
      });
      ctx.restore();
    }
  }

  drawParticles(engine) {
    // 减弱动效时粒子属于纯运动反馈，直接跳过，不参与画面语义。
    if (this._reduceMotion) {
      this.ctx.globalAlpha = 1;
      return;
    }
    const ctx = this.ctx;
    for (const p of engine.particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), Math.ceil(p.size), Math.ceil(p.size));
    }
    ctx.globalAlpha = 1;
  }

  /* 画外预警：矛还在战斗框外时，在对应边框上点一个朝内的箭头。
     只提示即将命中的前 0.6 秒，避免满屏噪点。 */
  drawIncomingHints(engine) {
    const f = engine.frame;
    if (!f || f.w <= 0 || f.h <= 0) return;
    const ctx = this.ctx;
    const a = engine.alpha ?? 0;
    // 战斗框与矛位置都按上一帧→当前帧插值，避免提示线慢一帧。
    const fx = lerp(f.px, f.x, a);
    const fy = lerp(f.py, f.y, a);
    const fw = lerp(f.pw, f.w, a);
    const fh = lerp(f.ph, f.h, a);
    const cx = engine.soul.x;
    const cy = engine.soul.y;
    const radius = engine.shield.radius;
    const list = [];

    for (const s of engine.spears) {
      if (s.checked || s.passed) continue;
      if (s.kind === "reversal") {
        if (s.state !== "charge") continue;
      } else if (s.state !== "approach") {
        continue;
      }
      const ix = lerp(s.px, s.x, a);
      const iy = lerp(s.py, s.y, a);
      const dist = Math.hypot(ix - cx, iy - cy);
      const tth = (dist - radius) / Math.max(1, s.speed);
      if (tth <= 0 || tth > .6) continue;
      list.push({ s, ix, iy, tth });
    }
    list.sort((x, y) => x.tth - y.tth);

    for (const { s, ix, iy, tth } of list.slice(0, 8)) {
      const incoming = Math.atan2(iy - cy, ix - cx);
      const dx = Math.cos(incoming);
      const dy = Math.sin(incoming);
      let edge = Infinity;
      if (dx > 1e-4) edge = Math.min(edge, (fx + fw - cx) / dx);
      if (dx < -1e-4) edge = Math.min(edge, (fx - cx) / dx);
      if (dy > 1e-4) edge = Math.min(edge, (fy + fh - cy) / dy);
      if (dy < -1e-4) edge = Math.min(edge, (fy - cy) / dy);
      if (!Number.isFinite(edge) || edge <= 0) continue;

      const px = cx + dx * edge;
      const py = cy + dy * edge;
      const alpha = .16 + .58 * (1 - tth / .6);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(px, py);
      ctx.rotate(incoming + Math.PI);
      ctx.fillStyle = s.kind === "reversal" ? "#ffd447" : "#f5f5f5";
      ctx.strokeStyle = "rgba(0,0,0,.72)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(-4, -5.5);
      ctx.lineTo(-4, 5.5);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }
  }

  draw(engine) {
    const ctx = this.ctx;
    const fx = engine.fx || {};
    const reduce = !!engine.reducedMotion;
    this._reduceMotion = reduce;
    this.drawBackground(engine);

    ctx.save();
    if (!reduce && fx.zoom && Math.abs(fx.zoom - 1) > .001) {
      const cx = this.stage.width / 2;
      const cy = this.stage.height / 2;
      ctx.translate(cx, cy);
      ctx.scale(fx.zoom, fx.zoom);
      ctx.translate(-cx, -cy);
    }
    if (!reduce && (fx.shakeX || fx.shakeY)) ctx.translate(fx.shakeX || 0, fx.shakeY || 0);
    if (!reduce && fx.hue) ctx.filter = `hue-rotate(${fx.hue}deg)`;

    this.drawFrame(engine);
    this.drawIncomingHints(engine);
    this.drawImages(engine);

    const s = engine.soul;
    const a = engine.alpha ?? 0;
    const sx = lerp(s.px, s.x, a);
    const sy = lerp(s.py, s.y, a);

    // 黄矛的回身轨道画在护盾和心后面，避免遮挡关键判定区域。
    for (const spear of engine.spears) {
      if (spear.kind === "reversal") this.drawReversalGuide(engine, spear, sx, sy);
    }

    // 护盾以插值后的心为中心，避免心在移动时盾慢一帧。
    this.drawShield(engine, sx, sy);

    const blinking = engine.invincibleTimer > 0 && Math.floor(engine.time * 18) % 2 === 0;
    ctx.save();
    ctx.shadowColor = s.color;
    ctx.shadowBlur = this._blur(18);
    drawPixelHeart(ctx, sx, sy, s.color, 3, blinking ? .26 : 1);
    ctx.restore();

    for (const spear of engine.spears) {
      this.drawSpear(
        spear,
        lerp(spear.px, spear.x, a),
        lerp(spear.py, spear.y, a)
      );
    }

    this.drawBeams(engine);
    this.drawParticles(engine);
    this.drawTexts(engine);
    this.drawJudgements(engine);
    ctx.restore();

    if (!reduce && engine.hitFlash > 0) {
      ctx.fillStyle = `rgba(255,40,70,${engine.hitFlash * .18})`;
      ctx.fillRect(0, 0, this.stage.width, this.stage.height);
    }

    if (fx.vignette > 0) {
      const cx = this.stage.width / 2;
      const cy = this.stage.height / 2;
      const g = ctx.createRadialGradient(cx, cy, Math.min(this.stage.width, this.stage.height) * .2, cx, cy, Math.max(this.stage.width, this.stage.height) * .72);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(.55, "rgba(0,0,0,0)");
      g.addColorStop(1, `rgba(0,0,0,${clamp(fx.vignette, 0, 1) * .85})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.stage.width, this.stage.height);
    }

    // 连击里程碑：屏幕边缘一圈短促的青色脉冲。
    if (!reduce && engine.comboFlash > 0) {
      ctx.save();
      ctx.strokeStyle = `rgba(125,255,225,${(engine.comboFlash * .38).toFixed(3)})`;
      ctx.lineWidth = 6;
      ctx.strokeRect(3, 3, this.stage.width - 6, this.stage.height - 6);
      ctx.restore();
    }

    // 低血量：呼吸式红色暗角，不挡判定区。
    const hpRatio = engine.soul.maxHp ? engine.soul.hp / engine.soul.maxHp : 1;
    if (!reduce && hpRatio > 0 && hpRatio <= .25) {
      const pulse = .5 + .5 * Math.sin(engine.time * 6.5);
      ctx.fillStyle = `rgba(255,40,70,${(.035 + pulse * .065).toFixed(3)})`;
      ctx.fillRect(0, 0, this.stage.width, this.stage.height);
    }

    if (!reduce && fx.flash > 0) {
      ctx.save();
      ctx.globalAlpha = clamp(fx.flash, 0, 1);
      ctx.fillStyle = fx.flashColor || "#ffffff";
      ctx.fillRect(0, 0, this.stage.width, this.stage.height);
      ctx.restore();
    }
  }
}
