/* 渲染：纯绘制，不改游戏状态。所有坐标按 960×540 设计分辨率写，缩放由外层 transform 负责。 */

import { TAU, DEG } from "./collision.js";

const W = 960, H = 540;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.scale = 1;
    this.reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.resize();
    addEventListener("resize", () => this.resize());
    addEventListener("orientationchange", () => setTimeout(() => this.resize(), 120));
    addEventListener("load", () => this.resize());
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || W));
    const h = Math.max(160, Math.round(rect.height || (w * 9) / 16));
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    // 等比缩放并居中（letterbox）：任何容器比例下画面都不会被拉伸变形
    this.scale = Math.min(this.canvas.width / W, this.canvas.height / H);
    this.ox = (this.canvas.width - W * this.scale) / 2;
    this.oy = (this.canvas.height - H * this.scale) / 2;
  }

  begin(bg) {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#05060a";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);
    ctx.fillStyle = bg || "#080a12";
    ctx.fillRect(0, 0, W, H);
  }

  /** 战斗框外的静态装饰：网格、扫描线、暗角 */
  frameDecor(tint) {
    const ctx = this.ctx;
    ctx.save();

    ctx.globalAlpha = 0.06;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 48) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y <= H; y += 48) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    ctx.globalAlpha = 0.05;
    ctx.fillStyle = "#ffffff";
    for (let y = 0; y < H; y += 4) ctx.fillRect(0, y, W, 1);

    ctx.globalAlpha = 1;
    const g = ctx.createRadialGradient(W / 2, H / 2, 120, W / 2, H / 2, 620);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  /** #rgb / #rrggbb → rgba()，用于需要透明度的场景 */
  _alpha(hex, a) {
    const h = String(hex || "#ffffff").replace("#", "");
    const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const r = parseInt(n.slice(0, 2), 16) || 0;
    const g = parseInt(n.slice(2, 4), 16) || 0;
    const b = parseInt(n.slice(4, 6), 16) || 0;
    return `rgba(${r},${g},${b},${a})`;
  }

  arenaBox(arena, tint, pulse) {
    const ctx = this.ctx;
    ctx.save();

    // 框内极淡的中心辉光，避免大面积纯黑显得空
    const g = ctx.createRadialGradient(
      arena.x + arena.w / 2, arena.y + arena.h / 2, 30,
      arena.x + arena.w / 2, arena.y + arena.h / 2, arena.w * 0.7
    );
    g.addColorStop(0, this._alpha(tint, 0.07 + pulse * 0.04));
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(arena.x, arena.y, arena.w, arena.h);

    ctx.globalAlpha = 0.16 + pulse * 0.12;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(arena.x + 0.5, arena.y + 0.5, arena.w, arena.h);

    // 四角装饰
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 2.5;
    const L = 22;
    const corners = [
      [arena.x, arena.y, 1, 1],
      [arena.x + arena.w, arena.y, -1, 1],
      [arena.x, arena.y + arena.h, 1, -1],
      [arena.x + arena.w, arena.y + arena.h, -1, -1]
    ];
    for (const [x, y, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x + sx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + sy * L);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Boss 本体：悬浮在战斗框上方 */
  boss(x, y, t, tint, coreColor, hpRatio) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);

    ctx.globalAlpha = 0.35;
    const halo = ctx.createRadialGradient(0, 0, 6, 0, 0, 60);
    halo.addColorStop(0, coreColor);
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(0, 0, 60, 0, TAU); ctx.fill();

    // 外环
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 2; i++) {
      ctx.save();
      ctx.rotate(t * (i ? -0.35 : 0.22));
      ctx.beginPath();
      const r = 28 + i * 9;
      for (let k = 0; k <= 8; k++) {
        const a = (k / 8) * TAU;
        const rr = r + (k % 2 ? 4 : 0);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 核心
    const beat = 1 + Math.sin(t * 3.1) * 0.06;
    ctx.globalAlpha = 1;
    ctx.fillStyle = coreColor;
    ctx.beginPath(); ctx.arc(0, 0, 12.5 * beat, 0, TAU); ctx.fill();

    ctx.globalAlpha = 0.9;
    ctx.fillStyle = "#0a0508";
    ctx.beginPath(); ctx.arc(0, 0, 6.2 * beat, 0, TAU); ctx.fill();

    // 剩余血量（阶段进度）用核心内的细条表示
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, 18.5, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0.02, hpRatio));
    ctx.stroke();
    ctx.restore();
  }

  player(p, arena, cfg) {
    const ctx = this.ctx;

    // 拖影
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < p.trail.length; i++) {
      const t = i / p.trail.length;
      ctx.globalAlpha = 0.05 + t * 0.12;
      ctx.fillStyle = "#7fe0ff";
      ctx.beginPath();
      ctx.arc(p.trail[i].x, p.trail[i].y, 3 + t * 3, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    const blink = p.invuln > 0 && Math.floor(p.invuln * 20) % 2 === 0;
    const hurt = p.hurtFlash > 0;
    ctx.save();
    ctx.globalAlpha = blink ? 0.4 : 1;
    ctx.translate(p.x, p.y);

    // 外光
    ctx.globalAlpha *= 1;
    const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, 16);
    glow.addColorStop(0, hurt ? "rgba(255,95,109,.55)" : "rgba(127,224,255,.5)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0, 0, 16, 0, TAU); ctx.fill();

    // 主体：菱形（和弹幕的圆点/十字区分开）
    ctx.rotate(Math.PI / 4);
    const s = 7.4;
    ctx.beginPath();
    ctx.moveTo(0, -s); ctx.lineTo(s, 0); ctx.lineTo(0, s); ctx.lineTo(-s, 0);
    ctx.closePath();
    ctx.fillStyle = hurt ? "#ff5f6d" : "#eef6ff";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = hurt ? "#ffb4bd" : "#7fe0ff";
    ctx.stroke();

    ctx.rotate(-Math.PI / 4);
    ctx.fillStyle = "#0b0d14";
    ctx.beginPath(); ctx.arc(0, 0, 2.2, 0, TAU); ctx.fill();
    ctx.restore();

    // 冲刺冷却环（冷却中显示进度，就绪时淡淡发亮）
    const dash = cfg.dash;
    const ratio = 1 - Math.max(0, p.dashCd) / dash.cooldown;
    ctx.save();
    ctx.globalAlpha = ratio >= 1 ? 0.5 : 0.3;
    ctx.strokeStyle = ratio >= 1 ? "#7fe0ff" : "#4a5568";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 14, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, ratio));
    ctx.stroke();
    ctx.restore();
  }

  /** 受击/危险时的全屏闪红 */
  flash(alpha, color = "#ff2d4a") {
    if (alpha <= 0 || this.reduceMotion) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = Math.min(0.6, alpha);
    const g = ctx.createRadialGradient(W / 2, H / 2, 200, W / 2, H / 2, 560);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, color);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  debug(state) {
    const ctx = this.ctx;
    const { arena, player, runner, bullets, fps } = state;
    ctx.save();
    ctx.font = "12px ui-monospace, Consolas, monospace";
    ctx.textBaseline = "top";

    ctx.fillStyle = "rgba(0,0,0,0.62)";
    ctx.fillRect(arena.x, arena.y + arena.h + 10, 384, 96);
    ctx.fillStyle = "#00ff88";
    ctx.fillText(`FPS ${fps.toFixed(0)}  bullets ${bullets.count}`, arena.x + 8, arena.y + arena.h + 16);
    ctx.fillText(`phase ${runner.pi + 1}/${runner.phases.length} ${runner.phase.id}`, arena.x + 8, arena.y + arena.h + 32);
    ctx.fillText(`t ${runner.t.toFixed(2)} / ${runner.phase.duration.toFixed(1)}s  left ${runner.timeLeft.toFixed(1)}`, arena.x + 8, arena.y + arena.h + 48);
    ctx.fillText(`hp ${player.hp}  inv ${player.invuln.toFixed(2)}  dash ${Math.max(0, player.dashCd).toFixed(2)}`, arena.x + 8, arena.y + arena.h + 64);

    // 时间轴
    const tx = arena.x + 8, ty = arena.y + arena.h + 84, tw = 368;
    ctx.fillStyle = "#1d2433";
    ctx.fillRect(tx, ty, tw, 6);
    ctx.fillStyle = "#ff5f6d";
    ctx.fillRect(tx, ty, tw * runner.progress, 6);

    // 玩家判定框
    ctx.strokeStyle = "#00ff88";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(player.x, player.y, player.cfg.hitRadius, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
}

export const VIEW = { W, H, DEG };
