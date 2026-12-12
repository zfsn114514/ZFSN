import test from "node:test";
import assert from "node:assert/strict";
import { History } from "../rhythm/js/editor/store.js";
import { snapTime, formatTime } from "../rhythm/js/editor/waveform.js";

test("编辑器历史：撤销和重做返回对象，不会被二次 JSON.parse", () => {
  const h = new History();
  const a = { title: "A", keyframes: [] };
  const b = { title: "B", keyframes: [] };
  const c = { title: "C", keyframes: [] };
  h.push(JSON.stringify(a));
  h.push(JSON.stringify(b));
  const undone = h.undo(JSON.stringify(c));
  assert.deepEqual(undone, b);
  const redone = h.redo(JSON.stringify(undone));
  assert.deepEqual(redone, c);
});

test("编辑器节拍吸附会把时间吸到 1/4 拍网格", () => {
  // 120 BPM：一拍 0.5 秒，1/4 拍网格 0.125 秒。
  assert.equal(snapTime(.19, 120, 0, 1 / 4), .25);
  assert.equal(snapTime(.06, 120, 0, 1 / 4), 0);
  assert.equal(snapTime(.44, 120, 0, 1 / 4), .5);
});

test("编辑器时间格式稳定为 mm:ss.xx", () => {
  assert.equal(formatTime(0), "00:00.00");
  assert.equal(formatTime(65.5), "01:05.50");
});
