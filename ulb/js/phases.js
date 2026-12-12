/**
 * phases.js — 阶段/剧本推进器
 * 数据里的 script 是一个线性步骤表：
 *   { type:"dialogue", lines:[...] }     文字演出，按键或超时后继续
 *   { type:"wave", name, duration, events } 一波弹幕
 *   { type:"wait", duration }            空拍
 * 攻击本身全部来自 wave.events，本文件不认识任何具体弹幕。
 */

function num(v, fallback) {
  return typeof v === "number" ? v : fallback;
}

export class PhaseRunner {
  constructor(data) {
    this.data = data;
    this.steps = data.script || [];
    this.index = 0;
    this.t = 0;
    this.phase = "idle";
    this.events = [];
    this.eventIndex = 0;
    this.waveTime = 0;
    this.wave = null;
    this.dialogue = null;
    this.dialogueTimer = 0;
    this.done = false;
    this.onWaveStart = null;
    this.onDialogue = null;
    this.onTitle = null;
  }

  start() {
    this.index = -1;
    this.next();
  }

  next() {
    this.index += 1;
    this.t = 0;
    if (this.index >= this.steps.length) {
      this.phase = "done";
      this.done = true;
      this.dialogue = null;
      return;
    }
    const step = this.steps[this.index];
    this.step = step;
    if (step.type === "dialogue") {
      this.phase = "dialogue";
      this.dialogue = { lines: step.lines || [], done: false };
      this.dialogueTimer = 0;
      if (this.onDialogue) this.onDialogue(step);
    } else if (step.type === "wave") {
      this.phase = "wave";
      this.wave = step;
      this.waveTime = 0;
      this.events = this._buildEvents(step.events || []);
      this.eventIndex = 0;
      if (this.onWaveStart) this.onWaveStart(step);
    } else if (step.type === "title") {
      this.phase = "title";
      if (this.onTitle) this.onTitle(step.text || "", step.color);
    } else {
      this.phase = "wait";
    }
  }

  _buildEvents(list) {
    const out = [];
    for (const ev of list) {
      const rep = ev.repeat;
      const times = rep ? Math.max(1, num(rep.times, 1)) : 1;
      const every = rep ? num(rep.every, 1) : 0;
      for (let k = 0; k < times; k++) {
        const at = num(ev.at, 0) + k * every;
        const spawns = ev.spawns || (ev.spawn ? [ev.spawn] : []);
        out.push({ at, spawns });
      }
    }
    out.sort((a, b) => a.at - b.at);
    return out;
  }

  /** 文字打字完成或超时后可跳过 */
  advanceDialogue() {
    if (this.phase !== "dialogue") return;
    this.next();
  }

  update(dt, ctx) {
    this.t += dt;
    if (this.phase === "dialogue") {
      this.dialogueTimer += dt;
      // 自动播放：停留时间 = 基础 1.6s + 每字 0.02s，玩家也可以按键跳过
      const len = (this.dialogue?.lines || []).join("").length;
      if (this.dialogueTimer > 1.6 + len * 0.022) this.next();
    } else if (this.phase === "wave") {
      this.waveTime += dt;
      while (
        this.eventIndex < this.events.length &&
        this.events[this.eventIndex].at <= this.waveTime
      ) {
        const ev = this.events[this.eventIndex];
        for (const spec of ev.spawns) this._fire(spec, ctx);
        this.eventIndex += 1;
      }
      if (this.waveTime >= num(this.wave.duration, 8)) this.next();
    } else if (this.phase === "title") {
      if (this.t >= num(this.step.duration, 1.2)) this.next();
    } else if (this.phase === "wait") {
      if (this.t >= num(this.step.duration, 0.5)) this.next();
    }
  }

  _fire(spec, ctx) {
    const box = ctx.box.cur;
    const resolved = { ...spec };
    if (spec.x === "random") resolved.x = box.x + 20 + Math.random() * (box.w - 40);
    if (spec.y === "random") resolved.y = box.y + 20 + Math.random() * (box.h - 40);
    if (spec.offset === "random") resolved.offset = 0.15 + Math.random() * 0.7;
    ctx.field.spawnSpec(resolved, ctx);
  }

  get waveName() { return this.phase === "wave" ? this.wave?.name || "" : ""; }
  get waveProgress() {
    if (this.phase !== "wave") return 0;
    return Math.min(1, this.waveTime / num(this.wave.duration, 8));
  }
}
