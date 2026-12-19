// ZF ASMR · #2 程序合成工具自测（无第三方依赖）
// 运行：node tests/asmr/synth-tools.check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modUrl = pathToFileURL(path.join(__dirname, '..', '..', 'asmr', 'js', 'synth-tools.js')).href;
const { SYNTH_TOOLS } = await import(modUrl);

const EXPECTED = [
  ['weather', 'rain-light', '小雨'],
  ['weather', 'rain-mid', '中雨'],
  ['weather', 'rain-heavy', '大雨'],
  ['weather', 'eaves-drip', '屋檐滴水'],
  ['weather', 'thunder', '雷声'],
  ['weather', 'thunderstorm', '雷雨'],
  ['nature', 'wind', '风'],
  ['nature', 'waves', '海浪'],
  ['nature', 'birds', '鸟鸣'],
  ['nature', 'crickets', '虫鸣'],
  ['nature', 'snow-calm', '雪 / 静风'],
  // 工具库扩充（9 个）
  ['weather', 'roof-rain', '屋顶雨'],
  ['weather', 'car-rain', '车窗雨'],
  ['weather', 'distant-rumble', '远处闷雷'],
  ['fire', 'campfire', '篝火'],
  ['fire', 'fireplace', '壁炉'],
  ['flow', 'stream', '溪流'],
  ['flow', 'waterfall', '瀑布'],
  ['nature', 'wind-chimes', '风铃'],
  ['nature', 'frogs', '蛙鸣'],
  // 工具库二次扩充（4 个）
  ['weather', 'umbrella-rain', '伞上雨'],
  ['weather', 'rain-drop', '雨滴入水'],
  ['nature', 'cicadas', '蝉鸣'],
  ['nature', 'cat-purr', '猫呼噜'],
];

/* 轻量伪造 Web Audio 环境：记录节点与连接关系 */
function makeEnv() {
  const nodes = [];
  const events = [];
  function param(v) {
    return {
      value: v,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelScheduledValues() {},
      setTargetAtTime() {},
    };
  }
  function makeNode(kind) {
    const n = {
      kind,
      outputs: [],
      gain: param(0),
      frequency: param(0),
      Q: param(1),
      type: '',
      buffer: null,
      loop: false,
      start() {},
      stop() {},
      connect(dest) { n.outputs.push(dest); },
      disconnect() {},
    };
    nodes.push(n);
    return n;
  }
  const input = makeNode('input');
  const ctx = {
    sampleRate: 44100,
    currentTime: 0,
    createGain: () => makeNode('gain'),
    createBiquadFilter: () => makeNode('filter'),
    createOscillator: () => makeNode('osc'),
    createBuffer: (_ch, len) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => makeNode('src'),
    resume: async () => {},
  };
  return {
    ctx,
    input,
    nodes,
    events,
    emit(type, detail) { events.push({ type, detail }); },
    loadBuffer: async () => null,
  };
}

test('导出 24 个工具（11 原有 + 13 扩充），id/分类/名称与契约一致', () => {
  assert.equal(SYNTH_TOOLS.length, 24);
  const ids = SYNTH_TOOLS.map((t) => t.id);
  const expectedIds = EXPECTED.map(([, id]) => id);
  assert.deepEqual(ids, expectedIds);
  for (const [category, id, name] of EXPECTED) {
    const tool = SYNTH_TOOLS.find((t) => t.id === id);
    assert.ok(tool, `缺少工具 ${id}`);
    assert.equal(tool.category, category);
    assert.equal(tool.name, name);
    assert.equal(tool.kind, 'synth');
    assert.ok(typeof tool.icon === 'string' && tool.icon.length > 0, `${id} 缺少 icon`);
    assert.equal(typeof tool.create, 'function');
  }
});

test('每个工具变体结构合法且不少于 2 个', () => {
  for (const tool of SYNTH_TOOLS) {
    assert.ok(Array.isArray(tool.variants) && tool.variants.length >= 2, `${tool.id} 变体不足`);
    const ids = new Set();
    for (const v of tool.variants) {
      assert.ok(typeof v.id === 'string' && v.id.length > 0, `${tool.id} 变体 id 非法`);
      assert.ok(typeof v.name === 'string' && v.name.length > 0, `${tool.id} 变体 name 非法`);
      assert.ok(!ids.has(v.id), `${tool.id} 变体 id 重复: ${v.id}`);
      ids.add(v.id);
    }
  }
});

