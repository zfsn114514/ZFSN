/* 首页接入节点（nodes）—— 站点设置校验单测
 * 运行：node --no-warnings tests/site-nodes.test.mjs */
import assert from 'node:assert/strict';
import { appearanceDefaults, validateAppearance } from '../src/appearance.js';
import { normalizeSite, nodeDefaults, nodeMax, nodeTones } from '../src/site-settings.js';

const base = appearanceDefaults('classic');

// 1. 默认 11 个节点，顺序与站点现状一致
assert.equal(base.nodes.length, 11);
assert.deepEqual(base.nodes.map(n => n.title), ['AI Hub', '打字练习', '哔哩哔哩', 'Steam', 'Xbox', '植物大战老马', '方块世界 2D', 'FNF 节奏对战', '节拍护盾', '在线画板', '文件工具箱']);
assert.equal(base.nodes[0].href, '/ai/');
assert.equal(base.nodes[2].target, '_blank');
assert.equal(base.nodes[5].play, true);
assert.equal(base.nodes[7].href, '/fnf/');
console.log('  ✔ 默认 11 个节点齐全（含 FNF /fnf/）');

// 2. 默认值不能共享引用（改了一个不能污染下一次 normalize）
const once = normalizeSite({}, false);
once.nodes[0].title = '被改了';
assert.equal(normalizeSite({}, false).nodes[0].title, 'AI Hub');
assert.equal(nodeDefaults[0].title, 'AI Hub');
console.log('  ✔ nodes 每次返回独立副本');

// 3. 自定义节点：文案、路径、新窗口、色调、▶ 都保留
//    注：normalizeSite 会把缺失的默认节点回填到 nodeDefaults.length 个，
//    且缺打字练习时会把「打字练习」插回第 2 位，所以自定义的「画板」落在第 3 位。
const custom = validateAppearance({ ...base, nodes: [
  { icon: '🦊', title: '我的狐狸', sub: 'CUSTOM', href: 'https://example.com/fox', target: '_blank', tone: 'violet', play: true },
  { icon: 'board', title: '画板', href: 'board/', tone: 'rose' }
] });
assert.equal(custom.nodes.length, 11);
assert.equal(custom.nodes[0].icon, '🦊');
assert.equal(custom.nodes[0].tone, 'violet');
assert.equal(custom.nodes[0].target, '_blank');
assert.equal(custom.nodes[2].icon, 'board');
assert.equal(custom.nodes[2].target, '_self');
assert.equal(custom.nodes[2].play, false);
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
//    坏条目被丢弃后，剩余条目仍会被回填到 nodeDefaults.length 个。
const loose = normalizeSite({ nodes: [{ title: '', href: '/' }, { title: '好节点', href: '/ok' }] }, false);
assert.equal(loose.nodes.length, 11);
assert.equal(loose.nodes[0].title, '好节点');
assert.equal(normalizeSite({ nodes: [] }, false).nodes.length, 11);
assert.equal(normalizeSite({ nodes: [{ title: '', href: '' }] }, false).nodes.length, 11);
console.log('  ✔ 非严格模式逐条降级 / 全坏回默认');

// 5b. 回归：回填与裁剪的容量必须跟随 nodeDefaults.length，不能写死数字。
//     早前写死 8，nodeDefaults 扩到 10 之后，3 个自定义节点只会回填到 8 个，
//     末尾默认节点被静默丢弃 —— 这里锁死「回填到 nodeDefaults.length」。
const restored = normalizeSite({ nodes: [
  { icon: 'a', title: '甲', href: '/a/' }, { icon: 'b', title: '乙', href: '/b/' }, { icon: 'c', title: '丙', href: '/c/' }
] }, false);
assert.equal(restored.nodes.length, nodeDefaults.length);
//     自定义节点占满槽位时放不下全部默认项，回填按 nodeDefaults 顺序取优先级最高的，
//     因此前 (nodeDefaults.length - 自定义数) 个默认项必须都在。
const slotsForDefaults = nodeDefaults.length - 3;
for (const d of nodeDefaults.slice(0, slotsForDefaults)) {
  assert.ok(restored.nodes.some(n => n.title === d.title), '回填丢失高优先级默认节点：' + d.title);
}
//     同样地，删掉打字练习且无节拍护盾时，插回打字练习不得截断掉末尾默认节点。
const noTyping = nodeDefaults.map(n => ({ ...n })).filter(n => n.icon !== 'typing' && n.icon !== 'rhythm');
const retyped = normalizeSite({ nodes: noTyping }, false);
assert.equal(retyped.nodes.length, nodeDefaults.length);
for (const d of nodeDefaults) {
  assert.ok(retyped.nodes.some(n => n.title === d.title), '插回打字练习后丢失默认节点：' + d.title);
}
console.log('  ✔ 回填/裁剪容量跟随 nodeDefaults.length');

// 6. 喜色白名单完整
assert.deepEqual(nodeTones, ['accent', 'blue', 'steel', 'green', 'lime', 'teal', 'rose', 'gold', 'violet']);
console.log('  ✔ 色调白名单 9 种');

console.log('\n接入节点设置单测通过\n');
