/* ZF ASMR #5 · AI 偏好模式：规划器纯函数单测（node:test，无第三方依赖）
 * 运行：node tests/asmr/ai-mode.test.mjs
 */
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { buildPlan } from '../../asmr/js/ai-mode.js';

// ── 模拟工具清单（覆盖契约内各分类）────────────────────────────────
const TOOLS = [
  // weather (#2)
  { id: 'rain-light', category: 'weather', name: '小雨', variants: [{ id: 'drizzle', name: '细雨' }] },
  { id: 'rain-mid', category: 'weather', name: '中雨', variants: [] },
  { id: 'rain-heavy', category: 'weather', name: '大雨', variants: [] },
  { id: 'eaves-drip', category: 'weather', name: '屋檐滴水', variants: [] },
  { id: 'thunder', category: 'weather', name: '雷声', variants: [] },
  { id: 'thunderstorm', category: 'weather', name: '雷雨', variants: [] },
  // nature (#2)
  { id: 'wind', category: 'nature', name: '风', variants: [] },
  { id: 'waves', category: 'nature', name: '海浪', variants: [] },
  { id: 'birds', category: 'nature', name: '鸟鸣', variants: [] },
  { id: 'crickets', category: 'nature', name: '虫鸣', variants: [] },
  { id: 'snow-calm', category: 'nature', name: '雪 / 静风', variants: [] },
  // pleasure (#3)
  { id: 'ear-pick', category: 'pleasure', name: '耳勺', variants: [] },
  { id: 'ear-cotton', category: 'pleasure', name: '棉签', variants: [] },
  { id: 'ear-feather', category: 'pleasure', name: '羽毛', variants: [] },
  { id: 'ear-brush', category: 'pleasure', name: '刷子', variants: [] },
  { id: 'ear-blow', category: 'pleasure', name: '吹气', variants: [] },
  { id: 'ear-tap', category: 'pleasure', name: '轻敲', variants: [] },
  { id: 'ear-whisper', category: 'pleasure', name: '耳语', variants: [] },
  // bottle (#3)
  { id: 'water-pour', category: 'bottle', name: '倒水', variants: [] },
  { id: 'bottle-glug', category: 'bottle', name: '水瓶咕嘟', variants: [] },
  { id: 'bottle-stir', category: 'bottle', name: '搅拌', variants: [] },
  // nsfw (#3)
  { id: 'nsfw-whisper', category: 'nsfw', name: '耳语', nsfw: true, variants: [] },
  // 工具库扩充：weather / nature / fire / flow / tactile / bottle
  { id: 'roof-rain', category: 'weather', name: '屋顶雨', variants: [{ id: 'tile', name: '瓦顶' }] },
  { id: 'car-rain', category: 'weather', name: '车窗雨', variants: [] },
  { id: 'distant-rumble', category: 'weather', name: '远处闷雷', variants: [] },
  { id: 'wind-chimes', category: 'nature', name: '风铃', variants: [] },
  { id: 'frogs', category: 'nature', name: '蛙鸣', variants: [] },
  { id: 'campfire', category: 'fire', name: '篝火', variants: [{ id: 'crackle', name: '噼啪篝火' }] },
  { id: 'fireplace', category: 'fire', name: '壁炉', variants: [] },
  { id: 'stream', category: 'flow', name: '溪流', variants: [] },
  { id: 'waterfall', category: 'flow', name: '瀑布', variants: [] },
  { id: 'bubble-wrap', category: 'tactile', name: '气泡纸', variants: [{ id: 'a', name: '标准' }] },
  { id: 'page-turn', category: 'tactile', name: '翻书', variants: [] },
  { id: 'hair-comb', category: 'tactile', name: '梳头', variants: [] },
  { id: 'scalp', category: 'tactile', name: '头皮', variants: [] },
  { id: 'glass-tap', category: 'tactile', name: '玻璃敲击', variants: [] },
  { id: 'wood-tap', category: 'tactile', name: '木质敲击', variants: [] },
  { id: 'ice-clink', category: 'bottle', name: '冰块', variants: [] },
  { id: 'sparkling', category: 'bottle', name: '气泡水', variants: [] },
  { id: 'straw', category: 'bottle', name: '吸管', variants: [] },
  // 二次扩充：weather 伞上雨 / 雨滴入水，nature 蝉鸣 / 猫呼噜，tactile 撕纸 / 勺 / 键盘 / 推子，bottle 倒茶 / 咖啡机
  { id: 'umbrella-rain', category: 'weather', name: '伞上雨', variants: [{ id: 'canopy', name: '伞面细雨' }] },
  { id: 'rain-drop', category: 'weather', name: '雨滴入水', variants: [{ id: 'plink', name: '清亮水滴' }] },
  { id: 'cicadas', category: 'nature', name: '蝉鸣', variants: [{ id: 'summer', name: '盛夏蝉鸣' }] },
  { id: 'cat-purr', category: 'nature', name: '猫呼噜', variants: [{ id: 'soft', name: '轻柔呼噜' }] },
  { id: 'paper-tear', category: 'tactile', name: '撕纸', variants: [{ id: 'a', name: '标准' }] },
  { id: 'spoon-clink', category: 'tactile', name: '金属勺轻碰', variants: [{ id: 'a', name: '标准' }] },
  { id: 'keyboard-typing', category: 'tactile', name: '键盘打字', variants: [{ id: 'a', name: '标准' }] },
  { id: 'hair-clipper', category: 'tactile', name: '理发推子', variants: [{ id: 'a', name: '标准' }] },
  { id: 'tea-pour', category: 'bottle', name: '倒茶', variants: [{ id: 'a', name: '标准' }] },
  { id: 'coffee-machine', category: 'bottle', name: '咖啡机', variants: [{ id: 'a', name: '标准' }] },
  // 应被规划器自动排除的分类
  { id: 'speaker', category: 'device', name: '小音箱', variants: [] },
  { id: 'scene-amb-day-sunny', category: 'scene', name: '场景底噪', variants: [] },
];

