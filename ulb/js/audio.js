/**
 * audio.js — 音乐 + 音效
 * 音乐走 <audio>（intro 播完接 loop，都是原版 OGG），音效走 WebAudio 解码后播放，
 * 这样连续受击时可以叠多份。静音状态存 localStorage。
 */

const MUTE_KEY = "ulb.muted.v1";

export class AudioKit {
  constructor() {
    this.muted = localStorage.getItem(MUTE_KEY) === "1";
    this.ctx = null;
    this.buffers = {};
    this.music = null;
    this.musicLoop = null;
    this.playing = false;
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
    return this.ctx;
  }

  async loadSfx(map) {
    const ctx = this._ensureCtx();
    await Promise.all(
      Object.entries(map).map(async ([key, url]) => {
        try {
          const buf = await fetch(url).then((r) => r.arrayBuffer());
          this.buffers[key] = await ctx.decodeAudioData(buf);
        } catch (err) {
          console.warn("[ulb] 音效载入失败", key, err);
        }
      })
    );
  }

  play(key, { gain = 1, rate = 1 } = {}) {
    if (this.muted) return;
    const buf = this.buffers[key];
    if (!buf) return;
    const ctx = this._ensureCtx();
    const src = ctx.createBufferSource();
    const g = ctx.createGain();
    src.buffer = buf;
    src.playbackRate.value = rate;
    g.gain.value = gain;
    src.connect(g).connect(ctx.destination);
    src.start();
  }

  /**
   * intro 播完自动接 loop；浏览器要求用户手势后才能播放，所以由开始按钮触发。
   * loopUrl 与 introUrl 相同（或省略 loop）时当成单曲循环，不再切成两段。
   */
  startMusic(introUrl, loopUrl) {
    this.stopMusic();
    const single = !loopUrl || loopUrl === introUrl;
    const intro = new Audio(introUrl);
    intro.volume = 0.55;
    this.music = intro;
    this.playing = true;
    if (single) {
      intro.loop = true;
      this.musicLoop = null;
      if (!this.muted) intro.play().catch(() => {});
      return;
    }
    const loop = new Audio(loopUrl);
    loop.volume = 0.55;
    loop.loop = true;
    this.musicLoop = loop;
    if (this.muted) return;
    intro.play().catch(() => {});
    intro.addEventListener("ended", () => {
      if (this.playing && !this.muted) loop.play().catch(() => {});
    });
  }

  setMuted(v) {
    this.muted = v;
    localStorage.setItem(MUTE_KEY, v ? "1" : "0");
    if (v) {
      this.music?.pause();
      this.musicLoop?.pause();
    } else if (this.playing) {
      const introDone = !this.music || this.music.ended;
      if (introDone) this.musicLoop?.play().catch(() => {});
      else this.music.play().catch(() => {});
    }
  }

  pauseMusic() {
    this.music?.pause();
    this.musicLoop?.pause();
  }

  resumeMusic() {
    if (this.muted || !this.playing) return;
    if (this.music && !this.music.ended) this.music.play().catch(() => {});
    else this.musicLoop?.play().catch(() => {});
  }

  stopMusic() {
    this.playing = false;
    if (this.music) { this.music.pause(); this.music.currentTime = 0; }
    if (this.musicLoop) { this.musicLoop.pause(); this.musicLoop.currentTime = 0; }
    this.music = null;
    this.musicLoop = null;
  }
}
