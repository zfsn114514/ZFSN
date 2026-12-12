/* 游戏页控制器：谱面加载、输入、音频时钟、暂停/结算。 */

import { assertPlayable, DIRECTION_ANGLES, RhythmEngine } from "../core/engine.js";
import { Renderer } from "../core/renderer.js";
import { createAudioContext, getSynthTrack, MusicPlayer, SynthSfx } from "../core/audio.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CHART_ID = params.get("chart") || "first-beat";
const EDITOR_PREVIEW = CHART_ID === "editor-preview";
const SILENT = params.has("silent");
const SETTINGS_KEY = "zfsn.rhythm.settings";

const els = {
  canvas: $("stage"),
  title: $("play-title"),
  meta: $("play-meta"),
  hpBar: $("hp-bar"),
  hpText: $("hp-text"),
  score: $("score"),
  combo: $("combo"),
  pauseBtn: $("pause-btn"),
  hint: $("game-hint"),
  startOverlay: $("start-overlay"),
  startTitle: $("start-title"),
  startDesc: $("start-desc"),
  startNote: $("start-note"),
  begin: $("begin-btn"),
  pauseOverlay: $("pause-overlay"),
  resume: $("resume-btn"),
  restart: $("restart-btn"),
  resultOverlay: $("result-overlay"),
  resultRating: $("result-rating"),
  resultTitle: $("result-title"),
  resultBlocks: $("result-blocks"),
  resultHits: $("result-hits"),
  resultCombo: $("result-combo"),
  resultScore: $("result-score"),
  resultJudges: $("result-judges"),
  retry: $("retry-btn"),
  uploadScore: $("upload-score"),
  uploadNote: $("upload-note"),
  errorOverlay: $("error-overlay"),
  errorText: $("error-text"),
  volume: $("volume"),
  volumeOut: $("volume-out"),
  calibration: $("calibration"),
  calibrationOut: $("calibration-out"),
  shieldWidth: $("shield-width"),
  freeRotate: $("free-rotate"),
  touch: $("touch-controls")
};

function loadSettings() {
  const defaults = { volume: .7, calibration: 0, shieldWidth: 90, free: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch (_) {
    return defaults;
  }
}

const settings = loadSettings();

let chart = null;
let engine = null;
let renderer = null;
let audioCtx = null;
let music = null;
let sfx = null;
let raf = 0;
let started = false;
let paused = false;
let finished = false;
let silentTime = 0;
let lastFrame = 0;
let pointerAngle = null;
let touchDir = null;
let currentDir = "up";
let hintTimer = 0;
let lastResult = null;
const urlSfxCache = new Map();

async function preloadUrlSfx() {
  if (!audioCtx) return;
  const urls = [...new Set((chart.events || [])
    .filter((e) => e.type === "sound" && e.src)
    .map((e) => e.src))];
  await Promise.allSettled(urls.map(async (src) => {
    if (urlSfxCache.has(src)) return;
    const res = await fetch(src, { cache: "force-cache" });
    if (!res.ok) throw new Error(`音效读取失败：HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    urlSfxCache.set(src, await audioCtx.decodeAudioData(bytes));
  }));
}

function playUrlSfx(src, volume = .8) {
  if (!audioCtx) return;
  const play = (buffer) => {
    const node = audioCtx.createBufferSource();
    const gain = audioCtx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, volume)) * Math.max(0, Math.min(1, settings.volume));
    node.buffer = buffer;
    node.connect(gain).connect(audioCtx.destination);
    node.start();
  };
  const cached = urlSfxCache.get(src);
  if (cached) { play(cached); return; }
  fetch(src, { cache: "force-cache" })
    .then((res) => res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`)))
    .then((bytes) => audioCtx.decodeAudioData(bytes))
    .then((buffer) => {
      urlSfxCache.set(src, buffer);
      play(buffer);
    })
    .catch(() => {});
}

const pressedDirs = [];
const pressedKeys = new Set();
const DIR_KEYS = {
  ArrowUp: "up", KeyW: "up",
  ArrowDown: "down", KeyS: "down",
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right"
};
const DIR_ANGLE = DIRECTION_ANGLES;

function formatError(e) {
  if (e?.errors?.length) return e.errors.map((x) => `${x.path}\n  ${x.message}`).join("\n");
  return e?.message || String(e);
}

function showError(message) {
  els.startOverlay.hidden = true;
  els.pauseOverlay.hidden = true;
  els.resultOverlay.hidden = true;
  els.errorOverlay.hidden = false;
  els.errorText.textContent = message;
  if (els.pauseBtn) els.pauseBtn.disabled = true;
  document.title = "谱面错误 · 节拍护盾";
}

function setDir(dir) {
  const i = pressedDirs.indexOf(dir);
  if (i >= 0) pressedDirs.splice(i, 1);
  pressedDirs.push(dir);
  currentDir = dir;
  if (settings.free) pointerAngle = DIR_ANGLE[dir];
}

function clearDir(dir) {
  const i = pressedDirs.indexOf(dir);
  if (i >= 0) pressedDirs.splice(i, 1);
  if (touchDir === dir) touchDir = null;
}

function activeDir() {
  return touchDir || currentDir || "up";
}

function inputState() {
  const left = pressedKeys.has("ArrowLeft") || pressedKeys.has("KeyA");
  const right = pressedKeys.has("ArrowRight") || pressedKeys.has("KeyD");
  return {
    dir: activeDir(),
    free: !!settings.free,
    pointerAngle: settings.free ? pointerAngle : null,
    turn: settings.free ? (right ? 1 : 0) - (left ? 1 : 0) : 0
  };
}

function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* private mode */ }
}

