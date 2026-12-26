// 生成 ASMR CMS 静态默认兜底快照：asmr/data/cms-defaults.json
// 输入：builtin-tools.json / sample-tools.json / scenes/manifest.json
// 用途：Worker 端（src/asmr-cms.js）在 KV 无覆盖时提供默认配置、单项/整块恢复默认。
// 修改静态工具/场景后重跑：node --no-warnings tools/dev/build-asmr-cms-defaults.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));

const builtin = readJson('asmr/data/builtin-tools.json').tools || [];
const sample = readJson('asmr/data/sample-tools.json').tools || [];
const sceneManifest = readJson('asmr/scenes/manifest.json').scenes || [];
const sampleById = new Map(sample.map((t) => [t.id, t]));

export const DEFAULT_CATEGORIES = [
  { id: 'scene', name: '场景', icon: '🌄', hidden: false, nsfw: false },
  { id: 'weather', name: '雨 / 雷', icon: '🌧', hidden: false, nsfw: false },
  { id: 'nature', name: '自然', icon: '🍃', hidden: false, nsfw: false },
  { id: 'fire', name: '篝火 / 壁炉', icon: '🔥', hidden: false, nsfw: false },
  { id: 'flow', name: '溪流 / 瀑布', icon: '💧', hidden: false, nsfw: false },
  { id: 'pleasure', name: '掏耳朵', icon: '👂', hidden: false, nsfw: false },
  { id: 'bottle', name: '水瓶 / 冰饮', icon: '🍶', hidden: false, nsfw: false },
  { id: 'tactile', name: '触发音', icon: '🖐', hidden: false, nsfw: false },
  { id: 'whisper', name: '耳语', icon: '🤫', hidden: false, nsfw: false },
  { id: 'nsfw', name: 'NSFW', icon: '🔞', hidden: false, nsfw: true },
  { id: 'device', name: '设备', icon: '🔊', hidden: false, nsfw: false },
];

const randomWhisperDesc = '每次播放从所有耳语类音频中随机抽一条，播完自动随机换下一条且不连续重复同一条';

const tools = builtin.map((t, index) => {
  const st = sampleById.get(t.id) || null;
  const isRandom = t.id === 'whisper-random';
  const isSpeaker = t.id === 'speaker';
  const kind = st || isRandom ? 'sample' : 'synth';
  const variants = st
    ? (st.variants || []).map((v) => ({
        id: v.id,
        name: v.name || v.id,
        src: v.src,
        loop: v.loop !== false,
        loopStart: null,
        loopEnd: null,
        gain: 1,
        note: v.note || '',
      }))
    : [];
  const out = {
    id: t.id,
    name: t.name || t.id,
    icon: t.icon || '🎛',
    desc: st ? (st.desc || '') : (isRandom ? randomWhisperDesc : ''),
    category: t.category || 'device',
    nsfw: !!(t.nsfw || (st && st.nsfw)),
    order: index,
    hidden: false,
    defaultVolume: 0.8,
    defaultSpeed: 1,
    kind,
    source: isSpeaker ? 'builtin' : (st ? 'sample' : 'synth'),
    builtin: true,
    variants,
  };
  if (isSpeaker) out.maxVolume = 0.8;
  if (isRandom) out.special = 'random-whisper';
  if (st) {
    out.loop = st.loop !== false;
    if (st.duration) out.duration = st.duration;
  }
  return out;
});

const scenes = sceneManifest.map((s, index) => ({
  id: s.id,
  name: s.name || s.id,
  period: s.period === 'night' ? 'night' : 'day',
  weather: s.weather || 'sunny',
  image: '/asmr/scenes/' + s.file + '?v=20261219',
  hidden: false,
  order: index,
  builtin: true,
}));

export const DEFAULT_CONTENT = {
  siteTitle: 'ZF ASMR · 沉浸式声音工作台 — ZFSN',
  brandTitle: 'ZF <em>ASMR</em>',
  brandSubtitle: 'ZFSN // ASMR LAB',
  workspaceHint: '左键按住使用 · 右键放置 · 滚轮调速 · 点击左右耳调接收音量',
  ageTitle: '🔞 18+ 内容确认',
  ageText: 'NSFW 分类仅包含<strong>亲密暗示向</strong>的耳语、呼吸、轻吻、心跳、床单摩擦、轻叹、轻吟等声音，不含任何露骨色情内容与可辨对白。<br />请确认你已年满 18 周岁，并自愿进入该分类。',
  credits: '底图来源：AI 生成（Doubao / Seedream 5.5），无第三方版权 · <a href="/asmr/scenes/SOURCES.md" target="_blank" rel="noopener">来源与授权清单</a>',
  onboardingTitle: '🧭 欢迎使用 ZF ASMR',
  onboardingSteps: [
    {
      icon: '🖱️',
      title: '第 1 步 · 拿取与使用',
      body: '点击下方工具卡片拿取工具（会跟随光标），在工作区<strong>左键按住使用</strong>、松开停止；触屏用户点击卡片后<strong>按住屏幕</strong>即可使用。',
      sub: '工具栏左侧 ⭐收藏 / 🕘最近 可快速找到常用与刚用过的工具。',
    },
    {
      icon: '🎯',
      title: '第 2 步 · 放置与调速',
      body: '拿着工具时在工作区<strong>右键放置</strong>，工具会常驻发声；放置位置越靠左 / 右，声像越偏左 / 右。左键点已放置工具可开关，右键可拿回；触屏长按 = 右键。',
      sub: '<strong>滚轮</strong>调节手里、悬停已放置工具或工具卡片的速度（0.5–1.5x）；点 ⚙ 调音量 / 速度 / 变体。',
    },
    {
      icon: '⌨️',
      title: '第 3 步 · 调音、锁屏与快捷键',
      body: '点耳麦左右耳调接收音量，顶部可切预设、睡眠定时、声景可视化与总音量。睡眠定时到点会渐弱淡出并暂停；手机锁屏 / 切后台可继续播放并支持系统媒体控制。',
      sub: '',
    },
  ],
};

const payload = {
  version: 'defaults-1',
  generatedAt: new Date().toISOString(),
  categories: DEFAULT_CATEGORIES,
  tools,
  scenes,
  content: DEFAULT_CONTENT,
};

const outPath = path.join(ROOT, 'asmr/data/cms-defaults.json');
writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log(`cms-defaults.json: tools=${tools.length} sample=${tools.filter((t) => t.kind === 'sample').length} scenes=${scenes.length} categories=${DEFAULT_CATEGORIES.length}`);