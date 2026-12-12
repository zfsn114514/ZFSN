/* 引擎：固定步长主循环 + 状态机 + 各子系统编排。
 *
 * 时间：逻辑固定 1/60 秒一步；渲染跟随 requestAnimationFrame。
 * 掉帧保护：单帧最多补 6 步（0.1s），避免切回标签页时一次性推完整场。
 */

import { Player } from "./player.js";
import { BulletSystem } from "./bullets.js";
import { PhaseRunner } from "./phases.js";
import { setMaxPhase } from "./storage.js";

const STEP = 1 / 60;
const MAX_STEPS = 6;

export class Engine {
  constructor({ renderer, bundle, hud, audio, input, onPhase, onCue, onWin, onLose }) {
    this.renderer = renderer;
    this.bundle = bundle;
    this.hud = hud;
    this.audio = audio;
    this.input = input;
    this.onPhase = onPhase || (() => {});
    this.onCue = onCue || (() => {});
    this.onWin = onWin || (() => {});
    this.onLose = onLose || (() => {});

    this.arena = bundle.boss.arena;
    this.player = new Player(bundle.boss.player);
    this.bullets = new BulletSystem(this.arena);
    this.runner = new PhaseRunner(bundle.boss, bundle.attacks, bundle.templates);

    this.state = "ready";     // ready | playing | paused | win | lose
    this.debug = false;
    this.fps = 60;
    this.flash = 0;
    this.cueTimer = 0;
    this.acc = 0;
    this.last = 0;
    this._raf = 0;
    this._hudTick = 0;
    this._lastDash = false;
    this._shotSoundAt = 0;

    this.bossPos = { x: this.arena.x + this.arena.w / 2, y: this.arena.y - 42 };

    this.player.reset(this.arena.x + this.arena.w / 2, this.arena.y + this.arena.h * 0.72);
    this.hud.mount(bundle.boss);
    this._loopStart(); // 标题界面也持续出帧，开始按钮点下去没有「第一帧黑屏」
  }

  /* ── 生命周期 ─────────────────────────────────────────── */

  start() {
    this.restart();
    this.audio.startDrone();
  }

  restart() {
    this.player.reset(this.arena.x + this.arena.w / 2, this.arena.y + this.arena.h * 0.72);
    this.bullets.reset(20261212 + Math.floor(Math.random() * 999));
    this.runner.reset();
    this.flash = 0;
    this.acc = 0;
    this.state = "playing";
    this.hud.show(true);
    this._enterPhase(0, true);
    if (!this._raf) this._loopStart();
  }

  togglePause(force) {
    if (this.state === "playing") {
      this.state = "paused";
      this.audio.sfx("click");
    } else if (this.state === "paused" && force !== true) {
      this.state = "playing";
      this.acc = 0;
      this.audio.resume();
    }
    return this.state;
  }

  pauseIfPlaying() {
    if (this.state === "playing") this.state = "paused";
  }

  /* ── 主循环 ───────────────────────────────────────────── */

  _loopStart() {
    this.last = performance.now();
    const tick = (ts) => {
      this._raf = requestAnimationFrame(tick);
      const raw = (ts - this.last) / 1000;
      this.last = ts;
      // FPS 用 0.9 的指数平滑，避免数字乱跳
      if (raw > 0) this.fps = this.fps * 0.9 + (1 / Math.min(raw, 0.5)) * 0.1;

      if (this.state === "playing") {
        this.acc += Math.min(raw, 0.1);
        let steps = 0;
        while (this.acc >= STEP && steps < MAX_STEPS) {
          this._step(STEP);
          this.acc -= STEP;
          steps++;
          if (this.state !== "playing") break;
        }
        if (steps >= MAX_STEPS) this.acc = 0; // 落后太多就丢弃，宁可慢放也不瞬移
      }

      if (this.flash > 0) this.flash = Math.max(0, this.flash - raw * 2.6);
      if (this.cueTimer > 0) {
        this.cueTimer -= raw;
        if (this.cueTimer <= 0) this.onCue(null);
      }

      this._draw(raw);
      this._syncHud(raw);
    };
    this._raf = requestAnimationFrame(tick);
  }

  stopLoop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  /* ── 一步逻辑 ─────────────────────────────────────────── */

