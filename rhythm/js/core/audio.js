/* 音频：原创合成曲 + 合成音效 + 音频时钟。
 *
 * 不加载任何外部音乐/音效文件。示例曲在浏览器里用振荡器逐样本合成为
 * AudioBuffer，因此没有版权素材，也不依赖网络音频。
 * 以后接入用户上传音乐时，只需把 meta.audio.kind 改成 "url"，
 * 再用 MusicPlayer 的同一套时间接口。
 */

const TAU = Math.PI * 2;
const cache = new WeakMap();

export function createAudioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error("当前浏览器不支持 WebAudio");
  return new AC();
}

function noteNumber(name) {
  const m = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!m) throw new Error("无效音名：" + name);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
  const midi = 12 * (Number(m[3]) + 1) + base + (m[2] ? 1 : 0);
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const CHORDS = [
  { bass: "A2", tones: ["A3", "C4", "E4"] },
  { bass: "F2", tones: ["F3", "A3", "C4"] },
  { bass: "C3", tones: ["C4", "E4", "G4"] },
  { bass: "G2", tones: ["G3", "B3", "D4"] }
];
const LEAD_PATTERN = [0, 1, 2, 1, 2, 0, 2, 1];

function square(phase, duty = .25) {
  return phase % 1 < duty ? 1 : -1;
}
function triangle(phase) {
  return 1 - 4 * Math.abs((phase % 1) - .5);
}
function sine(phase) {
  return Math.sin(TAU * (phase % 1));
}
function saw(phase) {
  return 2 * (phase % 1) - 1;
}

function noiseAt(n, seed) {
  const x = Math.sin(n * 12.9898 + seed * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/**
 * 合成 24 小节、132 BPM 的原创芯片曲。音符和鼓点全部由代码生成。
 * 返回的 AudioBuffer 可直接交给 MusicPlayer。
 */
export function buildSynthTrack(ctx, { bpm = 132, duration = 43.64, seed = 114514 } = {}) {
  const sr = ctx.sampleRate;
  const length = Math.max(1, Math.round(duration * sr));
  const buffer = ctx.createBuffer(2, length, sr);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = Math.max(1, Math.floor(duration / bar + 1e-6));

  const add = (start, dur, freq, wave, amp, pan = 0, attack = .005, release = .06, decay = 0) => {
    const from = Math.max(0, Math.floor(start * sr));
    const total = Math.max(1, Math.floor(dur * sr));
    const lg = Math.cos((pan + 1) * Math.PI / 4);
    const rg = Math.sin((pan + 1) * Math.PI / 4);
    const end = Math.min(length, from + total);
    for (let i = from; i < end; i++) {
      const t = (i - from) / sr;
      const remain = dur - t;
      if (remain <= 0) break;
      let env = attack > 0 ? Math.min(1, t / attack) : 1;
      if (release > 0) env *= Math.min(1, remain / release);
      if (decay) env *= Math.exp(-decay * t);
      let v;
      if (wave === "square") v = square(t * freq, .25);
      else if (wave === "triangle") v = triangle(t * freq);
      else if (wave === "sine") v = sine(t * freq);
      else v = saw(t * freq);
      v *= amp * env;
      left[i] += v * lg;
      right[i] += v * rg;
    }
  };

  const kick = (start, amp = .16) => {
    const from = Math.max(0, Math.floor(start * sr));
    const total = Math.min(length - from, Math.floor(.2 * sr));
    let phase = 0;
    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const freq = 44 + 120 * Math.exp(-t * 28);
      phase += TAU * freq / sr;
      const v = Math.sin(phase) * amp * Math.exp(-t * 15);
      left[from + i] += v;
      right[from + i] += v;
    }
  };

  const snare = (start, amp = .075) => {
    const from = Math.max(0, Math.floor(start * sr));
    const total = Math.min(length - from, Math.floor(.12 * sr));
    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 34);
      const v = noiseAt(i + from, seed) * amp * env;
      left[from + i] += v;
      right[from + i] += v * .85;
    }
  };

  const hat = (start, amp = .022) => {
    const from = Math.max(0, Math.floor(start * sr));
    const total = Math.min(length - from, Math.floor(.035 * sr));
    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const v = noiseAt(i + from * 3, seed + 7) * amp * Math.exp(-t * 90);
      left[from + i] += v * .7;
      right[from + i] += v;
    }
  };

  for (let b = 0; b < bars; b++) {
    const chord = CHORDS[b % CHORDS.length];
    const t0 = b * bar;

    // 铺底和弦：三角波，长音。
    for (const name of chord.tones) {
      add(t0, bar * .96, noteNumber(name), "triangle", .018, 0, .12, .25, .18);
    }

    // 低音：每拍一下，八度根音。
    for (let q = 0; q < 4; q++) {
      add(t0 + q * beat, beat * .78, noteNumber(chord.bass), "triangle", .085, 0, .004, .07, .8);
    }

    // 主旋律：八分音符琶音，左右轻微展开。
    for (let e = 0; e < 8; e++) {
      const name = chord.tones[LEAD_PATTERN[e]];
      add(
        t0 + e * beat / 2,
        beat * .42,
        noteNumber(name) * 2,
        "square",
        .035,
        e % 2 ? .18 : -.18,
        .003,
        .045,
        2.2
      );
    }

    // 每两小节加一个高音长音，避免全程太碎。
    if (b % 2 === 1) {
      add(t0 + beat * 2.5, beat * 1.2, noteNumber(chord.tones[2]) * 4, "sine", .035, 0, .02, .18, .7);
    }

    // 前两小节只留铺底和低音，进入时更干净。
    if (b >= 2) {
      kick(t0, .18);
      kick(t0 + beat * 2, .15);
      snare(t0 + beat, .07);
      snare(t0 + beat * 3, .075);
      for (let h = 0; h < 8; h++) hat(t0 + h * beat / 2, h % 2 ? .015 : .025);
      if (b % 4 === 3) {
        for (let s = 0; s < 4; s++) snare(t0 + beat * 3 + s * beat / 4, .045);
      }
    }
  }

  // 尾部轻收，避免最后一个样本造成爆音。
  const fade = Math.min(length, Math.floor(.08 * sr));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    left[i] *= g;
    right[i] *= g;
    left[length - 1 - i] *= g;
    right[length - 1 - i] *= g;
  }

  let peak = 0;
  for (let i = 0; i < length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  if (peak > 0) {
    const gain = Math.min(1, .86 / peak);
    for (let i = 0; i < length; i++) {
      left[i] = Math.max(-1, Math.min(1, left[i] * gain));
      right[i] = Math.max(-1, Math.min(1, right[i] * gain));
    }
  }
  return buffer;
}

