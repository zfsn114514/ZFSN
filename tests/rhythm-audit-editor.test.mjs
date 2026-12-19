import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { History, cleanChartId, isValidChartId, CHART_ID_RE } from "../rhythm/js/editor/store.js";
import { extractPeaks, snapTime, formatTime } from "../rhythm/js/editor/waveform.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const readEditor = (rel) => fs.readFileSync(path.join(here, "..", "rhythm", rel), "utf8");

/* ---------- History：快照去重、limit、撤销/重做 ---------- */

test("History：连续推入相同快照只保留一条", () => {
  const h = new History();
  h.push(JSON.stringify({ v: 1 }));
  h.push(JSON.stringify({ v: 1 }));
  h.push(JSON.stringify({ v: 1 }));
  assert.equal(h.undoStack.length, 1);
});

test("History：超出 limit 时淘汰最旧快照，重做栈被清空", () => {
  const h = new History(3);
  for (let i = 0; i < 5; i++) h.push(JSON.stringify({ i }));
  assert.equal(h.undoStack.length, 3);
  assert.deepEqual(JSON.parse(h.undoStack[0]), { i: 2 });
  assert.equal(h.redoStack.length, 0);
});

test("History：undo/redo 往返不丢数据，当前状态正确入栈", () => {
  const h = new History();
  h.push(JSON.stringify({ v: "A" }));
  h.push(JSON.stringify({ v: "B" }));
  const undone = h.undo(JSON.stringify({ v: "C" }));
  assert.deepEqual(undone, { v: "B" });
  const redone = h.redo(JSON.stringify(undone));
  assert.deepEqual(redone, { v: "C" });
  assert.equal(h.canUndo, true);
  assert.equal(h.canRedo, false);
});

test("History：clear 后不可撤销也不可重做", () => {
  const h = new History();
  h.push(JSON.stringify({ v: 1 }));
  h.clear();
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, false);
  assert.equal(h.undo({ v: 2 }), null);
});

/* ---------- 谱面 ID 清理与校验 ---------- */

test("cleanChartId：非法字符替换为连字符并转小写，空值回退 chart", () => {
  assert.equal(cleanChartId("My Chart!"), "my-chart");
  assert.equal(cleanChartId("  ---ABC  "), "abc");
  // 首字符必须是字母/数字：下划线开头也要清理，否则过不了 schema 校验
  assert.equal(cleanChartId("__abc"), "abc");
  assert.equal(cleanChartId("_"), "chart");
  assert.equal(cleanChartId(""), "chart");
  assert.equal(cleanChartId(null), "chart");
  assert.equal(cleanChartId("用户中文"), "chart");
});

test("高分屏波形位图放大后 CSS 宽度锁回逻辑宽度，避免布局错位", () => {
  const src = readEditor("js/editor/waveform.js");
  assert.ok(src.includes("canvas.style.width"), "波形画布缺少 CSS 逻辑宽度锁定");
  assert.ok(src.includes("canvas.style.width = `${w}px`"), "应把 CSS 宽度设为逻辑像素宽度 w");
});

test("时间轴选中关键帧高亮会触发静态层重绘", () => {
  const src = readEditor("js/editor/editor.js");
  const hit = src.match(/state\.selectedKeyframe = best;\s*\n\s*state\.timelineStaticDirty = true;[\s\S]{0,400}drawTimeline\(\)/)?.[0] || "";
  assert.ok(hit.includes("timelineStaticDirty = true"), "选中关键帧后未标记静态层失效");
});

test("cleanChartId：长度截断到 64 位", () => {
  const long = "a".repeat(80);
  assert.equal(cleanChartId(long).length, 64);
});

