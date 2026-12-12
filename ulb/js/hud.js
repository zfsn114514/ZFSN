/**
 * hud.js — 界面层
 * 下部四按钮 FIGHT / ACT / ITEM / MERCY、HP 条、等级、对话框中文字，全部画在 canvas 上，
 * 保持和游戏画面同一坐标系，缩放时一起缩放。
 */

const BTN_W = 110;
const BTN_H = 42;
const BTN_Y = 404;
const BTN_GAP = 32;

export class Hud {
  constructor(images) {
    this.img = images;
    this.buttons = ["fight", "act", "item", "mercy"];
  }

  buttonRect(i) {
    const total = BTN_W * 4 + BTN_GAP * 3;
    const x = (640 - total) / 2 + i * (BTN_W + BTN_GAP);
    return { x, y: BTN_Y, w: BTN_W, h: BTN_H };
  }

  drawButtons(ctx) {
    for (let i = 0; i < 4; i++) {
      const r = this.buttonRect(i);
      ctx.drawImage(this.img["btn_" + this.buttons[i]], Math.round(r.x), Math.round(r.y));
    }
  }

  /** 底部 HP 行：CHARA  LV 19  HP [bar] 92 / 92   KR xx */
  drawStatus(ctx, player) {
    const y = 462;
    ctx.save();
    ctx.font = "16px 'Courier New', monospace";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#fff";
    ctx.textAlign = "left";
    ctx.fillText("CHARA", 52, y);
    ctx.fillText("LV 19", 150, y);
    ctx.fillText("HP", 246, y);

    // 血条底板
    const barX = 282, barY = y - 8, barW = 101, barH = 17;
    ctx.drawImage(this.img.hpbar, barX, barY);
    // 血量填充（黄条，和原版 CHARA 一致）
    const hp = Math.ceil(player.hp);
    const ratio = Math.max(0, player.hp / player.maxHp);
    const fillW = Math.max(0, (barW - 4) * ratio);
    ctx.fillStyle = "#ffe100";
    ctx.fillRect(barX + 2, barY + 2, fillW, barH - 4);
    // KR：原版血条在被业报蚕食的那一段是暗红色（不是紫色）
    if (player.karma > 0) {
      const kw = Math.min(fillW, (barW - 4) * (player.karma / player.maxHp));
      ctx.fillStyle = "#d40f0f";
      ctx.fillRect(barX + 2 + fillW - kw, barY + 2, kw, barH - 4);
    }
    // 数字：有 KR 时和原版一样变成红色，并在前面加 KR（KR 67 / 92）
    const hasKr = player.karma > 0;
    ctx.fillStyle = hasKr ? "#ff2b2b" : "#fff";
    if (hasKr) ctx.fillText("KR", 396, y);
    ctx.fillText(`${hp} / ${player.maxHp}`, hasKr ? 434 : 396, y);
    ctx.restore();
  }

  /**
   * 对话框文字：按行输出，带 "* " 前缀；lines 是已经排好版的行数组。
   * 打字机效果通过 visible 字符数控制。
   */
  drawText(ctx, lines, box, visibleChars, fontSize = 20) {
    ctx.save();
    ctx.font = `${fontSize}px 'Courier New', monospace`;
    ctx.textBaseline = "top";
    ctx.fillStyle = "#fff";
    const lineH = fontSize * 1.5;
    const startX = box.cur.x + 22;
    let startY = box.cur.y + box.cur.h / 2 - (lines.length * lineH) / 2 + 2;
    let left = visibleChars;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].slice(0, Math.max(0, left));
      left -= lines[i].length;
      ctx.fillText(text, startX, startY + i * lineH);
      if (left <= 0) break;
    }
    ctx.restore();
  }

  drawCenterText(ctx, text, y, size = 34, alpha = 1, color = "#fff") {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `700 ${size}px 'Courier New', monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(text, 320, y);
    ctx.restore();
  }

  drawWaveLabel(ctx, name, t, y = 198) {
    if (t > 1.6) return;
    const a = t < 0.25 ? t / 0.25 : t > 1.2 ? (1.6 - t) / 0.4 : 1;
    this.drawCenterText(ctx, name, y, 20, Math.max(0, a) * 0.85, "#cfcfcf");
  }

  /** 连战进度角标：左上角小字，常规单阶段模式不画 */
  drawRunTag(ctx, text) {
    ctx.save();
    ctx.font = "13px 'Courier New', monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(255,225,0,.72)";
    ctx.fillText(text, 18, 16);
    ctx.restore();
  }
}
