/* 生成 Lv.5–7 三首原创完整曲目的谱面（与 audio.js 里的 neon / drive / storm 三套合成曲配套）。
 * 运行：
 *   node tools/dev/generate_rhythm_tracks.mjs
 * 之后把 rhythm/charts/*.json 与 index.json 一起提交。
 *
 * 约定：N / R / B 的 bar 从 0 开始，beat 从 0 开始（4/4 拍）；
 * 传入的 dir 统一表示“玩家需要把盾举向的方向”（黄矛会自动从反方向出发）。
 */

import fs from "node:fs";
import path from "node:path";
import { assertPlayable } from "../../rhythm/js/core/engine.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "rhythm/charts");
const SOUL = { x: 480, y: 300 };
const SHIELD_RADIUS = 58;
const OPPOSITE = { up: "down", down: "up", left: "right", right: "left" };

const fromOf = (dir) => {
  if (dir === "up") return { x: SOUL.x, y: 40 };
  if (dir === "down") return { x: SOUL.x, y: 560 };
  if (dir === "left") return { x: 60, y: SOUL.y };
  return { x: 900, y: SOUL.y };
};

const BEAM_POS = {
  left: { x: 180, y: SOUL.y, rotation: 0 },
  right: { x: 780, y: SOUL.y, rotation: Math.PI },
  up: { x: SOUL.x, y: 62, rotation: Math.PI / 2 },
  down: { x: SOUL.x, y: 538, rotation: -Math.PI / 2 }
};

const TRACKS = [
  {
    id: "neon-pulse",
    title: "霓虹脉冲",
    style: "neon",
    difficulty: 5,
    bpm: 128,
    bars: 44,
    hp: 80,
    speed: 300,
    transition: .11,
    invincible: 1.1,
    previewStart: 22.5,
    repeat: 8,
    tag: "原创完整曲",
    description: "Lv.5 原创完整曲。F–G–Am–Em 合成器律动，四分音符为主的四向读谱，中段加入黄矛回身，后段用龙骨炮和半拍切分提速。",
    events: (sec) => [
      { t: sec(20), type: "flash", duration: .25, color: "#ff7ad9", alpha: .16 },
      { t: sec(32), type: "flash", duration: .3, color: "#a9fff4", alpha: .18 },
      { t: sec(32), type: "shake", duration: .35, intensity: 5 }
    ]
  },
  {
    id: "headwind-run",
    title: "逆风疾行",
    style: "drive",
    difficulty: 6,
    bpm: 144,
    bars: 60,
    hp: 80,
    speed: 320,
    transition: .1,
    invincible: 1.05,
    previewStart: 40,
    repeat: 10,
    tag: "原创完整曲",
    description: "Lv.6 原创完整曲。Em–C–G–D 疾走鼓点，连续半拍切分、黄矛回身与四门龙骨炮轮转；高潮段副旋律和鼓点一起加速。",
    events: (sec) => [
      { t: sec(20), type: "flash", duration: .25, color: "#ffe27a", alpha: .15 },
      { t: sec(40), type: "flash", duration: .25, color: "#8fe7ff", alpha: .15 },
      { t: sec(44), type: "flash", duration: .3, color: "#ffe27a", alpha: .18 },
      { t: sec(44), type: "shake", duration: .35, intensity: 6 }
    ]
  },
  {
    id: "dragonbone-storm",
    title: "龙骨风暴",
    style: "storm",
    difficulty: 7,
    bpm: 160,
    bars: 72,
    hp: 90,
    speed: 340,
    transition: .1,
    invincible: 1,
    previewStart: 42,
    repeat: 11,
    tag: "原创完整曲",
    description: "Lv.7 原创完整曲。Dm–Bb–Gm–A 高压编排，160 BPM 半拍流、黄矛回身与多门龙骨炮交替登场，是 Lv.10 之前最后一关。",
    events: (sec) => [
      { t: sec(24), type: "flash", duration: .25, color: "#ff8a6a", alpha: .16 },
      { t: sec(48), type: "flash", duration: .25, color: "#a9fff4", alpha: .16 },
      { t: sec(52), type: "flash", duration: .3, color: "#ff8a6a", alpha: .2 },
      { t: sec(52), type: "shake", duration: .4, intensity: 7 }
    ]
  }
];

