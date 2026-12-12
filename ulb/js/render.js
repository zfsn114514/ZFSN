/**
 * render.js — 绘制
 * 只做「把状态画出来」，不改任何游戏状态。所有坐标都是 640×480 逻辑像素。
 */

import { drawBox } from "./box.js";

/**
 * Sans 的拼接方式：直接取原版示例帧（Example\_0.png，640×480）里的整段身体像素，
 * 只有头单独画在上面，这样才能保证领口、手臂、腿的接缝和原版一模一样。
 *   body 裁片 116×102，顶部在 feet-100
 *   head 31×31 素材按 2 倍绘制（62×62），顶部在 feet-152，正好压住领口
 * 早期版本用 1.35 倍的三张散件硬拼，偏移是估的，导致「头悬空 + 领口横条外露」。
 */
const SANS = { cx: 320, feet: 232, scale: 2, bodyTop: -100, headTop: -152 };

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

  /**
   * Sans：整段身体 + 单独的头
   * mood:
   *   idle   呼吸起伏 + 每 4.2s 眨一次眼
   *   talk   对话中快速点头（原版没有张嘴帧，说话感靠这个）
   *   hurt   受击无敌期内换「嘴角带血」的头
   *   attack 蓄力时轻微抖
   * feetY 可传，用来让 Sans 始终站在战斗框上沿之上
   */
  drawSans(t, mood = "idle", feetY = SANS.feet) {
    const { ctx, img } = this;
    let bob = 0;
    if (mood === "idle") bob = Math.sin(t * 2.2) * 1.2;
    else if (mood === "talk") bob = Math.sin(t * 14) * 1.6;
    else if (mood === "attack") bob = Math.sin(t * 40) * 0.6;
    const feet = feetY + bob;
    const cx = SANS.cx;

    // 头部表情：受击 → 无高光的死眼；出招 → 右眼燃蓝（原版 A36）；平时 → 正常脸 + 眨眼
    const blink = mood === "idle" && t % 4.2 < 0.12;
    let head = img.sans_head;
    if (mood === "hurt" && img.sans_head_angry) head = img.sans_head_angry;
    else if (mood === "attack" && img.sans_head_glow) head = img.sans_head_glow;
    else if (blink && img.sans_head_blink) head = img.sans_head_blink;

    // 身体是原版 2 倍像素的整段裁片，按原尺寸贴，不再缩放
    const body = img.sans_body;
    if (body) {
      ctx.drawImage(body, Math.round(cx - body.width / 2), Math.round(feet + SANS.bodyTop), body.width, body.height);
    }

    const s = SANS.scale;
    ctx.drawImage(
      head,
      Math.round(cx - (head.width * s) / 2),
      Math.round(feet + SANS.headTop),
      head.width * s,
      head.height * s
    );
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
