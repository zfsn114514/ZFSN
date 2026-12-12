import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { RhythmEngine, DIRECTION_ANGLES, JUDGEMENTS, judgeBlock } from "../rhythm/js/core/engine.js";
import { assertPlayable } from "../rhythm/js/core/engine.js";
import { countVisible } from "../rhythm/js/core/text.js";

function chartWithSpears(spears, { duration = 6, extra = [], events = [] } = {}) {
  return assertPlayable({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: "replay-test",
      title: "回放测试",
      artist: "test",
      bpm: 120,
      offset: 0,
      duration,
      difficulty: 1,
      audio: { kind: "synth", id: "replay-test" }
    },
    stage: { width: 960, height: 600, background: "#07070b" },
    components: [
      { id: "frame", type: "frame", x: 160, y: 100, w: 640, h: 400, color: "#ffffff", lineWidth: 3 },
      { id: "soul", type: "soul", x: 480, y: 300, color: "#5cff8a", hp: 60, maxHp: 60, hitRadius: 17 },
      ...extra,
      ...spears
    ],
    events,
    settings: {
      shield: { radius: 58, widthDeg: 90, transition: .01 },
      invincible: 1
    }
  });
}

const spear = (id, from, start = 0, extra = {}) => ({
  id,
  type: "spear",
  kind: "normal",
  start,
  from,
  speed: 400,
  length: 30,
  damage: 5,
  blockable: true,
  color: "#ffffff",
  aim: "soul",
  ...extra
});

test("黄矛停顿后绕心旋转到对侧，再从反方向冲锋并可被格挡", () => {
  const chart = chartWithSpears([
    spear("reversal", { x: 480, y: 100 }, .2, {
      kind: "reversal",
      triggerDistance: 150,
      pause: .2,
      turnDuration: .3,
      turnDirection: 1
    })
  ], { duration: 3 });
  const e = new RhythmEngine(chart);
  // 它从上方来，绕到下方后再冲向心；盾朝下才能挡住最终来向。
  e.setInput({ dir: "down" });
  e.advanceTo(2.6);
  assert.equal(e.stats.blocks, 1);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.soul.hp, 60);
  const phases = e.events.filter((x) => x.type === "reversal").map((x) => x.phase);
  assert.deepEqual(phases, ["trigger", "turn", "charge"]);
  assert.equal(e.stats.grades.perfect, 1);
});

test("黄矛绕到对侧后盾仍朝原来方向会受伤", () => {
  const chart = chartWithSpears([
    spear("reversal", { x: 480, y: 100 }, .2, {
      kind: "reversal",
      triggerDistance: 150,
      pause: .2,
      turnDuration: .3,
      turnDirection: 1
    })
  ], { duration: 3 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "up" });
  e.advanceTo(2.6);
  assert.equal(e.stats.blocks, 0);
  assert.equal(e.stats.hits, 1);
  assert.equal(e.soul.hp, 55);
});

test("格挡等级按盾弧半宽归一化，换盾宽阈值同比缩放", () => {
  const deg = (n) => n * Math.PI / 180;
  assert.equal(judgeBlock(deg(90), 0).id, "perfect");
  assert.equal(judgeBlock(deg(90), deg(20)).id, "great");
  assert.equal(judgeBlock(deg(90), deg(30)).id, "good");
  assert.equal(judgeBlock(deg(90), deg(44)).id, "bad");
  // 60° 盾的 perfect 窗更窄：9° 已经是 GREAT。
  assert.equal(judgeBlock(deg(60), deg(9)).id, "great");
  assert.equal(JUDGEMENTS.map((g) => g.label).join("/"), "PERFECT/GREAT/GOOD/BAD");
});