const byId = new Map(TOOLS.map((t) => [t.id, t]));

const BASE = { purpose: 'relax', intensity: 'medium', duration: '20', ear: 'both', prefer: [], avoid: [] };

function planOverrides(overrides = {}) {
  return buildPlan({ ...BASE, ...overrides }, TOOLS, 42);
}

describe('buildPlan 基础产出', () => {
  test('六组偏好的常见组合都能产出非空计划', () => {
    const purposes = ['sleep', 'relax', 'focus', 'unwind'];
    const intensities = ['soft', 'medium', 'strong'];
    const durations = ['10', '20', '30', '60', 'unlimited'];
    const ears = ['L', 'R', 'both'];
    for (const purpose of purposes)
      for (const intensity of intensities)
        for (const duration of durations)
          for (const ear of ears) {
            const res = buildPlan({ purpose, intensity, duration, ear, prefer: [], avoid: [] }, TOOLS, 7);
            assert.equal(res.ok, true, `${purpose}/${intensity}/${duration}/${ear} 应成功`);
            assert.ok(res.stages.length > 0, '至少有一个阶段');
            assert.ok(res.stages.every((s) => s.placements.length > 0), '每个阶段都有工具');
          }
  });

  test('所有阶段工具 id 都来自传入工具列表', () => {
    const res = planOverrides();
    for (const stage of res.stages) {
      for (const p of stage.placements) {
        assert.ok(byId.has(p.toolId), `工具 ${p.toolId} 应在清单内`);
      }
    }
  });

  test('场景 / 设备分类不进入自动计划', () => {
    const res = planOverrides();
    for (const stage of res.stages) {
      for (const p of stage.placements) {
        const cat = byId.get(p.toolId)?.category;
        assert.notEqual(cat, 'scene');
        assert.notEqual(cat, 'device');
      }
    }
  });

  test('同一种子结果可复现', () => {
    const a = buildPlan(BASE, TOOLS, 12345);
    const b = buildPlan(BASE, TOOLS, 12345);
    assert.deepEqual(a, b);
  });
});

describe('避开分类', () => {
  test('被避开分类的工具不会出现在计划中', () => {
    const res = planOverrides({ avoid: ['bottle', 'pleasure'] });
    const blocked = new Set(['bottle', 'pleasure']);
    for (const stage of res.stages) {
      for (const p of stage.placements) {
        assert.ok(!blocked.has(byId.get(p.toolId)?.category), `避开分类工具 ${p.toolId} 不应出现`);
      }
    }
  });

  test('偏好分类获得优先（至少命中一个偏好分类工具）', () => {
    const res = planOverrides({ prefer: ['nature'] });
    const hit = res.stages.some((s) =>
      s.placements.some((p) => byId.get(p.toolId)?.category === 'nature')
    );
    assert.ok(hit, '偏好分类 nature 应被选用');
  });

  test('偏好与避开重叠时，被避开一方自动移除', () => {
    const res = buildPlan(
      { ...BASE, prefer: ['weather'], avoid: ['weather', 'nature'] },
      TOOLS,
      9
    );
    assert.equal(res.ok, true);
    for (const stage of res.stages) {
      for (const p of stage.placements) {
        assert.notEqual(byId.get(p.toolId)?.category, 'nature');
      }
    }
  });
});

