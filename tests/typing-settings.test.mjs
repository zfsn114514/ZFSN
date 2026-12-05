/* 打字页设置（typing）—— 后端校验单测
 * 运行：node --no-warnings tests/typing-settings.test.mjs */
import assert from 'node:assert/strict';
import { appearanceDefaults, validateAppearance } from '../src/appearance.js';
import { normalizeSite, siteDefaults, typingBackgrounds } from '../src/site-settings.js';

const base = appearanceDefaults('classic');

// 1. 默认值：六种背景、光效 45、字号 27、三个开关都开
assert.equal(base.typing.background, 'aurora');
assert.equal(base.typing.glow, 45);
assert.equal(base.typing.fontSize, 27);
assert.equal(base.typing.lockIME, true);
assert.equal(base.typing.allowArticles, true);
assert.equal(base.typing.allowFontSize, true);
console.log('  ✔ 默认 typing 配置完整');

// 2. 六种背景都合法
for (const bg of typingBackgrounds) {
  const v = validateAppearance({ ...base, typing: { ...base.typing, background: bg } });
  assert.equal(v.typing.background, bg);
}
console.log('  ✔ 六种背景风格均通过校验');

// 3. 非法值必须被拒绝（严格模式）
const bads = [
  { background: 'neon' },
  { glow: 120 },
  { glow: -5 },
  { glow: 50.5 },
  { fontSize: 8 },
  { fontSize: 60 },
  { lockIME: 'yes' }
];
for (const patch of bads) {
  assert.throws(() => validateAppearance({ ...base, typing: { ...base.typing, ...patch } }),
    /有效期|站点设置/, '应拒绝 ' + JSON.stringify(patch));
}
console.log('  ✔ 非法背景 / 光效 / 字号 / 开关被拒绝');

// 4. 老数据没有 typing 字段时自动补齐，不会炸
const legacy = normalizeSite({ logoSize: 470 }, false);
assert.equal(legacy.typing.background, siteDefaults.typing.background);
console.log('  ✔ 旧设置缺 typing 时自动补默认值');

// 5. 非严格模式忽略坏值、保留可用值
const loose = normalizeSite({ typing: { background: 'nope', glow: 60, lockIME: false } }, false);
assert.equal(loose.typing.background, 'aurora');
assert.equal(loose.typing.glow, 60);
assert.equal(loose.typing.lockIME, false);
console.log('  ✔ 非严格模式逐项降级');

console.log('\n打字页设置单测通过\n');
