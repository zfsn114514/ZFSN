import test from "node:test";
import assert from "node:assert/strict";

import {
  RhythmEngine,
  DIRECTION_ANGLES,
  nearestDirection,
  assertPlayable
} from "../rhythm/js/core/engine.js";
import { getSynthTrack, MusicPlayer, SynthSfx } from "../rhythm/js/core/audio.js";
import { sampleKeyframes } from "../rhythm/js/core/keyframes.js";
import { countVisible, splitVisibleLines } from "../rhythm/js/core/text.js";

/* ── 构造最小可运行谱面 ─────────────────────────────────────────────── */

function makeChart(over = {}) {
  const components = [
    { id: "frame", type: "frame", x: 160, y: 100, w: 640, h: 400, color: "#ffffff", lineWidth: 3 },
    { id: "soul", type: "soul", x: 480, y: 300, color: "#5cff8a", hp: 60, maxHp: 60, hitRadius: 17 },
    ...(over.components || [])
  ];
  return assertPlayable({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: over.id || "audit-core",
      title: "核心审计",
      artist: "test",
      bpm: 120,
      offset: 0,
      duration: over.duration ?? 6,
      difficulty: 1,
      audio: { kind: "synth", id: "audit-core" }
    },
    stage: { width: 960, height: 600, background: "#07070b" },
    components,
    events: over.events || [],
    settings: { shield: { radius: 58, widthDeg: 90, transition: .01 }, invincible: 1 }
  });
}

const spear = (id, from, start = 0, extra = {}) => ({
  id, type: "spear", kind: "normal", start, from,
  speed: 400, length: 30, damage: 5, blockable: true,
  color: "#ffffff", aim: "soul", ...extra
});

const beamC = (id, extra = {}) => ({
  id, type: "beam", x: 200, y: 300, rotation: 0, scale: 1, start: .1,
  enterDuration: .1, warningDuration: .1, chargeDuration: .1,
  fireDuration: .5, fadeDuration: .2, beamWidth: 40, beamLength: 800,
  color: "#8fffe1", damage: 8, blockable: true, aim: "soul", ...extra
});

function synthCtx() {
  return {
    sampleRate: 4000,
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        duration: length / sr,
        numberOfChannels: channels,
        length,
        getChannelData(i) { return data[i]; }
      };
    }
  };
}

function musicCtx() {
  return {
    currentTime: 0,
    destination: {},
    createGain() {
      return { gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {} }, connect() { return { connect() {} }; } };
    },
    createBufferSource() {
      return {
        playbackRate: { value: 1, setValueAtTime(v) { this.value = v; } },
        connect() {}, start() {}, stop() {}, disconnect() {}, buffer: null, loop: false
      };
    }
  };
}

function sfxCtx() {
  return {
    sampleRate: 8000,
    currentTime: 0,
    destination: {},
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { length, getChannelData(i) { return data[i]; } };
    },
    createGain() {
      return {
        gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() { return { connect() {} }; }
      };
    },
    createBufferSource() {
      return { playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, disconnect() {}, buffer: null, loop: false };
    },
    createOscillator() {
      return { type: "", frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {}, disconnect() {} };
    }
  };
}

/* ── 1. advanceTo 步长上限 ──────────────────────────────────────────── */

test("advanceTo 按目标时间推算步数，长曲不会被固定上限截断", () => {
  const e = new RhythmEngine(makeChart({ duration: 300 }));
  e.advanceTo(280);
  assert.ok(Math.abs(e.time - 280) < .02, `time=${e.time}`);
  assert.equal(e.status, "playing");
  // 非有限目标时间直接忽略，时间不回退。
  e.advanceTo(NaN);
  assert.ok(Math.abs(e.time - 280) < .02);
});

/* ── 2. warmUpTo 状态一致性 ───────────────────────────────────────── */

test("warmUpTo 清掉残留统计/事件/判定/粒子/特效与文本状态", () => {
  const chart = makeChart({
    components: [spear("top", { x: 480, y: 100 }, .1)]
  });
  const e = new RhythmEngine(chart);
  e.setInput({ dir: "up" });
  e.warmUpTo(.5);

  assert.equal(e.status, "playing");
  assert.equal(e.soul.hp, e.soul.maxHp);
  assert.equal(e.stats.hits, 0);
  assert.equal(e.stats.blocks, 0);
  assert.equal(e.stats.score, 0);
  assert.equal(e.stats.combo, 0);
  assert.equal(e.events.length, 0);
  assert.equal(e.result, null);
  assert.equal(e.judges.length, 0);
  assert.equal(e.particles.length, 0);
  assert.equal(e.activeEffects.length, 0);
  for (const text of e.texts) {
    assert.equal(text.active, false);
    assert.equal(text.visibleCount, 0);
    assert.equal(text.revealed, 0);
  }
  for (const im of e.images) assert.equal(im.active, false);
  assert.equal(e.warming, false);
});

test("热身快进期间不举盾，默认朝上的盾不会提前误格挡移除矛", () => {
  const chart = makeChart({
    components: [spear("top", { x: 480, y: 100 }, .1)]
  });

  // 普通推进：上方向矛被上盾格挡后被移除。
  const normal = new RhythmEngine(chart);
  normal.setInput({ dir: "up" });
  normal.advanceTo(.5);
  assert.equal(normal.spears.length, 0);

  // 热身推进：矛穿透过盾弧范围，没有被默认朝上的盾提前移除。
  const warm = new RhythmEngine(chart);
  warm.setInput({ dir: "up" });
  warm.warmUpTo(.5);
  assert.equal(warm.spears.length, 1);
  assert.equal(warm.stats.blocks, 0);
});

