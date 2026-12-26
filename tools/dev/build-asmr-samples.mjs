// 生成 ZF ASMR #3 拟声素材融合产物（样例工具定义 / 数据清单 / 致谢）
// 输入：asmr/audio/manifest.json + asmr/audio/_manifests/*.json（备选变体说明）+ asmr/audio/CREDITS.md
// 输出：asmr/js/sample-tools.js、asmr/data/sample-tools.json、asmr/ATTRIBUTIONS.md
// 用法：node tools/dev/build-asmr-samples.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AUDIO = path.join(ROOT, 'asmr', 'audio');
const manifest = JSON.parse(fs.readFileSync(path.join(AUDIO, 'manifest.json'), 'utf8'));

/** 合成素材 id → 契约固定工具 id / 分类 / 图标 */
const MAP = {
  ear_pick: { id: 'ear-pick', cat: 'pleasure', icon: '🥄' },
  cotton_swab: { id: 'ear-cotton', cat: 'pleasure', icon: '🧷' },
  feather: { id: 'ear-feather', cat: 'pleasure', icon: '🪶' },
  brush: { id: 'ear-brush', cat: 'pleasure', icon: '🖌️' },
  ear_blow: { id: 'ear-blow', cat: 'pleasure', icon: '💨' },
  ear_tap: { id: 'ear-tap', cat: 'pleasure', icon: '👆' },
  ear_whisper: { id: 'ear-whisper', cat: 'pleasure', icon: '🤫' },
  water_pour: { id: 'water-pour', cat: 'bottle', icon: '🫗' },
  water_glug: { id: 'bottle-glug', cat: 'bottle', icon: '🍶' },
  water_stir: { id: 'bottle-stir', cat: 'bottle', icon: '🌀' },
  nsfw_whisper: { id: 'nsfw-whisper', cat: 'nsfw', icon: '🫦' },
  nsfw_breath: { id: 'nsfw-breath', cat: 'nsfw', icon: '😮‍💨' },
  nsfw_blow: { id: 'nsfw-blow', cat: 'nsfw', icon: '🌬️' },
  nsfw_kiss: { id: 'nsfw-kiss', cat: 'nsfw', icon: '😘' },
  nsfw_heartbeat: { id: 'nsfw-heartbeat', cat: 'nsfw', icon: '💓' },
  nsfw_sheets: { id: 'nsfw-sheets', cat: 'nsfw', icon: '🛏️' },
  nsfw_sigh: { id: 'nsfw-sigh', cat: 'nsfw', icon: '😮‍💨' },
  nsfw_moan: { id: 'nsfw-moan', cat: 'nsfw', icon: '🫠' },
  nsfw_gasp: { id: 'nsfw-gasp', cat: 'nsfw', icon: '😲' },
  nsfw_nuzzle: { id: 'nsfw-nuzzle', cat: 'nsfw', icon: '🥰' },
  nsfw_fabric: { id: 'nsfw-fabric', cat: 'nsfw', icon: '👕' },
  nsfw_hum: { id: 'nsfw-hum', cat: 'nsfw', icon: '🎵' },
  nsfw_neck_kiss: { id: 'nsfw-neck-kiss', cat: 'nsfw', icon: '💋' },
  // 工具库扩充（AI 文生音频素材）：触发音 tactile + 冰饮 bottle
  bubble_wrap: { id: 'bubble-wrap', cat: 'tactile', icon: '💭' },
  page_turn: { id: 'page-turn', cat: 'tactile', icon: '📖' },
  hair_comb: { id: 'hair-comb', cat: 'tactile', icon: '💇' },
  scalp: { id: 'scalp', cat: 'tactile', icon: '💆' },
  scalp_massage: { id: 'scalp', cat: 'tactile', icon: '💆' },
  glass_tap: { id: 'glass-tap', cat: 'tactile', icon: '🥃' },
  wood_tap: { id: 'wood-tap', cat: 'tactile', icon: '🪑' },
  ice_clink: { id: 'ice-clink', cat: 'bottle', icon: '🧊' },
  sparkling: { id: 'sparkling', cat: 'bottle', icon: '💦' },
  straw: { id: 'straw', cat: 'bottle', icon: '🥤' },
  // 工具库二次扩充：触感触发音 tactile + 饮品 bottle
  paper_tear: { id: 'paper-tear', cat: 'tactile', icon: '📄' },
  spoon_clink: { id: 'spoon-clink', cat: 'tactile', icon: '🥄' },
  keyboard_typing: { id: 'keyboard-typing', cat: 'tactile', icon: '⌨️' },
  hair_clipper: { id: 'hair-clipper', cat: 'tactile', icon: '💈' },
  tea_pour: { id: 'tea-pour', cat: 'bottle', icon: '🍵' },
  coffee_machine: { id: 'coffee-machine', cat: 'bottle', icon: '☕' },
  // 耳语素材扩展：whisper 分类（非露骨）
  whisper_soft: { id: 'whisper-soft', cat: 'whisper', icon: '💬' },
  whisper_lullaby: { id: 'whisper-lullaby', cat: 'whisper', icon: '🌙' },
  whisper_close: { id: 'whisper-close', cat: 'whisper', icon: '👂' },
  whisper_dual: { id: 'whisper-dual', cat: 'whisper', icon: '🔁' },
  whisper_breathy: { id: 'whisper-breathy', cat: 'whisper', icon: '🌬️' },
  whisper_en: { id: 'whisper-en', cat: 'whisper', icon: '🔤' },
};

