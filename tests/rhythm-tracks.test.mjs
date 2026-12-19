import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { assertPlayable, nearestDirection, RhythmEngine } from "../rhythm/js/core/engine.js";
import { getSynthTrack } from "../rhythm/js/core/audio.js";

const TRACK_IDS = ["neon-pulse", "headwind-run", "dragonbone-storm"];
const readChart = (id) => assertPlayable(JSON.parse(
  fs.readFileSync(new URL(`../rhythm/charts/${id}.json`, import.meta.url), "utf8")
));

/* 按谱面字段反推每次攻击的命中时刻和来向，模拟一个总能在命中前 130ms 举盾并精准格挡的玩家。 */
function attackList(chart) {
  const soul = chart.components.find((c) => c.type === "soul");
  const radius = chart.settings.shield.radius;
  const attacks = [];
  for (const c of chart.components) {
    if (c.type === "spear") {
      const dist = Math.hypot(soul.x - c.from.x, soul.y - c.from.y);
      const hit = c.kind === "reversal"
        ? c.start + (dist - c.triggerDistance) / c.speed + c.pause + c.turnDuration + (c.triggerDistance - radius) / c.speed
        : c.start + (dist - radius) / c.speed;
      const origin = Math.atan2(c.from.y - soul.y, c.from.x - soul.x);
      const incoming = c.kind === "reversal" ? origin + Math.PI : origin;
      attacks.push({ type: "spear", hit, dir: nearestDirection(incoming) });
    } else if (c.type === "beam") {
      const hit = c.start + (c.enterDuration ?? .45) + (c.warningDuration ?? .45) + (c.chargeDuration ?? .65);
      const incoming = Math.atan2(c.y - soul.y, c.x - soul.x);
      attacks.push({ type: "beam", hit, dir: nearestDirection(incoming) });
    }
  }
  return attacks.sort((a, b) => a.hit - b.hit);
}

function autoPlay(chart) {
  const e = new RhythmEngine(chart);
  e.setParryEnabled(true);
  for (const a of attackList(chart)) {
    e.advanceTo(Math.max(e.time, a.hit - .13));
    e.setInput({ dir: a.dir });
    if (a.type === "spear") {
      e.advanceTo(Math.max(e.time, a.hit - .075));
      e.registerPress(a.dir);
      e.advanceTo(a.hit + .02);
    } else {
      e.advanceTo(a.hit + .02);
    }
    if (e.status !== "playing") break;
  }
  e.advanceTo(chart.meta.duration + .1);
  return e;
}

test("Lv.5–7 三首原创完整曲已登记在曲目索引里", () => {
  const index = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/index.json", import.meta.url), "utf8"));
  for (const id of TRACK_IDS) {
    const entry = index.charts.find((c) => c.id === id);
    assert.ok(entry, `index.json 缺少 ${id}`);
    assert.equal(entry.file, `${id}.json`);
    assert.equal(entry.tag, "原创完整曲");
    assert.ok(entry.duration >= 80 && entry.duration <= 120, `${id} 时长应在 1–2 分钟`);
  }
  const diffs = TRACK_IDS.map((id) => index.charts.find((c) => c.id === id).difficulty);
  assert.deepEqual(diffs, [5, 6, 7]);
});

test("Lv.5–7 三首新曲都能被引擎接受，并带各自的合成曲风格", () => {
  const styles = [];
  for (const id of TRACK_IDS) {
    const chart = readChart(id);
    assert.equal(chart.meta.id, id);
    assert.ok(chart.meta.duration >= 80 && chart.meta.duration <= 120);
    assert.equal(chart.meta.audio.kind, "synth");
    assert.ok(["neon", "drive", "storm"].includes(chart.meta.audio.style));
    styles.push(chart.meta.audio.style);
    assert.equal(chart.components.filter((c) => c.type === "beam").length >= 6, true);
    assert.equal(chart.components.filter((c) => c.kind === "reversal").length >= 8, true);
  }
  assert.deepEqual(styles, ["neon", "drive", "storm"]);
});

test("Lv.5–7 三首新曲自动护盾零受击通关并拿到 S", () => {
  for (const id of TRACK_IDS) {
    const chart = readChart(id);
    const e = autoPlay(chart);
    assert.equal(e.status, "cleared", `${id} 未通关（HP ${e.soul.hp}）`);
    assert.equal(e.stats.hits, 0, `${id} 自动护盾出现受击`);
    assert.ok(e.accuracy() >= .999, `${id} ACC ${e.accuracy()}`);
    assert.equal(e.result.rating, "S");
    const spearCount = chart.components.filter((c) => c.type === "spear").length;
    assert.equal(e.stats.parries, spearCount, `${id} 精准格挡数`);
  }
});

test("neon / drive / storm 合成曲可以生成、互不相同且音量正常", () => {
  const ctx = {
    sampleRate: 4000,
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        duration: length / sr,
        numberOfChannels: channels,
        getChannelData(i) { return data[i]; }
      };
    }
  };
  const buffers = {};
  for (const [style, bpm, duration] of [["neon", 128, 82.5], ["drive", 144, 100], ["storm", 160, 108]]) {
    const buf = getSynthTrack(ctx, { bpm, duration, style });
    assert.equal(getSynthTrack(ctx, { bpm, duration, style }), buf, "同一风格应命中缓存");
    const left = buf.getChannelData(0);
    let peak = 0;
    let energy = 0;
    let bad = 0;
    for (let i = 0; i < left.length; i++) {
      const v = left[i];
      if (!Number.isFinite(v)) { bad++; continue; }
      peak = Math.max(peak, Math.abs(v));
      energy += v * v;
    }
    assert.equal(bad, 0, `${style} 出现非有限采样`);
    // 与默认合成曲同量级（4000Hz 采样下峰值约 0.23–0.35、RMS 约 0.04）。
    assert.ok(peak > .2 && peak <= 1, `${style} peak=${peak}`);
    const rms = Math.sqrt(energy / left.length);
    assert.ok(rms > .025 && rms < .12, `${style} rms=${rms}`);
    buffers[style] = left;
  }
  const same = (a, b) => {
    let diff = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (Math.abs(a[i] - b[i]) > 1e-4) { diff++; if (diff > 50) return false; }
    }
    return true;
  };
  assert.equal(same(buffers.neon, buffers.drive), false);
  assert.equal(same(buffers.drive, buffers.storm), false);
});