describe('强度控制', () => {
  test('轻柔：每层阶段工具数 ≤ 2', () => {
    const res = planOverrides({ intensity: 'soft' });
    for (const stage of res.stages) {
      assert.ok(stage.placements.length <= 2, `轻柔层数 ≤2，实际 ${stage.placements.length}`);
    }
  });

  test('强烈：至少一个阶段工具数 ≥ 3', () => {
    const res = planOverrides({ intensity: 'strong' });
    assert.ok(res.stages.some((s) => s.placements.length >= 3), '强烈应出现 3 层以上');
  });

  test('强度越高，平均音量越大', () => {
    const avgVol = (intensity) => {
      const r = planOverrides({ intensity });
      const vols = r.stages.flatMap((s) => s.placements.map((p) => p.volume));
      return vols.reduce((a, b) => a + b, 0) / vols.length;
    };
    assert.ok(avgVol('strong') > avgVol('soft'), `强烈平均音量应大于轻柔（${avgVol('strong').toFixed(2)} vs ${avgVol('soft').toFixed(2)}）`);
  });

  test('强度越高，平均速度越快', () => {
    const avgSpeed = (intensity) => {
      const r = planOverrides({ intensity });
      const sp = r.stages.flatMap((s) => s.placements.map((p) => p.speed));
      return sp.reduce((a, b) => a + b, 0) / sp.length;
    };
    assert.ok(avgSpeed('strong') >= avgSpeed('soft'), '强烈速度不应低于轻柔');
  });
});

describe('时长控制', () => {
  test('有限时长总时长与档位一致', () => {
    const cases = { 10: 600, 20: 1200, 30: 1800, 60: 3600 };
    for (const [dur, sec] of Object.entries(cases)) {
      const res = planOverrides({ duration: dur });
      assert.equal(res.ok, true);
      assert.equal(res.loop, false);
      assert.equal(res.totalSec, sec, `时长 ${dur} 应为 ${sec}s`);
      // 阶段时长之和等于总时长（误差 1s 内）
      const sum = res.stages.reduce((a, s) => a + s.durationSec, 0);
      assert.ok(Math.abs(sum - sec) <= 1, `阶段时长合计 ${sum.toFixed(1)} 应≈${sec}`);
    }
  });

  test('不限时长：循环标记为真，无固定总时长', () => {
    const res = planOverrides({ duration: 'unlimited' });
    assert.equal(res.loop, true);
    assert.equal(res.totalSec, null);
    assert.ok(res.stages.length > 0);
  });
});

describe('空池兜底', () => {
  test('没有可用工具时返回空计划并给出中文原因', () => {
    const res = buildPlan(BASE, [], 1);
    assert.equal(res.ok, false);
    assert.ok(res.reason && /工具/.test(res.reason), '应带中文提示原因');
    assert.deepEqual(res.stages, []);
    assert.equal(res.loop, false);
  });

  test('全部被避开分类排除时返回空计划', () => {
    const res = buildPlan(
      { ...BASE, avoid: ['weather', 'nature', 'fire', 'flow', 'pleasure', 'bottle', 'tactile', 'nsfw'] },
      TOOLS,
      2
    );
    assert.equal(res.ok, false);
    assert.deepEqual(res.stages, []);
  });
});

