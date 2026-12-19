/* 游戏页控制器：谱面加载、输入、音频时钟、暂停/结算。 */

import { assertPlayable, DIRECTION_ANGLES, nearestDirection, RhythmEngine } from "../core/engine.js";
import { Renderer } from "../core/renderer.js";
import { createAudioContext, getSynthTrack, MusicPlayer, SynthSfx } from "../core/audio.js";
import { isInteractiveElement, getFocusable, trapTabKey, createHudCache } from "./ui-helpers.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CHART_ID = params.get("chart") || "first-beat";
const EDITOR_PREVIEW = CHART_ID === "editor-preview";
const SILENT = params.has("silent");
const SETTINGS_KEY = "zfsn.rhythm.settings";

const els = {
  canvas: $("stage"),
  stageFrame: $("stage-frame"),
  title: $("play-title"),
  meta: $("play-meta"),
  hpBar: $("hp-bar"),
  hpText: $("hp-text"),
  score: $("score"),
  combo: $("combo"),
  accuracy: $("accuracy"),
  pauseBtn: $("pause-btn"),
  fullscreen: $("fullscreen-btn"),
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
  resultAccuracy: $("result-accuracy"),
  resultParries: $("result-parries"),
  resultJudges: $("result-judges"),
  retry: $("retry-btn"),
  uploadScore: $("upload-score"),
  share: $("share-btn"),
  uploadNote: $("upload-note"),
  errorOverlay: $("error-overlay"),
  errorText: $("error-text"),
  volume: $("volume"),
  volumeOut: $("volume-out"),
  calibration: $("calibration"),
  calibrationOut: $("calibration-out"),
  shieldWidth: $("shield-width"),
  freeRotate: $("free-rotate"),
  parryMode: $("parry-mode"),
  reduceMotion: $("reduce-motion"),
  practiceBadge: $("practice-badge"),
  practiceSpeed: $("practice-speed"),
  loopEnabled: $("loop-enabled"),
  loopStart: $("loop-start"),
  loopStartOut: $("loop-start-out"),
  loopEnd: $("loop-end"),
  loopEndOut: $("loop-end-out"),
  setLoopStart: $("set-loop-start"),
  jumpLoopStart: $("jump-loop-start"),
  touch: $("touch-controls"),
  hudStatus: $("hud-status")
};

const PRACTICE_SPEEDS = [1, .75, .5];
const PRACTICE_SPEED_LABEL = { 1: "原速", .75: "0.75x", .5: "0.5x" };

function loadSettings() {
  const prefersReduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const defaults = {
    volume: .7,
    calibration: 0,
    shieldWidth: 90,
    free: false,
    parry: true,
    reduceMotion: prefersReduce,
    practiceSpeed: 1
  };
  let loaded = {};
  try {
    loaded = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
  } catch (_) {
    loaded = {};
  }
  const merged = { ...defaults, ...loaded };
  merged.practiceSpeed = PRACTICE_SPEEDS.includes(Number(merged.practiceSpeed)) ? Number(merged.practiceSpeed) : 1;
  return merged;
}

const settings = loadSettings();

const RANK_VALUE = { S: 4, A: 3, B: 2, C: 1, F: 0 };

function readBest(id) {
  try {
    const raw = localStorage.getItem(`zfsn.rhythm.best.${id}`);
    if (!raw) return null;
    if (!raw.startsWith("{")) return { rating: raw, score: 0, accuracy: 0 };
    const parsed = JSON.parse(raw);
    return {
      rating: parsed.rating || "—",
      score: Number(parsed.score) || 0,
      accuracy: Number(parsed.accuracy) || 0
    };
  } catch (_) {
    return null;
  }
}

function writeBest(id, value) {
  try { localStorage.setItem(`zfsn.rhythm.best.${id}`, JSON.stringify(value)); } catch (_) { /* ignore */ }
}

