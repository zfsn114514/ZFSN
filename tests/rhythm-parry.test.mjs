import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  RhythmEngine,
  DIRECTION_ANGLES,
  assertPlayable
} from "../rhythm/js/core/engine.js";

function oneSpearChart() {
  return assertPlayable({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: "parry-test",
      title: "精准格挡测试",
      artist: "test",
      bpm: 120,
      offset: 0,
      duration: 3,
      difficulty: 1,
      audio: { kind: "synth", id: "parry-test" }
    },
    stage: { width: 960, height: 600, background: "#07070b" },
    components: [
      { id: "frame", type: "frame", x: 160, y: 100, w: 640, h: 400, color: "#ffffff", lineWidth: 3 },
      { id: "soul", type: "soul", x: 480, y: 300, color: "#5cff8a", hp: 60, maxHp: 60, hitRadius: 17 },
      {
        id: "spear",
        type: "spear",
        kind: "normal",
        start: .2,
        from: { x: 480, y: 100 },
        speed: 400,
        length: 30,
        damage: 5,
        blockable: true,
        color: "#ffffff",
        aim: "soul"
      }
    ],
    events: [],
    settings: {
      shield: { radius: 58, widthDeg: 90, transition: .01 },
      invincible: 1
    }
  });
}

/* 矛从 (480,100) 到心的距离 200，盾半径 58，速度 400：
   命中时刻 = 0.2 + (200 - 58) / 400 = 0.555s。 */

test("精准格挡：命中前按同方向键，GREAT 基础判定可升为 PERFECT", () => {
  const e = new RhythmEngine(oneSpearChart());
  e.setParryEnabled(true);
  e.setInput({ dir: "up" });
  e.advanceTo(.45);
  e.registerPress("up");
  e.advanceTo(.62);

  assert.equal(e.stats.blocks, 1);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.grades.perfect, 1);
  assert.equal(e.stats.parries, 1);
  assert.equal(e.accuracy(), 1);
});

test("精准格挡：只举着盾不开精准格挡，最高只能拿 GREAT", () => {
  const e = new RhythmEngine(oneSpearChart());
  e.setParryEnabled(true);
  e.setInput({ dir: "up" });
  e.advanceTo(.62);

  assert.equal(e.stats.grades.great, 1);
  assert.equal(e.stats.grades.perfect, 0);
  assert.equal(e.stats.parries, 0);
  assert.equal(e.accuracy(), .75);

  e.advanceTo(3.1);
  assert.equal(e.result.rating, "A");
});

test("精准格挡：按得太早不会升判", () => {
  const e = new RhythmEngine(oneSpearChart());
  e.setParryEnabled(true);
  e.setInput({ dir: "up" });
  e.advanceTo(.2);
  e.registerPress("up");
  e.advanceTo(.62);

  assert.equal(e.stats.grades.great, 1);
  assert.equal(e.stats.parries, 0);
});

test("关闭精准格挡时保持旧行为：方向正确即可 PERFECT", () => {
  const e = new RhythmEngine(oneSpearChart());
  e.setParryEnabled(false);
  e.setInput({ dir: "up" });
  e.advanceTo(.62);

  assert.equal(e.stats.grades.perfect, 1);
  assert.equal(e.stats.parries, 0);
});

test("判定差异会拉开分数，而不是被连击加成淹没", () => {
  const perfect = new RhythmEngine(oneSpearChart());
  perfect.setParryEnabled(true);
  perfect.setInput({ dir: "up" });
  perfect.advanceTo(.45);
  perfect.registerPress("up");
  perfect.advanceTo(.62);

  const great = new RhythmEngine(oneSpearChart());
  great.setParryEnabled(true);
  great.setInput({ dir: "up" });
  great.advanceTo(.62);

  assert.ok(perfect.stats.score > great.stats.score * 1.5,
    `PERFECT ${perfect.stats.score} 应明显高于 GREAT ${great.stats.score}`);
});

test("教学谱面可被引擎接受，并能由自动护盾完整通关", () => {
  const raw = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/tutorial.json", import.meta.url), "utf8"));
  const chart = assertPlayable(raw);
  const e = new RhythmEngine(chart);
  const dirs = ["up", "right", "down", "left"];
  const dirIndex = (angle) => ((Math.round(angle / (Math.PI / 2)) + 1) % 4 + 4) % 4;
  const soul = chart.components.find((c) => c.type === "soul");
  const shieldRadius = chart.settings.shield.radius;
  const attacks = [];

  for (const c of chart.components) {
    if (c.type === "spear") {
      const dist = Math.hypot(soul.x - c.from.x, soul.y - c.from.y);
      const hit = c.kind === "reversal"
        ? c.start + (dist - c.triggerDistance) / c.speed + c.pause + c.turnDuration + (c.triggerDistance - shieldRadius) / c.speed
        : c.start + (dist - shieldRadius) / c.speed;
      const incoming = Math.atan2(c.from.y - soul.y, c.from.x - soul.x);
      attacks.push({ hit, dir: dirIndex(c.kind === "reversal" ? incoming + Math.PI : incoming) });
    } else if (c.type === "beam") {
      attacks.push({
        hit: c.start + c.enterDuration + c.warningDuration + c.chargeDuration + .04,
        dir: dirIndex(Math.atan2(c.y - soul.y, c.x - soul.x))
      });
    }
  }
  attacks.sort((a, b) => a.hit - b.hit);

  for (const attack of attacks) {
    e.advanceTo(Math.max(0, attack.hit - .14));
    e.setInput({ dir: dirs[attack.dir] });
    e.advanceTo(attack.hit + .03);
    if (e.status !== "playing") break;
  }
  e.advanceTo(chart.meta.duration + .1);

  assert.equal(e.status, "cleared");
  assert.equal(e.soul.hp, 80);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 23);
  assert.equal(e.stats.beamBlocks, 3);
  assert.deepEqual(e.stats.grades, { perfect: 20, great: 0, good: 0, bad: 0 });
  assert.equal(e.accuracy(), 1);
  assert.equal(e.result.rating, "S");
});

test("DIRECTION_ANGLES 仍覆盖四个标准方向", () => {
  assert.deepEqual(Object.keys(DIRECTION_ANGLES).sort(), ["down", "left", "right", "up"]);
});
