import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { assertPlayable, RhythmEngine } from "../rhythm/js/core/engine.js";
import { MusicPlayer } from "../rhythm/js/core/audio.js";

const tutorial = assertPlayable(JSON.parse(fs.readFileSync(
  new URL("../rhythm/charts/tutorial.json", import.meta.url), "utf8"
)));

function oneSpearChart() {
  return assertPlayable({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: "warmup-test",
      title: "热身测试",
      artist: "test",
      bpm: 120,
      offset: 0,
      duration: 3,
      difficulty: 1,
      audio: { kind: "synth", id: "warmup-test" }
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
    settings: { shield: { radius: 58, widthDeg: 90, transition: .12 }, invincible: 1 }
  });
}

test("练习热身：直接跳到中段不扣血、不计分、不残留事件", () => {
  const e = new RhythmEngine(tutorial);
  e.setInput({ dir: "down" });
  e.warmUpTo(40);

  assert.equal(e.status, "playing");
  assert.equal(e.soul.hp, e.soul.maxHp);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 0);
  assert.equal(e.stats.score, 0);
  assert.equal(e.stats.combo, 0);
  assert.equal(e.events.length, 0);
  assert.equal(e.result, null);
  assert.ok(Math.abs(e.time - 40) < .02, `time=${e.time}`);
});

test("练习热身：组件位置与整曲从头跑到同一时刻一致", () => {
  const full = new RhythmEngine(oneSpearChart());
  full.setInput({ dir: "down" });
  full.advanceTo(.4);
  const fullSpear = full.spears[0];
  assert.ok(fullSpear, "整曲跑到 0.4s 时矛应该在飞行中");

  const jumped = new RhythmEngine(oneSpearChart());
  jumped.setInput({ dir: "down" });
  jumped.warmUpTo(.4);
  const jumpedSpear = jumped.spears[0];
  assert.ok(jumpedSpear, "热身到 0.4s 时矛也应该在飞行中");
  assert.equal(jumpedSpear.id, fullSpear.id);
  assert.ok(Math.abs(jumpedSpear.x - fullSpear.x) < 2, `x ${jumpedSpear.x} vs ${fullSpear.x}`);
  assert.ok(Math.abs(jumpedSpear.y - fullSpear.y) < 2, `y ${jumpedSpear.y} vs ${fullSpear.y}`);
  assert.ok(Math.abs(jumpedSpear.angle - fullSpear.angle) < 1e-6);
});

test("练习热身：从反转矛半途继续时状态机保持一致", () => {
  const raw = JSON.parse(fs.readFileSync(
    new URL("../rhythm/charts/reversal-demo.json", import.meta.url), "utf8"
  ));
  const chart = assertPlayable(raw);
  const t = 5;
  const full = new RhythmEngine(chart);
  full.setInput({ dir: "down" });
  full.advanceTo(t);
  const jumped = new RhythmEngine(chart);
  jumped.setInput({ dir: "down" });
  jumped.warmUpTo(t);

  const key = (s) => `${s.id}:${s.state}:${s.checked}:${s.passed}:${s.triggered}`;
  assert.deepEqual(jumped.spears.map(key).sort(), full.spears.map(key).sort());
  full.spears.forEach((s) => {
    const other = jumped.spears.find((x) => x.id === s.id);
    assert.ok(other, `缺少矛 ${s.id}`);
    assert.ok(Math.hypot(other.x - s.x, other.y - s.y) < 2, `${s.id} 位置偏差过大`);
  });
});

test("练习热身：目标超过谱面时长会被夹到结尾之前，且不触发结算", () => {
  const e = new RhythmEngine(tutorial);
  e.warmUpTo(tutorial.meta.duration + 50);
  assert.equal(e.status, "playing");
  assert.ok(e.time < tutorial.meta.duration);
  assert.equal(e.result, null);
});

test("MusicPlayer：变速后时间按 rate 折算，暂停/恢复不丢位置", () => {
  const ctx = {
    currentTime: 0,
    destination: {},
    createGain() {
      return { gain: { value: 0, setTargetAtTime() {} }, connect() { return { connect() {} }; } };
    },
    createBufferSource() {
      return {
        playbackRate: { value: 1, setValueAtTime(v) { this.value = v; } },
        connect() {},
        start() {},
        stop() {},
        disconnect() {}
      };
    }
  };
  const player = new MusicPlayer(ctx, { duration: 10 }, .5);
  assert.equal(player.play(0), true);
  ctx.currentTime = 1;
  assert.ok(Math.abs(player.time - 1) < 1e-9);

  player.setRate(.5);
  assert.equal(player.rate, .5);
  ctx.currentTime = 3;
  assert.ok(Math.abs(player.time - 2) < 1e-9, `time=${player.time}`);

  player.pause();
  player.setRate(1.5);
  ctx.currentTime = 30;
  assert.ok(Math.abs(player.time - 2) < 1e-9);

  player.resume();
  ctx.currentTime = 32;
  assert.ok(Math.abs(player.time - 5) < 1e-9, `time=${player.time}`);
});