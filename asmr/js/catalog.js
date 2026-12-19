// ZF ASMR · 工具目录：内置工具 + 动态加载各工单产物（缺失时自动降级）

export const CATEGORIES = [
  { id: 'scene', name: '场景', icon: '🌄' },
  { id: 'weather', name: '雨 / 雷', icon: '🌧' },
  { id: 'nature', name: '自然', icon: '🍃' },
  { id: 'fire', name: '篝火 / 壁炉', icon: '🔥' },
  { id: 'flow', name: '溪流 / 瀑布', icon: '💧' },
  { id: 'pleasure', name: '掏耳朵', icon: '👂' },
  { id: 'bottle', name: '水瓶 / 冰饮', icon: '🍶' },
  { id: 'tactile', name: '触发音', icon: '🖐' },
  { id: 'nsfw', name: 'NSFW', icon: '🔞', nsfw: true },
  { id: 'mine', name: '我的音频', icon: '💾' },
  { id: 'device', name: '设备', icon: '🔊' },
];

/** 小音箱：放置后麦克风输入只从音箱所在位置（声像）出声，不直接进耳机 */
export function createSpeakerTool() {
  return {
    id: 'speaker',
    name: '小音箱',
    category: 'device',
    icon: '🔊',
    kind: 'synth',
    builtin: true,
    noVolumeDefaults: true,
    maxVolume: 0.8,
    desc: '放置后把麦克风的声音从音箱所在位置放出来（不直通耳机）；已加防爆音限幅，音量上限 80%',
    create(env) {
      let on = false;
      return {
        start() {
          if (on) return;
          on = true;
          env.engine.connectMic(env.input);
        },
        stop() {
          if (!on) return;
          on = false;
          env.engine.disconnectMic(env.input);
        },
        setSpeed() {},
        dispose() {
          if (on) { on = false; env.engine.disconnectMic(env.input); }
        },
      };
    },
  };
}

async function tryImport(spec) {
  try {
    return await import(spec);
  } catch (err) {
    // 文件不存在 / 尚未合入：静默降级
    const msg = String(err?.message || err);
    if (/Failed to fetch|Importing a module script failed|Cannot find module|404|ERR_MODULE_NOT_FOUND/i.test(msg)) return null;
    console.warn('[asmr] 模块加载失败：', spec, err);
    return null;
  }
}

/**
 * 加载全部工具定义。
 * 顺序：synth-tools.js（#2）→ sample-tools.js（#3）→ test-tones.js（兜底）→ 小音箱（内置）
 */
export async function loadTools() {
  const list = [];
  const seen = new Set();
  const add = (tools, source) => {
    if (!Array.isArray(tools)) return;
    for (const t of tools) {
      if (!t || !t.id || seen.has(t.id)) continue;
      seen.add(t.id);
      list.push({ ...t, _source: t._source || source });
    }
  };

  const synthMod = await tryImport('./synth-tools.js');
  add(synthMod?.SYNTH_TOOLS, 'synth');
  const sampleMod = await tryImport('./sample-tools.js');
  add(sampleMod?.SAMPLE_TOOLS, 'sample');
  if (!list.length) {
    const testMod = await tryImport('./test-tones.js');
    add(testMod?.TEST_TONES, 'test');
  }
  add([createSpeakerTool()], 'builtin');
  return list;
}

/** 按分类分组，只保留有工具的分类（顺序按 CATEGORIES） */
export function groupTools(tools) {
  const groups = [];
  for (const c of CATEGORIES) {
    const items = tools.filter((t) => t.category === c.id);
    if (c.id === 'scene') {
      // 场景分类由 #4 场景模块接管；即使没有普通工具也允许占位
      groups.push({ ...c, tools: items, scene: true });
      continue;
    }
    if (!items.length) continue;
    groups.push({ ...c, tools: items });
  }
  return groups;
}