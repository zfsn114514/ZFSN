import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { assertPlayable } from "../rhythm/js/core/engine.js";

const md = fs.readFileSync(new URL("../rhythm/DATA.md", import.meta.url), "utf8");
const blocks = [...md.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
const charts = blocks.filter((b) => b && b.schema === "zfsn.rhythm.chart" && b.meta && typeof b.meta.id === "string");

test("DATA.md 至少包含最小谱、黄矛谱、光束炮+文字谱三个完整示例", () => {
  const ids = charts.map((c) => c.meta?.id);
  assert.ok(ids.includes("minimal"));
  assert.ok(ids.includes("reversal-example"));
  assert.ok(ids.includes("beam-example"));
  assert.ok(charts.length >= 3);
});

test("DATA.md 中的完整示例都能通过 schema 与引擎入口校验", () => {
  for (const chart of charts) {
    const playable = assertPlayable(chart);
    assert.ok(playable.components.some((c) => c.type === "soul"));
  }
});
