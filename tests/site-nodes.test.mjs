/* 首页接入节点（nodes）—— 站点设置校验单测
 * 运行：node --no-warnings tests/site-nodes.test.mjs */
import assert from 'node:assert/strict';
import { appearanceDefaults, validateAppearance } from '../src/appearance.js';
import { normalizeSite, nodeDefaults, nodeMax, nodeTones } from '../src/site-settings.js';

const base = appearanceDefaults('classic');

// 1. 默认 8 个节点，顺序与站点现状一致
assert.equal(base.nodes.length, 8);
assert.deepEqual(base.nodes.map(n => n.title), ['AI Hub', '打字练习', '哔哩哔哩', 'Steam', 'Xbox', '植物大战老马', '方块世界 2D', '在线画板']);
assert.equal(base.nodes[0].href, '/ai/');
assert.equal(base.nodes[2].target, '_blank');
assert.equal(base.nodes[5].play, true);
console.log('  ✔ 默认 8 个节点齐全');

// 2. 默认值不能共享引用（改了一个不能污染下一次 normalize）
const once = normalizeSite({}, false);
once.nodes[0].title = '被改了';
assert.equal(normalizeSite({}, false).nodes[0].title, 'AI Hub');
assert.equal(nodeDefaults[0].title, 'AI Hub');
console.log('  ✔ nodes 每次返回独立副本');

// 3. 自定义节点：文案、路径、新窗口、色调、▶ 都保留
const custom = validateAppearance({ ...base, nodes: [
  { icon: '🦊', title: '我的狐狸', sub: 'CUSTOM', href: 'https://example.com/fox', target: '_blank', tone: 'violet', play: true },
  { icon: 'board', title: '画板', href: 'board/', tone: 'rose' }
] });
assert.equal(custom.nodes.length, 2);
assert.equal(custom.nodes[0].icon, '🦊');
assert.equal(custom.nodes[0].tone, 'violet');
assert.equal(custom.nodes[0].target, '_blank');
assert.equal(custom.nodes[1].icon, 'board');
assert.equal(custom.nodes[1].target, '_self');
assert.equal(custom.nodes[1].play, false);
console.log('  ✔ 自定义节点字段完整保留');

// 4. 非法内容必须被拒（严格模式）
const bads = [
  [{ title: '', href: '/ai/' }],                          // 无标题
  [{ title: 'x', href: 'javascript:alert(1)' }],          // 危险协议
  [{ title: 'x', href: '/../../etc/passwd' }],            // 目录穿越
  [{ title: 'a'.repeat(25), href: '/' }],                 // 标题过长
  [{ title: 'x', href: '/' , tone: 'neon' }],             // 色调不在白名单
  new Array(nodeMax + 1).fill({ title: 'x', href: '/' })  // 超过上限
];
for (const nodes of bads) {
  assert.throws(() => validateAppearance({ ...base, nodes }), /有效期|站点设置/,
    '应拒绝 ' + JSON.stringify(nodes).slice(0, 60));
}
console.log('  ✔ 空标题 / 危险链接 / 超长 / 非法色调 / 超数量被拒绝');

// 5. 非严格模式：丢坏条目、保留好条目；全坏则回默认
const loose = normalizeSite({ nodes: [{ title: '', href: '/' }, { title: '好节点', href: '/ok' }] }, false);
assert.equal(loose.nodes.length, 1);
assert.equal(loose.nodes[0].title, '好节点');
assert.equal(normalizeSite({ nodes: [] }, false).nodes.length, 8);
assert.equal(normalizeSite({ nodes: [{ title: '', href: '' }] }, false).nodes.length, 8);
console.log('  ✔ 非严格模式逐条降级 / 全坏回默认');

// 6. 喜色白名单完整
assert.deepEqual(nodeTones, ['accent', 'blue', 'steel', 'green', 'lime', 'teal', 'rose', 'gold', 'violet']);
console.log('  ✔ 色调白名单 9 种');

console.log('\n接入节点设置单测通过\n');
