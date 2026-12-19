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
  // 异常参数（0、NaN、负值）回退到默认值，避免出现无穷小节或 NaN 采样。
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 132;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 43.64;
  const sr = ctx.sampleRate;
  const length = Math.max(1, Math.round(safeDuration * sr));
  const buffer = ctx.createBuffer(2, length, sr);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const beat = 60 / safeBpm;
  const bar = beat * 4;
  const bars = Math.max(1, Math.floor(safeDuration / bar + 1e-6));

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

/* ── 风格化合成曲（Lv.5–7 完整曲目用）─────────────────────────────
 * 三套和弦进行 / 贝斯律动 / 鼓组与段落编排，仍然全部由代码逐样本合成。
 * 谱面 meta.audio.style 可选 "neon" | "drive" | "storm"；其它值回退默认芯片曲。
 * sections 的 bars 之和必须等于谱面总小节数（duration / bar）。 */
const STYLED_SYNTHS = {
  neon: {
    chords: [
      { bass: "F2", tones: ["A3", "C4", "F4"] },
      { bass: "G2", tones: ["B3", "D4", "G4"] },
      { bass: "A2", tones: ["A3", "C4", "E4"] },
      { bass: "E2", tones: ["G3", "B3", "E4"] }
    ],
    sections: [["intro", 4], ["groove", 16], ["break", 4], ["groove", 8], ["climax", 8], ["outro", 4]],
    leadWave: "square", leadAmp: .028, leadOctave: 2, arpSteps: 8,
    arpPattern: [0, 2, 1, 2, 0, 2, 1, 2],
    hookWave: "triangle", hookAmp: .042,
    hook: [
      [0, 2, 2], [2, 1, 2], [4, 0, 2], [6, 1, 2],
      [8, 2, 2], [10, 1, 2], [12, 0, 2], [14, 1, 2],
      [16, 2, 2], [18, 1, 2], [20, 2, 2], [22, 1, 2],
      [24, 0, 2], [26, 1, 2], [28, 2, 2], [30, 1, 2]
    ],
    bassWave: "triangle", bassAmp: .09,
    bassSteps: [[0, .42, 1], [.5, .42, 2], [1, .42, 1], [1.5, .42, 2], [2, .42, 1], [2.5, .42, 2], [3, .42, 1], [3.5, .42, 2]],
    padWave: "triangle", padAmp: .02,
    drums: {
      intro: { kick: [], snare: [], hat: [1, 3], open: [1, 3] },
      groove: { kick: [0, 1.5, 2], snare: [1, 3], hat: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], open: [1.5, 3.5] },
      break: { kick: [0], snare: [], hat: [1, 3], open: [] },
      climax: { kick: [0, 1.5, 2, 2.75], snare: [1, 3], hat: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], open: [1.5, 3.5] },
      outro: { kick: [0, 2], snare: [], hat: [1, 3], open: [] }
    }
  },
  drive: {
    chords: [
      { bass: "E2", tones: ["G3", "B3", "E4"] },
      { bass: "C2", tones: ["E3", "G3", "C4"] },
      { bass: "G2", tones: ["B3", "D4", "G4"] },
      { bass: "D2", tones: ["F#3", "A3", "D4"] }
    ],
    sections: [["intro", 4], ["groove", 16], ["break", 4], ["groove", 16], ["break", 4], ["climax", 12], ["outro", 4]],
    leadWave: "saw", leadAmp: .022, leadOctave: 2, arpSteps: 8,
    arpPattern: [0, 1, 2, 1, 0, 2, 1, 2],
    hookWave: "square", hookAmp: .036,
    hook: [
      [0, 2, 2], [1, 1, 2], [2, 2, 2], [3, 0, 2], [4, 1, 2], [6, 2, 2],
      [8, 1, 2], [10, 2, 2], [12, 0, 2], [14, 2, 2],
      [16, 1, 2], [17, 2, 2], [18, 1, 2], [20, 2, 2], [22, 1, 2],
      [24, 0, 2], [25, 1, 2], [26, 2, 2], [28, 1, 2], [30, 2, 2]
    ],
    bassWave: "saw", bassAmp: .052,
    bassSteps: [[0, .3, 1], [.5, .3, 1], [1, .3, 2], [1.5, .3, 1], [2, .3, 1], [2.5, .3, 2], [3, .3, 1], [3.5, .3, 2]],
    padWave: "triangle", padAmp: .018,
    drums: {
      intro: { kick: [], snare: [], hat: [0, 1, 2, 3], open: [] },
      groove: { kick: [0, 1, 2, 3], snare: [1, 3], hat: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], open: [.5, 1.5, 2.5, 3.5] },
      break: { kick: [0], snare: [2], hat: [0, 1, 2, 3], open: [1, 3] },
      climax: {
        kick: [0, 1, 2, 3], snare: [1, 3],
        hat: [0, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75],
        open: [.5, 1.5, 2.5, 3.5]
      },
      outro: { kick: [0, 2], snare: [], hat: [0, 1, 2, 3], open: [] }
    }
  },
  storm: {
    chords: [
      { bass: "D2", tones: ["F3", "A3", "D4"] },
      { bass: "A#1", tones: ["D3", "F3", "A#3"] },
      { bass: "G2", tones: ["G3", "A#3", "D4"] },
      { bass: "A1", tones: ["E3", "A3", "C#4"] }
    ],
    sections: [["intro", 4], ["groove", 20], ["break", 4], ["groove", 20], ["break", 4], ["climax", 16], ["outro", 4]],
    leadWave: "square", leadAmp: .026, leadOctave: 2, arpSteps: 16,
    arpPattern: [0, 2, 1, 2, 0, 1, 2, 1, 0, 2, 1, 2, 0, 1, 2, 1],
    hookWave: "square", hookAmp: .03,
    hook: [
      [0, 0, 2], [1, 2, 2], [2, 1, 2], [3, 2, 2], [4, 0, 2], [5, 1, 2], [6, 2, 2],
      [8, 1, 2], [9, 2, 2], [10, 1, 2], [11, 0, 2], [12, 2, 2], [14, 1, 2],
      [16, 0, 2], [17, 2, 2], [18, 1, 2], [19, 2, 2], [20, 0, 2], [22, 1, 2],
      [24, 2, 2], [25, 1, 2], [26, 2, 2], [27, 0, 2], [28, 1, 2], [30, 2, 2]
    ],
    bassWave: "saw", bassAmp: .048,
    bassSteps: [
      [0, .2, 1], [.25, .2, 2], [.5, .2, 1],
      [1, .2, 1], [1.25, .2, 2], [1.5, .2, 1],
      [2, .2, 1], [2.25, .2, 2], [2.5, .2, 1],
      [3, .2, 1], [3.25, .2, 2], [3.5, .2, 1]
    ],
    padWave: "triangle", padAmp: .017,
    drums: {
      intro: { kick: [], snare: [], hat: [.5, 1.5, 2.5, 3.5], open: [] },
      groove: { kick: [0, 1, 2, 3], snare: [1, 3], hat: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], open: [.5, 1.5, 2.5, 3.5] },
      break: { kick: [0, 2], snare: [], hat: [0, 1, 2, 3], open: [1, 3] },
      climax: {
        kick: [0, 1, 1.5, 2, 3, 3.5], snare: [1, 3],
        hat: [0, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75],
        open: [.5, 1.5, 2.5, 3.5]
      },
      outro: { kick: [0, 2], snare: [], hat: [0, 1, 2, 3], open: [] }
    }
  }
};

