// ZF ASMR · 第三轮新功能单测（睡眠定时 / 预设升级 / 声景可视化 / 耳语与随机耳语）
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLEEP_PRESETS, SLEEP_MIN_MINUTES, SLEEP_MAX_MINUTES, SLEEP_FADE_SEC,
  parseSleepMinutes, formatRemaining,
} from '../../asmr/js/sleep-media.js';
import {
  normalizeAiPrefs, normalizePreset, encodeShareCode, decodeShareCode,
  buildShareUrl, extractShareCode, readPresetCodeFromHref, PRESET_QUERY_PARAM,
} from '../../asmr/js/presets.js';
import { particleModeForWeather, computePanEnergy } from '../../asmr/js/visualizer.js';
import { loadTools } from '../../asmr/js/catalog.js';
import {
  collectWhisperPool, createWhisperPicker, RANDOM_WHISPER_TOOL, WHISPER_TOOLS,
  WHISPER_AUDIO_IDS, __whisperInternals, __resetRandomWhisperPickerForTest,
} from '../../asmr/js/whisper-tools.js';
import { SAMPLE_TOOLS } from '../../asmr/js/sample-tools.js';

describe('睡眠定时工具函数', () => {
  test('预设与边界常量', () => {
    assert.deepEqual(SLEEP_PRESETS, [15, 30, 60]);
    assert.equal(SLEEP_MIN_MINUTES, 1);
    assert.equal(SLEEP_MAX_MINUTES, 720);
    assert.equal(SLEEP_FADE_SEC, 5);
  });
  test('parseSleepMinutes 解析正整数并限制范围', () => {
    assert.equal(parseSleepMinutes(15), 15);
    assert.equal(parseSleepMinutes('30'), 30);
    assert.equal(parseSleepMinutes(0), null);
    assert.equal(parseSleepMinutes(-5), null);
    assert.equal(parseSleepMinutes('abc'), null);
    assert.equal(parseSleepMinutes(''), null);
    assert.equal(parseSleepMinutes(null), null);
    assert.equal(parseSleepMinutes(999), null);
    assert.equal(parseSleepMinutes(721), null);
    assert.equal(parseSleepMinutes(SLEEP_MAX_MINUTES), SLEEP_MAX_MINUTES);
    assert.equal(parseSleepMinutes(1.9), 2);
    assert.equal(parseSleepMinutes(0.4), null);
  });
  test('formatRemaining 输出 mm:ss / h:mm:ss', () => {
    assert.equal(formatRemaining(0), '00:00');
    assert.equal(formatRemaining(59_000), '00:59');
    assert.equal(formatRemaining(600_000), '10:00');
    assert.equal(formatRemaining(3_661_000), '1:01:01');
    assert.equal(formatRemaining(-500), '00:00');
  });
});

