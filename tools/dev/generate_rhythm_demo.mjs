/* 生成 P1 示例谱面。运行：
 *   node tools/dev/generate_rhythm_demo.mjs
 * 之后把 rhythm/charts/*.json 一起提交。
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BPM = 132;
const BEAT = 60 / BPM;
const DURATION = 43.64;
const SPEED = 280;

const soul = { x: 480, y: 300 };

// 固定顺序，保证谱面可复现；随机只用于生成时的轻微位置偏移，
// 生成后 JSON 已经固定，不再依赖运行环境。
let seed = 20261212;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const jitter = () => [-26, 0, 26, 0][Math.floor(rand() * 4)];
const fromOf = (dir) => {
  if (dir === "up") return { x: soul.x + jitter(), y: 40 };
  if (dir === "down") return { x: soul.x + jitter(), y: 560 };
  if (dir === "left") return { x: 60, y: soul.y + jitter() };
  return { x: 900, y: soul.y + jitter() };
};

const pattern = ["up", "right", "down", "left", "up", "left", "down", "right"];
const spears = [];
let n = 0;
for (let beat = 8; beat <= 88; beat += 2) {
  const dir = pattern[n % pattern.length];
  const from = fromOf(dir);
  const hitAt = beat * BEAT;
  const distance = Math.hypot(soul.x - from.x, soul.y - from.y);
  const start = Math.max(0, hitAt - distance / SPEED);
  spears.push({
    id: `spear-${String(n + 1).padStart(2, "0")}`,
    type: "spear",
    kind: "normal",
    start: Number(start.toFixed(3)),
    from,
    speed: SPEED,
    length: 34,
    damage: 5,
    blockable: true,
    color: "#f5f5f5",
    aim: "soul"
  });
  n++;
}

const chart = {
  schema: "zfsn.rhythm.chart",
  version: 1,
  meta: {
    id: "first-beat",
    title: "白框里的第一拍",
    artist: "ZFSN Synth Lab",
    bpm: BPM,
    offset: 0,
    duration: DURATION,
    difficulty: 2,
    description: "四方向护盾入门谱。先听两小节前奏，再把护盾举向矛来的方向。全曲 41 根普通矛，绿色心形不移动。",
    previewStart: 8.2,
    audio: {
      kind: "synth",
      id: "first-beat",
      license: "original-synth"
    }
  },
  stage: {
    width: 960,
    height: 600,
    background: "#07070b"
  },
  components: [
    {
      id: "battle-frame",
      type: "frame",
      x: 160,
      y: 100,
      w: 640,
      h: 400,
      color: "#f5f5f5",
      lineWidth: 3
    },
    {
      id: "soul",
      type: "soul",
      x: soul.x,
      y: soul.y,
      color: "#5cff8a",
      hp: 60,
      maxHp: 60,
      hitRadius: 17
    },
    ...spears
  ],
  events: [],
  settings: {
    shield: {
      radius: 58,
      widthDeg: 90,
      transition: 0.09
    },
    invincible: 1
  }
};

const manifest = {
  version: 1,
  charts: [
    {
      id: chart.meta.id,
      title: chart.meta.title,
      artist: chart.meta.artist,
      bpm: chart.meta.bpm,
      difficulty: chart.meta.difficulty,
      duration: chart.meta.duration,
      description: chart.meta.description,
      file: "first-beat.json",
      previewStart: chart.meta.previewStart
    }
  ]
};

const dir = path.join(ROOT, "rhythm/charts");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "first-beat.json"), JSON.stringify(chart, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`已生成 ${spears.length} 根矛 → rhythm/charts/first-beat.json`);
