/* 选曲页。读取 rhythm/charts/index.json，支持键盘、鼠标、滚轮和试听。 */

import { createAudioContext, getSynthTrack, MusicPlayer } from "../core/audio.js";
import { isInteractiveElement } from "./ui-helpers.js";

const $ = (id) => document.getElementById(id);
const els = {
  list: $("song-list"),
  count: $("track-count"),
  title: $("song-title"),
  artist: $("song-artist"),
  bpm: $("meta-bpm"),
  difficulty: $("meta-difficulty"),
  duration: $("meta-duration"),
  best: $("meta-best"),
  desc: $("song-desc"),
  preview: $("preview-btn"),
  start: $("start-btn"),
  note: $("preview-note"),
  audioNote: $("audio-source-note"),
  scoreList: $("score-list"),
  scoreNote: $("score-note"),
  scoreRetry: $("score-retry")
};

const state = {
  charts: [],
  index: 0,
  ctx: null,
  music: null,
  previewing: false,
  previewTimer: 0,
  previewSeq: 0,   // 试听请求序号：切歌 / 停止后旧请求回来直接丢弃，避免竞态播放旧曲
  wheelLock: 0,
  loading: false,
  audioInfo: new Map(),
  scoreSeq: 0
};

function formatTime(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function bestOf(id) {
  try {
    const raw = localStorage.getItem(`zfsn.rhythm.best.${id}`);
    if (!raw || raw === "—") return { rating: "—", score: 0, accuracy: 0 };
    if (!raw.startsWith("{")) return { rating: raw, score: 0, accuracy: 0 };
    const parsed = JSON.parse(raw);
    return {
      rating: parsed.rating || "—",
      score: Number(parsed.score) || 0,
      accuracy: Number(parsed.accuracy) || 0
    };
  } catch (_) {
    return { rating: "—", score: 0, accuracy: 0 };
  }
}

function selectedChart() {
  return state.charts[state.index] || null;
}

function previewNoteFor(chart) {
  return chart?.audio?.kind === "url"
    ? "按 P 或点击按钮试听；这首会直接播放谱面引用的上传音频。"
    : "首次试听会合成原创曲目，可能需要一两秒。";
}

function renderList() {
  els.list.replaceChildren();
  if (!state.charts.length) {
    const empty = document.createElement("div");
    empty.className = "list-loading";
    empty.textContent = "没有找到谱面。检查 rhythm/charts/index.json。";
    els.list.append(empty);
    return;
  }
  state.charts.forEach((chart, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = `song-option-${i}`;
    button.className = "song-item" + (i === state.index ? " selected" : "");
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", i === state.index ? "true" : "false");
    button.tabIndex = i === state.index ? 0 : -1;
    button.dataset.index = String(i);

    const index = document.createElement("span");
    index.className = "song-index";
    index.textContent = String(i + 1).padStart(2, "0");

    const text = document.createElement("span");
    const name = document.createElement("span");
    name.className = "song-name";
    name.textContent = chart.title;
    const sub = document.createElement("span");
    sub.className = "song-sub";
    sub.textContent = `${chart.artist} · BPM ${chart.bpm} · ${formatTime(chart.duration)}${chart.tag ? ` · ${chart.tag}` : ""}`;
    text.append(name, sub);
    button.append(index, text);
    button.addEventListener("click", () => select(i));
    els.list.append(button);
  });
  els.count.textContent = `${state.charts.length} TRACK${state.charts.length > 1 ? "S" : ""}`;
}

function updateDetail() {
  const chart = selectedChart();
  if (!chart) {
    els.title.textContent = "无谱面";
    els.artist.textContent = "—";
    els.desc.textContent = "请先在 rhythm/charts/index.json 中登记曲目。";
    els.start.disabled = true;
    els.preview.disabled = true;
    return;
  }
  els.title.textContent = chart.title;
  els.artist.textContent = chart.artist;
  els.bpm.textContent = String(chart.bpm);
  els.difficulty.textContent = `Lv.${chart.difficulty}`;
  els.duration.textContent = formatTime(chart.duration);
  const best = bestOf(chart.id);
  els.best.textContent = best.rating === "—"
    ? "—"
    : `${best.rating}${best.score ? ` · ${best.score}` : ""}`;
  els.desc.textContent = (chart.description || "这首曲子还没有介绍。")
    + (chart.license ? `（${chart.license}）` : "");
  if (els.note) els.note.textContent = previewNoteFor(chart);
  if (els.audioNote) {
    els.audioNote.textContent = chart.audio?.kind === "url"
      ? "上传原曲 / WebAudio"
      : "原创合成曲 / WebAudio";
  }
  els.start.disabled = false;
  els.preview.disabled = false;
  refreshScores(chart);
}

async function refreshScores(chart) {
  if (!els.scoreList) return;
  const seq = ++state.scoreSeq;
  els.scoreList.innerHTML = '<li class="score-empty">正在读取排行榜…</li>';
  if (els.scoreNote) els.scoreNote.textContent = "…";
  if (els.scoreRetry) els.scoreRetry.hidden = true;
  try {
    const res = await fetch(`/api/rhythm/scores?chart=${encodeURIComponent(chart.id)}&limit=5`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (seq !== state.scoreSeq) return;
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const scores = Array.isArray(data.scores) ? data.scores : [];
    if (!scores.length) {
      els.scoreList.innerHTML = '<li class="score-empty">还没有成绩，来打第一首。</li>';
      if (els.scoreNote) els.scoreNote.textContent = "暂无记录";
      return;
    }
    els.scoreList.replaceChildren();
    scores.forEach((s, i) => {
      const li = document.createElement("li");
      const rank = document.createElement("span"); rank.className = "rank"; rank.textContent = String(i + 1);
      const who = document.createElement("span"); who.className = "who"; who.textContent = s.name || "匿名护盾手";
      const grade = document.createElement("span"); grade.className = "grade"; grade.textContent = s.rating || "—";
      const acc = document.createElement("span");
      acc.className = "acc";
      acc.title = "ACC 准确率";
      acc.textContent = Number.isFinite(Number(s.accuracy)) && s.accuracy !== null && s.accuracy !== undefined
        ? `${Math.round(Number(s.accuracy) * 100)}%`
        : "—";
      const pts = document.createElement("span"); pts.className = "pts"; pts.textContent = String(s.score ?? 0);
      li.append(rank, who, acc, grade, pts);
      els.scoreList.append(li);
    });
    if (els.scoreNote) els.scoreNote.textContent = `${scores.length} 条`;
  } catch (err) {
    if (seq !== state.scoreSeq) return;
    console.warn("[rhythm] 排行榜不可用", err);
    els.scoreList.innerHTML = '<li class="score-empty">排行榜暂时读不到，可点下方重试。</li>';
    if (els.scoreNote) els.scoreNote.textContent = "离线";
    if (els.scoreRetry) els.scoreRetry.hidden = false;
  }
}

function select(index, { scroll = true, focus = false } = {}) {
  if (!state.charts.length) return;
  const next = Math.max(0, Math.min(state.charts.length - 1, index));
  if (next !== state.index) stopPreview();
  state.index = next;
  const items = [...els.list.querySelectorAll(".song-item")];
  items.forEach((item, i) => {
    const on = i === state.index;
    item.classList.toggle("selected", on);
    item.setAttribute("aria-selected", on ? "true" : "false");
    item.tabIndex = on ? 0 : -1;
    if (on) {
      els.list.setAttribute("aria-activedescendant", item.id);
      if (scroll) item.scrollIntoView({ block: "nearest" });
      if (focus) item.focus();
    }
  });
  updateDetail();
}

async function ensureAudio() {
  if (!state.ctx) state.ctx = createAudioContext();
  if (state.ctx.state === "suspended") await state.ctx.resume();
  return state.ctx;
}

async function chartAudioInfo(chart) {
  if (state.audioInfo.has(chart.id)) return state.audioInfo.get(chart.id);
  let audio = chart.audio || null;
  if (!audio && chart.file) {
    try {
      const res = await fetch(`/rhythm/charts/${encodeURIComponent(chart.file)}`, { cache: "no-store" });
      if (res.ok) {
        const raw = await res.json();
        audio = raw?.meta?.audio || null;
      }
    } catch (_) { /* 索引里没写音频时回退到合成曲 */ }
  }
  state.audioInfo.set(chart.id, audio);
  return audio;
}

async function previewBuffer(ctx, chart) {
  const audio = await chartAudioInfo(chart);
  if (audio?.kind === "url" && audio.src) {
    const res = await fetch(audio.src, { cache: "force-cache" });
    if (!res.ok) throw new Error(`音频读取失败：HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    return { buffer: await ctx.decodeAudioData(bytes), custom: true };
  }
  return {
    buffer: getSynthTrack(ctx, { bpm: chart.bpm, duration: chart.duration, style: audio?.style }),
    custom: false
  };
}

function stopPreview() {
  state.previewSeq++; // 作废在途的试听请求，防止旧曲回来接着播
  if (state.previewTimer) {
    clearTimeout(state.previewTimer);
    state.previewTimer = 0;
  }
  if (state.music) {
    state.music.stop();
    state.music = null;
  }
  state.loading = false;
  state.previewing = false;
  // 切歌 / 停止时作废在途请求后，必须同步恢复按钮，避免 finally 跳过导致按钮永久禁用。
  els.preview.disabled = false;
  els.preview.textContent = "试听 15 秒";
  if (state.charts.length) els.note.textContent = previewNoteFor(selectedChart());
}

async function togglePreview() {
  const chart = selectedChart();
  if (!chart) return;
  if (state.previewing) {
    stopPreview();
    return;
  }
  const seq = ++state.previewSeq;
  state.loading = true;
  els.preview.disabled = true;
  els.preview.textContent = "载入中…";
  els.note.textContent = "正在载入音频…";
  try {
    const ctx = await ensureAudio();
    const loaded = await previewBuffer(ctx, chart);
    // 等待期间已切歌 / 停止：丢弃本次结果，不覆盖当前状态。
    if (seq !== state.previewSeq) return;
    const start = Number.isFinite(chart.previewStart) ? chart.previewStart : Math.max(0, chart.duration * .25);
    state.music = new MusicPlayer(ctx, loaded.buffer, .6);
    state.music.play(start);
    state.previewing = true;
    els.preview.textContent = "停止试听";
    els.note.textContent = loaded.custom
      ? "正在试听谱面引用的上传音频。再次点击或按 P 停止。"
      : "正在试听原创合成曲。再次点击或按 P 停止。";
    state.previewTimer = setTimeout(() => {
      if (state.previewing) stopPreview();
    }, 15000);
  } catch (e) {
    if (seq !== state.previewSeq) return;
    console.error("[rhythm] 试听失败", e);
    stopPreview();
    els.note.textContent = "试听失败：" + (e.message || "浏览器不支持 WebAudio");
  } finally {
    if (seq === state.previewSeq) {
      state.loading = false;
      els.preview.disabled = false;
    }
  }
}

function startGame() {
  const chart = selectedChart();
  if (!chart) return;
  stopPreview();
  location.href = `/rhythm/play.html?chart=${encodeURIComponent(chart.id)}`;
}

function bindEvents() {
  els.preview.addEventListener("click", togglePreview);
  els.start.addEventListener("click", startGame);
  if (els.scoreRetry) els.scoreRetry.addEventListener("click", () => {
    const chart = selectedChart();
    if (chart) refreshScores(chart);
  });

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    // 原生控件（按钮 / 链接 / 输入框等）聚焦时让其默认行为优先，不劫持快捷键。
    // 注意：歌曲列表容器与歌曲项本身带 tabindex / 是 button，但属于列表导航区域，
    // 方向键、Enter、P、Esc 仍要生效，不能按交互控件一刀切忽略。
    const inOption = typeof e.target.closest === "function" && e.target.closest(".song-item");
    const inList = typeof e.target.closest === "function" && !!e.target.closest("#song-list");
    const interactive = isInteractiveElement(e.target) && !inList;
    const key = e.key;
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (interactive) return;
      e.preventDefault();
      select(state.index + (key === "ArrowDown" ? 1 : -1), { focus: true });
      return;
    }
    if (key === "Enter") {
      // 聚焦在其它按钮 / 链接上时走原生点击；聚焦歌曲列表 / 歌曲项则直接开局。
      if (isInteractiveElement(e.target) && !inList) return;
      e.preventDefault();
      startGame();
      return;
    }
    if (interactive) return;
    if (key === "Escape") {
      e.preventDefault();
      stopPreview();
      location.href = "/";
      return;
    }
    if (key === "p" || key === "P") {
      e.preventDefault();
      togglePreview();
    }
  });

  els.list.addEventListener("wheel", (e) => {
    if (!state.charts.length) return;
    e.preventDefault();
    const now = performance.now();
    if (now < state.wheelLock) return;
    state.wheelLock = now + 80;
    select(state.index + (e.deltaY > 0 ? 1 : -1));
  }, { passive: false });

  window.addEventListener("pagehide", stopPreview);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPreview();
  });
}

async function boot() {
  bindEvents();
  let charts = [];
  try {
    const res = await fetch("/rhythm/charts/index.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    charts = Array.isArray(data.charts) ? data.charts.slice() : [];
  } catch (e) {
    console.warn("[rhythm] 静态谱面索引不可用", e);
  }
  try {
    const res = await fetch("/api/rhythm/charts", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      const known = new Set(charts.map((c) => c.id));
      for (const c of data.charts || []) {
        if (c?.id && !known.has(c.id)) charts.push(c);
      }
    }
  } catch (e) {
    console.warn("[rhythm] 云端谱面列表不可用", e);
  }
  state.charts = charts;
  try {
    if (!state.charts.length) throw new Error("没有可用谱面");
    renderList();
    state.index = 0;
    select(0, { scroll: false });
  } catch (e) {
    console.error("[rhythm] 读取谱面列表失败", e);
    els.list.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "list-loading";
    empty.textContent = "曲目列表暂时读不到，请稍后刷新。";
    els.list.append(empty);
    els.note.textContent = "谱面索引不可用，详情见控制台。";
    els.start.disabled = true;
    els.preview.disabled = true;
  }
}

boot();