function applyVolumes() {
  if (music) music.setVolume(settings.volume * .62);
  if (sfx) sfx.setVolume(settings.volume * .78);
}

function applySettingsToControls() {
  els.volume.value = String(settings.volume);
  els.volumeOut.textContent = `${Math.round(settings.volume * 100)}%`;
  els.calibration.value = String(settings.calibration);
  els.calibrationOut.textContent = `${settings.calibration} ms`;
  els.shieldWidth.value = String(settings.shieldWidth);
  els.freeRotate.checked = !!settings.free;
  if (engine) {
    engine.shield.width = settings.shieldWidth * Math.PI / 180;
  }
}

function updateHud() {
  if (!engine) return;
  const h = engine.hud();
  const ratio = Math.max(0, Math.min(1, h.hp / h.maxHp));
  els.hpBar.style.width = `${ratio * 100}%`;
  els.hpBar.style.background = ratio <= .25 ? "var(--red)" : "var(--green)";
  els.hpText.textContent = `${h.hp}/${h.maxHp}`;
  els.score.textContent = String(h.score);
  els.combo.textContent = String(h.combo);
}

function currentChartTime() {
  if (SILENT || !music) return silentTime;
  const offset = Number(chart?.meta?.offset) || 0;
  return Math.max(0, music.time - offset - settings.calibration / 1000);
}

function handleEvents(events) {
  for (const e of events) {
    if (e.type === "block") {
      if (sfx) sfx.ding(e.grade);
    } else if (e.type === "hit") {
      if (sfx) sfx.hit();
    } else if (e.type === "reversal") {
      if (sfx) sfx.reversal(e.phase);
    } else if (e.type === "text") {
      if (sfx && e.phase === "char") sfx.text();
    } else if (e.type === "fx-sound") {
      if (sfx) sfx.fx(e.id);
    } else if (e.type === "fx-url") {
      playUrlSfx(e.src, e.volume ?? .8);
    } else if (e.type === "beam") {
      if (sfx) {
        if (e.phase === "warning") sfx.warn();
        else if (e.phase === "charge") sfx.charge();
        else if (e.phase === "fire") sfx.beam();
        else if (e.phase === "enter") sfx.ui();
      }
    } else if (e.type === "beam-block") {
      if (sfx) sfx.ding("perfect");
    } else if (e.type === "clear") {
      if (!finished) finishRun(e.result, true);
    } else if (e.type === "fail") {
      if (!finished) finishRun(e.result, false);
    }
  }
}

