/**
 * main.js — 启动与主循环
 * 固定 1/60 秒逻辑步长 + requestAnimationFrame 插值渲染；失焦/切页自动暂停。
 */

import { loadImages } from "./assets.js";
import { Input } from "./input.js";
import { AudioKit } from "./audio.js";
import { BattleBox } from "./box.js";
import { Player } from "./player.js";
import { BulletField } from "./bullets.js";
import { hitTest } from "./collision.js";
import { Renderer } from "./render.js";
import { Hud } from "./hud.js";
import { PhaseRunner } from "./phases.js";

const STEP = 1 / 60;
const AUDIO_BASE = "./assets/audio/";

const $ = (id) => document.getElementById(id);
const screens = {
  title: $("scTitle"), credits: $("scCredits"), pause: $("scPause"),
  result: $("scResult"), err: $("scErr"),
};

function showScreen(name) {
  for (const [k, el] of Object.entries(screens)) {
    if (!el) continue;
    el.classList.toggle("show", k === name);
  }
}

const CREDITS_TEXT = [
  "UNDERTALE LAST BREATH — 原作作者",
  "  ZerJox（程序 / 剧本 / 美术）",
  "  BenLab（全部 OST）",
  "  Mrky · Jedo · OvidiuGaming · Szkraft220 · Pixel-icon15 · Hajjex",
  "  Battle engine: MeaTH / Snesuchka (McatR)",
  "",
  "UNDERTALE 由 Toby Fox 创作。",
  "",
  "本页面是把原作第一阶段移植到浏览器的非官方网页版本：",
  "  引擎 / 移植：ZFSN",
  "  素材来源：原 EXE 解包（CTFAK 2.x）",
  "  仅用于个人站点展示，版权与署名归原作者所有。",
].join("\n");

class Game {
  constructor() {
    this.canvas = $("cv");
    this.images = null;
    this.renderer = null;
    this.hud = null;
    this.input = new Input();
    this.audio = new AudioKit();
    this.state = "boot";
    this.data = null;
    this.battle = null;
    this.debug = new URLSearchParams(location.search).has("debug");
    this.fps = 60;
    this._acc = 0;
    this._last = 0;
    this._frames = 0;
    this._fpsTimer = 0;
    this.paused = false;
  }

  async boot() {
    try {
      const [images, data] = await Promise.all([
        loadImages(),
        fetch("./data/phase1.json", { cache: "no-cache" }).then((r) => {
          if (!r.ok) throw new Error("phase1.json 载入失败: HTTP " + r.status);
          return r.json();
        }),
      ]);
      this.images = images;
      this.data = data;
      this.renderer = new Renderer(this.canvas, images);
      this.hud = new Hud(images);
      this._wireUi();
      this.state = "title";
      showScreen("title");
      $("creditsBox").textContent = CREDITS_TEXT;
      this._raf();
    } catch (err) {
      console.error(err);
      $("errBox").textContent = String(err.message || err);
      showScreen("err");
    }
  }

