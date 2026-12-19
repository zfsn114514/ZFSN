// ZF ASMR · 混音预设纯函数单测（结构归一化 / 分享码 / 本地存储）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_STORAGE_KEY, PRESET_SHARE_PREFIX, MAX_PLACED,
  normalizePlacedItem, normalizePreset, encodeShareCode, decodeShareCode,
  loadPresets, savePresets, uniquePresetName,
} from '../../asmr/js/presets.js';

const sample = {
  name: '雨夜书桌',
  createdAt: '2026-12-19T20:00:00.000Z',
  scene: 'night-thunderstorm',
  amb: 0.8,
  ear: { L: 1.25, R: 0.65 },
  master: 0.7,
  placed: [
    { toolId: 'roof-rain', x: 0.8, y: 0.46, on: true, volume: 0.66, speed: 1.15, variant: 'tile' },
    { toolId: 'page-turn', x: 0.22, y: 0.55, on: false, volume: 0.5, speed: 0.9, variant: null },
    { toolId: 'coffee-machine', x: 0.5, y: 0.3, on: true, volume: 0.42, speed: 1, variant: 'a' },
  ],
};

test('normalizePlacedItem：对象 / 紧凑数组 / 非法输入与钳制', () => {
  const a = normalizePlacedItem({ toolId: 'roof-rain', x: 0.8, y: 0.46, on: true, volume: 0.66, speed: 1.15, variant: 'tile' });
  assert.deepEqual(a, { toolId: 'roof-rain', x: 0.8, y: 0.46, on: true, volume: 0.66, speed: 1.15, variant: 'tile' });
  const b = normalizePlacedItem(['page-turn', 1.9, -3, 0, 9, 0.01, '']);
  assert.equal(b.toolId, 'page-turn');
  assert.equal(b.x, 0.96, 'x 钳到 0.04~0.96');
  assert.equal(b.y, 0.1, 'y 钳到 0.1~0.92');
  assert.equal(b.on, false, 'on=0 表示关闭');
  assert.equal(b.volume, 1.5, 'volume 上限 1.5');
  assert.equal(b.speed, 0.5, 'speed 下限 0.5');
  assert.equal(b.variant, null, '空变体归一为 null');
  assert.equal(normalizePlacedItem({ toolId: '../evil', x: 0.5, y: 0.5 }), null, '非法 toolId 丢弃');
  assert.equal(normalizePlacedItem(null), null);
  assert.equal(normalizePlacedItem('x'), null);
  assert.equal(normalizePlacedItem({ toolId: 'ok', variant: 'bad variant!' }).variant, null, '非法变体归一为 null');
});

test('normalizePreset：字段补全、默认值与工具数量上限', () => {
  const p = normalizePreset({ name: '  我的   混音  ', ear: { L: 2, R: -1 }, master: 5, placed: [{ toolId: 'wind' }, { toolId: '../x' }] });
  assert.equal(p.v, 1);
  assert.equal(p.name, '我的 混音');
  assert.equal(p.scene, null);
  assert.equal(p.amb, 1);
  assert.deepEqual(p.ear, { L: 1.5, R: 0 });
  assert.equal(p.master, 1.5);
  assert.equal(p.placed.length, 1);
  assert.equal(p.placed[0].toolId, 'wind');
  assert.equal(p.placed[0].on, true);
  assert.equal(normalizePreset(null), null);
  assert.equal(normalizePreset([]), null);
  const many = Array.from({ length: MAX_PLACED + 12 }, (_, i) => ({ toolId: `t${i}` }));
  assert.equal(normalizePreset({ placed: many }).placed.length, MAX_PLACED, '最多保留 64 个工具');
});