test("护盾能格挡来向，背向会扣血，无敌帧不会重复扣血", () => {
  const chart = chartWithSpears([
    spear("top", { x: 480, y: 100 }, .5),
    spear("left", { x: 280, y: 300 }, 1.5),
    spear("right", { x: 680, y: 300 }, 1.7)
  ], { duration: 3 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "up" });
  e.advanceTo(2.7);
  // 第一根来自上方，被上盾格挡；第二根来自左侧，命中；第三根在无敌时间，不再扣血。
  assert.equal(e.stats.blocks, 1);
  assert.equal(e.stats.hits, 1);
  assert.equal(e.soul.hp, 55);
  assert.equal(e.stats.maxCombo, 1);
  const block = e.events.find((x) => x.type === "block");
  assert.equal(block.grade, "perfect");
  assert.equal(e.stats.grades.perfect, 1);
  assert.ok(e.events.some((x) => x.type === "hit"));
});

test("擦着盾边挡住的矛判为 BAD，并计入对应判定统计", () => {
  const chart = chartWithSpears([
    spear("edge", { x: 580, y: 200 }, .2)
  ], { duration: 2 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "up" });
  e.advanceTo(1.4);
  assert.equal(e.stats.blocks, 1);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.grades.bad, 1);
  const block = e.events.find((x) => x.type === "block");
  assert.equal(block.grade, "bad");
  assert.equal(block.label, "BAD");
});

test("方向切换后能格挡另一侧", () => {
  const chart = chartWithSpears([
    spear("left", { x: 280, y: 300 }, .5)
  ], { duration: 2 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "left" });
  e.advanceTo(1.5);
  assert.equal(e.stats.blocks, 1);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.soul.hp, 60);
});

test("逐字显示会按标点停顿，跳过文字后一次显示完整内容", () => {
  assert.equal(countVisible("你好，世界", .5, 10, .2), 3);
  assert.equal(countVisible("你好，世界", .75, 10, .2), 5);
  const chart = chartWithSpears([], {
    duration: 4,
    extra: [{
      id: "caption", type: "text", text: "你好，世界", x: 480, y: 200,
      size: 20, start: 0, end: 4,
      typewriter: { enabled: true, charsPerSecond: 10, punctuationPause: .2, sound: true }
    }]
  });
  const e = new RhythmEngine(chart);
  e.advanceTo(.55);
  const text = e.texts[0];
  assert.equal(text.visibleCount, 3);
  assert.ok(e.events.some((x) => x.type === "text" && x.phase === "show"));
  assert.ok(e.events.some((x) => x.type === "text" && x.phase === "char"));
  e.skipText();
  assert.equal(text.visibleCount, 5);
});

test("全局事件会驱动背景、闪白、震动、缩放、色相、粒子和暗角", () => {
  const chart = chartWithSpears([], {
    duration: 3,
    events: [
      { t: .2, type: "background", color: "#112233" },
      { t: .2, type: "flash", duration: .8, color: "#ffd447", alpha: .6, sfx: "warn" },
      { t: .2, type: "shake", duration: .8, intensity: 8 },
      { t: .2, type: "zoom", duration: .8, scale: 1.2 },
      { t: .2, type: "hue", duration: .8, degrees: 40 },
      { t: .2, type: "vignette", duration: .8, intensity: .6 },
      { t: .2, type: "particles", x: 480, y: 300, count: 7, color: "#ff0000" }
    ]
  });
  const e = new RhythmEngine(chart);
  e.advanceTo(.6);
  assert.equal(e.fx.background, "#112233");
  assert.ok(e.fx.flash > 0);
  assert.ok(e.fx.zoom > 1);
  assert.ok(e.fx.hue > 0);
  assert.ok(e.fx.vignette > 0);
  assert.ok(Math.abs(e.fx.shakeX) + Math.abs(e.fx.shakeY) > 0);
  assert.ok(e.particles.length > 0);
  assert.ok(e.events.some((x) => x.type === "fx-sound" && x.id === "warn"));
});

const beam = (id, extra = {}) => ({
  id,
  type: "beam",
  x: 200,
  y: 300,
  rotation: 0,
  scale: 1,
  start: .1,
  enterDuration: .1,
  warningDuration: .1,
  chargeDuration: .1,
  fireDuration: .5,
  fadeDuration: .2,
  beamWidth: 40,
  beamLength: 800,
  color: "#8fffe1",
  damage: 8,
  blockable: true,
  aim: "soul",
  ...extra
});

