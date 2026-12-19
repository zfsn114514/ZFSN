// ZF ASMR · 工具库扩充一致性单测（node:test，无第三方依赖）
// 覆盖：CAGETORIES / builtin-tools.json / 合成工具 / AI 素材工具 / manifest / CREDITS / sample-tools.json / AI 模式可达性
// 运行：node --no-warnings tests/asmr/tools-expansion.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadTools, CATEGORIES } from '../../asmr/js/catalog.js';
import { SYNTH_TOOLS } from '../../asmr/js/synth-tools.js';
import { SAMPLE_TOOLS } from '../../asmr/js/sample-tools.js';
import { buildPlan } from '../../asmr/js/ai-mode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const builtin = readJson('asmr/data/builtin-tools.json').tools;
const sampleJson = readJson('asmr/data/sample-tools.json');
const manifest = readJson('asmr/audio/manifest.json');
const credits = fs.readFileSync(path.join(ROOT, 'asmr/audio/CREDITS.md'), 'utf8');
const attributions = fs.readFileSync(path.join(ROOT, 'asmr/ATTRIBUTIONS.md'), 'utf8');

const tools = await loadTools();
const byId = new Map(tools.map((t) => [t.id, t]));

// 工具库扩充程序合成工具（第一次 9 个 + 第二次 4 个）
const NEW_SYNTH = {
  'roof-rain': 'weather',
  'car-rain': 'weather',
  'distant-rumble': 'weather',
  'campfire': 'fire',
  'fireplace': 'fire',
  'stream': 'flow',
  'waterfall': 'flow',
  'wind-chimes': 'nature',
  'frogs': 'nature',
  'umbrella-rain': 'weather',
  'rain-drop': 'weather',
  'cicadas': 'nature',
  'cat-purr': 'nature',
};

// 工具库扩充 AI 素材工具 → [素材 id, 工具分类]（第一次 9 个 + 第二次 6 个）
const NEW_SAMPLE = {
  'bubble-wrap': ['bubble_wrap', 'tactile'],
  'page-turn': ['page_turn', 'tactile'],
  'hair-comb': ['hair_comb', 'tactile'],
  'scalp': ['scalp_massage', 'tactile'],
  'glass-tap': ['glass_tap', 'tactile'],
  'wood-tap': ['wood_tap', 'tactile'],
  'ice-clink': ['ice_clink', 'bottle'],
  'sparkling': ['sparkling', 'bottle'],
  'straw': ['straw', 'bottle'],
  'paper-tear': ['paper_tear', 'tactile'],
  'spoon-clink': ['spoon_clink', 'tactile'],
  'keyboard-typing': ['keyboard_typing', 'tactile'],
  'hair-clipper': ['hair_clipper', 'tactile'],
  'tea-pour': ['tea_pour', 'bottle'],
  'coffee-machine': ['coffee_machine', 'bottle'],
  // 第三批：6 个新耳语素材（非露骨）
  'whisper-soft': ['whisper_soft', 'whisper'],
  'whisper-lullaby': ['whisper_lullaby', 'whisper'],
  'whisper-close': ['whisper_close', 'whisper'],
  'whisper-dual': ['whisper_dual', 'whisper'],
  'whisper-breathy': ['whisper_breathy', 'whisper'],
  'whisper-en': ['whisper_en', 'whisper'],
};

const MAX_FILE_BYTES = 300 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('_')) continue; // _manifests / _gen_tmp 不计入
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

