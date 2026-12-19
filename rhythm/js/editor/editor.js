import { Renderer } from "../core/renderer.js";
import { RhythmEngine } from "../core/engine.js";
import { normalizeChart, validateChart } from "../core/schema.js";
import { sampleKeyframes, clamp } from "../core/keyframes.js";
import { getSynthTrack } from "../core/audio.js";
import { History, deepClone, loadAutosave, saveAutosave, downloadJson, cleanChartId } from "./store.js";
import { AudioTransport, decodeAudioFile, extractPeaks, drawWaveform, formatTime, timeFromX, snapTime } from "./waveform.js";

const $ = (id) => document.getElementById(id);

function chartErrors(chart) {
  const v = validateChart(chart);
  return v.ok ? [] : v.errors.map((e) => `${e.path}：${e.message}`);
}
const els = {
  stage: $("stage"),
  stageWrap: $("stage-wrap"),
  wave: $("wave"),
  waveScroll: $("wave-scroll"),
  timeline: $("timeline"),
  timelineScroll: $("timeline-scroll"),
  timelineLabels: $("timeline-labels"),
  inspector: $("inspector"),
  meta: $("meta"),
  saveState: $("save-state"),
  status: $("editor-status"),
  adminState: $("admin-state"),
  adminLink: $("admin-link"),
  duration: $("duration-readout"),
  title: $("chart-title"),
  bpm: $("chart-bpm")
};

const STEP = 1 / 120;
const LAYOUT_KEY = "zfsn.rhythm.editor.layout";
const LAYOUT_LIMITS = {
  left: [140, 420],
  right: [220, 520],
  stage: [240, 900],
  wave: [90, 300],
  timeline: [140, 560]
};
const PRESET_KEY = "zfsn.rhythm.editor.presets";
const PRESET_FIELDS = {
  soul: ["color", "hp", "maxHp", "hitRadius"],
  frame: ["shape", "w", "h", "color", "lineWidth", "opacity"],
  spear: ["kind", "speed", "length", "width", "color", "damage", "blockable", "aim", "triggerDistance", "pause", "turnDuration", "turnDirection"],
  beam: ["aim", "rotation", "scale", "beamWidth", "beamLength", "color", "damage", "blockable", "enterDuration", "warningDuration", "chargeDuration", "fireDuration", "fadeDuration"],
  image: ["w", "h", "opacity", "rotation", "scale"],
  text: ["size", "color", "font", "align", "opacity", "typewriter"]
};
let presets = {};
try { presets = JSON.parse(localStorage.getItem(PRESET_KEY) || "{}") || {}; } catch (_) { presets = {}; }
const state = {
  chart: null,
  selection: null, // {type:'component', id} | {type:'event', index}
  multi: [], // 多选组件 id；selection 指向其中最后一个
  guides: [], // 拖动吸附辅助线
  selectedKeyframe: null,
  history: new History(),
  renderer: null,
  preview: null,
  previewTime: 0,
  previewDirty: true,
  pxPerSec: 90,
  snap: true,
  timelineFilter: "",
  playing: false,
  audioCtx: null,
  audioBuffer: null,
  audioFile: null,
  audioName: "",
  peaks: null,
  transport: null,
  transportSignature: "",
  saveTimer: 0,
  saveSeq: 0, // 自动保存序号，避免迟到的旧请求覆盖最新状态
  filterTimer: 0, // 时间轴筛选防抖句柄
  frame: 0,
  toastTimer: 0,
  draggingStage: null,
  draggingKeyframe: null,
  scrollLock: false,
  timelineStatic: null, // 时间轴静态层离屏画布（网格/行/关键帧）
  timelineStaticDirty: true,
  clipboard: null,
  quickSpearDir: 0
};

const rows = () => {
  const query = state.timelineFilter.trim().toLowerCase();
  const list = state.chart.components
    .filter((c) => !query || c.id.toLowerCase().includes(query) || c.type.toLowerCase().includes(query))
    .map((c) => ({ kind: "component", c }));
  if (!query || "event".includes(query) || "事件".includes(query)) list.push({ kind: "event", c: null });
  return list;
};

const rowHeight = 26;
const rulerHeight = 24;
const timelineHeight = () => Math.max(200, rows().length * rowHeight + rulerHeight);
const timelineWidth = () => Math.max(900, Math.ceil((Number(state.chart.meta.duration) + Number(state.chart.meta.offset || 0)) * state.pxPerSec));
const stagePoint = () => ({ w: Number(state.chart.stage.width) || 960, h: Number(state.chart.stage.height) || 600 });