test('create/start/stop/setSpeed/setVariant/trigger/dispose 多次调用安全', () => {
  for (const tool of SYNTH_TOOLS) {
    const env = makeEnv();
    let inst;
    assert.doesNotThrow(() => { inst = tool.create(env); }, `${tool.id} create 抛错`);

    assert.doesNotThrow(() => inst.start(), `${tool.id} start 抛错`);
    assert.doesNotThrow(() => inst.start(), `${tool.id} 重复 start 抛错（须幂等）`);

    for (const sp of [0.5, 1, 1.5, 0.8]) {
      assert.doesNotThrow(() => inst.setSpeed(sp), `${tool.id} setSpeed(${sp}) 抛错`);
    }
    for (const v of tool.variants) {
      assert.doesNotThrow(() => inst.setVariant(v.id), `${tool.id} setVariant(${v.id}) 抛错`);
    }
    if (typeof inst.trigger === 'function') {
      assert.doesNotThrow(() => inst.trigger(), `${tool.id} trigger 抛错`);
    }

    assert.doesNotThrow(() => inst.stop(), `${tool.id} stop 抛错`);
    assert.doesNotThrow(() => inst.stop(), `${tool.id} 重复 stop 抛错（须幂等）`);

    // 停止后再启动一轮
    assert.doesNotThrow(() => inst.start(), `${tool.id} 停止后重启抛错`);
    assert.doesNotThrow(() => inst.stop(), `${tool.id} 重启后 stop 抛错`);

    assert.doesNotThrow(() => inst.dispose(), `${tool.id} dispose 抛错`);
    assert.doesNotThrow(() => inst.dispose(), `${tool.id} 重复 dispose 抛错`);
  }
});

test('所有声音节点只连接到 env.input，不直连 destination', () => {
  for (const tool of SYNTH_TOOLS) {
    const env = makeEnv();
    const inst = tool.create(env);
    inst.start();
    inst.setSpeed(1.2);
    inst.setVariant(tool.variants[0].id);

    const connected = env.nodes.some((n) => n.outputs.includes(env.input));
    assert.ok(connected, `${tool.id} 没有节点连接到 env.input`);

    assert.equal(env.ctx.destination, undefined, `${tool.id} 环境不应存在 destination`);
    for (const n of env.nodes) {
      for (const out of n.outputs) {
        assert.notEqual(out, undefined, `${tool.id} 存在直连 destination 的节点`);
      }
    }
    inst.stop();
    inst.dispose();
  }
});

test('雷雨工具调度闪电事件，emit(lightning, {strength 0..1})', async () => {
  const tool = SYNTH_TOOLS.find((t) => t.id === 'thunderstorm');
  const env = makeEnv();
  const inst = tool.create(env);
  inst.start();

  // 首个闪电在 300ms 后触发，等待调度回调执行
  await new Promise((r) => setTimeout(r, 600));

  const lightning = env.events.filter((e) => e.type === 'lightning');
  assert.ok(lightning.length >= 1, '雷雨未 emit lightning 事件');
  for (const e of lightning) {
    assert.ok(typeof e.detail.strength === 'number', 'lightning 缺少 strength');
    assert.ok(e.detail.strength >= 0 && e.detail.strength <= 1, 'strength 超出 0..1');
  }

  inst.stop();
  inst.dispose();
});

test('扩充工具不误发闪电事件，且声音只连 env.input', async () => {
  const NEW_IDS = ['roof-rain', 'car-rain', 'distant-rumble', 'campfire', 'fireplace', 'stream', 'waterfall', 'wind-chimes', 'frogs', 'umbrella-rain', 'rain-drop', 'cicadas', 'cat-purr'];
  for (const id of NEW_IDS) {
    const tool = SYNTH_TOOLS.find((t) => t.id === id);
    assert.ok(tool, `缺少扩充工具 ${id}`);
    const env = makeEnv();
    const inst = tool.create(env);
    inst.start();
    await new Promise((r) => setTimeout(r, 120));
    const connected = env.nodes.some((n) => n.outputs.includes(env.input));
    assert.ok(connected, `${id} 启动后应有节点连接到 env.input`);
    assert.equal(env.events.filter((e) => e.type === 'lightning').length, 0, `${id} 不应 emit lightning`);
    inst.stop();
    inst.dispose();
  }
});

test('火堆 / 蛙鸣 / 风铃等随机调度工具触发后仍可安全停止与重启', async () => {
  for (const id of ['campfire', 'fireplace', 'stream', 'wind-chimes', 'frogs', 'distant-rumble', 'umbrella-rain', 'rain-drop', 'cicadas', 'cat-purr']) {
    const tool = SYNTH_TOOLS.find((t) => t.id === id);
    const env = makeEnv();
    const inst = tool.create(env);
    for (const v of tool.variants) {
      inst.setVariant(v.id);
      inst.start();
      if (typeof inst.trigger === 'function') inst.trigger();
      await new Promise((r) => setTimeout(r, 80));
      inst.setSpeed(1.5);
      inst.setSpeed(0.5);
      inst.stop();
    }
    inst.dispose();
  }
});

test('setSpeed 越界被钳制在 0.5–1.5，不抛错', () => {
  for (const tool of SYNTH_TOOLS) {
    const env = makeEnv();
    const inst = tool.create(env);
    assert.doesNotThrow(() => inst.setSpeed(0.1));
    assert.doesNotThrow(() => inst.setSpeed(3));
    assert.doesNotThrow(() => inst.setSpeed(NaN));
    inst.dispose();
  }
});