/** 同一页面里选曲预览和游戏共用一份合成结果。 */
export function getSynthTrack(ctx, opts = {}) {
  const key = `synth:${opts.bpm || 132}:${opts.duration || 43.64}`;
  let map = cache.get(ctx);
  if (!map) {
    map = new Map();
    cache.set(ctx, map);
  }
  if (!map.has(key)) map.set(key, buildSynthTrack(ctx, opts));
  return map.get(key);
}

export class MusicPlayer {
  constructor(ctx, buffer, volume = .62) {
    this.ctx = ctx;
    this.buffer = buffer;
    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(ctx.destination);
    this.source = null;
    this.playing = false;
    this.offset = 0;
    this.startedAt = 0;
    this.pausedAt = 0;
    this.rate = 1;
  }

  get duration() {
    return this.buffer.duration;
  }

  get time() {
    if (!this.playing) return this.pausedAt;
    // time 始终是“音频缓冲里的秒数”，变速时按 rate 折算真实经过时间。
    const elapsed = (this.ctx.currentTime - this.startedAt) * this.rate;
    return Math.max(0, Math.min(this.duration, elapsed + this.offset));
  }

  /* 练习模式变速：0.5x / 0.75x。BufferSource 变速会同时降低音高。 */
  setRate(rate) {
    const next = Math.max(.25, Math.min(2, Number(rate) || 1));
    if (this.playing) {
      this.offset = this.time;
      this.startedAt = this.ctx.currentTime;
    }
    this.rate = next;
    if (this.source) {
      try { this.source.playbackRate.setValueAtTime(next, this.ctx.currentTime); }
      catch (_) { this.source.playbackRate.value = next; }
    }
    return next;
  }

  stopSource() {
    if (!this.source) return;
    const src = this.source;
    this.source = null;
    src.onended = null;
    try { src.stop(); } catch (_) { /* already stopped */ }
    try { src.disconnect(); } catch (_) { /* disconnected */ }
  }

  play(offset = 0) {
    this.stopSource();
    const start = Math.max(0, Math.min(this.duration, offset));
    this.pausedAt = start;
    this.offset = start;
    if (start >= this.duration - 1e-4) {
      this.playing = false;
      this.pausedAt = this.duration;
      return false;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    src.connect(this.out);
    this.source = src;
    this.startedAt = this.ctx.currentTime;
    this.playing = true;
    src.onended = () => {
      if (this.source !== src) return;
      this.source = null;
      this.playing = false;
      this.pausedAt = this.duration;
    };
    src.start(this.startedAt, start);
    return true;
  }

  pause() {
    if (!this.playing) return;
    this.pausedAt = this.time;
    this.stopSource();
    this.playing = false;
  }

  resume() {
    if (this.playing) return;
    return this.play(this.pausedAt);
  }

  seek(offset) {
    const wasPlaying = this.playing;
    this.stopSource();
    this.playing = false;
    this.pausedAt = Math.max(0, Math.min(this.duration, offset));
    if (wasPlaying) return this.play(this.pausedAt);
    return false;
  }

  stop() {
    this.stopSource();
    this.playing = false;
    this.pausedAt = 0;
  }

  setVolume(v) {
    this.out.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, .015);
  }
}

