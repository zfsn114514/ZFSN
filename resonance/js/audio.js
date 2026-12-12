/* 音效：全部用 WebAudio 现场合成，不加载任何音频文件（静态资源单文件 25MiB 上限，且便于以后替换）。
 * 默认开启，按 M 或点右上角喇叭静音；静音状态存 localStorage。
 */

const KEY = "resonance.muted";

export class Audio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = localStorage.getItem(KEY) === "1";
    this._drone = null;
  }

  /** 必须在用户手势里首次调用（浏览器自动播放策略） */
  ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.5;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  resume() { if (this.ctx && this.ctx.state === "suspended") this.ctx.resume(); }

  setMuted(m) {
    this.muted = m;
    localStorage.setItem(KEY, m ? "1" : "0");
    if (this.master) this.master.gain.value = m ? 0 : 0.5;
    return m;
  }

  toggleMute() { return this.setMuted(!this.muted); }

  _env(node, t0, a, d, peak = 0.3) {
    const g = node.gain;
    g.setValueAtTime(0.0001, t0);
    g.exponentialRampToValueAtTime(peak, t0 + a);
    g.exponentialRampToValueAtTime(0.0001, t0 + a + d);
  }

  /** 通用短音 */
  blip(freq = 440, dur = 0.12, type = "square", vol = 0.05, slide = 0) {
    const ctx = this.ctx; if (!ctx || this.muted) return;
    const t0 = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
    this._env(g, t0, 0.005, dur, vol);
    o.connect(g).connect(this.master);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }

  /** 噪声（用于冲刺/受击/爆发） */
  noise(dur = 0.2, vol = 0.06, hp = 600, lp = 3000) {
    const ctx = this.ctx; if (!ctx || this.muted) return;
    const t0 = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = lp; bp.Q.value = 0.9;
    const hpf = ctx.createBiquadFilter(); hpf.type = "highpass"; hpf.frequency.value = hp;
    const g = ctx.createGain();
    this._env(g, t0, 0.004, dur, vol);
    src.connect(hpf).connect(bp).connect(g).connect(this.master);
    src.start(t0);
  }

  sfx(name) {
    if (!this.ctx || this.muted) return;
    switch (name) {
      case "shoot": this.blip(560 + Math.random() * 120, 0.05, "square", 0.018, -220); break;
      case "hurt": this.blip(180, 0.28, "sawtooth", 0.12, -120); this.noise(0.18, 0.05, 200, 900); break;
      case "dash": this.noise(0.18, 0.07, 900, 2400); this.blip(700, 0.1, "sine", 0.04, 500); break;
      case "phase": this.chord([220, 277, 330], 0.7, 0.05); break;
      case "win": this.chord([392, 494, 587, 784], 1.1, 0.06); break;
      case "lose": this.chord([196, 165, 131], 1.0, 0.07); break;
      case "click": this.blip(880, 0.05, "sine", 0.04); break;
      default: break;
    }
  }

  chord(freqs, dur = 0.6, vol = 0.05) {
    const ctx = this.ctx; if (!ctx || this.muted) return;
    const t0 = ctx.currentTime;
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = i % 2 ? "triangle" : "sine";
      o.frequency.value = f;
      this._env(g, t0, 0.03, dur, vol / Math.max(1, freqs.length * 0.6));
      o.connect(g).connect(this.master);
      o.start(t0 + i * 0.02);
      o.stop(t0 + dur + 0.2);
    });
  }

  /** 战斗底噪：两个失谐的振荡器 + 低通，音量极低 */
  startDrone() {
    const ctx = this.ensure(); if (!ctx || this._drone) return;
    const g = ctx.createGain();
    g.gain.value = 0.028;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 320;
    const a = ctx.createOscillator(); a.type = "sawtooth"; a.frequency.value = 55;
    const b = ctx.createOscillator(); b.type = "sine"; b.frequency.value = 55.7;
    a.connect(lp); b.connect(lp); lp.connect(g).connect(this.master);
    a.start(); b.start();
    this._drone = { g, a, b };
  }

  stopDrone() {
    if (!this._drone) return;
    const { g, a, b } = this._drone;
    try {
      g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
      a.stop(this.ctx.currentTime + 0.6);
      b.stop(this.ctx.currentTime + 0.6);
    } catch (_) { /* 已停止 */ }
    this._drone = null;
  }
}