function uid(prefix) {
  let n = 1;
  const ids = new Set(state.chart.components.map((c) => c.id));
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

function applyPreset(comp) {
  const saved = presets[comp.type];
  if (!saved) return;
  for (const key of PRESET_FIELDS[comp.type] || []) {
    if (saved[key] !== undefined) comp[key] = deepClone(saved[key]);
  }
}

function savePreset(comp) {
  const out = {};
  for (const key of PRESET_FIELDS[comp.type] || []) {
    if (comp[key] !== undefined) out[key] = deepClone(comp[key]);
  }
  presets[comp.type] = out;
  try { localStorage.setItem(PRESET_KEY, JSON.stringify(presets)); } catch (_) {}
  toast(`已把当前${comp.type}参数保存为默认模板。`, "ok");
}

function clearPreset(comp) {
  delete presets[comp.type];
  try { localStorage.setItem(PRESET_KEY, JSON.stringify(presets)); } catch (_) {}
  toast(`已恢复${comp.type}的内置默认值。`, "ok");
}

function newChart() {
  const id = "editor-draft";
  return normalizeChart({
    schema: "zfsn.rhythm.chart",
    version: 1,
    meta: {
      id, title: "未命名谱面", artist: "你的名字", bpm: 120, offset: 0, duration: 16,
      difficulty: 2, description: "在编辑器里拖入组件，给它们打关键帧。", previewStart: 0,
      audio: { kind: "synth", id, license: "原创合成曲" }
    },
    stage: { width: 960, height: 600, background: "#050509" },
    components: [
      { id: "frame-1", type: "frame", shape: "rect", x: 160, y: 100, w: 640, h: 400, color: "#f4f4f4", lineWidth: 4, opacity: 1, keyframes: [] },
      { id: "soul-1", type: "soul", color: "#37ff76", x: 480, y: 300, hp: 60, maxHp: 60, hitRadius: 17, keyframes: [] }
    ],
    events: [],
    settings: { hp: 60, maxHp: 60, damage: 5, invuln: 1, shieldRadius: 58, widthDeg: 90, transition: 0.09, hitRadius: 17 }
  });
}

function toast(message, kind = "", action = null) {
  let el = document.querySelector(".editor-toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "editor-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.className = `editor-toast ${kind}`.trim();
  if (action?.label && typeof action.onClick === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action";
    btn.textContent = action.label;
    btn.addEventListener("click", () => { action.onClick(); el.remove(); });
    el.appendChild(btn);
  }
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.remove(), action ? 7000 : 3600);
}

function setStatus(text) {
  if (els.status) els.status.textContent = text;
}

function signature() {
  return `${state.chart.meta.bpm}|${state.chart.meta.offset}|${state.chart.meta.duration}`;
}

function getSelectedComponent() {
  if (!state.selection || state.selection.type !== "component") return null;
  return state.chart.components.find((c) => c.id === state.selection.id) || null;
}

function getMultiComponents() {
  if (!state.multi.length) {
    const one = getSelectedComponent();
    return one ? [one] : [];
  }
  const byId = new Map(state.chart.components.map((c) => [c.id, c]));
  return state.multi.map((id) => byId.get(id)).filter(Boolean);
}

function isMultiSelection() {
  return getMultiComponents().length > 1;
}

function syncSelectionBadge() {
  const comps = getMultiComponents();
  const comp = comps[comps.length - 1] || null;
  const ev = getSelectedEvent();
  const kindLabel = $("inspector-kind");
  const sel = $("stage-selection");
  if (kindLabel) kindLabel.textContent = comp ? (comps.length > 1 ? `多选 ×${comps.length}` : comp.type) : (ev ? "event" : "未选择");
  if (sel) sel.textContent = comp ? (comps.length > 1 ? `已选 ${comps.length} 个组件` : `${comp.type} · ${comp.id}`) : (ev ? `事件 · ${ev.type}` : "未选择组件");
}

function moveLayer(comp, delta) {
  const list = state.chart.components;
  const from = list.indexOf(comp);
  const to = clamp(from + delta, 0, list.length - 1);
  if (from < 0 || to === from) return;
  apply(() => {
    list.splice(from, 1);
    list.splice(to, 0, comp);
  });
  setStatus(`${comp.id} 已${delta > 0 ? "上移" : "下移"}一层`);
}

function movableSelection() {
  return getMultiComponents().filter((c) => c.type !== "soul" && c.type !== "frame");
}

function selectionLayout(t = currentTime()) {
  const items = movableSelection().map((comp) => ({ comp, b: componentBounds(comp, t) }));
  if (!items.length) return null;
  const left = Math.min(...items.map(({ b }) => b.x));
  const right = Math.max(...items.map(({ b }) => b.x + b.w));
  const top = Math.min(...items.map(({ b }) => b.y));
  const bottom = Math.max(...items.map(({ b }) => b.y + b.h));
  return { items, left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

function applyLayoutDeltas(deltas, t) {
  const changed = apply(() => {
    for (const { comp, dx, dy } of deltas) {
      if (!dx && !dy) continue;
      const limited = clampGroupDelta([{ comp }], dx, dy);
      if (limited.dx || limited.dy) moveComponentBy(comp, limited.dx, limited.dy, t, {});
    }
  });
  return changed;
}

function alignSelected(mode) {
  const layout = selectionLayout();
  if (!layout || layout.items.length < 2) {
    toast("先选至少 2 个可移动组件（灵魂和线框不参与对齐）。", "error");
    return;
  }
  const t = currentTime();
  const deltas = layout.items.map(({ comp, b }) => {
    let dx = 0, dy = 0;
    if (mode === "left") dx = layout.left - b.x;
    else if (mode === "hcenter") dx = layout.cx - (b.x + b.w / 2);
    else if (mode === "right") dx = layout.right - (b.x + b.w);
    else if (mode === "top") dy = layout.top - b.y;
    else if (mode === "vcenter") dy = layout.cy - (b.y + b.h / 2);
    else if (mode === "bottom") dy = layout.bottom - (b.y + b.h);
    return { comp, dx, dy };
  });
  if (!applyLayoutDeltas(deltas, t)) return;
  const labels = { left: "左对齐", hcenter: "水平居中", right: "右对齐", top: "顶对齐", vcenter: "垂直居中", bottom: "底对齐" };
  setStatus(`${layout.items.length} 个组件${labels[mode] || "已对齐"}`);
}

function distributeSelected(axis) {
  const layout = selectionLayout();
  if (!layout || layout.items.length < 3) {
    toast("均匀分布至少需要 3 个可移动组件。", "error");
    return;
  }
  const t = currentTime();
  const sorted = [...layout.items].sort((a, b) => {
    const ac = axis === "x" ? a.b.x + a.b.w / 2 : a.b.y + a.b.h / 2;
    const bc = axis === "x" ? b.b.x + b.b.w / 2 : b.b.y + b.b.h / 2;
    return ac - bc;
  });
  const first = axis === "x" ? sorted[0].b.x + sorted[0].b.w / 2 : sorted[0].b.y + sorted[0].b.h / 2;
  const last = axis === "x" ? sorted.at(-1).b.x + sorted.at(-1).b.w / 2 : sorted.at(-1).b.y + sorted.at(-1).b.h / 2;
  const step = (last - first) / (sorted.length - 1);
  const deltas = sorted.slice(1, -1).map(({ comp, b }, i) => {
    const center = axis === "x" ? b.x + b.w / 2 : b.y + b.h / 2;
    const target = first + step * (i + 1);
    return { comp, dx: axis === "x" ? target - center : 0, dy: axis === "y" ? target - center : 0 };
  });
  if (!applyLayoutDeltas(deltas, t)) return;
  setStatus(`${sorted.length} 个组件已${axis === "x" ? "水平" : "垂直"}均匀分布`);
}

function nudgeSelectedComponents(dx, dy) {
  const comps = getMultiComponents();
  if (!comps.length) return;
  const limited = clampGroupDelta(comps.map((comp) => ({ comp })), dx, dy);
  if (!limited.dx && !limited.dy) return;
  const t = currentTime();
  const changed = apply(() => {
    for (const comp of comps) moveComponentBy(comp, limited.dx, limited.dy, t, {});
  });
  if (!changed) return;
  const step = Math.abs(limited.dx || limited.dy).toFixed(0);
  setStatus(`${comps.length > 1 ? `${comps.length} 个组件` : comps[0].id} 移动 ${step}px`);
}

function getSelectedEvent() {
  if (!state.selection || state.selection.type !== "event") return null;
  return state.chart.events[state.selection.index] || null;
}

function currentTime() {
  return state.transport ? state.transport.time : state.previewTime;
}

function setCurrentTime(t, { force = false } = {}) {
  const duration = Number(state.chart.meta.duration) || 16;
  const next = clamp(Number(t) || 0, 0, duration);
  if (state.playing && state.transport) {
    state.transport.seek(next);
    state.previewDirty = true;
  } else {
    state.previewTime = next;
    if (state.transport) state.transport.seek(next);
  }
  ensurePreview(next, force);
  updateTimeUI();
  drawWaveformView();
  drawTimeline();
}

function updateTimeUI() {
  const t = currentTime();
  const duration = Number(state.chart.meta.duration) || 0;
  if (els.duration) els.duration.textContent = `${formatTime(t)} / ${formatTime(duration)}`;
  if ($("stage-time")) $("stage-time").textContent = formatTime(t);
  if ($("time-total")) $("time-total").textContent = formatTime(duration);
  if ($("time-now")) $("time-now").textContent = formatTime(t);
  if ($("audio-name")) $("audio-name").textContent = state.chart.meta.audio?.kind === "synth" ? "内置原创合成曲" : (state.audioName || "自定义音乐");
  const play = $("act-preview");
  if (play) {
    play.textContent = state.playing ? "Ⅱ" : "▶";
    play.setAttribute("aria-label", state.playing ? "暂停" : "播放");
  }
  const head = document.querySelector(".wave-playhead");
  if (head) head.style.left = `${(t + Number(state.chart.meta.offset || 0)) * state.pxPerSec}px`;
}

function markChanged({ history = true, before = null, rebuild = true, full = true } = {}) {
  if (history) {
    const snap = before == null ? JSON.stringify(state.chart) : before;
    state.history.push(snap);
  }
  state.previewDirty = true;
  state.timelineStaticDirty = true;
  scheduleSave();
  if (rebuild) ensurePreview(currentTime(), true);
  if (full) {
    renderInspector();
    renderTimelineLabels();
  }
  drawWaveformView();
  drawTimeline();
  updateMetaHeader();
}

function apply(fn, opts = {}) {
  const before = JSON.stringify(state.chart);
  fn();
  if (JSON.stringify(state.chart) === before) return false;
  markChanged({ ...opts, before, history: opts.history !== false });
  return true;
}

function scheduleSave() {
  if (els.saveState) els.saveState.textContent = "未保存…";
  clearTimeout(state.saveTimer);
  const seq = ++state.saveSeq;
  state.saveTimer = setTimeout(async () => {
    try {
      await saveAutosave(state.chart);
      // 迟到的旧请求不要覆盖最新的保存状态。
      if (seq !== state.saveSeq) return;
      if (els.saveState) els.saveState.textContent = "已自动保存";
    } catch (err) {
      if (seq !== state.saveSeq) return;
      if (els.saveState) els.saveState.textContent = "自动保存失败";
      toast("自动保存失败，本地草稿可能未留存：" + err.message, "error");
      console.warn(err);
    }
  }, 250);
}

function updateMetaHeader() {
  if (els.title) els.title.textContent = state.chart.meta.title;
  if (els.bpm) els.bpm.textContent = `${state.chart.meta.bpm} BPM`;
}

function rebuildPreview(t = state.previewTime) {
  try {
    const normalized = normalizeChart(deepClone(state.chart));
    state.preview = new RhythmEngine(normalized);
    state.preview.advanceTo(t);
    state.previewDirty = false;
    if (!state.renderer || state.renderer.stage.width !== normalized.stage.width || state.renderer.stage.height !== normalized.stage.height) {
      state.renderer = new Renderer(els.stage, normalized.stage);
    }
    state.renderer.draw(state.preview);
    drawStageOverlay();
  } catch (err) {
    setStatus("预览校验失败：" + err.message);
    state.preview = null;
    if (state.renderer) {
      const ctx = state.renderer.ctx;
      ctx.save();
      ctx.setTransform(state.renderer.dpr, 0, 0, state.renderer.dpr, 0, 0);
      ctx.fillStyle = "#050509";
      ctx.fillRect(0, 0, state.renderer.stage.width, state.renderer.stage.height);
      ctx.fillStyle = "#ff7a85";
      ctx.font = "13px monospace";
      ctx.fillText("谱面暂时无法预览：" + err.message.slice(0, 65), 20, 32);
      ctx.restore();
    }
  }
}

function ensurePreview(t, force = false) {
  if (force || !state.preview || state.previewDirty || t + 1e-4 < state.preview.time) {
    rebuildPreview(t);
    return;
  }
  state.preview.advanceTo(t);
  if (state.renderer) {
    state.renderer.draw(state.preview);
    drawStageOverlay();
  }
}

function drawStageOverlay() {
  if (!state.renderer) return;
  const ctx = state.renderer.ctx;
  const comps = getMultiComponents();
  ctx.save();
  ctx.setTransform(state.renderer.dpr, 0, 0, state.renderer.dpr, 0, 0);
  for (const comp of comps) {
    const b = componentBounds(comp, currentTime());
    ctx.strokeStyle = comps.length > 1 ? "#ffd34d" : "#5cff8a";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
    ctx.setLineDash([]);
    ctx.fillStyle = comps.length > 1 ? "#ffd34d" : "#5cff8a";
    ctx.font = "9px monospace";
    ctx.fillText(comp.id, b.x - 4, Math.max(10, b.y - 8));
  }
  if (state.guides.length) {
    ctx.strokeStyle = "rgba(92,255,138,.85)";
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    for (const g of state.guides) {
      ctx.beginPath();
      if (g.axis === "x") { ctx.moveTo(g.value, 0); ctx.lineTo(g.value, state.renderer.stage.height); }
      else { ctx.moveTo(0, g.value); ctx.lineTo(state.renderer.stage.width, g.value); }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function componentBounds(comp, t) {
  const soul = state.chart.components.find((c) => c.type === "soul") || { x: 480, y: 300 };
  switch (comp.type) {
    case "soul": {
      const kf = sampleKeyframes(comp.keyframes, t, { x: comp.x, y: comp.y });
      return { x: kf.x - 22, y: kf.y - 22, w: 44, h: 44 };
    }
    case "frame": {
      const kf = sampleKeyframes(comp.keyframes, t, comp);
      return { x: kf.x, y: kf.y, w: kf.w, h: kf.h };
    }
    case "text": {
      const kf = sampleKeyframes(comp.keyframes, t, { x: comp.x, y: comp.y });
      const len = String(comp.text || "文字").split("\n").reduce((m, s) => Math.max(m, s.length), 0);
      return { x: kf.x, y: kf.y - Number(comp.size || 22), w: Math.max(40, len * Number(comp.size || 22) * 0.62), h: Number(comp.size || 22) * 1.4 };
    }
    case "spear": {
      const len = Math.max(64, Number(comp.length || 50) * 2);
      let fx = comp.from?.x ?? soul.x, fy = comp.from?.y ?? soul.y;
      let dx = soul.x - fx, dy = soul.y - fy;
      const m = Math.hypot(dx, dy) || 1;
      dx /= m; dy /= m;
      return { x: fx - 20, y: fy - 20, w: 40, h: 40, tip: { x: fx + dx * len, y: fy + dy * len } };
    }
    case "beam": {
      const kf = sampleKeyframes(comp.keyframes, t, comp);
      return { x: kf.x - 70, y: kf.y - 55, w: 130, h: 110 };
    }
    case "image": {
      const kf = sampleKeyframes(comp.keyframes, t, { x: comp.x, y: comp.y, w: comp.w, h: comp.h, scale: comp.scale ?? 1 });
      const w = Math.abs(Number(kf.w) || 240) * Math.abs(Number(kf.scale) || 1);
      const h = Math.abs(Number(kf.h) || 135) * Math.abs(Number(kf.scale) || 1);
      return { x: kf.x - w / 2, y: kf.y - h / 2, w, h };
    }
    default: return { x: 0, y: 0, w: 0, h: 0 };
  }
}

function hitStage(x, y, t) {
  const rank = { text: 0, spear: 1, soul: 1, image: 2, beam: 2, frame: 3 };
  const hits = [];
  for (const c of state.chart.components) {
    const b = componentBounds(c, t);
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      hits.push({ c, rank: rank[c.type] ?? 2, area: b.w * b.h });
    }
  }
  hits.sort((a, b) => a.rank - b.rank || a.area - b.area);
  return hits[0]?.c || null;
}

function select(kind, value, { additive = false } = {}) {
  if (kind === "component") {
    if (additive) {
      const id = value.id;
      const at = state.multi.indexOf(id);
      if (at >= 0) state.multi.splice(at, 1);
      else state.multi.push(id);
      if (!state.multi.length) {
        state.selection = null;
      } else {
        state.selection = { type: "component", id: state.multi[state.multi.length - 1] };
      }
    } else {
      state.multi = [value.id];
      state.selection = { type: "component", id: value.id };
    }
    state.selectedKeyframe = null;
  } else if (kind === "event") {
    state.multi = [];
    state.selection = { type: "event", index: value };
    state.selectedKeyframe = null;
  } else {
    state.multi = [];
    state.selection = null;
    state.selectedKeyframe = null;
  }
  renderInspector();
  renderTimelineLabels();
  scrollSelectedTimelineIntoView();
  state.timelineStaticDirty = true;
  drawStageOverlay();
  drawTimeline();
  const kindLabel = $("inspector-kind");
  const sel = $("stage-selection");
  const comps = getMultiComponents();
  const comp = comps[comps.length - 1] || null;
  const ev = getSelectedEvent();
  if (kindLabel) kindLabel.textContent = comp ? (comps.length > 1 ? `多选 ×${comps.length}` : comp.type) : (ev ? "event" : "未选择");
  if (sel) sel.textContent = comp ? (comps.length > 1 ? `已选 ${comps.length} 个组件` : `${comp.type} · ${comp.id}`) : (ev ? `事件 · ${ev.type}` : "未选择组件");
}

/* ---------- library ---------- */

function addComponent(type, at = null) {
  const t = clamp(currentTime(), 0, Number(state.chart.meta.duration) || 16);
  const soul = state.chart.components.find((c) => c.type === "soul") || { x: 480, y: 300 };
  if ((type === "soul" || type === "frame") && state.chart.components.some((c) => c.type === type)) {
    toast(`谱面里已经有${type === "soul" ? "灵魂" : "线框"}了，一个谱面只能有一个。`, "error");
    return;
  }
  const pt = at || { x: stagePoint().w / 2, y: stagePoint().h / 2 };
  let comp = null;
  switch (type) {
    case "soul":
      comp = { id: uid("soul"), type: "soul", color: "#37ff76", x: 480, y: 300, hp: 60, maxHp: 60, hitRadius: 17, keyframes: [] }; break;
    case "frame":
      comp = { id: uid("frame"), type: "frame", shape: "rect", x: 160, y: 100, w: 640, h: 400, color: "#f4f4f4", lineWidth: 4, opacity: 1, keyframes: [] }; break;
    case "spear": {
      const dx = pt.x - soul.x, dy = pt.y - soul.y;
      comp = { id: uid("spear"), type: "spear", kind: "normal", from: { x: pt.x, y: pt.y }, length: 60, width: 15, speed: 430, color: "#f4f4f4", start: t, damage: 5, aim: "soul", blockable: true, keyframes: [] };
      if (dx === 0 && dy === 0) comp.from = { x: soul.x + 260, y: soul.y };
      break;
    }
    case "reversal": {
      const dx = pt.x - soul.x, dy = pt.y - soul.y;
      comp = { id: uid("spear"), type: "spear", kind: "reversal", from: { x: pt.x, y: pt.y }, length: 60, width: 15, speed: 430, color: "#ffd34d", start: t, damage: 5, aim: "soul", blockable: true, triggerDistance: 190, pause: .16, turnDuration: .34, turnDirection: 1, keyframes: [] };
      if (dx === 0 && dy === 0) comp.from = { x: soul.x + 260, y: soul.y };
      break;
    }
    case "beam":
      comp = { id: uid("beam"), type: "beam", x: pt.x, y: pt.y, aim: "soul", rotation: 0, scale: 1, beamWidth: 36, beamLength: 900, color: "#dff3ff", damage: 8, blockable: true, start: t, enterDuration: .45, warningDuration: .45, chargeDuration: .65, fireDuration: .5, fadeDuration: .35, keyframes: [] }; break;
    case "text":
      comp = { id: uid("text"), type: "text", text: "文字", x: pt.x, y: pt.y, size: 22, color: "#f4f4f4", font: "mc", align: "center", start: t, end: Math.min(Number(state.chart.meta.duration) || 16, t + 2.6), opacity: 1, typewriter: { enabled: false, charsPerSecond: 24, punctuationPause: .18, sound: false }, keyframes: [] }; break;
    case "image":
      comp = { id: uid("image"), type: "image", src: "", x: pt.x, y: pt.y, w: 240, h: 135, rotation: 0, scale: 1, opacity: 1, start: t, end: Number(state.chart.meta.duration) || 16, keyframes: [] }; break;
    default: return;
  }
  applyPreset(comp);
  apply(() => {
    state.chart.components.push(comp);
    state.multi = [comp.id];
    state.selection = { type: "component", id: comp.id };
  });
  setStatus(`已添加 ${comp.id}`);
}

function addEvent(type) {
  const t = clamp(currentTime(), 0, Number(state.chart.meta.duration) || 16);
  const event = { t, type };
  if (type === "shake") { event.duration = .35; event.intensity = 8; }
  if (type === "flash") { event.duration = .22; event.color = "#f4f4f4"; event.alpha = .35; }
  if (type === "hue") { event.duration = .5; event.degrees = 90; }
  if (type === "particles") { event.duration = .6; event.count = 24; event.color = "#5cff8a"; event.x = state.chart.components.find((c) => c.type === "soul")?.x || 480; event.y = state.chart.components.find((c) => c.type === "soul")?.y || 300; }
  if (type === "vignette") { event.duration = .6; event.intensity = .5; }
  if (type === "zoom") { event.duration = .35; event.scale = 1.04; }
  if (type === "background") { event.color = "#07070b"; }
  if (type === "sound") { event.volume = .8; event.sfx = "ding"; }
  apply(() => {
    state.chart.events.push(event);
    state.chart.events.sort((a, b) => a.t - b.t);
    state.multi = [];
    state.selection = { type: "event", index: state.chart.events.indexOf(event) };
  });
}

function quickAddSpear(t, kind = "normal") {
  const soul = state.chart.components.find((c) => c.type === "soul") || { x: 480, y: 300 };
  const dirs = [
    { x: 260, y: 0 }, { x: 0, y: -220 },
    { x: -260, y: 0 }, { x: 0, y: 220 }
  ];
  const d = dirs[state.quickSpearDir++ % dirs.length];
  const from = {
    x: clamp(soul.x + d.x, 20, stagePoint().w - 20),
    y: clamp(soul.y + d.y, 20, stagePoint().h - 20)
  };
  const comp = {
    id: uid("spear"), type: "spear", kind, from, length: 60, width: 15, speed: 430,
    color: kind === "reversal" ? "#ffd34d" : "#f4f4f4",
    start: Number(t.toFixed(3)), damage: 5, aim: "soul", blockable: true, keyframes: []
  };
  if (kind === "reversal") {
    comp.triggerDistance = 190; comp.pause = .16; comp.turnDuration = .34; comp.turnDirection = 1;
  }
  applyPreset(comp);
  apply(() => {
    state.chart.components.push(comp);
    state.multi = [comp.id];
    state.selection = { type: "component", id: comp.id };
    state.selectedKeyframe = null;
  });
  setCurrentTime(t);
  toast(`已在 ${t.toFixed(2)}s 放置${kind === "reversal" ? "黄色反转矛" : "普通矛"} ${comp.id}`, "ok");
}

/* ---------- stage interactions ---------- */

function stageCoords(e) {
  const rect = els.stage.getBoundingClientRect();
  const s = stagePoint();
  return {
    x: clamp((e.clientX - rect.left) / rect.width * s.w, 0, s.w),
    y: clamp((e.clientY - rect.top) / rect.height * s.h, 0, s.h)
  };
}

function snapMove(comp, dx, dy) {
  const t = currentTime();
  const b = componentBounds(comp, t);
  const stage = stagePoint();
  const moving = new Set(getMultiComponents().map((c) => c.id));
  const xs = [
    { value: 0, label: "左边缘" }, { value: stage.w / 2, label: "水平中心" }, { value: stage.w, label: "右边缘" }
  ];
  const ys = [
    { value: 0, label: "上边缘" }, { value: stage.h / 2, label: "垂直中心" }, { value: stage.h, label: "下边缘" }
  ];
  for (const other of state.chart.components) {
    if (moving.has(other.id) || other.id === comp.id) continue;
    const ob = componentBounds(other, t);
    xs.push({ value: ob.x, label: other.id }, { value: ob.x + ob.w / 2, label: other.id }, { value: ob.x + ob.w, label: other.id });
    ys.push({ value: ob.y, label: other.id }, { value: ob.y + ob.h / 2, label: other.id }, { value: ob.y + ob.h, label: other.id });
  }
  const threshold = 7;
  let bestX = null, bestY = null;
  for (const edge of [b.x, b.x + b.w / 2, b.x + b.w]) {
    for (const target of xs) {
      const diff = target.value - (edge + dx);
      if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) bestX = { diff, value: target.value };
    }
  }
  for (const edge of [b.y, b.y + b.h / 2, b.y + b.h]) {
    for (const target of ys) {
      const diff = target.value - (edge + dy);
      if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) bestY = { diff, value: target.value };
    }
  }
  return {
    dx: dx + (bestX?.diff || 0),
    dy: dy + (bestY?.diff || 0),
    guides: [...(bestX ? [{ axis: "x", value: bestX.value }] : []), ...(bestY ? [{ axis: "y", value: bestY.value }] : [])]
  };
}

function moveComponentBy(comp, dx, dy, t, dragging) {
  if (comp.type === "spear") {
    comp.from = comp.from || { x: 0, y: 0 };
    comp.from.x += dx;
    comp.from.y += dy;
    return null;
  }
  if (!["text", "beam", "soul", "frame", "image"].includes(comp.type)) return null;
  if (comp.keyframes?.length) {
    const kf = dragging.keyframe || makeKeyframeAt(comp, t);
    dragging.keyframe = kf;
    kf.x = (Number(kf.x) || 0) + dx;
    kf.y = (Number(kf.y) || 0) + dy;
    return kf;
  }
  comp.x = (Number(comp.x) || 0) + dx;
  comp.y = (Number(comp.y) || 0) + dy;
  return null;
}

function clampGroupDelta(items, dx, dy) {
  const stage = stagePoint();
  const t = currentTime();
  let minDx = -Infinity, maxDx = Infinity, minDy = -Infinity, maxDy = Infinity;
  for (const { comp } of items) {
    if (comp.type === "spear") {
      const x = comp.from?.x ?? 0, y = comp.from?.y ?? 0;
      minDx = Math.max(minDx, 20 - x);
      maxDx = Math.min(maxDx, stage.w - 20 - x);
      minDy = Math.max(minDy, 20 - y);
      maxDy = Math.min(maxDy, stage.h - 20 - y);
      continue;
    }
    const b = componentBounds(comp, t);
    minDx = Math.max(minDx, -b.x);
    maxDx = Math.min(maxDx, stage.w - b.x - b.w);
    minDy = Math.max(minDy, -b.y);
    maxDy = Math.min(maxDy, stage.h - b.y - b.h);
  }
  if (minDx > maxDx) dx = 0; else dx = clamp(dx, minDx, maxDx);
  if (minDy > maxDy) dy = 0; else dy = clamp(dy, minDy, maxDy);
  return { dx, dy };
}

els.stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const p = stageCoords(e);
  const t = currentTime();
  const comp = hitStage(p.x, p.y, t);
  if (!comp) { if (!(e.shiftKey || e.ctrlKey || e.metaKey)) select(null); return; }
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  if (additive) {
    select("component", comp, { additive: true });
    return;
  }
  const selected = getMultiComponents();
  if (!(selected.length > 1 && selected.includes(comp))) {
    select("component", comp);
  } else {
    state.selection = { type: "component", id: comp.id };
    const sel = $("stage-selection");
    if (sel) sel.textContent = `已选 ${selected.length} 个组件`;
    renderInspector();
    drawStageOverlay();
    drawTimeline();
  }
  const items = getMultiComponents().map((c) => ({ comp: c, keyframe: null }));
  if (!items.length) return;
  state.guides = [];
  state.draggingStage = { items, primary: comp, start: p, origin: JSON.stringify(state.chart), t: Number(currentTime().toFixed(3)) };
  els.stage.setPointerCapture?.(e.pointerId);
});

els.stage.addEventListener("pointermove", (e) => {
  if (!state.draggingStage) return;
  const p = stageCoords(e);
  const { primary, items, start } = state.draggingStage;
  let dx = p.x - start.x, dy = p.y - start.y;
  if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return;
  const snapped = snapMove(primary, dx, dy);
  dx = snapped.dx; dy = snapped.dy;
  state.guides = snapped.guides;
  const limited = clampGroupDelta(items, dx, dy);
  if (limited.dx !== dx || limited.dy !== dy) state.guides = [];
  dx = limited.dx; dy = limited.dy;
  apply(() => {
    for (const item of items) {
      const kf = moveComponentBy(item.comp, dx, dy, state.draggingStage.t, item);
      if (kf && item.comp === primary) state.selectedKeyframe = kf;
    }
    state.draggingStage.start = { x: start.x + dx, y: start.y + dy };
  }, { history: false, full: false });
});

els.stage.addEventListener("pointerup", () => {
  if (!state.draggingStage) return;
  const before = state.draggingStage.origin;
  state.draggingStage = null;
  state.guides = [];
  if (before !== JSON.stringify(state.chart)) {
    state.history.push(before);
    scheduleSave();
  }
  renderInspector();
  drawStageOverlay();
});

els.stage.addEventListener("pointercancel", () => { state.draggingStage = null; state.guides = []; drawStageOverlay(); });

for (const item of document.querySelectorAll("[data-add],[data-event]")) {
  const type = item.dataset.add || `fx:${item.dataset.event}`;
  item.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/rhythm-type", type);
    e.dataTransfer.effectAllowed = "copy";
  });
  item.addEventListener("click", () => {
    if (type.startsWith("fx:")) addEvent(type.slice(3));
    else addComponent(type);
  });
}