test("光束炮会经历入场/预警/蓄力/发射，盾朝来向可吸收", () => {
  const chart = chartWithSpears([], { duration: 2, extra: [beam("cannon")] });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "left" });
  e.advanceTo(.8);
  assert.equal(e.stats.beamBlocks, 1);
  assert.equal(e.stats.beamHits, 0);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.soul.hp, 60);
  const phases = e.events.filter((x) => x.type === "beam").map((x) => x.phase);
  assert.deepEqual(phases, ["enter", "warning", "charge", "fire"]);
});

test("光束炮未被盾吸收时会按伤害扣血，且只结算一次", () => {
  const chart = chartWithSpears([], { duration: 2, extra: [beam("cannon", { blockable: false })] });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "left" });
  e.advanceTo(1.6);
  assert.equal(e.stats.beamHits, 1);
  assert.equal(e.stats.hits, 1);
  assert.equal(e.soul.hp, 52);
  assert.equal(e.stats.beamBlocks, 0);
});

test("光束示例曲可由自动护盾完整通关：三座炮全部吸收", () => {
  const demo = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/beam-demo.json", import.meta.url), "utf8"));
  const chart = assertPlayable(demo);
  const e = new RhythmEngine(chart);
  const dirs = ["up", "right", "down", "left"];
  let last = "up";
  for (let i = 0; i < 120 * 16; i++) {
    const b = e.beams.find((x) => ["enter", "warning", "charge", "fire"].includes(x.state));
    if (b) {
      const incoming = Math.atan2(b.y - e.soul.y, b.x - e.soul.x);
      let best = "up";
      let bestDiff = Infinity;
      for (const d of dirs) {
        const diff = Math.abs(Math.atan2(Math.sin(incoming - DIRECTION_ANGLES[d]), Math.cos(incoming - DIRECTION_ANGLES[d])));
        if (diff < bestDiff) { bestDiff = diff; best = d; }
      }
      last = best;
    }
    e.setInput({ dir: last });
    e.advanceTo((i + 1) / 120);
    if (e.status !== "playing") break;
  }
  assert.equal(e.status, "cleared");
  assert.equal(e.soul.hp, 60);
  assert.equal(e.stats.beamBlocks, 3);
  assert.equal(e.stats.beamHits, 0);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.result.rating, "S");
});

test("HP 归零会失败并产生 F 评级", () => {
  const many = [];
  for (let i = 0; i < 13; i++) {
    many.push(spear(`s${i}`, { x: 480, y: 100 }, i * 1.2));
  }
  const chart = chartWithSpears(many, { duration: 16 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "down" });
  e.advanceTo(16.5);
  assert.equal(e.status, "failed");
  assert.equal(e.soul.hp, 0);
  assert.equal(e.result.rating, "F");
});

test("时间轴结束且存活时结算为 S（零受击）", () => {
  const chart = chartWithSpears([
    spear("top", { x: 480, y: 100 }, .2)
  ], { duration: 1.2 });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "up" });
  e.advanceTo(1.4);
  assert.equal(e.status, "cleared");
  assert.equal(e.stats.hits, 0);
  assert.equal(e.result.rating, "S");
});