describe('预设升级：AI 偏好与链接分享', () => {
  test('normalizeAiPrefs 支持对象与 compact 数组，清洗非法值、偏好避重、长度上限', () => {
    const a = normalizeAiPrefs({ purpose: 'sleep', intensity: 'soft', duration: 30, ear: 'L', prefer: ['whisper', 'whisper', 'bogus!'], avoid: ['whisper', 'nsfw'] });
    assert.equal(a.purpose, 'sleep');
    assert.equal(a.intensity, 'soft');
    assert.equal(a.duration, '30');
    assert.equal(a.ear, 'L');
    assert.deepEqual(a.prefer, ['whisper']);
    assert.deepEqual(a.avoid, ['nsfw']);
    const b = normalizeAiPrefs(['relax', 'strong', '60', 'R', [], []]);
    assert.deepEqual(b, { purpose: 'relax', intensity: 'strong', duration: '60', ear: 'R', prefer: [], avoid: [] });
    const bad = normalizeAiPrefs({ purpose: 'x', intensity: 'y', duration: '99', ear: 'z' });
    assert.deepEqual(bad, { purpose: 'relax', intensity: 'medium', duration: '20', ear: 'both', prefer: [], avoid: [] });
    const many = Array.from({ length: 40 }, (_, i) => 'tool-' + i);
    assert.equal(normalizeAiPrefs({ prefer: many }).prefer.length, 24);
    assert.equal(normalizeAiPrefs(null), null);
  });

  test('含 AI 偏好的预设可 JSON 分享码往返，并生成 ?preset= 链接 / 从 URL 提取', () => {
    const preset = normalizePreset({
      name: '晚安耳语',
      scene: 'night-rain',
      ear: { L: 1, R: 0.8 },
      master: 0.7,
      placed: [{ toolId: 'rain-light', x: 0.3, y: 0.4, on: true, volume: 0.6, speed: 1, variant: 'a' }],
      ai: { purpose: 'sleep', intensity: 'soft', duration: '30', ear: 'L', prefer: ['whisper'], avoid: ['nsfw'] },
    });
    assert.ok(preset.ai);
    const code = encodeShareCode(preset);
    assert.ok(code.startsWith('ZFASMR1.'));
    const back = decodeShareCode(code);
    assert.deepEqual(back.ai, preset.ai);
    const url = buildShareUrl(preset, 'https://www.zfsnnb.dpdns.org/asmr/?v=20261219#x');
    assert.ok(url.includes('?') && url.includes('preset=ZFASMR1.'));
    assert.ok(url.includes('v=20261219'), '保留其他查询参数');
    assert.ok(!url.includes('#x'), '去掉 hash');
    const extracted = extractShareCode(url);
    assert.ok(extracted.startsWith('ZFASMR1.'));
    assert.equal(extractShareCode('ZFASMR1.abc'), 'ZFASMR1.abc');
    assert.equal(readPresetCodeFromHref(`/asmr/?${PRESET_QUERY_PARAM}=ZFASMR1.xyz`), 'ZFASMR1.xyz');
    assert.equal(readPresetCodeFromHref('/asmr/#preset=ZFASMR1.hash'), 'ZFASMR1.hash');
    assert.equal(readPresetCodeFromHref('/asmr/'), '');
    // 仅 AI 偏好的预设（无 placed）也可往返
    const aiOnly = normalizePreset({ name: '只带偏好', ai: { purpose: 'relax', maybe: 1 } });
    assert.ok(aiOnly.ai && aiOnly.placed.length === 0);
    assert.deepEqual(decodeShareCode(encodeShareCode(aiOnly)).ai, aiOnly.ai);
  });
});

describe('声景可视化纯函数', () => {
  test('particleModeForWeather 映射', () => {
    assert.equal(particleModeForWeather('light-rain'), 'rain');
    assert.equal(particleModeForWeather('heavy-rain'), 'rain');
    assert.equal(particleModeForWeather('thunderstorm'), 'rain');
    assert.equal(particleModeForWeather('snow'), 'snow');
    assert.equal(particleModeForWeather('sunny'), 'dust');
    assert.equal(particleModeForWeather(''), 'dust');
  });
  test('computePanEnergy 随声像偏向两侧且总强度为音量之和', () => {
    const left = computePanEnergy([{ on: true, chain: { volume: 0.8, pan: -1 } }], null);
    assert.ok(left.left > 0.95 && left.right < 0.05);
    assert.ok(Math.abs(left.total - 0.8) < 1e-6);
    const right = computePanEnergy([{ on: true, chain: { volume: 0.5, pan: 1 } }], null);
    assert.ok(right.right > 0.95 && right.left < 0.05);
    const center = computePanEnergy([{ on: true, chain: { volume: 1, pan: 0 } }], null);
    assert.ok(Math.abs(center.left - 0.5) < 1e-6 && Math.abs(center.right - 0.5) < 1e-6);
    const off = computePanEnergy([{ on: false, chain: { volume: 1, pan: -1 } }], null);
    assert.equal(off.total, 0);
    const held = computePanEnergy([], { using: true, chain: { volume: 0.6, pan: 0.5 } });
    assert.ok(held.total > 0.5 && held.right > held.left);
  });
});