describe('分类与工具目录', () => {
  test('CATEGORIES 含新分类 fire / flow / tactile / whisper，顺序稳定', () => {
    assert.deepEqual(CATEGORIES.map((c) => c.id), [
      'scene', 'weather', 'nature', 'fire', 'flow', 'pleasure', 'bottle', 'tactile', 'whisper', 'nsfw', 'device',
    ]);
    for (const c of CATEGORIES) assert.ok(c.name && c.icon, `分类 ${c.id} 缺少名称/图标`);
    const nsfwCats = CATEGORIES.filter((c) => c.nsfw).map((c) => c.id);
    assert.deepEqual(nsfwCats, ['nsfw'], '仅 nsfw 分类需要 18+ 确认');
  });

  test('内置工具总数 63，loadTools 结果与 builtin-tools.json 一一对应（id/名称/分类）', () => {
    assert.equal(tools.length, 63, '内置工具 = 24 合成 + 37 素材 + 1 随机耳语 + 1 小音箱');
    const ids = tools.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length, '工具 id 不得重复');
    assert.deepEqual([...ids].sort(), builtin.map((t) => t.id).sort(), 'builtin-tools.json 必须注册全部内置工具');
    const bmap = new Map(builtin.map((t) => [t.id, t]));
    const catIds = new Set(CATEGORIES.map((c) => c.id));
    for (const t of tools) {
      const b = bmap.get(t.id);
      assert.ok(b, `builtin-tools.json 缺少 ${t.id}`);
      assert.equal(b.name, t.name, `${t.id} 名称不一致`);
      assert.equal(b.category, t.category, `${t.id} 分类不一致`);
      assert.ok(catIds.has(t.category), `${t.id} 分类 ${t.category} 未在 CATEGORIES 注册`);
      assert.equal(!!t.nsfw, t.category === 'nsfw', `${t.id} nsfw 标记应与分类一致`);
      assert.ok(t.icon, `${t.id} 缺少 icon`);
    }
  });
});

describe('扩充程序合成工具（13 个）', () => {
  test('全部存在、归类正确、kind=synth、至少 2 个变体', () => {
    for (const [id, cat] of Object.entries(NEW_SYNTH)) {
      const t = SYNTH_TOOLS.find((x) => x.id === id);
      assert.ok(t, `synth-tools.js 缺少 ${id}`);
      assert.equal(t.category, cat, `${id} 分类应为 ${cat}`);
      assert.equal(t.kind, 'synth');
      assert.equal(typeof t.create, 'function');
      assert.ok(Array.isArray(t.variants) && t.variants.length >= 2, `${id} 至少 2 个变体`);
      assert.equal(byId.get(id), tools.find((x) => x.id === id), `${id} 应被 loadTools 加载`);
    }
    assert.equal(SYNTH_TOOLS.length, 24, '合成工具 11 原有 + 13 扩充');
  });
});