test("黄矛示例曲可由自动护盾完整通关：12 根矛全部格挡", () => {
  const demo = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/reversal-demo.json", import.meta.url), "utf8"));
  const chart = assertPlayable(demo);
  const e = new RhythmEngine(chart);
  const dirs = ["up", "right", "down", "left"];
  let last = "up";
  for (let i = 0; i < 120 * 18; i++) {
    const s = e.spears
      .filter((x) => !x.checked)
      .sort((a, b) => Math.hypot(a.x - e.soul.x, a.y - e.soul.y) - Math.hypot(b.x - e.soul.x, b.y - e.soul.y))[0];
    if (s) {
      // 黄矛在停顿/旋转阶段要预判它最终冲向心的方向，而不是当前所在的半圆位置。
      const incoming = s.kind === "reversal" && (s.state === "pause" || s.state === "turn")
        ? s.turnFrom + s.turnDirection * Math.PI + Math.PI
        : Math.atan2(s.y - e.soul.y, s.x - e.soul.x);
      let best = "up";
      let bestDiff = Infinity;
      for (const d of dirs) {
        const diff = Math.abs(Math.atan2(Math.sin(incoming - DIRECTION_ANGLES[d]), Math.cos(incoming - DIRECTION_ANGLES[d])));
        if (diff < bestDiff) { bestDiff = diff; best = d; }
      }
      last = best;
    }
    e.setInput({ dir: last });
    e.advanceTo((i + 1) / 120);
    if (e.status !== "playing") break;
  }
  assert.equal(e.status, "cleared");
  assert.equal(e.soul.hp, 60);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 12);
  assert.equal(e.stats.grades.perfect, 12);
  assert.equal(e.result.rating, "S");
});

test("示例曲可由自动格挡完整通关，41 根矛全部正确判定", () => {
  const demo = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/first-beat.json", import.meta.url), "utf8"));
  const chart = assertPlayable(demo);
  const e = new RhythmEngine(chart);
  const dirs = ["up", "right", "down", "left"];
  let last = "up";
  for (let i = 0; i < 120 * 46; i++) {
    const s = e.spears
      .filter((x) => !x.checked)
      .sort((a, b) => Math.hypot(a.x - e.soul.x, a.y - e.soul.y) - Math.hypot(b.x - e.soul.x, b.y - e.soul.y))[0];
    if (s) {
      const incoming = Math.atan2(s.y - e.soul.y, s.x - e.soul.x);
      let best = "up";
      let bestDiff = Infinity;
      for (const d of dirs) {
        const diff = Math.abs(Math.atan2(Math.sin(incoming - DIRECTION_ANGLES[d]), Math.cos(incoming - DIRECTION_ANGLES[d])));
        if (diff < bestDiff) { bestDiff = diff; best = d; }
      }
      last = best;
    }
    e.setInput({ dir: last });
    e.advanceTo((i + 1) / 120);
    if (e.status !== "playing") break;
  }
  assert.equal(e.status, "cleared");
  assert.equal(e.soul.hp, 60);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 41);
  assert.deepEqual(e.stats.grades, { perfect: 41, great: 0, good: 0, bad: 0 });
  assert.equal(e.stats.score, 10455);
  assert.equal(e.result.rating, "S");
});

test("高难度曲目 Battle Against a True Hero 的全谱可由自动护盾通关", () => {
  const demo = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/battle-true-hero.json", import.meta.url), "utf8"));
  const chart = assertPlayable(demo);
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
      attacks.push({
        hit,
        dir: dirIndex(c.kind === "reversal" ? incoming + Math.PI : incoming)
      });
    } else if (c.type === "beam") {
      attacks.push({
        hit: c.start + c.enterDuration + c.warningDuration + c.chargeDuration + 0.04,
        dir: dirIndex(Math.atan2(c.y - soul.y, c.x - soul.x))
      });
    }
  }
  attacks.sort((a, b) => a.hit - b.hit);

  for (const attack of attacks) {
    e.advanceTo(Math.max(0, attack.hit - .14));
    e.setInput({ dir: dirs[attack.dir] });
    e.advanceTo(attack.hit + .025);
    if (e.status !== "playing") break;
  }
  e.advanceTo(chart.meta.duration + .1);

  assert.equal(e.status, "cleared");
  assert.equal(e.soul.hp, 80);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 353);
  assert.equal(e.stats.beamBlocks, 8);
  assert.equal(e.stats.beamHits, 0);
  assert.deepEqual(e.stats.grades, { perfect: 345, great: 0, good: 0, bad: 0 });
  assert.equal(e.result.rating, "S");
});