  _wireUi() {
    $("btnStart").onclick = () => this.startBattle();
    $("btnCredits").onclick = () => { this.state = "credits"; showScreen("credits"); };
    $("btnBack").onclick = () => { this.state = "title"; showScreen("title"); };
    $("btnResume").onclick = () => this.togglePause();
    $("btnRetryP").onclick = () => this.startBattle();
    $("btnQuit").onclick = () => { this.stopBattle(); this.state = "title"; showScreen("title"); };
    $("btnRetry").onclick = () => this.startBattle();
    $("btnHome").onclick = () => { this.stopBattle(); this.state = "title"; showScreen("title"); };
    $("btnPause").onclick = () => this.togglePause();
    $("btnMute").onclick = () => this.toggleMute();
    $("btnFull").onclick = () => {
      const el = document.getElementById("stage");
      if (!document.fullscreenElement) el.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.();
    };

    this.input.on("pause", () => {
      if (this.state === "battle" && this.battle?.runner.phase === "dialogue") {
        this.battle.runner.advanceDialogue();
        return;
      }
      if (this.state === "battle" || this.paused) this.togglePause();
    });
    this.input.on("mute", () => this.toggleMute());
    this.input.on("debug", () => { this.debug = !this.debug; });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.state === "battle" && !this.paused) this.togglePause();
    });
    window.addEventListener("blur", () => {
      if (this.state === "battle" && !this.paused) this.togglePause();
    });
    // 触屏轻点推进对话
    this.canvas.addEventListener("pointerdown", () => {
      if (this.state === "battle" && this.battle?.runner.phase === "dialogue") {
        this.battle.runner.advanceDialogue();
      }
    });
  }

  toggleMute() {
    this.audio.setMuted(!this.audio.muted);
    $("btnMute").textContent = this.audio.muted ? "✕" : "♪";
  }

  togglePause() {
    if (this.state !== "battle") return;
    this.paused = !this.paused;
    if (this.paused) {
      showScreen("pause");
      this.audio.pauseMusic();
    } else {
      showScreen(null);
      this.audio.resumeMusic();
      this._last = performance.now();
      this._acc = 0;
    }
  }

  _setTouch(on) {
    if (!matchMedia("(pointer: coarse)").matches) return;
    document.getElementById("touch")?.classList.toggle("on", on);
  }

  async startBattle() {
    showScreen(null);
    this.paused = false;
    this._setTouch(true);
    const d = this.data;
    this.battle = {
      box: new BattleBox(d.box),
      player: new Player(d.player),
      field: new BulletField(),
      runner: new PhaseRunner(d),
      time: 0,
      flash: 0,
      hurtText: [],
      dialogueVisible: 0,
    };
    this.battle.box.reset();
    this.battle.player.reset(this.battle.box);
    this.battle.runner.start();
    this.state = "battle";
    this._last = performance.now();
    this._acc = 0;

    // 音乐与音效：用户点击后才有播放权限
    this.audio.startMusic(AUDIO_BASE + "Judgement_Intro.ogg", AUDIO_BASE + "Judgemet_Loop.ogg");
    if (!Object.keys(this.audio.buffers).length) {
      this.audio.loadSfx({
        hurt: AUDIO_BASE + "soul_damage_1.wav",
        text: AUDIO_BASE + "snd_txtsans.wav",
        heavy: AUDIO_BASE + "snd_heavydamage.ogg",
      });
    }
    $("btnMute").textContent = this.audio.muted ? "✕" : "♪";
  }

  stopBattle() {
    this.battle = null;
    this.paused = false;
    this._setTouch(false);
    this.audio.stopMusic();
  }

  _raf() {
    const loop = (now) => {
      const dtMs = Math.min(250, now - (this._last || now));
      this._last = now;
      // FPS 统计
      this._frames += 1;
      this._fpsTimer += dtMs;
      if (this._fpsTimer >= 500) {
        this.fps = Math.round((this._frames * 1000) / this._fpsTimer);
        this._frames = 0;
        this._fpsTimer = 0;
      }

      if (this.state === "battle" && !this.paused) {
        this._acc += dtMs / 1000;
        let guard = 0;
        while (this._acc >= STEP && guard < 5) {
          this.step(STEP);
          this._acc -= STEP;
          guard += 1;
        }
        if (guard >= 5) this._acc = 0;
      }
      // 单帧异常不应把整个循环打死：记一次日志，继续跑
      try {
        this.draw();
      } catch (err) {
        if (!this._drawError) {
          this._drawError = true;
          console.error("[ulb] 渲染异常", err);
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  step(dt) {
    const b = this.battle;
    if (!b || this.state !== "battle") return;
    b.time += dt;
    b.box.update(dt);
    const axis = this.input.read();
    b.player.update(dt, axis, b.box);
    const ctx = { box: b.box, field: b.field, soul: b.player };
    b.runner.update(dt, ctx);
    b.field.update(dt, ctx);

    // 碰撞
    const soul = b.player.rect;
    for (const bullet of b.field.items) {
      if (!bullet.active) continue;
      const rect = bullet.kind === "beam" ? bullet.beamRect : bullet.rect;
      if (!rect) continue;
      if (hitTest(soul, { ...bullet, rect }, b.player.moving)) {
        if (b.player.hurt(bullet.damage)) {
          b.flash = 1;
          b.hurtText.push({ x: b.player.x, y: b.player.y - 14, t: 0, v: bullet.damage });
          this.audio.play("hurt", { gain: 0.5 });
          if (b.player.dead) this.endBattle(false);
        }
      }
    }

    b.dialogueVisible += dt * 62;
    b.flash = Math.max(0, b.flash - dt * 4);
    for (const h of b.hurtText) h.t += dt;
    b.hurtText = b.hurtText.filter((h) => h.t < 0.8);

    if (b.runner.done && !this.paused) this.endBattle(true);
  }

  /** 测试钩子：把剧本推到结尾，用来验证胜利/失败分支 */
  skipToEnd() {
    const b = this.battle;
    if (!b) return;
    b.runner.index = b.runner.steps.length - 1;
    b.runner.next();
  }

  endBattle(win) {
    this.state = "result";
    this._setTouch(false);
    this.audio.stopMusic();
    $("resTitle").textContent = win ? "PHASE 1 CLEAR" : "GAME OVER";
    $("resTitle").style.color = win ? "#ffe100" : "#ff2b2b";
    $("resText").textContent = win
      ? "撑过了第一阶段。后面还有 Phase 1.5 / 2 / 3，正在移植。"
      : "灵魂破碎了。按 RETRY 立即重来。";
    showScreen("result");
    this.lastResult = { win, hp: this.battle?.player.hp, time: this.battle?.time };
  }

  draw() {
    if (!this.renderer) return;
    const r = this.renderer;
    const b = this.battle;
    r.clear();

    if (!b) {
      // 标题背景：淡淡的骨影
      r.drawSans(performance.now() / 1000);
      return;
    }

    r.drawSans(b.time, b.runner.phase === "wave" ? "attack" : "idle");

    if (b.runner.phase === "dialogue") {
      r.drawFrame(b.box);
      const lines = b.runner.dialogue?.lines || [];
      this.hud.drawText(r.ctx, lines, b.box, Math.floor(b.dialogueVisible));
    } else {
      r.drawFrame(b.box);
      r.drawBullets(b.field, b.box);
      r.drawSoul(b.player, b.time);
    }

    // 受击红闪
    if (b.flash > 0) {
      const ctx = r.ctx;
      ctx.save();
      ctx.globalAlpha = b.flash * 0.35;
      ctx.fillStyle = "#ff2b2b";
      ctx.fillRect(0, 0, 640, 480);
      ctx.restore();
    }

    // 伤害数字
    r.ctx.save();
    r.ctx.font = "16px 'Courier New', monospace";
    r.ctx.textAlign = "center";
    for (const h of b.hurtText) {
      r.ctx.globalAlpha = 1 - h.t / 0.8;
      r.ctx.fillStyle = "#ff6b6b";
      r.ctx.fillText("-" + h.v, h.x, h.y - h.t * 30);
    }
    r.ctx.restore();

    this.hud.drawButtons(r.ctx);
    this.hud.drawStatus(r.ctx, b.player);
    this.hud.drawWaveLabel(r.ctx, b.runner.waveName, b.runner.phase === "wave" ? b.runner.waveTime : 9);

    if (this.debug) this.drawDebug(b);
  }

  drawDebug(b) {
    const r = this.renderer;
    r.drawDebug(null, {
      soulRect: b.player.rect,
      bullets: b.field.items,
    });
    const ctx = r.ctx;
    ctx.save();
    ctx.font = "12px 'Courier New', monospace";
    ctx.fillStyle = "#00ff88";
    ctx.textAlign = "left";
    const lines = [
      `FPS ${this.fps}`,
      `bullets ${b.field.count}`,
      `phase ${b.runner.phase} #${b.runner.index}`,
      `wave ${b.runner.waveTime.toFixed(2)}s / ${b.runner.wave?.duration ?? "-"}s`,
      `hp ${b.player.hp}/${b.player.maxHp} invuln ${b.player.invuln.toFixed(2)}`,
    ];
    lines.forEach((t, i) => ctx.fillText(t, 8, 16 + i * 14));
    // 时间轴
    const w = 220, x = 8, y = 16 + lines.length * 14 + 6;
    ctx.strokeStyle = "#00ff88";
    ctx.strokeRect(x, y, w, 6);
    ctx.fillStyle = "#00ff88";
    ctx.fillRect(x, y, w * b.runner.waveProgress, 6);
    ctx.restore();
  }
}

const game = new Game();
window.__ulb = game;
game.boot();