function loop(now) {
  if (!started) return;
  const dt = Math.min(.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;

  if (!paused && !finished) {
    if (SILENT || !music) silentTime += dt;
    // 音频缓冲可能比谱面 duration 短几毫秒；音乐结束后只依赖 music.time 会永远差最后一步，
    // 表现为音乐停了、画面也停了，但结算页不出现。这里以“音频确实结束”为准补上最后一段。
    const audioEnded = !SILENT && music && !music.playing &&
      music.time >= music.duration - .01;
    const chartTime = currentChartTime();
    const chartDuration = Number(chart.meta.duration) || 0;
    const remaining = Math.max(0, chartDuration - chartTime);
    const t = audioEnded && remaining <= .5
      ? Math.max(chartTime, chartDuration)
      : Math.max(0, chartTime);
    engine.advanceTo(t, inputState());
    if (audioEnded && engine.status === "playing") {
      engine.finish(engine.soul.hp > 0);
    }
    handleEvents(engine.drainEvents());
    if (engine.status !== "playing" && !finished) {
      finishRun(engine.result, engine.status === "cleared");
    }
    updateHud();
  }

  renderer.draw(engine);
  if (!finished) raf = requestAnimationFrame(loop);
}

function beginRun() {
  cancelAnimationFrame(raf);
  started = true;
  paused = false;
  finished = false;
  lastResult = null;
  silentTime = 0;
  pointerAngle = null;
  pressedDirs.length = 0;
  touchDir = null;
  currentDir = "up";
  engine = new RhythmEngine(chart);
  engine.shield.width = settings.shieldWidth * Math.PI / 180;
  engine.setInput(inputState());
  els.startOverlay.hidden = true;
  els.pauseOverlay.hidden = true;
  els.resultOverlay.hidden = true;
  els.errorOverlay.hidden = true;
  if (els.pauseBtn) {
    els.pauseBtn.disabled = false;
    els.pauseBtn.textContent = "Ⅱ";
    els.pauseBtn.setAttribute("aria-label", "暂停");
    els.pauseBtn.title = "暂停";
  }
  els.hint.hidden = false;
  els.hint.classList.remove("hidden");
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => els.hint.classList.add("hidden"), 3600);

  if (music) {
    music.stop();
    music.play(Number(chart.meta.offset) || 0);
    applyVolumes();
  } else {
    silentTime = 0;
  }
  if (sfx) sfx.start();
  updateHud();
  renderer.draw(engine);
  lastFrame = performance.now();
  raf = requestAnimationFrame(loop);
}