function buildStyledTrack(ctx, { bpm = 132, duration = 60, style = "neon", seed = 114514 } = {}) {
  const cfg = STYLED_SYNTHS[style] || STYLED_SYNTHS.neon;
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 132;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 60;
  const sr = ctx.sampleRate;
  const length = Math.max(1, Math.round(safeDuration * sr));
  const buffer = ctx.createBuffer(2, length, sr);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const beat = 60 / safeBpm;
  const bar = beat * 4;

  const add = (start, dur, freq, wave, amp, pan = 0, attack = .005, release = .06, decay = 0) => {
    const from = Math.max(0, Math.floor(start * sr));
    if (from >= length) return;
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
    if (from >= length) return;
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
    if (from >= length) return;
    const total = Math.min(length - from, Math.floor(.12 * sr));
    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const v = noiseAt(i + from, seed) * amp * Math.exp(-t * 34);
      left[from + i] += v;
      right[from + i] += v * .85;
    }
  };

  const hat = (start, amp = .022, decay = 90, dur = .035) => {
    const from = Math.max(0, Math.floor(start * sr));
    if (from >= length) return;
    const total = Math.min(length - from, Math.floor(dur * sr));
    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const v = noiseAt(i + from * 3, seed + 7) * amp * Math.exp(-t * decay);
      left[from + i] += v * .7;
      right[from + i] += v;
    }
  };

  const totalBars = Math.round(safeDuration / bar);
  let barIdx = 0;
  for (const [mode, count] of cfg.sections) {
    for (let k = 0; k < count && barIdx < totalBars; k++, barIdx++) {
      const chord = cfg.chords[barIdx % cfg.chords.length];
      const t0 = barIdx * bar;
      const drums = cfg.drums[mode] || cfg.drums.groove;
      const sectionEnd = k === count - 1;
      const toneFreq = (idx, oct) => noteNumber(chord.tones[((idx % 3) + 3) % 3]) * Math.pow(2, oct);

      // 铺底和弦
      const padMul = mode === "break" ? 1.25 : mode === "climax" ? .85 : mode === "outro" ? 1.1 : 1;
      for (const name of chord.tones) {
        add(t0, bar * .98, noteNumber(name), cfg.padWave, cfg.padAmp * padMul, 0, .09, .24, .16);
      }

      // 贝斯：按模式裁剪步进，break 只留根音长音，intro/outro 用四分音符。
      let bassSteps = cfg.bassSteps;
      if (mode === "intro" || mode === "outro") {
        bassSteps = bassSteps.filter((step) => Number.isInteger(step[0]));
      } else if (mode === "break") {
        bassSteps = [cfg.bassSteps[0], cfg.bassSteps.find((s) => s[0] === 2) || cfg.bassSteps[0]];
      }
      const bassMul = mode === "break" ? .72 : mode === "intro" ? .82 : 1;
      for (const [off, durBeats, oct] of bassSteps) {
        add(t0 + off * beat, durBeats * beat * 1.4, noteNumber(chord.bass) * oct, cfg.bassWave,
          cfg.bassAmp * bassMul, 0, .004, .05, 1.6);
      }

      // 琶音主旋律
      const steps = cfg.arpSteps;
      const stepLen = bar / steps;
      let arpMul = 1;
      if (mode === "intro") arpMul = barIdx % 4 >= 2 ? .55 : 0;
      else if (mode === "break") arpMul = .5;
      else if (mode === "outro") arpMul = .68;
      else if (mode === "climax") arpMul = 1.06;
      if (arpMul > 0) {
        const arpWave = mode === "break" ? "sine" : cfg.leadWave;
        const arpOct = mode === "break" ? cfg.leadOctave + 1 : cfg.leadOctave;
        for (let e = 0; e < steps; e++) {
          if (mode === "break" && e % 2 === 1) continue;
          if (mode === "outro" && e % 2 === 1) continue;
          const tone = cfg.arpPattern[(e + (barIdx % 2) * 2) % cfg.arpPattern.length];
          add(
            t0 + e * stepLen,
            stepLen * .6,
            toneFreq(tone, arpOct),
            arpWave,
            cfg.leadAmp * arpMul,
            e % 2 ? .18 : -.18,
            .003,
            .04,
            2.4
          );
        }
      }

      // 高潮段的 4 小节副旋律（8 分音符网格）
      if (mode === "climax") {
        const barPhase = barIdx % 4;
        for (const [step, tone, oct] of cfg.hook) {
          const inBar = step - barPhase * 8;
          if (inBar < 0 || inBar >= 8) continue;
          add(t0 + inBar * (beat / 2), beat * .86, toneFreq(tone, oct), cfg.hookWave,
            cfg.hookAmp, 0, .008, .07, 1.1);
        }
      }

      // 鼓组
      const hatMul = mode === "intro" || mode === "outro" ? .8 : 1;
      for (const b of drums.kick) kick(t0 + b * beat, b % 1 ? .14 : .17);
      for (const b of drums.snare) snare(t0 + b * beat, .07);
      const open = new Set(drums.open || []);
      for (const b of drums.hat) {
        if (open.has(b)) hat(t0 + b * beat, .026 * hatMul, 26, .11);
        else hat(t0 + b * beat, .022 * hatMul);
      }

      // 段落收尾加花：groove/climax 每 8 小节最后一拍滚奏；break 最后一小节后半段渐强。
      if (mode === "break" && sectionEnd) {
        for (let s = 0; s < 8; s++) {
          snare(t0 + beat * (2 + s * .25), .018 + s * .0045);
        }
      } else if ((mode === "groove" || mode === "climax") && barIdx % 8 === 7) {
        for (let s = 0; s < 4; s++) {
          snare(t0 + beat * (3 + s * .25), .05 - s * .007);
        }
      }
    }
  }

  // 首尾轻收，避免爆音。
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
  const style = opts.style && STYLED_SYNTHS[opts.style] ? opts.style : "default";
  // 先把 bpm/duration 归一化，避免 0/NaN/负值产生不同的缓存键或异常谱面。
  const bpm = Number.isFinite(opts.bpm) && opts.bpm > 0 ? opts.bpm : 132;
  const duration = Number.isFinite(opts.duration) && opts.duration > 0
    ? opts.duration : (style === "default" ? 43.64 : 60);
  const key = `synth:${style}:${bpm}:${duration}:${opts.seed ?? ""}`;
  let map = cache.get(ctx);
  if (!map) {
    map = new Map();
    cache.set(ctx, map);
  }
  if (!map.has(key)) {
    const safeOpts = { ...opts, bpm, duration };
    map.set(key, style === "default" ? buildSynthTrack(ctx, safeOpts) : buildStyledTrack(ctx, safeOpts));
  }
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
    this._noiseBuffer = null; // 一段可复用的白噪声缓冲，避免每次噪声音效都重新分配
  }

  setVolume(v) {
    this.master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, .015);
  }

  /* 懒加载一段 0.5s 的单声道白噪声；各个噪声音效从随机起点循环播放，
     衰减包络由 GainNode 实时给出，缓冲本身可被反复复用。 */
  noiseBuffer() {
    if (!this._noiseBuffer) {
      const length = Math.max(1, Math.floor(this.ctx.sampleRate * .5));
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
      this._noiseBuffer = buffer;
    }
    return this._noiseBuffer;
  }

  tone(freq, dur, type = "square", amp = .12, delay = 0, slide = 0) {
    const f = Number.isFinite(freq) && freq > 0 ? freq : 440;
    const d = Number.isFinite(dur) && dur > 0 ? dur : .1;
    const t = this.ctx.currentTime + Math.max(0, Number(delay) || 0);
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, f + slide), t + d);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + .006);
    g.gain.exponentialRampToValueAtTime(.0001, t + d);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + d + .02);
  }

  noise(dur = .12, amp = .08, delay = 0) {
    const d = Number.isFinite(dur) && dur > 0 ? dur : .12;
    const t = this.ctx.currentTime + Math.max(0, Number(delay) || 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer();
    src.loop = true;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(amp, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + d);
    src.connect(g);
    g.connect(this.master);
    src.start(t, Math.random());
    src.stop(t + d + .02);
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
