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
import { loadJson, deepMerge, expandTemplates } from "./data.js";

const STEP = 1 / 60;
const AUDIO_BASE = "./assets/audio/";

/** 各类攻击音效的默认音量（数据里的 sound 名字对应这里） */
const SFX_GAIN = { blaster: 0.45, knife: 0.35, slam: 0.5 };

const $ = (id) => document.getElementById(id);
const screens = {
  boot: $("scBoot"), title: $("scTitle"), select: $("scSelect"), credits: $("scCredits"), pause: $("scPause"),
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
    this.reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.fps = 60;
    this._acc = 0;
    this._last = 0;
    this._frames = 0;
    this._fpsTimer = 0;
    this.paused = false;
    // 连战状态：{ order:[phaseId...], idx, carryHp }，普通单阶段模式为 null
    this.run = null;
  }

  async boot() {
    try {
      const [images, manifest] = await Promise.all([
        loadImages(),
        fetch("./data/manifest.json", { cache: "no-cache" }).then((r) => {
          if (!r.ok) throw new Error("manifest.json 载入失败: HTTP " + r.status);
          return r.json();
        }),
      ]);
      this.images = images;
      this.manifest = manifest;
      this.renderer = new Renderer(this.canvas, images);
      this.hud = new Hud(images);
      this._wireUi();
      this._buildPhaseList();
      this.state = "title";
      showScreen("title");
      $("creditsBox").textContent = CREDITS_TEXT;
      // 模组：?mod=名字 或 ?mod=路径；页面上的 MOD 栏也能切
      const params = new URLSearchParams(location.search);
      const wantMod = params.get("mod");
      await this._buildModBar();
      if (wantMod) await this.setMod(wantMod, { silent: true });
      // 支持 ?phase=p15 直达某个阶段，方便分享
      const want = params.get("phase");
      if (want) {
        const hit = manifest.phases.find((p) => p.id === want && p.status !== "soon");
        if (hit) setTimeout(() => this.startBattle(hit.id), 60);
      }
      this._raf();
    } catch (err) {
      console.error(err);
      $("errBox").textContent = String(err.message || err);
      showScreen("err");
    }
  }

  /** MOD 栏：列出 data/mods/index.json 里的包，点一下切换（写进 ?mod=，可直接分享） */
  async _buildModBar() {
    const bar = $("modBar");
    if (!bar) return;
    bar.innerHTML = "";
    const tag = document.createElement("span");
    tag.className = "modtag";
    tag.textContent = "MOD";
    bar.appendChild(tag);
    const chip = (text, file) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "modchip";
      b.textContent = text;
      if ((file || null) === (this.mod?.file || null)) b.classList.add("on");
      b.onclick = () => this.setMod(file);
      return b;
    };
    bar.appendChild(chip("默认", null));
    let list = [];
    try {
      list = (await loadJson("./data/mods/index.json")).mods || [];
    } catch (e) {
      console.warn("[ulb] 模组列表载入失败", e);
    }
    for (const m of list) bar.appendChild(chip(m.name || m.file, m.file));
  }

  /** file 为 null 表示回到默认数据；也接受完整路径/URL */
  async setMod(file, { silent = false } = {}) {
    if (!file) {
      this.mod = null;
    } else {
      const url = /^(https?:|\/|\.)/.test(file)
        ? file
        : `./data/mods/${file.endsWith(".json") ? file : file + ".json"}`;
      try {
        const m = await loadJson(url);
        this.mod = { ...m, file: file.endsWith(".json") ? file : file + ".json", url };
      } catch (e) {
        console.error("[ulb] 模组载入失败", e);
        this.mod = null;
        if (!silent) $("errBox").textContent = String(e.message || e) + "（已回到默认数据）";
        if (!silent) {
          showScreen("err");
          setTimeout(() => { if (this.state === "title") showScreen("title"); }, 1600);
        }
      }
    }
    const sp = new URLSearchParams(location.search);
    if (this.mod) sp.set("mod", this.mod.file.replace(/\.json$/, ""));
    else sp.delete("mod");
    const qs = sp.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
    await this._buildModBar();
    console.log("[ulb] 当前模组:", this.mod ? this.mod.name || this.mod.file : "默认");
  }

  /** debug 模式下的热重载：重读模板 + 阶段数据 + 模组，然后从头再开这一段 */
  async reloadPhase() {
    if (this.state !== "battle" || !this.currentPhaseId) return;
    const id = this.currentPhaseId;
    await this.startBattle(id);
    console.log("[ulb] 热重载:", id);
  }

  /** 选阶段列表：数据来自 manifest.json，加一个阶段只要加一行配置 */
  _buildPhaseList() {
    const box = $("phaseList");
    if (!box) return;
    box.innerHTML = "";
    for (const p of this.manifest.phases) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.phase = p.id;
      btn.innerHTML = `<span class="t">${p.label}</span><span class="s">${p.note || ""}</span>`;
      if (p.status === "soon") {
        btn.disabled = true;
      } else {
        btn.onclick = () => { this.run = null; this.startBattle(p.id); };
      }
      box.appendChild(btn);
    }
  }

  _wireUi() {
    $("btnStart").onclick = () => { this.state = "select"; showScreen("select"); };
    $("btnRun").onclick = () => this.startRun();
    $("btnSelectBack").onclick = () => { this.state = "title"; showScreen("title"); };
    $("btnCredits").onclick = () => { this.state = "credits"; showScreen("credits"); };
    $("btnBack").onclick = () => { this.state = "title"; showScreen("title"); };
    $("btnResume").onclick = () => this.togglePause();
    $("btnRetryP").onclick = () => { this.run = null; this.startBattle(); };
    $("btnQuit").onclick = () => { this.run = null; this.stopBattle(); this.state = "title"; showScreen("title"); };
    $("btnRetry").onclick = () => { this.run = null; this.startBattle(); };
    $("btnHome").onclick = () => { this.run = null; this._runToken = (this._runToken || 0) + 1; this.stopBattle(); this.state = "title"; showScreen("title"); };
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
    this.input.on("reload", () => { if (this.debug) this.reloadPhase(); });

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

  /** 连战：把开放的阶段按顺序连着打，血量和状态阶段之间继承 */
  startRun() {
    const order = this.manifest.phases.filter((p) => p.status !== "soon").map((p) => p.id);
    this.run = { order, idx: 0, carryHp: null, startedAt: performance.now() };
    this.startBattle(order[0]);
  }

  async startBattle(phaseId) {
    const id = phaseId || this.currentPhaseId || this.manifest.phases[0].id;
    const entry = this.manifest.phases.find((p) => p.id === id);
    let d;
    try {
      // 每次开战都重新读数据（no-store），debug 下按 R 就是靠这个热重载
      d = await loadJson(`./data/${entry.file}`);
      const tpl = await loadJson("./data/templates.json").then((j) => j.templates || {}).catch((e) => {
        console.warn("[ulb] 模板表载入失败", e);
        return {};
      });
      this.templates = { ...tpl, ...(this.mod?.templates || {}) };
      // 模组先合并补丁，再展开模板：补丁里也能引用模板
      const patch = this.mod?.phases?.[id];
      if (patch) d = deepMerge(d, patch);
      d = expandTemplates(d, this.templates, entry.file);
    } catch (err) {
      console.error(err);
      $("errBox").textContent = String(err.message || err);
      showScreen("err");
      return;
    }
    this.currentPhaseId = id;
    this.phaseEntry = entry;
    showScreen(null);
    this.paused = false;
    this._setTouch(true);
    this.battle = {
      box: new BattleBox(d.box),
      player: new Player(d.player, d.soul || {}),
      field: new BulletField(),
      runner: new PhaseRunner(d),
      time: 0,
      flash: 0,
      hurtText: [],
      dialogueVisible: 0,
      // 伤害模型：{ mode: "frame", dps, karma, karmaMax } 或 { mode: "iframes" }（默认）
      damage: d.damage || { mode: "iframes" },
      dmgText: 0,
      dmgTimer: 0,
    };
    this.battle.box.reset();
    this.battle.player.reset(this.battle.box);
    // 连战：进新阶段时继承上一段剩下的血（每过一段额外补 20% 上限）
    if (this.run && this.run.carryHp != null) {
      this.battle.player.hp = Math.min(this.battle.player.maxHp, this.run.carryHp);
      this.run.carryHp = null;
    }
    this.battle.runner.start();
    this.state = "battle";
    this._last = performance.now();
    this._acc = 0;

    // 音乐：阶段数据里的 music 优先（{intro,loop} 或 {loop}），没写就用默认审判曲
    let bgm = null;
    if (d.music !== false) {
      if (d.music && (d.music.intro || d.music.loop)) {
        bgm = { intro: d.music.intro || d.music.loop, loop: d.music.loop || d.music.intro };
      } else {
        bgm = { intro: "Judgement_Intro.ogg", loop: "Judgemet_Loop.ogg" };
      }
    }
    if (bgm) this.audio.startMusic(AUDIO_BASE + bgm.intro, AUDIO_BASE + bgm.loop);
    if (!Object.keys(this.audio.buffers).length) {
      this.audio.loadSfx({
        hurt: AUDIO_BASE + "sfx_hurt.ogg",
        text: AUDIO_BASE + "sfx_text.ogg",
        heavy: AUDIO_BASE + "snd_heavydamage.ogg",
        blaster: AUDIO_BASE + "sfx_blaster.ogg",
        knife: AUDIO_BASE + "sfx_knife.ogg",
        slam: AUDIO_BASE + "sfx_slam.ogg",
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
    const dmgCfg = b.damage || { mode: "iframes" };
    const soul = b.player.rect;
    let touchDps = 0;
    for (const bullet of b.field.items) {
      if (!bullet.active) continue;
      const rect = bullet.kind === "beam" ? bullet.beamRect : bullet.rect;
      if (!rect) continue;
      if (!hitTest(soul, { ...bullet, rect }, b.player.moving)) continue;
      if (dmgCfg.mode === "frame") {
        // 帧伤害：同时压到几个东西就叠几份 dps，没有无敌时间
        touchDps += bullet.dps ?? dmgCfg.dps ?? 20;
      } else if (b.player.hurt(bullet.damage)) {
        b.flash = 1;
        b.hurtText.push({ x: b.player.x, y: b.player.y - 14, t: 0, v: bullet.damage });
        this.audio.play("hurt", { gain: 0.5 });
        if (b.player.dead) this.endBattle(false);
      }
    }

    if (touchDps > 0) {
      const whole = b.player.contact(touchDps, dt);
      b.flash = Math.max(b.flash, 0.6);
      if (dmgCfg.karma) {
        // karma = 接触时每秒积攒的 KR 点数，脱离后池子按 5/s 消退、期间持续抽血
        b.player.addKarma(dmgCfg.karma * dt, dmgCfg.karmaMax ?? 18);
      }
      // 数字按 0.14s 合并一次，避免每帧蹦一个 "-1" 糊满画面
      b.dmgText = (b.dmgText || 0) + whole;
      b.dmgTimer = (b.dmgTimer || 0) + dt;
      if (b.dmgTimer >= 0.14 && b.dmgText >= 1) {
        b.hurtText.push({ x: b.player.x, y: b.player.y - 14, t: 0, v: b.dmgText });
        b.dmgText = 0;
        b.dmgTimer = 0;
        this.audio.play("hurt", { gain: 0.35 });
      }
    } else {
      b.dmgTimer = 0;
    }
    b.player.tickKarma(dt);
    if (b.player.dead && this.state === "battle") this.endBattle(false);

    // 攻击音效：弹幕从预警进入实体的那一帧播一次；同一帧同一音效只响一次，避免骨墙两头叠音
    const played = new Set();
    for (const it of b.field.items) {
      if (!it.sound || it._snd || !it.active) continue;
      it._snd = true;
      if (played.has(it.sound)) continue;
      played.add(it.sound);
      this.audio.play(it.sound, { gain: SFX_GAIN[it.sound] ?? 0.4 });
    }

    // 打字音：每露出 3 个字响一下，别糊成一片
    const shown = Math.floor(b.dialogueVisible);
    b.dialogueVisible += dt * 62;
    if (b.runner.phase === "dialogue" && Math.floor(b.dialogueVisible) > shown && Math.floor(b.dialogueVisible) % 3 === 0) {
      this.audio.play("text", { gain: 0.16, rate: 1 });
    }
    b.flash = Math.max(0, b.flash - dt * 4);
    for (const h of b.hurtText) h.t += dt;
    b.hurtText = b.hurtText.filter((h) => h.t < 0.8);

    // 通关：最后一段给一次白闪 + 停顿再结算，当成收尾演出
    if (b.runner.done && !this.paused && !b._done) {
      b._done = true;
      if (this.currentPhaseId === "p3") {
        b.flash = 1;
        this.audio.play("heavy", { gain: 0.4 });
        setTimeout(() => { if (this.state === "battle") this.endBattle(true); }, 1200);
      } else {
        this.endBattle(true);
      }
    }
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
    if (!win) this.audio.play("heavy", { gain: 0.7 });
    const label = this.phaseEntry?.label || "PHASE 1";
    const hp = Math.ceil(this.battle?.player.hp ?? 0);
    const maxHp = this.battle?.player?.maxHp ?? 92;
    const spent = this.battle?.time || 0;

    // 连战分支：过了就自动接下一段，血量带过去；倒下就整轮结束
    if (this.run) {
      this.run.time = (this.run.time || 0) + spent;
      const nextId = this.run.order[this.run.idx + 1];
      if (!win) {
        const cleared = this.run.idx;
        this.run = null;
        $("resTitle").textContent = "FULL RUN OVER";
        $("resTitle").style.color = "#ff2b2b";
        $("resText").textContent = `倒在第 ${cleared + 1} 段（${label}）。共坚持 ${this.runTimeText()}`;
        $("btnNext").hidden = true;
        showScreen("result");
        this.lastResult = { win: false, hp, time: spent, runOver: true };
        return;
      }
      if (nextId) {
        const nextEntry = this.manifest.phases.find((p) => p.id === nextId);
        // 补给规则：过一段加 20% 上限，且至少补到 55；上限 92。别让一段打崩直接锁死后面
        const heal = Math.round(maxHp * 0.2);
        const floor = Math.round(maxHp * 0.6);
        const carry = Math.min(maxHp, Math.max(hp + heal, floor));
        const at = this.run.idx + 2;
        this.run.carryHp = carry;
        this.run.idx += 1;
        $("resTitle").textContent = `${label} CLEAR`;
        $("resTitle").style.color = "#ffe100";
        $("resText").textContent =
          `连战 ${at - 1}/${this.run.order.length} · 剩余体力 ${hp}，补给后 ${carry}/${maxHp} 进入 ${nextEntry?.label || nextId}`;
        $("btnNext").hidden = true;
        showScreen("result");
        this.lastResult = { win: true, hp, time: spent };
        // 给一眼喘息，然后自动接下段
        const token = (this._runToken = (this._runToken || 0) + 1);
        setTimeout(() => {
          if (token !== this._runToken || !this.run || this.state !== "result") return;
          this.startBattle(nextId);
        }, 1700);
        return;
      }
      // 全部通关
      const total = this.run.time;
      this.run = null;
      $("resTitle").textContent = "FULL RUN CLEAR";
      $("resTitle").style.color = "#ffe100";
      $("resText").textContent = `四段全部清完，总战斗时间 ${total.toFixed(1)} 秒，剩余体力 ${hp}/${maxHp}。`;
      $("btnNext").hidden = true;
      showScreen("result");
      this.lastResult = { win: true, hp, time: spent, runClear: true, runTime: total };
      return;
    }

    // 最后一段单独收尾：标题换成 THE END，不再走普通的 CLEAR
    const finale = win && this.currentPhaseId === "p3";
    $("resTitle").textContent = finale ? "THE END" : win ? `${label} CLEAR` : "GAME OVER";
    $("resTitle").style.color = win ? "#ffe100" : "#ff2b2b";
    $("resText").textContent = win
      ? (this.phaseEntry?.clearText || "撑过了这一段。")
      : "灵魂破碎了。按 RETRY 立即重来。";
    // 有下一阶段就显示 NEXT
    const phases = this.manifest?.phases || [];
    const idx = phases.findIndex((p) => p.id === this.currentPhaseId);
    const next = phases.slice(idx + 1).find((p) => p.status !== "soon");
    const nextBtn = $("btnNext");
    if (nextBtn) {
      nextBtn.hidden = !(win && next);
      nextBtn.onclick = next ? () => this.startBattle(next.id) : null;
    }
    showScreen("result");
    this.lastResult = { win, hp, time: spent };
  }

  runTimeText() {
    const t = (this.run?.time || 0) + (this.battle?.time || 0);
    return `${t.toFixed(1)} 秒`;
  }

  draw() {
    if (!this.renderer) return;
    const r = this.renderer;
    const b = this.battle;
    r.clear();

    if (!b || this.state === "result") {
      // 标题/结算：只留淡淡的骨影，别把战斗框和按钮透到覆盖层后面
      r.drawSans(performance.now() / 1000);
      return;
    }

    // Sans 站在战斗框上沿之上 14px，框变高时跟着上移，避免被框压住
    const feet = Math.min(232, b.box.cur.y - 14);
    const mood = b.player.invuln > 0 ? "hurt" : b.runner.phase === "wave" ? "attack" : b.runner.phase === "dialogue" ? "talk" : "idle";
    r.drawSans(b.time, mood, feet);

    if (b.runner.phase === "dialogue") {
      r.drawFrame(b.box);
      const lines = b.runner.dialogue?.lines || [];
      this.hud.drawText(r.ctx, lines, b.box, Math.floor(b.dialogueVisible));
    } else {
      r.drawFrame(b.box);
      r.drawBullets(b.field, b.box);
      r.drawSoul(b.player, b.time);
    }

    // 受击红闪：只压暗四周，不动中间和 UI，避免整屏发红看不清；减少动效时跳过
    if (b.flash > 0 && !this.reduceMotion) {
      const ctx = r.ctx;
      ctx.save();
      const g = ctx.createRadialGradient(320, 300, 200, 320, 300, 470);
      g.addColorStop(0, "rgba(255,43,43,0)");
      g.addColorStop(1, `rgba(255,43,43,${(b.flash * 0.5).toFixed(3)})`);
      ctx.fillStyle = g;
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
    this.hud.drawWaveLabel(r.ctx, b.runner.waveName, b.runner.phase === "wave" ? b.runner.waveTime : 9, 40);
    if (this.run) this.hud.drawRunTag(r.ctx, `FULL RUN ${this.run.idx + 1}/${this.run.order.length} · ${this.phaseEntry?.label || ""}`);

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