els.stageWrap.addEventListener("dragover", (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  els.stageWrap.classList.add("drag-over");
});
els.stageWrap.addEventListener("dragleave", () => els.stageWrap.classList.remove("drag-over"));
els.stageWrap.addEventListener("drop", (e) => {
  e.preventDefault();
  els.stageWrap.classList.remove("drag-over");
  const type = e.dataTransfer.getData("text/rhythm-type");
  if (!type) return;
  if (type.startsWith("fx:")) addEvent(type.slice(3));
  else addComponent(type, stageCoords(e));
});

/* ---------- transport / audio ---------- */

async function ensureAudioContext() {
  if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.audioCtx.state === "suspended") await state.audioCtx.resume();
  return state.audioCtx;
}

async function ensureTransport() {
  const ctx = await ensureAudioContext();
  const sig = signature();
  if (state.transport && state.transportSignature === sig) return state.transport;
  let buffer = state.audioBuffer;
  const audio = state.chart.meta.audio;
  if (!buffer && audio?.kind === "url" && audio.src && audio.src !== "local-audio") {
    try {
      setStatus("正在加载在线音频…");
      const res = await fetch(audio.src, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buffer = await ctx.decodeAudioData((await res.arrayBuffer()).slice(0));
      state.audioBuffer = buffer;
      state.peaks = extractPeaks(buffer, Math.max(600, Math.ceil(buffer.duration * state.pxPerSec)));
      drawWaveformView();
    } catch (err) {
      console.warn("[rhythm-editor] 在线音频不可用，回退合成曲", err);
      toast("在线音频加载失败，预览暂用合成曲：" + err.message, "error");
    }
  }
  if (!buffer) {
    buffer = getSynthTrack(ctx, {
      bpm: Number(state.chart.meta.bpm) || 120,
      duration: Number(state.chart.meta.duration) || 16,
      style: state.chart.meta.audio?.style
    });
    state.audioBuffer = buffer;
  }
  state.transport = new AudioTransport(ctx, buffer, {
    offset: Number(state.chart.meta.offset) || 0,
    duration: Number(state.chart.meta.duration) || 16
  });
  state.transportSignature = sig;
  state.transport.seek(state.previewTime);
  return state.transport;
}

function resetAudio() {
  if (state.transport?.playing) state.transport.pause();
  state.transport = null;
  state.transportSignature = "";
  state.audioBuffer = null;
  state.peaks = null;
  state.playing = false;
}

async function togglePlay() {
  if (state.playing) {
    state.transport?.pause();
    state.playing = false;
    state.previewTime = state.transport?.time ?? state.previewTime;
    setStatus("已暂停");
    return;
  }
  try {
    const tr = await ensureTransport();
    if (state.previewTime >= (Number(state.chart.meta.duration) || 16) - .01) setCurrentTime(0, { force: true });
    tr.play(state.previewTime);
    state.playing = true;
    setStatus("播放中：预览与音频时钟同步");
    if (!state.frame) state.frame = requestAnimationFrame(loop);
  } catch (err) {
    toast("播放失败：" + err.message, "error");
  }
}

function loop() {
  state.frame = 0;
  if (!state.playing || !state.transport) return;
  const t = state.transport.time;
  if (t >= Number(state.chart.meta.duration) - .01) {
    state.playing = false;
    state.transport.pause();
    state.previewTime = Number(state.chart.meta.duration);
    ensurePreview(state.previewTime, true);
    updateTimeUI();
    return;
  }
  ensurePreview(t);
  updateTimeUI();
  drawTimeline();
  state.frame = requestAnimationFrame(loop);
}

function seekBy(delta) {
  setCurrentTime(currentTime() + delta);
}

/* ---------- keyboard editing ---------- */

function editableTarget(target) {
  return !!(target instanceof Element && target.closest("input,textarea,select,[contenteditable='true'],[contenteditable='']"));
}

function uiControlTarget(target) {
  return !!(target instanceof Element && target.closest("button,a,label,select,input[type='checkbox'],input[type='radio'],input[type='range'],[role='button']"));
}

function shortcutStep(beats = 1) {
  if (!state.snap) return .05 * beats;
  const bpm = Number(state.chart.meta.bpm) || 120;
  return (60 / bpm) * .25 * beats;
}

function snappedPlayhead() {
  const t = currentTime();
  if (!state.snap) return t;
  return snapTime(t, Number(state.chart.meta.bpm) || 120, Number(state.chart.meta.offset) || 0, 1 / 4);
}

function nudgeSelection(dir, { beats = 1 } = {}) {
  const delta = dir * shortcutStep(beats);
  const duration = Number(state.chart.meta.duration) || 16;
  const comp = getSelectedComponent();

  if (comp && state.selectedKeyframe && comp.keyframes?.includes(state.selectedKeyframe)) {
    apply(() => {
      const k = state.selectedKeyframe;
      k.t = clamp(Number((k.t + delta).toFixed(3)), 0, duration);
      comp.keyframes.sort((a, b) => a.t - b.t);
    });
    setStatus(`关键帧${dir < 0 ? "前移" : "后移"} ${Math.abs(delta).toFixed(3)}s`);
    return;
  }

  if (state.selection?.type === "event") {
    const event = getSelectedEvent();
    if (!event) return;
    apply(() => {
      event.t = clamp(Number((event.t + delta).toFixed(3)), 0, duration);
      state.chart.events.sort((a, b) => a.t - b.t);
      state.selection = { type: "event", index: state.chart.events.indexOf(event) };
    });
    setStatus(`事件${dir < 0 ? "前移" : "后移"} ${Math.abs(delta).toFixed(3)}s`);
    return;
  }

  const list = getMultiComponents();
  if (!list.length) {
    setCurrentTime(currentTime() + delta);
    return;
  }
  apply(() => {
    for (const item of list) {
      if (Number.isFinite(item.start)) item.start = clamp(Number((item.start + delta).toFixed(3)), 0, duration);
      if (Number.isFinite(item.end)) item.end = clamp(Number((item.end + delta).toFixed(3)), 0, duration);
      if (Array.isArray(item.keyframes)) {
        for (const k of item.keyframes) k.t = clamp(Number((k.t + delta).toFixed(3)), 0, duration);
        item.keyframes.sort((a, b) => a.t - b.t);
      }
    }
  });
  setStatus(`${list.length > 1 ? `${list.length} 个组件` : list[0].id}${dir < 0 ? "前移" : "后移"} ${Math.abs(delta).toFixed(3)}s`);
}

function cycleSelection(dir) {
  const list = state.chart.components;
  if (!list.length) return;
  const current = getSelectedComponent();
  const from = current ? list.indexOf(current) : (dir > 0 ? -1 : 0);
  const next = (from + dir + list.length) % list.length;
  select("component", list[next]);
  setStatus(`已选中 ${list[next].id}（${next + 1}/${list.length}）`);
}

function toggleSnap() {
  state.snap = !state.snap;
  const box = $("act-snap");
  if (box) box.checked = state.snap;
  setStatus(state.snap ? "节拍吸附已开启" : "节拍吸附已关闭");
  toast(state.snap ? "节拍吸附：开启" : "节拍吸附：关闭");
}

/* ---------- waveform ---------- */

function waveWidth() {
  return Math.max(900, Math.ceil((Number(state.chart.meta.duration) + Number(state.chart.meta.offset || 0)) * state.pxPerSec));
}

function drawWaveformView() {
  const w = waveWidth();
  const h = 140;
  drawWaveform(els.wave, {
    peaks: state.peaks,
    duration: Number(state.chart.meta.duration) || 16,
    offset: Number(state.chart.meta.offset) || 0,
    bpm: Number(state.chart.meta.bpm) || 120,
    pxPerSec: state.pxPerSec,
    waveform: state.chart.meta.audio?.waveform || "synth",
    audioDuration: state.audioBuffer?.duration || 0,
    width: w,
    height: h
  });
  updateTimeUI();
}

function clampChartTimes(duration) {
  const d = Number(duration) || 16;
  for (const c of state.chart.components) {
    if (Number.isFinite(c.start)) c.start = clamp(c.start, 0, d);
    if (Number.isFinite(c.end)) c.end = clamp(c.end, 0, d);
    if (c.type === "text") {
      c.start = clamp(Number(c.start) || 0, 0, d);
      c.end = clamp(Number(c.end) || Math.min(d, c.start + 2.6), 0, d);
      if (c.end <= c.start) c.end = Math.min(d, c.start + Math.max(.1, d - c.start));
    }
    if (Array.isArray(c.keyframes)) {
      for (const k of c.keyframes) k.t = clamp(Number(k.t) || 0, 0, d);
      c.keyframes.sort((a, b) => a.t - b.t);
    }
  }
  for (const e of state.chart.events || []) e.t = clamp(Number(e.t) || 0, 0, d);
  state.chart.events.sort((a, b) => a.t - b.t);
  state.chart.meta.previewStart = clamp(Number(state.chart.meta.previewStart) || 0, 0, d);
}

function loadAudioFile(file) {
  if (!file) return;
  if (file.size > 40 * 1024 * 1024) { toast("音频超过 40MB，请先压缩。", "error"); return; }
  setStatus("正在解码音频…");
  ensureAudioContext().then(async (ctx) => {
    const buffer = await decodeAudioFile(file, ctx);
    state.audioBuffer = buffer;
    state.audioFile = file;
    state.audioName = file.name;
    state.peaks = extractPeaks(buffer, Math.max(600, Math.ceil(buffer.duration * state.pxPerSec)));
    apply(() => {
      state.chart.meta.audio = { kind: "url", src: "local-audio", license: "请确认你拥有该音乐的使用授权" };
      state.chart.meta.duration = Math.min(900, Math.max(1, buffer.duration - (Number(state.chart.meta.offset) || 0)));
      clampChartTimes(state.chart.meta.duration);
    }, { history: true, rebuild: false });
    resetTransportKeepAudio();
    renderMeta();
    drawWaveformView();
    drawTimeline();
    setStatus(`已载入音频：${file.name}，时长 ${buffer.duration.toFixed(1)}s；可在“谱面信息”里上传到站点 KV。`);
  }).catch((err) => {
    toast("音频解码失败：" + err.message, "error");
    setStatus("音频解码失败，保留合成曲。");
  });
}

function resetTransportKeepAudio() {
  if (state.transport?.playing) state.transport.pause();
  state.transport = null;
  state.transportSignature = "";
  state.playing = false;
}

async function uploadAudioToSite() {
  const token = localStorage.getItem("zfsn_admin_token") || "";
  if (!token) { toast("请先从管理员后台登录，浏览器里没有管理员令牌。", "error"); return; }
  if (!state.audioFile) { toast("先导入一份本地音乐，再上传。", "error"); return; }
  const current = state.chart.meta.audio;
  if (current?.kind === "url" && current.src && current.src !== "local-audio") {
    toast("当前谱面已经引用在线音频：" + current.src, "ok");
    return;
  }
  setStatus("正在上传音频到站点 KV…");
  try {
    const fd = new FormData();
    fd.append("file", state.audioFile, state.audioFile.name);
    const res = await fetch("../api/admin/rhythm/audio", {
      method: "POST",
      headers: { "X-Admin-Token": token },
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    apply(() => {
      state.chart.meta.audio = {
        kind: "url",
        src: data.url,
        license: state.chart.meta.audio?.license || "请确认你拥有该音乐的使用授权"
      };
    });
    setStatus(`音频已上传：${data.url}（${data.sizeText || ""}）`);
    renderMeta();
    toast("音频已上传，导出 JSON 后游戏页可以直接加载。", "ok");
  } catch (err) {
    toast("音频上传失败：" + err.message, "error");
    setStatus("音频上传失败，仍保留本地音频引用。");
  }
}

async function uploadAsset(file, kind = "image") {
  const token = localStorage.getItem("zfsn_admin_token") || "";
  if (!token) throw new Error("请先从管理员后台登录，浏览器里没有管理员令牌。");
  const fd = new FormData();
  fd.append("file", file, file.name);
  const endpoint = kind === "audio"
    ? "../api/admin/rhythm/audio"
    : `../api/upload?kind=${encodeURIComponent(kind)}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "X-Admin-Token": token },
    body: fd
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  const url = data.url || data.path;
  if (!url) throw new Error("服务器没有返回素材 URL");
  return { ...data, url };
}

function pickAssetFile(accept, onPick) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.style.display = "none";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) onPick(file);
    input.remove();
  });
  document.body.appendChild(input);
  input.click();
}

function assetUploadRow(label, accept, kind, applyUrl) {
  const row = el("div", "kf-bar");
  const btn = el("button", "mini-btn accent", label);
  btn.type = "button";
  btn.addEventListener("click", () => pickAssetFile(accept, async (file) => {
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = "上传中…";
    try {
      const asset = await uploadAsset(file, kind);
      apply(() => applyUrl(asset.url));
      toast(`已上传：${asset.url}`, "ok");
    } catch (err) {
      toast("上传失败：" + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }));
  row.appendChild(btn);
  return row;
}

function useSynthAudio() {  state.audioBuffer = null;
  state.audioFile = null;
  state.peaks = null;
  state.audioName = "";
  apply(() => {
    state.chart.meta.audio = { kind: "synth", id: state.chart.meta.id, license: "原创合成曲" };
    delete state.chart.meta.synth;
    state.chart.meta.duration = Math.max(4, Number(state.chart.meta.duration) || 16);
  });
  resetTransportKeepAudio();
  renderMeta();
  drawWaveformView();
  setStatus("使用内置原创合成曲");
}

els.wave.addEventListener("pointerdown", (e) => {
  const rect = els.wave.getBoundingClientRect();
  const x = e.clientX - rect.left + els.waveScroll.scrollLeft;
  const raw = timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec);
  const t = state.snap ? snapTime(raw, Number(state.chart.meta.bpm) || 120, Number(state.chart.meta.offset) || 0, 1 / 4) : raw;
  setCurrentTime(t);
  els.wave.setPointerCapture?.(e.pointerId);
  const move = (ev) => {
    const xx = ev.clientX - rect.left + els.waveScroll.scrollLeft;
    const rr = timeFromX(xx, Number(state.chart.meta.offset) || 0, state.pxPerSec);
    setCurrentTime(state.snap ? snapTime(rr, Number(state.chart.meta.bpm) || 120, Number(state.chart.meta.offset) || 0, 1 / 4) : rr);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
  };
  const cancel = () => up();
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
});

els.wave.addEventListener("dblclick", (e) => {
  const rect = els.wave.getBoundingClientRect();
  const x = e.clientX - rect.left + els.waveScroll.scrollLeft;
  const raw = timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec);
  const t = state.snap ? snapTime(raw, Number(state.chart.meta.bpm) || 120, Number(state.chart.meta.offset) || 0, 1 / 4) : raw;
  quickAddSpear(clamp(t, 0, Number(state.chart.meta.duration) || 16), e.altKey || e.shiftKey ? "reversal" : "normal");
});

/* ---------- timeline ---------- */

function renderTimelineLabels() {
  els.timelineLabels.innerHTML = "";
  const spacer = document.createElement("div");
  spacer.style.height = `${rulerHeight}px`;
  els.timelineLabels.appendChild(spacer);
  const list = rows();
  if (!list.length) {
    els.timelineLabels.appendChild(el("div", "tl-empty", "没有匹配的组件。清空筛选或换一个 ID / 类型关键词。"));
    return;
  }
  for (const row of list) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "tl-label";
    el.style.height = `${rowHeight}px`;
    if (row.kind === "event") {
      el.textContent = "· 全局事件";
      el.title = "全局事件";
      el.classList.add("event-row");
      if (state.selection?.type === "event") el.classList.add("active");
      el.addEventListener("click", () => {
        const events = state.chart.events || [];
        if (!events.length) return;
        // 选中离当前播放头最近的事件，避免永远点到第 0 个。
        const t = currentTime();
        let best = 0, bd = Infinity;
        events.forEach((ev, i) => {
          const d = Math.abs(Number(ev.t) - t);
          if (d < bd) { bd = d; best = i; }
        });
        select("event", best);
      });
    } else {
      el.textContent = `${row.c.type} · ${row.c.id}`;
      el.title = `${row.c.type} · ${row.c.id}`;
      if (state.selection?.type === "component" && state.selection.id === row.c.id) el.classList.add("active");
      el.addEventListener("click", () => select("component", row.c));
    }
    els.timelineLabels.appendChild(el);
  }
}

function scrollSelectedTimelineIntoView() {
  const active = els.timelineLabels.querySelector(".tl-label.active");
  const body = els.timelineLabels.parentElement;
  if (!active || !body) return;
  const a = active.getBoundingClientRect();
  const b = body.getBoundingClientRect();
  if (a.top < b.top) body.scrollTop -= b.top - a.top;
  else if (a.bottom > b.bottom) body.scrollTop += a.bottom - b.bottom;
}

function timelineMetrics() {
  return { width: waveWidth(), height: timelineHeight() };
}

function timeToX(t) {
  return (t + (Number(state.chart.meta.offset) || 0)) * state.pxPerSec;
}

function ensureTimelineStatic(width, height, dpr) {
  if (!state.timelineStatic) state.timelineStatic = document.createElement("canvas");
  const bw = Math.round(width * dpr);
  const bh = Math.round(height * dpr);
  if (state.timelineStatic.width !== bw) state.timelineStatic.width = bw;
  if (state.timelineStatic.height !== bh) state.timelineStatic.height = bh;
  return state.timelineStatic;
}

function paintTimelineStatic(ctx, width, height) {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#050509";
  ctx.fillRect(0, 0, width, height);

  // BPM grid
  const bpm = Number(state.chart.meta.bpm) || 120;
  const beat = 60 / bpm;
  const offset = Number(state.chart.meta.offset) || 0;
  const duration = Number(state.chart.meta.duration) || 16;
  const stepBeats = state.pxPerSec > 150 ? 1 : (state.pxPerSec > 60 ? 4 : 8);
  ctx.font = "8px monospace";
  for (let b = 0; b * beat <= duration + .001; b += 1) {
    const x = Math.round((b * beat + offset) * state.pxPerSec) + .5;
    const isBar = b % 4 === 0;
    ctx.strokeStyle = isBar ? "rgba(244,244,244,.18)" : "rgba(244,244,244,.07)";
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
    if (b % stepBeats === 0) {
      ctx.fillStyle = "rgba(244,244,244,.38)";
      ctx.fillText(`${(b * beat).toFixed(1)}s`, x + 3, 9);
    }
  }

  // rows
  const list = rows();
  list.forEach((row, i) => {
    const y = rulerHeight + i * rowHeight;
    const selected = row.kind === "component"
      ? state.selection?.type === "component" && state.selection.id === row.c.id
      : state.selection?.type === "event";
    ctx.fillStyle = selected ? "rgba(92,255,138,.075)" : (i % 2 ? "rgba(255,255,255,.022)" : "rgba(255,255,255,.008)");
    ctx.fillRect(0, y, width, rowHeight);
    ctx.strokeStyle = "rgba(255,255,255,.06)";
    ctx.beginPath();
    ctx.moveTo(0, y + .5);
    ctx.lineTo(width, y + .5);
    ctx.stroke();
    if (row.kind === "component") {
      drawKeyframes(ctx, row.c, y + rowHeight / 2);
    } else {
      drawEvents(ctx, y + rowHeight / 2);
    }
  });
}

function drawTimeline() {
  const { width, height } = timelineMetrics();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (els.timeline.width !== Math.round(width * dpr) || els.timeline.height !== Math.round(height * dpr)) {
    els.timeline.width = Math.round(width * dpr);
    els.timeline.height = Math.round(height * dpr);
  }
  els.timeline.style.width = `${width}px`;
  els.timeline.style.height = `${height}px`;

  // 静态层（网格 / 行 / 关键帧）仅在谱面或选区变化时重绘；播放时只重绘播放头。
  if (state.timelineStaticDirty || !state.timelineStatic) {
    const sc = ensureTimelineStatic(width, height, dpr);
    const sctx = sc.getContext("2d");
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintTimelineStatic(sctx, width, height);
    state.timelineStaticDirty = false;
  }
  const ctx = els.timeline.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(state.timelineStatic, 0, 0, width, height);

  // playhead
  const px = Math.round(timeToX(currentTime())) + .5;
  ctx.strokeStyle = "#5cff8a";
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, height);
  ctx.stroke();
  ctx.fillStyle = "#5cff8a";
  ctx.beginPath();
  ctx.moveTo(px - 4, 0); ctx.lineTo(px + 4, 0); ctx.lineTo(px, 5); ctx.closePath(); ctx.fill();
}

function drawKeyframes(ctx, comp, cy) {
  const kfs = Array.isArray(comp.keyframes) ? comp.keyframes : [];
  for (const k of kfs) {
    const x = timeToX(Number(k.t) || 0);
    const selected = state.selectedKeyframe === k;
    ctx.save();
    ctx.translate(x, cy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = selected ? "#5cff8a" : "#f4f4f4";
    ctx.fillRect(-3.5, -3.5, 7, 7);
    ctx.strokeStyle = "#050509";
    ctx.lineWidth = 1;
    ctx.strokeRect(-3.5, -3.5, 7, 7);
    ctx.restore();
  }
}

function drawEvents(ctx, cy) {
  for (const e of state.chart.events) {
    const x = timeToX(Number(e.t) || 0);
    ctx.save();
    ctx.translate(x, cy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#ffd34d";
    ctx.fillRect(-3, -3, 6, 6);
    ctx.restore();
  }
}

els.timeline.addEventListener("pointerdown", (e) => {
  const rect = els.timeline.getBoundingClientRect();
  const x = e.clientX - rect.left + els.timelineScroll.scrollLeft;
  const y = e.clientY - rect.top;
  if (y < rulerHeight) {
    setCurrentTime(timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec));
    return;
  }
  const index = Math.floor((y - rulerHeight) / rowHeight);
  const list = rows();
  if (index < 0 || index >= list.length) return;
  const row = list[index];
  if (row.kind === "event") {
    // choose nearest event
    let best = -1, bd = 10;
    state.chart.events.forEach((ev, i) => {
      const d = Math.abs(timeToX(ev.t) - x);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0) {
      select("event", best);
      state.draggingKeyframe = { type: "event", ev: state.chart.events[best], before: JSON.stringify(state.chart) };
      els.timeline.setPointerCapture?.(e.pointerId);
      return;
    }
    setCurrentTime(timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec));
    return;
  }
  const comp = row.c;
  let best = null, bd = 12;
  for (const k of comp.keyframes || []) {
    const d = Math.abs(timeToX(k.t) - x);
    if (d < bd) { bd = d; best = k; }
  }
  if (best) {
    select("component", comp);
    state.selectedKeyframe = best;
    state.timelineStaticDirty = true; // 选中态的关键帧菱形高亮画在静态层，需重绘
    state.draggingKeyframe = { type: "component", comp, k: best, before: JSON.stringify(state.chart) };
    els.timeline.setPointerCapture?.(e.pointerId);
    renderInspector();
    drawTimeline();
    return;
  }
  select("component", comp);
  setCurrentTime(timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec));
});

els.timeline.addEventListener("pointermove", (e) => {
  if (!state.draggingKeyframe) return;
  const rect = els.timeline.getBoundingClientRect();
  const x = e.clientX - rect.left + els.timelineScroll.scrollLeft;
  let t = timeFromX(x, Number(state.chart.meta.offset) || 0, state.pxPerSec);
  if (state.snap) t = snapTime(t, Number(state.chart.meta.bpm) || 120, Number(state.chart.meta.offset) || 0, 1 / 4);
  t = clamp(t, 0, Number(state.chart.meta.duration) || 16);
  const d = state.draggingKeyframe;
  if (d.type === "component") {
    apply(() => {
      d.k.t = Number(t.toFixed(3));
      d.comp.keyframes.sort((a, b) => a.t - b.t);
      state.selectedKeyframe = d.k;
    }, { history: false, full: false });
  } else {
    apply(() => {
      d.ev.t = Number(t.toFixed(3));
      state.chart.events.sort((a, b) => a.t - b.t);
      state.multi = [];
      state.selection = { type: "event", index: state.chart.events.indexOf(d.ev) };
    }, { history: false, full: false });
  }
  renderTimelineLabels();
});

function finishKeyframeDrag() {
  if (!state.draggingKeyframe) return;
  const before = state.draggingKeyframe.before;
  state.draggingKeyframe = null;
  if (before !== JSON.stringify(state.chart)) {
    state.history.push(before);
    scheduleSave();
    setStatus("关键帧已移动");
  }
  renderInspector();
  drawTimeline();
}
els.timeline.addEventListener("pointerup", finishKeyframeDrag);
els.timeline.addEventListener("pointercancel", () => { state.draggingKeyframe = null; });

function syncScroll(from, to) {
  if (state.scrollLock) return;
  state.scrollLock = true;
  to.scrollLeft = from.scrollLeft;
  requestAnimationFrame(() => { state.scrollLock = false; });
}
els.waveScroll.addEventListener("scroll", () => syncScroll(els.waveScroll, els.timelineScroll));
els.timelineScroll.addEventListener("scroll", () => syncScroll(els.timelineScroll, els.waveScroll));

/* ---------- inspector ---------- */

function el(tag, cls = "", text = "") {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== "") n.textContent = text;
  return n;
}

function field(parent, label, value, onChange, type = "number", attrs = {}) {
  const wrap = el("label", "field");
  wrap.appendChild(el("span", "", label));
  let input;
  if (type === "select") {
    input = document.createElement("select");
    for (const [val, text] of attrs.options || []) {
      const o = document.createElement("option");
      o.value = val; o.textContent = text; o.selected = String(value) === String(val);
      input.appendChild(o);
    }
  } else if (type === "checkbox") {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = !!value;
  } else if (type === "textarea") {
    input = document.createElement("textarea");
    input.rows = 3;
    input.value = value ?? "";
  } else {
    input = document.createElement("input");
    input.type = type;
    if (type === "number") {
      if (attrs.min != null) input.min = attrs.min;
      if (attrs.max != null) input.max = attrs.max;
      if (attrs.step != null) input.step = attrs.step;
    }
    if (type === "color") input.value = value || "#ffffff";
    else input.value = value ?? "";
  }
  if (type !== "checkbox" && type !== "select") {
    if (attrs.placeholder) input.placeholder = attrs.placeholder;
  }
  input.addEventListener("change", () => {
    let v;
    if (type === "checkbox") v = input.checked;
    else if (type === "number") v = input.value === "" ? 0 : Number(input.value);
    else v = input.value;
    onChange(v);
  });
  wrap.appendChild(input);
  parent.appendChild(wrap);
  return input;
}

function section(parent, title) {
  const h = el("div", "sec-title", title);
  parent.appendChild(h);
  return h;
}

function easePreview(ease) {
  const wrap = el("div", "ease-preview");
  const cv = document.createElement("canvas");
  cv.width = 440;
  cv.height = 120;
  cv.style.width = "100%";
  cv.style.height = "60px";
  cv.setAttribute("role", "img");
  cv.setAttribute("aria-label", "缓动曲线预览");
  const ctx = cv.getContext("2d");
  const w = cv.width, h = cv.height, pad = 12;
  ctx.fillStyle = "#07070c";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(92,255,138,.22)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = pad + (w - pad * 2) * i / 4;
    const y = pad + (h - pad * 2) * i / 4;
    ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, h - pad); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
  }
  const f = (t) => {
    if (ease === "easeIn") return t * t;
    if (ease === "easeOut") return 1 - (1 - t) * (1 - t);
    if (ease === "step") return t < 1 ? 0 : 1;
    return t;
  };
  ctx.strokeStyle = "#5cff8a";
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i <= 80; i++) {
    const t = i / 80;
    const x = pad + (w - pad * 2) * t;
    const y = h - pad - (h - pad * 2) * f(t);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.fillStyle = "rgba(244,244,244,.55)";
  ctx.font = "16px monospace";
  ctx.fillText("0", pad, h - 2);
  ctx.fillText("1", w - pad - 8, h - 2);
  wrap.appendChild(cv);
  return wrap;
}

function renderInspector() {
  if (!els.inspector) return;
  syncSelectionBadge();
  els.inspector.innerHTML = "";
  const comps = getMultiComponents();
  if (comps.length > 1) return renderMultiInspector(comps);
  const comp = getSelectedComponent();
  const event = getSelectedEvent();
  if (!comp && !event) {
    els.inspector.appendChild(el("div", "hint", "在舞台或时间轴里选择一个组件。左键拖动舞台上的组件可以改位置；拖左侧组件库到舞台可以新增。按住 Shift / Ctrl 点击可多选。"));
    return;
  }
  if (event) return renderEventInspector(event);
  if (comp) return renderComponentInspector(comp);
}

function renderMultiInspector(comps) {
  els.inspector.appendChild(el("div", "inspector-title", `多选 · ${comps.length} 个组件`));
  els.inspector.appendChild(el("div", "hint", "按住 Shift / Ctrl 点击增删选择；拖动任意一个选中组件会整组移动。Alt+方向键可像素级微调，Shift 加快 10px。"));
  const list = el("div", "kf-list");
  for (const c of comps) {
    const chip = el("button", "kf-chip", c.id);
    chip.type = "button";
    chip.title = `选中 ${c.id}`;
    chip.addEventListener("click", () => select("component", c));
    list.appendChild(chip);
  }
  els.inspector.appendChild(list);
  const movable = comps.filter((c) => c.type !== "soul" && c.type !== "frame");
  if (movable.length >= 2) {
    section(els.inspector, "对齐 / 分布");
    const alignRow = el("div", "kf-bar");
    for (const [mode, label] of [["left", "左对齐"], ["hcenter", "水平居中"], ["right", "右对齐"], ["top", "顶对齐"], ["vcenter", "垂直居中"], ["bottom", "底对齐"]]) {
      const b = el("button", "mini-btn", label);
      b.type = "button";
      b.addEventListener("click", () => alignSelected(mode));
      alignRow.appendChild(b);
    }
    els.inspector.appendChild(alignRow);
    if (movable.length >= 3) {
      const distributeRow = el("div", "kf-bar");
      for (const [axis, label] of [["x", "水平均匀分布"], ["y", "垂直均匀分布"]]) {
        const b = el("button", "mini-btn", label);
        b.type = "button";
        b.addEventListener("click", () => distributeSelected(axis));
        distributeRow.appendChild(b);
      }
      els.inspector.appendChild(distributeRow);
    }
  }
  const row = el("div", "kf-bar");
  const copy = el("button", "mini-btn", "复制所选");
  copy.type = "button";
  copy.addEventListener("click", () => copyComponent(comps));
  row.appendChild(copy);
  const clear = el("button", "mini-btn", "取消多选");
  clear.type = "button";
  clear.addEventListener("click", () => select("component", comps[comps.length - 1]));
  row.appendChild(clear);
  const del = el("button", "mini-btn danger", `删除可删的 ${movable.length} 个`);
  del.type = "button";
  del.addEventListener("click", () => {
    if (!movable.length) { toast("灵魂和线框不能删除。", "error"); return; }
    apply(() => {
      const ids = new Set(movable.map((c) => c.id));
      state.chart.components = state.chart.components.filter((c) => !ids.has(c.id));
      state.multi = [];
      state.selection = null;
      state.selectedKeyframe = null;
    });
    toast(`已删除 ${movable.length} 个组件；Ctrl+Z 可撤销。`, "ok", { label: "撤销", onClick: undo });
    setStatus(`已删除 ${movable.length} 个组件`);
  });
  row.appendChild(del);
  els.inspector.appendChild(row);
}

function renderComponentInspector(comp) {
  const hasKeys = !!(comp.keyframes && comp.keyframes.length);
  const title = el("div", "inspector-title", `${comp.type} · ${comp.id}`);
  els.inspector.appendChild(title);
  const hint = el("div", "hint", comp.type === "frame" ? "按住线框内部拖动可选中组件；线框本身在舞台上的命中范围是它的矩形。" : "");
  if (hint.textContent) els.inspector.appendChild(hint);
  if (hasKeys) els.inspector.appendChild(el("div", "hint", "该组件已启用关键帧：位置、旋转、缩放、透明度和颜色以关键帧为准。在舞台拖动会自动在当前时间补一个关键帧；也可以直接选下方菱形编辑。"));

  section(els.inspector, "身份");
  const idRow = el("div", "field");
  idRow.appendChild(el("span", "", "ID / 类型"));
  idRow.appendChild(el("code", "", comp.id));
  els.inspector.appendChild(idRow);

  const layerRow = el("div", "kf-bar");
  const up = el("button", "mini-btn", "上移一层");
  up.type = "button";
  up.addEventListener("click", () => moveLayer(comp, 1));
  const down = el("button", "mini-btn", "下移一层");
  down.type = "button";
  down.addEventListener("click", () => moveLayer(comp, -1));
  layerRow.append(up, down);
  els.inspector.appendChild(layerRow);
  els.inspector.appendChild(el("div", "hint", "图层顺序影响同类组件的绘制先后；线框、贴图、文字等大类的固定层级不变。"));

  if ((comp.type === "soul" || comp.type === "frame" || comp.type === "text" || comp.type === "beam" || comp.type === "image") && !hasKeys) {
    section(els.inspector, "位置");
    field(els.inspector, "X", comp.x, (v) => apply(() => { comp.x = v; }));
    field(els.inspector, "Y", comp.y, (v) => apply(() => { comp.y = v; }));
  }

  if (comp.type === "soul") {
    section(els.inspector, "灵魂");
    if (!hasKeys) field(els.inspector, "颜色", comp.color, (v) => apply(() => { comp.color = v; }), "color");
    field(els.inspector, "HP", comp.hp, (v) => apply(() => { comp.hp = Math.max(1, Math.round(v)); comp.maxHp = Math.max(comp.maxHp || 60, comp.hp); }), "number", { min: 1, max: 999, step: 1 });
    field(els.inspector, "最大 HP", comp.maxHp, (v) => apply(() => { comp.maxHp = Math.max(1, Math.round(v)); comp.hp = Math.min(comp.hp || comp.maxHp, comp.maxHp); }), "number", { min: 1, max: 999, step: 1 });
    field(els.inspector, "受击半径", comp.hitRadius, (v) => apply(() => { comp.hitRadius = v; }), "number", { min: 4, max: 80 });
    els.inspector.appendChild(el("div", "hint", "本期只实现绿色格挡玩法；其他颜色只影响显示。"));
  }

  if (comp.type === "frame") {
    section(els.inspector, "线框");
    field(els.inspector, "形状", comp.shape, (v) => apply(() => {
      comp.shape = v;
      if (v === "polygon" && !Array.isArray(comp.points)) {
        comp.points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
      }
    }), "select", { options: [["rect", "矩形"], ["ellipse", "圆形 / 椭圆"], ["polygon", "多边形"]] });
    if (!hasKeys) {
      field(els.inspector, "宽", comp.w, (v) => apply(() => { comp.w = v; }), "number", { min: 1 });
      field(els.inspector, "高", comp.h, (v) => apply(() => { comp.h = v; }), "number", { min: 1 });
      field(els.inspector, "颜色", comp.color, (v) => apply(() => { comp.color = v; }), "color");
      field(els.inspector, "透明度", comp.opacity, (v) => apply(() => { comp.opacity = v; }), "number", { min: 0, max: 1, step: .05 });
    }
    field(els.inspector, "线宽", comp.lineWidth, (v) => apply(() => { comp.lineWidth = v; }), "number", { min: 1 });
    if (comp.shape === "polygon") {
      field(els.inspector, "点集 x,y; x,y", (comp.points || []).map((p) => `${p.x},${p.y}`).join("; "), (v) => {
        apply(() => {
          comp.points = v.split(";").map((p) => p.split(",").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)).map(([x, y]) => ({ x, y }));
        });
      }, "text");
    }
  }

  if (comp.type === "image") {
    section(els.inspector, "贴图");
    field(els.inspector, "图片 URL", comp.src || "", (v) => apply(() => { comp.src = v.trim(); }), "text");
    els.inspector.appendChild(assetUploadRow("上传图片到站点", "image/png,image/jpeg,image/webp,image/gif,image/avif", "image", (url) => { comp.src = url; }));
    els.inspector.appendChild(el("div", "hint", "先上传再导出谱面；只引用站内 /media 或 https 图片，不要把图片转成 data URL。"));
    if (!hasKeys) {
      field(els.inspector, "宽", comp.w ?? 240, (v) => apply(() => { comp.w = Math.max(1, v); }), "number", { min: 1 });
      field(els.inspector, "高", comp.h ?? 135, (v) => apply(() => { comp.h = Math.max(1, v); }), "number", { min: 1 });
      field(els.inspector, "旋转（弧度）", comp.rotation ?? 0, (v) => apply(() => { comp.rotation = v; }), "number", { step: .01 });
      field(els.inspector, "缩放", comp.scale ?? 1, (v) => apply(() => { comp.scale = v; }), "number", { min: .01, max: 8, step: .05 });
      field(els.inspector, "透明度", comp.opacity ?? 1, (v) => apply(() => { comp.opacity = v; }), "number", { min: 0, max: 1, step: .05 });
    }
    field(els.inspector, "开始时间", comp.start ?? 0, (v) => apply(() => { comp.start = clamp(v, 0, Number(state.chart.meta.duration) || 16); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
    field(els.inspector, "结束时间", comp.end ?? (Number(state.chart.meta.duration) || 16), (v) => apply(() => { comp.end = Math.max((comp.start || 0) + .1, clamp(v, 0, Number(state.chart.meta.duration) || 16)); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
  }

  if (comp.type === "spear") {
    section(els.inspector, "矛");
    field(els.inspector, "类型", comp.kind, (v) => apply(() => {
      comp.kind = v;
      if (v === "reversal") {
        comp.color = "#ffd34d";
        comp.triggerDistance = comp.triggerDistance ?? 190;
        comp.pause = comp.pause ?? .16;
        comp.turnDuration = comp.turnDuration ?? .34;
        comp.turnDirection = comp.turnDirection ?? 1;
      } else {
        comp.color = "#f4f4f4";
      }
    }), "select", { options: [["normal", "普通矛"], ["reversal", "黄色反转矛"]] });
    field(els.inspector, "起点 X", comp.from?.x ?? 0, (v) => apply(() => { comp.from = comp.from || {}; comp.from.x = v; }));
    field(els.inspector, "起点 Y", comp.from?.y ?? 0, (v) => apply(() => { comp.from = comp.from || {}; comp.from.y = v; }));
    field(els.inspector, "速度", comp.speed, (v) => apply(() => { comp.speed = v; }), "number", { min: 10, max: 4000 });
    field(els.inspector, "视觉长度", comp.length, (v) => apply(() => { comp.length = v; }), "number", { min: 4, max: 400 });
    field(els.inspector, "线宽", comp.width ?? 15, (v) => apply(() => { comp.width = v; }), "number", { min: 1, max: 60 });
    field(els.inspector, "颜色", comp.color, (v) => apply(() => { comp.color = v; }), "color");
    field(els.inspector, "伤害", comp.damage ?? 5, (v) => apply(() => { comp.damage = Math.round(v); }), "number", { min: 0, max: 99, step: 1 });
    field(els.inspector, "可被盾牌挡住", comp.blockable !== false, (v) => apply(() => { comp.blockable = v; }), "checkbox");
    field(els.inspector, "生成时间（秒）", comp.start ?? 0, (v) => apply(() => { comp.start = clamp(v, 0, Number(state.chart.meta.duration) || 16); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
    if (comp.kind === "reversal") {
      section(els.inspector, "反转参数");
      field(els.inspector, "触发距离", comp.triggerDistance ?? 190, (v) => apply(() => { comp.triggerDistance = v; }), "number", { min: 20, max: 600 });
      field(els.inspector, "停顿时长", comp.pause ?? .16, (v) => apply(() => { comp.pause = v; }), "number", { min: 0, max: 3, step: .01 });
      field(els.inspector, "旋转时长", comp.turnDuration ?? .34, (v) => apply(() => { comp.turnDuration = v; }), "number", { min: .1, max: 3, step: .01 });
      field(els.inspector, "旋转方向", String(comp.turnDirection ?? 1), (v) => apply(() => { comp.turnDirection = Number(v); }), "select", { options: [["1", "顺时针"], ["-1", "逆时针"]] });
    }
    els.inspector.appendChild(el("div", "hint", "矛的运动由起点、速度和反转参数计算；游戏入口目前不接受矛关键帧。"));
  }

  if (comp.type === "beam") {
    section(els.inspector, "光束炮");
    field(els.inspector, "瞄准", comp.aim || "soul", (v) => apply(() => { comp.aim = v; }), "select", { options: [["soul", "自动瞄准灵魂"]] });
    if (!hasKeys) {
      field(els.inspector, "初始旋转（度）", (comp.rotation ?? 0) * 180 / Math.PI, (v) => apply(() => { comp.rotation = v * Math.PI / 180; }), "number", { step: 1 });
      field(els.inspector, "缩放", comp.scale ?? 1, (v) => apply(() => { comp.scale = v; }), "number", { min: .1, max: 4, step: .05 });
      field(els.inspector, "光束颜色", comp.color ?? "#dff3ff", (v) => apply(() => { comp.color = v; }), "color");
    }
    field(els.inspector, "光束宽度", comp.beamWidth ?? 36, (v) => apply(() => { comp.beamWidth = v; }), "number", { min: 4, max: 200 });
    field(els.inspector, "光束长度", comp.beamLength ?? 900, (v) => apply(() => { comp.beamLength = v; }), "number", { min: 20, max: 2000 });
    section(els.inspector, "阶段时长");
    field(els.inspector, "入场", comp.enterDuration ?? .45, (v) => apply(() => { comp.enterDuration = v; }), "number", { min: 0, max: 2, step: .05 });
    field(els.inspector, "预警", comp.warningDuration ?? .45, (v) => apply(() => { comp.warningDuration = v; }), "number", { min: 0, max: 2, step: .05 });
    field(els.inspector, "蓄力", comp.chargeDuration ?? .65, (v) => apply(() => { comp.chargeDuration = v; }), "number", { min: 0, max: 3, step: .05 });
    field(els.inspector, "发射", comp.fireDuration ?? .5, (v) => apply(() => { comp.fireDuration = v; }), "number", { min: .05, max: 5, step: .05 });
    field(els.inspector, "消散", comp.fadeDuration ?? .35, (v) => apply(() => { comp.fadeDuration = v; }), "number", { min: 0, max: 2, step: .05 });
    field(els.inspector, "伤害", comp.damage ?? 8, (v) => apply(() => { comp.damage = Math.round(v); }), "number", { min: 0, max: 99, step: 1 });
    field(els.inspector, "可被盾牌挡住", comp.blockable !== false, (v) => apply(() => { comp.blockable = v; }), "checkbox");
    field(els.inspector, "生成时间（秒）", comp.start ?? 0, (v) => apply(() => { comp.start = clamp(v, 0, Number(state.chart.meta.duration) || 16); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
  }

  if (comp.type === "text") {
    section(els.inspector, "文字");
    field(els.inspector, "内容", comp.text, (v) => apply(() => { comp.text = v; }), "textarea");
    field(els.inspector, "字号", comp.size ?? 22, (v) => apply(() => { comp.size = v; }), "number", { min: 8, max: 160 });
    if (!hasKeys) {
      field(els.inspector, "颜色", comp.color ?? "#f4f4f4", (v) => apply(() => { comp.color = v; }), "color");
      field(els.inspector, "透明度", comp.opacity ?? 1, (v) => apply(() => { comp.opacity = v; }), "number", { min: 0, max: 1, step: .05 });
    }
    field(els.inspector, "字体", comp.font ?? "mc", (v) => apply(() => { comp.font = v; }), "select", { options: [["mc", "站点默认（Minecraft 像素）"], ["mono", "等宽字体"], ["sans", "无衬线"], ["custom", "自定义字体（上传）"]] });
    if (comp.font === "custom") {
      field(els.inspector, "字体 URL", comp.fontUrl || "", (v) => apply(() => { comp.fontUrl = v.trim(); }), "text");
      els.inspector.appendChild(assetUploadRow("上传字体文件（自担授权）", ".woff,.woff2,.ttf,.otf", "file", (url) => { comp.fontUrl = url; comp.font = "custom"; }));
      els.inspector.appendChild(el("div", "hint", "字体文件由上传者自行确认授权；没有授权请不要上传。"));
    }
    field(els.inspector, "对齐", comp.align ?? "center", (v) => apply(() => { comp.align = v; }), "select", { options: [["center", "居中"], ["left", "左对齐"], ["right", "右对齐"]] });
    field(els.inspector, "开始时间", comp.start ?? 0, (v) => apply(() => { comp.start = clamp(v, 0, Number(state.chart.meta.duration) || 16); if (comp.end <= comp.start) comp.end = Math.min(Number(state.chart.meta.duration) || 16, comp.start + .5); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
    field(els.inspector, "结束时间", comp.end ?? Math.min(Number(state.chart.meta.duration) || 16, (comp.start || 0) + 2.6), (v) => apply(() => { comp.end = Math.max((comp.start || 0) + .1, clamp(v, 0, Number(state.chart.meta.duration) || 16)); }), "number", { min: 0, max: Number(state.chart.meta.duration) || 16, step: .01 });
    const twEnabled = !!comp.typewriter?.enabled;
    field(els.inspector, "逐字打出", twEnabled, (v) => apply(() => { comp.typewriter = comp.typewriter || { charsPerSecond: 24, punctuationPause: .18, sound: false }; comp.typewriter.enabled = v; }), "checkbox");
    if (twEnabled) {
      field(els.inspector, "每秒字数", comp.typewriter?.charsPerSecond ?? 24, (v) => apply(() => { comp.typewriter.charsPerSecond = v; }), "number", { min: 1, max: 80 });
      field(els.inspector, "标点停顿", comp.typewriter?.punctuationPause ?? .18, (v) => apply(() => { comp.typewriter.punctuationPause = v; }), "number", { min: 0, max: 2, step: .01 });
      field(els.inspector, "每字提示音", comp.typewriter?.sound === true, (v) => apply(() => { comp.typewriter.sound = v; }), "checkbox");
    }
  }

  section(els.inspector, "关键帧");
  if (comp.type === "spear") {
    els.inspector.appendChild(el("div", "hint", "当前游戏引擎的矛使用程序化弹道，不接受矛关键帧；这里只编辑起点、速度与反转参数。"));
  } else {
    const kfBar = el("div", "kf-bar");
    const addKf = el("button", "mini-btn", "＋ 在当前时间加关键帧");
    addKf.type = "button";
    addKf.addEventListener("click", () => addKeyframe(comp));
    kfBar.appendChild(addKf);
    els.inspector.appendChild(kfBar);
  }
  if (comp.type !== "spear" && comp.keyframes?.length) {
    const list = el("div", "kf-list");
    comp.keyframes.forEach((k, i) => {
      const b = el("button", "kf-chip");
      b.type = "button";
      b.textContent = `${Number(k.t).toFixed(2)}s${k.ease ? " · " + k.ease : ""}`;
      if (k === state.selectedKeyframe) b.classList.add("active");
      b.addEventListener("click", () => { state.selectedKeyframe = k; state.timelineStaticDirty = true; renderInspector(); drawTimeline(); });
      list.appendChild(b);
    });
    els.inspector.appendChild(list);
    const k = state.selectedKeyframe && comp.keyframes.includes(state.selectedKeyframe) ? state.selectedKeyframe : null;
    if (k) {
      section(els.inspector, "选中关键帧");
      field(els.inspector, "时间", k.t, (v) => apply(() => { k.t = clamp(v, 0, Number(state.chart.meta.duration) || 16); comp.keyframes.sort((a, b) => a.t - b.t); }));
      field(els.inspector, "X", k.x ?? comp.x ?? 0, (v) => apply(() => { k.x = v; }));
      field(els.inspector, "Y", k.y ?? comp.y ?? 0, (v) => apply(() => { k.y = v; }));
      if (comp.type === "frame" || comp.type === "image") {
        field(els.inspector, "宽", k.w ?? comp.w ?? 0, (v) => apply(() => { k.w = v; }));
        field(els.inspector, "高", k.h ?? comp.h ?? 0, (v) => apply(() => { k.h = v; }));
      }
      if (comp.type === "soul") {
        field(els.inspector, "颜色", k.color ?? comp.color ?? "#5cff8a", (v) => apply(() => { k.color = v; }), "color");
      } else if (comp.type !== "frame") {
        field(els.inspector, "旋转（弧度）", k.rotation ?? 0, (v) => apply(() => { k.rotation = v; }), "number", { step: .01 });
        field(els.inspector, "缩放", k.scale ?? 1, (v) => apply(() => { k.scale = v; }), "number", { step: .05 });
        field(els.inspector, "透明度", k.opacity ?? 1, (v) => apply(() => { k.opacity = v; }), "number", { min: 0, max: 1, step: .05 });
        field(els.inspector, "颜色", k.color ?? "#f4f4f4", (v) => apply(() => { k.color = v; }), "color");
      }
      field(els.inspector, "缓动", k.ease ?? "linear", (v) => apply(() => { k.ease = v; }), "select", { options: [["linear", "线性"], ["easeIn", "先慢后快"], ["easeOut", "先快后慢"], ["step", "阶跃"]] });
      els.inspector.appendChild(easePreview(k.ease ?? "linear"));
      const del = el("button", "mini-btn danger", "删除这个关键帧");
      del.type = "button";
      del.addEventListener("click", () => apply(() => {
        comp.keyframes = comp.keyframes.filter((x) => x !== k);
        state.selectedKeyframe = null;
      }));
      const copyK = el("button", "mini-btn", "复制到下一拍");
      copyK.type = "button";
      copyK.addEventListener("click", () => apply(() => {
        const beat = 60 / (Number(state.chart.meta.bpm) || 120);
        const nt = clamp(Number((k.t + beat).toFixed(3)), 0, Number(state.chart.meta.duration) || 16);
        const nk = { ...deepClone(k), t: nt };
        comp.keyframes = (comp.keyframes || []).filter((x) => Math.abs(x.t - nt) > .002);
        comp.keyframes.push(nk);
        comp.keyframes.sort((a, b) => a.t - b.t);
        state.selectedKeyframe = nk;
      }));
      els.inspector.appendChild(del);
      els.inspector.appendChild(copyK);
    }
  } else if (comp.type !== "spear") {
    els.inspector.appendChild(el("div", "hint", "还没有关键帧。添加后可以在下方时间轴拖动菱形。"));
  }

  const presetRow = el("div", "kf-bar");
  const savePresetBtn = el("button", "mini-btn", "保存为我的默认模板");
  savePresetBtn.type = "button";
  savePresetBtn.addEventListener("click", () => savePreset(comp));
  const clearPresetBtn = el("button", "mini-btn", "恢复内置默认");
  clearPresetBtn.type = "button";
  clearPresetBtn.addEventListener("click", () => clearPreset(comp));
  presetRow.appendChild(savePresetBtn);
  presetRow.appendChild(clearPresetBtn);
  els.inspector.appendChild(presetRow);

  const del = el("button", "mini-btn danger", `删除组件 ${comp.id}`);
  del.type = "button";
  del.addEventListener("click", () => {
    if (comp.type === "soul") { toast("灵魂是必需组件，不能删除。", "error"); return; }
    apply(() => {
      state.chart.components = state.chart.components.filter((c) => c !== comp);
      state.selection = null;
      state.multi = [];
      state.selectedKeyframe = null;
    });
    toast(`已删除 ${comp.id}；Ctrl+Z 可撤销。`, "ok", { label: "撤销", onClick: undo });
    setStatus(`已删除 ${comp.id}`);
  });
  els.inspector.appendChild(del);
}

function makeKeyframeAt(comp, t) {
  const existing = (comp.keyframes || []).find((k) => Math.abs(k.t - t) < .002);
  if (existing) return existing;
  const sampled = sampleKeyframes(comp.keyframes || [], t, comp);
  const k = {
    t,
    x: sampled.x, y: sampled.y,
    rotation: sampled.rotation || 0,
    scale: sampled.scale || 1,
    opacity: sampled.opacity ?? 1,
    color: sampled.color || comp.color || "#f4f4f4",
    ease: "linear"
  };
  if (comp.type === "frame" || comp.type === "image") { k.w = sampled.w; k.h = sampled.h; }
  comp.keyframes = comp.keyframes || [];
  comp.keyframes.push(k);
  comp.keyframes.sort((a, b) => a.t - b.t);
  return k;
}

function addKeyframe(comp) {
  if (comp.type === "spear") {
    toast("矛目前使用程序化弹道，不能加关键帧。", "error");
    return;
  }
  apply(() => {
    const t = Number(currentTime().toFixed(3));
    const k = makeKeyframeAt(comp, t);
    state.multi = [comp.id];
    state.selection = { type: "component", id: comp.id };
    state.selectedKeyframe = k;
  });
  setStatus("关键帧已添加；在时间轴里拖动菱形可改时间。");
}

function renderEventInspector(event) {
  els.inspector.appendChild(el("div", "inspector-title", `事件 · ${event.type}`));
  field(els.inspector, "时间", event.t, (v) => apply(() => { event.t = clamp(v, 0, Number(state.chart.meta.duration) || 16); state.chart.events.sort((a, b) => a.t - b.t); state.multi = []; state.selection = { type: "event", index: state.chart.events.indexOf(event) }; }));
  field(els.inspector, "类型", event.type, (v) => apply(() => {
    event.type = v;
    if (v === "background") { event.color = event.color || "#07070b"; }
    if (v === "sound") { event.volume = event.volume ?? .8; event.sfx = event.sfx || "ding"; }
  }), "select", { options: [["shake", "屏幕震动"], ["flash", "闪白"], ["background", "背景切换"], ["zoom", "缩放"], ["hue", "色相变化"], ["particles", "粒子"], ["vignette", "暗角"], ["sound", "音效"]] });
  if (event.type !== "background" && event.type !== "particles" && event.type !== "sound") {
    field(els.inspector, "持续时长", event.duration ?? .3, (v) => apply(() => { event.duration = v; }), "number", { min: .01, step: .01 });
  }
  if (event.type === "shake") field(els.inspector, "强度", event.intensity ?? 6, (v) => apply(() => { event.intensity = v; }), "number", { min: 0, max: 40, step: .5 });
  if (event.type === "flash") {
    field(els.inspector, "颜色", event.color ?? "#f4f4f4", (v) => apply(() => { event.color = v; }), "color");
    field(els.inspector, "透明度", event.alpha ?? .5, (v) => apply(() => { event.alpha = v; }), "number", { min: 0, max: 1, step: .05 });
  }
  if (event.type === "background") {
    field(els.inspector, "颜色", event.color ?? "#07070b", (v) => apply(() => { event.color = v; }), "color");
    field(els.inspector, "背景图 URL", event.image || "", (v) => apply(() => { if (v.trim()) event.image = v.trim(); else delete event.image; }), "text");
    els.inspector.appendChild(assetUploadRow("上传背景图", "image/png,image/jpeg,image/webp,image/gif,image/avif", "image", (url) => { event.image = url; }));
    const gradRow = el("div", "kf-bar");
    if (event.gradient) {
      field(els.inspector, "渐变起始色", event.gradient.from ?? "#07070b", (v) => apply(() => { event.gradient.from = v; }), "color");
      field(els.inspector, "渐变结束色", event.gradient.to ?? "#173a35", (v) => apply(() => { event.gradient.to = v; }), "color");
      field(els.inspector, "渐变角度（度）", event.gradient.angle ?? 0, (v) => apply(() => { event.gradient.angle = v; }), "number", { min: -360, max: 360, step: 1 });
      const clearGrad = el("button", "mini-btn", "清除渐变");
      clearGrad.type = "button";
      clearGrad.addEventListener("click", () => apply(() => { delete event.gradient; }));
      gradRow.appendChild(clearGrad);
    } else {
      const addGrad = el("button", "mini-btn accent", "添加双色渐变");
      addGrad.type = "button";
      addGrad.addEventListener("click", () => apply(() => { event.gradient = { from: event.color || "#07070b", to: "#173a35", angle: 90 }; }));
      gradRow.appendChild(addGrad);
    }
    els.inspector.appendChild(gradRow);
    els.inspector.appendChild(el("div", "hint", "同时存在背景图和渐变时，背景图优先；两者都没有时使用颜色。"));
  }
  if (event.type === "zoom") field(els.inspector, "缩放", event.scale ?? 1.08, (v) => apply(() => { event.scale = v; }), "number", { min: .2, max: 4, step: .01 });
  if (event.type === "hue") field(els.inspector, "色相偏移（度）", event.degrees ?? 40, (v) => apply(() => { event.degrees = v; }), "number", { min: -360, max: 360, step: 1 });
  if (event.type === "particles") {
    field(els.inspector, "数量", event.count ?? 18, (v) => apply(() => { event.count = Math.round(v); }), "number", { min: 1, max: 120, step: 1 });
    field(els.inspector, "颜色", event.color ?? "#5cff8a", (v) => apply(() => { event.color = v; }), "color");
    field(els.inspector, "X", event.x ?? 480, (v) => apply(() => { event.x = v; }));
    field(els.inspector, "Y", event.y ?? 300, (v) => apply(() => { event.y = v; }));
  }
  if (event.type === "vignette") field(els.inspector, "强度", event.intensity ?? .5, (v) => apply(() => { event.intensity = v; }), "number", { min: 0, max: 1, step: .05 });
  if (event.type === "sound") {
    els.inspector.appendChild(el("div", "hint", "合成音效无需上传；上传音频后优先播放上传文件。上传前请确认你有该音效的使用授权。"));
    field(els.inspector, "合成音效", event.sfx ?? "", (v) => apply(() => { if (v) event.sfx = v; else delete event.sfx; }), "select", { options: [["", "不使用合成音效"], ["ding", "叮"], ["hit", "受伤"], ["warn", "预警"], ["charge", "蓄力"], ["beam", "光束"], ["whoosh", "呼啸"], ["thunder", "雷鸣"], ["text", "文字提示"], ["ui", "界面"]] });
    field(els.inspector, "上传音效 URL", event.src || "", (v) => apply(() => { if (v.trim()) event.src = v.trim(); else delete event.src; }), "text");
    els.inspector.appendChild(assetUploadRow("上传音效文件", "audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/flac", "audio", (url) => { event.src = url; }));
    field(els.inspector, "音量", event.volume ?? .8, (v) => apply(() => { event.volume = v; }), "number", { min: 0, max: 1, step: .05 });
  }
  if (event.type !== "sound") {
    field(els.inspector, "附带音效", event.sfx ?? "", (v) => apply(() => { if (v) event.sfx = v; else delete event.sfx; }), "select", { options: [["", "无"], ["ding", "叮"], ["hit", "受伤"], ["warn", "预警"], ["charge", "蓄力"], ["beam", "光束"], ["whoosh", "呼啸"], ["thunder", "雷鸣"], ["text", "文字提示"]] });
  }
  const note = el("div", "hint", "“文字”请用组件库里的文字组件；全局事件负责镜头、颜色、粒子、暗角和音效。");
  els.inspector.appendChild(note);
  const del = el("button", "mini-btn danger", "删除事件");
  del.type = "button";
  del.addEventListener("click", () => {
    apply(() => {
      state.chart.events.splice(state.selection.index, 1);
      state.selection = null;
      state.multi = [];
    });
    toast("事件已删除；Ctrl+Z 可撤销。", "ok", { label: "撤销", onClick: undo });
    setStatus("事件已删除");
  });
  els.inspector.appendChild(del);
}

/* ---------- metadata ---------- */

function renderMeta() {
  if (!els.meta) return;
  els.meta.innerHTML = "";
  const m = state.chart.meta;
  field(els.meta, "标题", m.title, (v) => apply(() => { m.title = v || "未命名"; }), "text");
  field(els.meta, "作者", m.artist, (v) => apply(() => { m.artist = v; }), "text");
  field(els.meta, "ID", m.id, (v) => apply(() => { m.id = cleanChartId(v); }), "text");
  field(els.meta, "BPM", m.bpm, (v) => apply(() => { m.bpm = v; }), "number", { min: 20, max: 400 });
  field(els.meta, "偏移（秒）", m.offset, (v) => apply(() => { m.offset = v; }), "number", { step: .01 });
  field(els.meta, "时长（秒）", m.duration, (v) => {
    apply(() => { m.duration = clamp(v, 1, 900); clampChartTimes(m.duration); });
    state.previewTime = clamp(state.previewTime, 0, m.duration);
    resetTransportKeepAudio();
  }, "number", { min: 1, max: 900, step: .1 });
  field(els.meta, "难度（1-10）", m.difficulty, (v) => apply(() => { m.difficulty = clamp(v, 1, 10); }), "number", { min: 1, max: 10, step: 1 });
  field(els.meta, "试听起点（秒）", m.previewStart ?? 0, (v) => apply(() => { m.previewStart = clamp(v, 0, Number(m.duration) || 16); }), "number", { min: 0, step: .1 });
  field(els.meta, "介绍", m.description, (v) => apply(() => { m.description = v; }), "textarea");
  field(els.meta, "音频授权备注", m.audio?.license ?? "", (v) => apply(() => { m.audio = m.audio || { kind: "synth", id: m.id }; m.audio.license = v; }), "text");

  const audioRow = el("div", "meta-audio");
  const pick = el("button", "pixel-btn tiny", "上传/更换音乐");
  pick.type = "button";
  pick.addEventListener("click", () => $("audio-file")?.click());
  const synth = el("button", "pixel-btn tiny", "改用内置合成曲");
  synth.type = "button";
  synth.addEventListener("click", useSynthAudio);
  audioRow.appendChild(pick);
  audioRow.appendChild(synth);
  if (m.audio?.kind === "url" && m.audio.src === "local-audio" && state.audioFile) {
    const upload = el("button", "pixel-btn tiny accent", "上传音频到站点");
    upload.type = "button";
    upload.addEventListener("click", uploadAudioToSite);
    audioRow.appendChild(upload);
  }
  els.meta.appendChild(audioRow);
  const audioText = m.audio?.kind === "synth"
    ? "当前：内置原创合成曲（无外部版权素材）"
    : (m.audio?.src === "local-audio"
      ? `当前：本地音乐 ${state.audioName || ""}（尚未上传）`
      : `当前：在线音频 ${m.audio?.src || ""}`);
  els.meta.appendChild(el("div", "audio-note", audioText));
  els.meta.appendChild(el("div", "audio-note", "请确认你拥有该音乐的使用授权；上传按钮只会把音频写入你的站点 KV，不会写进谱面 JSON。"));

  const cloudRow = el("div", "meta-audio");
  const saveCloud = el("button", "pixel-btn tiny accent", "保存到云端 D1");
  saveCloud.type = "button";
  saveCloud.addEventListener("click", saveChartToCloud);
  const loadCloud = el("button", "pixel-btn tiny", "载入云端谱面");
  loadCloud.type = "button";
  loadCloud.addEventListener("click", loadChartFromCloud);
  cloudRow.appendChild(saveCloud);
  cloudRow.appendChild(loadCloud);
  els.meta.appendChild(cloudRow);
  els.meta.appendChild(el("div", "audio-note", "云端谱面写入 D1，需管理员令牌；素材（音频/图片/字体）仍放 /media，谱面只保存 URL。"));

  const stage = state.chart.stage;
  const stageRow = el("div", "meta-audio");
  field(els.meta, "舞台背景图 URL", stage.backgroundImage || "", (v) => apply(() => { if (v.trim()) stage.backgroundImage = v.trim(); else delete stage.backgroundImage; }), "text");
  stageRow.appendChild(assetUploadRow("上传舞台背景图", "image/png,image/jpeg,image/webp,image/gif,image/avif", "image", (url) => { stage.backgroundImage = url; }));
  if (stage.backgroundGradient) {
    field(els.meta, "渐变起始色", stage.backgroundGradient.from ?? "#07070b", (v) => apply(() => { stage.backgroundGradient.from = v; }), "color");
    field(els.meta, "渐变结束色", stage.backgroundGradient.to ?? "#173a35", (v) => apply(() => { stage.backgroundGradient.to = v; }), "color");
    field(els.meta, "渐变角度", stage.backgroundGradient.angle ?? 0, (v) => apply(() => { stage.backgroundGradient.angle = v; }), "number", { min: -360, max: 360 });
    const clear = el("button", "pixel-btn tiny", "清除渐变");
    clear.type = "button";
    clear.addEventListener("click", () => apply(() => { delete stage.backgroundGradient; }));
    stageRow.appendChild(clear);
  } else {
    const add = el("button", "pixel-btn tiny accent", "添加舞台渐变");
    add.type = "button";
    add.addEventListener("click", () => apply(() => { stage.backgroundGradient = { from: stage.background || "#07070b", to: "#173a35", angle: 90 }; }));
    stageRow.appendChild(add);
  }
  els.meta.appendChild(stageRow);
}

/* ---------- resizable layout ---------- */

let layoutRedrawFrame = 0;
let layoutResizeTimer = 0;

function layoutRoot() {
  return document.querySelector(".editor-layout");
}

function layoutProp(key) {
  return { left: "--editor-left", right: "--editor-right", stage: "--stage-height", wave: "--wave-height", timeline: "--timeline-height" }[key];
}

function fitStageCanvas() {
  const wrap = els.stageWrap;
  const root = layoutRoot();
  if (!wrap || !els.stage) return;
  const locked = root?.style.getPropertyValue("--stage-height") || "";
  if (!locked.trim()) {
    els.stage.style.width = "";
    els.stage.style.height = "";
    return;
  }
  const rect = wrap.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const scale = Math.min(rect.width / 960, rect.height / 600);
  els.stage.style.width = `${Math.max(1, Math.round(960 * scale * 100) / 100)}px`;
  els.stage.style.height = `${Math.max(1, Math.round(600 * scale * 100) / 100)}px`;
}

function layoutClamp(key, value) {
  const range = LAYOUT_LIMITS[key];
  if (!range) return value;
  let next = Math.round(Number(value));
  if (!Number.isFinite(next)) return range[0];
  next = Math.max(range[0], Math.min(range[1], next));
  if (key === "left" || key === "right") {
    const root = layoutRoot();
    if (root && window.innerWidth > 900) {
      const total = root.getBoundingClientRect().width;
      const left = parseFloat(root.style.getPropertyValue("--editor-left")) || document.querySelector(".library-panel")?.getBoundingClientRect().width || 188;
      const right = parseFloat(root.style.getPropertyValue("--editor-right")) || document.querySelector(".inspector-panel")?.getBoundingClientRect().width || 292;
      const minCenter = 360;
      const handles = 24;
      next = Math.min(next, total - handles - minCenter - (key === "left" ? right : left));
      next = Math.max(range[0], next);
    }
  }
  return next;
}

function scheduleLayoutRedraw() {
  if (layoutRedrawFrame) return;
  layoutRedrawFrame = requestAnimationFrame(() => {
    layoutRedrawFrame = 0;
    fitStageCanvas();
    if (!state.chart) return;
    drawWaveformView();
    drawTimeline();
  });
}

function setLayoutValue(key, value, persist = false) {
  const root = layoutRoot();
  const prop = layoutProp(key);
  if (!root || !prop) return;
  root.style.setProperty(prop, `${layoutClamp(key, value)}px`);
  if (persist) saveLayout();
  if (key === "stage") fitStageCanvas();
  else if (key === "left" || key === "right") scheduleLayoutRedraw();
}

function saveLayout() {
  const root = layoutRoot();
  if (!root) return;
  const data = {};
  for (const key of Object.keys(LAYOUT_LIMITS)) {
    const value = parseFloat(root.style.getPropertyValue(layoutProp(key)));
    if (Number.isFinite(value)) data[key] = value;
  }
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(data)); } catch (_) {}
}

function initLayout() {
  const root = layoutRoot();
  if (!root) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null"); } catch (_) { saved = null; }
  if (!saved || typeof saved !== "object") return;
  for (const key of Object.keys(LAYOUT_LIMITS)) {
    const value = Number(saved[key]);
    if (Number.isFinite(value)) root.style.setProperty(layoutProp(key), `${layoutClamp(key, value)}px`);
  }
  requestAnimationFrame(fitStageCanvas);
}

function reflowLayout() {
  const root = layoutRoot();
  if (!root) return;
  let changed = false;
  for (const key of Object.keys(LAYOUT_LIMITS)) {
    const value = parseFloat(root.style.getPropertyValue(layoutProp(key)));
    if (!Number.isFinite(value)) continue;
    const next = layoutClamp(key, value);
    if (next !== Math.round(value)) {
      root.style.setProperty(layoutProp(key), `${next}px`);
      changed = true;
    }
  }
  if (changed) {
    saveLayout();
    scheduleLayoutRedraw();
  }
  fitStageCanvas();
}

function resetLayout(notify = true) {
  const root = layoutRoot();
  if (root) {
    for (const key of Object.keys(LAYOUT_LIMITS)) root.style.removeProperty(layoutProp(key));
  }
  try { localStorage.removeItem(LAYOUT_KEY); } catch (_) {}
  fitStageCanvas();
  scheduleLayoutRedraw();
  if (notify) toast("编辑器布局已恢复默认", "ok");
}

function currentLayoutValue(key) {
  const root = layoutRoot();
  const prop = layoutProp(key);
  const v = root ? parseFloat(root.style.getPropertyValue(prop)) : NaN;
  return Number.isFinite(v) ? v : LAYOUT_LIMITS[key][0];
}

function updateResizerAria(handle, key) {
  const [min, max] = LAYOUT_LIMITS[key];
  handle.setAttribute("aria-valuemin", String(min));
  handle.setAttribute("aria-valuemax", String(max));
  handle.setAttribute("aria-valuenow", String(Math.round(currentLayoutValue(key))));
}

function setupResizers() {
  document.querySelectorAll(".editor-resizer").forEach((handle) => {
    const key = handle.dataset.resize;
    if (!key || !LAYOUT_LIMITS[key]) return;
    updateResizerAria(handle, key);
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const startLeft = document.querySelector(".library-panel")?.getBoundingClientRect().width || 188;
      const startRight = document.querySelector(".inspector-panel")?.getBoundingClientRect().width || 292;
      const startStage = els.stageWrap?.getBoundingClientRect().height || 600;
      const startWave = els.wave?.getBoundingClientRect().height || 140;
      const startTimeline = document.querySelector(".timeline-body")?.getBoundingClientRect().height || 240;
      const row = key === "stage" || key === "wave" || key === "timeline";
      let moved = false;
      document.body.classList.add("editor-resizing");
      if (row) document.body.classList.add("editor-resizing-row");
      handle.classList.add("active");
      const move = (ev) => {
        let next = 0;
        if (key === "left") next = startLeft + ev.clientX - startX;
        else if (key === "right") next = startRight - (ev.clientX - startX);
        else if (key === "stage") next = startStage + ev.clientY - startY;
        else if (key === "wave") next = startWave + ev.clientY - startY;
        else if (key === "timeline") next = startTimeline - (ev.clientY - startY);
        if (!moved && Math.abs(key === "left" || key === "right" ? ev.clientX - startX : ev.clientY - startY) < 2) return;
        moved = true;
        ev.preventDefault();
        setLayoutValue(key, next);
        updateResizerAria(handle, key);
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        document.body.classList.remove("editor-resizing", "editor-resizing-row");
        handle.classList.remove("active");
        if (moved) { saveLayout(); updateResizerAria(handle, key); }
      };
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", end, { once: true });
      window.addEventListener("pointercancel", end, { once: true });
    });
    handle.addEventListener("dblclick", () => resetLayout());
    // 键盘可达：竖条用左右方向键，横条用上下方向键；Home/End 回到最小/最大。
    handle.addEventListener("keydown", (e) => {
      const [min, max] = LAYOUT_LIMITS[key];
      const step = 8;
      const vertical = key === "left" || key === "right";
      let next = null;
      if (e.key === "ArrowLeft" && vertical) next = currentLayoutValue(key) - step;
      else if (e.key === "ArrowRight" && vertical) next = currentLayoutValue(key) + step;
      else if (e.key === "ArrowUp" && !vertical) next = currentLayoutValue(key) - step;
      else if (e.key === "ArrowDown" && !vertical) next = currentLayoutValue(key) + step;
      else if (e.key === "Home") next = min;
      else if (e.key === "End") next = max;
      if (next === null) return;
      e.preventDefault();
      setLayoutValue(key, next, true);
      updateResizerAria(handle, key);
    });
  });
  window.addEventListener("resize", () => {
    clearTimeout(layoutResizeTimer);
    layoutResizeTimer = window.setTimeout(reflowLayout, 120);
  });
}

/* ---------- header / actions ---------- */

function updateActions() {
  const chart = state.chart;
  if (els.title) els.title.textContent = chart.meta.title;
  if (els.bpm) els.bpm.textContent = `${chart.meta.bpm} BPM`;
}

function bindActions() {
  $("act-undo")?.addEventListener("click", undo);
  $("act-redo")?.addEventListener("click", redo);
  $("act-save")?.addEventListener("click", () => saveAutosave(state.chart).then(() => { if (els.saveState) els.saveState.textContent = "已手动保存"; }).catch((e) => toast("保存失败：" + e.message, "error")));
  $("act-export")?.addEventListener("click", exportChart);
  $("act-import")?.addEventListener("change", (e) => importChart(e.target.files?.[0]));
  $("act-import-btn")?.addEventListener("click", () => $("act-import")?.click());
  $("act-preview")?.addEventListener("click", togglePlay);
  $("act-preview-all")?.addEventListener("click", async () => {
    if (state.playing) { state.transport?.pause(); state.playing = false; }
    setCurrentTime(0, { force: true });
    await togglePlay();
  });
  $("act-playtest")?.addEventListener("click", playtest);
  $("act-new")?.addEventListener("click", newDraft);
  $("act-rew")?.addEventListener("click", () => seekBy(-5));
  $("act-fwd")?.addEventListener("click", () => seekBy(5));
  $("act-snap")?.addEventListener("change", (e) => { state.snap = e.target.checked; });
  let zoomFrame = 0;
  $("zoom-wave")?.addEventListener("input", (e) => {
    state.pxPerSec = Number(e.target.value);
    state.timelineStaticDirty = true;
    if (zoomFrame) return;
    zoomFrame = requestAnimationFrame(() => {
      zoomFrame = 0;
      drawWaveformView();
      drawTimeline();
    });
  });
  const timelineFilter = $("timeline-filter");
  if (timelineFilter) timelineFilter.value = state.timelineFilter;
  const applyTimelineFilter = () => {
    state.timelineFilter = timelineFilter ? timelineFilter.value.trim() : "";
    state.timelineStaticDirty = true;
    renderTimelineLabels();
    drawTimeline();
  };
  timelineFilter?.addEventListener("input", () => {
    clearTimeout(state.filterTimer);
    state.filterTimer = setTimeout(applyTimelineFilter, 100);
  });
  timelineFilter?.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    timelineFilter.value = "";
    applyTimelineFilter();
    timelineFilter.blur();
  });
  $("timeline-filter-clear")?.addEventListener("click", () => {
    if (timelineFilter) timelineFilter.value = "";
    applyTimelineFilter();
    timelineFilter?.focus();
  });
  $("act-dup")?.addEventListener("click", duplicateSelected);
  $("act-del")?.addEventListener("click", deleteSelected);
  $("btn-open-audio")?.addEventListener("click", () => $("audio-file")?.click());
  $("btn-synth")?.addEventListener("click", useSynthAudio);
  $("btn-add-key")?.addEventListener("click", () => {
    const comp = getSelectedComponent();
    if (comp) addKeyframe(comp);
    else toast("先在舞台或时间轴选中一个组件。", "error");
  });
  $("audio-file")?.addEventListener("change", (e) => loadAudioFile(e.target.files?.[0]));
  window.addEventListener("keydown", (e) => {
    if (editableTarget(e.target)) return;
    const key = (e.key || "").toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (mod && key === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && key === "y") { e.preventDefault(); redo(); return; }
    if (mod && key === "d") { e.preventDefault(); duplicateSelected(); return; }
    if (mod && key === "c") { e.preventDefault(); copyComponent(); return; }
    if (mod && key === "v") { e.preventDefault(); pasteComponent(); return; }
    if (mod && key === "s") { e.preventDefault(); saveAutosave(state.chart).then(() => setStatus("已手动保存草稿")).catch((err) => toast("保存失败：" + err.message, "error")); return; }
    if (mod && key === "a") {
      e.preventDefault();
      state.multi = state.chart.components.map((c) => c.id);
      state.selection = state.multi.length ? { type: "component", id: state.multi[state.multi.length - 1] } : null;
      state.selectedKeyframe = null;
      renderInspector();
      drawStageOverlay();
      drawTimeline();
      setStatus(`已全选 ${state.multi.length} 个组件`);
      return;
    }
    if (e.altKey && !mod && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudgeSelectedComponents(
        e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
        e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0
      );
      return;
    }
    if (mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      const comp = getSelectedComponent();
      if (comp) moveLayer(comp, e.key === "ArrowUp" ? 1 : -1);
      return;
    }
    if (e.key === "Escape") { select(null); return; }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (uiControlTarget(e.target)) return;
      e.preventDefault(); deleteSelected(); return;
    }
    if (e.code === "Space") {
      // 焦点在按钮 / 复选框 / 滑块等控件上时，保留浏览器默认的激活行为，避免空格误触发播放。
      if (uiControlTarget(e.target)) return;
      e.preventDefault(); togglePlay(); return;
    }
    if (e.code === "BracketLeft" || e.code === "BracketRight") {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      nudgeSelection(e.code === "BracketLeft" ? -1 : 1, { beats: e.shiftKey ? 4 : 1 });
      return;
    }
    if (e.code === "Tab") {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      cycleSelection(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setCurrentTime(e.key === "Home" ? 0 : (Number(state.chart.meta.duration) || 16));
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      seekBy((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 5 : 1));
      return;
    }
    if (e.code === "KeyG" && !mod && !e.altKey) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault(); toggleSnap(); return;
    }
    if (e.code === "Slash" && !mod && !e.altKey) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      $("timeline-filter")?.focus();
      $("timeline-filter")?.select();
      return;
    }
    if (e.code === "KeyN" && !mod && !e.altKey) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault(); quickAddSpear(snappedPlayhead(), e.shiftKey ? "reversal" : "normal"); return;
    }
    if (e.code === "KeyK" && !mod && !e.altKey) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault();
      const comp = getSelectedComponent();
      if (comp) addKeyframe(comp);
      else toast("先选中一个组件，再按 K 添加关键帧。", "error");
      return;
    }
    if (e.code === "KeyB" && !mod && !e.altKey) {
      if (uiControlTarget(e.target)) return;
      e.preventDefault(); addComponent("beam"); return;
    }
  });
}

function undo() {
  const prev = state.history.undo(JSON.stringify(state.chart));
  if (prev == null) { toast("没有可撤销的操作。"); return; }
  state.chart = prev;
  state.selection = null;
  state.multi = [];
  state.selectedKeyframe = null;
  state.transport = null;
  state.transportSignature = "";
  state.playing = false;
  state.previewDirty = true;
  renderAll();
  scheduleSave();
}

function redo() {
  const next = state.history.redo(JSON.stringify(state.chart));
  if (next == null) { toast("没有可重做的操作。"); return; }
  state.chart = next;
  state.selection = null;
  state.multi = [];
  state.selectedKeyframe = null;
  state.transport = null;
  state.transportSignature = "";
  state.playing = false;
  state.previewDirty = true;
  renderAll();
  scheduleSave();
}

function duplicateSelected() {
  const comps = getMultiComponents();
  if (!comps.length) { toast("先选中一个组件。"); return; }
  copyComponent(comps);
  pasteComponent();
}

function copyComponent(comp = null) {
  const comps = Array.isArray(comp) ? comp : (comp ? [comp] : getMultiComponents());
  if (!comps.length) { toast("先选中一个组件。"); return; }
  state.clipboard = comps.map((c) => deepClone(c));
  toast(comps.length > 1 ? `已复制 ${comps.length} 个组件，Ctrl+V 粘贴。` : `已复制 ${comps[0].id}，Ctrl+V 粘贴。`, "ok");
}

function pasteComponent() {
  if (!state.clipboard) { toast("剪贴板里没有组件。", "error"); return; }
  const sources = Array.isArray(state.clipboard) ? state.clipboard : [state.clipboard];
  const copies = [];
  const usedIds = new Set(state.chart.components.map((c) => c.id));
  const nextId = (prefix) => {
    let n = 1;
    while (usedIds.has(`${prefix}-${n}`)) n++;
    const id = `${prefix}-${n}`;
    usedIds.add(id);
    return id;
  };
  let skipped = 0;
  for (const src of sources) {
    if (!src || src.type === "soul" || src.type === "frame") { skipped++; continue; }
    const copy = deepClone(src);
    copy.id = nextId(copy.type);
    if (copy.from) { copy.from.x += 30; copy.from.y += 30; }
    else { copy.x = (Number(copy.x) || 0) + 30; copy.y = (Number(copy.y) || 0) + 30; }
    if (Array.isArray(copy.keyframes)) copy.keyframes = copy.keyframes.map((k) => ({ ...k }));
    copies.push(copy);
  }
  if (!copies.length) {
    toast(skipped ? "灵魂和线框不能重复粘贴。" : "剪贴板里没有可粘贴的组件。", "error");
    return;
  }
  apply(() => {
    state.chart.components.push(...copies);
    state.multi = copies.map((c) => c.id);
    state.selection = { type: "component", id: copies[copies.length - 1].id };
    state.selectedKeyframe = null;
  });
  toast(`已粘贴 ${copies.length} 个组件${skipped ? `，跳过 ${skipped} 个灵魂/线框` : ""}。`, "ok");
}

function deleteSelected() {
  const multi = getMultiComponents();
  if (multi.length > 1) {
    const removable = multi.filter((c) => c.type !== "soul" && c.type !== "frame");
    if (!removable.length) { toast("灵魂和线框不能删除。", "error"); return; }
    apply(() => {
      const ids = new Set(removable.map((c) => c.id));
      state.chart.components = state.chart.components.filter((c) => !ids.has(c.id));
      state.multi = [];
      state.selection = null;
      state.selectedKeyframe = null;
    });
    toast(`已删除 ${removable.length} 个组件；Ctrl+Z 可撤销。`, "ok", { label: "撤销", onClick: undo });
    setStatus(`已删除 ${removable.length} 个组件`);
    return;
  }
  if (state.selection?.type === "event") {
    apply(() => { state.chart.events.splice(state.selection.index, 1); state.selection = null; state.multi = []; });
    toast("事件已删除；Ctrl+Z 可撤销。", "ok", { label: "撤销", onClick: undo });
    setStatus("事件已删除");
    return;
  }
  const comp = getSelectedComponent();
  if (!comp) return;
  if (state.selectedKeyframe && comp.keyframes?.includes(state.selectedKeyframe)) {
    const k = state.selectedKeyframe;
    apply(() => {
      comp.keyframes = comp.keyframes.filter((x) => x !== k);
      state.selectedKeyframe = null;
    });
    setStatus("关键帧已删除");
    return;
  }
  if (comp.type === "soul") { toast("灵魂是必需组件，不能删除。", "error"); return; }
  apply(() => {
    state.chart.components = state.chart.components.filter((c) => c !== comp);
    state.selection = null;
    state.multi = [];
    state.selectedKeyframe = null;
  });
  toast(`已删除 ${comp.id}；Ctrl+Z 可撤销。`, "ok", { label: "撤销", onClick: undo });
  setStatus(`已删除 ${comp.id}`);
}

function exportChart() {
  try {
    const errors = chartErrors(state.chart);
    if (errors.length) {
      toast("导出前校验失败：\n" + errors.slice(0, 4).join("\n"), "error");
      return;
    }
    const filename = `${state.chart.meta.id || "chart"}.json`;
    downloadJson(filename, state.chart);
    toast("已导出 " + filename, "ok");
  } catch (err) {
    toast("导出失败：" + err.message, "error");
  }
}

function adoptChart(data, label = "云端谱面") {
  const errors = chartErrors(data);
  if (errors.length) throw new Error(errors.slice(0, 5).join("\n"));
  state.chart = normalizeChart(data);
  state.selection = null;
  state.multi = [];
  state.selectedKeyframe = null;
  state.history = new History();
  state.history.push(JSON.stringify(state.chart));
  state.transport = null;
  state.transportSignature = "";
  state.audioBuffer = null;
  state.peaks = null;
  state.playing = false;
  renderAll();
  scheduleSave();
  toast(`${label}已载入。`, "ok");
}

async function saveChartToCloud() {
  const token = localStorage.getItem("zfsn_admin_token") || "";
  if (!token) { toast("请先从管理员后台登录，浏览器里没有管理员令牌。", "error"); return; }
  const errors = chartErrors(state.chart);
  if (errors.length) { toast("保存前校验失败：\n" + errors.slice(0, 4).join("\n"), "error"); return; }
  const m = state.chart.meta;
  const id = prompt("云端谱面 ID（小写字母/数字/-/_，会覆盖同 ID）", m.id);
  if (id === null) return;
  const cleanId = id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(cleanId)) { toast("谱面 ID 格式不正确。", "error"); return; }
  m.id = cleanId;
  setStatus("正在保存到云端 D1…");
  try {
    const res = await fetch("../api/admin/rhythm/charts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": token },
      body: JSON.stringify({ chart: state.chart })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setStatus(`已保存到云端：${cleanId}`);
    toast(`云端已保存：${cleanId}`, "ok");
    renderMeta();
  } catch (err) {
    toast("云端保存失败：" + err.message, "error");
    setStatus("云端保存失败，本地草稿仍在。");
  }
}

async function loadChartFromCloud() {
  setStatus("正在读取云端谱面列表…");
  try {
    const res = await fetch("../api/rhythm/charts", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const charts = data.charts || [];
    if (!charts.length) { toast("云端还没有谱面。", "error"); return; }
    const menu = charts.map((c) => `${c.id}  —  ${c.title}`).join("\n");
    const id = prompt("输入要载入的云端谱面 ID：\n\n" + menu, charts[0].id);
    if (id === null) return;
    const target = id.trim().toLowerCase();
    const item = charts.find((c) => c.id === target);
    if (!item) { toast("列表里没有这个 ID。", "error"); return; }
    const chartRes = await fetch(`../api/rhythm/chart?id=${encodeURIComponent(target)}`, { cache: "no-store" });
    const chartData = await chartRes.json().catch(() => ({}));
    if (!chartRes.ok || !chartData.ok) throw new Error(chartData.error || `HTTP ${chartRes.status}`);
    adoptChart(chartData.chart, `云端谱面 ${target} `);
  } catch (err) {
    toast("云端载入失败：" + err.message, "error");
    setStatus("云端载入失败。");
  }
}

function importChart(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result));
      const errors = chartErrors(data);
      if (errors.length) {
        toast("导入失败：\n" + errors.slice(0, 5).join("\n"), "error");
        return;
      }
      state.chart = normalizeChart(data);
      state.selection = null;
      state.multi = [];
      state.selectedKeyframe = null;
      state.history = new History();
      state.history.push(JSON.stringify(state.chart));
      state.transport = null;
      state.transportSignature = "";
      state.audioBuffer = null;
      state.peaks = null;
      state.playing = false;
      renderAll();
      scheduleSave();
      toast("谱面已导入：" + file.name, "ok");
    } catch (err) {
      toast("导入失败：" + err.message, "error");
    }
  };
  reader.readAsText(file, "utf-8");
}

function playtest() {
  try {
    const errors = chartErrors(state.chart);
    if (errors.length) { toast("试玩前校验失败：\n" + errors.slice(0, 4).join("\n"), "error"); return; }
    localStorage.setItem("zfsn_rhythm_editor_chart", JSON.stringify(state.chart));
    if (state.chart.meta.audio?.kind === "url" && state.chart.meta.audio.src === "local-audio") {
      toast("试玩页无法访问你本地的音频文件；会尝试用合成曲占位。", "error");
    }
    window.open("./play.html?chart=editor-preview", "_blank");
  } catch (err) {
    toast("试玩失败：" + err.message, "error");
  }
}

function newDraft() {
  if (!confirm("新建空白谱面？当前未导出的内容会被自动保存覆盖。")) return;
  state.chart = newChart();
  state.selection = null;
  state.multi = [];
  state.selectedKeyframe = null;
  state.history = new History();
  state.history.push(JSON.stringify(state.chart));
  state.transport = null;
  state.transportSignature = "";
  state.audioBuffer = null;
  state.peaks = null;
  state.playing = false;
  state.previewTime = 0;
  renderAll();
  scheduleSave();
  toast("已新建空白谱面。", "ok");
}

/* ---------- boot ---------- */

function renderAll() {
  state.timelineStaticDirty = true;
  updateActions();
  renderMeta();
  renderInspector();
  renderTimelineLabels();
  drawWaveformView();
  drawTimeline();
  ensurePreview(currentTime(), true);
}

async function boot() {
  bindActions();
  initLayout();
  setupResizers();
  const head = document.createElement("div");
  head.className = "wave-playhead";
  els.waveScroll.appendChild(head);
  state.renderer = new Renderer(els.stage, { width: 960, height: 600, background: "#050509" });
  const params = new URLSearchParams(location.search);
  let initial = null;
  if (params.get("demo")) {
    try {
      const r = await fetch(`./charts/${params.get("demo")}.json`, { cache: "no-store" });
      if (r.ok) initial = await r.json();
    } catch {}
  }
  if (!initial) {
    try {
      initial = await loadAutosave();
    } catch {}
  }
  if (initial && chartErrors(initial).length === 0) {
    state.chart = normalizeChart(initial);
  } else {
    state.chart = newChart();
  }
  state.history.push(JSON.stringify(state.chart));
  state.previewTime = Number(state.chart.meta.previewStart) || 0;
  renderAll();
  setStatus("就绪：拖动组件、打关键帧、播放预览。按空格播放/暂停。");

  // 先暴露编辑器并完成首屏，管理员探测放后台，避免接口慢时整页像“没启动”。
  window.zfsnEditor = {
    get chart() { return state.chart; },
    get selection() { return state.selection; },
    get errors() { return chartErrors(state.chart); },
    get time() { return currentTime(); },
    get playing() { return state.playing; },
    addComponent,
    addEvent,
    addKeyframe,
    copyComponent,
    pasteComponent,
    setTime: setCurrentTime,
    play: togglePlay,
    exportChart,
    validate: () => chartErrors(state.chart)
  };
  if (els.adminLink) els.adminLink.href = "../admin/";

  // Admin badge: the editor is a local authoring tool; the token is only needed by server write APIs.
  void (async () => {
    const token = localStorage.getItem("zfsn_admin_token") || "";
    if (!token) {
      if (els.adminState) els.adminState.textContent = "本地编辑模式（未登录管理员也可编辑草稿）";
      return;
    }
    try {
      const r = await fetch("../api/admin/check", { headers: { "X-Admin-Token": token } });
      if (els.adminState) els.adminState.textContent = r.ok ? "管理员已登录；导出后可交给站点上传接口" : "管理员令牌未通过；仍可本地编辑";
    } catch {
      if (els.adminState) els.adminState.textContent = "管理员令牌已保存；本地编辑模式";
    }
  })();
}

boot().catch((err) => {
  console.error(err);
  setStatus("编辑器启动失败：" + err.message);
  toast("编辑器启动失败：" + err.message, "error");
});