test('分享码：编码 → 解码往返一致（含中文名 / 关闭工具 / 左右耳不对称）', () => {
  const code = encodeShareCode(sample);
  assert.ok(code.startsWith(PRESET_SHARE_PREFIX), '分享码前缀');
  assert.match(code.slice(PRESET_SHARE_PREFIX.length), /^[A-Za-z0-9_-]+$/, '只含 URL 安全字符');
  assert.ok(code.length < 900, `分享码长度应紧凑，实际 ${code.length}`);
  const back = decodeShareCode(code);
  assert.equal(back.name, sample.name);
  assert.equal(back.scene, sample.scene);
  assert.equal(back.amb, sample.amb);
  assert.deepEqual(back.ear, sample.ear);
  assert.equal(back.master, sample.master);
  assert.deepEqual(back.placed, sample.placed);
});

test('分享码：兼容直接粘贴完整 JSON，且容错处理', () => {
  const back = decodeShareCode(JSON.stringify(sample));
  assert.equal(back.name, sample.name);
  assert.equal(back.placed.length, 3);
  assert.equal(back.placed[1].on, false);
  assert.throws(() => decodeShareCode(''), /请先粘贴分享码/);
  assert.throws(() => decodeShareCode('hello'), /ZFASMR1/);
  assert.throws(() => decodeShareCode(PRESET_SHARE_PREFIX + '@@@'), /无法解析/);
  assert.throws(() => decodeShareCode('{"foo":1}'), /不是有效的混音预设/);
  assert.throws(() => decodeShareCode(PRESET_SHARE_PREFIX + encodeURIComponent('not-json')), /无法解析/);
});

test('分享码：畸形 placed 被清洗，非法工具被丢弃', () => {
  const raw = {
    v: 1, n: '容错测试', s: 'day-sunny', a: 99, e: [0.4, 1.7], m: -2,
    p: [['wind', 0.3, 0.4, 1, 0.5, 1, ''], ['bad id!', 0.5, 0.5, 1, 0.5, 1, ''], null, 'x'],
  };
  const code = PRESET_SHARE_PREFIX + Buffer.from(JSON.stringify(raw), 'utf8').toString('base64url');
  const p = decodeShareCode(code);
  assert.equal(p.name, '容错测试');
  assert.equal(p.amb, 1.5);
  assert.deepEqual(p.ear, { L: 0.4, R: 1.5 });
  assert.equal(p.master, 0);
  assert.equal(p.placed.length, 1);
  assert.equal(p.placed[0].toolId, 'wind');
});

test('本地存储：保存 / 读取 / 损坏数据 / 超量清洗', () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const saved = savePresets([sample, { name: '第二套', placed: [] }], storage);
  assert.equal(saved.length, 2);
  const loaded = loadPresets(storage);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].name, sample.name);
  assert.deepEqual(loaded[0].placed, sample.placed);
  assert.ok(mem.get(PRESET_STORAGE_KEY).includes('雨夜书桌'));

  mem.set(PRESET_STORAGE_KEY, '{bad json');
  assert.deepEqual(loadPresets(storage), [], '损坏 JSON 返回空数组');
  mem.set(PRESET_STORAGE_KEY, JSON.stringify([sample, 'junk', null, { name: 'ok' }]));
  assert.equal(loadPresets(storage).length, 2, '跳过非法条目');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.deepEqual(loadPresets(broken), []);
  assert.equal(savePresets([sample], broken).length, 1, '存储不可用不影响返回');
});

test('uniquePresetName：重名自动追加序号', () => {
  const list = [{ name: '雨夜书桌' }, { name: '雨夜书桌 (2)' }, { name: '别的' }];
  assert.equal(uniquePresetName('雨夜书桌', list), '雨夜书桌 (3)');
  assert.equal(uniquePresetName('新预设', list), '新预设');
  assert.equal(uniquePresetName('   ', list), '未命名混音');
  const long = 'x'.repeat(40);
  const got = uniquePresetName(long, [{ name: long }]);
  assert.equal(got.length, 40, '重名后缀不超长');
  assert.ok(got.endsWith(' (2)'));
});