// 契约固定中文名（与 CONTRACT.md §4 一致，扩充工具沿用同名规则）
const NAMES = {
  'ear-pick': '耳勺', 'ear-cotton': '棉签', 'ear-feather': '羽毛', 'ear-brush': '刷子',
  'ear-blow': '吹气', 'ear-tap': '轻敲', 'ear-whisper': '耳语',
  'water-pour': '倒水', 'bottle-glug': '水瓶咕嘟', 'bottle-stir': '搅拌',
  'nsfw-whisper': '耳语', 'nsfw-breath': '呼吸', 'nsfw-blow': '吹气',
  'nsfw-kiss': '轻吻', 'nsfw-heartbeat': '心跳', 'nsfw-sheets': '床单摩擦',
  'nsfw-sigh': '轻叹', 'nsfw-moan': '轻吟', 'nsfw-gasp': '轻喘',
  'nsfw-nuzzle': '贴耳轻蹭', 'nsfw-fabric': '衣料摩挲', 'nsfw-hum': '低哼',
  'nsfw-neck-kiss': '颈侧轻吻',
  'bubble-wrap': '气泡纸', 'page-turn': '翻书', 'hair-comb': '梳头', 'scalp': '头皮按摩',
  'glass-tap': '玻璃轻敲', 'wood-tap': '木质轻敲', 'ice-clink': '冰块', 'sparkling': '气泡水', 'straw': '吸管',
  'paper-tear': '撕纸', 'spoon-clink': '金属勺轻碰', 'keyboard-typing': '键盘打字', 'hair-clipper': '理发推子',
  'tea-pour': '倒茶', 'coffee-machine': '咖啡机',
  'whisper-soft': '温柔耳语', 'whisper-lullaby': '晚安哄睡耳语', 'whisper-close': '贴耳低语',
  'whisper-dual': '左右耳交替耳语', 'whisper-breathy': '气声耳语', 'whisper-en': '英文耳语',
};

// 读取分片 manifest 里的备选说明（note）
const notes = new Map();
const manDir = path.join(AUDIO, '_manifests');
if (fs.existsSync(manDir)) {
  for (const f of fs.readdirSync(manDir).filter((n) => n.endsWith('.json'))) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(manDir, f), 'utf8')); } catch { continue; }
    for (const t of j.tools || []) {
      for (const v of t.variants || []) {
        if (v && v.file && v.note) notes.set(v.file, v.note);
      }
    }
  }
}

function shortVariantName(note) {
  if (!note) return '备选';
  const head = String(note).split('，')[0].replace(/的备选$/, '').trim();
  return head.length > 12 ? head.slice(0, 12) : (head || '备选');
}

