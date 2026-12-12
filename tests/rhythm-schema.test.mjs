import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { validateChart, SCHEMA_NAME, SCHEMA_VERSION } from "../rhythm/js/core/schema.js";
import { assertPlayable } from "../rhythm/js/core/engine.js";

const demo = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/first-beat.json", import.meta.url), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));

test("示例谱面通过 schema 校验", () => {
  const v = validateChart(demo);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.warnings, []);
  assert.equal(demo.schema, SCHEMA_NAME);
  assert.equal(demo.version, SCHEMA_VERSION);
});

test("缺少元信息字段会给出精确路径", () => {
  const chart = clone(demo);
  delete chart.meta.id;
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path === "meta.id"));
});

test("矛速度越界会被拒绝", () => {
  const chart = clone(demo);
  chart.components.find((c) => c.type === "spear").speed = 9999;
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path.endsWith(".speed")));
});

test("关键帧必须按时间升序", () => {
  const chart = clone(demo);
  chart.components.find((c) => c.type === "soul").keyframes = [
    { t: 2, x: 480 },
    { t: 1, x: 500 }
  ];
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path.includes("keyframes[1].t")));
});

test("黄矛参数会被校验并接受，缺省值可被补齐", () => {
  const chart = clone(demo);
  const s = chart.components.find((c) => c.type === "spear");
  s.kind = "reversal";
  delete s.color;
  const v = validateChart(chart);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const normalized = assertPlayable(chart);
  const rev = normalized.components.find((c) => c.id === s.id);
  assert.equal(rev.color, "#ffd447");
  assert.equal(rev.triggerDistance, 150);
  assert.equal(rev.pause, .45);
  assert.equal(rev.turnDuration, .55);
});

test("黄矛的触发距离/停顿/旋转时长越界会给出精确路径", () => {
  const chart = clone(demo);
  const s = chart.components.find((c) => c.type === "spear");
  s.kind = "reversal";
  s.triggerDistance = 999;
  s.pause = -1;
  s.turnDuration = 0;
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path.endsWith(".triggerDistance")));
  assert.ok(v.errors.some((e) => e.path.endsWith(".pause")));
  assert.ok(v.errors.some((e) => e.path.endsWith(".turnDuration")));
});

test("HP 大于上限会被拒绝", () => {
  const chart = clone(demo);
  const soul = chart.components.find((c) => c.type === "soul");
  soul.hp = soul.maxHp + 1;
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path.endsWith(".hp")));
});

test("灵魂必须位于战斗框内", () => {
  const chart = clone(demo);
  const soul = chart.components.find((c) => c.type === "soul");
  soul.x = 40;
  const v = validateChart(chart);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.message.includes("frame")));
});

test("合法示例能被 P1 引擎接受", () => {
  const chart = assertPlayable(demo);
  assert.equal(chart.meta.id, "first-beat");
  assert.ok(chart.components.some((c) => c.type === "soul"));
});

test("黄矛示例曲可被引擎接受并登记在曲目索引里", () => {
  const chart = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/reversal-demo.json", import.meta.url), "utf8"));
  const playable = assertPlayable(chart);
  assert.equal(playable.components.filter((c) => c.kind === "reversal").length, 4);
  const index = JSON.parse(fs.readFileSync(new URL("../rhythm/charts/index.json", import.meta.url), "utf8"));
  assert.ok(index.charts.some((c) => c.id === "reversal-demo"));
});
