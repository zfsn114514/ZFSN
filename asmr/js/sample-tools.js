// ZF ASMR · 拟声素材工具（AI 文生音频融合产物）
// 自动生成：node tools/dev/build-asmr-samples.mjs —— 请勿手改；素材改动后重跑脚本。
// 音频文件：asmr/audio/<category>/<tool>/<file>.mp3（AI 文生音频筛选入库，见 asmr/ATTRIBUTIONS.md）
// 44 个工具：pleasure 7 · bottle 8 · nsfw 13 · tactile 10 · whisper 6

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
  makeSampleTool({
    id: "ear-pick",
    name: "耳勺",
    category: "pleasure",
    icon: "🥄",
    nsfw: false,
    desc: "金属耳勺轻刮耳道的细微沙沙与清脆刮擦声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"木质耳勺轻柔刮擦"}],
    audio: {
      "a": { file: "../audio/ear/ear_pick/ear_pick-01.mp3", loop: true },
      "b": { file: "../audio/ear/ear_pick/ear_pick-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "ear-cotton",
    name: "棉签",
    category: "pleasure",
    icon: "🧷",
    nsfw: false,
    desc: "棉签在耳边轻转、棉絮摩擦的柔软沙沙声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"棉签绕耳慢转"}],
    audio: {
      "a": { file: "../audio/ear/cotton_swab/cotton_swab-01.mp3", loop: true },
      "b": { file: "../audio/ear/cotton_swab/cotton_swab-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "ear-feather",
    name: "羽毛",
    category: "pleasure",
    icon: "🪶",
    nsfw: false,
    desc: "羽毛轻扫耳廓与面颊的细微风拂、羽絮沙沙声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"羽毛慢扫皮肤"}],
    audio: {
      "a": { file: "../audio/ear/feather/feather-01.mp3", loop: true },
      "b": { file: "../audio/ear/feather/feather-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "ear-brush",
    name: "刷子",
    category: "pleasure",
    icon: "🖌️",
    nsfw: false,
    desc: "小毛刷轻刷皮肤与耳廓的刷毛摩擦声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"小毛刷轻刷耳廓"}],
    audio: {
      "a": { file: "../audio/ear/brush/brush-01.mp3", loop: true },
      "b": { file: "../audio/ear/brush/brush-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "ear-blow",
    name: "吹气",
    category: "pleasure",
    icon: "💨",
    nsfw: false,
    desc: "对着麦克风/耳边轻轻吹气的柔和气流声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"带轻微呼吸起伏的备选气流"}],
    audio: {
      "a": { file: "../audio/ear/ear_blow/ear_blow-01.mp3", loop: true },
      "b": { file: "../audio/ear/ear_blow/ear_blow-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "ear-tap",
    name: "轻敲",
    category: "pleasure",
    icon: "👆",
    nsfw: false,
    desc: "指甲或手指轻轻敲击耳廓/耳麦的不规则轻柔敲击声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"更轻的指尖/木质敲击备选"}],
    audio: {
      "a": { file: "../audio/ear/ear_tap/ear_tap-01.mp3", loop: false },
      "b": { file: "../audio/ear/ear_tap/ear_tap-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "ear-whisper",
    name: "耳语",
    category: "pleasure",
    icon: "🤫",
    nsfw: false,
    desc: "贴近耳朵的轻柔气声低语，词句含糊不可辨",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"短语感更强的备选耳语"}],
    audio: {
      "a": { file: "../audio/ear/ear_whisper/ear_whisper-01.mp3", loop: true },
      "b": { file: "../audio/ear/ear_whisper/ear_whisper-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "water-pour",
    name: "倒水",
    category: "bottle",
    icon: "🫗",
    nsfw: false,
    desc: "往玻璃杯或水瓶中注水的清脆水流声，渐强的连续流水与轻微水花。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/water/water_pour/water_pour-01.mp3", loop: false },
      "b": { file: "../audio/water/water_pour/water_pour-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "bottle-glug",
    name: "水瓶咕嘟",
    category: "bottle",
    icon: "🍶",
    nsfw: false,
    desc: "倒置水瓶口咕嘟冒泡、低沉吞咽式的循环水声，带空气回泡。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/water/water_glug/water_glug-01.mp3", loop: true },
      "b": { file: "../audio/water/water_glug/water_glug-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "bottle-stir",
    name: "搅拌",
    category: "bottle",
    icon: "🌀",
    nsfw: false,
    desc: "用吸管或勺子在瓶中搅动清水的连续搅动声，液体沿瓶壁回旋并伴轻微气泡。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/water/water_stir/water_stir-01.mp3", loop: true },
      "b": { file: "../audio/water/water_stir/water_stir-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-whisper",
    name: "耳语",
    category: "nsfw",
    icon: "🫦",
    nsfw: true,
    desc: "贴近耳边的亲密低语与气声呢喃，内容不可辨，单次触发。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_whisper/nsfw_whisper-01.mp3", loop: false },
      "b": { file: "../audio/nsfw/nsfw_whisper/nsfw_whisper-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "nsfw-breath",
    name: "呼吸",
    category: "nsfw",
    icon: "😮‍💨",
    nsfw: true,
    desc: "耳边轻柔均匀的呼吸声，节奏平稳，可循环播放。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_breath/nsfw_breath-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_breath/nsfw_breath-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-blow",
    name: "吹气",
    category: "nsfw",
    icon: "🌬️",
    nsfw: true,
    desc: "贴近耳边与颈侧的轻柔暖气流，暧昧克制，单次触发。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_blow/nsfw_blow-01.mp3", loop: false },
      "b": { file: "../audio/nsfw/nsfw_blow/nsfw_blow-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "nsfw-kiss",
    name: "轻吻",
    category: "nsfw",
    icon: "😘",
    nsfw: true,
    desc: "嘴唇轻触脸颊/耳畔的轻柔亲吻声，一两下，克制不露骨。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_kiss/nsfw_kiss-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "nsfw-heartbeat",
    name: "心跳",
    category: "nsfw",
    icon: "💓",
    nsfw: true,
    desc: "贴耳的稳定低频心跳声，可循环。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_heartbeat/nsfw_heartbeat-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_heartbeat/nsfw_heartbeat-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-sheets",
    name: "床单摩擦",
    category: "nsfw",
    icon: "🛏️",
    nsfw: true,
    desc: "身体翻动带动床单被褥的布料摩擦沙沙声，可循环。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_sheets/nsfw_sheets-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_sheets/nsfw_sheets-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "bubble-wrap",
    name: "气泡纸",
    category: "tactile",
    icon: "💭",
    nsfw: false,
    desc: "按压、捏破气泡纸泡泡的清脆爆裂声，连续多粒、带轻微薄膜摩擦与气压释放声。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/trigger/bubble_wrap/bubble_wrap-01.mp3", loop: false },
      "b": { file: "../audio/trigger/bubble_wrap/bubble_wrap-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "page-turn",
    name: "翻书",
    category: "tactile",
    icon: "📖",
    nsfw: false,
    desc: "翻动书页的纸张沙沙摩擦声，近距干声，单次触发。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/trigger/page_turn/page_turn-01.mp3", loop: false },
      "b": { file: "../audio/trigger/page_turn/page_turn-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "hair-comb",
    name: "梳头",
    category: "tactile",
    icon: "💇",
    nsfw: false,
    desc: "梳子/发梳梳过头发的顺滑沙沙与发丝摩擦声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"塑料梳梳发、梳发起伏更明"}],
    audio: {
      "a": { file: "../audio/hair/hair_comb/hair_comb-01.mp3", loop: true },
      "b": { file: "../audio/hair/hair_comb/hair_comb-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "scalp",
    name: "头皮按摩",
    category: "tactile",
    icon: "💆",
    nsfw: false,
    desc: "指腹在头皮上缓慢打圈按摩并轻抓头皮的柔和沙沙摩擦声，近距干声、放松自然，无音乐无旁白。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/hair/scalp_massage/scalp_massage-01.mp3", loop: false },
      "b": { file: "../audio/hair/scalp_massage/scalp_massage-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "glass-tap",
    name: "玻璃轻敲",
    category: "tactile",
    icon: "🥃",
    nsfw: false,
    desc: "指甲/小勺/指节轻敲玻璃杯或玻璃瓶的清脆玻璃叮当声，带短促余韵。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/trigger/glass_tap/glass_tap-01.mp3", loop: false },
      "b": { file: "../audio/trigger/glass_tap/glass_tap-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "wood-tap",
    name: "木质轻敲",
    category: "tactile",
    icon: "🪑",
    nsfw: false,
    desc: "指节/指甲轻敲实木桌面或木块的清脆木质敲击声，近距干声、间隔自然",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"更短促清脆的木质敲击备选"}],
    audio: {
      "a": { file: "../audio/trigger/wood_tap/wood_tap-01.mp3", loop: false },
      "b": { file: "../audio/trigger/wood_tap/wood_tap-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "ice-clink",
    name: "冰块",
    category: "bottle",
    icon: "🧊",
    nsfw: false,
    desc: "装满冰块的玻璃杯内冰块相互碰撞晃动，清脆叮当的玻璃与冰块声，伴轻微液体晃动。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/water/ice_clink/ice_clink-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "sparkling",
    name: "气泡水",
    category: "bottle",
    icon: "💦",
    nsfw: false,
    desc: "刚倒入杯中的碳酸气泡水持续细密明亮的气泡噼啪声，连续均匀，适合循环播放。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/water/sparkling/sparkling-01.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "straw",
    name: "吸管",
    category: "bottle",
    icon: "🥤",
    nsfw: false,
    desc: "用吸管吸饮冷饮的轻碰杯壁与嘴唇吸啜声，收尾杯底残留细微咕噜声，无人声说话。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/water/straw/straw-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "paper-tear",
    name: "撕纸",
    category: "tactile",
    icon: "📄",
    nsfw: false,
    desc: "双手缓慢撕开一张干燥纸张，纸纤维被拉断的清晰沙沙撕裂声，由慢到快，末尾轻轻撕下一条。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/tactile/paper_tear/paper_tear-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "spoon-clink",
    name: "金属勺轻碰",
    category: "tactile",
    icon: "🥄",
    nsfw: false,
    desc: "金属小勺轻碰瓷杯口与轻敲杯壁，清脆金属叮铃声，轻重交替、余韵短促。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/tactile/spoon_clink/spoon_clink-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "hair-clipper",
    name: "理发推子",
    category: "tactile",
    icon: "💈",
    nsfw: false,
    desc: "电动理发推子在耳边低频嗡鸣运转，间歇轻触修剪发丝的细碎咔嚓声，干净利落。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/tactile/hair_clipper/hair_clipper-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "keyboard-typing",
    name: "键盘打字",
    category: "tactile",
    icon: "⌨️",
    nsfw: false,
    desc: "机械键盘快速而有节奏的打字声，键帽敲击与回弹清脆分明，节奏自然。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/tactile/keyboard_typing/keyboard_typing-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "tea-pour",
    name: "倒茶",
    category: "bottle",
    icon: "🍵",
    nsfw: false,
    desc: "把热茶从茶壶缓缓倒入瓷杯，细长水流声逐渐升高并转为轻快滴落，杯壁微微共鸣。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/water/tea_pour/tea_pour-01.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "coffee-machine",
    name: "咖啡机",
    category: "bottle",
    icon: "☕",
    nsfw: false,
    desc: "意式咖啡机萃取的规律泵压声与蒸汽嘶嘶声，伴随咖啡液滴入杯中的细密滴滤声。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"}],
    audio: {
      "a": { file: "../audio/water/coffee_machine/coffee_machine-01.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "whisper-soft",
    name: "温柔耳语",
    category: "whisper",
    icon: "💬",
    nsfw: false,
    desc: "贴近耳边的温柔轻语，平静治愈的轻声气声氛围，词句含糊不可辨",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"更平稳的低柔气声备选"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_soft/whisper_soft-01.mp3", loop: false },
      "b": { file: "../audio/whisper/whisper_soft/whisper_soft-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "whisper-lullaby",
    name: "晚安哄睡耳语",
    category: "whisper",
    icon: "🌙",
    nsfw: false,
    desc: "耳边轻声道晚安、哄睡的温柔安抚低语，节奏缓慢，不露骨不色情",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"更轻柔低音量的晚安耳语备"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_lullaby/whisper_lullaby-01.mp3", loop: false },
      "b": { file: "../audio/whisper/whisper_lullaby/whisper_lullaby-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "whisper-close",
    name: "贴耳低语",
    category: "whisper",
    icon: "👂",
    nsfw: false,
    desc: "嘴唇贴近麦克风/耳畔的超近距离气声低语，私密柔和、气息感明显，不含露骨或色情内容。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_close/whisper_close-01.mp3", loop: false },
      "b": { file: "../audio/whisper/whisper_close/whisper_close-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "whisper-dual",
    name: "左右耳交替耳语",
    category: "whisper",
    icon: "🔁",
    nsfw: false,
    desc: "耳语在左右耳之间交替、环绕移动，双声道立体声 ASMR，温和不露骨。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_dual/whisper_dual-01.mp3", loop: false },
      "b": { file: "../audio/whisper/whisper_dual/whisper_dual-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "whisper-breathy",
    name: "气声耳语",
    category: "whisper",
    icon: "🌬️",
    nsfw: false,
    desc: "以气声、气息为主的轻耳语，词句几乎听不清，柔和气流与轻微气声发音混合，放松不露骨。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_breathy/whisper_breathy-01.mp3", loop: true },
      "b": { file: "../audio/whisper/whisper_breathy/whisper_breathy-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "whisper-en",
    name: "英文耳语",
    category: "whisper",
    icon: "🔤",
    nsfw: false,
    desc: "贴近耳边的英文轻声耳语，温柔安抚的治愈系短句，慢速气声、放松自然，无音乐无旁白，内容清新不露骨。",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/whisper/whisper_en/whisper_en-01.mp3", loop: false },
      "b": { file: "../audio/whisper/whisper_en/whisper_en-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "nsfw-sigh",
    name: "轻叹",
    category: "nsfw",
    icon: "😮‍💨",
    nsfw: true,
    desc: "贴近耳侧的柔软叹息与气声，词句不可辨，亲密暗示向",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_sigh/nsfw_sigh-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_sigh/nsfw_sigh-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-moan",
    name: "轻吟",
    category: "nsfw",
    icon: "🫠",
    nsfw: true,
    desc: "压抑而柔软的气声轻吟，无歌词无对白，双耳近场",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_moan/nsfw_moan-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_moan/nsfw_moan-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-gasp",
    name: "轻喘",
    category: "nsfw",
    icon: "😲",
    nsfw: true,
    desc: "短促的轻喘与吸气，节奏不规则，近耳录音感",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_gasp/nsfw_gasp-01.mp3", loop: false },
      "b": { file: "../audio/nsfw/nsfw_gasp/nsfw_gasp-02.mp3", loop: false },
    },
  }),
  makeSampleTool({
    id: "nsfw-nuzzle",
    name: "贴耳轻蹭",
    category: "nsfw",
    icon: "🥰",
    nsfw: true,
    desc: "脸颊/发丝贴耳轻蹭，夹杂极轻呼吸",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_nuzzle/nsfw_nuzzle-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_nuzzle/nsfw_nuzzle-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-fabric",
    name: "衣料摩挲",
    category: "nsfw",
    icon: "👕",
    nsfw: true,
    desc: "贴身衣料与床单细微摩挲，慢节奏亲密感",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_fabric/nsfw_fabric-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_fabric/nsfw_fabric-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-hum",
    name: "低哼",
    category: "nsfw",
    icon: "🎵",
    nsfw: true,
    desc: "贴近麦克风的低柔哼鸣，安抚式气声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_hum/nsfw_hum-01.mp3", loop: true },
      "b": { file: "../audio/nsfw/nsfw_hum/nsfw_hum-02.mp3", loop: true },
    },
  }),
  makeSampleTool({
    id: "nsfw-neck-kiss",
    name: "颈侧轻吻",
    category: "nsfw",
    icon: "💋",
    nsfw: true,
    desc: "颈侧与耳下细碎轻吻，带短暂气声",
    attribution: "AI 生成（本项目内生成）",
    variants: [{"id":"a","name":"标准"},{"id":"b","name":"备选"}],
    audio: {
      "a": { file: "../audio/nsfw/nsfw_neck_kiss/nsfw_neck_kiss-01.mp3", loop: false },
      "b": { file: "../audio/nsfw/nsfw_neck_kiss/nsfw_neck_kiss-02.mp3", loop: false },
    },
  }),
];

export default SAMPLE_TOOLS;