export class SynthSfx {
  constructor(ctx, volume = .7) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = volume;
    this.master.connect(ctx.destination);
  }

  setVolume(v) {
    this.master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, .015);
  }

  tone(freq, dur, type = "square", amp = .12, delay = 0, slide = 0) {
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + .006);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + .02);
  }

  noise(dur = .12, amp = .08, delay = 0) {
    const length = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / length * 7);
    const src = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    g.gain.value = amp;
    src.buffer = buffer;
    src.connect(g);
    g.connect(this.master);
    src.start(this.ctx.currentTime + delay);
  }

  ding(grade = "good") {
    /* 格挡音随判定变调：PERFECT 是更亮的三连音，BAD 更低更闷。
       仍然是 WebAudio 实时合成，不加载任何音效文件。 */
    if (grade === "perfect") {
      this.tone(1318, .07, "triangle", .14);
      this.tone(1976, .11, "sine", .09, .03);
      this.tone(2637, .09, "sine", .045, .065);
      this.noise(.045, .028);
    } else if (grade === "great") {
      this.tone(1175, .075, "triangle", .14);
      this.tone(1760, .1, "sine", .085, .035);
    } else if (grade === "bad") {
      this.tone(784, .08, "triangle", .11);
      this.tone(1046, .075, "sine", .06, .04);
    } else {
      this.tone(1046, .075, "triangle", .16);
      this.tone(1568, .12, "sine", .1, .035);
      this.tone(2093, .1, "sine", .05, .07);
    }
  }

  hit() {
    this.tone(96, .2, "sawtooth", .16, 0, -45);
    this.noise(.16, .13);
  }

  /* 黄矛专属提示：触发时短促上挑，转完冲锋时更低的起音 + 噪声。
     不采样任何外部音效，全部由振荡器和噪声实时合成。 */
  reversal(phase = "trigger") {
    if (phase === "trigger") {
      this.tone(660, .07, "square", .06);
      this.tone(990, .09, "triangle", .045, .06);
    } else if (phase === "turn") {
      this.tone(440, .18, "sine", .04, 0, 220);
      this.noise(.04, .02);
    } else if (phase === "charge") {
      this.tone(180, .22, "sawtooth", .08, 0, 300);
      this.noise(.08, .045);
    }
  }

  text() {
    this.tone(880, .015, "square", .018);
    this.tone(1320, .02, "triangle", .012, .015);
  }

  warn() {
    this.tone(520, .12, "square", .05);
    this.tone(780, .1, "triangle", .04, .1);
  }

  charge() {
    this.tone(140, .5, "sawtooth", .045, 0, 420);
    this.noise(.18, .025);
  }

  whoosh() {
    this.tone(240, .25, "sawtooth", .04, 0, -160);
    this.noise(.16, .035);
  }

  thunder() {
    this.tone(70, .5, "sawtooth", .08, 0, -30);
    this.noise(.4, .08);
  }

  fx(id) {
    if (id === "ding") this.ding();
    else if (id === "hit") this.hit();
    else if (id === "text") this.text();
    else if (id === "warn") this.warn();
    else if (id === "charge") this.charge();
    else if (id === "whoosh") this.whoosh();
    else if (id === "thunder") this.thunder();
    else if (id === "beam") this.beam();
  }

  beam() {
    this.tone(110, .55, "sawtooth", .07, 0, -40);
    this.tone(330, .4, "square", .035);
    this.noise(.3, .04);
  }

  ui() {
    this.tone(520, .025, "square", .05);
  }

  /* 连击里程碑：三音上挑，和普通格挡音区分开。 */
  combo() {
    [660, 880, 1174].forEach((f, i) => this.tone(f, .1, "triangle", .075, i * .045));
    this.tone(1568, .12, "sine", .04, .12);
  }

  start() {
    this.tone(220, .08, "triangle", .12);
    this.tone(440, .12, "triangle", .08, .06);
  }

  clear() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, .16, "triangle", .09, i * .085));
  }

  fail() {
    this.tone(180, .45, "sawtooth", .1, 0, -120);
    this.noise(.25, .08);
  }
}
