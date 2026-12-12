/* Canvas 渲染器：游戏和以后的编辑器预览共用同一套画法。 */

import { clamp, lerp } from "./keyframes.js";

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
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.stage.width * dpr);
    this.canvas.height = Math.round(this.stage.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
  }

  drawBackground() {
    const ctx = this.ctx;
    const { width, height, background } = this.stage;
    ctx.fillStyle = background || "#07070b";
    ctx.fillRect(0, 0, width, height);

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

  drawFrame(engine) {
    const ctx = this.ctx;
    const f = engine.frame;
    const a = engine.alpha;
    const x = lerp(f.px, f.x, a);
    const y = lerp(f.py, f.y, a);
    const w = lerp(f.pw, f.w, a);
    const h = lerp(f.ph, f.h, a);

    ctx.fillStyle = "rgba(2,2,6,.82)";
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);

    ctx.strokeStyle = f.color;
    ctx.lineWidth = f.lineWidth;
    ctx.strokeRect(x + .5, y + .5, w - 1, h - 1);

    // 四个角的短刻度，增强“战斗框”而不是普通矩形的感觉。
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

  drawShield(engine, cx, cy) {
    const ctx = this.ctx;
    const half = engine.shield.width / 2;
    const angle = engine.shield.angle;
    const radius = engine.shield.radius;

    ctx.save();
    ctx.lineCap = "butt";
    ctx.shadowColor = "rgba(110,255,235,.8)";
    ctx.shadowBlur = 16;
    ctx.strokeStyle = "rgba(140,255,235,.22)";
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angle - half, angle + half);
    ctx.stroke();

    ctx.shadowBlur = 8;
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
      ctx.shadowBlur = 8;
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
      const pop = progress < .16 ? 1.1 - (progress / .16) * .1 : 1;
      const rise = 12 + 18 * (1 - (1 - progress) * (1 - progress));
      const alpha = Math.max(0, fade);
      const x = j.x;
      const y = j.y - rise;

      ctx.save();
      ctx.globalAlpha = alpha;

      // 命中点的扩散环：像素风的粗圆弧 + 内环，和护盾的弧线呼应。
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
        ctx.shadowBlur = 5;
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
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(sx, sy, s.orbitRadius, from, from + dir * Math.PI * t, anticlockwise);
      ctx.stroke();
    } else if (s.state === "pause") {
      const pulse = .55 + Math.sin(engine.time * 18) * .2;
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

  drawSpear(s) {
    const ctx = this.ctx;
    // 矛的碰撞仍然用谱面里的 length；这里只放大视觉，让箭头在战斗框里更清楚。
    const visualLength = Math.max(68, s.length * 2);
    const headLength = Math.max(29, visualLength * .42);
    const headHalfWidth = 13.5;
    const tailX = s.x - Math.cos(s.angle) * visualLength;
    const tailY = s.y - Math.sin(s.angle) * visualLength;
    const baseX = s.x - Math.cos(s.angle) * headLength;
    const baseY = s.y - Math.sin(s.angle) * headLength;
    const nx = -Math.sin(s.angle);
    const ny = Math.cos(s.angle);

    ctx.save();
    if (s.kind === "reversal") {
      ctx.shadowColor = s.color;
      ctx.shadowBlur = s.state === "turn" ? 14 : 8;
    }
    ctx.strokeStyle = "rgba(0,0,0,.78)";
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(s.x, s.y);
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
    ctx.moveTo(s.x, s.y);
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

  drawParticles(engine) {
    const ctx = this.ctx;
    for (const p of engine.particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), Math.ceil(p.size), Math.ceil(p.size));
    }
    ctx.globalAlpha = 1;
  }

  draw(engine) {
    const ctx = this.ctx;
    this.drawBackground();
    this.drawFrame(engine);

    const s = engine.soul;
    const a = engine.alpha;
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
    ctx.shadowBlur = 18;
    drawPixelHeart(ctx, sx, sy, s.color, 3, blinking ? .26 : 1);
    ctx.restore();

    for (const spear of engine.spears) {
      this.drawSpear({
        ...spear,
        x: lerp(spear.px, spear.x, a),
        y: lerp(spear.py, spear.y, a)
      });
    }

    this.drawParticles(engine);
    this.drawJudgements(engine);

    if (engine.hitFlash > 0) {
      ctx.fillStyle = `rgba(255,40,70,${engine.hitFlash * .18})`;
      ctx.fillRect(0, 0, this.stage.width, this.stage.height);
    }
  }
}
