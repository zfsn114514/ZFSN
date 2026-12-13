/* 生成 64 秒三段教学谱。运行：
 *   node tools/dev/generate_rhythm_tutorial.mjs
 * 之后把 rhythm/charts/tutorial.json 一起提交。
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BPM = 100;
const BEAT = 60 / BPM;
const DURATION = 64;
const SPEED = 280;
const SOUL = { x: 480, y: 300 };
const SHIELD_RADIUS = 58;

const fromOf = (dir) => {
  if (dir === "up") return { x: SOUL.x, y: 40 };
  if (dir === "down") return { x: SOUL.x, y: 560 };
  if (dir === "left") return { x: 60, y: SOUL.y };
  return { x: 900, y: SOUL.y };
};

const spears = [];
let n = 0;
function addSpear(hitAt, dir, extra = {}) {
  const from = fromOf(dir);
  const distance = Math.hypot(SOUL.x - from.x, SOUL.y - from.y);
  const kind = extra.kind || "normal";
  let travel;
  if (kind === "reversal") {
    const trigger = extra.triggerDistance ?? 150;
    travel = (distance - trigger) / SPEED + (extra.pause ?? .35)
      + (extra.turnDuration ?? .5) + (trigger - SHIELD_RADIUS) / SPEED;
  } else {
    travel = (distance - SHIELD_RADIUS) / SPEED;
  }
  spears.push({
    id: `tutorial-${String(++n).padStart(2, "0")}`,
    type: "spear",
    kind,
    start: Number(Math.max(0, hitAt - travel).toFixed(3)),
    from,
    speed: SPEED,
    length: 34,
    damage: kind === "reversal" ? 6 : 5,
    blockable: true,
    color: kind === "reversal" ? "#ffd447" : "#f5f5f5",
    aim: "soul",
    ...(kind === "reversal" ? {
      triggerDistance: 150,
      pause: .35,
      turnDuration: .5,
      turnDirection: 1
    } : {})
  });
}

/* 第一段：普通矛，每两拍一根，方向按顺序轮换。 */
const normalPattern = ["up", "right", "down", "left", "up", "left", "down", "right", "up"];
normalPattern.forEach((dir, i) => addSpear(10 + i * BEAT * 2, dir));

/* 第二段：黄矛，每四拍一根；它会绕到对侧，玩家要守反方向。 */
["up", "right", "down", "left", "up"].forEach((dir, i) => {
  addSpear(26 + i * BEAT * 4, dir, { kind: "reversal" });
});

/* 第三段：三座龙骨炮，从左、右、上依次发射。 */
const beams = [
  { id: "tutorial-beam-left", x: 200, y: 300, rotation: 0, hitAt: 40 },
  { id: "tutorial-beam-right", x: 760, y: 300, rotation: Math.PI, hitAt: 43 },
  { id: "tutorial-beam-top", x: 480, y: 120, rotation: Math.PI / 2, hitAt: 46 }
].map((b) => ({
  id: b.id,
  type: "beam",
  x: b.x,
  y: b.y,
  rotation: b.rotation,
  scale: 1,
  start: Number((b.hitAt - .35 - .45 - .55 - .04).toFixed(3)),
  enterDuration: .35,
  warningDuration: .45,
  chargeDuration: .55,
  fireDuration: .5,
  fadeDuration: .35,
  beamWidth: 40,
  beamLength: 820,
  color: "#8fffe1",
  damage: 6,
  blockable: true,
  aim: "soul"
}));

/* 第四段：普通矛和黄矛混合，保持每两拍一根。 */
addSpear(56, "up");
addSpear(57.2, "right");
addSpear(58.4, "down");
addSpear(59.6, "left");
addSpear(60.8, "up", { kind: "reversal" });
addSpear(62, "right", { kind: "reversal" });

const texts = [
  {
    id: "tutorial-intro",
    type: "text",
    text: "把护盾转向矛来的方向\n命中前再按一次同方向，可以精准格挡",
    x: 480, y: 150, size: 20, color: "#f5f5f5", align: "center", font: "mc",
    start: .5, end: 8, opacity: 1, rotation: 0
  },
  {
    id: "tutorial-normal",
    type: "text",
    text: "第一段：普通矛\n看边框箭头，提前把盾转过去",
    x: 480, y: 150, size: 18, color: "#f5f5f5", align: "center", font: "mc",
    start: 8, end: 22, opacity: 1, rotation: 0
  },
  {
    id: "tutorial-reversal",
    type: "text",
    text: "第二段：黄矛\n它会绕到心的对侧，等它冲回来再举盾",
    x: 480, y: 150, size: 18, color: "#ffd447", align: "center", font: "mc",
    start: 22, end: 38, opacity: 1, rotation: 0
  },
  {
    id: "tutorial-beam",
    type: "text",
    text: "第三段：龙骨炮\n炮口亮起预警线时，把盾对准炮口",
    x: 480, y: 150, size: 18, color: "#8fffe1", align: "center", font: "mc",
    start: 38, end: 52, opacity: 1, rotation: 0
  },
  {
    id: "tutorial-final",
    type: "text",
    text: "最后一段：混合攻击\n保持节奏，别让白框里的光熄灭",
    x: 480, y: 150, size: 18, color: "#f5f5f5", align: "center", font: "mc",
    start: 52, end: 58, opacity: 1, rotation: 0
  }
];

const chart = {
  schema: "zfsn.rhythm.chart",
  version: 1,
  meta: {
    id: "tutorial",
    title: "护盾入门：三段教学",
    artist: "ZFSN Synth Lab",
    bpm: BPM,
    offset: 0,
    duration: DURATION,
    difficulty: 1,
    description: "从普通矛、黄矛到龙骨炮的三段教学。每段开始前会停一拍说明，适合第一次玩的人。",
    previewStart: 6,
    audio: {
      kind: "synth",
      id: "tutorial",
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
      x: SOUL.x,
      y: SOUL.y,
      color: "#5cff8a",
      hp: 80,
      maxHp: 80,
      hitRadius: 17
    },
    ...texts,
    ...spears,
    ...beams
  ],
  events: [
    { t: 22, type: "flash", duration: .25, color: "#ffd447", alpha: .18 },
    { t: 38, type: "flash", duration: .25, color: "#8fffe1", alpha: .18 },
    { t: 52, type: "flash", duration: .25, color: "#ffffff", alpha: .14 }
  ],
  settings: {
    shield: {
      radius: SHIELD_RADIUS,
      widthDeg: 90,
      transition: .12
    },
    invincible: 1.2
  }
};

const dir = path.join(ROOT, "rhythm/charts");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "tutorial.json"), JSON.stringify(chart, null, 2) + "\n");
console.log(`已生成 ${spears.length} 根矛 + ${beams.length} 门炮 + ${texts.length} 段说明 → rhythm/charts/tutorial.json`);
