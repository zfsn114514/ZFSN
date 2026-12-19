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

  /* ── 多人音频（#8）───────────────────────────────────────── */

  /** 把远端 Track 接进听者独立 WebAudio 链：source → splitter → 左右耳增益 → 总音量 → destination。 */
  function attachRemote(session, track) {
    const engine = getApi() && getApi().engine;
    if (!engine || !track || !track.mediaStreamTrack) return;
    if (track.kind && track.kind !== "audio") return; // 多人房间只订阅作者混音音轨
    engine.resume();
    const ctx = engine.ensure();
    const source = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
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
    session.remote.push({ track, source, gL, gR, merger, remoteMaster });
    wrapEngineVolume(engine, session);
  }

  function detachRemote(session, track) {
    const idx = session.remote.findIndex((r) => r.track === track);
    if (idx < 0) return;
    const r = session.remote.splice(idx, 1)[0];
    try {
      r.source.disconnect(); r.gL.disconnect(); r.gR.disconnect();
      r.merger.disconnect(); r.remoteMaster.disconnect();
    } catch (_) {}
  }

  /** 包装引擎音量方法：听者调左右耳 / 总音量时同步到远端链。 */
  function wrapEngineVolume(engine, session) {
    if (session.engineWrapped) return;
    session.engineWrapped = true;
    const origEar = engine.setEarVolume.bind(engine);
    const origMaster = engine.setMasterVolume.bind(engine);
    engine.setEarVolume = (side, v) => {
      origEar(side, v);
      session.remote.forEach((r) => {
        if (side === "L") r.gL.gain.value = engine.earVolume.L;
        else r.gR.gain.value = engine.earVolume.R;
      });
    };
    engine.setMasterVolume = (v) => {
      origMaster(v);
      session.remote.forEach((r) => { r.remoteMaster.gain.value = engine.masterVolume; });
    };
  }

  /** 作者侧：取 engine.master 整条混音推一路立体声（dest 是终点，不回采，无回声/翻倍）。 */
  async function publishLocalMix(session) {
    const engine = getApi() && getApi().engine;
    if (!engine || !session.lkRoom) return;
    engine.resume();
    const ctx = engine.ensure();
    const dest = ctx.createMediaStreamDestination();
    engine.master.connect(dest);
    session.localDest = dest;
    const track = dest.stream.getAudioTracks()[0];
    if (!track) return;
    session.localTrack = track;
    try {
      await session.lkRoom.localParticipant.publishTrack(track, {
        name: "asmr-mix", audioBitrate: 96, dtx: false
      });
    } catch (e) {
      notify("本地混音推流失败，请检查本机语音后端");
    }
  }

  async function setupAudio(session) {
    try {
      const body = await api(
        `/api/asmr/rooms/${encodeURIComponent(session.room.id)}/livekit-token`,
        { method: "POST" }
      );
      session.canPublish = !!body.canPublish;
      const SDK = await loadSdk();
      const lk = new SDK.Room({ adaptiveStream: true, dynacast: true });
      session.lkRoom = lk;
      lk.on(SDK.RoomEvent.TrackSubscribed, (track) => attachRemote(session, track));
      lk.on(SDK.RoomEvent.TrackUnsubscribed, (track) => detachRemote(session, track));
      await lk.connect(body.url, body.token);
      if (session.canPublish) await publishLocalMix(session);
    } catch (e) {
      session.audioFailed = true;
      notify("本机语音后端离线，暂时无法进行多人音频；单人 / AI 模式不受影响");
    }
  }

  function teardownAudio(session) {
    try {
      if (session.lkRoom) {
        const lp = session.lkRoom.localParticipant;
        if (lp && session.localTrack) {
          try { lp.unpublishTrack(session.localTrack, false); } catch (_) {}
        }
        try { session.lkRoom.disconnect(); } catch (_) {}
      }
    } catch (_) {}
    session.remote.forEach((r) => {
      try {
        r.source.disconnect(); r.gL.disconnect(); r.gR.disconnect();
        r.merger.disconnect(); r.remoteMaster.disconnect();
      } catch (_) {}
    });
    session.remote = [];
    session.lkRoom = null;
    session.localDest = null;
    session.localTrack = null;
  }

  /** 按作者快照重建画面：场景 + 已放置工具；听者本地链静音，仅听远端流。 */
  function applyAuthorState(session, state) {
    const appApi = getApi();
    if (!appApi || !state) return;
    appApi.clearPlaced();
    if (state.sceneId) appApi.setSceneById(state.sceneId);
    const asListener = session.role !== "author";
    (state.tools || []).forEach((t) => {
      const h = appApi.placeTool(t.toolId, t.x ?? 0.5, t.y ?? 0.5, {
        volume: t.volume, speed: t.speed, pan: t.pan,
        variant: t.variant, on: t.on
      });
      if (h) {
        if (!t.on) h.setOn(false);
        if (asListener) h.setVolume(0); // 听者本地工具静音，不发声
      }
    });
  }

  /** 读取本地当前场景与已放置工具，构造作者状态快照。 */
  function collectAuthorState() {
    const appApi = getApi();
    if (!appApi || !appApi.state) return null;
    const sceneId = appApi.state.scene && appApi.state.scene.current
      ? appApi.state.scene.current.id : "";
    const tools = (appApi.state.placed || []).map((item) => ({
      uid: item.uid,
      toolId: item.toolId,
      on: !!item.on,
      volume: item.chain ? item.chain.volume : 0.8,
      speed: item.chain ? item.chain.speed : 1,
      pan: item.chain ? item.chain.pan : 0,
      variant: item.chain ? item.chain.variant || "" : "",
      x: item.x, y: item.y
    }));
    return { sceneId, tools };
  }

  function stopAuthorSnapshot() {
    if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
    if (authorSync) {
      const { onDirty } = authorSync;
      if (onDirty) {
        try { window.removeEventListener("asmr:state-dirty", onDirty); } catch (_) {}
        try { window.removeEventListener("asmr:scene-change", onDirty); } catch (_) {}
      }
      authorSync = null;
    }
  }

  /** 立刻把当前作者状态通过 WebSocket 广播（仅状态有变化时发送） */
  function flushAuthorState() {
    if (!authorSync) return false;
    const { session } = authorSync;
    if (!session || current !== session || session.role !== "author" ||
        !session.ws || session.ws.readyState !== 1) return false;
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

  /** 作者角色：监听本地混音状态变化并实时广播场景 / 工具状态。 */
  function startAuthorSnapshot(session) {
    stopAuthorSnapshot();
    const onDirty = () => scheduleAuthorState(60);
    authorSync = { session, lastJson: "", onDirty };
    window.addEventListener("asmr:state-dirty", onDirty);
    window.addEventListener("asmr:scene-change", onDirty);
    // 进入作者 / 重连后立即发一次当前状态，后续完全由状态变更事件驱动
    flushAuthorState();
  }

  /** 角色变化：成为作者 → 停远端回放、推本地混音、解锁；变成听者 → 停推流、锁定只读。 */
  function applyRole(session, msg) {
    const isMe = msg.authorId === (session.self && session.self.id);
    session.role = isMe ? "author" : "listener";
    session.authorId = msg.authorId;
    const appApi = getApi();

    if (isMe) {
      session.remote.forEach((r) => detachRemote(session, r.track));
      if (appApi) {
        appApi.clearPlaced();
        if (session.authorState) applyAuthorState(session, session.authorState);
        appApi.setLocked(false);
        if (appApi.setListenerMode) appApi.setListenerMode(false);
      }
      if (session.lkRoom && !session.localTrack) publishLocalMix(session);
      startAuthorSnapshot(session);
      notify(msg.reason === "timeout"
        ? "作者离开 60 秒，作者身份已转给你"
        : "你已成为房间作者");
    } else {
      stopAuthorSnapshot();
      if (session.lkRoom && session.localTrack) {
        try { session.lkRoom.localParticipant.unpublishTrack(session.localTrack, false); } catch (_) {}
        session.localTrack = null;
      }
      if (appApi) {
        appApi.setLocked(true);
        if (appApi.setListenerMode) appApi.setListenerMode(true);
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
    let password = "";
    if (room.locked) {
      password = await askPassword(room.name);
      if (password === null) return; // 取消
    }
    joinRoom(room, password);
  }

  function joinRoom(room, password) {
    let ws;
    try { ws = new WebSocket(wsUrl(room.id, password)); }
    catch (e) { notify("无法建立房间连接"); return; }

    const session = {
      room: {
        id: room.id, name: room.name, maxMembers: room.maxMembers,
        locked: room.locked, authorName: room.authorName, online: 1
      },
      ws, members: [], self: null,
      role: "listener", authorId: null, authorState: null,
      lkRoom: null, localDest: null, localTrack: null,
      remote: [], engineWrapped: false, audioFailed: false, canPublish: false
    };
    current = session;
    renderPanel();

    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      switch (msg.t) {
        case "hello":
          session.self = msg.self || null;
          session.members = msg.members || [];
          if (msg.room) session.room = msg.room;
          session.authorId = msg.authorId || null;
          session.role = session.self && session.self.id === session.authorId
            ? "author" : "listener";
          session.authorState = msg.authorState || null;
          renderPanel();
          if (getApi()) getApi().setLocked(session.role !== "author");
          if (getApi() && getApi().setListenerMode) getApi().setListenerMode(session.role !== "author");
          if (session.authorState) applyAuthorState(session, session.authorState);
          setupAudio(session);
          if (session.role === "author") startAuthorSnapshot(session);
          if (typeof opts.onJoin === "function") {
            opts.onJoin(session.room, {
              self: session.self, members: session.members, ws, role: session.role
            });
          }
          break;
        case "members":
          session.members = msg.members || [];
          renderPanel();
          break;
        case "author_state":
          session.authorState = msg.state || null;
          applyAuthorState(session, session.authorState);
          break;
        case "author_changed":
          applyRole(session, msg);
          renderPanel();
          break;
        case "kicked":
          notify(msg.reason || "你已被移出房间");
          closeSession();
          if (typeof opts.onLeave === "function") opts.onLeave();
          break;
        case "closed":
          notify(msg.reason || "房间已关闭");
          closeSession();
          if (typeof opts.onLeave === "function") opts.onLeave();
          break;
        case "error":
          notify(msg.text || "操作失败");
          break;
        default:
          break;
      }
    });

    ws.addEventListener("close", () => {
      if (current === session) {
        closeSession();
        if (typeof opts.onLeave === "function") opts.onLeave();
      }
    });
    ws.addEventListener("error", () => {
      notify("连接房间失败，请检查网络后重试");
    });
  }

  function closeSession() {
    stopAuthorSnapshot();
    if (current) {
      teardownAudio(current);
      if (current.ws) {
        try { current.ws.close(); } catch (_) {}
      }
    }
    current = null;
    const appApi = getApi();
    if (appApi) {
      appApi.setLocked(false);
      if (appApi.setListenerMode) appApi.setListenerMode(false);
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

    if (current.role === "listener") {
      const take = document.createElement("button");
      take.className = "asmr-room-btn asmr-room-btn-primary asmr-room-take-btn";
      take.textContent = "成为作者";
      take.addEventListener("click", () => {
        if (current && current.ws) {
          try { current.ws.send(JSON.stringify({ t: "take_author" })); } catch (_) {}
        }
      });
      head.appendChild(take);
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
      head.appendChild(presetBtn);
    }

    const leave = document.createElement("button");
    leave.className = "asmr-room-leave-btn";
    leave.textContent = "离开房间";
    leave.addEventListener("click", () => {
      if (current && current.ws) {
        try { current.ws.send(JSON.stringify({ t: "leave" })); } catch (_) {}
      }
      closeSession();
      if (typeof opts.onLeave === "function") opts.onLeave();
    });
    head.appendChild(title);
    head.appendChild(leave);
    panel.appendChild(head);

    if (current.audioFailed) {
      const warn = document.createElement("div");
      warn.className = "asmr-room-audio-warn";
      warn.textContent = "本机语音后端离线，暂时无法进行多人音频；单人 / AI 模式不受影响";
      panel.appendChild(warn);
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