const tools = [];
const missing = [];
for (const t of manifest.tools || []) {
  const m = MAP[t.id];
  if (!m) throw new Error('未知素材 id：' + t.id);
  const variantDefs = [];
  const audio = {};
  const primaryRel = t.primary;
  const fileList = (t.files || []).map((f) => (typeof f === 'string' ? { path: f } : f));
  const ordered = [primaryRel, ...fileList.map((f) => f.path).filter((p) => p !== primaryRel)];
  ordered.forEach((rel, idx) => {
    const full = path.join(AUDIO, rel);
    if (!fs.existsSync(full)) { missing.push(rel); return; }
    const vid = idx === 0 ? 'a' : String.fromCharCode(97 + idx);
    const vname = idx === 0 ? '标准' : shortVariantName(notes.get(rel));
    variantDefs.push({ id: vid, name: vname });
    audio[vid] = { src: `../audio/${rel.replace(/\\/g, '/')}`, loop: idx === 0 ? !!t.loop : true, note: notes.get(rel) || '' };
  });
  // 备选若原主文件 loop=false，备选取原 loop 值（同一工具手感一致），仅当主为 true 时保持 true
  if (variantDefs.length > 1 && !t.loop) {
    for (const k of Object.keys(audio)) audio[k].loop = false;
  }
  tools.push({
    id: m.id,
    name: NAMES[m.id] || t.name_zh,
    category: m.cat,
    icon: m.icon,
    kind: 'sample',
    nsfw: m.cat === 'nsfw',
    desc: t.description || '',
    attribution: t.attribution || '',
    license: t.license || 'AI-generated',
    source: t.source || 'ai',
    loop: !!t.loop,
    duration: t.duration_sec || 0,
    variants: variantDefs,
    audio,
  });
}
if (missing.length) throw new Error('缺少音频文件：\n' + missing.join('\n'));