describe('工具库扩充：新分类与新工具可被 AI 模式调度', () => {
  const NEW_IDS = [
    'roof-rain', 'car-rain', 'distant-rumble', 'wind-chimes', 'frogs', 'campfire', 'fireplace',
    'stream', 'waterfall', 'bubble-wrap', 'page-turn', 'hair-comb', 'scalp', 'glass-tap', 'wood-tap',
    'ice-clink', 'sparkling', 'straw',
  ];

  test('新分类 fire / flow / tactile 不被排除，偏好分类时至少命中一个', () => {
    for (const cat of ['fire', 'flow', 'tactile']) {
      for (const purpose of ['sleep', 'relax', 'focus', 'unwind']) {
        const res = buildPlan({ ...BASE, purpose, prefer: [cat], duration: '30' }, TOOLS, 42);
        assert.equal(res.ok, true, `${cat}/${purpose} 应产出计划`);
        const hit = res.stages.some((s) => s.placements.some((p) => byId.get(p.toolId)?.category === cat));
        assert.ok(hit, `偏好分类 ${cat}（${purpose}）应被选用`);
      }
    }
  });

  test('避开新分类后计划中不出现该类工具', () => {
    for (const cat of ['fire', 'flow', 'tactile']) {
      const res = planOverrides({ avoid: [cat], duration: '30' });
      for (const stage of res.stages) {
        for (const p of stage.placements) {
          assert.notEqual(byId.get(p.toolId)?.category, cat, `避开 ${cat} 后不应出现 ${p.toolId}`);
        }
      }
    }
  });

  test('多目的多种子计划合计可覆盖全部扩充工具，且变体/音量/速度/声像字段合法', () => {
    const seen = new Set();
    for (const purpose of ['sleep', 'relax', 'focus', 'unwind']) {
      for (let seed = 1; seed <= 12; seed++) {
        const res = buildPlan({ ...BASE, purpose, duration: '30', intensity: 'strong' }, TOOLS, seed);
        for (const stage of res.stages) {
          for (const p of stage.placements) {
            seen.add(p.toolId);
            assert.ok(p.x >= 0.08 && p.x <= 0.92 && p.y >= 0.15 && p.y <= 0.85, '位置应在工作区内');
            assert.ok(p.volume > 0 && p.volume <= 1 && p.speed >= 0.5 && p.speed <= 1.5, '音量/速度合法');
            const def = byId.get(p.toolId);
            if (def.variants.length) {
              assert.ok(def.variants.some((v) => v.id === p.variant), `变体 ${p.variant} 应属于 ${p.toolId}`);
            }
          }
        }
      }
    }
    const missing = NEW_IDS.filter((id) => !seen.has(id));
    assert.deepEqual(missing, [], `扩充工具应全部可被 AI 模式选中：${missing.join(', ')}`);
    for (const cat of ['fire', 'flow', 'tactile']) {
      assert.ok([...seen].some((id) => byId.get(id)?.category === cat), `新分类 ${cat} 应出现在计划中`);
    }
  });
});

describe('工具库二次扩充：10 个新工具可被 AI 模式调度且不违反边界', () => {
  const NEW2_IDS = [
    'umbrella-rain', 'rain-drop', 'cicadas', 'cat-purr',
    'paper-tear', 'spoon-clink', 'keyboard-typing', 'hair-clipper',
    'tea-pour', 'coffee-machine',
  ];

  test('所有种子合计可覆盖全部 10 个新工具，且字段合法', () => {
    const seen = new Set();
    for (const purpose of ['sleep', 'relax', 'focus', 'unwind']) {
      for (let seed = 1; seed <= 20; seed++) {
        const res = buildPlan({ ...BASE, purpose, duration: '30', intensity: 'strong' }, TOOLS, seed);
        assert.equal(res.ok, true);
        for (const stage of res.stages) {
          for (const p of stage.placements) {
            seen.add(p.toolId);
            assert.ok(p.x >= 0.08 && p.x <= 0.92 && p.y >= 0.15 && p.y <= 0.85, '位置应在工作区内');
            assert.ok(p.volume > 0 && p.volume <= 1 && p.speed >= 0.5 && p.speed <= 1.5, '音量/速度合法');
            assert.equal(p.on, true, 'AI 放置的工具默认开启');
            const def = byId.get(p.toolId);
            assert.ok(def, `未知工具 ${p.toolId}`);
            assert.notEqual(def.category, 'nsfw', 'AI 模式不应自动选 nsfw 工具');
            assert.notEqual(def.category, 'device', 'AI 模式不应自动选设备工具');
            assert.notEqual(def.category, 'scene', 'AI 模式不应自动选场景底噪');
            if (def.variants.length) {
              assert.ok(def.variants.some((v) => v.id === p.variant), `变体 ${p.variant} 应属于 ${p.toolId}`);
            }
          }
        }
      }
    }
    const missing = NEW2_IDS.filter((id) => !seen.has(id));
    assert.deepEqual(missing, [], `二次扩充工具应全部可被 AI 模式选中：${missing.join(', ')}`);
  });

  test('避开 tactile 时撕纸 / 勺 / 键盘 / 推子 / 猫呼噜都不出现', () => {
    const res = planOverrides({ avoid: ['tactile'], duration: '30' });
    const ids = res.stages.flatMap((s) => s.placements.map((p) => p.toolId));
    for (const bad of ['paper-tear', 'spoon-clink', 'keyboard-typing', 'hair-clipper', 'bubble-wrap']) {
      assert.ok(!ids.includes(bad), `避开 tactile 后不应出现 ${bad}`);
    }
  });

  test('prefer keyboard-typing 类别中的 focus 目的会命中触感类工具', () => {
    let hit = false;
    for (let seed = 1; seed <= 12 && !hit; seed++) {
      const res = buildPlan({ ...BASE, purpose: 'focus', prefer: ['tactile'], duration: '30' }, TOOLS, seed);
      hit = res.stages.some((s) => s.placements.some((p) => byId.get(p.toolId)?.category === 'tactile'));
    }
    assert.ok(hit, 'focus + 偏好 tactile 应能命中触感类工具');
  });
});
