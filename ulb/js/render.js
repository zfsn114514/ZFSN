/**
 * render.js — 绘制
 * 只做「把状态画出来」，不改任何游戏状态。所有坐标都是 640×480 逻辑像素。
 */

import { drawBox } from "./box.js";

/**
 * Sans 的四个表情是四张整身图（120×142），全部来自原版示例帧 Example\_0.png 的
 * 同一块像素：只改眼眶里的内容（闭眼 / 死眼 / 燃蓝），身体完全一致。
 *
 * 之前是「整段身体裁片 + 单独的头 2 倍叠上去」，但原帧里人物的头并不是那颗
 * 31×31 头素材的等比放大（头更宽更高），叠上去必然出现两圈下巴：上面一圈来自
 * 素材的头，下面一圈是身体裁片里原本的下巴。整身图没有接缝，也就没有这个问题。
 *   feet 232：帧内人物脚底在 y=231，站姿以 232 为基准
 *   top 为 232-142=90，正好是原帧里头顶那一行
 */
const SANS = { cx: 320, feet: 232, w: 120, h: 142 };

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
    this.reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.tinted = {
      blue: tint(images.bone_v, "#00a2ff"),
      orange: tint(images.bone_v, "#ff8c00"),
    };
    this.tintedH = {
      blue: tint(images.bone_h, "#00a2ff"),
      orange: tint(images.bone_h, "#ff8c00"),
    };
    // 小骨件：骨头/骨墙都是用这一张 10×20 的「两头骨节 + 中间细杆」拼出来的
    if (images.bone_small) {
      this.boneImg = {
        white: images.bone_small,
        blue: tint(images.bone_small, "#00a2ff"),
        orange: tint(images.bone_small, "#ff8c00"),
      };
    }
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
   * Sans：一张整身图，按心情换图
   * mood:
   *   idle   呼吸起伏 + 每 4.2s 眨一次眼（换 sans_blink）
   *   talk   对话中快速点头（原版没有张嘴帧，说话感靠这个）
   *   hurt   受击无敌期内换成无高光的死眼
   *   attack 蓄力时轻微抖 + 右眼燃蓝
   * feetY 可传，用来让 Sans 始终站在战斗框上沿之上
   */
  drawSans(t, mood = "idle", feetY = SANS.feet) {
    const { ctx, img } = this;
    // 原版 Sans 站着不动（只有换表情帧），所以不要任何上下浮动
    const feet = Math.round(feetY);
    const cx = SANS.cx;

    // 表情：受击 → 死眼；出招 → 右眼燃蓝；平时 → 正常脸，每 4.2s 眨 0.12s
    const blink = mood === "idle" && t % 4.2 < 0.12;
    let body = img.sans_idle;
    if (mood === "hurt" && img.sans_hurt) body = img.sans_hurt;
    else if (mood === "attack" && img.sans_glow) body = img.sans_glow;
    else if (blink && img.sans_blink) body = img.sans_blink;
    if (!body) return;

    ctx.drawImage(body, Math.round(cx - SANS.w / 2), Math.round(feet + SANS.h * -1), SANS.w, SANS.h);
  }

  /** 骨头：直接用原版 10×20 骨片（两头骨节、中段细）拉伸成骨形，厚墙则并排多根骨头 */
  _bone(b) {
    const { ctx } = this;
    const color = b.color === "blue" ? "#00a2ff" : b.color === "orange" ? "#ff8c00" : "#ffffff";
    const img = (this.boneImg && this.boneImg[b.color || "white"]) || (this.boneImg && this.boneImg.white);
    const x = Math.round(b.x);
    const y = Math.round(b.y);
    const w = Math.round(b.w);
    const h = Math.round(b.h);
    if (!img) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
      return;
    }
    const vertical = h >= w;
    const thick = vertical ? w : h; // 判定框的厚度（横骨看高度）
    // 骨片的天然宽度是 10，判定只有 6 的话按 10 画（两边各出头 2px），否则骨节被压没了就成柱子
    const band = Math.max(thick, 10);
    const bandOff = (band - thick) / 2;
    // 一根骨片：竖骨正向绘制，横骨旋转 90°（骨节朝向两端，不是一根平头柱子）
    const one = (bx, by, bw, bh) => {
      if (bw <= 0 || bh <= 0) return;
      if (vertical) {
        ctx.drawImage(img, bx, by, bw, bh);
      } else {
        ctx.save();
        ctx.translate(bx + bw / 2, by + bh / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, -bh / 2, -bw / 2, bh, bw);
        ctx.restore();
      }
    };
    // 骨墙：按 10px 一节并排多根骨头紧贴（判定是实心的，画面不留能钻的缝），轮廓是成一排的骨头
    const n = Math.max(1, Math.round(band / 10));
    const stepAll = band / n;
    for (let i = 0; i < n; i++) {
      const off = stepAll * i;
      const size = stepAll;
      if (vertical) one(x - bandOff + off, y, size, h);
      else one(x, y - bandOff + off, w, size);
    }
  }

  /** 冲击波头骨：画在框外，所以不参与裁剪。闭口蓄力 → 开火时张嘴（原版序列 闭口→微张→张开） */
  _beamSkull(b) {
    const { ctx, img } = this;
    // 只用到前 3 帧；第 4 帧（108px 宽）是嘴张到极限的那张，一用就显得张得过大
    const frames = [img.blaster_0, img.blaster_1, img.blaster_2].filter(Boolean);
    const closed = frames[0] || img.blaster;
    if (!closed) return;
    const H = 114; // 统一身高，张合只动下巴，整只炮不会一开火就“长大”
    const put = (f, alpha, shakeX = 0) => {
      const s = H / f.height;
      const w = f.width * s;
      ctx.globalAlpha = alpha;
      ctx.drawImage(f, -w / 2 + shakeX, -H / 2, w, H);
    };
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    if (b.t < b.warn) {
      // 蓄力：闭着嘴慢慢亮起来并轻微抖动；减少动效时去掉抖动
      const k = Math.max(0, Math.min(1, b.t / b.warn));
      const shakeX = this.reduceMotion ? 0 : (Math.random() - 0.5) * (1 - k) * 3;
      put(closed, 0.6 + k * 0.4, shakeX);
    } else {
      // 开火：0.05s 后才张嘴，0.12s 到微张，之后保持张开的那一帧
      const ft = b.t - b.warn;
      const idx = ft < 0.05 ? 0 : ft < 0.12 ? 1 : Math.min(2, frames.length - 1);
      put(frames[idx] || closed, 1);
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
