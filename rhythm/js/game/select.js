/* 选曲页。读取 rhythm/charts/index.json，支持键盘、鼠标、滚轮和试听。 */

import { createAudioContext, getSynthTrack, MusicPlayer } from "../core/audio.js";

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
  note: $("preview-note")
};

const state = {
  charts: [],
  index: 0,
  ctx: null,
  music: null,
  previewing: false,
  previewTimer: 0,
  wheelLock: 0,
  loading: false
};

function formatTime(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function bestOf(id) {
  try {
    return localStorage.getItem(`zfsn.rhythm.best.${id}`) || "—";
  } catch (_) {
    return "—";
  }
}

function selectedChart() {
  return state.charts[state.index] || null;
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
    button.className = "song-item" + (i === state.index ? " selected" : "");
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", i === state.index ? "true" : "false");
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
    sub.textContent = `${chart.artist} · BPM ${chart.bpm} · ${formatTime(chart.duration)}`;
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
  els.best.textContent = bestOf(chart.id);
  els.desc.textContent = chart.description || "这首曲子还没有介绍。";
  els.start.disabled = false;
  els.preview.disabled = false;
}

function select(index, { scroll = true } = {}) {
  if (!state.charts.length) return;
  const next = Math.max(0, Math.min(state.charts.length - 1, index));
  if (next !== state.index) stopPreview();
  state.index = next;
  const items = [...els.list.querySelectorAll(".song-item")];
  items.forEach((item, i) => {
    const on = i === state.index;
    item.classList.toggle("selected", on);
    item.setAttribute("aria-selected", on ? "true" : "false");
    if (on && scroll) item.scrollIntoView({ block: "nearest" });
  });
  updateDetail();
}

async function ensureAudio() {
  if (!state.ctx) state.ctx = createAudioContext();
  if (state.ctx.state === "suspended") await state.ctx.resume();
  return state.ctx;
}

function stopPreview() {
  if (state.previewTimer) {
    clearTimeout(state.previewTimer);
    state.previewTimer = 0;
  }
  if (state.music) {
    state.music.stop();
    state.music = null;
  }
  state.previewing = false;
  els.preview.textContent = "试听 15 秒";
  if (state.charts.length) els.note.textContent = "原创合成曲，试听时会现场合成。";
}

async function togglePreview() {
  const chart = selectedChart();
  if (!chart) return;
  if (state.previewing) {
    stopPreview();
    return;
  }
  state.loading = true;
  els.preview.disabled = true;
  els.preview.textContent = "合成中…";
  els.note.textContent = "正在合成原创曲目…";
  try {
    const ctx = await ensureAudio();
    const buffer = getSynthTrack(ctx, { bpm: chart.bpm, duration: chart.duration });
    const start = Number.isFinite(chart.previewStart) ? chart.previewStart : Math.max(0, chart.duration * .25);
    state.music = new MusicPlayer(ctx, buffer, .6);
    state.music.play(start);
    state.previewing = true;
    els.preview.textContent = "停止试听";
    els.note.textContent = "正在试听原创合成曲。再次点击或按 P 停止。";
    state.previewTimer = setTimeout(() => {
      if (state.previewing) stopPreview();
    }, 15000);
  } catch (e) {
    console.error("[rhythm] 试听失败", e);
    stopPreview();
    els.note.textContent = "试听失败：" + (e.message || "浏览器不支持 WebAudio");
  } finally {
    state.loading = false;
    els.preview.disabled = false;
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

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    const key = e.key;
    if (key === "ArrowUp" || key === "ArrowDown") {
      e.preventDefault();
      select(state.index + (key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (key === "Enter") {
      e.preventDefault();
      startGame();
      return;
    }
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
}

async function boot() {
  bindEvents();
  try {
    const res = await fetch("/rhythm/charts/index.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.charts = Array.isArray(data.charts) ? data.charts : [];
    renderList();
    if (state.charts.length) {
      state.index = 0;
      select(0, { scroll: false });
    } else {
      updateDetail();
    }
  } catch (e) {
    console.error("[rhythm] 读取谱面列表失败", e);
    els.list.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "list-loading";
    empty.textContent = "读取谱面列表失败：" + (e.message || "网络错误");
    els.list.append(empty);
    els.note.textContent = "无法读取谱面索引。";
    els.start.disabled = true;
    els.preview.disabled = true;
  }
}

boot();
