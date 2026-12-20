/* ══════════════════════════════════════════════════════════════
 *  ZF ASMR —— 多人房间客户端模块（工单 #7 + #8）
 *
 *  职责：
 *    · 拉取并轮询公开房间目录（名称 / 人数上限 / 加密标记 / 作者）；
 *    · 创建房间（名称、人数上限 2~16、可选密码），创建者自动成为作者；
 *    · 加入加密房间时询问密码，失败展示服务端中文报错；
 *    · 成员列表实时同步；角色：author（作者，可推混音）/ listener（听者，仅订阅）；
 *    · 作者混音经本机 LiveKit 后端推一路立体声；听者独立 WebAudio 链播放，
 *      只调自己的左右耳与总音量；画面按作者下发的场景 / 工具状态重建；
 *    · 未登录时引导跳转 /voice/ 登录（含游客登录）；本机后端离线给中文降级提示，
 *      单人 / AI 模式不受影响。
 *
 *  样式：asmr/css/rooms.css；页面未引入时 initRooms 会自动注入 <link>。
 * ══════════════════════════════════════════════════════════════ */

const CSS_URL = new URL("../css/rooms.css", import.meta.url);
const LK_SDK_URL = "/voice/vendor/livekit-client.umd.js?v=20261219";
let cssInjected = false;
let sdkPromise = null;

function ensureCss() {
  if (cssInjected) return;
  cssInjected = true;
  const links = document.querySelectorAll('link[rel="stylesheet"]');
  for (const l of links) {
    if (l.href && new URL(l.href, location.href).href === CSS_URL.href) return;
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = CSS_URL.href;
  document.head.appendChild(link);
}

function loadSdk() {
  if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = LK_SDK_URL;
    s.onload = () => {
      if (window.LivekitClient) resolve(window.LivekitClient);
      else { sdkPromise = null; reject(new Error("多人音频组件加载失败")); }
    };
    s.onerror = () => {
      sdkPromise = null;
      reject(new Error("多人音频组件加载失败，请检查 livekit-client.umd.js"));
    };
    document.head.appendChild(s);
  });
  return sdkPromise;
}

function wsUrl(roomId, password) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let url = proto + "://" + location.host + "/api/asmr/rooms/" +
    encodeURIComponent(roomId) + "/ws";
  if (password) url += "?password=" + encodeURIComponent(password);
  return url;
}

/* ── 引擎音量包装（模块级单例）─────────────────────────────────
 * 无论进出房间多少次，都只包装一次 engine.setEarVolume / setMasterVolume；
 * 包装函数把当前音量应用到 audioVolWrap.sessions 里所有活跃会话的远端链。
 * 避免每进一次房就叠加一层包装、闭包引用旧 session。
 * ────────────────────────────────────────────────────────────── */
const audioVolWrap = {
  installed: false,
  engine: null,
  sessions: new Set()
};

function applyGain(node, value, ctx) {
  if (!node || !node.gain) return;
  try {
    if (ctx && typeof node.gain.setTargetAtTime === "function") {
      const t = typeof ctx.currentTime === "number" ? ctx.currentTime : 0;
      node.gain.setTargetAtTime(value, t, 0.02);
    } else {
      node.gain.value = value;
    }
  } catch (_) {
    try { node.gain.value = value; } catch (_) {}
  }
}

function ensureEngineVolumeWrap(engine) {
  if (!engine) return;
  if (audioVolWrap.installed && audioVolWrap.engine === engine) return;
  audioVolWrap.installed = true;
  audioVolWrap.engine = engine;
  const origEar = typeof engine.setEarVolume === "function"
    ? engine.setEarVolume.bind(engine) : null;
  const origMaster = typeof engine.setMasterVolume === "function"
    ? engine.setMasterVolume.bind(engine) : null;
  engine.setEarVolume = function (side, v) {
    if (origEar) origEar(side, v);
    const sgn = side === "L" ? "L" : "R";
    audioVolWrap.sessions.forEach((session) => {
      if (!session || !Array.isArray(session.remote)) return;
      const ctx = engine.ctx;
      session.remote.forEach((r) => {
        const node = sgn === "L" ? (r && r.gL) : (r && r.gR);
        applyGain(node, engine.earVolume[sgn], ctx);
      });
    });
  };
  engine.setMasterVolume = function (v) {
    if (origMaster) origMaster(v);
    audioVolWrap.sessions.forEach((session) => {
      if (!session || !Array.isArray(session.remote)) return;
      const ctx = engine.ctx;
      session.remote.forEach((r) => {
        applyGain(r && r.remoteMaster, engine.masterVolume, ctx);
      });
    });
  };
}

async function api(path, options) {
  const res = await fetch(path, Object.assign({ headers: {} }, options));
  let body = {};
  try { body = await res.json(); } catch (_) {}
  if (!res.ok) throw new Error(body.error || ("请求失败（" + res.status + "）"));
  return body;
}

function range(a, b) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

/**
 * 初始化多人房间栏。
 * @param {Object}   opts
 * @param {HTMLElement} opts.listEl   房间列表容器（必填）
 * @param {HTMLElement} [opts.createBtn] 「+」创建按钮
 * @param {Function} [opts.toast]    提示回调 (msg: string)
 * @param {Object}   [opts.me]       当前登录用户；未传时自行 GET /api/asmr/me
 * @param {Object}   [opts.api]      页面引擎 appApi（默认取 window.__asmr）
 * @param {Function} [opts.onJoin]    进房回调 (room, { self, members, ws, role })
 * @param {Function} [opts.onLeave]   出房回调 ()
 * @returns {{ refresh: Function, leave: Function, open: Function, current: Object|null }}
 */
