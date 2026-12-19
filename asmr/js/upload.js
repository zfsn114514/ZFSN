// ZF ASMR —— 音频上传与「我的音频」面板（工单 #6）
// 职责：
//  · 拉取公开库 /api/asmr/library，把已公开音频注册成普通工具；
//  · 登录用户（含游客）在「我的音频」分类上传音频（≤10MB，mp3/ogg/wav/m4a）；
//  · 我的上传以工具卡片形式渲染，拿取 / 放置 / 声像 / 音量 / 速度全部走引擎交互。
// 与 main.js 的对接点：api.addTools / api.setCategoryRenderer / api.createToolCardEl /
// api.refreshPanel / api.setCategory / api.showToast（均已存在，无需改 main.js）。

const UPLOAD_MAX = 10 * 1024 * 1024;
const ALLOWED_EXT = ["mp3", "ogg", "wav", "m4a"];
const ALLOWED_MIME = [
  "audio/mpeg", "audio/mp3", "audio/ogg", "application/ogg",
  "audio/wav", "audio/x-wav", "audio/wave",
  "audio/m4a", "audio/x-m4a", "audio/mp4"
];
const STYLE_ID = "asmr-upload-style";

let apiRef = null;
let me = null;               // 当前登录身份（publicUser 视图）；null = 未登录
let myTools = [];            // 我的音频工具定义
let myToolIds = new Set();
let pubToolIds = new Set();

const $ = (sel, root = document) => root.querySelector(sel);

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

/* ── 网络 ─────────────────────────────────────────────────────── */

async function fetchJSON(url, opts) {
  const res = await fetch(url, Object.assign({ credentials: "same-origin" }, opts || {}));
  if (res.status === 401) return { unauth: true, status: 401, data: null };
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  return { ok: res.ok, status: res.status, data, res };
}

/* ── 样式注入 ──────────────────────────────────────────────────── */

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const link = document.createElement("link");
  link.id = STYLE_ID;
  link.rel = "stylesheet";
  link.href = "css/upload.css";
  document.head.appendChild(link);
}

/* ── 音频工具实例（循环 AudioBufferSourceNode，接 env.input）─────── */

function createBufferTool(env, url) {
  let buf = null;
  let src = null;
  let playing = false;
  let speed = 1;
  let loadPromise = null;
  let disposed = false;
  let stopTimer = null;

  function ensureBuffer() {
    if (buf) return Promise.resolve(buf);
    if (!loadPromise) {
      loadPromise = env.loadBuffer(url).then((b) => { buf = b; return b; });
      loadPromise.catch(() => { loadPromise = null; });
    }
    return loadPromise;
  }

  function stopSource() {
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    if (src) {
      try { src.stop(); } catch (_) {}
      try { src.disconnect(); } catch (_) {}
      src = null;
    }
  }

  return {
    async start() {
      if (playing || disposed) return;
      playing = true;
      try {
        const b = await ensureBuffer();
        if (disposed || !playing) return;
        stopSource();
        const s = env.ctx.createBufferSource();
        s.buffer = b;
        s.loop = true;
        s.playbackRate.value = speed;
        s.connect(env.input);
        s.start();
        src = s;
      } catch (err) {
        playing = false;
        apiRef?.showToast?.(`音频加载失败：${err?.message || "未知错误"}`, 2400);
      }
    },
    stop() {
      if (!playing || disposed) return;
      playing = false;
      // 30ms 淡出由引擎 input 增益完成；音源在淡出后断开，避免残留尾巴
      stopTimer = setTimeout(() => stopSource(), 30);
    },
    setSpeed(mult) {
      speed = Math.min(1.5, Math.max(0.5, Number(mult) || 1));
      if (src && env.ctx) {
        try { src.playbackRate.setTargetAtTime(speed, env.ctx.currentTime, 0.02); } catch (_) {}
      }
    },
    dispose() {
      disposed = true;
      playing = false;
      stopSource();
    }
  };
}

/* ── 工具定义构造 ───────────────────────────────────────────────── */

function makeMyTool(item) {
  const fileUrl = `/api/asmr/uploads/${item.id}/file`;
  return {
    id: "my-" + item.id,
    name: item.name,
    category: "mine",
    icon: "🎵",
    kind: "sample",
    desc: "我的音频 · 点击拿取，右键放置，滚轮调速",
    attribution: null,
    create(env) { return createBufferTool(env, fileUrl); }
  };
}

function makePubTool(item) {
  const fileUrl = `/api/asmr/uploads/${item.id}/file`;
  const known = ["weather", "nature", "fire", "flow", "pleasure", "bottle", "tactile", "nsfw", "device"];
  const category = known.indexOf(item.category) >= 0 ? item.category : "pleasure";
  const variant = item.variantName || item.name;
  const name = item.toolName ? `${item.toolName} · ${variant}` : variant;
  return {
    id: "pub-" + item.id,
    name,
    category,
    icon: "🎵",
    kind: "sample",
    desc: item.toolName ? `音色变体 · ${item.toolName}` : "公开音频",
    attribution: item.authorName || null,
    create(env) { return createBufferTool(env, fileUrl); }
  };
}

/* ── 数据同步 ───────────────────────────────────────────────────── */

async function refreshMe() {
  const r = await fetchJSON("/api/asmr/me");
  if (r.unauth || !r.data?.ok) { me = null; return; }
  me = r.data.user || null;
}

async function loadLibrary() {
  const r = await fetchJSON("/api/asmr/library");
  if (!r.ok || !Array.isArray(r.data?.items)) return;
  const tools = r.data.items.map(makePubTool);
  const fresh = [];
  for (const t of tools) {
    if (pubToolIds.has(t.id)) continue;
    pubToolIds.add(t.id);
    fresh.push(t);
  }
  if (fresh.length) apiRef.addTools(fresh);
}

