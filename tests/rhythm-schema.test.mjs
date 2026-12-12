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

test("P1 引擎拒绝尚未实现的黄矛", () => {
  const chart = clone(demo);
  chart.components.find((c) => c.type === "spear").kind = "reversal";
  assert.throws(() => assertPlayable(chart), /reversal/);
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