async function loadChartAudio(ctx) {
  const audio = chart?.meta?.audio;
  if (audio?.kind === "url" && audio.src && audio.src !== "local-audio") {
    const res = await fetch(audio.src, { cache: "no-store" });
    if (!res.ok) throw new Error(`音频读取失败：HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    return await ctx.decodeAudioData(bytes);
  }
  return getSynthTrack(ctx, {
    bpm: chart.meta.bpm,
    duration: chart.meta.duration
  });
}

async function startWithAudio() {
  els.begin.disabled = true;
  els.begin.textContent = chart.meta.audio?.kind === "url" ? "载入音频…" : "合成曲目…";
  els.startNote.textContent = chart.meta.audio?.kind === "url"
    ? "正在载入原曲音频…"
    : "正在用 WebAudio 合成原创曲目…";
  try {
    if (!SILENT) {
      await new Promise(requestAnimationFrame);
      if (!audioCtx) audioCtx = createAudioContext();
      if (audioCtx.state === "suspended") await audioCtx.resume();
      let buffer;
      try {
        buffer = await loadChartAudio(audioCtx);
      } catch (err) {
        if (chart.meta.audio?.kind === "url") {
          console.warn("[rhythm] 自定义音频不可用，回退到合成曲", err);
          buffer = getSynthTrack(audioCtx, { bpm: chart.meta.bpm, duration: chart.meta.duration });
          els.startNote.textContent = "自定义音频不可用，已回退到内置合成曲。";
        } else {
          throw err;
        }
      }
      music = new MusicPlayer(audioCtx, buffer, settings.volume * .62);
      sfx = new SynthSfx(audioCtx, settings.volume * .78);
      await preloadUrlSfx().catch((err) => console.warn("[rhythm] 自定义音效预加载失败", err));
    }
    beginRun();
  } catch (e) {
    console.error("[rhythm] 启动音频失败", e);
    els.begin.disabled = false;
    els.begin.textContent = "重新尝试";
    els.startNote.textContent = "音频启动失败：" + (e.message || "浏览器不支持 WebAudio");
  }
}

function pauseGame() {
  if (!started || paused || finished) return;
  paused = true;
  if (music) music.pause();
  els.pauseOverlay.hidden = false;
  if (els.pauseBtn) {
    els.pauseBtn.textContent = "▶";
    els.pauseBtn.setAttribute("aria-label", "继续");
    els.pauseBtn.title = "继续";
  }
  document.title = "已暂停 · 节拍护盾";
}

async function resumeGame() {
  if (!paused || finished) return;
  if (audioCtx?.state === "suspended") await audioCtx.resume();
  if (music) music.resume();
  paused = false;
  els.pauseOverlay.hidden = true;
  lastFrame = performance.now();
  if (els.pauseBtn) {
    els.pauseBtn.textContent = "Ⅱ";
    els.pauseBtn.setAttribute("aria-label", "暂停");
    els.pauseBtn.title = "暂停";
  }
  document.title = "战斗 · 节拍护盾";
}

function stopAudio() {
  if (music) music.stop();
}

async function uploadScore() {
  if (!lastResult?.cleared || !lastResult.result) return;
  const r = lastResult.result;
  let name = "匿名护盾手";
  try { name = localStorage.getItem("zfsn.rhythm.player") || name; } catch (_) {}
  name = prompt("排行榜显示名（最多 24 字）", name);
  if (name === null) return;
  name = name.trim().slice(0, 24) || "匿名护盾手";
  try { localStorage.setItem("zfsn.rhythm.player", name); } catch (_) {}
  if (els.uploadScore) els.uploadScore.disabled = true;
  if (els.uploadNote) els.uploadNote.textContent = "正在上传成绩…";
  try {
    const res = await fetch("/api/rhythm/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chart: chart.meta.id,
        name,
        rating: r.rating,
        score: r.score,
        blocks: r.blocks,
        hits: r.hits,
        maxCombo: r.maxCombo,
        duration: Number(chart.meta.duration) || 0
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (els.uploadNote) els.uploadNote.textContent = `已上传到排行榜：${name}`;
  } catch (err) {
    if (els.uploadNote) els.uploadNote.textContent = "上传失败：" + err.message;
  } finally {
    if (els.uploadScore) els.uploadScore.disabled = false;
  }
}

function finishRun(result, cleared) {
  if (finished) return;
  finished = true;
  lastResult = { result, cleared };
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  stopAudio();
  paused = false;
  els.pauseOverlay.hidden = true;
  if (els.pauseBtn) els.pauseBtn.disabled = true;
  els.hint.classList.add("hidden");
  updateHud();
  renderer.draw(engine);

  const rating = result?.rating || (cleared ? "C" : "F");
  els.resultRating.textContent = rating;
  els.resultRating.style.color = rating === "F" ? "var(--red)" : "var(--green)";
  els.resultTitle.textContent = cleared ? "护盾守住了" : "心形熄灭了";
  els.resultBlocks.textContent = String(result?.blocks ?? engine.stats.blocks);
  els.resultHits.textContent = String(result?.hits ?? engine.stats.hits);
  els.resultCombo.textContent = String(result?.maxCombo ?? engine.stats.maxCombo);
  els.resultScore.textContent = String(result?.score ?? engine.stats.score);
  const grades = result?.grades || engine.stats.grades;
  if (els.resultJudges) {
    els.resultJudges.textContent =
      `PERFECT ${grades.perfect} · GREAT ${grades.great} · GOOD ${grades.good} · BAD ${grades.bad}`;
  }
  els.resultOverlay.hidden = false;
  if (els.uploadScore) els.uploadScore.hidden = !cleared || EDITOR_PREVIEW || SILENT;
  if (els.uploadNote) els.uploadNote.textContent = "";

  if (cleared) {
    const ranks = { S: 4, A: 3, B: 2, C: 1, F: 0 };
    const key = `zfsn.rhythm.best.${chart.meta.id}`;
    let old = "—";
    try { old = localStorage.getItem(key) || "—"; } catch (_) { /* ignore */ }
    if ((ranks[rating] || 0) > (ranks[old] || 0)) {
      try { localStorage.setItem(key, rating); } catch (_) { /* ignore */ }
    }
  }
  if (sfx) {
    if (cleared) sfx.clear();
    else sfx.fail();
  }
  document.title = `${rating} · 节拍护盾`;
}

function restart() {
  if (!chart) return;
  if (audioCtx?.state === "suspended") audioCtx.resume();
  beginRun();
}

async function loadChart() {
  if (EDITOR_PREVIEW) {
    const raw = localStorage.getItem("zfsn_rhythm_editor_chart");
    if (!raw) throw new Error("浏览器里没有找到编辑器试玩谱面。请回到编辑器点「试玩」。");
    return JSON.parse(raw);
  }
  try {
    const res = await fetch("/rhythm/charts/index.json", { cache: "no-store" });
    if (res.ok) {
      const index = await res.json();
      const item = (index.charts || []).find((x) => x.id === CHART_ID);
      if (item?.file) {
        const chartRes = await fetch(`/rhythm/charts/${encodeURIComponent(item.file)}`, { cache: "no-store" });
        if (!chartRes.ok) throw new Error(`读取谱面失败：HTTP ${chartRes.status}`);
        return await chartRes.json();
      }
    }
  } catch (err) {
    // 静态索引暂时不可用时，继续尝试云端谱面；两者都失败再抛原始错误。
    console.warn("[rhythm] 静态谱面索引不可用", err);
  }
  const cloudRes = await fetch(`/api/rhythm/chart?id=${encodeURIComponent(CHART_ID)}`, { cache: "no-store" });
  if (cloudRes.ok) {
    const data = await cloudRes.json().catch(() => ({}));
    if (data.chart) return data.chart;
  }
  throw new Error(`静态索引和云端都没有找到谱面 "${CHART_ID}"`);
}

async function boot() {
  applySettingsToControls();
  try {
    chart = assertPlayable(await loadChart());
    renderer = new Renderer(els.canvas, chart.stage);
    engine = new RhythmEngine(chart);
    engine.shield.width = settings.shieldWidth * Math.PI / 180;
    renderer.draw(engine);
    els.title.textContent = chart.meta.title;
    els.meta.textContent = `${chart.meta.artist} · BPM ${chart.meta.bpm} · Lv.${chart.meta.difficulty}`;
    els.startTitle.textContent = chart.meta.title;
    els.startDesc.textContent = chart.meta.description || "绿色心形固定在战斗框中央，把护盾转向矛来的方向。";
    const localEditorAudio = chart.meta.audio?.kind === "url" && chart.meta.audio.src === "local-audio";
    els.startNote.textContent = localEditorAudio
      ? "这是编辑器的本地音频引用，浏览器无法把它一起分享；当前会用内置合成曲占位。正式发布前请上传音频并替换 src。"
      : (chart.meta.audio?.kind === "url"
        ? "自定义音乐加载后会与谱面时钟同步。按方向键 / WASD 举盾，空格暂停。"
        : "首次会合成一段原创芯片曲，需要一两秒。按方向键 / WASD 举盾，空格暂停。");
    els.begin.textContent = SILENT ? "静音开始" : (chart.meta.audio?.kind === "url" ? "载入音频并开始" : "合成并开始");
    els.begin.disabled = false;
    document.title = `${chart.meta.title} · 节拍护盾`;

    window.zfsnRhythm = {
      chart,
      get engine() { return engine; },
      renderer,
      get state() {
        return { started, paused, finished, chartTime: currentChartTime(), hud: engine?.hud() || null };
      }
    };
  } catch (e) {
    console.error("[rhythm] 谱面加载失败", e);
    showError(formatError(e));
  }
}

function bindEvents() {
  els.begin.addEventListener("click", startWithAudio);
  els.pauseBtn?.addEventListener("click", () => {
    if (paused) resumeGame();
    else pauseGame();
  });
  els.resume.addEventListener("click", resumeGame);
  els.restart.addEventListener("click", () => {
    els.pauseOverlay.hidden = true;
    restart();
  });
  els.retry.addEventListener("click", restart);
  els.uploadScore?.addEventListener("click", uploadScore);

  els.volume.addEventListener("input", () => {
    settings.volume = Number(els.volume.value);
    els.volumeOut.textContent = `${Math.round(settings.volume * 100)}%`;
    applyVolumes();
    saveSettings();
  });
  els.calibration.addEventListener("input", () => {
    settings.calibration = Number(els.calibration.value);
    els.calibrationOut.textContent = `${settings.calibration} ms`;
    saveSettings();
  });
  els.shieldWidth.addEventListener("change", () => {
    settings.shieldWidth = Number(els.shieldWidth.value);
    if (engine) engine.shield.width = settings.shieldWidth * Math.PI / 180;
    saveSettings();
  });
  els.freeRotate.addEventListener("change", () => {
    settings.free = !!els.freeRotate.checked;
    if (!settings.free) pointerAngle = null;
    saveSettings();
  });

  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    if (e.code === "Space" || e.code === "Escape") {
      if (!started || finished) return;
      e.preventDefault();
      if (paused) resumeGame();
      else pauseGame();
      return;
    }
    if (e.code === "KeyT") {
      if (!started || paused || finished || !engine) return;
      e.preventDefault();
      engine.skipText();
      return;
    }
    const dir = DIR_KEYS[e.code];
    if (!dir || !started || paused || finished) return;
    e.preventDefault();
    pressedKeys.add(e.code);
    if (!e.repeat) {
      if (!settings.free) setDir(dir);
      else if (dir === "left" || dir === "right") { /* 自由模式用 A/D 连续转，不吸附 */ }
      else setDir(dir);
    }
  }, { passive: false });

  window.addEventListener("keyup", (e) => {
    const dir = DIR_KEYS[e.code];
    if (!dir) return;
    pressedKeys.delete(e.code);
    if (!settings.free && !e.repeat) {
      // 只在没有同方向按键时清除，避免 W + ↑ 互相打断。
      const still = [...pressedKeys].some((code) => DIR_KEYS[code] === dir);
      if (!still && activeDir() === dir) clearDir(dir);
    }
  });

  els.canvas.addEventListener("pointermove", (e) => {
    if (!settings.free || !started || paused || finished || !engine) return;
    const rect = els.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * chart.stage.width / rect.width;
    const y = (e.clientY - rect.top) * chart.stage.height / rect.height;
    pointerAngle = Math.atan2(y - engine.soul.y, x - engine.soul.x);
  }, { passive: true });

  for (const button of els.touch.querySelectorAll("[data-dir]")) {
    const dir = button.dataset.dir;
    const up = (e) => {
      e.preventDefault();
      touchDir = dir;
      setDir(dir);
      button.classList.add("active");
      if (settings.free) pointerAngle = DIR_ANGLE[dir];
    };
    const down = () => {
      button.classList.remove("active");
      if (touchDir === dir) touchDir = null;
    };
    button.addEventListener("pointerdown", up);
    button.addEventListener("pointerup", down);
    button.addEventListener("pointercancel", down);
    button.addEventListener("pointerleave", down);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseGame();
  });
  window.addEventListener("blur", pauseGame);
  window.addEventListener("resize", () => {
    if (renderer) {
      renderer.resize();
      if (engine) renderer.draw(engine);
    }
  });
  window.addEventListener("pagehide", () => {
    cancelAnimationFrame(raf);
    stopAudio();
  });
}

bindEvents();
boot();