describe('扩充 AI 素材工具（15 个）', () => {
  test('全部存在、归类正确、kind=sample、非 NSFW、带署名与变体', () => {
    for (const [id, [audioId, cat]] of Object.entries(NEW_SAMPLE)) {
      const t = SAMPLE_TOOLS.find((x) => x.id === id);
      assert.ok(t, `sample-tools.js 缺少 ${id}`);
      assert.equal(t.category, cat, `${id} 分类应为 ${cat}`);
      assert.equal(t.kind, 'sample');
      assert.ok(!t.nsfw, `${id} 不应标记 nsfw`);
      assert.ok(t.attribution && t.attribution.length > 0, `${id} 缺少 attribution`);
      assert.ok(Array.isArray(t.variants) && t.variants.length >= 1, `${id} 缺少 variants`);
      for (const v of t.variants) {
        assert.ok(v.id && v.name, `${id} 变体缺少 id/name`);
        const a = t.audio?.[v.id];
        assert.ok(a && a.file, `${id} 变体 ${v.id} 缺少音频定义`);
        const full = path.resolve(ROOT, 'asmr', 'js', a.file);
        assert.ok(fs.existsSync(full), `${id} 音频文件不存在：${a.file}`);
        assert.ok(fs.statSync(full).size > 1000, `${id} 音频文件过小`);
      }
      const mTool = manifest.tools.find((x) => x.id === audioId);
      assert.ok(mTool, `manifest.json 缺少素材 ${audioId}`);
      assert.ok(mTool.primary && !mTool.primary.startsWith('/') && !mTool.primary.includes('..'), 'primary 应为 asmr/audio 下的相对路径');
    }
    assert.equal(SAMPLE_TOOLS.length, 37, '素材工具 16 原有 + 15 扩充 + 6 耳语');
  });

  test('manifest 中素材文件均存在、字节一致，且每个 mp3 ≤ 300KB', () => {
    assert.equal(manifest.tools.length, SAMPLE_TOOLS.length, 'manifest.tools 数量应与 SAMPLE_TOOLS 一致');
    for (const t of manifest.tools) {
      assert.ok(fs.existsSync(path.join(ROOT, 'asmr/audio', t.primary)), `manifest 主文件缺失：${t.primary}`);
      for (const f of t.files) {
        const full = path.join(ROOT, 'asmr/audio', f.path);
        assert.ok(fs.existsSync(full), `manifest 文件缺失：${f.path}`);
        const st = fs.statSync(full);
        assert.equal(st.size, f.bytes, `${f.path} 字节数与 manifest 不一致`);
        assert.ok(st.size <= MAX_FILE_BYTES, `${f.path} 超过 300KB（${st.size}）`);
      }
      }
    for (const [toolId, [audioId]] of Object.entries(NEW_SAMPLE)) {
      const t = manifest.tools.find((x) => x.id === audioId);
      assert.ok(t, `manifest 缺少新素材 ${audioId}（工具 ${toolId}）`);
    }
    const audioFiles = walkFiles(path.join(ROOT, 'asmr/audio'));
    const total = audioFiles.reduce((s, f) => s + fs.statSync(f).size, 0);
    assert.ok(audioFiles.every((f) => f.endsWith('.mp3') || f.endsWith('.md') || f.endsWith('.json')), '音频目录不应有意外文件');
    assert.ok(total <= MAX_TOTAL_BYTES, `音频总体积 ${(total / 1048576).toFixed(2)}MB 超过 25MB 预算`);
    for (const f of audioFiles.filter((x) => x.endsWith('.mp3'))) {
      assert.ok(fs.statSync(f).size <= MAX_FILE_BYTES, `${path.basename(f)} 超过 300KB`);
    }
  });

  test('sample-tools.json 与 SAMPLE_TOOLS 一致，并包含新工具', () => {
    assert.equal(sampleJson.totalTools, SAMPLE_TOOLS.length);
    assert.ok(sampleJson.totalBytes > 0, 'totalBytes 应为实际音频体积');
    const jmap = new Map(sampleJson.tools.map((t) => [t.id, t]));
    for (const t of SAMPLE_TOOLS) {
      const j = jmap.get(t.id);
      assert.ok(j, `sample-tools.json 缺少 ${t.id}`);
      assert.equal(j.name, t.name);
      assert.equal(j.category, t.category);
      assert.equal(j.nsfw, !!t.nsfw);
      assert.equal(j.variants.length, t.variants.length);
      for (const v of j.variants) {
        assert.ok(v.src.startsWith('/asmr/audio/'), `${t.id} 变体 src 路径异常`);
        assert.ok(fs.existsSync(path.join(ROOT, v.src.replace(/^\//, ''))), `${t.id} 变体文件不存在：${v.src}`);
        assert.ok(Number(v.duration) !== 0, `${t.id} 变体缺少时长`);
      }
    }
    for (const [id] of Object.entries(NEW_SAMPLE)) assert.ok(jmap.has(id), `sample-tools.json 未包含 ${id}`);
  });

  test('CREDITS.md 与 ATTRIBUTIONS.md 记录全部新工具与署名信息', () => {
    for (const [id, [audioId, cat]] of Object.entries(NEW_SAMPLE)) {
      const t = SAMPLE_TOOLS.find((x) => x.id === id);
      for (const [name, doc] of [['CREDITS.md', credits], ['ATTRIBUTIONS.md', attributions]]) {
        assert.ok(doc.includes(`(\`${audioId}\`)`), `${name} 缺少素材 ${audioId}`);
        assert.ok(doc.includes(t.name), `${name} 缺少工具名 ${t.name}`);
      }
      assert.ok(credits.includes('AI 文生音频'), 'CREDITS 应说明素材来源');
    }
    assert.ok(credits.includes('37 项'), 'CREDITS 素材总数应更新为 37 项');
    assert.ok(attributions.includes('37 项'), 'ATTRIBUTIONS 素材总数应更新为 37 项');
    assert.ok(credits.includes('4550 KB'), 'CREDITS 总大小应为全部 64 个文件的 4550 KB');
    assert.ok(attributions.includes('4550 KB'), 'ATTRIBUTIONS 总大小应与 CREDITS 同步');
  });
});

describe('AI 模式（真实内置工具清单）', () => {
  const BASE = { intensity: 'medium', duration: '30', ear: 'both', prefer: [], avoid: [] };

  test('4 种目的 × 20 个种子均可规划，且全部扩充工具都能被调度到', () => {
    const seen = new Set();
    for (const purpose of ['sleep', 'relax', 'focus', 'unwind']) {
      for (let seed = 1; seed <= 20; seed++) {
        const res = buildPlan({ ...BASE, purpose, intensity: 'strong' }, tools, seed);
        assert.equal(res.ok, true, `${purpose}/${seed} 应成功`);
        for (const stage of res.stages) {
          for (const p of stage.placements) {
            const t = byId.get(p.toolId);
            assert.ok(t, `计划包含未知工具 ${p.toolId}`);
            assert.ok(!['scene', 'device'].includes(t.category), `${p.toolId} 不应被自动调度`);
            assert.ok(p.volume > 0 && p.volume <= 1, '音量应在 (0,1]');
            assert.ok(p.speed >= 0.5 && p.speed <= 1.5, '速度应在 0.5–1.5');
            assert.ok(p.x >= 0.08 && p.x <= 0.92 && p.y >= 0.15 && p.y <= 0.85, '放置位置应在工作区内');
            if (Array.isArray(t.variants) && t.variants.length) {
              assert.ok(t.variants.some((v) => v.id === p.variant), `${p.toolId} 变体 ${p.variant} 非法`);
            }
          }
        }
        for (const stage of res.stages) for (const p of stage.placements) seen.add(p.toolId);
      }
    }
    const allNew = [...Object.keys(NEW_SYNTH), ...Object.keys(NEW_SAMPLE)];
    const missing = allNew.filter((id) => !seen.has(id));
    assert.deepEqual(missing, [], `以下扩充工具未被 AI 模式调度到：${missing.join(', ')}`);
    for (const cat of ['fire', 'flow', 'tactile']) {
      assert.ok([...seen].some((id) => byId.get(id).category === cat), `新分类 ${cat} 应出现在 AI 计划中`);
    }
  });

  test('偏好新分类时至少命中一个该类工具；避开新分类时完全不出现', () => {
    for (const cat of ['fire', 'flow', 'tactile']) {
      for (const purpose of ['sleep', 'relax', 'focus', 'unwind']) {
        const res = buildPlan({ ...BASE, purpose, prefer: [cat] }, tools, 42);
        assert.ok(res.stages.some((s) => s.placements.some((p) => byId.get(p.toolId).category === cat)),
          `偏好 ${cat}（${purpose}）应命中`);
      }
      const avoided = buildPlan({ ...BASE, purpose: 'unwind', avoid: [cat] }, tools, 42);
      for (const stage of avoided.stages) {
        for (const p of stage.placements) {
          assert.notEqual(byId.get(p.toolId).category, cat, `避开 ${cat} 后不应出现 ${p.toolId}`);
        }
      }
    }
  });
});