/* 只有标准模式进排行榜：90° 盾、非自由旋转、精准格挡开启。 */
function rankedEligible() {
  return settings.shieldWidth === 90 && !settings.free && settings.parry;
}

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
let loopEnabled = false;
let loopStart = 0;
let loopEnd = 0;      // 载入谱面后初始化为谱面时长
let runStart = 0;     // 本轮从哪个谱面时间开始（练习中段开始）
let practiceUsed = false; // 本轮是否用过练习功能；用过就不进榜、不覆盖最佳
let lastFocused = null;   // 打开弹窗前的焦点元素，关闭时归还
let activeDialog = null;  // 当前打开的遮罩对话框，用于焦点陷阱
let resumePending = false; // 防止异步恢复期间重复点击导致起两条 rAF 循环
const hudCache = createHudCache();
const urlSfxCache = new Map();

function loopActive() {
  return loopEnabled && loopEnd - loopStart >= .5;
}

function practiceActive() {
  return practiceUsed || settings.practiceSpeed !== 1 || loopEnabled || runStart > 0;
}

function updatePracticeBadge() {
  if (!els.practiceBadge) return;
  const parts = [];
  if (settings.practiceSpeed !== 1) parts.push(`速度 ${PRACTICE_SPEED_LABEL[settings.practiceSpeed] || settings.practiceSpeed + "x"}`);
  if (loopEnabled) parts.push(`循环 ${formatTime(loopStart)}–${formatTime(loopEnd)}`);
  else if (runStart > 0) parts.push(`从 ${formatTime(runStart)} 开始`);
  const show = practiceActive() && (started || settings.practiceSpeed !== 1 || loopEnabled);
  els.practiceBadge.hidden = !show;
  els.practiceBadge.textContent = parts.length ? `练习模式 · ${parts.join(" · ")}` : "练习模式";
}

function updatePracticeControls() {
  if (!els.practiceSpeed) return;
  const duration = Math.max(1, Number(chart?.meta?.duration) || 60);
  if (!loopEnd || loopEnd > duration) loopEnd = duration;
  if (loopStart > loopEnd - 1) loopStart = Math.max(0, Math.floor(loopEnd - 1));
  els.practiceSpeed.value = String(settings.practiceSpeed);
  els.loopEnabled.checked = loopEnabled;
  els.loopStart.max = String(Math.floor(duration));
  els.loopEnd.max = String(Math.floor(duration));
  els.loopStart.value = String(Math.round(loopStart));
  els.loopEnd.value = String(Math.round(loopEnd));
  els.loopStartOut.textContent = formatTime(loopStart);
  els.loopEndOut.textContent = formatTime(loopEnd);
  updatePracticeBadge();
}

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
  if (e?.errors?.length) return `这份谱面有 ${e.errors.length} 处数据问题，请联系管理员。`;
  if (e?.name === "ChartValidationError") return "这份谱面的格式不正确，请联系管理员。";
  return "谱面加载失败，请返回选曲重试。";
}