export async function initRooms(opts = {}) {
  const { listEl, createBtn, toast } = opts;
  if (!listEl) throw new Error("initRooms: listEl 必填");
  ensureCss();

  const getApi = () => opts.api || window.__asmr || null;

  let me = opts.me || null;
  let current = null; // 会话对象，见 joinRoom
  let pollTimer = null;
  let snapshotTimer = null;
  let authorSync = null;
  let modalOpen = false;

  const notify = (msg) => {
    if (typeof toast === "function") toast(msg);
    else console.warn("[asmr-room]", msg);
  };

  // 全局 pointerdown（捕获）：听者/作者音频被自动播放策略阻塞时，用户随便点一下也能恢复。
  // 面板内按钮（解锁 / 重试 / 离开等）交给自身 click 处理，避免在 pointerdown 重建 DOM 丢失 click。
  const onGlobalPointerDown = (ev) => {
    const s = current;
    if (!s) return;
    if (!(s.audioBlocked || s.audioStatus === "blocked")) return;
    if (s.role !== "listener" && s.role !== "author") return;
    const t = ev && ev.target;
    if (t && typeof t.closest === "function" &&
        t.closest(".asmr-room-panel button, .asmr-room-audio-unlock, .asmr-room-audio-retry")) {
      return;
    }
    unlockAudio(s);
  };
  try {
    window.addEventListener("pointerdown", onGlobalPointerDown, true);
  } catch (_) {}

  listEl.classList.add("asmr-room-container");
  const listBox = document.createElement("div");
  listBox.className = "asmr-room-list";
  const panel = document.createElement("div");
  panel.className = "asmr-room-panel";
  panel.hidden = true;
  listEl.appendChild(listBox);
  listEl.appendChild(panel);

  /* ── 登录态 ─────────────────────────────────────────────── */
  async function refreshMe() {
    if (me) return me;
    try {
      const body = await api("/api/asmr/me");
      me = body.user || null;
    } catch (e) {
      if (e && /401|登录/.test(e.message)) me = null;
      else throw e;
    }
    return me;
  }

  /** 列表内「＋ 创建房间」按钮（移动端浮层内也能建房；与外部 createBtn 共用同一回调）。 */
  function buildAddButton() {
    const btn = document.createElement("button");
    btn.className = "asmr-room-add";
    btn.textContent = "＋ 创建房间";
    btn.addEventListener("click", onCreateClick);
    return btn;
  }

  /* ── 房间列表渲染 ────────────────────────────────────────── */
  function renderRooms(rooms) {
    listBox.innerHTML = "";

    if (!me) {
      const login = document.createElement("div");
      login.className = "asmr-room-login";
      login.textContent = "请先登录 ZF 语音后浏览多人房间（可使用游客登录）";
      const a = document.createElement("a");
      a.className = "asmr-room-login-link";
      a.href = "/voice/?next=" + encodeURIComponent("/asmr/");
      a.textContent = "前往登录 →";
      login.appendChild(a);
      listBox.appendChild(login);
      return;
    }

    listBox.appendChild(buildAddButton());

    if (!rooms || !rooms.length) {
      const empty = document.createElement("div");
      empty.className = "asmr-room-empty";
      empty.textContent = "当前没有公开房间，点「+」创建一间吧";
      listBox.appendChild(empty);
      return;
    }

    rooms.forEach((room) => {
      const item = document.createElement("div");
      item.className = "asmr-room-item";
      item.dataset.id = room.id;
      if (current && current.room.id === room.id) item.classList.add("asmr-room-current");

      const top = document.createElement("div");
      top.className = "asmr-room-item-top";
      const name = document.createElement("span");
      name.className = "asmr-room-name";
      name.textContent = room.name;
      top.appendChild(name);
      if (room.locked) {
        const lock = document.createElement("span");
        lock.className = "asmr-room-lock";
        lock.textContent = "🔒";
        top.appendChild(lock);
      }

      const meta = document.createElement("div");
      meta.className = "asmr-room-item-meta";
      const count = document.createElement("span");
      count.className = "asmr-room-count";
      count.textContent = (room.online || 0) + "/" + room.maxMembers;
      const author = document.createElement("span");
      author.className = "asmr-room-author";
      author.textContent = room.authorName || "匿名";
      meta.appendChild(count);
      meta.appendChild(author);

      item.appendChild(top);
      item.appendChild(meta);
      item.addEventListener("click", () => onItemClick(room));
      listBox.appendChild(item);
    });
  }

  async function loadRooms() {
    try {
      await refreshMe();
      if (!me) { renderRooms([]); return; }
      const body = await api("/api/asmr/rooms");
      renderRooms(body.rooms || []);
    } catch (e) {
      if (!me) { renderRooms([]); return; }
      notify(e.message || "加载房间列表失败");
    }
  }

  /* ── 弹窗（创建 / 密码）──────────────────────────────────── */
  function openModal({ title, fields, submitLabel }) {
    return new Promise((resolve) => {
      modalOpen = true;
      const backdrop = document.createElement("div");
      backdrop.className = "asmr-room-modal-backdrop";
      const modal = document.createElement("div");
      modal.className = "asmr-room-modal";

      const h = document.createElement("div");
      h.className = "asmr-room-modal-title";
      h.textContent = title;
      modal.appendChild(h);

      const inputs = {};
      fields.forEach((f) => {
        const wrap = document.createElement("div");
        wrap.className = "asmr-room-field";
        const label = document.createElement("label");
        label.textContent = f.label;
        wrap.appendChild(label);

        let input;
        if (f.type === "select") {
          input = document.createElement("select");
          f.options.forEach((o) => {
            const opt = document.createElement("option");
            opt.value = String(o.value);
            opt.textContent = o.label;
            input.appendChild(opt);
          });
        } else {
          input = document.createElement("input");
          input.type = f.type || "text";
          input.placeholder = f.placeholder || "";
          if (f.min != null) input.min = f.min;
          if (f.max != null) input.max = f.max;
        }
        if (f.value != null) input.value = f.value;
        wrap.appendChild(input);

        if (f.hint) {
          const hint = document.createElement("div");
          hint.className = "asmr-room-hint";
          hint.textContent = f.hint;
          wrap.appendChild(hint);
        }
        modal.appendChild(wrap);
        inputs[f.key] = input;
      });

      const actions = document.createElement("div");
      actions.className = "asmr-room-modal-actions";
      const cancel = document.createElement("button");
      cancel.className = "asmr-room-btn asmr-room-btn-cancel";
      cancel.textContent = "取消";
      const submit = document.createElement("button");
      submit.className = "asmr-room-btn asmr-room-btn-primary";
      submit.textContent = submitLabel;
      actions.appendChild(cancel);
      actions.appendChild(submit);
      modal.appendChild(actions);

      backdrop.appendChild(modal);
      document.body.appendChild(backdrop);

      const close = () => { backdrop.remove(); modalOpen = false; };
      cancel.addEventListener("click", () => { resolve(null); close(); });
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) { resolve(null); close(); }
      });
      submit.addEventListener("click", () => {
        const values = {};
        for (const k of Object.keys(inputs)) values[k] = inputs[k].value.trim();
        primeAudio(); // 提交点击同样是用户手势：尽量解锁音频
        resolve(values);
        close();
      });
      modal.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit.click();
      });
    });
  }

  function askPassword(roomName) {
    return openModal({
      title: "加入加密房间 · " + roomName,
      submitLabel: "加入",
      fields: [{
        key: "password", label: "房间密码", type: "password",
        placeholder: "请输入房间密码"
      }]
    }).then((v) => (v === null ? null : v.password));
  }

  /** 通用二次确认弹窗（沿用 .asmr-room-modal 风格）。resolve(true/false)。 */
  function openConfirm({ title, body, confirmLabel, cancelLabel, danger }) {
    return new Promise((resolve) => {
      modalOpen = true;
      const backdrop = document.createElement("div");
      backdrop.className = "asmr-room-modal-backdrop";
      const modal = document.createElement("div");
      modal.className = "asmr-room-modal asmr-room-confirm-modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");

      const h = document.createElement("div");
      h.className = "asmr-room-modal-title";
      h.textContent = title;
      modal.appendChild(h);

      const b = document.createElement("div");
      b.className = "asmr-room-confirm-body";
      b.textContent = body;
      modal.appendChild(b);

      const actions = document.createElement("div");
      actions.className = "asmr-room-modal-actions asmr-room-confirm-actions";
      const cancel = document.createElement("button");
      cancel.className = "asmr-room-btn asmr-room-btn-cancel";
      cancel.textContent = cancelLabel || "取消";
      const ok = document.createElement("button");
      ok.className = "asmr-room-btn " + (danger ? "asmr-room-btn-danger" : "asmr-room-btn-primary");
      ok.textContent = confirmLabel || "确定";
      actions.appendChild(cancel);
      actions.appendChild(ok);
      modal.appendChild(actions);
      backdrop.appendChild(modal);
      document.body.appendChild(backdrop);

      let done = false;
      const onKey = (e) => { if (e.key === "Escape") close(false); };
      const close = (result) => {
        if (done) return;
        done = true;
        try { document.removeEventListener("keydown", onKey); } catch (_) {}
        try { backdrop.remove(); } catch (_) {}
        modalOpen = false;
        resolve(result);
      };
      document.addEventListener("keydown", onKey);
      cancel.addEventListener("click", () => close(false));
      ok.addEventListener("click", () => close(true));
      backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(false); });
      try { ok.focus(); } catch (_) {}
    });
  }

  /** 乐观地从房间列表移除指定房间条目（不触发网络请求）。 */
  function removeRoomItem(roomId) {
    if (roomId == null || roomId === "") return;
    const id = String(roomId);
    listBox.querySelectorAll(".asmr-room-item").forEach((el) => {
      if (el.dataset && el.dataset.id === id) el.remove();
    });
  }

  function clearCloseTimer(session) {
    if (session && session.closeTimer) {
      clearTimeout(session.closeTimer);
      session.closeTimer = null;
    }
  }

  /* ── 多人音频（#8）───────────────────────────────────────── */

  const DEFAULT_AUDIO_OFFLINE =
    "本机语音后端离线，暂时无法进行多人音频；单人 / AI 模式不受影响";

  // 房间音频（LiveKit）连接参数：自建 LiveKit 走家里宽带的 Cloudflare 隧道，
  // 信令握手偶发 10s+，SDK 默认 15s 超时太紧；放宽并把可重试错误自动重连。
  const AUDIO_CONNECT_ATTEMPTS = 3;
  const AUDIO_CONNECT_TIMEOUT_MS = 30000;
  const AUDIO_PEER_TIMEOUT_MS = 25000;

  /**
   * 把 LiveKit connect 抛出的错误翻译成可操作的中文提示，并判断是否值得自动重试。
   * ConnectionErrorReason: 0=NotAllowed 1=ServerUnreachable 2=InternalError 3=Cancelled。
   */
  function describeAudioConnectError(err) {
    const msg = err && err.message ? String(err.message) : "";
    const low = msg.toLowerCase();
    const reason = err && typeof err.reason === "number" ? err.reason : null;
    if (/duplicate[ _]?identity/.test(low)) {
      return { retryable: false, message: "当前账号已在其他页面或设备进入房间，请关闭重复窗口后重试" };
    }
    if (/timed out|timeout/.test(low)) {
      return { retryable: true, message: "连接房间音频超时，音频服务器响应过慢，请检查网络后重试" };
    }
    if (reason === 0 ||
        /invalid token|permission|not allowed|unauthorized|expired|rejected/.test(low)) {
      return { retryable: false, message: "进入房间音频被拒绝（登录状态或权限异常），请刷新页面后重试" };
    }
    if (/could not establish signal|failed to fetch|network|websocket|connection/.test(low) || reason === 1) {
      return { retryable: true, message: "无法连接房间音频服务器，请检查网络后重试" };
    }
    return { retryable: true, message: "连接房间音频失败，请点击重试" };
  }

  /**
   * 统一更新音频状态并重绘面板。
   * status: "idle" | "connecting" | "live" | "blocked" | "failed" | "no-track"
   * 仅状态发生变化或在调用方明确需要时调用 renderPanel()。
   */
  function setAudioState(session, status, error) {
    if (!session) return;
    const changed = session.audioStatus !== status ||
      (session.audioError || null) !== (error || null);
    session.audioStatus = status;
    session.audioError = error || null;
    session.audioFailed = status === "failed";
    session.audioBlocked = status === "blocked";
    if (changed && current === session) renderPanel();
  }

  /** 在用户点击手势内尽快解锁 WebAudio（浏览器自动播放策略要求）。 */
  function primeAudio() {
    const engine = getApi() && getApi().engine;
    if (!engine) return;
    try { if (typeof engine.ensure === "function") engine.ensure(); } catch (_) {}
    try {
      if (typeof engine.resume === "function") {
        const p = engine.resume();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch (_) {}
  }

  /** 监听当前 AudioContext 的 statechange：变为 running 时清除 blocked / 重绘。 */
  function unbindCtxState(session) {
    const h = session && session.ctxStateHandler;
    if (!h) return;
    try {
      if (h.ctx && h.ctx.onstatechange === h.onState) h.ctx.onstatechange = null;
    } catch (_) {}
    session.ctxStateHandler = null;
  }

  function bindCtxState(session) {
    if (!session) return;
    const engine = getApi() && getApi().engine;
    const ctx = engine && engine.ctx;
    if (!ctx) return;
    if (session.ctxStateHandler && session.ctxStateHandler.ctx === ctx) return;
    if (session.ctxStateHandler) unbindCtxState(session);
    const onState = () => {
      if (current !== session) return;
      if (ctx.state === "running") {
        if (session.audioBlocked || session.audioStatus === "blocked") {
          session.audioBlocked = false;
          if (session.audioStatus === "blocked") {
            session.audioStatus = session.lkRoom ? "live" : "idle";
            session.audioFailed = false;
          }
          renderPanel();
        }
      } else if (session.lkRoom && session.audioStatus === "live") {
        session.audioBlocked = true;
        session.audioStatus = "blocked";
        renderPanel();
      }
    };
    try { ctx.onstatechange = onState; } catch (_) {}
    session.ctxStateHandler = { ctx, onState };
  }

  /**
   * 解锁房间音频（用户手势内调用）：
   * 同步触发 engine.resume() 与 lkRoom.startAudio()，清 blocked 并重绘；
   * 若异步 resume 后仍非 running，则回退标记为 blocked（方便用户再点）。
   */
  async function unlockAudio(session) {
    if (!session || current !== session || session.audioUnlocking) return;
    const gen = session.audioGen;
    const wasBlocked = session.audioBlocked || session.audioStatus === "blocked";
    if (!wasBlocked) return;
    session.audioUnlocking = true;
    const engine = getApi() && getApi().engine;
    let resumePromise = null;
    try {
      if (engine && typeof engine.resume === "function") {
        resumePromise = engine.resume();
        if (resumePromise && typeof resumePromise.catch === "function") {
          resumePromise.catch(() => {});
        }
      }
    } catch (_) {}
    try {
      const lk = session.lkRoom;
      if (lk && typeof lk.startAudio === "function") {
        const p = lk.startAudio();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch (_) {}
    // 用户点击手势内重试被拦截的静音解码驱动元素
    let driversPromise = Promise.resolve(true);
    try {
      const list = Array.isArray(session.remote) ? session.remote : [];
      driversPromise = Promise.all(list.map((r) => primeRemoteAudioDriver(r && r.audioEl)))
        .then((arr) => arr.every(Boolean), () => false);
    } catch (_) {}
    session.audioBlocked = false;
    if (session.audioStatus === "blocked") {
      session.audioStatus = session.lkRoom ? "live" : "idle";
      session.audioFailed = false;
    }
    renderPanel();
    try { if (resumePromise && typeof resumePromise.then === "function") await resumePromise; } catch (_) {}
    if (engine && typeof engine.resume === "function" && !resumePromise) {
      try { await engine.resume(); } catch (_) {}
    }
    let driversOk = true;
    try { driversOk = await driversPromise; } catch (_) { driversOk = false; }
    session.audioUnlocking = false;
    if (current !== session || gen !== session.audioGen) return;
    const ctx = engine && engine.ctx;
    if (session.audioStatus !== "failed" &&
        ((ctx && ctx.state !== "running") || !driversOk)) {
      session.audioBlocked = true;
      session.audioStatus = "blocked";
      renderPanel();
    }
  }

  /** 失败重试：完整清理后重新取 token / 建链；防并发（audioBusy + audioGen）。 */
  function retryAudio(session) {
    if (!session || current !== session) return;
    if (session.audioBusy) return;
    teardownAudio(session);
    setupAudio(session);
  }

  /** 角色变化后重建音频：重新取 token（canPublish 可能已改变）并重新连接。 */
  function refreshAudioForRole(session) {
    if (!session || current !== session) return;
    teardownAudio(session);
    setupAudio(session);
  }

  /**
   * 远端音轨“解码驱动”：隐藏静音 <audio> 元素。
   * Chrome 的 WebRTC 接收端只有在远端音轨被某个 HTMLMediaElement 持续播放时才会驱动音频解码；
   * 只建 WebAudio 的 MediaStreamAudioSourceNode 时 RTP 包会到达，但 totalSamplesReceived 恒为 0，
   * 听者端听到的是一片静音。这里用 muted + volume 0 的隐藏元素触发解码（静音元素允许自动播放），
   * 实际声音仍只走上面的 WebAudio 左右耳 / 总音量链，不会双份出声；
   * 不使用 track.attach()，避免 LiveKit startAudio() 把它取消静音后原生叠加播放。
   */
  function createRemoteAudioDriver() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
    let el = null;
    try {
      el = document.createElement("audio");
      el.autoplay = true;
      el.playsInline = true;
      if ("muted" in el) el.muted = true;
      el.volume = 0;
      el.setAttribute("aria-hidden", "true");
      if (el.dataset) el.dataset.asmrRemote = "1";
      if (el.style) el.style.display = "none";
    } catch (_) { return null; }
    return el;
  }

  function primeRemoteAudioDriver(el) {
    if (!el) return Promise.resolve(true);
    try {
      const p = el.play();
      if (p && typeof p.then === "function") {
        return p.then(() => true, () => false);
      }
      return Promise.resolve(el.paused === false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function startRemoteAudioDriver(el, mst) {
    if (!el || !mst) return Promise.resolve(true);
    try {
      el.srcObject = new MediaStream([mst]);
      const host = document.body || document.documentElement;
      if (host && !el.parentNode) host.appendChild(el);
    } catch (_) {
      return Promise.resolve(false);
    }
    return primeRemoteAudioDriver(el);
  }

  function destroyRemoteAudioDriver(el) {
    if (!el) return;
    try { el.pause(); } catch (_) {}
    try { el.srcObject = null; } catch (_) {}
    try { el.remove(); } catch (_) {}
  }

  function destroyRemoteNodes(r) {
    if (!r) return;
    try {
      if (r.source) r.source.disconnect();
      if (r.splitter) r.splitter.disconnect();
      if (r.gL) r.gL.disconnect();
      if (r.gR) r.gR.disconnect();
      if (r.merger) r.merger.disconnect();
      if (r.remoteMaster) r.remoteMaster.disconnect();
    } catch (_) {}
    destroyRemoteAudioDriver(r.audioEl);
  }

  /** 把远端 Track 接进听者独立 WebAudio 链：source → splitter → 左右耳增益 → 总音量 → destination。 */
  async function attachRemote(session, track) {
    if (!session || current !== session) return;
    const gen = session.audioGen;
    const appApi = getApi();
    const engine = appApi && appApi.engine;
    if (!engine || !track) return;
    if (track.kind && track.kind !== "audio") return; // 多人房间只订阅作者混音音轨
    const mst = track.mediaStreamTrack;
    if (!mst) {
      if (session.audioStatus !== "failed") {
        setAudioState(session, "no-track", "未收到可播放的远端音轨，请点击重试");
      }
      return;
    }
    // 防重：同一 Track / 同一底层 MediaStreamTrack 只建一条链
    if (session.remote.some((r) => r.track === track || r.mediaStreamTrack === mst)) return;

    try { await engine.resume(); } catch (_) {}
    if (current !== session || gen !== session.audioGen) return;
    if (session.remote.some((r) => r.track === track || r.mediaStreamTrack === mst)) return;

    let ctx;
    try { ctx = engine.ensure(); } catch (e) {
      if (current !== session) return;
      setAudioState(session, "failed", (e && e.message) || "当前浏览器不支持 Web Audio");
      return;
    }
    if (!ctx) return;

    let nodes, driverReady = Promise.resolve(true);
    try {
      const source = ctx.createMediaStreamSource(new MediaStream([mst]));
      const splitter = ctx.createChannelSplitter(2);
      const gL = ctx.createGain();
      const gR = ctx.createGain();
      const merger = ctx.createChannelMerger(2);
      const remoteMaster = ctx.createGain();
      gL.gain.value = engine.earVolume.L;
      gR.gain.value = engine.earVolume.R;
      remoteMaster.gain.value = engine.masterVolume;
      source.connect(splitter);
      splitter.connect(gL, 0, 0);
      splitter.connect(gR, 1, 0);
      gL.connect(merger, 0, 0);
      gR.connect(merger, 0, 1);
      merger.connect(remoteMaster);
      remoteMaster.connect(ctx.destination);
      // 静音驱动元素：让 Chrome 真正解码远端 RTP；实际出声仍走上面这条 WebAudio 链
      const audioEl = createRemoteAudioDriver();
      nodes = { track, mediaStreamTrack: mst, source, splitter, gL, gR, merger, remoteMaster, audioEl };
      driverReady = startRemoteAudioDriver(audioEl, mst);
    } catch (e) {
      if (current !== session) return;
      setAudioState(session, "failed", "远端音轨接入失败，请点击重试");
      return;
    }

    session.remote.push(nodes);
    ensureEngineVolumeWrap(engine);
    audioVolWrap.sessions.add(session);
    session.engineWrapped = true; // 兼容字段：表示本会话已接入音量包装
    bindCtxState(session);

    // LiveKit 的 startAudio() 需在用户手势内；此处尽力尝试，失败不阻塞
    try {
      const lk = session.lkRoom;
      if (lk && typeof lk.startAudio === "function") {
        const p = lk.startAudio();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch (_) {}

    if (ctx.state !== "running") {
      setAudioState(session, "blocked", null);
    } else {
      setAudioState(session, "live", null);
    }
    // 极少数环境静音元素也被自动播放策略拦截：回退到 blocked，由用户点击手势重试 play
    driverReady.then((ok) => {
      if (!ok && current === session && gen === session.audioGen &&
          session.audioStatus !== "failed" && session.audioStatus !== "blocked") {
        session.audioBlocked = true;
        setAudioState(session, "blocked", null);
      }
    });
    // 状态可能未变（如 live → live 新订阅音轨），但仍需重绘以去掉「等待作者开启声音」
    if (current === session) renderPanel();
  }

  function detachRemote(session, track) {
    if (!session || !Array.isArray(session.remote)) return;
    const idx = session.remote.findIndex((r) =>
      r.track === track ||
      (track && r.mediaStreamTrack && r.mediaStreamTrack === track.mediaStreamTrack));
    if (idx < 0) return;
    const r = session.remote.splice(idx, 1)[0];
    destroyRemoteNodes(r);
  }

  /** 作者侧：取 engine.master 整条混音推一路立体声（dest 是终点，不回采，无回声/翻倍）。 */
  async function publishLocalMix(session, gen) {
    if (!session || current !== session || !session.lkRoom) return false;
    if (gen != null && gen !== session.audioGen) return false;
    if (!session.canPublish) return false;
    const engine = getApi() && getApi().engine;
    if (!engine) return false;
    if (session.localTrack && session.localDest) return true; // 防重：已推流
    const publishFailMsg = "本地混音推流失败，请检查本机语音后端";
    try { await engine.resume(); } catch (_) {}
    if (current !== session || !session.lkRoom || (gen != null && gen !== session.audioGen)) return false;

    const lk = session.lkRoom;
    let dest, track;
    try {
      const ctx = engine.ensure();
      if (!ctx || !engine.master) throw new Error("no master");
      dest = ctx.createMediaStreamDestination();
      const tracks = dest.stream && typeof dest.stream.getAudioTracks === "function"
        ? dest.stream.getAudioTracks() : [];
      track = tracks && tracks[0];
      if (!track) throw new Error("no track");
    } catch (e) {
      if (current === session && (gen == null || gen === session.audioGen)) {
        setAudioState(session, "failed", publishFailMsg);
        notify(publishFailMsg);
      }
      return false;
    }

    let linked = false;
    try {
      engine.master.connect(dest);
      linked = true;
      await lk.localParticipant.publishTrack(track, {
        name: "asmr-mix", audioBitrate: 96, dtx: false
      });
    } catch (e) {
      if (linked) { try { engine.master.disconnect(dest); } catch (_) {} }
      session.localDest = null;
      session.localTrack = null;
      if (current !== session || (gen != null && gen !== session.audioGen)) return false;
      setAudioState(session, "failed", publishFailMsg);
      notify(publishFailMsg);
      return false;
    }

    if (current !== session || (gen != null && gen !== session.audioGen)) {
      // 推流途中已被 teardown / 重试 / 切换角色：清理本次推流，避免泄漏
      try { engine.master.disconnect(dest); } catch (_) {}
      try { lk.localParticipant.unpublishTrack(track, false); } catch (_) {}
      return false;
    }
    session.localDest = dest;
    session.localTrack = track;
    return true;
  }

  /**
   * 建立房间音频连接：取 token → 加载 SDK → 连接 LiveKit → （作者）推本地混音。
   * 并发保护：每次调用递增 audioGen；异步返回后若已被 teardown / 重试 / 离房，
   * 则清理本次创建的 lkRoom 并返回，避免旧连接泄漏。
   */
  async function setupAudio(session) {
    if (!session) return;
    const gen = ++session.audioGen;
    session.audioBusy = true;
    session.audioRetry = null;
    if (current === session) {
      session.audioError = null;
      session.audioStatus = "connecting";
      session.audioFailed = false;
      session.audioBlocked = false;
      renderPanel();
    }
    const stale = () => gen !== session.audioGen || current !== session;
    const cleanupRoom = (room, handlers) => {
      if (!room) return;
      try {
        if (handlers && typeof room.off === "function") {
          handlers.forEach(({ ev, cb }) => { try { room.off(ev, cb); } catch (_) {} });
        }
        if (typeof room.disconnect === "function") room.disconnect();
      } catch (_) {}
      if (session.lkRoom === room) {
        session.lkRoom = null;
        session.lkHandlers = null;
      }
    };
    const fail = (message, notifyMsg) => {
      if (stale()) return;
      session.audioRetry = null;
      setAudioState(session, "failed", message);
      notify(notifyMsg || message);
    };

    try {
      // 1) 取 LiveKit token（后端返回 token / url / canPublish）
      let body;
      try {
        body = await api(
          `/api/asmr/rooms/${encodeURIComponent(session.room.id)}/livekit-token`,
          { method: "POST" }
        );
      } catch (e) {
        if (stale()) return;
        const raw = e && e.message ? String(e.message) : "";
        const friendly = raw && !/failed to fetch|network|load failed|fetch/i.test(raw)
          ? raw : DEFAULT_AUDIO_OFFLINE;
        fail(friendly, friendly);
        return;
      }
      if (stale()) return;
      if (!body || !body.token || !body.url) {
        fail(DEFAULT_AUDIO_OFFLINE, DEFAULT_AUDIO_OFFLINE);
        return;
      }
      session.canPublish = !!body.canPublish;

      // 2) 加载 LiveKit SDK
      let SDK;
      try {
        SDK = await loadSdk();
      } catch (e) {
        if (stale()) return;
        const msg = (e && e.message) || "多人音频组件加载失败";
        fail(msg, msg);
        return;
      }
      if (stale()) return;
      if (!SDK || !SDK.Room) {
        fail("多人音频组件加载失败", "多人音频组件加载失败");
        return;
      }

      // 3) 新建 Room 并注册事件（事件名存在性判断）；连接带超时放宽 + 自动重试
      const ev = SDK.RoomEvent || {};
      let lastErr = null;
      for (let attempt = 0; attempt < AUDIO_CONNECT_ATTEMPTS; attempt++) {
        if (stale()) return;
        if (attempt > 0) {
          session.audioRetry = { attempt: attempt + 1, max: AUDIO_CONNECT_ATTEMPTS };
          if (current === session) renderPanel();
          await new Promise((r) => setTimeout(r, attempt === 1 ? 1200 : 2600));
          if (stale()) return;
        }
        let room = null;
        try {
          room = new SDK.Room({
            adaptiveStream: true,
            dynacast: true,
            websocketTimeout: AUDIO_CONNECT_TIMEOUT_MS,
            peerConnectionTimeout: AUDIO_PEER_TIMEOUT_MS,
            maxRetries: 2
          });
        } catch (e) {
          lastErr = e;
          break; // Room 都构造不出来，重试无意义
        }
        const handlers = [];
        const bind = (name, fn) => {
          if (!name || typeof room.on !== "function") return;
          room.on(name, fn);
          handlers.push({ ev: name, cb: fn });
        };
        bind(ev.TrackSubscribed, (track) => {
          if (gen !== session.audioGen || current !== session) return;
          attachRemote(session, track);
        });
        bind(ev.TrackUnsubscribed, (track) => {
          if (gen !== session.audioGen || current !== session) return;
          detachRemote(session, track);
          if (current === session) renderPanel();
        });
        bind(ev.TrackSubscriptionFailed, () => {
          if (gen !== session.audioGen || current !== session) return;
          if (session.audioTearingDown || session.intentional) return;
          setAudioState(session, "failed", "订阅作者音频失败，请点击重试");
          notify("订阅房间音频失败，请点击「重试音频」");
        });
        bind(ev.Disconnected, () => {
          if (gen !== session.audioGen || current !== session) return;
          if (session.audioTearingDown || session.intentional) return;
          if (session.audioStatus === "failed") return;
          setAudioState(session, "failed", "与房间音频服务的连接已断开");
          notify("房间音频连接已断开，请点击「重试音频」");
        });
        session.lkRoom = room;
        session.lkHandlers = handlers;

        // 4) 连接（失败则销毁本次 Room，按错误类型决定是否重试）
        try {
          await room.connect(body.url, body.token);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          cleanupRoom(room, handlers);
          if (stale()) return;
          const info = describeAudioConnectError(e);
          if (!info.retryable) {
            fail(info.message, info.message);
            return;
          }
        }
      }
      if (!session.lkRoom || lastErr) {
        const info = describeAudioConnectError(lastErr);
        const suffix = AUDIO_CONNECT_ATTEMPTS > 1 ? `（已自动重试 ${AUDIO_CONNECT_ATTEMPTS - 1} 次）` : "";
        fail(info.message + suffix, info.message + suffix);
        return;
      }
      session.audioRetry = null;
      if (stale()) {
        // 已被 teardown / 重试 / 离房 / 角色切换：清理本次连接
        cleanupRoom(session.lkRoom, session.lkHandlers);
        return;
      }

      // 5) 作者：推本地混音；听者：不需要
      if (session.canPublish) {
        await publishLocalMix(session, gen);
        if (stale()) return;
      }
      if (session.audioStatus === "failed") { renderPanel(); return; }

      // 6) 连接成功：绑定 ctx statechange，按 AudioContext 状态标记 live / blocked
      const engine = getApi() && getApi().engine;
      if (engine) ensureEngineVolumeWrap(engine);
      bindCtxState(session);
      const ctx = engine && engine.ctx;
      if (ctx && ctx.state !== "running") {
        setAudioState(session, "blocked", null);
      } else {
        setAudioState(session, "live", null);
      }
    } catch (e) {
      if (stale()) return;
      cleanupRoom(session.lkRoom, session.lkHandlers);
      const detail = e && e.message ? String(e.message).slice(0, 80) : "未知错误";
      const msg = "房间音频初始化异常：" + detail;
      fail(msg, "房间音频初始化失败，请点击「重试音频」");
    } finally {
      if (gen === session.audioGen) {
        session.audioBusy = false;
        // 失败态在 busy 置 false 前已渲染过一次，这里补一次以启用「重试音频」按钮
        if (current === session) renderPanel();
      }
    }
  }

  function teardownAudio(session) {
    if (!session) return;
    session.audioGen = (session.audioGen || 0) + 1; // 使进行中的 setupAudio / publish 失效
    session.audioTearingDown = true;
    session.audioBlocked = false;
    session.audioUnlocking = false;
    session.audioRetry = null;
    try {
      const engine = getApi() && getApi().engine;
      if (engine && engine.master && session.localDest) {
        try { engine.master.disconnect(session.localDest); } catch (_) {}
      }
      const lk = session.lkRoom;
      if (lk) {
        const lp = lk.localParticipant;
        if (lp && session.localTrack) {
          try { lp.unpublishTrack(session.localTrack, false); } catch (_) {}
        }
        if (session.lkHandlers) {
          session.lkHandlers.forEach(({ ev, cb }) => {
            try {
              if (typeof lk.off === "function") lk.off(ev, cb);
              else if (typeof lk.removeListener === "function") lk.removeListener(ev, cb);
            } catch (_) {}
          });
        }
        session.lkHandlers = null;
        try { if (typeof lk.disconnect === "function") lk.disconnect(); } catch (_) {}
      }
    } catch (_) {}
    if (Array.isArray(session.remote)) {
      session.remote.forEach((r) => destroyRemoteNodes(r));
    }
    audioVolWrap.sessions.delete(session);
    unbindCtxState(session);
    session.remote = [];
    session.lkRoom = null;
    session.lkHandlers = null;
    session.localDest = null;
    session.localTrack = null;
    session.canPublish = false;
    session.audioTearingDown = false;
  }

  const NUM_EPS = 1e-6;

  function numOr(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  }

  function clamp01(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : (n > 1 ? 1 : n);
  }

  function currentSceneId(appApi) {
    return appApi && appApi.state && appApi.state.scene && appApi.state.scene.current
      ? appApi.state.scene.current.id : null;
  }

  /**
   * 应用作者状态快照。
   * · 作者：整包应用（clearPlaced + 场景 + 逐个真实 placeTool），用于初次 / 角色切换；
   * · 听者：增量 diff —— 不 clearPlaced、场景不同才切换（不重播转场）、
   *   按 uid 只增删改变化项（placeTool mirror:true / updatePlaced / removePlaced），
   *   最后统一交给 appApi.applyAuthorMirror 处理光标 / 幽灵条 / 只读弹窗 / 高亮。
   */
  function applyAuthorState(session, state) {
    const appApi = getApi();
    if (!appApi || !state) return;
    const asListener = session.role !== "author";

    if (!asListener) {
      appApi.clearPlaced();
      if (state.sceneId && currentSceneId(appApi) !== state.sceneId &&
          typeof appApi.setSceneById === "function") {
        appApi.setSceneById(state.sceneId);
      }
      (state.tools || []).forEach((t) => {
        if (!t || !t.toolId) return;
        const h = appApi.placeTool(t.toolId, numOr(t.x, 0.5), numOr(t.y, 0.5), {
          uid: t.uid,
          volume: t.volume, speed: t.speed, pan: t.pan,
          variant: t.variant, on: t.on
        });
        if (h && !t.on) {
          try { h.setOn(false); } catch (_) {}
        }
      });
      if (typeof appApi.applyAuthorMirror === "function") {
        try { appApi.applyAuthorMirror(null); } catch (_) {}
      }
      return;
    }

    /* ── 听者：增量同步 ───────────────────────────────────── */
    // 1) 场景：仅当快照指定了场景且与当前不同才切换
    if (state.sceneId && currentSceneId(appApi) !== state.sceneId &&
        typeof appApi.setSceneById === "function") {
      try { appApi.setSceneById(state.sceneId); } catch (_) {}
    }

    // 2) 快照工具按 uid 建索引（忽略脏项；无 uid 的项跳过，服务端 normalize 会补 uid）
    const incoming = new Map();
    (state.tools || []).forEach((t) => {
      if (!t || !t.toolId) return;
      if (t.uid == null || t.uid === "") return;
      incoming.set(String(t.uid), t);
    });

    const placed = appApi.state && Array.isArray(appApi.state.placed)
      ? appApi.state.placed.slice() : [];
    const placedByUid = new Map();
    placed.forEach((item) => {
      if (item && item.uid != null) placedByUid.set(String(item.uid), item);
    });

    // 3) 快照中已不存在的项 → 静默移除（含 DOM 高亮）
    placedByUid.forEach((item, uid) => {
      if (incoming.has(uid)) return;
      if (typeof appApi.removePlaced === "function") {
        try { appApi.removePlaced(uid); } catch (_) {}
      } else {
        // 兜底：无 removePlaced 时只能整包重建
        try { appApi.clearPlaced(); } catch (_) {}
      }
    });

    // 4) 新增 / 原地更新
    const needRebuild = typeof appApi.removePlaced !== "function" &&
      placed.some((item) => item && item.uid != null && !incoming.has(String(item.uid)));
    if (needRebuild) {
      // 极端兜底：clearPlaced 后全部按 mirror 重新放置
      try { appApi.clearPlaced(); } catch (_) {}
      incoming.forEach((t) => {
        const h = appApi.placeTool(t.toolId, numOr(t.x, 0.5), numOr(t.y, 0.5), {
          uid: t.uid, on: !!t.on, volume: 0, speed: t.speed, pan: t.pan,
          variant: t.variant, mirror: true
        });
        if (h && typeof h.setVolume === "function") {
          try { h.setVolume(0); } catch (_) {}
        }
      });
    } else {
      incoming.forEach((t, uid) => {
        const item = placedByUid.get(uid);
        if (!item) {
          const h = appApi.placeTool(t.toolId, numOr(t.x, 0.5), numOr(t.y, 0.5), {
            uid: t.uid,
            on: !!t.on,
            volume: 0,
            speed: t.speed,
            pan: t.pan,
            variant: t.variant,
            mirror: true
          });
          if (h && typeof h.setVolume === "function") {
            try { h.setVolume(0); } catch (_) {} // mirror 已强制 0，双保险
          }
          return;
        }
        const chain = item.chain || {};
        const patch = {};
        let dirty = false;

        if ((!!t.on) !== (!!item.on)) {
          patch.on = !!t.on;
          dirty = true;
        }
        const ix = Number(item.x);
        if (Number.isFinite(ix)) {
          const tx = numOr(t.x, ix);
          if (Math.abs(tx - ix) > NUM_EPS) { patch.x = tx; dirty = true; }
        }
        const iy = Number(item.y);
        if (Number.isFinite(iy)) {
          const ty = numOr(t.y, iy);
          if (Math.abs(ty - iy) > NUM_EPS) { patch.y = ty; dirty = true; }
        }
        const speed = numOr(t.speed, 1);
        if (Math.abs(speed - numOr(chain.speed, 1)) > NUM_EPS) {
          patch.speed = speed;
          dirty = true;
        }
        const pan = numOr(t.pan, 0);
        if (Math.abs(pan - numOr(chain.pan, 0)) > NUM_EPS) {
          patch.pan = pan;
          dirty = true;
        }
        const variant = String(t.variant || "");
        if (variant !== String(chain.variant || "")) {
          patch.variant = variant;
          dirty = true;
        }
        if (dirty && typeof appApi.updatePlaced === "function") {
          try {
            appApi.updatePlaced(item.uid != null ? item.uid : t.uid, patch);
          } catch (_) {}
        }
      });
    }

    // 5) 镜像渲染（分类跟随 / 光标 / 幽灵条 / 只读弹窗 / 顶部状态 / 卡片高亮）
    if (typeof appApi.applyAuthorMirror === "function") {
      try { appApi.applyAuthorMirror(state); } catch (_) {}
    }
  }

  /** 读取本地当前场景 / 已放置工具 / 镜像数据（分类、手持、指针、弹窗），构造作者状态快照。 */
  function collectAuthorState() {
    const appApi = getApi();
    if (!appApi || !appApi.state) return null;
    const st = appApi.state;
    const sceneId = st.scene && st.scene.current ? st.scene.current.id : "";
    const tools = (st.placed || []).map((item) => ({
      uid: item.uid,
      toolId: item.toolId,
      on: !!item.on,
      volume: item.chain ? item.chain.volume : 0.8,
      speed: item.chain ? item.chain.speed : 1,
      pan: item.chain ? item.chain.pan : 0,
      variant: item.chain ? item.chain.variant || "" : "",
      x: item.x, y: item.y
    }));

    let md = null;
    if (typeof appApi.getMirrorData === "function") {
      try { md = appApi.getMirrorData() || {}; } catch (_) { md = {}; }
    }
    md = md || {};

    let pointer = md.pointer || null;
    if (!pointer && st.pointer && typeof st.pointer === "object") {
      const px = Number(st.pointer.x);
      const py = Number(st.pointer.y);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        const w = (typeof window !== "undefined" && window.innerWidth) ? window.innerWidth : 0;
        const h = (typeof window !== "undefined" && window.innerHeight) ? window.innerHeight : 0;
        pointer = {
          x: w > 0 ? clamp01(px / w) : 0,
          y: h > 0 ? clamp01(py / h) : 0
        };
      }
    }

    return {
      sceneId,
      tools,
      category: md.category || st.activeCat || "",
      held: md.held || null,
      pointer: pointer || null,
      popover: md.popover || null
    };
  }

  function stopAuthorSnapshot() {
    if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
    if (authorSync) {
      const { onDirty, onPointerMove } = authorSync;
      if (onDirty) {
        try { window.removeEventListener("asmr:state-dirty", onDirty); } catch (_) {}
        try { window.removeEventListener("asmr:scene-change", onDirty); } catch (_) {}
      }
      if (onPointerMove) {
        try { window.removeEventListener("pointermove", onPointerMove); } catch (_) {}
      }
      authorSync = null;
    }
  }

  /** 立刻把当前作者状态通过 WebSocket 广播（仅状态有变化时发送） */
  function flushAuthorState() {
    if (!authorSync) return false;
    const { session } = authorSync;
    if (!session || current !== session || session.role !== "author" ||
        session.intentional || !session.ws || session.ws.readyState !== 1) return false;
    const snap = collectAuthorState();
    if (!snap) return false;
    const json = JSON.stringify(snap);
    if (json === authorSync.lastJson) return false;
    authorSync.lastJson = json;
    try {
      session.ws.send(JSON.stringify({ t: "author_state", state: snap }));
      return true;
    } catch (_) { return false; }
  }

  /** 状态变更事件 → 60ms 合并节流后经 WebSocket 实时广播（不再 1.2s 轮询 diff） */
  function scheduleAuthorState(delay = 60) {
    if (!authorSync || snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      flushAuthorState();
    }, Math.max(0, delay));
  }

  /** 作者角色：监听本地混音状态变化 / 指针移动并实时广播场景、工具、镜像状态。 */
  function startAuthorSnapshot(session) {
    stopAuthorSnapshot();
    const onDirty = () => scheduleAuthorState(60);
    // 指针移动同样走 60ms 合并：已有 timer 时直接 return，timer 触发时读取最新 pointer，
    // 连续移动时最多每 60ms 发一次，最终停下的位置也不会丢失。
    const onPointerMove = () => scheduleAuthorState(60);
    authorSync = { session, lastJson: "", onDirty, onPointerMove };
    window.addEventListener("asmr:state-dirty", onDirty);
    window.addEventListener("asmr:scene-change", onDirty);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    // 进入作者 / 重连后立即发一次当前状态，后续完全由状态变更 / 指针事件驱动
    flushAuthorState();
  }

  /** 角色变化：成为作者 → 停远端回放、推本地混音、解锁；变成听者 → 停推流、清本地工具、锁定只读并显示作者画面。 */
  function applyRole(session, msg) {
    const isMe = msg.authorId === (session.self && session.self.id);
    const prevRole = session.role;
    session.role = isMe ? "author" : "listener";
    session.authorId = msg.authorId;
    session.appliedRole = session.role;
    const roleChanged = prevRole !== session.role;
    const appApi = getApi();

    if (isMe) {
      session.listenerWas = false;
      stopAuthorSnapshot();
      session.remote.slice().forEach((r) => detachRemote(session, r.track));
      if (appApi) {
        if (typeof appApi.applyAuthorMirror === "function") {
          try { appApi.applyAuthorMirror(null); } catch (_) {}
        }
        appApi.clearPlaced();
        if (session.authorState) applyAuthorState(session, session.authorState);
        if (typeof appApi.setLocked === "function") appApi.setLocked(false);
        if (typeof appApi.setListenerMode === "function") appApi.setListenerMode(false);
      }
      if (roleChanged) {
        // 听者 → 作者：旧 token canPublish=false，必须重新取 token 才能推流
        refreshAudioForRole(session);
      } else if (session.lkRoom && !session.localTrack) {
        publishLocalMix(session, session.audioGen);
      }
      startAuthorSnapshot(session);
      notify(msg.reason === "timeout"
        ? "作者离开 60 秒，作者身份已转给你"
        : "你已成为房间作者");
    } else {
      session.listenerWas = true;
      stopAuthorSnapshot();
      if (roleChanged) {
        // 作者 → 听者：旧 token canPublish=true，重新取 token 并断开推流（teardown 内会 unpublish）
        refreshAudioForRole(session);
      } else if (session.lkRoom && session.localTrack) {
        try { session.lkRoom.localParticipant.unpublishTrack(session.localTrack, false); } catch (_) {}
        session.localTrack = null;
      }
      if (appApi) {
        if (typeof appApi.setLocked === "function") appApi.setLocked(true);
        if (typeof appApi.setListenerMode === "function") appApi.setListenerMode(true);
        // 先清掉自己作为作者时的本地工具，再按当前作者快照以镜像方式重建
        if (typeof appApi.clearPlaced === "function") {
          try { appApi.clearPlaced(); } catch (_) {}
        }
        if (session.authorState) applyAuthorState(session, session.authorState);
        if (typeof appApi.applyAuthorMirror === "function") {
          try { appApi.applyAuthorMirror(session.authorState || null); } catch (_) {}
        }
      }
      const who = msg.authorName || "新作者";
      notify(msg.reason === "timeout"
        ? `作者离开 60 秒，作者身份已转给 ${who}`
        : `${who} 已成为作者`);
    }
  }

  /* ── 进房 / 出房 ─────────────────────────────────────────── */
  async function onItemClick(room) {
    if (current) { notify("你已经在房间里，先离开当前房间"); return; }
    primeAudio(); // 点击同步路径尽快解锁音频（自动播放策略）
    let password = "";
    if (room.locked) {
      password = await askPassword(room.name);
      if (password === null) return; // 取消
      primeAudio(); // await 之后仍再尝试一次
    }
    joinRoom(room, password);
  }

  /* ── WebSocket 生命周期 / 自动重连 / 服务端关闭 ─────────── */
  const TERMINAL_WS_CODES = [4401, 4402, 4403, 4404, 4405, 4406, 4407];
  const RECONNECT_MAX = 3;
  const RECONNECT_DELAYS = [1000, 2000, 4000]; // 1s → 2s → 4s
  const HELLO_TIMEOUT_MS = 8000;              // 8s 内未收到 hello 视为该次连接失败
  const PING_INTERVAL_MS = 60000;             // 60s 一次心跳：后端 3 分钟收不到消息会判定连接失效

  function joinRoom(room, password) {
    primeAudio(); // 进房入口再解锁一次（点击手势内）
    let ws;
    try { ws = new WebSocket(wsUrl(room.id, password)); }
    catch (e) { notify("无法建立房间连接"); return; }

    const session = {
      room: {
        id: room.id, name: room.name, maxMembers: room.maxMembers,
        locked: room.locked, authorName: room.authorName, online: 1
      },
      ws: null, members: [], self: null,
      role: "listener", appliedRole: null, authorId: null, authorState: null,
      password: password || "",
      intentional: false,    // 主动离开 / 被关闭：不触发自动重连
      joined: false,         // 是否已成功收到过 hello（并触发 onJoin）
      reconnectAttempt: 0,
      reconnectTimer: null,
      reconnecting: null,    // { attempt, max } 重连中状态（面板提示）
      closing: false,        // 作者关闭房间请求进行中
      closeTimer: null,      // 关闭请求 1.5s 兜底清理
      closeMode: null,       // "ws" | "http"
      listenerWas: false,    // 离开前是否为听者（closeSession 清本地工具用）
      wsCleanup: null,       // 当前 ws 的 hello 超时 / 心跳清理句柄
      lkRoom: null, localDest: null, localTrack: null,
      remote: [], engineWrapped: false, audioFailed: false, canPublish: false,
      // 音频状态机：idle | connecting | live | blocked | failed | no-track
      audioStatus: "idle", audioError: null, audioBlocked: false, audioRetry: null,
      audioGen: 0, audioBusy: false, audioTearingDown: false, audioUnlocking: false,
      lkHandlers: null, ctxStateHandler: null
    };
    current = session;
    attachWs(session, ws);
    renderPanel();
  }

  /** 把 WS 事件绑定到会话（初次连接与每次重连共用）。 */
  function attachWs(session, ws) {
    session.ws = ws;
    const wsState = { gotHello: false, terminal: false, errorNotified: false };
    let helloTimer = null;
    const clearHelloTimer = () => {
      if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
    };
    // 心跳：听者平时不给服务端发消息，没有心跳会被后端的 3 分钟 HEARTBEAT_TIMEOUT 当成失效连接
    let pingTimer = null;
    const stopPing = () => {
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    };
    pingTimer = setInterval(() => {
      if (session.ws !== ws || ws.readyState !== 1) { stopPing(); return; }
      try { ws.send(JSON.stringify({ t: "ping", ts: Date.now() })); } catch (_) {}
    }, PING_INTERVAL_MS);
    session.wsCleanup = () => { clearHelloTimer(); stopPing(); };

    // hello 超时：8s 未收到 hello 视为本次连接失败（关闭后由 close 处理重连）
    helloTimer = setTimeout(() => {
      helloTimer = null;
      if (session.ws !== ws || current !== session || session.intentional) return;
      if (!wsState.gotHello) {
        try { ws.close(); } catch (_) {}
      }
    }, HELLO_TIMEOUT_MS);

    ws.addEventListener("message", (ev) => {
      if (session.ws !== ws) return; // 旧连接的迟到消息忽略
      if (session.intentional && current !== session) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg || typeof msg !== "object") return;
      switch (msg.t) {
        case "hello": {
          wsState.gotHello = true;
          clearHelloTimer();
          const isReconnect = session.joined === true;

          session.self = msg.self || null;
          session.members = msg.members || [];
          if (msg.room) session.room = msg.room;
          session.authorId = msg.authorId || null;
          session.role = session.self && session.self.id === session.authorId
            ? "author" : "listener";
          session.authorState = msg.authorState || null;

          if (session.reconnectTimer) { clearTimeout(session.reconnectTimer); session.reconnectTimer = null; }
          session.reconnectAttempt = 0;
          session.reconnecting = null;

          const appApi = getApi();
          const isAuthor = session.role === "author";
          const roleChanged = session.appliedRole !== null && session.appliedRole !== session.role;
          session.appliedRole = session.role;
          if (isAuthor) session.listenerWas = false;
          else session.listenerWas = true;

          if (isReconnect) {
            // 重连成功：重建音频链路（重新拿 token / 订阅），恢复角色锁定与画面镜像
            teardownAudio(session);
            setupAudio(session);
            if (appApi) {
              if (typeof appApi.setLocked === "function") appApi.setLocked(!isAuthor);
              if (typeof appApi.setListenerMode === "function") appApi.setListenerMode(!isAuthor);
            }
            if (isAuthor) {
              if (appApi && typeof appApi.applyAuthorMirror === "function") {
                try { appApi.applyAuthorMirror(null); } catch (_) {}
              }
              if (session.authorState) applyAuthorState(session, session.authorState);
              startAuthorSnapshot(session);
            } else {
              if (roleChanged && appApi && typeof appApi.clearPlaced === "function") {
                try { appApi.clearPlaced(); } catch (_) {} // 从作者变为听者：清掉本地真实工具
              }
              if (session.authorState) applyAuthorState(session, session.authorState);
              if (appApi && typeof appApi.applyAuthorMirror === "function") {
                try { appApi.applyAuthorMirror(session.authorState || null); } catch (_) {}
              }
            }
            renderPanel();
            notify("已重新连接房间");
            // 不重复调用 opts.onJoin（首次 hello 已调用）
            break;
          }

          session.joined = true;
          renderPanel();
          if (getApi()) {
            if (typeof getApi().setLocked === "function") getApi().setLocked(session.role !== "author");
            if (typeof getApi().setListenerMode === "function") getApi().setListenerMode(session.role !== "author");
          }
          if (!isAuthor && appApi && typeof appApi.clearPlaced === "function") {
            try { appApi.clearPlaced(); } catch (_) {} // 听者进入：清掉本地单机工具，只显示镜像
          }
          if (session.authorState) applyAuthorState(session, session.authorState);
          if (getApi() && typeof getApi().applyAuthorMirror === "function") {
            try { getApi().applyAuthorMirror(isAuthor ? null : (session.authorState || null)); } catch (_) {}
          }
          setupAudio(session);
          if (isAuthor) startAuthorSnapshot(session);
          if (typeof opts.onJoin === "function") {
            opts.onJoin(session.room, {
              self: session.self, members: session.members, ws, role: session.role
            });
          }
          break;
        }
        case "members":
          session.members = msg.members || [];
          renderPanel();
          break;
        case "author_state": {
          session.authorState = msg.state || null;
          if (session.authorState) {
            applyAuthorState(session, session.authorState);
          } else if (session.role !== "author") {
            const appApi = getApi();
            if (appApi && typeof appApi.applyAuthorMirror === "function") {
              try { appApi.applyAuthorMirror(null); } catch (_) {}
            }
          }
          break;
        }
        case "author_changed":
          if (msg.authorState) session.authorState = msg.authorState;
          applyRole(session, msg);
          renderPanel();
          break;
        case "kicked":
          wsState.terminal = true;
          endSessionByServer(session, msg.reason || "你已被移出房间");
          break;
        case "closed":
          wsState.terminal = true;
          endSessionByServer(session, msg.reason ||
            (session.role === "author" ? "房间已关闭" : "房间已被作者关闭"));
          break;
        case "error":
          wsState.errorNotified = true;
          if (session.closing) {
            // 关闭房间请求失败：提示并恢复房间 / 列表，不关闭本地会话
            session.closing = false;
            clearCloseTimer(session);
            notify(msg.text || "关闭房间失败");
            renderPanel();
            loadRooms();
          } else {
            notify(msg.text || "操作失败");
          }
          break;
        default:
          break;
      }
    });

    ws.addEventListener("close", (ev) => {
      clearHelloTimer();
      handleWsClose(session, ws, wsState, ev);
    });
    ws.addEventListener("error", () => {
      if (session.ws !== ws) return;
      // 具体原因由 error 消息 / close 给出；仅首次直连失败且非重连时给网络提示
      if (!session.joined && !session.reconnectAttempt && !session.closing) {
        notify("连接房间失败，请检查网络后重试");
      }
    });
  }

  function handleWsClose(session, ws, wsState, ev) {
    if (session.ws !== ws) return;   // 旧连接
    if (current !== session) return;
    if (session.intentional) return; // 主动离开 / 已清理
    if (wsState.terminal) return;    // 已处理 closed / kicked
    const code = ev && typeof ev.code === "number" ? ev.code : 0;

    if (TERMINAL_WS_CODES.indexOf(code) >= 0) {
      // 服务端明确拒绝 / 管理类关闭：不自动重连，直接清理
      session.intentional = true;
      session.closing = false;
      clearCloseTimer(session);
      if (!wsState.errorNotified) {
        notify("连接已被服务端关闭（" + code + "），请重新进入房间");
      }
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
      return;
    }

    if (session.closing) {
      // 作者关闭房间后服务端直接断开（未收到 closed 帧）：按关闭完成处理
      clearCloseTimer(session);
      session.closing = false;
      session.intentional = true;
      notify("房间已关闭");
      removeRoomItem(session.room.id);
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
      return;
    }

    // 其它异常断开（1006 网络 / 1001 等）→ 自动重连
    scheduleReconnect(session);
  }

  /** 异常断线自动重连：最多 3 次，间隔 1s / 2s / 4s；全部失败则提示并退出房间。 */
  function scheduleReconnect(session) {
    if (current !== session || session.intentional) return;
    const next = (session.reconnectAttempt || 0) + 1;
    if (next > RECONNECT_MAX) {
      session.reconnectAttempt = 0;
      session.reconnecting = null;
      notify("连接已断开，请重新进入房间");
      session.intentional = true;
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
      return;
    }
    session.reconnectAttempt = next;
    session.reconnecting = { attempt: next, max: RECONNECT_MAX };
    renderPanel();

    if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
    const delay = RECONNECT_DELAYS[next - 1] || RECONNECT_DELAYS[RECONNECT_DELAYS.length - 1];
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      if (current !== session || session.intentional) return;
      let ws;
      try {
        ws = new WebSocket(wsUrl(session.room.id, session.password || ""));
      } catch (_) {
        scheduleReconnect(session); // 构造失败视为本次失败，继续下一次
        return;
      }
      attachWs(session, ws);
    }, delay);
  }

  /** 服务端 closed / kicked：提示、乐观移除条目、统一清理并刷新列表（不重连）。 */
  function endSessionByServer(session, text) {
    if (current !== session) return;
    clearCloseTimer(session);
    session.closing = false;
    session.intentional = true;
    if (session.reconnectTimer) { clearTimeout(session.reconnectTimer); session.reconnectTimer = null; }
    session.reconnectAttempt = 0;
    session.reconnecting = null;
    notify(text);
    removeRoomItem(session.room.id);
    closeSession();
    if (typeof opts.onLeave === "function") opts.onLeave();
    loadRooms();
  }

  /* ── 关闭房间（作者）─────────────────────────────────────── */
  function requestCloseRoom(session) {
    if (!session || current !== session || session.closing) return;
    if (modalOpen) return;
    openConfirm({
      title: "关闭房间？",
      body: "关闭后所有成员会被移出，房间立即从大厅消失",
      confirmLabel: "关闭房间",
      cancelLabel: "取消",
      danger: true
    }).then((ok) => {
      if (!ok || current !== session || session.closing) return;
      doCloseRoom(session);
    });
  }

  function doCloseRoom(session) {
    session.closing = true;
    session.closeMode = "ws";
    const roomId = session.room.id;
    // 乐观移除：房间立即从大厅列表消失
    removeRoomItem(roomId);
    renderPanel();

    const ws = session.ws;
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ t: "close" }));
      } catch (_) {
        session.closeMode = "http";
        closeRoomViaHttp(session);
        return;
      }
      // 1.5s 内未收到 closed：本地清理并刷新列表
      session.closeTimer = setTimeout(() => {
        session.closeTimer = null;
        if (current !== session || !session.closing) return;
        session.closing = false;
        session.intentional = true;
        notify("房间关闭请求已发送，正在退出房间");
        closeSession();
        if (typeof opts.onLeave === "function") opts.onLeave();
        loadRooms();
      }, 1500);
    } else {
      // WS 不可用：回退 HTTP 关闭
      session.closeMode = "http";
      closeRoomViaHttp(session);
    }
  }

  async function closeRoomViaHttp(session) {
    const roomId = session.room.id;
    try {
      await api("/api/asmr/rooms/" + encodeURIComponent(roomId) + "/close", {
        method: "POST"
      });
      if (current !== session) return;
      session.closing = false;
      clearCloseTimer(session);
      session.intentional = true;
      notify("房间已关闭");
      removeRoomItem(roomId);
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
      loadRooms();
    } catch (e) {
      if (current !== session) return;
      session.closing = false;
      clearCloseTimer(session);
      notify((e && e.message) || "关闭房间失败");
      renderPanel();
      loadRooms(); // 恢复被乐观移除的条目
    }
  }

  function closeSession() {
    const s = current;
    stopAuthorSnapshot();
    if (s) {
      s.intentional = true; // 本地清理后 ws close 不再触发重连
      if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
      clearCloseTimer(s);
      s.reconnectAttempt = 0;
      s.reconnecting = null;
      s.closing = false;
      if (typeof s.wsCleanup === "function") {
        try { s.wsCleanup(); } catch (_) {}
      }
      s.wsCleanup = null;
      teardownAudio(s);
      if (s.ws) {
        try { s.ws.close(); } catch (_) {}
      }
    }
    current = null;
    const appApi = getApi();
    if (appApi) {
      // 听者离开：清掉镜像工具；作者离开保留自己的本地工具（原有行为）
      if (s && (s.role === "listener" || s.listenerWas === true) &&
          typeof appApi.clearPlaced === "function") {
        try { appApi.clearPlaced(); } catch (_) {}
      }
      if (typeof appApi.applyAuthorMirror === "function") {
        try { appApi.applyAuthorMirror(null); } catch (_) {}
      }
      if (typeof appApi.setLocked === "function") appApi.setLocked(false);
      if (typeof appApi.setListenerMode === "function") appApi.setListenerMode(false);
    }
    renderPanel();
    loadRooms();
  }

  /* ── 成员面板 ───────────────────────────────────────────── */
  function renderPanel() {
    panel.innerHTML = "";
    if (!current) { panel.hidden = true; refreshHighlight(); return; }
    panel.hidden = false;

    const head = document.createElement("div");
    head.className = "asmr-room-panel-head";
    const title = document.createElement("div");
    title.className = "asmr-room-panel-title";
    title.textContent = current.room.name;
    title.title = current.room.name;
    head.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "asmr-room-head-actions";

    if (current.role === "listener") {
      const take = document.createElement("button");
      take.className = "asmr-room-btn asmr-room-btn-primary asmr-room-take-btn";
      take.textContent = "成为作者";
      take.addEventListener("click", () => {
        if (current && current.ws) {
          try { current.ws.send(JSON.stringify({ t: "take_author" })); } catch (_) {}
        }
      });
      actions.appendChild(take);
    } else if (current.role === "author") {
      const presetBtn = document.createElement("button");
      presetBtn.className = "asmr-room-btn asmr-room-preset-btn";
      presetBtn.textContent = "📦 套用预设";
      presetBtn.title = "把预设套用到当前房间混音（会实时同步给所有听者）";
      presetBtn.addEventListener("click", () => {
        const appApi = getApi();
        if (appApi && typeof appApi.openPresets === "function") appApi.openPresets();
        else notify("预设功能尚未加载");
      });
      actions.appendChild(presetBtn);

      const closeBtn = document.createElement("button");
      closeBtn.className = "asmr-room-btn asmr-room-btn-danger asmr-room-close-btn";
      closeBtn.textContent = current.closing ? "正在关闭…" : "关闭房间";
      closeBtn.title = "关闭房间并移出所有成员，房间立即从大厅消失";
      closeBtn.disabled = !!current.closing;
      closeBtn.addEventListener("click", () => {
        if (!current) return;
        requestCloseRoom(current);
      });
      actions.appendChild(closeBtn);
    }

    const leave = document.createElement("button");
    leave.className = "asmr-room-leave-btn";
    leave.textContent = "离开房间";
    leave.addEventListener("click", () => {
      if (current) {
        current.intentional = true; // 主动离开：不触发自动重连
        if (current.ws && current.ws.readyState === 1) {
          try { current.ws.send(JSON.stringify({ t: "leave" })); } catch (_) {}
        }
      }
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
    });
    actions.appendChild(leave);
    head.appendChild(actions);
    panel.appendChild(head);

    if (current.reconnecting) {
      const rc = document.createElement("div");
      rc.className = "asmr-room-reconnect";
      rc.textContent = "连接中断，正在重连（" + current.reconnecting.attempt + "/" +
        current.reconnecting.max + "）…";
      panel.appendChild(rc);
    }

    /* ── 房间音频状态提示 ─────────────────────────────────── */
    const audioSt = current.audioStatus || (current.audioFailed ? "failed" : "idle");
    if (audioSt === "failed" || audioSt === "no-track") {
      const warn = document.createElement("div");
      warn.className = "asmr-room-audio-warn";
      const txt = document.createElement("div");
      txt.className = "asmr-room-audio-warn-text";
      txt.textContent = current.audioError ||
        (audioSt === "no-track"
          ? "未收到可播放的远端音轨，请点击重试"
          : "本机语音后端离线，暂时无法进行多人音频；单人 / AI 模式不受影响");
      warn.appendChild(txt);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "asmr-room-audio-retry";
      retry.textContent = current.audioBusy ? "正在重试…" : "重试音频";
      retry.disabled = !!current.audioBusy;
      retry.addEventListener("click", (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        if (current) retryAudio(current);
      });
      warn.appendChild(retry);
      panel.appendChild(warn);
    } else if (audioSt === "blocked" || current.audioBlocked) {
      const blk = document.createElement("div");
      blk.className = "asmr-room-audio-blocked";
      const unlock = document.createElement("button");
      unlock.type = "button";
      unlock.className = "asmr-room-audio-unlock";
      unlock.textContent = "🔊 点击开启房间声音";
      unlock.addEventListener("click", (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        if (current) unlockAudio(current);
      });
      blk.appendChild(unlock);
      panel.appendChild(blk);
    } else if (audioSt === "connecting") {
      const con = document.createElement("div");
      con.className = "asmr-room-audio-connecting";
      con.textContent = current.audioRetry
        ? "正在重新连接房间音频（第 " + current.audioRetry.attempt + "/" + current.audioRetry.max + " 次尝试）…"
        : "正在连接房间音频…";
      panel.appendChild(con);
    } else if (audioSt === "live" && current.role !== "author" &&
        (!current.remote || current.remote.length === 0)) {
      const wait = document.createElement("div");
      wait.className = "asmr-room-audio-wait";
      wait.textContent = "等待作者开启声音…";
      panel.appendChild(wait);
    }

    const members = document.createElement("div");
    members.className = "asmr-room-members";
    if (!current.members.length) {
      const empty = document.createElement("div");
      empty.className = "asmr-room-empty";
      empty.textContent = "等待成员加入…";
      members.appendChild(empty);
    } else {
      current.members.forEach((m) => {
        const row = document.createElement("div");
        row.className = "asmr-room-member";
        const dot = document.createElement("i");
        dot.className = "asmr-room-dot";
        const name = document.createElement("span");
        name.className = "asmr-room-member-name";
        name.textContent = m.name;
        const role = document.createElement("span");
        role.className = "asmr-room-role" +
          (m.role === "author" ? " asmr-room-role-author" : "");
        role.textContent = m.role === "author" ? "作者" : "听者";
        row.appendChild(dot);
        row.appendChild(name);
        row.appendChild(role);
        members.appendChild(row);
      });
    }
    panel.appendChild(members);
    refreshHighlight();
  }

  function refreshHighlight() {
    listBox.querySelectorAll(".asmr-room-item").forEach((el) => {
      el.classList.toggle("asmr-room-current",
        !!current && el.dataset.id === current.room.id);
    });
  }

  /* ── 创建房间 ────────────────────────────────────────────── */
  async function onCreateClick() {
    if (modalOpen) return;
    if (!me) { notify("请先登录 ZF 语音（可使用游客登录）后再创建房间"); return; }
    if (current) { notify("请先离开当前房间"); return; }
    primeAudio(); // 点击同步路径尽快解锁音频
    const values = await openModal({
      title: "创建多人房间",
      submitLabel: "创建并进入",
      fields: [
        { key: "name", label: "房间名称", type: "text",
          placeholder: "给房间起个名字（最多 24 字）" },
        { key: "maxMembers", label: "人数上限", type: "select",
          options: range(2, 16).map((n) => ({ value: n, label: n + " 人" })) },
        { key: "password", label: "房间密码（可选）", type: "password",
          placeholder: "留空则为公开房间",
          hint: "设置密码后，其他成员加入需要输入密码" }
      ]
    });
    if (!values) return;
    primeAudio(); // 弹窗提交后再次解锁
    try {
      const body = await api("/api/asmr/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: values.name,
          maxMembers: Number(values.maxMembers),
          password: values.password
        })
      });
      const room = body.room;
      await loadRooms();
      joinRoom(room, values.password);
    } catch (e) {
      notify(e.message || "创建房间失败");
    }
  }

  if (createBtn) createBtn.addEventListener("click", onCreateClick);
  pollTimer = setInterval(loadRooms, 5000);
  await loadRooms();

  return {
    refresh: loadRooms,
    leave: closeSession,
    open: onCreateClick,
    get current() { return current; }
  };
}