async function loadMine() {
  if (!me) return;
  const r = await fetchJSON("/api/asmr/uploads");
  if (r.unauth) { me = null; return; }
  const items = Array.isArray(r.data?.items) ? r.data.items : [];
  const tools = items.map(makeMyTool);

  // 移除上一轮已不存在的我的工具
  const nextIds = new Set(tools.map((t) => t.id));
  for (const id of myToolIds) {
    if (!nextIds.has(id)) apiRef.removeTool(id);
  }
  myToolIds = nextIds;
  myTools = tools;

  const fresh = tools.filter((t) => !pubToolIds.has(t.id) && !apiRef.toolById.has(t.id));
  if (fresh.length) apiRef.addTools(fresh);
}

/* ── 「我的音频」面板渲染 ───────────────────────────────────────── */

function renderMine(host) {
  host.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "asmr-mine";

  if (!me) {
    wrap.innerHTML = `
      <div class="au-login">
        <div class="au-login__ico">🎧</div>
        <div class="au-login__title">登录后可上传自己的音频</div>
        <div class="au-login__sub">支持 mp3 / ogg / wav / m4a，单个不超过 10MB；未登录状态下仅可使用公开工具。</div>
        <a class="au-login__btn" href="/voice/" target="_blank" rel="noopener">前往 ZF 语音登录（含游客登录）</a>
      </div>`;
    host.appendChild(wrap);
    return;
  }

  // 上传区
  const up = document.createElement("div");
  up.className = "au-drop";
  up.innerHTML = `
    <input type="file" accept="audio/mpeg,audio/ogg,audio/wav,audio/x-wav,audio/wave,audio/m4a,audio/x-m4a,audio/mp4,.mp3,.ogg,.wav,.m4a" hidden>
    <div class="au-drop__hint">🎵 拖拽音频到这里，或点击选择文件</div>
    <div class="au-drop__sub">mp3 / ogg / wav / m4a · 单个 ≤ 10MB</div>
    <div class="au-progress" hidden>
      <div class="au-progress__bar"></div>
      <span class="au-progress__text"></span>
    </div>`;
  const fileInput = $("input[type=file]", up);
  const progress = $(".au-progress", up);
  const bar = $(".au-progress__bar", up);
  const progressText = $(".au-progress__text", up);

  up.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files[0]) uploadFile(fileInput.files[0], up);
    fileInput.value = "";
  });
  ["dragover", "dragenter"].forEach((ev) => up.addEventListener(ev, (e) => {
    e.preventDefault();
    up.classList.add("is-over");
  }));
  ["dragleave", "drop"].forEach((ev) => up.addEventListener(ev, (e) => {
    e.preventDefault();
    up.classList.remove("is-over");
  }));
  up.addEventListener("drop", (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) uploadFile(f, up);
  });
  wrap.appendChild(up);

  // 我的上传列表
  const list = document.createElement("div");
  list.className = "au-list";
  wrap.appendChild(list);
  renderMyList(list);

  host.appendChild(wrap);
}

function renderMyList(list) {
  list.innerHTML = "";
  if (!myTools.length) {
    list.innerHTML = `<div class="au-empty">还没有上传音频，先从上方选择一个文件吧</div>`;
    return;
  }
  for (const tool of myTools) {
    list.appendChild(apiRef.createToolCardEl(tool));
  }
}

/* ── 上传 ─────────────────────────────────────────────────────── */

function validateFile(file) {
  const ext = String(file.name || "").split(".").pop().toLowerCase();
  if (ALLOWED_EXT.indexOf(ext) < 0) return "不支持的格式，仅支持 mp3 / ogg / wav / m4a";
  if (file.type && ALLOWED_MIME.indexOf(file.type.toLowerCase()) < 0) return "音频类型与扩展名不匹配，请换一个文件";
  if (file.size > UPLOAD_MAX) return "文件超过 10MB 上限，请压缩后再上传";
  if (!file.size) return "文件内容为空";
  return null;
}

function uploadFile(file, upEl) {
  const err = validateFile(file);
  if (err) { apiRef.showToast(err, 2400); return; }

  const progress = $(".au-progress", upEl);
  const bar = $(".au-progress__bar", upEl);
  const progressText = $(".au-progress__text", upEl);
  progress.hidden = false;
  bar.style.width = "0%";
  progressText.textContent = "0%";

  const fd = new FormData();
  fd.append("file", file);

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/asmr/uploads", true);
  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = Math.round((e.loaded / e.total) * 100);
    bar.style.width = pct + "%";
    progressText.textContent = pct + "%";
  };
  xhr.onload = async () => {
    let data = null;
    try { data = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
    if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) {
      progressText.textContent = "完成";
      apiRef.showToast("上传成功", 1400);
      await loadMine();
      refreshPanel();
    } else {
      progress.hidden = true;
      apiRef.showToast(data?.error || `上传失败（HTTP ${xhr.status}）`, 2600);
    }
  };
  xhr.onerror = () => {
    progress.hidden = true;
    apiRef.showToast("网络错误，上传失败", 2600);
  };
  xhr.send(fd);
}

function refreshPanel() {
  if (typeof apiRef.refreshPanel === "function") apiRef.refreshPanel();
  else if (typeof apiRef.setCategory === "function") apiRef.setCategory("mine");
}

/* ── 入口 ───────────────────────────────────────────────────────── */

export async function initUpload(api) {
  apiRef = api;
  ensureStyle();
  await refreshMe();
  api.setCategoryRenderer("mine", renderMine);
  await loadLibrary();
  await loadMine();
}