function formatTime(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* 打开遮罩对话框：记录原焦点并把焦点移入；关闭时归还给原元素。 */
function openDialog(overlay, focusEl) {
  lastFocused = document.activeElement;
  activeDialog = overlay;
  overlay.hidden = false;
  const focusable = getFocusable(overlay);
  const target = focusEl || focusable[0];
  if (target) target.focus();
}

function closeDialog(overlay) {
  overlay.hidden = true;
  activeDialog = null;
  if (lastFocused && document.contains(lastFocused)) lastFocused.focus();
}

/* 只读状态区播报：只在 HP / 连击里程碑等关键变化时写一次，避免每帧刷屏。 */
function announce(text) {
  if (!els.hudStatus) return;
  els.hudStatus.textContent = text;
}

function showError(message) {
  els.startOverlay.hidden = true;
  els.pauseOverlay.hidden = true;
  els.resultOverlay.hidden = true;
  els.errorText.textContent = message;
  if (els.pauseBtn) els.pauseBtn.disabled = true;
  document.title = "谱面错误 · 节拍护盾";
  openDialog(els.errorOverlay, els.errorOverlay.querySelector("a[href]"));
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
  if (els.parryMode) els.parryMode.checked = !!settings.parry;
  if (els.reduceMotion) els.reduceMotion.checked = !!settings.reduceMotion;
  if (els.practiceSpeed) els.practiceSpeed.value = String(settings.practiceSpeed);
  updatePracticeControls();
  if (engine) {
    engine.shield.width = settings.shieldWidth * Math.PI / 180;
    engine.setParryEnabled(settings.parry);
    engine.reducedMotion = !!settings.reduceMotion;
  }
}

function updateHud() {
  if (!engine) return;
  const h = engine.hud();
  const ratio = Math.max(0, Math.min(1, h.hp / h.maxHp));
  const hpText = `${h.hp}/${h.maxHp}`;
  const hpWidth = `${ratio * 100}%`;
  const hpColor = ratio <= .25 ? "var(--red)" : "var(--green)";
  const score = String(h.score);
  const combo = String(h.combo);
  const acc = `${Math.round(h.accuracy * 100)}%`;
  // 缓存上次写入的值，仅在变化时更新 DOM，避免每帧重复回流。
  if (hudCache.changed("hpText", hpText)) {
    els.hpText.textContent = hpText;
    announce(`HP ${hpText}`);
  }
  if (hudCache.changed("hpWidth", hpWidth)) els.hpBar.style.width = hpWidth;
  if (hudCache.changed("hpColor", hpColor)) els.hpBar.style.background = hpColor;
  if (hudCache.changed("score", score)) els.score.textContent = score;
  if (hudCache.changed("combo", combo)) {
    els.combo.textContent = combo;
    if (h.combo > 0 && h.combo % 50 === 0) announce(`${h.combo} 连击`);
  }
  if (els.accuracy && hudCache.changed("acc", acc)) els.accuracy.textContent = acc;
}

function currentChartTime() {
  if (SILENT || !music) return silentTime;
  const offset = Number(chart?.meta?.offset) || 0;
  return Math.max(0, music.time - offset - settings.calibration / 1000);
}

function vibrate(pattern) {
  if (settings.reduceMotion) return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch (_) { /* 不支持震动的设备直接忽略 */ }
}

function handleEvents(events) {
  for (const e of events) {
    if (e.type === "block") {
      if (sfx) sfx.ding(e.grade);
      vibrate(e.parried ? 24 : 10);
    } else if (e.type === "hit") {
      if (sfx) sfx.hit();
      vibrate([18, 28, 18]);
    } else if (e.type === "combo") {
      if (sfx) sfx.combo();
      vibrate([8, 22, 8]);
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
      vibrate(18);
    } else if (e.type === "clear") {
      if (!finished) finishRun(e.result, true);
    } else if (e.type === "fail") {
      if (!finished) finishRun(e.result, false);
    }
  }
}

function loop(now) {
  if (!started) return;
  // 暂停 / 结算后停止 rAF，不再空转重绘；恢复时由 resumeGame 重新起帧。
  if (paused || finished) {
    raf = 0;
    return;
  }
  const dt = Math.min(.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;

  if (SILENT || !music) silentTime += dt;
  const chartTime = currentChartTime();
  if (loopActive() && chartTime >= loopEnd) {
    // 段落循环：回到 A 点重新热身，音频一起回到 A 点。
    startRunAt(loopStart, { keepRaf: true });
  } else {
    // 音频缓冲可能比谱面 duration 短几毫秒；音乐结束后只依赖 music.time 会永远差最后一步，
    // 表现为音乐停了、画面也停了，但结算页不出现。这里以“音频确实结束”为准补上最后一段。
    const audioEnded = !SILENT && music && !music.playing &&
      music.time >= music.duration - .01;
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
  }
  updateHud();

  renderer.draw(engine);
  if (!finished) raf = requestAnimationFrame(loop);
}

/* 从 startAt（谱面秒）开始一轮。练习模式用它实现“从 A 开始”和段落循环。 */
function startRunAt(startAt = 0, { keepRaf = false } = {}) {
  if (!chart) return;
  const duration = Number(chart.meta.duration) || 0;
  const begin = Math.max(0, Math.min(Number(startAt) || 0, Math.max(0, duration - .05)));
  if (!keepRaf) cancelAnimationFrame(raf);
  started = true;
  paused = false;
  finished = false;
  lastResult = null;
  silentTime = begin;
  runStart = begin;
  practiceUsed = settings.practiceSpeed !== 1 || loopEnabled || begin > 0;
  pointerAngle = null;
  pressedDirs.length = 0;
  touchDir = null;
  currentDir = "up";
  hudCache.reset();
  engine = new RhythmEngine(chart);
  engine.shield.width = settings.shieldWidth * Math.PI / 180;
  engine.setParryEnabled(settings.parry);
  engine.reducedMotion = !!settings.reduceMotion;
  if (begin > 0) engine.warmUpTo(begin);
  engine.setInput(inputState());
  els.startOverlay.hidden = true;
  els.pauseOverlay.hidden = true;
  els.resultOverlay.hidden = true;
  els.errorOverlay.hidden = true;
  activeDialog = null;
  lastFocused = null;
  if (els.pauseBtn) {
    els.pauseBtn.disabled = false;
    els.pauseBtn.textContent = "Ⅱ";
    els.pauseBtn.setAttribute("aria-label", "暂停");
    els.pauseBtn.title = "暂停";
  }
  if (!keepRaf) {
    els.hint.hidden = false;
    els.hint.classList.remove("hidden");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => els.hint.classList.add("hidden"), 3600);
  }

  if (music) {
    const offset = Number(chart.meta.offset) || 0;
    const calibration = settings.calibration / 1000;
    music.stop();
    music.setRate(settings.practiceSpeed || 1);
    // 让 chartTime = music.time - offset - calibration 从 begin 开始。
    music.play(Math.max(0, offset + begin + calibration));
    applyVolumes();
  } else {
    silentTime = begin;
  }
  if (sfx) sfx.start();
  updateHud();
  renderer.draw(engine);
  lastFrame = performance.now();
  if (!keepRaf) raf = requestAnimationFrame(loop);
  updatePracticeControls();
}

function beginRun() {
  startRunAt(0);
}

async function loadChartAudio(ctx) {
  const audio = chart?.meta?.audio;
  if (audio?.kind === "url" && audio.src && audio.src !== "local-audio") {
    // 3.7MB 的原曲每次重下会拖慢移动端首开；让浏览器和 CDN 缓存接管。
    const res = await fetch(audio.src, { cache: "force-cache" });
    if (!res.ok) throw new Error(`音频读取失败：HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    return await ctx.decodeAudioData(bytes);
  }
  return getSynthTrack(ctx, {
    bpm: chart.meta.bpm,
    duration: chart.meta.duration,
    style: chart.meta.audio?.style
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
      // iOS/Safari 要求在用户手势链路内解锁 AudioContext：先建上下文并同步 resume，
      // 再等待 rAF，避免异步边界后被浏览器拦截。
      if (!audioCtx) audioCtx = createAudioContext();
      if (audioCtx.state === "suspended") await audioCtx.resume();
      await new Promise(requestAnimationFrame);
      let buffer;
      try {
        els.startNote.textContent = chart.meta.audio?.kind === "url"
          ? "正在解码原曲音频…"
          : "正在合成原创曲目…";
        buffer = await loadChartAudio(audioCtx);
      } catch (err) {
        if (chart.meta.audio?.kind === "url") {
          console.warn("[rhythm] 自定义音频不可用，回退到合成曲", err);
          buffer = getSynthTrack(audioCtx, {
            bpm: chart.meta.bpm, duration: chart.meta.duration, style: chart.meta.audio?.style
          });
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
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (music) music.pause();
  openDialog(els.pauseOverlay, els.resume);
  if (els.pauseBtn) {
    els.pauseBtn.textContent = "▶";
    els.pauseBtn.setAttribute("aria-label", "继续");
    els.pauseBtn.title = "继续";
  }
  document.title = "已暂停 · 节拍护盾";
}

async function resumeGame() {
  if (!paused || finished || resumePending) return;
  resumePending = true;
  try {
    if (audioCtx?.state === "suspended") await audioCtx.resume();
  } finally {
    resumePending = false;
  }
  // 等待音频恢复期间可能已经被重新开始 / 结算，避免重复起帧。
  if (!paused || finished) return;
  if (music) music.resume();
  paused = false;
  closeDialog(els.pauseOverlay);
  lastFrame = performance.now();
  if (raf) cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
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
        accuracy: Number(r.accuracy) || 0,
        parries: Number(r.parries) || 0,
        mode: rankedEligible() ? "standard" : "custom",
        shieldWidth: settings.shieldWidth,
        free: !!settings.free,
        parry: !!settings.parry,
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
  const accuracy = Number(result?.accuracy ?? engine.accuracy());
  if (els.resultAccuracy) els.resultAccuracy.textContent = `${Math.round(accuracy * 100)}%`;
  if (els.resultParries) els.resultParries.textContent = String(result?.parries ?? engine.stats.parries);
  const grades = result?.grades || engine.stats.grades;
  const beamBlocks = Number(result?.beamBlocks ?? engine.stats.beamBlocks);
  if (els.resultJudges) {
    els.resultJudges.textContent =
      `PERFECT ${grades.perfect} · GREAT ${grades.great} · GOOD ${grades.good} · BAD ${grades.bad}`
      + (beamBlocks > 0 ? ` · 吸收 ${beamBlocks}` : "");
  }
  openDialog(els.resultOverlay, els.retry);

  /* 只有标准模式（且本轮没用练习功能）能上榜；其余模式仍可本地游玩和保存战绩卡。 */
  const practice = practiceActive();
  const canRank = !!cleared && !EDITOR_PREVIEW && !SILENT && rankedEligible() && !practice;
  if (els.uploadScore) els.uploadScore.hidden = !canRank;
  if (els.uploadNote) {
    els.uploadNote.textContent = canRank
      ? ""
      : (!cleared || EDITOR_PREVIEW || SILENT
        ? (practice ? "练习模式不计入排行榜，也不会覆盖本地最佳。" : "")
        : (practice
          ? "练习模式（变速 / 段落循环 / 从中段开始）不计入排行榜，也不会覆盖本地最佳。"
          : "自定义模式（盾宽 / 自由旋转 / 关闭精准格挡）不计入排行榜。"));
  }

  if (cleared && !practice && !EDITOR_PREVIEW) {
    const prev = readBest(chart.meta.id);
    const prevRank = RANK_VALUE[prev?.rating] || 0;
    const nextRank = RANK_VALUE[rating] || 0;
    const scoreNow = Number(result?.score ?? engine.stats.score);
    const better = !prev || nextRank > prevRank || (nextRank === prevRank && scoreNow > prev.score);
    if (better) {
      writeBest(chart.meta.id, { rating, score: scoreNow, accuracy });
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
  // 清掉对话框焦点陷阱状态，把焦点归还到开始前的元素，避免残留。
  if (lastFocused && document.contains(lastFocused)) lastFocused.focus();
  lastFocused = null;
  activeDialog = null;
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
  if (!document.documentElement.requestFullscreen && !document.documentElement.webkitRequestFullscreen) {
    if (els.fullscreen) els.fullscreen.style.display = "none";
  }
  try {
    chart = assertPlayable(await loadChart());
    renderer = new Renderer(els.canvas, chart.stage);
    engine = new RhythmEngine(chart);
    engine.shield.width = settings.shieldWidth * Math.PI / 180;
    engine.setParryEnabled(settings.parry);
    engine.reducedMotion = !!settings.reduceMotion;
    renderer.draw(engine);
    els.title.textContent = chart.meta.title;
    els.meta.textContent = `${chart.meta.artist} · BPM ${chart.meta.bpm} · Lv.${chart.meta.difficulty}`;
    els.startTitle.textContent = chart.meta.title;
    els.startDesc.textContent = chart.meta.description || "绿色心形固定在战斗框中央，把护盾转向矛来的方向。";
    loopStart = 0;
    loopEnd = Number(chart.meta.duration) || 0;
    loopEnabled = false;
    updatePracticeControls();
    const localEditorAudio = chart.meta.audio?.kind === "url" && chart.meta.audio.src === "local-audio";
    const practiceTip = settings.practiceSpeed !== 1
      ? `当前练习速度 ${PRACTICE_SPEED_LABEL[settings.practiceSpeed]}，成绩不计入排行榜；可在暂停面板改回原速。`
      : "按方向键 / WASD 举盾，空格暂停；暂停后可开启练习模式：变速、A–B 段落循环、从指定时间开始。";
    els.startNote.textContent = localEditorAudio
      ? "这是编辑器的本地音频引用，浏览器无法把它一起分享；当前会用内置合成曲占位。正式发布前请上传音频并替换 src。"
      : (chart.meta.audio?.kind === "url"
        ? `自定义音乐加载后会与谱面时钟同步。${practiceTip}`
        : `首次会合成一段原创芯片曲，需要一两秒。${practiceTip}`);
    const beginLabel = SILENT ? "静音开始" : (chart.meta.audio?.kind === "url" ? "载入音频并开始" : "合成并开始");
    els.begin.textContent = settings.practiceSpeed !== 1
      ? `${beginLabel}（练习 ${PRACTICE_SPEED_LABEL[settings.practiceSpeed]}）`
      : beginLabel;
    els.begin.disabled = false;
    els.begin.focus();
    document.title = `${chart.meta.title} · 节拍护盾`;

    window.zfsnRhythm = {
      chart,
      get engine() { return engine; },
      renderer,
      get state() {
        return {
          started, paused, finished,
          chartTime: currentChartTime(),
          hud: engine?.hud() || null,
          practice: practiceActive(),
          practiceSpeed: settings.practiceSpeed,
          loop: { enabled: loopEnabled, start: loopStart, end: loopEnd },
          runStart
        };
      }
    };
  } catch (e) {
    console.error("[rhythm] 谱面加载失败", e);
    showError(formatError(e));
  }
}

async function toggleFullscreen() {
  const target = els.stageFrame || document.documentElement;
  try {
    const isFull = document.fullscreenElement || document.webkitFullscreenElement;
    if (isFull) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) await exit.call(document);
      return;
    }
    const request = target.requestFullscreen || target.webkitRequestFullscreen;
    if (request) {
      await request.call(target);
      // 手机横屏需要全屏后才有权限；失败就保持当前方向。
      if (screen.orientation?.lock) {
        screen.orientation.lock("landscape").catch(() => {});
      }
    }
  } catch (_) { /* 浏览器不支持或用户拒绝时静默 */ }
}

function wrapCanvasText(ctx, text, maxWidth) {
  const chars = Array.from(text);
  const lines = [];
  let line = "";
  for (const ch of chars) {
    const next = line + ch;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = ch;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function saveShareCard() {
  if (!chart || !lastResult?.result) return;
  const r = lastResult.result;
  const w = 720;
  const h = 960;
  const card = document.createElement("canvas");
  card.width = w;
  card.height = h;
  const ctx = card.getContext("2d");
  const rating = r.rating || "C";

  ctx.fillStyle = "#07070b";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(255,255,255,.05)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x + .5, 0);
    ctx.lineTo(x + .5, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y + .5);
    ctx.lineTo(w, y + .5);
    ctx.stroke();
  }

  ctx.strokeStyle = "#f4f4f4";
  ctx.lineWidth = 4;
  ctx.strokeRect(28, 28, w - 56, h - 56);
  ctx.strokeStyle = "rgba(92,255,138,.55)";
  ctx.lineWidth = 1;
  ctx.strokeRect(38, 38, w - 76, h - 76);

  ctx.fillStyle = "#8b9099";
  ctx.font = '16px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  ctx.textAlign = "left";
  ctx.fillText("ZFSN RHYTHM LAB / 节拍护盾", 58, 92);

  ctx.fillStyle = "#f4f4f4";
  ctx.font = '700 42px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  const titleLines = wrapCanvasText(ctx, chart.meta.title, w - 116);
  titleLines.slice(0, 2).forEach((line, i) => ctx.fillText(line, 58, 160 + i * 52));
  ctx.fillStyle = "#8b9099";
  ctx.font = '18px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  ctx.fillText(chart.meta.artist, 58, 160 + Math.min(2, titleLines.length) * 52 + 12);

  ctx.fillStyle = rating === "F" ? "#ff5068" : "#5cff8a";
  ctx.font = '180px "MCBitmap", "Microsoft YaHei", monospace';
  ctx.textAlign = "right";
  ctx.fillText(rating, w - 58, 390);

  ctx.textAlign = "left";
  ctx.fillStyle = "#f4f4f4";
  ctx.font = '28px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  ctx.fillText(r.cleared ? "护盾守住了" : "心形熄灭了", 58, 438);
  ctx.fillStyle = "#8b9099";
  ctx.font = '15px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  ctx.fillText(`Lv.${chart.meta.difficulty} · BPM ${chart.meta.bpm} · ${formatTime(Number(chart.meta.duration) || 0)}`, 58, 468);

  const stats = [
    ["ACC", `${Math.round((Number(r.accuracy) || 0) * 100)}%`],
    ["分数", String(r.score ?? 0)],
    ["最大连击", String(r.maxCombo ?? 0)],
    ["精准格挡", String(r.parries ?? 0)],
    ["格挡 / 受击", `${r.blocks ?? 0} / ${r.hits ?? 0}`],
    ["PERFECT / 吸收", `${r.grades?.perfect ?? 0} / ${r.beamBlocks ?? 0}`]
  ];
  const top = 540;
  const cellW = (w - 116) / 2;
  stats.forEach(([label, value], i) => {
    const x = 58 + (i % 2) * cellW;
    const y = top + Math.floor(i / 2) * 92;
    ctx.fillStyle = "#8b9099";
    ctx.font = '14px "Microsoft YaHei", "Noto Sans SC", sans-serif';
    ctx.fillText(label, x, y);
    ctx.fillStyle = "#f4f4f4";
    ctx.font = '28px "MCBitmap", "Microsoft YaHei", monospace';
    ctx.fillText(value, x, y + 34);
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y + 54);
    ctx.lineTo(x + cellW - 24, y + 54);
    ctx.stroke();
  });

  // 右下角一颗像素心，保持和游戏内一致。
  const pixel = 4;
  const heartX = w - 100;
  const heartY = 790;
  const H = ["01100000110", "11110001111", "11111111111", "11111111111", "11111111111", "01111111110", "00111111100", "00011111000", "00001110000", "00000100000"];
  ctx.fillStyle = "#5cff8a";
  H.forEach((row, y) => {
    Array.from(row).forEach((bit, x) => {
      if (bit === "1") ctx.fillRect(heartX + x * pixel, heartY + y * pixel, pixel, pixel);
    });
  });

  ctx.fillStyle = "#8b9099";
  ctx.font = '13px "Microsoft YaHei", "Noto Sans SC", sans-serif';
  ctx.textAlign = "left";
  ctx.fillText(new Date().toLocaleDateString("zh-CN"), 58, h - 66);
  ctx.textAlign = "right";
  ctx.fillText("zfsnnb.dpdns.org/rhythm", w - 58, h - 66);

  const done = (blob) => {
    if (!blob) {
      if (els.uploadNote) els.uploadNote.textContent = "战绩卡生成失败，请换浏览器重试。";
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rhythm-${chart.meta.id}-${rating}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (els.uploadNote) els.uploadNote.textContent = "战绩卡已保存。";
  };
  if (card.toBlob) card.toBlob(done, "image/png");
  else done(null);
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
  els.share?.addEventListener("click", saveShareCard);
  els.fullscreen?.addEventListener("click", toggleFullscreen);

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
  els.parryMode?.addEventListener("change", () => {
    settings.parry = !!els.parryMode.checked;
    if (engine) engine.setParryEnabled(settings.parry);
    saveSettings();
  });
  els.reduceMotion?.addEventListener("change", () => {
    settings.reduceMotion = !!els.reduceMotion.checked;
    if (engine) {
      engine.reducedMotion = settings.reduceMotion;
      renderer.draw(engine);
    }
    saveSettings();
  });

  const durationNow = () => Math.max(1, Number(chart?.meta?.duration) || 60);
  els.practiceSpeed?.addEventListener("change", () => {
    const next = Number(els.practiceSpeed.value) || 1;
    settings.practiceSpeed = PRACTICE_SPEEDS.includes(next) ? next : 1;
    if (settings.practiceSpeed !== 1) practiceUsed = true;
    if (music) music.setRate(settings.practiceSpeed);
    saveSettings();
    updatePracticeControls();
  });
  els.loopEnabled?.addEventListener("change", () => {
    loopEnabled = !!els.loopEnabled.checked;
    if (loopEnabled) practiceUsed = true;
    updatePracticeControls();
  });
  els.loopStart?.addEventListener("input", () => {
    loopStart = Number(els.loopStart.value) || 0;
    if (loopEnd - loopStart < 1) loopEnd = Math.min(durationNow(), loopStart + 1);
    updatePracticeControls();
  });
  els.loopEnd?.addEventListener("input", () => {
    loopEnd = Number(els.loopEnd.value) || 0;
    if (loopEnd - loopStart < 1) loopStart = Math.max(0, loopEnd - 1);
    updatePracticeControls();
  });
  els.setLoopStart?.addEventListener("click", () => {
    if (!started || finished) return;
    const duration = durationNow();
    loopStart = Math.max(0, Math.min(duration - 1, Math.round(currentChartTime())));
    if (loopEnd <= loopStart + .5) loopEnd = Math.min(duration, loopStart + 15);
    updatePracticeControls();
  });
  els.jumpLoopStart?.addEventListener("click", () => {
    if (!chart) return;
    if (audioCtx?.state === "suspended") audioCtx.resume();
    startRunAt(loopStart);
  });

  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    // 对话框内 Tab 焦点陷阱优先。
    if (activeDialog && trapTabKey(e, activeDialog)) return;
    // Esc 不参与原生控件操作，暂停面板里焦点停在按钮/滑块上时也应能继续游戏。
    if (e.code === "Escape") {
      if (!started || finished) return;
      e.preventDefault();
      if (paused) resumeGame();
      else pauseGame();
      return;
    }
    // 输入框 / 下拉 / 按钮等控件聚焦时，空格等快捷键不劫持，让原生操作生效。
    if (isInteractiveElement(e.target)) return;
    if (e.code === "Space") {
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
      if (engine) engine.registerPress(dir);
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

  const releaseCanvasCapture = (e) => {
    if (e && els.canvas.hasPointerCapture && els.canvas.hasPointerCapture(e.pointerId)) {
      try { els.canvas.releasePointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
    }
  };
  els.canvas.addEventListener("pointerdown", (e) => {
    if (!started || paused || finished || !engine) return;
    // 自由旋转拖动瞄准：捕获指针后滑出画布也不丢瞄准，松手 / 取消再释放。
    try { els.canvas.setPointerCapture(e.pointerId); } catch (_) { /* 部分浏览器不支持 */ }
    const rect = els.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * chart.stage.width / rect.width;
    const y = (e.clientY - rect.top) * chart.stage.height / rect.height;
    const angle = Math.atan2(y - engine.soul.y, x - engine.soul.x);
    if (settings.free) {
      pointerAngle = angle;
      return;
    }
    // 桌面鼠标不抢键盘操作；触屏把整个舞台当成四象限方向盘。
    if (e.pointerType === "mouse") return;
    const dir = nearestDirection(angle);
    touchDir = null;
    setDir(dir);
    engine.registerPress(dir);
    vibrate(8);
  }, { passive: true });

  els.canvas.addEventListener("pointermove", (e) => {
    if (!settings.free || !started || paused || finished || !engine) return;
    const rect = els.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * chart.stage.width / rect.width;
    const y = (e.clientY - rect.top) * chart.stage.height / rect.height;
    pointerAngle = Math.atan2(y - engine.soul.y, x - engine.soul.x);
  }, { passive: true });
  els.canvas.addEventListener("pointerup", releaseCanvasCapture);
  els.canvas.addEventListener("pointercancel", releaseCanvasCapture);

  for (const button of els.touch.querySelectorAll("[data-dir]")) {
    const dir = button.dataset.dir;
    let active = false;
    const press = (e) => {
      // 未开始 / 暂停 / 结算状态下忽略触控，避免残留方向输入。
      if (!started || paused || finished) return;
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      touchDir = dir;
      setDir(dir);
      if (engine) engine.registerPress(dir);
      button.classList.add("active");
      active = true;
      if (settings.free) pointerAngle = DIR_ANGLE[dir];
    };
    const release = (e) => {
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      button.classList.remove("active");
      if (active && touchDir === dir) touchDir = null;
      active = false;
    };
    button.addEventListener("pointerdown", press);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("lostpointercapture", release);
    button.addEventListener("pointerleave", release);
    // 键盘可达：Tab 聚焦后 Enter / 空格同样按下，松开复位。
    button.addEventListener("keydown", (e) => {
      if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        if (!active) press(e);
      }
    });
    button.addEventListener("keyup", (e) => {
      if (e.code === "Enter" || e.code === "Space") release(e);
    });
    button.addEventListener("contextmenu", (e) => e.preventDefault());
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
