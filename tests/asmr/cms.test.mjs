// ZF ASMR · CMS 前台消费模块单测（node:test，无第三方依赖）
// 覆盖：resolveTools 隐藏/排序/覆盖/变体规范化/自定义工具/静态兜底；
// resolveCategories 隐藏过滤与回退；applySceneConfig 隐藏/内置覆盖/自定义场景/回退；
// parseCmsContent 归一化；loadCmsConfig 网络成功 → 离线缓存 → null 回退链。
// 运行：node --no-warnings tests/asmr/cms.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveTools,
  resolveCategories,
  applySceneConfig,
  parseCmsContent,
  applyCmsContent,
  loadCmsConfig,
  getCachedConfig,
  getCmsConfig,
} from '../../asmr/js/cms.js';

// ── 环境 mock ────────────────────────────────────────────────────────

function installLocalStorage(initial = {}) {
  const store = { ...initial };
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  return store;
}

const noopInstance = () => ({ start() {}, stop() {}, setSpeed() {}, dispose() {} });

function fakePlaybackEnv() {
  const loaded = [];
  const sources = [];
  const events = [];
  const ctx = {
    currentTime: 0,
    createBufferSource() {
      const s = {
        buffer: null, loop: false, playbackRate: { value: 1 }, onended: null,
        connect() {}, disconnect() {}, start() {}, stop() {},
      };
      sources.push(s);
      return s;
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() {}, disconnect() {},
      };
    },
  };
  return {
    ctx, input: {}, loaded, sources, events,
    loadBuffer: async (url) => { loaded.push(url); return { duration: 4 }; },
    emit: (type, detail) => events.push({ type, detail }),
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

const staticTools = [
  { id: 'rain-light', name: '小雨', icon: '🌦', desc: '静态雨声', category: 'weather', nsfw: false, kind: 'synth', builtin: true, create: noopInstance },
  {
    id: 'ear-pick', name: '耳勺', icon: '🥄', desc: '静态耳勺', category: 'pleasure', nsfw: false,
    kind: 'sample', builtin: true, variants: [{ id: 'a', name: '标准' }],
    audio: { a: { file: '../audio/ear/ear_pick/ear_pick-01.mp3', loop: true } }, create: noopInstance,
  },
  {
    id: 'whisper-random', name: '随机耳语', category: 'whisper', kind: 'sample',
    special: 'random-whisper', builtin: true, variants: [], audio: {}, pool: ['clip'],
    create() { return { pick: true }; },
  },
  { id: 'speaker', name: '小音箱', category: 'device', kind: 'synth', builtin: true, create: noopInstance },
];

const sampleConfig = {
  version: 'v1-test', updatedAt: 1700000000000,
  categories: [
    { id: 'weather', name: '雨 / 雷', icon: '🌧', hidden: false, nsfw: false, builtin: true },
    { id: 'pleasure', name: '掏耳朵', icon: '👂', hidden: false, nsfw: false, builtin: true },
    { id: 'hidden-cat', name: '隐藏分类', icon: '🗂', hidden: true, nsfw: false },
    { id: 'whisper', name: '耳语', icon: '🤫', hidden: false, nsfw: false, builtin: true },
    { id: 'device', name: '设备', icon: '🔊', hidden: false, nsfw: false, builtin: true },
  ],
  tools: [
    {
      id: 'ear-pick', name: '耳勺·改', icon: '🪥', desc: '配置覆盖描述', category: 'pleasure', nsfw: false,
      order: 1, hidden: false, defaultVolume: 0.66, defaultSpeed: 1.1, kind: 'sample', source: 'sample',
      builtin: true, variants: [
        { id: 'a', name: '标准', src: '/asmr/audio/ear/ear_pick/ear_pick-01.mp3', loop: true, loopStart: null, loopEnd: null, gain: 1, note: '' },
        { id: 'b', name: '新变体', src: '/asmr/audio/ear/ear_pick/ear_pick-02.mp3', loop: false, loopStart: 0.2, loopEnd: 1.4, gain: 1.5, note: '备选' },
      ],
    },
    {
      id: 'rain-light', name: '小雨·改', icon: '🌦', desc: '', category: 'weather', nsfw: false,
      order: 0, hidden: false, defaultVolume: 0.5, defaultSpeed: 1, kind: 'synth', source: 'synth', builtin: true, variants: [],
    },
    {
      id: 'hidden-tool', name: '隐藏工具', icon: '🙈', category: 'weather', hidden: true,
      kind: 'sample', source: 'sample', builtin: false, variants: [],
    },
    {
      id: 'custom-abcdef123456', name: '我的自定义', icon: '🎵', desc: '自定义工具', category: 'pleasure', nsfw: false,
      order: 2, hidden: false, defaultVolume: 0.8, defaultSpeed: 1, kind: 'sample', source: 'custom', builtin: false,
      variants: [
        { id: 'v1', name: '音频一', src: '/api/asmr/uploads/u1/file', loop: true, loopStart: null, loopEnd: null, gain: 1, note: '' },
      ],
    },
  ],
  scenes: [
    { id: 'day-sunny', name: '白天·晴', period: 'day', weather: 'sunny', image: '/asmr/scenes/day-sunny.webp?v=1', hidden: false, order: 0, builtin: true },
    { id: 'night-thunderstorm', name: '夜晚·雷雨', period: 'night', weather: 'thunderstorm', image: '/asmr/scenes/night-thunderstorm.webp?v=1', hidden: false, order: 1, builtin: true },
    { id: 'scene-hidden', name: '隐藏场景', period: 'day', weather: 'snow', image: '', hidden: true, order: 2, builtin: false },
    { id: 'scene-xyz1234567890', name: '自定义雨夜', period: 'night', weather: 'heavy-rain', image: '/api/asmr/scenes/scene-xyz1234567890/image?v=1', hidden: false, order: 3, builtin: false },
  ],
  content: {
    siteTitle: 'ZF ASMR · 测试标题',
    brandTitle: 'ZF <em>ASMR</em>',
    brandSubtitle: 'ZFSN // TEST',
    workspaceHint: '测试提示',
    ageTitle: '🔞 18+ 确认',
    ageText: '测试 NSFW 文案',
    credits: '测试底图来源',
    onboardingTitle: '🧭 测试引导',
    onboardingSteps: [
      { icon: '🖱️', title: '第 1 步', body: '引导正文一', sub: '补充一' },
      { icon: '🎯', title: '第 2 步', body: '引导正文二', sub: '补充二' },
    ],
  },
};

const staticScenes = [
  { id: 'day-sunny', period: 'day', weather: 'sunny', name: '白天 · 晴', image: '/asmr/scenes/day-sunny.webp?v=20261219', music: 'none', createAmbience() { return { amb: 'air' }; } },
  { id: 'night-thunderstorm', period: 'night', weather: 'thunderstorm', name: '夜晚 · 雷雨', image: '/asmr/scenes/night-thunderstorm.webp?v=20261219', music: 'thunder', createAmbience() { return { amb: 'thunder' }; } },
  { id: 'day-snow', period: 'day', weather: 'snow', name: '白天 · 雪', image: '/asmr/scenes/day-snow.webp?v=20261219', music: 'snow', createAmbience() { return { amb: 'snow' }; } },
];

// ── resolveTools ─────────────────────────────────────────────────────

describe('resolveTools', () => {
  test('config 为 null 时原样返回静态工具副本', () => {
    const out = resolveTools(staticTools, null);
    assert.equal(out.length, staticTools.length);
    assert.deepEqual(out.map((t) => t.id), staticTools.map((t) => t.id));
    assert.notEqual(out[0], staticTools[0], '应返回副本而非原引用');
  });

  test('按配置顺序排序、过滤 hidden，覆盖名称/图标/描述/分类/NSFW/默认音量速度', () => {
    const out = resolveTools(staticTools, sampleConfig);
    const ids = out.map((t) => t.id);
    assert.deepEqual(ids, ['ear-pick', 'rain-light', 'custom-abcdef123456', 'whisper-random', 'speaker']);
    // hidden-tool 被过滤
    assert.ok(!ids.includes('hidden-tool'));

    const rain = out.find((t) => t.id === 'rain-light');
    assert.equal(rain.name, '小雨·改');
    assert.equal(rain.category, 'weather');
    assert.equal(rain.nsfw, false);
    assert.equal(rain.defaultVolume, 0.5);
    assert.equal(rain.defaultSpeed, 1);
    // desc 为空 → 保留静态描述
    assert.equal(rain.desc, '静态雨声');
    // 静态 synth 的 create 保留
    assert.equal(rain.create, staticTools[0].create);

    const pick = out.find((t) => t.id === 'ear-pick');
    assert.equal(pick.name, '耳勺·改');
    assert.equal(pick.icon, '🪥');
    assert.equal(pick.desc, '配置覆盖描述');
    assert.equal(pick.defaultVolume, 0.66);
    assert.equal(pick.defaultSpeed, 1.1);
    assert.equal(pick.kind, 'sample');
  });

  test('素材变体规范化：src/loop/loopStart/loopEnd/gain 保留，非法区间回退 null', () => {
    const out = resolveTools(staticTools, sampleConfig);
    const pick = out.find((t) => t.id === 'ear-pick');
    assert.equal(pick.variants.length, 2);
    const [a, b] = pick.variants;
    assert.equal(a.src, '/asmr/audio/ear/ear_pick/ear_pick-01.mp3');
    assert.equal(a.loop, true);
    assert.equal(a.gain, 1);
    assert.equal(a.loopStart, null);
    assert.equal(b.loop, false);
    assert.equal(b.loopStart, 0.2);
    assert.equal(b.loopEnd, 1.4);
    assert.equal(b.gain, 1.5);
    // audio 映射同步重建，供既有实例读取
    assert.equal(pick.audio.a.file, a.src);
    assert.equal(pick.audio.b.loopStart, 0.2);
  });

  test('自定义工具生成 sample 工具对象，使用通用音频实例，不依赖 library', () => {
    const out = resolveTools(staticTools, sampleConfig);
    const custom = out.find((t) => t.id === 'custom-abcdef123456');
    assert.ok(custom, '自定义工具应出现在列表中');
    assert.equal(custom.kind, 'sample');
    assert.equal(custom.source, 'custom');
    assert.equal(custom.builtin, false);
    assert.equal(custom.variants.length, 1);
    assert.equal(custom.variants[0].src, '/api/asmr/uploads/u1/file');
    assert.equal(typeof custom.create, 'function');
    // 通用实例接口完整
    const inst = custom.create({ ctx: {}, input: {}, loadBuffer: async () => ({ duration: 3 }) });
    for (const m of ['start', 'stop', 'setSpeed', 'setVariant', 'dispose']) {
      assert.equal(typeof inst[m], 'function', `实例缺少 ${m}`);
    }
  });

  test('random-whisper 特殊工具保留静态 create / pool，不套用通用素材实例', () => {
    const out = resolveTools(staticTools, sampleConfig);
    const rw = out.find((t) => t.id === 'whisper-random');
    assert.equal(rw.special, 'random-whisper');
    assert.equal(rw.create, staticTools[2].create);
    assert.deepEqual(rw.pool, ['clip']);
    assert.deepEqual(rw.variants, []);
  });

  test('配置缺失的静态工具追加到末尾（旧缓存兜底，不隐藏）', () => {
    const out = resolveTools(staticTools, sampleConfig);
    const tail = out.slice(-2).map((t) => t.id);
    assert.deepEqual(tail, ['whisper-random', 'speaker']);
  });

  test('变体 src 为空的自定义工具被丢弃', () => {
    const cfg = {
      tools: [{ id: 'custom-bad', name: '坏工具', kind: 'sample', source: 'custom', variants: [{ id: 'x', src: '' }] }],
      categories: [], scenes: [],
    };
    const out = resolveTools(staticTools, cfg);
    assert.ok(!out.some((t) => t.id === 'custom-bad'));
  });

  test('配置显式隐藏的内置工具不会被静态兜底补回', () => {
    const cfg = {
      tools: [
        { id: 'ear-pick', name: '耳勺', kind: 'sample', source: 'sample', hidden: true, variants: [] },
        { id: 'rain-light', name: '小雨', kind: 'synth', source: 'synth', variants: [] },
      ],
      categories: [], scenes: [],
    };
    const out = resolveTools(staticTools, cfg);
    const ids = out.map((t) => t.id);
    assert.ok(!ids.includes('ear-pick'), 'hidden 内置工具不应出现');
    assert.ok(ids.includes('rain-light'));
    // speaker / whisper-random 未在配置中 → 静态兜底追加
    assert.ok(ids.includes('speaker'));
    assert.ok(ids.includes('whisper-random'));
  });
});

// ── 随机变体 ─────────────────────────────────────────────────────────

describe('randomVariant', () => {
  const randConfig = {
    categories: [],
    scenes: [],
    tools: [
      {
        id: 'rand-tool', name: '随机工具', kind: 'sample', category: 'pleasure', randomVariant: true,
        variants: [
          { id: 'a', name: 'A', src: '/asmr/a.mp3', loop: true },
          { id: 'b', name: 'B', src: '/asmr/b.mp3', loop: true },
          { id: 'c', name: 'C', src: '/asmr/c.mp3', loop: true },
        ],
      },
      { id: 'rain-light', name: '小雨', kind: 'synth', randomVariant: true, variants: [] },
      { id: 'whisper-random', name: '随机耳语', kind: 'sample', special: 'random-whisper', randomVariant: true, variants: [] },
    ],
  };

  test('resolveTools 仅素材工具透传 randomVariant，合成/随机耳语强制 false', () => {
    const out = resolveTools(staticTools, randConfig);
    assert.equal(out.find((t) => t.id === 'rand-tool').randomVariant, true);
    assert.equal(out.find((t) => t.id === 'rain-light').randomVariant, false);
    assert.equal(out.find((t) => t.id === 'whisper-random').randomVariant, false);
  });

  test('每次起播随机抽变体且不连续重复，手动 setVariant 后锁定，解锁后恢复随机', async () => {
    const origRandom = Math.random;
    Math.random = () => 0;
    try {
      const tool = resolveTools([], randConfig).find((t) => t.id === 'rand-tool');
      const env = fakePlaybackEnv();
      const inst = tool.create(env);

      inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/a.mp3', '首次随机抽到 a');
      assert.equal(env.events.at(-1).type, 'variant');
      assert.equal(env.events.at(-1).detail.variant, 'a');

      inst.stop(); inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/b.mp3', '第二次避开上一次，抽到 b');

      inst.stop(); inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/a.mp3', '第三次避开 b，抽到 a');

      inst.setVariant('c');
      assert.equal(env.loaded.at(-1), '/asmr/c.mp3', '手动点选立即切到 c');
      inst.stop(); inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/c.mp3', '手动选后锁定，重播/再次起播不再随机');
      assert.equal(inst.unlockRandom instanceof Function, true);

      inst.stop(); inst.unlockRandom(); inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/b.mp3', '解锁后恢复随机（避开上一次随机 a，抽到 b）');
      inst.dispose();
    } finally {
      Math.random = origRandom;
    }
  });

  test('显式 setVariant 在执行 start 前也会锁定（预设/房间指定优先）', async () => {
    const origRandom = Math.random;
    Math.random = () => 0;
    try {
      const tool = resolveTools([], randConfig).find((t) => t.id === 'rand-tool');
      const env = fakePlaybackEnv();
      const inst = tool.create(env);
      inst.setVariant('c');
      inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/c.mp3', '显式指定变体不随机');
      inst.stop(); inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/c.mp3', '显式指定变体锁链，再次起播保持 c');
      inst.dispose();
    } finally {
      Math.random = origRandom;
    }
  });

  test('非循环素材自动重播时也重抽变体', async () => {
    const origRandom = Math.random;
    Math.random = () => 0;
    try {
      const cfg = {
        categories: [], scenes: [],
        tools: [{
          id: 'replay-tool', name: '重播工具', kind: 'sample', randomVariant: true,
          variants: [
            { id: 'a', name: 'A', src: '/asmr/x.mp3', loop: false },
            { id: 'b', name: 'B', src: '/asmr/y.mp3', loop: false },
          ],
        }],
      };
      const tool = resolveTools([], cfg).find((t) => t.id === 'replay-tool');
      const env = fakePlaybackEnv();
      const inst = tool.create(env);
      inst.start(); await flush();
      assert.equal(env.loaded.at(-1), '/asmr/x.mp3');
      const src = env.sources.at(-1);
      src.onended();
      await new Promise((r) => setTimeout(r, 320));
      assert.equal(env.loaded.at(-1), '/asmr/y.mp3', '非循环播完自动重播应重新随机');
      inst.dispose();
    } finally {
      Math.random = origRandom;
    }
  });
});

// ── resolveCategories ──────────────────────────────────────────────────

describe('resolveCategories', () => {
  test('过滤 hidden，映射 id/name/icon/nsfw/builtin', () => {
    const cats = resolveCategories(sampleConfig, []);
    const ids = cats.map((c) => c.id);
    assert.deepEqual(ids, ['weather', 'pleasure', 'whisper', 'device']);
    const weather = cats.find((c) => c.id === 'weather');
    assert.equal(weather.name, '雨 / 雷');
    assert.equal(weather.icon, '🌧');
    assert.equal(weather.nsfw, false);
    assert.equal(weather.builtin, true);
  });

  test('config 为 null 时回退静态分类副本', () => {
    const staticCats = [{ id: 'scene', name: '场景', icon: '🌄' }, { id: 'device', name: '设备', icon: '🔊' }];
    const cats = resolveCategories(null, staticCats);
    assert.deepEqual(cats, staticCats);
    assert.notEqual(cats[0], staticCats[0]);
  });
});

// ── applySceneConfig ──────────────────────────────────────────────────

describe('applySceneConfig', () => {
  test('过滤 hidden，内置场景复用静态模板并覆盖元数据 / 底图', () => {
    const scenes = applySceneConfig(staticScenes, sampleConfig);
    const ids = scenes.map((s) => s.id);
    assert.deepEqual(ids, ['day-sunny', 'night-thunderstorm', 'scene-xyz1234567890']);
    const sunny = scenes.find((s) => s.id === 'day-sunny');
    assert.equal(sunny.name, '白天·晴');
    assert.equal(sunny.period, 'day');
    assert.equal(sunny.weather, 'sunny');
    assert.equal(sunny.image, '/asmr/scenes/day-sunny.webp?v=1');
    assert.equal(sunny.createAmbience, staticScenes[0].createAmbience, '内置场景复用静态底噪工厂');
    const thunder = scenes.find((s) => s.id === 'night-thunderstorm');
    assert.equal(thunder.music, 'thunder');
  });

  test('自定义场景按 weather 选合成底噪，不带静态 createAmbience', () => {
    const scenes = applySceneConfig(staticScenes, sampleConfig);
    const custom = scenes.find((s) => s.id === 'scene-xyz1234567890');
    assert.ok(custom);
    assert.equal(custom.period, 'night');
    assert.equal(custom.weather, 'heavy-rain');
    assert.equal(custom.builtin, false);
    assert.equal(custom.music, 'rain');
    const inst = custom.createAmbience({ ctx: { sampleRate: 44100 }, input: {} });
    for (const m of ['start', 'stop', 'setSpeed', 'dispose']) {
      assert.equal(typeof inst[m], 'function', `场景底噪实例缺少 ${m}`);
    }
  });

  test('config 为 null / 场景为空时回退静态默认', () => {
    const a = applySceneConfig(staticScenes, null);
    assert.deepEqual(a.map((s) => s.id), staticScenes.map((s) => s.id));
    const b = applySceneConfig(staticScenes, { scenes: [] });
    assert.deepEqual(b.map((s) => s.id), staticScenes.map((s) => s.id));
  });

  test('配置中未提及的静态场景不再出现（配置为准）', () => {
    const scenes = applySceneConfig(staticScenes, sampleConfig);
    assert.ok(!scenes.some((s) => s.id === 'day-snow'));
  });

  test('全部场景都被隐藏时返回空列表，不得回退并把隐藏场景重新显示', () => {
    const hiddenCfg = {
      scenes: staticScenes.map((s, i) => ({
        id: s.id, name: s.name, period: s.period, weather: s.weather, hidden: true, order: i,
      })),
    };
    assert.deepEqual(applySceneConfig(staticScenes, hiddenCfg), []);
  });
});

// ── content 解析 ───────────────────────────────────────────────────────

describe('parseCmsContent', () => {
  test('缺失字段补默认空值，步骤截断到 5 项', () => {
    const c = parseCmsContent({});
    assert.deepEqual(c, {
      siteTitle: '', brandTitle: '', brandSubtitle: '', workspaceHint: '', ageTitle: '',
      ageText: '', credits: '', onboardingTitle: '', onboardingSteps: [],
    });
  });

  test('字段归一化：字符串截断 5000，步骤字段补齐', () => {
    const long = 'x'.repeat(5200);
    const steps = Array.from({ length: 7 }, (_, i) => ({ icon: `i${i}`, title: `t${i}`, body: `b${i}`, sub: `s${i}` }));
    const c = parseCmsContent({ siteTitle: long, onboardingSteps: steps });
    assert.equal(c.siteTitle.length, 5000);
    assert.equal(c.onboardingSteps.length, 5);
    assert.deepEqual(c.onboardingSteps[0], { icon: 'i0', title: 't0', body: 'b0', sub: 's0' });
  });

  test('applyCmsContent 在无 document 环境静默返回，不抛错', () => {
    assert.doesNotThrow(() => applyCmsContent(sampleConfig.content));
    assert.doesNotThrow(() => applyCmsContent(null));
  });
});

// ── loadCmsConfig 缓存回退链 ───────────────────────────────────────────

describe('loadCmsConfig', () => {
  test('网络成功：写入 localStorage 并返回配置', async () => {
    installLocalStorage();
    globalThis.fetch = async () => ({ ok: true, json: async () => sampleConfig });
    const cfg = await loadCmsConfig();
    assert.equal(cfg, sampleConfig);
    assert.deepEqual(getCachedConfig(), sampleConfig);
    assert.equal(getCmsConfig(), sampleConfig);
  });

  test('网络失败：回退 localStorage 最近缓存', async () => {
    installLocalStorage({ 'zfsn:asmr:cms:v1': JSON.stringify(sampleConfig) });
    globalThis.fetch = async () => { throw new Error('network down'); };
    const cfg = await loadCmsConfig();
    assert.deepEqual(cfg, sampleConfig);
  });

  test('后端 404 且无缓存：返回 null（走静态默认）', async () => {
    installLocalStorage();
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const cfg = await loadCmsConfig();
    assert.equal(cfg, null);
    assert.equal(getCachedConfig(), null);
  });

  test('本地缓存损坏：回退 null', async () => {
    installLocalStorage({ 'zfsn:asmr:cms:v1': '{not-json' });
    globalThis.fetch = async () => { throw new Error('offline'); };
    const cfg = await loadCmsConfig();
    assert.equal(cfg, null);
  });

  test('配置结构不完整（缺 tools/categories/scenes）不被采信', async () => {
    installLocalStorage();
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: 'x', tools: [] }) });
    const cfg = await loadCmsConfig();
    assert.equal(cfg, null);
  });
});
