import test from "node:test";
import assert from "node:assert/strict";

import { Renderer } from "../rhythm/js/core/renderer.js";
import { RhythmEngine, assertPlayable } from "../rhythm/js/core/engine.js";

/* 轻量 mock Canvas 2D 上下文：只记录渲染器用到的方法调用，不做真实绘制。 */
function createMockContext() {
  const calls = { createLinearGradient: 0, createRadialGradient: 0, fillRect: 0, drawImage: 0 };
  const ctx = {
    calls,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "round",
    shadowColor: "",
    shadowBlur: 0,
    font: "",
    textAlign: "center",
    textBaseline: "middle",
    filter: "",
    imageSmoothingEnabled: true,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillRect() {
      calls.fillRect += 1;
    },
    fillText() {},
    strokeText() {},
    setLineDash() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    strokeRect() {},
    createLinearGradient() {
      calls.createLinearGradient += 1;
      return { addColorStop() {} };
    },
    createRadialGradient() {
      calls.createRadialGradient += 1;
      return { addColorStop() {} };
    },
    drawImage() {
      calls.drawImage += 1;
    }
  };
  return ctx;
}

function createMockCanvas() {
  const ctx = createMockContext();
  return { width: 0, height: 0, getContext: () => ctx, _ctx: ctx };
}

/* Node 环境默认没有 OffscreenCanvas，这里装一个假实现，用于验证背景离屏缓存的创建与复用。 */
class FakeOffscreenCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this._ctx = createMockContext();
  }
  getContext() {
    return this._ctx;
  }
}
globalThis.OffscreenCanvas = FakeOffscreenCanvas;

/* 构造一个满足渲染器读取字段的最小引擎对象。 */
function makeEngine(overrides = {}) {
  return {
    fx: {},
    reducedMotion: false,
    frame: {
      x: 100, y: 80, w: 760, h: 440,
      px: 100, py: 80, pw: 760, ph: 440,
      shape: "rect", color: "#ffffff", lineWidth: 3, points: null
    },
    soul: { x: 480, y: 300, px: 480, py: 300, color: "#5cff8a", hp: 60, maxHp: 60 },
    shield: { angle: 0, width: Math.PI / 2, radius: 58 },
    spears: [],
    beams: [],
    particles: [],
    texts: [],
    images: [],
    judges: [],
    alpha: 1,
    time: 0,
    invincibleTimer: 0,
    hitFlash: 0,
    comboFlash: 0,
    blockPulse: 0,
    chart: { meta: { bpm: 120 } },
    ...overrides
  };
}

function minimalChart() {
  return assertPlayable({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id: "renderer-test",
      title: "渲染器测试",
      artist: "test",
      bpm: 120,
      offset: 0,
      duration: 3,
      difficulty: 1,
      audio: { kind: "synth", id: "renderer-test" }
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
    settings: {
      shield: { radius: 58, widthDeg: 90, transition: .01 },
      invincible: 1
    }
  });
}

test("最小引擎连续 draw 不抛错，且背景离屏缓存被帧间复用", () => {
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, { width: 960, height: 600, background: "#07070b" });
  const engine = makeEngine();

  renderer.draw(engine);
  const cachedFirst = renderer._bgCache;
  assert.ok(cachedFirst, "首帧应生成背景缓存");
  const linearGradientsFirst = canvas._ctx.calls.createLinearGradient;

  renderer.draw(engine);
  const cachedSecond = renderer._bgCache;
  const linearGradientsSecond = canvas._ctx.calls.createLinearGradient;

  assert.equal(cachedSecond.canvas, cachedFirst.canvas, "第二帧复用同一背景离屏画布");
  assert.ok(linearGradientsSecond <= linearGradientsFirst,
    `背景渐变被缓存，第二帧线性渐变调用不应增长（${linearGradientsFirst} → ${linearGradientsSecond}）`);
});

test("背景配置切换后缓存失效并重建", () => {
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, { width: 960, height: 600, background: "#07070b" });
  const engine = makeEngine();

  renderer.draw(engine);
  const before = renderer._bgCache.canvas;

  engine.fx.background = "#101020";
  renderer.draw(engine);
  const after = renderer._bgCache.canvas;

  assert.notEqual(after, before, "底色变化后应重建背景缓存");
});

test("resize 按 dpr 重设画布尺寸，dpr 上限为 2", () => {
  globalThis.window = { devicePixelRatio: 3 };
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, { width: 800, height: 500 });

  assert.equal(renderer.dpr, 2, "devicePixelRatio 超过 2 时截断为 2");
  assert.equal(canvas.width, 1600);
  assert.equal(canvas.height, 1000);

  renderer.stage.width = 640;
  renderer.stage.height = 480;
  renderer.resize();
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 960);
  delete globalThis.window;
});

test("reducedMotion 下跳过粒子绘制，阴影模糊减半", () => {
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, { width: 960, height: 600 });
  const engine = makeEngine({
    reducedMotion: true,
    particles: [{ x: 5, y: 6, size: 4, color: "#ffffff", life: 1, maxLife: 1 }]
  });

  renderer.draw(engine);
  // 直接验证粒子分支：减弱动效时不产生粒子填充矩形。
  const fillBefore = canvas._ctx.calls.fillRect;
  renderer.drawParticles(engine);
  assert.equal(canvas._ctx.calls.fillRect, fillBefore, "reducedMotion 下粒子不绘制");

  assert.equal(renderer._blur(16), 8, "减弱动效时阴影模糊减半");
  assert.equal(renderer._blur(5), 3, "小模糊值按比例减半");

  // 对照：未减弱动效时粒子应被绘制。
  renderer._reduceMotion = false;
  const normal = makeEngine({
    particles: [{ x: 5, y: 6, size: 4, color: "#ffffff", life: 1, maxLife: 1 }]
  });
  const fillNormal = canvas._ctx.calls.fillRect;
  renderer.drawParticles(normal);
  assert.ok(canvas._ctx.calls.fillRect > fillNormal, "普通模式下粒子正常绘制");
  assert.equal(renderer._blur(16), 16, "普通模式阴影模糊保持原值");
});

test("逐字文本行结果按 visibleCount 缓存，帧间复用", () => {
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, { width: 960, height: 600 });
  const text = {
    id: "t1", active: true, visibleCount: 3,
    text: "你好世界", size: 28, x: 480, y: 300, color: "#f5f5f5"
  };
  const engine = makeEngine({ texts: [text] });

  renderer.draw(engine);
  const first = renderer._linesFor(text);
  const second = renderer._linesFor(text);
  assert.equal(second, first, "相同 visibleCount 复用缓存的拆行结果");

  text.visibleCount = 5;
  const third = renderer._linesFor(text);
  assert.notEqual(third, first, "visibleCount 变化后重新计算");
  assert.deepEqual(third, ["你好世界"].slice(0, 1));
});

test("真实引擎推进后绘制一帧不抛错", () => {
  const canvas = createMockCanvas();
  const renderer = new Renderer(canvas, minimalChart().stage);
  const engine = new RhythmEngine(minimalChart());
  engine.advanceTo(.3);

  assert.doesNotThrow(() => renderer.draw(engine));
});