/* ── 3. 精准格挡按压复用 ──────────────────────────────────────────── */

test("一次按键只消费一次精准格挡，连续同方向矛不会复用旧按压", () => {
  const chart = makeChart({
    components: [
      spear("a", { x: 480, y: 100 }, .1),
      spear("b", { x: 480, y: 130 }, .15)
    ]
  });
  const e = new RhythmEngine(chart);
  e.setParryEnabled(true);
  e.setInput({ dir: "up" });
  e.advanceTo(.3);
  e.registerPress("up");
  e.advanceTo(3);

  assert.equal(e.stats.blocks, 2);
  assert.equal(e.stats.parries, 1);
});

/* ── 4. 无敌帧 / 结算边界 ─────────────────────────────────────────── */

test("结算失败后同帧剩余攻击不再重复扣血或计数", () => {
  const e = new RhythmEngine(makeChart({
    components: [spear("x", { x: 480, y: 100 }, .1)]
  }));
  e.soul.hp = 5;
  e.finish(false);
  const hpBefore = e.soul.hp;
  const hitsBefore = e.stats.hits;
  e.damageSoul(480, 300, 5, "spear");
  assert.equal(e.soul.hp, hpBefore);
  assert.equal(e.stats.hits, hitsBefore);
});

/* ── 5. 结算口径 ───────────────────────────────────────────────────── */

test("零命中 accuracy 为 1；光束吸收按满分权重；受击按 0 权重", () => {
  const empty = new RhythmEngine(makeChart());
  assert.equal(empty.accuracy(), 1);

  const beam = new RhythmEngine(makeChart({
    components: [beamC("cannon", { x: 200, y: 300 })]
  }));
  beam.setInput({ dir: "left" });
  beam.advanceTo(1);
  assert.equal(beam.stats.beamBlocks, 1);
  assert.equal(beam.stats.accuracyCount, 1);
  assert.equal(beam.accuracy(), 1);

  const hurt = new RhythmEngine(makeChart({
    components: [spear("x", { x: 480, y: 100 }, .1)]
  }));
  hurt.setInput({ dir: "down" }); // 盾朝下，上方向矛命中
  hurt.advanceTo(2);
  assert.equal(hurt.stats.hits, 1);
  assert.equal(hurt.stats.accuracyCount, 1);
  assert.equal(hurt.accuracy(), 0);
});

/* ── 6. 合成曲参数与音效缓冲 ───────────────────────────────────────── */

test("合成曲 bpm/duration 为 0/NaN/负值或未知风格时回退默认且采样有限", () => {
  const ctx = synthCtx();
  const cases = [
    { bpm: 0, duration: 0 },
    { bpm: NaN, duration: -5 },
    { bpm: -1, duration: NaN },
    { style: "nope" }
  ];
  for (const opts of cases) {
    const buf = getSynthTrack(ctx, opts);
    assert.ok(buf.length > 0);
    const left = buf.getChannelData(0);
    for (let i = 0; i < left.length; i++) assert.ok(Number.isFinite(left[i]));
  }
  // 同参数命中缓存，不重复生成。
  const a = getSynthTrack(ctx, { bpm: 120, duration: 10, style: "neon" });
  const b = getSynthTrack(ctx, { bpm: 120, duration: 10, style: "neon" });
  assert.equal(a, b);
});

test("SynthSfx 复用同一段白噪声缓冲，异常时长/音量不崩", () => {
  const sfx = new SynthSfx(sfxCtx(), .7);
  sfx.noise(.1, .05);
  const first = sfx._noiseBuffer;
  assert.ok(first);
  sfx.noise(.2, .05);
  assert.equal(sfx._noiseBuffer, first);
  sfx.noise(NaN, NaN);
  sfx.tone(NaN, NaN, "square");
});

test("MusicPlayer stop 归零、seek/暂停恢复不丢位置", () => {
  const ctx = musicCtx();
  const p = new MusicPlayer(ctx, { duration: 10 }, .5);
  assert.equal(p.play(0), true);
  ctx.currentTime = 2;
  p.seek(1);
  assert.equal(p.pausedAt, 1);
  p.pause();
  p.stop();
  assert.equal(p.pausedAt, 0);
  assert.equal(p.playing, false);
  p.resume();
  assert.equal(p.playing, true);
});

/* ── 7. 关键帧 / 文本异常入参健壮性 ────────────────────────────────── */

test("sampleKeyframes 跳过非对象/NaN 帧且采样结果有限", () => {
  const out = sampleKeyframes(
    [null, { t: 1, x: 5 }, "x", { t: NaN, x: 9 }, { t: 2, x: 8 }],
    1.5,
    { x: 0 }
  );
  assert.ok(Number.isFinite(out.x));
  // 全部坏帧时回退到 fallback。
  const fallback = sampleKeyframes([null, 42, { t: NaN }], .5, { x: 3 });
  assert.equal(fallback.x, 3);
});

test("文本计数对 NaN/负时间和异常参数不崩", () => {
  assert.equal(countVisible("abc", NaN), 0);
  assert.equal(countVisible("abc", -1), 0);
  assert.equal(countVisible("abc", 1, 0, 3), 3);
  assert.deepEqual(splitVisibleLines("abc", NaN), [""]);
  assert.deepEqual(splitVisibleLines("abc", 99), ["abc"]);
});

test("nearestDirection 稳定映射四个标准方向", () => {
  assert.equal(nearestDirection(DIRECTION_ANGLES.up), "up");
  assert.equal(nearestDirection(DIRECTION_ANGLES.right), "right");
  assert.equal(nearestDirection(DIRECTION_ANGLES.down), "down");
  assert.equal(nearestDirection(DIRECTION_ANGLES.left), "left");
});