  _step(dt) {
    const pl = this.player;
    const wasDashable = pl.canDash;

    pl.update(dt, this.input.dir(), this.arena, this.input.takeDash());

    if (wasDashable && !pl.canDash) {
      this.audio.sfx("dash");
      this.hud.dashReady(false);
    }

    const out = this.runner.update(dt);

    for (const ev of out.fired) {
      const tpl = this.bundle.templates[ev.templateId];
      if (!tpl) continue;
      this.bullets.fire(ev.atk, tpl, this.bossPos);
    }
    if (out.fired.length && performance.now() - this._shotSoundAt > 70) {
      this.audio.sfx("shoot");
      this._shotSoundAt = performance.now();
    }

    const hits = this.bullets.update(dt, pl);
    if (hits) {
      this.flash = 0.9;
      this.audio.sfx("hurt");
      this.hud.toast(`受到 ${hits} 次冲击`, 900);
    }

    if (out.changed) this._enterPhase(this.runner.pi, true);

    if (pl.dead) { this._lose(); return; }
    if (out.won) { this._win(); return; }
  }

  _enterPhase(idx, announce) {
    const ph = this.bundle.boss.phases[idx];
    setMaxPhase(this.bundle.boss.id, idx);
    this.hud.dashReady(this.player.canDash);
    if (announce) {
      this.audio.sfx("phase");
      if (ph.intro && ph.intro.text) {
        this.onCue({ who: ph.intro.who || this.bundle.boss.title, text: ph.intro.text });
        this.cueTimer = ph.intro.duration || 2.4;
      } else {
        this.onCue({ who: this.bundle.boss.title, text: ph.name });
        this.cueTimer = 1.8;
      }
      // 上一阶段的收尾台词：紧接在新阶段提示之前闪一下
      const prev = this.bundle.boss.phases[idx - 1];
      if (prev && prev.outro) this.hud.toast(prev.outro, 2200);
    }
    this.onPhase(ph, idx);
  }

  _win() {
    this.state = "win";
    this.audio.sfx("win");
    const time = this.runner.elapsed;
    this.onWin({ time, bossId: this.bundle.boss.id, boss: this.bundle.boss });
  }

  _lose() {
    this.state = "lose";
    this.audio.sfx("lose");
    this.onLose({ time: this.runner.elapsed, phaseIdx: this.runner.pi, boss: this.bundle.boss });
  }

  /* ── 绘制 / HUD ──────────────────────────────────────── */

  _draw() {
    const r = this.renderer;
    const ph = this.runner.phase;
    const pal = this.bundle.boss.palette || {};
    const p = this.runner.progress;

    r.begin(ph.bg || "#080a12");
    r.frameDecor(ph.tint || pal.core || "#ff5f6d");
    r.arenaBox(this.arena, ph.tint || pal.core || "#ff5f6d", p);
    this.bullets.draw(r.ctx, this.debug);
    r.player(this.player, this.arena, this.bundle.boss.player);
    r.boss(this.bossPos.x, this.bossPos.y, this.runner.elapsed, ph.tint || "#7fe0ff",
      pal.core || "#ff5f6d", this.hpRatio());
    r.flash(this.flash);
    if (this.debug) {
      r.debug({
        arena: this.arena, player: this.player, runner: this.runner,
        bullets: this.bullets, fps: this.fps
      });
    }
  }

  hpRatio() {
    const phases = this.bundle.boss.phases;
    const total = phases.reduce((a, p) => a + p.duration, 0);
    let before = 0;
    for (let i = 0; i < this.runner.pi; i++) before += phases[i].duration;
    return Math.max(0, 1 - (before + this.runner.t) / total);
  }

  _syncHud(raw) {
    this._hudTick += raw;
    if (this._hudTick < 0.08) return;
    this._hudTick = 0;
    this.hud.update({
      hp: this.player.hp,
      maxHp: this.player.maxHp,
      phaseIdx: this.runner.pi,
      phaseName: this.runner.phase.name,
      timeLeft: this.runner.timeLeft
    });
    this.hud.dashReady(this.player.canDash);
  }

  /* ── 热重载 ───────────────────────────────────────────── */

  /** 用新数据替换当前 bundle，并停留在同一阶段同一时刻 */
  reloadBundle(bundle) {
    const pi = Math.min(this.runner.pi, bundle.boss.phases.length - 1);
    const t = this.runner.t;
    this.bundle = bundle;
    this.arena = bundle.boss.arena;
    this.bullets.arena = this.arena;
    this.bossPos = { x: this.arena.x + this.arena.w / 2, y: this.arena.y - 42 };
    this.runner = new PhaseRunner(bundle.boss, bundle.attacks, bundle.templates);
    this.runner.pi = pi;
    this.runner.t = t;
    this.runner._build();
    while (this.runner.ei < this.runner.events.length && this.runner.events[this.runner.ei].t <= t) this.runner.ei++;
    this.bullets.list.length = 0;
    this.hud.mount(bundle.boss);
    this.hud.show(true);
    this._enterPhase(pi, true);
  }
}
