/* 编辑器音频：解码、合成曲、播放时钟、波形绘制。纯浏览器代码。 */

import { getSynthTrack } from "../core/audio.js";

export function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rest.toFixed(2).padStart(5, "0")}`;
}

export function extractPeaks(buffer, bins = 2400) {
  const data = buffer.getChannelData(0);
  const out = new Float32Array(bins * 2);
  const size = Math.max(1, Math.floor(data.length / bins));
  for (let i = 0; i < bins; i++) {
    let min = 1;
    let max = -1;
    const start = i * size;
    const end = Math.min(data.length, start + size);
    const stride = Math.max(1, Math.floor(size / 24));
    for (let j = start; j < end; j += stride) {
      const v = data[j];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    out[i * 2] = min === 1 ? 0 : min;
    out[i * 2 + 1] = max === -1 ? 0 : max;
  }
  return out;
}

export async function decodeAudioFile(file, ctx) {
  const bytes = await file.arrayBuffer();
  const audioCtx = ctx || new (window.AudioContext || window.webkitAudioContext)();
  return await audioCtx.decodeAudioData(bytes.slice(0));
}

/* 音频时钟：以 AudioContext.currentTime 为唯一时间源。 */
export class AudioTransport {
  constructor(ctx, buffer, { duration = 10, offset = 0 } = {}) {
    this.ctx = ctx;
    this.buffer = buffer;
    this.duration = duration;
    this.offset = offset;
    this.source = null;
    this.playing = false;
    this.baseChart = 0;
    this.startedAt = 0;
    this.pausedAt = 0;
  }

  get time() {
    if (!this.playing) return this.pausedAt;
    const t = this.baseChart + (this.ctx.currentTime - this.startedAt);
    return Math.max(0, Math.min(this.duration, t));
  }

  stopSource() {
    if (!this.source) return;
    const src = this.source;
    this.source = null;
    src.onended = null;
    try { src.stop(); } catch (_) {}
    try { src.disconnect(); } catch (_) {}
  }

  play(from = this.pausedAt) {
    this.stopSource();
    const start = Math.max(0, Math.min(this.duration, from));
    this.pausedAt = start;
    const audioOffset = Math.max(0, this.offset + start);
    if (!this.buffer || audioOffset >= this.buffer.duration) {
      this.playing = false;
      this.pausedAt = this.duration;
      return false;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.ctx.destination);
    this.source = src;
    this.baseChart = start;
    this.startedAt = this.ctx.currentTime;
    this.playing = true;
    src.onended = () => {
      if (this.source !== src) return;
      this.source = null;
      this.playing = false;
      this.pausedAt = this.duration;
    };
    src.start(this.startedAt, audioOffset);
    return true;
  }

  pause() {
    if (!this.playing) return;
    this.pausedAt = this.time;
    this.stopSource();
    this.playing = false;
  }

  seek(t) {
    const next = Math.max(0, Math.min(this.duration, t));
    if (this.playing) this.play(next);
    else this.pausedAt = next;
  }
}

export async function loadSynth(ctx, chart) {
  return getSynthTrack(ctx, {
    bpm: Number(chart.meta.bpm) || 120,
    duration: Number(chart.meta.duration) || 16,
    style: chart.meta.audio?.style
  });
}

export function timeFromX(x, offset = 0, pxPerSecond = 90) {
  return Math.max(0, x / pxPerSecond - offset);
}

export function snapTime(t, bpm = 120, offset = 0, division = 1 / 4) {
  const beat = 60 / Math.max(20, Number(bpm) || 120);
  const grid = beat * division;
  const audioTime = t + offset;
  return Math.max(0, Math.round(audioTime / grid) * grid - offset);
}

export function drawWaveform(canvas, opts = {}) {
  const {
    peaks = null, duration = 16, offset = 0, bpm = 120,
    pxPerSec = 90, waveform = "synth", audioDuration = 0
  } = opts;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#050509";
  ctx.fillRect(0, 0, w, h);

  const beat = 60 / Math.max(20, Number(bpm) || 120);
  const bar = beat * 4;
  const mid = h * .5;

  // BPM 网格：每拍一条，小节头加深。
  const step = pxPerSec < 45 ? bar : beat;
  for (let t = 0; t <= duration + .001; t += step) {
    const x = (t + offset) * pxPerSec;
    if (x < 0 || x > w) continue;
    const isBar = Math.abs((t / bar) - Math.round(t / bar)) < .01;
    ctx.strokeStyle = isBar ? "rgba(255,255,255,.19)" : "rgba(255,255,255,.065)";
    ctx.beginPath();
    ctx.moveTo(x + .5, 0);
    ctx.lineTo(x + .5, h);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(255,255,255,.12)";
  ctx.beginPath();
  ctx.moveTo(0, mid + .5);
  ctx.lineTo(w, mid + .5);
  ctx.stroke();

  if (peaks) {
    const bins = peaks.length / 2;
    const totalAudio = Math.max(.001, Number(audioDuration) || (duration + offset));
    ctx.fillStyle = "rgba(92,255,138,.82)";
    for (let x = 0; x < w; x++) {
      const t = x / pxPerSec - offset;
      if (t < 0 || t > duration) continue;
      const idx = Math.min(bins - 1, Math.max(0, Math.floor(((t + offset) / totalAudio) * bins)));
      const min = peaks[idx * 2];
      const max = peaks[idx * 2 + 1];
      const y1 = mid - max * (h * .42);
      const y2 = mid - min * (h * .42);
      ctx.fillRect(x, Math.min(y1, y2), 1, Math.max(1, Math.abs(y2 - y1)));
    }
  } else {
    // 没有导入音频时画一条低振幅的占位线，提示这里会显示波形。
    ctx.strokeStyle = "rgba(92,255,138,.28)";
    ctx.beginPath();
    for (let x = 0; x < w; x += 3) {
      const t = x / pxPerSec;
      const amp = Math.sin(t * Math.PI * 2 * (bpm / 60)) * 5 + Math.sin(t * 3.7) * 2;
      const y = mid + amp;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.font = "10px monospace";
    ctx.textAlign = "center";
    ctx.fillText(waveform === "synth" ? "内置原创合成曲（无外部采样）" : "导入音乐后显示波形", w / 2, 16);
  }

  ctx.font = "9px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const tick = Math.max(1, Math.ceil(4 / Math.max(.5, pxPerSec / 80)));
  for (let t = 0; t <= duration + .001; t += tick) {
    const x = (t + offset) * pxPerSec;
    if (x < 10 || x > w - 10) continue;
    ctx.fillStyle = "rgba(255,255,255,.4)";
    ctx.fillText(formatTime(t).slice(0, 6), x, 3);
  }
}
