/* ══════════════════════════════════════════════════════════════
 *  ZF ASMR · 场景模块自测（#4）
 *  校验：12 个场景结构完整、createAmbience 行为正常；不断言图片文件存在。
 *  运行：node --no-warnings tests/asmr/scenes.check.mjs
 * ══════════════════════════════════════════════════════════════ */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
function pathToFileURL(p) {
  return new URL("file://" + p.replace(/\\/g, "/"));
}
const scenesUrl = path.join(ROOT, "asmr", "js", "scenes.js");
const fxUrl = path.join(ROOT, "asmr", "js", "scene-fx.js");

const { SCENES, SCENE_LIST } = await import(pathToFileURL(scenesUrl).href);
const { SceneFX } = await import(pathToFileURL(fxUrl).href);

let pass = 0;
let fail = 0;
function step(name, fn) {
  try {
    fn();
    console.log("  ✔ " + name);
    pass++;
  } catch (e) {
    console.error("  ✘ " + name + "\n    " + ((e && e.stack) || e));
    fail++;
  }
}

// ── 假 WebAudio 环境 ──────────────────────────────────────────────────────

function fakeNode() {
  return {
    gain: { value: 0, setTargetAtTime() {}, cancelScheduledValues() {}, connect() {} },
    frequency: { value: 0 },
    Q: { value: 1 },
    type: "lowpass",
    connect() {},
    disconnect() {},
    start() {},
    stop() {},
  };
}

function fakeEnv() {
  return {
    ctx: {
      currentTime: 0,
      sampleRate: 44100,
      createGain: fakeNode,
      createBiquadFilter: fakeNode,
      createOscillator: fakeNode,
      createBufferSource: () => ({ buffer: null, loop: false, connect() {}, start() {}, stop() {} }),
      createBuffer: () => ({ getChannelData: () => new Float32Array(1024) }),
    },
    input: fakeNode(),
  };
}

// ── 结构校验 ──────────────────────────────────────────────────────────────

const PERIODS = ["day", "night"];
const WEATHERS = ["sunny", "light-rain", "moderate-rain", "heavy-rain", "thunderstorm", "snow"];
const MUSICS = ["none", "rain", "snow", "wind", "thunder"];

step("SCENES 共 12 项，且 SCENE_LIST 为同一引用", () => {
  assert.equal(SCENES.length, 12);
  assert.equal(SCENE_LIST, SCENES);
});

step("id / period / weather 一一对应且无重复", () => {
  const ids = new Set();
  for (const s of SCENES) {
    assert.ok(PERIODS.includes(s.period), `period 非法: ${s.period}`);
    assert.ok(WEATHERS.includes(s.weather), `weather 非法: ${s.weather}`);
    assert.equal(s.id, `${s.period}-${s.weather}`);
    assert.ok(!ids.has(s.id), `id 重复: ${s.id}`);
    ids.add(s.id);
  }
  assert.equal(ids.size, 12);
});

step("name 为「白天/夜晚 · 天气」中文格式", () => {
  for (const s of SCENES) {
    assert.match(s.name, /^(白天|夜晚) · (晴|小雨|中雨|大雨|雷雨|雪)$/, `name 格式: ${s.name}`);
  }
});

step("image 指向 ../scenes/<id>.webp 相对路径并带版本参数 ?v=", () => {
  for (const s of SCENES) {
    const [base, query] = s.image.split("?");
    assert.ok(base.includes("/scenes/"), `image 路径: ${s.image}`);
    assert.ok(base.endsWith(`${s.id}.webp`), `image 文件名: ${s.image}`);
    assert.match(query || "", /^v=\d+$/, `image 版本参数: ${s.image}`);
  }
});

step("music 取值合法", () => {
  for (const s of SCENES) {
    assert.ok(MUSICS.includes(s.music), `music 非法: ${s.music}`);
  }
});

step("createAmbience 为函数，返回完整 ToolInstance 并可启停", () => {
  for (const s of SCENES) {
    assert.equal(typeof s.createAmbience, "function", `${s.id} createAmbience`);
    const env = fakeEnv();
    const inst = s.createAmbience(env);
    assert.ok(inst, `${s.id} 返回实例`);
    for (const m of ["start", "stop", "setSpeed", "dispose"]) {
      assert.equal(typeof inst[m], "function", `${s.id}.${m}`);
    }
    inst.start();
    inst.setSpeed(1.2);
    inst.stop();
    inst.dispose();
  }
});

step("重复 start/stop 幂等不报错", () => {
  const env = fakeEnv();
  const inst = SCENES[0].createAmbience(env);
  inst.start();
  inst.start();
  inst.stop();
  inst.stop();
  inst.dispose();
});

step("SceneFX 原型方法齐全", () => {
  for (const m of ["resize", "start", "stop", "destroy", "setWeather", "flash"]) {
    assert.equal(typeof SceneFX.prototype[m], "function", `SceneFX.${m}`);
  }
});

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