test("isValidChartId：与 schema ID 规则一致", () => {
  assert.equal(isValidChartId("rhythm-1_2"), true);
  assert.equal(isValidChartId("123"), true);
  assert.equal(isValidChartId("UPPER"), false);
  assert.equal(isValidChartId("-abc"), false);
  assert.equal(isValidChartId("abc!"), false);
  assert.equal(CHART_ID_RE.test("a".repeat(64)), true);
  assert.equal(CHART_ID_RE.test("a".repeat(65)), false);
});

/* ---------- 波形峰值提取 ---------- */

test("extractPeaks：空/缺失音频返回全零且长度为 2×bins", () => {
  const out = extractPeaks(null, 8);
  assert.equal(out.length, 16);
  assert.ok([...out].every((v) => v === 0));
  const out2 = extractPeaks({ getChannelData: () => new Float32Array(0) }, 8);
  assert.equal(out2.length, 16);
});

test("extractPeaks：min 不大于 max，幅值落在 [-1,1]", () => {
  const data = new Float32Array(256);
  for (let i = 0; i < data.length; i++) data[i] = Math.sin(i / 4) * 0.8;
  const out = extractPeaks({ getChannelData: () => data }, 16);
  for (let i = 0; i < 16; i++) {
    const min = out[i * 2];
    const max = out[i * 2 + 1];
    assert.ok(min <= max);
    assert.ok(min >= -1 && max <= 1);
  }
});

/* ---------- 吸附与时间格式回归 ---------- */

test("snapTime：吸附到 1/4 拍网格并保留偏移", () => {
  assert.equal(snapTime(.19, 120, 0, 1 / 4), .25);
  assert.equal(snapTime(.06, 120, 0, 1 / 4), 0);
  assert.equal(snapTime(1.0, 120, .5, 1 / 4), 1.0);
});

test("formatTime：非负数、两位分秒", () => {
  assert.equal(formatTime(0), "00:00.00");
  assert.equal(formatTime(-5), "00:00.00");
  assert.equal(formatTime(65.5), "01:05.50");
});

/* ---------- editor.html 静态可访问性约束 ---------- */

test("editor.html：五个分隔条均带 separator 角色、方向、tabindex 和 aria 数值范围", () => {
  const html = readEditor("editor.html");
  const handles = html.match(/<div class="editor-resizer[^"]*"[^>]*>/g) || [];
  assert.equal(handles.length, 5);
  for (const h of handles) {
    assert.match(h, /role="separator"/);
    assert.match(h, /aria-orientation="(vertical|horizontal)"/);
    assert.match(h, /tabindex="0"/);
    assert.match(h, /aria-valuemin="\d+"/);
    assert.match(h, /aria-valuemax="\d+"/);
    assert.match(h, /aria-valuenow="\d+"/);
    assert.match(h, /aria-label="[^"]+"/);
  }
});

test("editor.html：舞台/波形/时间轴画布都有 role 和可读名称", () => {
  const html = readEditor("editor.html");
  for (const id of ["stage", "wave", "timeline"]) {
    const tag = html.match(new RegExp(`<canvas id="${id}"[^>]*>`))[0];
    assert.match(tag, /role="img"/, `${id} 缺少 role="img"`);
    assert.match(tag, /aria-label="[^"]+"/, `${id} 缺少 aria-label`);
  }
});

test("editor.html：状态区带 aria-live，资源引用带版本号避免旧缓存", () => {
  const html = readEditor("editor.html");
  assert.match(html, /id="editor-status"[^>]*aria-live="polite"/);
  assert.match(html, /editor\.css\?v=20261219a/);
  assert.match(html, /editor\.js\?v=20261219a/);
});

/* ---------- editor.js 静态约束：不得引用已删除的状态/元素 ---------- */

test("editor.js：清理掉未使用的元素引用与历史字段", () => {
  const js = readEditor(path.join("js", "editor", "editor.js"));
  for (const forbidden of ["els.library", "state.lastWaveKey", "state.dragBefore", "baseWaveKey"]) {
    assert.equal(js.includes(forbidden), false, `仍残留 ${forbidden}`);
  }
});