describe('耳语工具与随机耳语', () => {
  test('6 个新耳语工具 + 随机耳语已注册，分类为 whisper 且无重复', async () => {
    const tools = await loadTools();
    const whisperTools = tools.filter((t) => t.category === 'whisper');
    assert.deepEqual(whisperTools.map((t) => t.id).sort(), [
      'whisper-breathy', 'whisper-close', 'whisper-dual', 'whisper-en', 'whisper-lullaby', 'whisper-random', 'whisper-soft',
    ]);
    for (const id of ['whisper-soft', 'whisper-lullaby', 'whisper-close', 'whisper-dual', 'whisper-breathy', 'whisper-en']) {
      const t = tools.find((x) => x.id === id);
      assert.ok(t, `缺少 ${id}`);
      assert.equal(t.kind, 'sample');
      assert.equal(t.nsfw, false);
      assert.ok(t.variants.length >= 1 && t.variants.some((v) => v.id === 'a'));
    }
    assert.equal(WHISPER_TOOLS.length, 1);
    assert.equal(RANDOM_WHISPER_TOOL.id, 'whisper-random');
    assert.equal(RANDOM_WHISPER_TOOL.kind, 'sample');
    assert.equal(tools.filter((t) => t.id === 'whisper-random').length, 1, '随机耳语只能注册一次');
    const ids = tools.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length, '工具库 id 不应重复');
  });

  test('随机耳语池覆盖全部耳语工具片段（含 ear_whisper / nsfw_whisper / 6 新耳语），且强制单次不循环', () => {
    const pool = collectWhisperPool(SAMPLE_TOOLS);
    const toolIds = new Set(pool.map((c) => c.toolId));
    for (const id of WHISPER_AUDIO_IDS) assert.ok(toolIds.has(id), `池中缺少耳语工具 ${id}`);
    assert.equal(pool.length, 16, '8 个耳语工具 × 2 变体 = 16 条');
    assert.ok(pool.every((c) => c.loop === false), '随机池每条都应 loop=false');
    assert.equal(new Set(pool.map((c) => c.file)).size, pool.length, '池内文件不应重复');
    assert.equal(__whisperInternals.RANDOM_POOL.length, 16);
    assert.ok(pool.some((c) => c.toolId === 'whisper-lullaby' && /晚安/.test(c.label)));
    assert.ok(pool.some((c) => c.toolId === 'whisper-en'));
  });

  test('洗牌袋随机抽取：覆盖全部片段且绝不连续重复（含跨轮边界）', () => {
    for (const seed of [1, 7, 42, 99]) {
      let a = seed;
      const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
      const picker = createWhisperPicker(16, rnd);
      const seq = [];
      for (let i = 0; i < 160; i++) seq.push(picker.next());
      for (let i = 1; i < seq.length; i++) assert.notEqual(seq[i], seq[i - 1], '不能连续抽出同一条');
      assert.deepEqual([...new Set(seq.slice(0, 16))].sort((x, y) => x - y), Array.from({ length: 16 }, (_, i) => i), '一轮应覆盖全部片段');
    }
  });

  test('随机耳语实例：播完自动换下一条、不重复、支持调速与停止', async () => {
    __resetRandomWhisperPickerForTest();
    const created = [];
    const ctx = {
      currentTime: 0,
      createBufferSource() {
        const src = {
          buffer: null, loop: false, playbackRate: { value: 1 }, onended: null,
          connect() {}, start() { this.started = true; }, stop() { this.stopped = true; },
        };
        created.push(src);
        return src;
      },
      createGain() {
        return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} };
      },
    };
    const loaded = [];
    const events = [];
    const env = {
      ctx,
      input: {},
      loadBuffer: async (url) => { loaded.push(url); return { url }; },
      emit: (type, detail) => events.push({ type, detail }),
    };
    const inst = RANDOM_WHISPER_TOOL.create(env);
    inst.setSpeed(1.2);
    inst.start();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(30);
    assert.equal(created.length, 1, '应开始播放第一条');
    assert.equal(created[0].loop, false, '每条都应单次播放');
    assert.equal(created[0].playbackRate.value, 1.2, '速度应生效');
    assert.ok(loaded[0].includes('/asmr/audio/whisper/') || loaded[0].includes('/asmr/audio/ear/') || loaded[0].includes('/asmr/audio/nsfw/'));
    // 模拟第一条播完 → 等待 300ms 内的切换间隔后自动抽下一条
    created[0].onended();
    await wait(380);
    assert.equal(created.length, 2, '播完应自动播下一条');
    assert.notEqual(loaded[1], loaded[0], '下一条不能与上一条相同');
    assert.equal(created[1].loop, false);
    assert.equal(inst.history.length, 2);
    assert.equal(events.filter((e) => e.type === 'whisper').length, 2);
    // 连续多轮不重复
    for (let i = 0; i < 6; i++) {
      created[created.length - 1].onended();
      await wait(370);
    }
    const files = loaded;
    for (let i = 1; i < files.length; i++) assert.notEqual(files[i], files[i - 1], '连续两条不应重复');
    inst.stop();
    const before = created.length;
    await wait(380);
    assert.equal(created.length, before, '停止后不应继续抽取新条');
    inst.dispose();
  });
});