function compose(cfg) {
  const BEAT = 60 / cfg.bpm;
  const BAR = BEAT * 4;
  const duration = Number((cfg.bars * BAR).toFixed(3));
  const sec = (bar) => Number((bar * BAR).toFixed(3));
  const at = (bar, beat = 0) => (bar * 4 + beat) * BEAT;

  const components = [];
  const attacks = [];
  let spearNo = 0;
  let beamNo = 0;

  const dirSeq = ["up", "right", "down", "left", "up", "left", "down", "right", "down", "left", "up", "right"];
  let dirIdx = 0;
  const nextDir = () => dirSeq[dirIdx++ % dirSeq.length];
  const beamSeq = ["left", "right", "up", "down", "up", "right", "left", "down"];
  let beamIdx = 0;
  const nextBeamDir = () => beamSeq[beamIdx++ % beamSeq.length];

  function addSpear(bar, beat, dir, extra = {}) {
    const hitAt = at(bar, beat);
    const kind = extra.kind || "normal";
    const speed = extra.speed || cfg.speed;
    // 黄矛传入的是“最终冲来的方向”，所以出发点在对侧。
    const originDir = kind === "reversal" ? OPPOSITE[dir] : dir;
    const from = fromOf(originDir);
    const distance = Math.hypot(SOUL.x - from.x, SOUL.y - from.y);
    const revTrigger = extra.triggerDistance ?? 150;
    const revPause = extra.pause ?? .3;
    const revTurn = extra.turnDuration ?? .45;
    const travel = kind === "reversal"
      ? (distance - revTrigger) / speed + revPause + revTurn + (revTrigger - SHIELD_RADIUS) / speed
      : (distance - SHIELD_RADIUS) / speed;
    const start = hitAt - travel;
    if (start < 0.05) throw new Error(`${cfg.id}: 矛开始时间过早 ${start.toFixed(3)}s @bar ${bar} beat ${beat}`);
    const id = `${cfg.id}-s${String(++spearNo).padStart(3, "0")}`;
    const component = {
      id,
      type: "spear",
      kind,
      start: Number(start.toFixed(3)),
      from,
      speed,
      length: kind === "reversal" ? 40 : 34,
      damage: kind === "reversal" ? 6 : 5,
      blockable: true,
      color: kind === "reversal" ? "#ffd447" : "#f5f5f5",
      aim: "soul",
      ...(kind === "reversal" ? {
        triggerDistance: revTrigger,
        pause: revPause,
        turnDuration: revTurn,
        turnDirection: extra.turnDirection ?? 1
      } : {})
    };
    components.push(component);
    attacks.push({ kind: "spear", hit: hitAt, dir, id, source: component });
  }

  function addBeam(bar, beat, dir, extra = {}) {
    const hitAt = at(bar, beat);
    const enter = extra.enterDuration ?? .3;
    const warning = extra.warningDuration ?? .4;
    const charge = extra.chargeDuration ?? .5;
    const start = Math.max(0, hitAt - enter - warning - charge - .02);
    const pos = BEAM_POS[dir];
    const id = `${cfg.id}-b${String(++beamNo).padStart(2, "0")}`;
    const component = {
      id,
      type: "beam",
      x: pos.x,
      y: pos.y,
      rotation: pos.rotation,
      scale: 1,
      start: Number(start.toFixed(3)),
      enterDuration: enter,
      warningDuration: warning,
      chargeDuration: charge,
      fireDuration: extra.fireDuration ?? .45,
      fadeDuration: .3,
      beamWidth: 38,
      beamLength: 1000,
      color: "#8fffe1",
      damage: 6,
      blockable: true,
      aim: "soul"
    };
    components.push(component);
    attacks.push({ kind: "beam", hit: hitAt, dir, id, source: component });
  }

  const N = (bar, beat, dir = nextDir(), extra = {}) => addSpear(bar, beat, dir, extra);
  const R = (bar, beat, dir = nextDir(), extra = {}) => addSpear(bar, beat, dir, { ...extra, kind: "reversal" });
  const B = (bar, beat, dir = nextBeamDir(), extra = {}) => addBeam(bar, beat, dir, extra);
  const barHits = (bar, beats, kind = "normal") => {
    for (const beat of beats) (kind === "reversal" ? R : N)(bar, beat);
  };

  if (cfg.id === "neon-pulse") {
    /* 前奏（2–3 小节）：两根慢拍热身 */
    barHits(2, [2, 3]);
    barHits(3, [2, 3]);

    /* Groove A（4–11）：4 拍/小节与 3 拍/小节交替 */
    for (let b = 4; b < 12; b++) {
      barHits(b, (b - 4) % 2 === 0 ? [0, 1, 2, 3] : [0, 1.5, 3]);
    }

    /* Groove B 前半（12–15）：加入半拍切分 */
    for (let b = 12; b < 16; b++) barHits(b, [0, 1, 1.5, 2.5, 3]);

    /* Groove B 后半（16–19）：黄矛与普通矛 1 拍交替 */
    for (let b = 16; b < 20; b++) {
      N(b, 0); R(b, 1); N(b, 2); R(b, 3);
    }

    /* Break（20–23）：慢拍 + 两门龙骨炮 */
    for (let b = 20; b < 24; b++) barHits(b, [1, 3]);
    B(21, 2, "left");
    B(23, 2, "right");

    /* Groove C（24–31）：两小节一组的流动切分，第 26 / 30 小节插龙骨炮 */
    for (let b = 24; b < 32; b++) {
      const even = (b - 24) % 2 === 0;
      if (b === 26 || b === 30) {
        barHits(b, [0, 1, 3]);
        B(b, 2);
      } else {
        barHits(b, even ? [0, 1, 1.5, 2.5, 3] : [0, .5, 1.5, 2.5, 3.5]);
      }
    }

    /* Climax（32–39）：切分 + 黄矛小节 + 龙骨炮小节 */
    for (let b = 32; b < 40; b++) {
      if (b === 36 || b === 38) {
        barHits(b, [0, 1, 3]);
        B(b, 2);
      } else if (b === 37) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else {
        barHits(b, (b - 32) % 2 === 0 ? [0, 1, 1.5, 2.5, 3] : [0, .5, 1.5, 2.5, 3.5]);
      }
    }

    /* Outro（40–43） */
    for (let b = 40; b < 43; b++) barHits(b, [1, 3]);
    barHits(43, [1]);
  }

  if (cfg.id === "headwind-run") {
    /* 前奏（1–3） */
    barHits(1, [2, 3]);
    barHits(2, [0, 1.5, 2.5, 3]);
    barHits(3, [0, 1, 2, 3]);

    /* Groove A（4–19）：两小节一组 4+3 */
    for (let b = 4; b < 20; b++) {
      barHits(b, (b - 4) % 2 === 0 ? [0, 1, 2, 3] : [0, 1, 2.5]);
    }

    /* Break 1（20–23）：黄矛每小节两根 + 收尾龙骨炮 */
    for (let b = 20; b < 24; b++) {
      R(b, 1); R(b, 3);
    }
    B(23, 0, "left");

    /* Groove B（24–39）：两小节一组 4+4，穿插黄矛小节与龙骨炮小节 */
    for (let b = 24; b < 40; b++) {
      if (b === 26 || b === 32) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else if (b === 28 || b === 30 || b === 34 || b === 38) {
        barHits(b, [0, 1, 3]);
        B(b, 2);
      } else {
        barHits(b, (b - 24) % 2 === 0 ? [0, 1, 1.5, 3] : [0, 1, 2.5, 3.5]);
      }
    }

    /* Break 2（40–43）：半拍重音 + 两门龙骨炮 */
    for (let b = 40; b < 44; b++) {
      if (b === 41 || b === 43) {
        barHits(b, [0.5, 2.5]);
        B(b, 1.5);
      } else {
        barHits(b, [0.5, 2.5]);
      }
    }

    /* Climax（44–55）：两小节一组 5+5，穿插特殊小节 */
    for (let b = 44; b < 56; b++) {
      if (b === 46 || b === 50 || b === 54) {
        barHits(b, [0, 1, 3]);
        B(b, 2);
      } else if (b === 48 || b === 52) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else {
        barHits(b, (b - 44) % 2 === 0 ? [0, 1, 1.5, 2.5, 3.5] : [0, .5, 1.5, 2.5, 3]);
      }
    }

    /* Outro（56–59） */
    for (let b = 56; b < 59; b++) barHits(b, [0, 2]);
    barHits(59, [0]);
  }

  if (cfg.id === "dragonbone-storm") {
    /* 前奏（1–3） */
    barHits(1, [0, 2]);
    barHits(2, [0, 1.5, 2.5]);
    barHits(3, [0, 1, 2, 3]);

    /* Groove A（4–23）：两小节一组 4+4，12/16/20 为黄矛小节 */
    for (let b = 4; b < 24; b++) {
      if (b === 12 || b === 16 || b === 20) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else {
        barHits(b, (b - 4) % 2 === 0 ? [0, 1, 2, 3] : [0, 1, 2.5, 3.5]);
      }
    }

    /* Break 1（24–27）：黄矛节拍 + 两门龙骨炮 */
    for (let b = 24; b < 28; b++) {
      R(b, 0); R(b, 2);
    }
    B(26, 1, "left");
    B(27, 3, "right");

    /* Groove B（28–47）：两小节一组 4+4，穿插黄矛 / 龙骨炮小节 */
    for (let b = 28; b < 48; b++) {
      if (b === 32 || b === 36 || b === 40 || b === 44) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else if (b === 30 || b === 34 || b === 38 || b === 42 || b === 46) {
        barHits(b, [0, 1, 3]);
        B(b, 2);
      } else {
        barHits(b, (b - 28) % 2 === 0 ? [0, 1, 1.5, 2.5] : [0, 1, 2, 3]);
      }
    }

    /* Break 2（48–51） */
    for (let b = 48; b < 52; b++) {
      barHits(b, [0.5, 2.5]);
    }
    B(49, 1.5);
    B(51, 1.5);

    /* Climax（52–67）：两小节一组 5+5，穿插龙骨炮 / 黄矛小节 */
    for (let b = 52; b < 68; b++) {
      if (b === 54 || b === 58 || b === 62 || b === 66) {
        barHits(b, [0, 0.5, 3]);
        B(b, 2);
      } else if (b === 56 || b === 60 || b === 64) {
        N(b, 0); R(b, 1); N(b, 2); R(b, 3);
      } else {
        barHits(b, (b - 52) % 2 === 0 ? [0, 1, 1.5, 2.5, 3.5] : [0, .5, 1.5, 2.5, 3]);
      }
    }

    /* Outro（68–71） */
    for (let b = 68; b < 71; b++) barHits(b, [0, 2]);
    barHits(71, [0]);
  }

  /* ── 节奏冲突检查：不同方向的两次攻击至少相隔 minGap 秒 ── */
  attacks.sort((a, b) => a.hit - b.hit || (a.kind < b.kind ? -1 : 1));
  const minGap = cfg.id === "neon-pulse" ? .23 : cfg.id === "headwind-run" ? .2 : .18;
  for (let i = 0; i < attacks.length; i++) {
    const a = attacks[i];
    if (a.hit < 1 || a.hit > duration - 1) {
      throw new Error(`${cfg.id}: 攻击时间越界 ${a.hit.toFixed(2)}s（${a.id}）`);
    }
    for (let j = i + 1; j < attacks.length; j++) {
      const b = attacks[j];
      const gap = b.hit - a.hit;
      if (gap > .3) break;
      if (gap < minGap - 1e-6 && a.dir !== b.dir) {
        throw new Error(`${cfg.id}: ${a.id}(${a.dir}) 与 ${b.id}(${b.dir}) 间隔 ${gap.toFixed(3)}s < ${minGap}s`);
      }
      if (gap < 0.06 && a.dir !== b.dir) {
        throw new Error(`${cfg.id}: ${a.id}(${a.dir}) 与 ${b.id}(${b.dir}) 几乎同时`);
      }
    }
  }

  const chart = {
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: cfg.id,
      title: cfg.title,
      artist: "ZFSN Synth Lab",
      bpm: cfg.bpm,
      offset: 0,
      duration,
      difficulty: cfg.difficulty,
      description: cfg.description,
      previewStart: cfg.previewStart,
      audio: {
        kind: "synth",
        id: cfg.id,
        style: cfg.style,
        license: "original-synth"
      }
    },
    stage: { width: 960, height: 600, background: "#07070b" },
    components: [
      { id: "battle-frame", type: "frame", x: 160, y: 100, w: 640, h: 400, color: "#f5f5f5", lineWidth: 3 },
      { id: "soul", type: "soul", x: SOUL.x, y: SOUL.y, color: "#5cff8a", hp: cfg.hp, maxHp: cfg.hp, hitRadius: 17 },
      ...components
    ],
    events: cfg.events(sec),
    settings: {
      shield: { radius: SHIELD_RADIUS, widthDeg: 90, transition: cfg.transition },
      invincible: cfg.invincible
    }
  };

  assertPlayable(chart);
  return chart;
}

fs.mkdirSync(OUT, { recursive: true });
for (const cfg of TRACKS) {
  const chart = compose(cfg);
  fs.writeFileSync(path.join(OUT, `${cfg.id}.json`), JSON.stringify(chart, null, 2) + "\n");
  const spears = chart.components.filter((c) => c.type === "spear");
  const rev = spears.filter((c) => c.kind === "reversal").length;
  const beams = chart.components.filter((c) => c.type === "beam").length;
  console.log(
    `${cfg.id}: Lv.${cfg.difficulty} ${cfg.bpm}BPM ${chart.meta.duration}s · `
    + `${spears.length} 矛（${rev} 黄矛）+ ${beams} 光束 · 密度 ${(spears.length + beams) / chart.meta.duration <= 0 ? 0 : ((spears.length + beams) / chart.meta.duration).toFixed(2)}/s`
  );
}