// ── 1) asmr/data/sample-tools.json（公开数据清单）────────────────────────────
const totalBytes = tools.reduce((sum, t) => sum + t.variants.reduce((s, v) => {
  try { return s + fs.statSync(path.resolve(ROOT, 'asmr', 'js', t.audio[v.id].src)).size; } catch { return s; }
}, 0), 0);
const dataOut = {
  version: 1,
  generatedBy: 'tools/dev/build-asmr-samples.mjs',
  base: '/asmr/audio/',
  license: manifest.license || 'AI-generated',
  totalTools: tools.length,
  totalBytes,
  tools: tools.map((t) => ({
    id: t.id, name: t.name, category: t.category, icon: t.icon, nsfw: t.nsfw,
    desc: t.desc, loop: t.loop, duration: t.duration, license: t.license, source: t.source,
    attribution: t.attribution || null,
    variants: t.variants.map((v) => ({
      id: v.id, name: v.name, src: '/asmr/' + t.audio[v.id].src.replace(/^\.\.\//, ''),
      loop: t.audio[v.id].loop, note: t.audio[v.id].note || '',
    })),
  })),
};
fs.writeFileSync(path.join(ROOT, 'asmr', 'data', 'sample-tools.json'), JSON.stringify(dataOut, null, 2) + '\n', 'utf8');

// ── 2) asmr/js/sample-tools.js ───────────────────────────────────────────────
const defs = tools.map((t) => {
  const vlist = t.variants.map((v) => ({ id: v.id, name: v.name }));
  const amap = {};
  for (const v of t.variants) {
    amap[v.id] = `{ file: ${JSON.stringify(t.audio[v.id].src)}, loop: ${t.audio[v.id].loop} }`;
  }
  return `  makeSampleTool({
    id: ${JSON.stringify(t.id)},
    name: ${JSON.stringify(t.name)},
    category: ${JSON.stringify(t.category)},
    icon: ${JSON.stringify(t.icon)},
    nsfw: ${!!t.nsfw},
    desc: ${JSON.stringify(t.desc)},
    attribution: ${JSON.stringify(t.attribution || 'AI 生成（本项目内生成）')},
    variants: ${JSON.stringify(vlist)},
    audio: {
${t.variants.map((v) => `      ${JSON.stringify(v.id)}: ${amap[v.id]},`).join('\n')}
    },
  }),`;
}).join('\n');

const catSummary = {};
for (const t of tools) catSummary[t.category] = (catSummary[t.category] || 0) + 1;
const catLine = Object.entries(catSummary).map(([k, v]) => `${k} ${v}`).join(' · ');
const js = `// ZF ASMR · 拟声素材工具（AI 文生音频融合产物）
// 自动生成：node tools/dev/build-asmr-samples.mjs —— 请勿手改；素材改动后重跑脚本。
// 音频文件：asmr/audio/<category>/<tool>/<file>.mp3（AI 文生音频筛选入库，见 asmr/ATTRIBUTIONS.md）
// ${tools.length} 个工具：${catLine}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function resolveUrl(rel) {
  return new URL(rel, import.meta.url).href;
}

/**
 * 创建一个音频素材 ToolInstance。
 *  · start() 异步解码并播放（首次加载后由引擎缓存）；loop 素材无缝循环，非 loop 素材保持按住会自动重播。
 *  · stop() 约 30ms 淡出后停源；幂等，支持反复启停。
 *  · setSpeed(0.5–1.5) 实时改 playbackRate；setVariant(id) 切到对应备选音色（播放中会立即切换）。
 */
function createSampleInstance(tool, env) {
  const ctx = env.ctx;
  const audio = tool.audio || {};
  const defVariant = (tool.variants && tool.variants[0] && tool.variants[0].id) || 'a';
  let variant = defVariant;
  let speed = 1;
  let started = false;
  let disposed = false;
  let current = null; // { src, gain }
  let token = 0;
  let replayTimer = null;

  function clearReplay() {
    if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
  }

  function teardownCurrent(fade) {
    const cur = current;
    current = null;
    if (!cur) return;
    try {
      const t = ctx.currentTime;
      if (fade) {
        cur.gain.gain.cancelScheduledValues(t);
        cur.gain.gain.setTargetAtTime(0, t, 0.01);
        cur.src.stop(t + 0.05);
      } else {
        cur.src.stop();
      }
    } catch (_) { /* 已停止 */ }
    const g = cur.gain;
    setTimeout(() => { try { g.disconnect(); } catch (_) {} }, fade ? 120 : 0);
  }

  async function beginPlayback() {
    const my = ++token;
    const v = audio[variant] || audio[defVariant];
    if (!v) return;
    let buf;
    try {
      buf = await env.loadBuffer(resolveUrl(v.file));
    } catch (err) {
      console.warn('[asmr] sample load failed:', tool.id, err);
      return;
    }
    if (disposed || !started || my !== token) return;
    teardownCurrent(false);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !!v.loop;
    src.playbackRate.value = speed;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + 0.02);
    src.connect(gain);
    gain.connect(env.input);
    src.onended = () => {
      try { gain.disconnect(); } catch (_) {}
      if (!current || current.src !== src) return;
      current = null;
      // 非循环素材：仍处于按住状态 → 间隔一小段后自动重播，形成连续体验
      if (started && !disposed && !v.loop) {
        clearReplay();
        replayTimer = setTimeout(() => {
          replayTimer = null;
          if (started && !disposed && !current) beginPlayback();
        }, Math.round(260 / clamp(speed, 0.5, 1.5)));
      }
    };
    try { src.start(t); } catch (err) { console.warn('[asmr] sample start failed:', tool.id, err); return; }
    current = { src, gain };
  }

  return {
    start() {
      if (disposed || started) return;
      started = true;
      beginPlayback();
    },
    stop() {
      if (!started) return;
      started = false;
      token++;
      clearReplay();
      teardownCurrent(true);
    },
    setSpeed(mult) {
      speed = clamp(Number(mult) || 1, 0.5, 1.5);
      if (current) {
        try { current.src.playbackRate.value = speed; } catch (_) {}
      }
    },
    setVariant(id) {
      if (!id || !audio[id] || id === variant) return;
      variant = id;
      if (started && !disposed) {
        token++;
        clearReplay();
        teardownCurrent(true);
        beginPlayback();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      started = false;
      token++;
      clearReplay();
      teardownCurrent(false);
    },
  };
}

function makeSampleTool(spec) {
  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    icon: spec.icon,
    kind: 'sample',
    nsfw: !!spec.nsfw,
    desc: spec.desc,
    attribution: spec.attribution,
    variants: spec.variants,
    audio: spec.audio,
    create(env) { return createSampleInstance(this, env); },
  };
}

export const SAMPLE_TOOLS = [
${defs}
];

export default SAMPLE_TOOLS;
`;
fs.writeFileSync(path.join(ROOT, 'asmr', 'js', 'sample-tools.js'), js, 'utf8');

// ── 3) asmr/ATTRIBUTIONS.md（音频素材授权与署名）──────────────────────────────
const credits = fs.readFileSync(path.join(AUDIO, 'CREDITS.md'), 'utf8');
const attr = `# ZF ASMR 素材授权与署名\n\n> 本文件由 \`tools/dev/build-asmr-samples.mjs\` 从 \`asmr/audio/CREDITS.md\` 自动生成。\n> 场景底图（#4）的来源与授权见 \`asmr/data/scene-licenses.md\`（原始文件：\`asmr/scenes/SOURCES.md\`）。\n\n${credits.replace(/^# .*\n+/, '')}`;
fs.writeFileSync(path.join(ROOT, 'asmr', 'ATTRIBUTIONS.md'), attr, 'utf8');

console.log(`build-asmr-samples: tools=${tools.length}, variants=${tools.reduce((s, t) => s + t.variants.length, 0)}`);
for (const t of tools) console.log(`  ${t.category.padEnd(8)} ${t.id.padEnd(16)} ${t.name.padEnd(6)} variants=${t.variants.map((v) => v.id + ':' + v.name).join('/')}`);