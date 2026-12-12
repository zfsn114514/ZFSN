/**
 * render.js — 绘制
 * 只做「把状态画出来」，不改任何游戏状态。所有坐标都是 640×480 逻辑像素。
 */

import { drawBox } from "./box.js";

const SANS = { cx: 320, feet: 240, scale: 1.35 };

function tint(img, color) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

export class Renderer {
  constructor(canvas, images) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.ctx.imageSmoothingEnabled = false;
    this.img = images;
    this.tinted = {
      blue: tint(images.bone_v, "#00a2ff"),
      orange: tint(images.bone_v, "#ff8c00"),
    };
    this.tintedH = {
      blue: tint(images.bone_h, "#00a2ff"),
      orange: tint(images.bone_h, "#ff8c00"),
    };
    // 灵魂：原素材是白色心，按 CHARA 的红色染色
    this.soulRed = tint(images.soul, "#ff0000");
    this.soulHitRed = tint(images.soul_hit, "#ff0000");
    this.flash = 0; // 全屏白闪（受击）
  }

  clear() {
    const { ctx, cv } = this;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cv.width, cv.height);
  }

  /** Sans：头 / 身 / 腿三张图拼起来，脚底固定在 SANS.feet */
  drawSans(t, mood = "idle") {
    const { ctx, img } = this;
    const s = SANS.scale;
    const bob = mood === "idle" ? Math.sin(t * 2.2) * 1.2 : 0;
    const cx = SANS.cx;
    const feet = SANS.feet + bob;
    const head = img.sans_head, torso = img.sans_torso, legs = img.sans_legs;
    ctx.drawImage(head, Math.round(cx - (head.width * s) / 2), Math.round(feet - 86 * s), head.width * s, head.height * s);
    ctx.drawImage(torso, Math.round(cx - (torso.width * s) / 2), Math.round(feet - 53 * s), torso.width * s, torso.height * s);
    ctx.drawImage(legs, Math.round(cx - (legs.width * s) / 2), Math.round(feet - 22 * s), legs.width * s, legs.height * s);
  }

  /** 骨头：纯白/蓝/橙实心矩形，和原版那种硬边骨刺一致 */
  _bone(b) {
    const { ctx } = this;
    const color = b.color === "blue" ? "#00a2ff" : b.color === "orange" ? "#ff8c00" : "#ffffff";
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h));
  }

  /** 冲击波头骨：画在框外，所以不参与裁剪 */
  _beamSkull(b) {
    const { ctx, img } = this;
    const charging = b.t < b.warn;
    const k = charging ? b.t / b.warn : 1;
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    if (charging) {
      const s = 0.6 + k * 0.5;
      const shake = (1 - k) * 4;
      ctx.globalAlpha = 0.55 + k * 0.45;
      ctx.drawImage(img.blaster, -44 * s + (Math.random() - 0.5) * shake, -57 * s, 88 * s, 114 * s);
    } else {
      ctx.drawImage(img.blaster, -44, -57);
    }
    ctx.restore();
  }

  /** 光柱：只在框内显示 */
  _beamLight(b) {
    const { ctx } = this;
    const firing = b.t >= b.warn && b.t < b.warn + b.fire;
    if (!firing) return;
    const rect = b.beamRect;
    const fade = 1 - Math.max(0, (b.t - b.warn) / b.fire) * 0.25;
    const grd = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
    grd.addColorStop(0, "rgba(255,255,255,.85)");
    grd.addColorStop(0.5, "rgba(255,255,255,1)");
    grd.addColorStop(1, "rgba(255,255,255,.85)");
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.fillStyle = grd;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.35 * fade;
    ctx.fillRect(rect.x - 6, rect.y - 6, rect.w + 12, rect.h + 12);
    ctx.restore();
  }

  /** 刀：警告期画一条闪烁的落点线，落下后画刀身 */
  _knife(b) {
    const { ctx, img } = this;
    if (b.t < b.warn) {
      const blink = Math.floor(b.t * 20) % 2 === 0;
      if (!blink) return;
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = "#fff";
      ctx.fillRect(Math.round(b.x + b.w / 2 - 1), 0, 2, 480);
      ctx.restore();
      return;
    }
    ctx.drawImage(img.knife, Math.round(b.x), Math.round(b.y), b.w, b.h);
  }

  drawBullets(field, box) {
    const { ctx } = this;
    const b0 = box.cur;
    ctx.save();
    ctx.beginPath();
    ctx.rect(b0.x, b0.y, b0.w, b0.h);
    ctx.clip();
    for (const b of field.items) {
      if (b.kind === "beam") this._beamLight(b);
      else if (b.kind === "knife") this._knife(b);
      else this._bone(b);
    }
    ctx.restore();
    // 头骨在框外，单独画一遍
    for (const b of field.items) {
      if (b.kind === "beam") this._beamSkull(b);
    }
  }

  drawSoul(player, t) {
    const { ctx } = this;
    if (player.dead) return;
    // 无敌帧闪烁：每 70ms 反向一次
    const blink = player.invuln > 0 && Math.floor(t * 14) % 2 === 0;
    if (blink) return;
    const sprite = player.invuln > 0 ? this.soulHitRed : this.soulRed;
    if (player.mode === "blue") {
      // 蓝心：侧过来，并随跳跃方向轻微倾斜
      const tilt = Math.max(-0.25, Math.min(0.25, player.vy / 3000));
      ctx.save();
      ctx.translate(player.x, player.y);
      ctx.rotate(-Math.PI / 2 + tilt);
      ctx.drawImage(sprite, -8, -8);
      ctx.restore();
      return;
    }
    ctx.drawImage(sprite, Math.round(player.x - 8), Math.round(player.y - 8));
  }

  drawFrame(box) {
    drawBox(this.ctx, box);
  }

  drawDebug(ctx2, info) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = "#00ff88";
    ctx.lineWidth = 1;
    const r = info.soulRect;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
    ctx.strokeStyle = "rgba(0,255,136,.5)";
    for (const b of info.bullets) {
      const br = b.kind === "beam" ? b.beamRect : b.rect;
      if (!br) continue;
      ctx.strokeRect(br.x + 0.5, br.y + 0.5, br.w, br.h);
    }
    ctx.restore();
    void ctx2;
  }
}
