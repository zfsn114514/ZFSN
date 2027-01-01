/* ══════════════════════════════════════════════════════════════
 *  ZF语音 —— 页面状态机（阶段 3~6，真实链路）
 *
 *  · 登录态：HttpOnly Cookie，由 voice/auth.js 维护；未登录只显示登录 / 注册。
 *  · 频道 / 成员 / 设置：Cloudflare Worker + Durable Object（唯一生产后端）。
 *  · 媒体：VoiceTransport 统一抽象（Cloudflare SFU / 本地直连 / 可选 LiveKit）。
 *  · ?preview=1 仅用于无后端时的布局验收，明确标「预览模式」，不连任何服务。
 *  · 所有动态文本统一走 esc()，防 XSS。
 * ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* esc() 只负责 HTML 实体，挡不住 CSS 注入：style="...url(XXX)..." 里的
     XXX 被浏览器当作 CSS 解析，`x);background:url(//外部域名)` 这类值即使
     引号已转义，仍能闭合 url() 后追加任意 CSS（外链请求、覆盖整页等）。
     所以凡是拼进 style 的值都必须走白名单，而不是 esc()。 */
  function safeColor(c) {
    var s = String(c == null ? "" : c).trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : "#7a1830";
  }
  function safeCssUrl(u) {
    var s = String(u == null ? "" : u).trim();
    if (!s) return "";
    // 本站头像：/api/voice/avatars/<32位hex>（用户 id 为 randomHex(16)），末尾可带 ?v= 缓存戳
    if (/^\/api\/voice\/avatars\/[A-Za-z0-9._%~-]{1,80}(\?[A-Za-z0-9._~=&%-]{0,120})?$/.test(s)) return s;
    // 内联图片：只允许位图 + base64（data:image/svg 可执行脚本，一律拒绝）。
    // 长度上限放到 4MB base64，兼容「2MB 图片上限」的本地预览。
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]{1,4000000}$/.test(s)) return s;
    return "";
  }

  /* ── 请求封装 ──────────────────────────────────────────────── */
  /** 后端没给出 error 字段时，按状态码翻译成可读中文（并带上接口路径便于排查）。 */
  function httpMessage(status, path) {
    if (status === 401) return "登录状态已失效，请刷新页面重新登录";
    if (status === 403) return "没有权限执行该操作（" + path + "）";
    if (status === 404) return "接口不存在（" + path + "），可能是服务端版本过旧";
    if (status === 409) return "操作冲突，请刷新后重试";
    if (status === 413) return "上传内容过大";
    if (status === 429) return "操作过于频繁，请稍后再试";
    if (status >= 500) return "服务器暂时不可用（" + status + "），请稍后重试";
    return "请求失败（HTTP " + status + "，" + path + "）";
  }
  function api(path, method, body) {
    var opt = { method: method || "GET", credentials: "same-origin",
      headers: { "Content-Type": "application/json" } };
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 12000) : null;
    if (controller) opt.signal = controller.signal;
    if (body !== undefined) opt.body = JSON.stringify(body);
    return fetch(path, opt).then(function (r) {
      // 用 text() 再手动解析：错误响应可能是 HTML（网关 502 页），
      // 直接 r.json() 失败会退化成空对象，最终只剩一句没用的 "HTTP 502"。
      return r.text().then(function (raw) {
        var d = {};
        if (raw) { try { d = JSON.parse(raw); } catch (_) { d = {}; } }
        if (r.ok && (!d || d.ok !== false)) return d;
        throw new Error((d && d.error) || httpMessage(r.status, path));
      });
    }).catch(function (e) {
      if (e && e.name === "AbortError") throw new Error("连接服务器超时（" + path + "），请检查网络后重试");
      // fetch 自身失败（断网 / DNS / 被拦截 / CORS）抛的是 TypeError，
      // 原文 "Failed to fetch" 对用户没有意义，这里统一翻译。
      if (e && e.name === "TypeError") {
        throw new Error("无法连接服务器（" + path + "）：网络中断或被浏览器拦截，请检查网络后重试");
      }
      throw e;
    }).then(function (d) {
      if (timer) clearTimeout(timer);
      return d;
    }, function (e) {
      if (timer) clearTimeout(timer);
      throw e;
    });
  }

  /* ── 预览用的 mock（不连任何服务） ─────────────────────────── */
  function member(id, name, color, extra) {
    var m = { id: id, name: name, color: color, speaking: false, mic: true, deaf: false, sharing: false };
    if (extra) for (var k in extra) m[k] = extra[k];
    return m;
  }
  var MOCK_CHANNELS = [
    { id: "cf-lobby", name: "开黑频道1", backend: "cloudflare", visibility: "public", private: false,
      maxUsers: 20, online: 2, offline: false, descr: "ZF语音默认频道", revision: 1,
      settings: { audio: { bitrateKbps: 48 }, screen: { enabled: true, maxWidth: 1920, maxHeight: 1080, maxFps: 30, maxBitrateKbps: 4000, maxSharers: 2 } },
      members: [member("u1", "艺", "#5a3b7a"), member("u2", "JumpSH", "#2c6a5a", { sharing: true })] },
    { id: "cf-2", name: "开黑频道2", backend: "cloudflare", visibility: "public", private: false,
      maxUsers: 20, online: 0, offline: false, descr: "第二语音房", revision: 1,
      settings: { audio: { bitrateKbps: 48 }, screen: { enabled: true, maxWidth: 1920, maxHeight: 1080, maxFps: 30, maxBitrateKbps: 4000, maxSharers: 2 } }, members: [] },
    { id: "self-1", name: "自建示例（离线）", backend: "self", visibility: "private", private: true,
      maxUsers: 20, online: 0, offline: true, descr: "可选高级模式", revision: 1,
      settings: { audio: { bitrateKbps: 48 }, screen: { enabled: true, maxWidth: 1920, maxHeight: 1080, maxFps: 30, maxBitrateKbps: 4000, maxSharers: 2 } }, members: [] }
  ];

  var state = {
    user: null, channels: [], capabilities: {}, settings: {},
    preview: false, group: "all", current: null, expanded: {},
    members: [], mic: true, deaf: false, ptt: false, pttKey: "", pttDown: false,
    // 说话方式：voice = 语音激活（靠激活阈值自动开麦），ptt = 按键说话
    talkMode: "voice", threshold: 30,
    membersCollapsed: false, drawer: "", watching: true, sounds: true,
    chatMessages: [], chatUnread: 0, chatOpen: window.matchMedia("(max-width:760px)").matches ? false : true, chatPinned: true,
    room: null, transport: null, join: null, channelSettings: null,
    joining: false, joinError: "", mediaConnected: false, connState: "",
    // 本机直连（127.0.0.1:7882）会话凭证仅存内存，只用于换取 LiveKit 令牌；
    // localOnlyMode 表示该房间仅语音，聊天与成员管理入口置灰。
    localSession: null, localOnlyMode: false, localNotice: "",
    screenWin: null, screenWinId: null, screenWatchTimer: null,
    // 加入流程代号：每次切换 / 离开都自增，让还在网络请求中的旧加入流程立即作废，
    // 避免「来回切频道」时旧频道的 WebSocket 变成没人关闭的幽灵成员。
    joinSeq: 0,
    stats: { rttMs: null, lossPct: 0 }, statsTimer: null, statsSeq: 0,
    memberWatchTimer: null, memberWatchFirst: null,
    speakingTimer: null, demoTimer: null, lastSpeakSent: 0,
    sharing: false, shareParams: null, sharerId: null,
    // 首次进入且没有本地频道缓存时，频道列表显示「正在同步…」而不是「还没有频道」
    channelsLoading: false
  };

  /* ── 进厅加速：缓存上一份频道列表 ───────────────────────────
     /api/voice/bootstrap 要查会话、频道、每个频道的设置与房间状态，
     冷启动能到 1.5 秒。打开页面时先用本机缓存把大厅画出来，网络回来
     再静默替换；缓存按 userId 隔离，退出登录 / 会话失效时清掉。
     缓存只用于 UI，真正的权限与数据仍以 Worker 返回为准。 */
  var BOOT_CACHE_KEY = "zf_voice_boot_cache_v1";
  var BOOT_CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;

  function readBootCache(userId) {
    try {
      if (!userId) return null;
      var o = JSON.parse(localStorage.getItem(BOOT_CACHE_KEY) || "null");
      if (!o || o.userId !== userId || !Array.isArray(o.channels)) return null;
      if (!o.at || Date.now() - o.at > BOOT_CACHE_MAX_AGE) return null;
      return o;
    } catch (_) { return null; }
  }

  function writeBootCache(user, data) {
    try {
      if (!user || !user.id || !data) return;
      localStorage.setItem(BOOT_CACHE_KEY, JSON.stringify({
        userId: user.id,
        channels: Array.isArray(data.channels) ? data.channels : [],
        capabilities: data.capabilities || {},
        settings: data.settings || {},
        at: Date.now()
      }));
    } catch (_) { /* 隐私模式 / 配额满：不影响正常进入 */ }
  }

  function clearBootCache() {
    try { localStorage.removeItem(BOOT_CACHE_KEY); } catch (_) {}
  }

  /* ── 小工具 ────────────────────────────────────────────────── */
  var memberMenuId = null;
  var toastTimer;
  function toast(text) {
    var el = $("#toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3200);
  }
  function openDlg(id) {
    var d = document.getElementById(id);
    if (!d) return;
    if (typeof d.showModal === "function") { if (!d.open) d.showModal(); }
    else d.setAttribute("open", "");
  }
  function closeDlg(id) {
    var d = document.getElementById(id);
    if (!d) return;
    if (typeof d.close === "function" && d.open) d.close();
    else d.removeAttribute("open");
  }

  /** 频道列表 / 成员栏共用的「⋯」成员菜单。不能调自己；管理员按钮只在
      前端隐藏，真正的踢人 / 禁言由 Durable Object 校验 role === "admin"。 */
  function openMemberMenu(id) {
    var mine = me().id;
    if (!id || id === mine) { toast("不能调整自己的音量"); return; }
    var m = roomMembers().filter(function (x) { return x.id === id; })[0];
    if (!m) { toast("该成员已不在频道"); return; }
    memberMenuId = id;
    var stored = loadMemberVolumes()[id];
    var gain = state.transport && state.transport.memberVolumes[id] != null
      ? state.transport.memberVolumes[id]
      : (stored != null ? stored / 100 : 1);
    var pct = Math.round(gain * 100);
    $("#member-menu-sub").textContent = "调整「" + m.name + "」的声音，仅本机生效。";
    $("#member-volume").value = String(pct);
    $("#member-volume-label").textContent = pct + "%";
    $("#member-admin").hidden = !(isAdmin() && !state.preview && state.room);
    openDlg("dlg-member");
  }

  function applyMemberMenuVolume() {
    if (!memberMenuId) return;
    var v = Number($("#member-volume").value);
    if (!isFinite(v)) v = 100;
    v = Math.max(0, Math.min(300, Math.round(v)));
    $("#member-volume-label").textContent = v + "%";
    saveMemberVolume(memberMenuId, v);
    if (state.transport) state.transport.setMemberVolume(memberMenuId, v);
  }

  function closeScreenWindow(notify) {
    clearInterval(state.screenWatchTimer);
    state.screenWatchTimer = null;
    var win = state.screenWin;
    var id = state.screenWinId;
    state.screenWin = null;
    state.screenWinId = null;
    if (id && state.transport) state.transport.setScreenWatch(id, false);
    if (notify !== false && win && !win.closed) { try { win.close(); } catch (_) {} }
  }

  /** 打开独立共享观看窗口。同源窗口通过 opener 上的 bridge 直接取
      MediaStream（postMessage 不能结构化克隆 MediaStreamTrack）。 */
  function openScreenWindow(id) {
    var m = roomMembers().filter(function (x) { return x.id === id; })[0];
    if (!m || !m.sharing) { toast("该成员当前没有共享屏幕"); return; }
    if (id === me().id) { toast("你正在共享，画面已在本机采集"); return; }
    if (state.screenWin && !state.screenWin.closed) {
      if (state.screenWinId === id) { state.screenWin.focus(); return; }
      closeScreenWindow(true);
    }
    var url = "/voice/screen.html?member=" + encodeURIComponent(id) +
      "&name=" + encodeURIComponent(m.name || "成员");
    var win = window.open(url, "zf-screen-" + id,
      "popup=yes,width=1180,height=760,menubar=no,toolbar=no,location=no,status=no");
    if (!win) { toast("浏览器拦截了新窗口，请允许本站弹出窗口后重试"); return; }
    state.screenWin = win;
    state.screenWinId = id;
    if (state.transport) state.transport.setScreenWatch(id, true);
    window.__ZFVoiceScreenBridge = {
      attach: function () {
        if (state.screenWinId !== id || !state.transport) return null;
        var media = state.transport.screenMedia(id);
        if (!media || !media.video) return null;
        var vTrack = media.video.mediaStreamTrack || media.video;
        var out = { video: new MediaStream([vTrack]), audio: null,
          name: m.name || "成员", quality: "auto" };
        if (media.audio) {
          var aTrack = media.audio.mediaStreamTrack || media.audio;
          out.audio = new MediaStream([aTrack]);
        }
        return out;
      },
      control: function (action, value) {
        if (!state.transport) return false;
        if (action === "quality") {
          return state.transport.setViewerScreenQuality(id, String(value));
        }
        return false;
      },
      stats: function () {
        var s = state.stats || {};
        return {
          rttMs: s.rttMs == null ? null : Math.round(s.rttMs),
          fps: s.recvFps == null ? null : Math.round(s.recvFps),
          kbps: s.videoRecvKbps == null ? null : Math.round(s.videoRecvKbps),
          width: Number(s.recvWidth) || 0, height: Number(s.recvHeight) || 0,
          lost: s.lossPct == null ? null : Number(s.lossPct)
        };
      },
      closed: function () {
        if (state.screenWinId === id) closeScreenWindow(false);
      }
    };
    state.screenWatchTimer = setInterval(function () {
      if (!state.screenWin || state.screenWin.closed) closeScreenWindow(false);
    }, 600);
  }

  /** 加入 / 离开提示音：WebAudio 生成短促双音，不依赖外部音频文件。
      每次用完立刻 close()：浏览器对同时存活的 AudioContext 有上限（约 6 个），
      长期复用同一个又从不关闭，会在反复进出频道后让后续音频功能静默失效。 */
  function chime(join) {
    if (!state.sounds) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    var ctx;
    try { ctx = new AC(); } catch (_) { return; }
    var released = false;
    function release() {
      if (released) return;
      released = true;
      try { var p = ctx.close(); if (p && p.catch) p.catch(function () {}); } catch (_) {}
    }
    try {
      if (ctx.state === "suspended") ctx.resume().catch(function () {});
      var t = ctx.currentTime;
      [0, 0.12].forEach(function (off, i) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = join ? (i ? 660 : 523) : (i ? 392 : 494);
        g.gain.setValueAtTime(0.0001, t + off);
        g.gain.exponentialRampToValueAtTime(0.09, t + off + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.16);
        o.connect(g); g.connect(ctx.destination);
        o.start(t + off); o.stop(t + off + 0.18);
      });
      // 声音最长 0.30s，留足余量后释放；页面被隐藏时也要释放。
      setTimeout(release, 600);
      window.addEventListener("pagehide", release, { once: true });
    } catch (_) {
      release();
    }
  }

  function me() {
    return {
      id: state.user ? state.user.id : "me",
      name: state.user ? state.user.displayName : "ZFSN114514",
      color: state.user ? state.user.avatarColor : "#7a1830",
      avatarUrl: state.user ? state.user.avatarUrl : null,
      mic: state.mic, deaf: state.deaf, speaking: false, sharing: state.sharing
    };
  }
  /* 成员单独音量持久化：按成员 id 存 0~300 的百分比，换频道 / 刷新后不丢。
     上限 50 条，避免长期积累；只存音量，不存任何身份信息。 */
  var VOL_KEY = "zf_voice_member_vol";
  function loadMemberVolumes() {
    try {
      var o = JSON.parse(localStorage.getItem(VOL_KEY) || "null");
      return (o && typeof o === "object") ? o : {};
    } catch (_) { return {}; }
  }
  function saveMemberVolume(id, pct) {
    try {
      var o = loadMemberVolumes();
      if (pct == null || Number(pct) === 100) delete o[id];
      else o[id] = Math.max(0, Math.min(300, Number(pct) || 0));
      var keys = Object.keys(o);
      if (keys.length > 50) delete o[keys[0]];
      localStorage.setItem(VOL_KEY, JSON.stringify(o));
    } catch (_) { /* 隐私模式：不影响本次会话 */ }
  }

  function channelById(id) {
    for (var i = 0; i < state.channels.length; i++) if (state.channels[i].id === id) return state.channels[i];
    return null;
  }

  /* 主题切换时同步浏览器状态栏颜色：浅色主题配浅色条，避免状态栏仍是深色。 */
  function syncThemeMeta() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var light = document.documentElement.getAttribute("data-theme") === "light";
    meta.setAttribute("content", light ? "#f3f3f7" : "#07070b");
  }
  function visibleChannels() {
    return state.channels.filter(function (c) {
      if (state.group === "all") return true;
      if (state.group === "cloudflare") return c.backend === "cloudflare";
      return c.backend === "self";
    });
  }
  function roomMembers() {
    if (state.preview) {
      var ch = channelById(state.current);
      return ch ? [me()].concat(ch.members) : [];
    }
    if (!state.current) return [];
    // 房间成员里已包含自己（DO 广播），没有时补一个占位
    var list = state.members.slice();
    if (!list.some(function (m) { return m.id === me().id; })) list = [me()].concat(list);
    list.forEach(function (m) {
      if (m.id === me().id) { m.mic = state.mic; m.deaf = state.deaf; m.sharing = state.sharing; }
    });
    return list;
  }
  function avatarHTML(m, cls) {
    var color = safeColor(m && m.color);
    var url = safeCssUrl(m && m.avatarUrl);
    var head = '<span class="avatar ' + esc(cls || "") + '" style="background:' + color;
    if (url) {
      return head + ";background-image:url(&quot;" + esc(url) +
        "&quot;);background-size:cover;background-position:center\" aria-hidden=\"true\"></span>";
    }
    return head + '" aria-hidden="true">' + esc(String((m && m.name) || "Z").slice(0, 1)) + "</span>";
  }
  function statusIcons(m) {
    var out = "";
    if (!m.mic) out += '<span class="muted-icon" title="已静音">静音</span>';
    if (m.deaf) out += '<span class="muted-icon" title="耳机关闭">耳机关</span>';
    if (m.sharing) out += '<span class="badge self" title="正在共享屏幕">共享中</span>';
    return out;
  }
  function isAdmin() { return !!(state.user && state.user.role === "admin"); }
  /** 游客是临时身份：能进频道聊天，但不能创建 / 编辑频道，也不能发邀请。 */
  function isGuest() { return !!(state.user && state.user.role === "guest"); }

  /* ── 渲染 ──────────────────────────────────────────────────── */
  function renderChannels() {
    var list = visibleChannels();
    $("#channel-count").textContent = String(list.length);
    /* 手机端 banner 卡：在线总人数 / 频道总数 */
    var onlineAll = 0;
    state.channels.forEach(function (c) { onlineAll += Number(c.online) || 0; });
    var bo = $("#banner-online"), bc = $("#banner-channels");
    if (bo) bo.textContent = String(onlineAll);
    if (bc) bc.textContent = String(state.channels.length);
    var html = "";
    list.forEach(function (ch) {
      var active = state.current === ch.id;
      var expanded = active || !!state.expanded[ch.id];
      var n = Number(ch.online) || 0;
      var badge = ch.offline ? '<span class="badge offline">离线</span>'
        : '<span class="badge ' + (ch.backend === "cloudflare" ? "cloud" : "self") + '">' +
          (ch.backend === "cloudflare" ? "云" : "自建") + "</span>";
      if (ch.private) badge += '<span class="badge private" title="私有频道">私</span>';
      html += '<li class="channel-item">' +
        '<button type="button" class="channel-row' + (active ? " active" : "") +
        '" data-channel="' + esc(ch.id) + '" aria-expanded="' + expanded + '">' +
        '<span class="ch-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg></span>' +
        '<span class="ch-name">' + esc(ch.name) + "</span>" + badge +
        '<span class="ch-n">' + (ch.offline ? "—" : n + "/" + (ch.maxUsers || 20)) + "</span>" +
        "</button>";
      if (ch.ownerId === me().id || isAdmin()) html += '<button type="button" class="channel-more" data-channel-menu="' + esc(ch.id) + '" aria-label="编辑或删除频道">⋯</button>';
      var ms = expanded && !ch.offline ? (active ? roomMembers() : (ch.members || [])) : [];
      if (ms.length) {
        html += '<ul class="ch-members">';
        ms.forEach(function (m) {
          var self = m.id === me().id;
          html += '<li class="' + (m.speaking ? "speaking" : "") + '"><span class="dot"></span>' +
            "<span class=\"ch-member-name\">" + esc(m.name) + "</span>" +
            (!m.mic ? '<span class="mini-tag">静音</span>' : "") +
            (m.sharing ? '<span class="mini-tag">共享中</span>' : "") +
            /* 只有当前所在频道的成员才有远端音轨可调，其它频道的条目不给「⋯」。 */
            (self || !active ? "" : '<button type="button" class="member-more" data-member-menu="' + esc(m.id) +
              '" aria-label="调整 ' + esc(m.name) + ' 的音量或管理" title="成员设置">⋯</button>') +
            "</li>";
        });
        html += "</ul>";
      }
      html += "</li>";
    });
    $("#channel-list").innerHTML = html || (state.channelsLoading
      ? '<li class="empty-list">正在同步频道…</li>'
      : '<li class="empty-list">还没有频道，点左下「+」添加一个私有频道</li>');
  }

  function renderMemberList() {
    var ch = channelById(state.current);
    var list = roomMembers();
    $("#member-count").textContent = String(list.length);
    $("#members-foot").textContent = ch ? (ch.name + " · " + (ch.descr || "")) : "选择频道查看成员";
    $("#member-list").innerHTML = list.map(function (m) {
      var mine = m.id === me().id;
      var sharing = !!m.sharing;
      return '<li class="' + (m.speaking ? "speaking" : "") + (sharing ? " sharing" : "") +
        '" data-member="' + esc(m.id) + '">' +
        avatarHTML(m) + '<span class="m-text"><strong>' + esc(m.name) + "</strong><small>" +
        (sharing ? "正在共享屏幕" : (m.speaking ? "正在说话" : (m.deaf ? "耳机已关闭" : "在线"))) +
        "</small></span>" + statusIcons(m) +
        (mine ? '<span class="member-self-tag">我</span>' :
          '<button type="button" class="member-more" data-member-menu="' + esc(m.id) +
          '" aria-label="调整 ' + esc(m.name) + ' 的音量或管理" title="成员设置"' +
          (state.localOnlyMode ? " disabled" : "") + ">⋯</button>") +
        "</li>";
    }).join("");
  }

  /** 连接质量状态机：连接中 / 良好 / 一般 / 较差 / 断开。
      RTT 只取媒体 PeerConnection（transport.collectStats），不拿信令 WS 的
      rtt 冒充；统计还没回来时显示「已连接」，不把 UI 卡在「连接中…」。 */
  function connectionQuality() {
    if (!state.current) return { label: "—", cls: "idle" };
    if (state.joinError) return { label: "连接失败", cls: "bad" };
    if (state.joining) return { label: "连接中…", cls: "connecting" };
    if (state.connState === "disconnected") return { label: "断开", cls: "bad" };
    if (state.connState === "reconnecting" || !state.mediaConnected) return { label: "连接中…", cls: "connecting" };
    var s = state.stats || {};
    var rtt = s.rttMs == null ? null : Number(s.rttMs);
    var loss = s.lossPct == null ? 0 : Number(s.lossPct) || 0;
    if (rtt == null || !isFinite(rtt)) return { label: "已连接", cls: "good" };
    if (rtt < 80 && loss < 2) return { label: "良好", cls: "good" };
    if (rtt < 180 && loss < 5) return { label: "一般", cls: "fair" };
    return { label: "较差", cls: "poor" };
  }

  function renderRoom() {
    var ch = channelById(state.current);
    if (!ch) return;
    /* 手机端：进频道后顶栏让位给吸顶频道条 */
    var appEl = $("#app-view");
    if (appEl) appEl.classList.add("room-open");
    var input = $("#chat-input");
    if (input) input.placeholder = "发送给 " + ch.name;
    var pillText = $("#msg-pill-text");
    if (pillText) pillText.textContent = "发送消息给 " + ch.name;
    $("#room-name").textContent = ch.name;
    $("#room-backend").textContent = ch.offline ? "离线" : (ch.backend === "cloudflare" ? "云 · Cloudflare Worker" : "自建 · LiveKit");
    $("#room-backend").className = "badge " + (ch.offline ? "offline" : (ch.backend === "cloudflare" ? "cloud" : "self"));
    var list = roomMembers();
    $("#room-online").textContent = list.length + " / " + (ch.maxUsers || 20) + " 人在线";
    var qi = connectionQuality();
    var qel = $("#room-quality");
    qel.textContent = "连接质量：" + qi.label;
    qel.className = "quality-" + qi.cls;
    qel.title = state.stats && state.stats.rttMs != null
      ? "媒体 RTT " + Math.round(state.stats.rttMs) + " ms · 丢包 " +
        (state.stats.lossPct == null ? "—" : Number(state.stats.lossPct).toFixed(1) + "%")
      : "媒体链路统计尚未返回";

    $("#member-grid").innerHTML = list.map(function (m) {
      var flags = statusIcons(m);
      var shared = !!m.sharing;
      var mine = m.id === me().id;
      /* 头像在左、名字与状态在右：横向卡片，一屏能放下更多人，也更像成员条目。 */
      return '<div class="member-card' + (m.speaking ? " speaking" : "") +
        (shared ? " shared" : "") + '">' +
        avatarHTML(m) +
        '<div class="m-body"><span class="name">' + esc(m.name) + "</span>" +
        '<span class="tags">' + (mine ? "我" : "成员") +
        (m.speaking ? " · 说话中" : "") + "</span>" +
        (flags ? '<span class="m-flags">' + flags + "</span>" : "") + "</div>" +
        (shared && !mine ? '<button type="button" class="watch-screen" data-watch="' + esc(m.id) +
          '">观看共享</button>' : (shared && mine ? '<span class="watch-self">共享中</span>' : "")) +
        "</div>";
    }).join("");

    var sharer = list.filter(function (m) { return m.sharing; })[0];
    state.sharerId = sharer ? sharer.id : null;
    if (!sharer && state.screenWinId) closeScreenWindow(true);
    if (state.screenWinId && !list.some(function (m) { return m.id === state.screenWinId && m.sharing; })) {
      closeScreenWindow(true);
    }
    /* 共享画面只在独立窗口观看，主页面不再自动展开舞台。 */
    var stage = $("#screen-stage");
    if (stage) stage.hidden = true;
    var roomEl = $("#room");
    if (roomEl) roomEl.classList.remove("has-screen");
    $("#member-grid").hidden = false;
    $("#btn-stop-share").hidden = !state.sharing;

    var rc = $("#room-connect");
    if (rc) {
      rc.hidden = !(state.joining || state.joinError);
      rc.classList.toggle("error", !!state.joinError);
      var spinner = $("#room-connect-spinner");
      if (spinner) spinner.hidden = !!state.joinError;
      var rcTitle = $("#room-connect-title");
      var rcDetail = $("#room-connect-detail");
      var rcActions = $("#room-connect-actions");
      if (rcTitle) rcTitle.textContent = state.joinError ? "加入频道失败" : "正在加入频道…";
      if (rcDetail) rcDetail.textContent = state.joinError
        ? state.joinError
        : (state.room ? "正在建立媒体连接，请稍候…" : "正在向 Worker 申请频道票据…");
      if (rcActions) rcActions.hidden = !state.joinError;
    }
  }

  /** 日期分隔文案：今天 / 昨天 / M月D日（跨年份再带年份） */
  function dayLabel(ts) {
    var d = new Date(ts), now = new Date();
    var same = function (a, b) {
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    };
    if (same(d, now)) return "今天";
    var y = new Date(now.getTime() - 86400000);
    if (same(d, y)) return "昨天";
    return (d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "年") + (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }
  function chatFileHTML(f) {
    if (!f || typeof f !== "object") return "";
    var id = String(f.id || "");
    if (!/^[a-f0-9]{16,64}$/i.test(id)) return "";
    var url = "/api/voice/files/" + id;
    var name = String(f.name || "附件");
    var type = String(f.type || "");
    var size = formatBytes(f.size);
    if (type.indexOf("image/") === 0) {
      return '<a class="chat-image" href="' + url + '" target="_blank" rel="noopener noreferrer">' +
        '<img src="' + url + '" alt="' + esc(name) + '" loading="lazy"></a>' +
        '<span class="chat-file-meta">' + esc(name) + " · " + size + "</span>";
    }
    return '<a class="chat-file" href="' + url + '" download="' + esc(name) + '" rel="noopener">' +
      '<span class="chat-file-icon" aria-hidden="true">↓</span>' +
      '<span class="chat-file-text"><strong>' + esc(name) + "</strong><small>" + size +
      (type ? " · " + esc(type) : "") + "</small></span></a>";
  }
  function renderChat() {
    var list = $("#chat-messages"), html = "", lastDay = "";
    state.chatMessages.forEach(function (m) {
      var own = m.memberId === me().id;
      var ts = Number(m.ts) || Date.now();
      var day = new Date(ts).toDateString();
      if (day !== lastDay) {
        lastDay = day;
        html += '<div class="chat-day">' + esc(dayLabel(ts)) + "</div>";
      }
      var time = new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      html += '<article class="chat-message' + (own ? " own" : "") + '">' +
        avatarHTML({ name: m.name, color: m.color, avatarUrl: m.avatarUrl }, "chat-avatar") +
        '<div class="chat-content"><div class="chat-meta"><strong>' + esc(m.name) + "</strong><time>" + esc(time) +
        "</time></div>" +
        (m.text ? "<p>" + esc(m.text) + "</p>" : "") +
        (m.file ? chatFileHTML(m.file) : "") +
        "</div></article>";
    });
    list.innerHTML = html || '<p class="chat-empty">还没有消息，打个招呼吧</p>';
    $("#chat-unread").hidden = state.chatUnread < 1 || state.chatOpen;
    $("#chat-unread").textContent = state.chatUnread ? String(state.chatUnread) : "";
    $("#chat-mobile-unread").hidden = state.chatUnread < 1;
    $("#chat-mobile-unread").textContent = state.chatUnread ? String(state.chatUnread) : "";
    var pu = $("#msg-pill-unread");
    if (pu) {
      pu.hidden = state.chatUnread < 1;
      pu.textContent = state.chatUnread ? String(state.chatUnread) : "";
    }
    var form = $("#chat-form");
    if (form) {
      form.querySelectorAll("input, textarea, button").forEach(function (el) {
        el.disabled = !!state.localOnlyMode;
      });
    }
    if (state.localOnlyMode && !state.chatMessages.length) {
      list.innerHTML = '<p class="chat-empty">本机直连模式仅支持语音，聊天与成员管理暂不可用</p>';
    }
    $("#chat-panel").classList.toggle("collapsed", !state.chatOpen);
    $("#btn-chat-toggle").textContent = state.chatOpen ? "收起" : "展开";
    $("#btn-chat-toggle").setAttribute("aria-expanded", String(state.chatOpen));
    /* 手机端全屏聊天面板的显隐完全由 chat-drawer-open 控制 */
    if (window.matchMedia("(max-width:760px)").matches) {
      $("#chat-panel").classList.toggle("chat-drawer-open", state.chatOpen);
    }
  }
  function renderUserbar() {
    var m = me();
    var avatarUrl = safeCssUrl(m.avatarUrl);
    $("#me-name").textContent = m.name;
    // 游客：隐藏「+」添加频道入口与邀请入口（后台接口同样会拒绝，这里只是不给无效入口）
    ["#btn-add", "#btn-add-2", "#btn-invite"].forEach(function (sel) {
      var el = $(sel);
      if (el) el.hidden = isGuest();
    });
    $("#me-status").title = isGuest() ? "游客身份 · 临时账号，本次访问有效" : "";
    var av = $("#me-avatar");
    av.textContent = avatarUrl ? "" : m.name.slice(0, 1);
    av.style.background = safeColor(m.color);
    av.style.backgroundImage = avatarUrl ? 'url("' + avatarUrl + '")' : "";
    av.style.backgroundSize = "cover";
    av.style.backgroundPosition = "center";
    var mic = $("#btn-mic"), deaf = $("#btn-deaf");
    mic.setAttribute("aria-pressed", String(state.mic));
    mic.setAttribute("aria-label", state.mic ? "关闭麦克风" : "打开麦克风");
    mic.classList.toggle("off", !state.mic);
    deaf.setAttribute("aria-pressed", String(state.deaf));
    deaf.setAttribute("aria-label", state.deaf ? "恢复收听" : "静音全部");
    deaf.classList.toggle("off", state.deaf);
    $("#me-status").textContent = state.deaf ? "耳机已关闭" : (state.ptt ? "按键说话" : "在线");
    $("#call-info").hidden = !state.current;
    $("#conn-text").textContent = state.joinError ? "连接失败"
      : (state.joining || !state.mediaConnected ? "连接中" : "已连接");
    var q = state.stats || {};
    $("#rtt-text").textContent = !state.mediaConnected
      ? "延迟 — ms"
      : (q.rttMs == null ? "延迟 统计中…"
        : "延迟 " + Math.round(q.rttMs) + " ms · 丢包 " + (q.lossPct == null ? "—" : Number(q.lossPct).toFixed(1) + "%"));
  }

  function renderAll() {
    renderChannels(); renderMemberList(); renderRoom(); renderChat(); renderUserbar();
    /* 手机端：进频道后隐藏顶栏（吸顶频道条接手），离开展示回来 */
    var appEl = $("#app-view");
    if (appEl) appEl.classList.toggle("room-open", !!state.current);
    $("#v-layout").classList.toggle("no-members", state.membersCollapsed);
    $("#v-layout").classList.toggle("drawer-channels", state.drawer === "channels");
    $("#v-layout").classList.toggle("drawer-members", state.drawer === "members");
    $("#btn-menu").setAttribute("aria-expanded", String(state.drawer === "channels"));
    /* 手机端抽屉铺满左侧时，底栏那半截露出来很难看，打标记让 CSS 收掉 */
    if (appEl) appEl.classList.toggle("drawer-open", !!state.drawer);
  }

  /* ── 视图切换 ──────────────────────────────────────────────── */

  /** 当前是不是独立登录页 /voice/login（Worker 把同一份 HTML 也映射到那里）。 */
  function onLoginPage() {
    return /^\/voice\/login\/?$/.test(location.pathname);
  }

  /** 登录后回跳的站内地址（?next=）：AI Hub 用它把未登录访客送来登录，
      登录完直接回 /ai/。只接受本站路径，避免变成可被利用的开放跳转。 */
  function loginNext() {
    var raw = "";
    try { raw = new URLSearchParams(location.search).get("next") || ""; } catch (_) { return ""; }
    if (!raw || raw.length > 300) return "";
    if (raw.charAt(0) !== "/" || raw.charAt(1) === "/" || raw.indexOf("\\") >= 0) return "";
    if (/[\s\u0000-\u001f]/.test(raw)) return "";
    try {
      var target = new URL(raw, location.origin);
      if (target.origin !== location.origin) return "";
      if (/^\/voice\/login\/?$/.test(target.pathname)) return "";
      return target.pathname + target.search + target.hash;
    } catch (_) { return ""; }
  }

  /** 登录页与应用页互斥：切视图前必须把弹窗收干净，
      否则 modal 会留在顶层挡住登录表单，看起来就像「关不掉、卡在登录页」。 */
  function closeAllDialogs() {
    $$("dialog[open]").forEach(function (d) {
      try { d.close(); } catch (_) { d.removeAttribute("open"); }
    });
  }

  function showApp(user, badge) {
    if (user) {
      state.user = user;
      state.preview = false;
    }
    state.current = null;
    $("#auth-view").hidden = true;
    $("#app-view").hidden = false;
    $("#env-badge").hidden = false;
    $("#env-badge").textContent = badge || (state.capabilities.sfu ? "Cloudflare SFU" : "本地直连降级");
    $("#welcome").hidden = false;
    $("#room").hidden = true;
    $("#screen-stage").hidden = true;
    // 频道数据已就绪，撤掉「正在恢复登录态」遮罩，把视图交回 hidden 属性控制
    VoiceAuth.session.ready();
    renderAll();
  }
  function showAuth(reason) {
    closeAllDialogs();
    leaveChannel(true).catch(function () {});
    state.user = null;
    state.localSession = null;
    state.localOnlyMode = false;
    state.localNotice = "";
    state.channels = [];
    state.channelsLoading = false;
    state.current = null;
    clearInterval(state.demoTimer);
    // 会话已经失效：本机缓存的频道列表也一并清掉，避免换账号后短暂看到旧频道
    clearBootCache();
    // 清掉预登录标记与用户资料缓存，并按需初始化验证码 / Turnstile
    VoiceAuth.session.guest();
    // 登录页有独立地址：从应用视图掉线时直接跳过去（整页重载），
    // 比在 /voice 里就地换成登录壳更干净 —— 刷新 /voice 也不会再看到登录页。
    if (!onLoginPage()) {
      location.replace("/voice/login" + (reason ? "?reason=" + encodeURIComponent(reason) : ""));
      return;
    }
    $("#app-view").hidden = true;
    $("#auth-view").hidden = false;
    VoiceAuth.session.prepareGuest();
  }

  /* ── 真实房间 ──────────────────────────────────────────────── */
  function applyMic() {
    var enabled = state.talkMode === "ptt" ? state.pttDown : state.mic;
    if (state.transport) state.transport.setMic(enabled);
    renderUserbar();
    renderMemberList();
  }

  /* 阈值滑块的 0~100 → 传输层用的 RMS 线性值。
     曲线按实测标定：普通耳麦（开了回声消除 + 降噪 + 自动增益）正常说话
     RMS 只有 0.02~0.09，安静时底噪约 0.002~0.006。
     所以 1 档 ≈ 0.0026、默认 30 档 ≈ 0.02（刚好高于安静底噪、低于说话），
     100 档 ≈ 0.062（只放行大声）。
     滑块拖到 0 = 关闭门限（一直开麦），给「怎么调都没声音」留个确定的退路。 */
  function thresholdToRms(v) {
    var n = Math.max(0, Math.min(100, Number(v) || 0));
    return 0.002 + n * 0.0006;
  }
  /** 把当前说话方式 / 阈值推给传输层（未进频道时什么都不做）。 */
  function syncVoiceGate() {
    if (!state.transport || !state.transport.setVoiceGate) return;
    state.transport.setVoiceGate({
      enabled: state.talkMode === "voice" && Number(state.threshold) > 0,
      threshold: thresholdToRms(state.threshold)
    });
  }

  /* ── 设置弹窗：分类切换 + 说话方式 + 电平表 ─────────────────── */
  var setPane = "devices";
  function showPane(name) {
    setPane = name || "devices";
    $$(".set-tab").forEach(function (b) {
      var on = b.getAttribute("data-pane") === setPane;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    $$(".set-pane").forEach(function (p) {
      p.hidden = p.getAttribute("data-pane") !== setPane;
    });
  }

  function thresholdMarkPct(v) {
    return Math.max(0, Math.min(100, Math.round(thresholdToRms(v) / 0.11 * 100)));
  }
  function thresholdLabel(v) {
    return Number(v) > 0 ? "阈值 " + v : "阈值 0 · 已关闭（一直开麦）";
  }

  /** 统一设置 UI（打开弹窗和启动时都用它，避免两处状态对不上）。 */
  function renderTalkUI() {
    var voice = state.talkMode !== "ptt";
    $("#seg-voice").classList.toggle("on", voice);
    $("#seg-ptt").classList.toggle("on", !voice);
    $("#set-mode-voice").checked = voice;
    $("#set-mode-ptt").checked = !voice;
    $("#set-threshold").value = String(state.threshold);
    $("#set-threshold").disabled = !voice;
    $("#threshold-label").textContent = thresholdLabel(state.threshold);
    $("#set-meter-mark").style.left = thresholdMarkPct(state.threshold) + "%";
    $("#set-key-hint").textContent = voice ? "仅按键说话时使用" : "点「设置」后按一下要用的键";
  }

  function setTalkMode(mode, persist) {
    state.talkMode = mode === "ptt" ? "ptt" : "voice";
    state.ptt = state.talkMode === "ptt";
    if (persist) {
      localStorage.setItem("zf_voice_mode", state.talkMode);
      // 旧版只认这个键，留着同步一下，降级回老页面时行为不至于突变
      localStorage.setItem("zf_voice_ptt", state.ptt ? "1" : "0");
      toast(state.ptt ? "已切换为按键说话：按住快捷键才会开麦" : "已切换为语音激活：超过阈值自动开麦");
    }
    renderTalkUI();
    syncVoiceGate();
    applyMic();
    paintMeter();
  }

  var meterTimer = null;
  /** 电平条 + 门限状态文字。只在弹窗打开时轮询，关掉就停，别白烧 CPU。 */
  function paintMeter() {
    var fill = $("#set-meter-fill"), meter = $("#set-meter"), label = $("#set-gate-state");
    if (!fill) return;
    var t = state.transport;
    var pct = t ? Math.round((t.level || 0) * 100) : 0;
    fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
    if (meter) meter.classList.toggle("gated", !!t && t.gateEnabled && !t.gateOpen);
    if (!label) return;
    if (!t) label.textContent = "进频道后显示电平";
    else if (!t.micOn) label.textContent = "麦克风已关闭";
    else if (t.silentMs > 4000) label.textContent = "麦克风没有声音信号 · 检查设备或系统静音";
    else if (state.talkMode !== "voice") label.textContent = "按键说话模式，阈值不生效";
    else if (!t.gateEnabled) label.textContent = "阈值已关闭 · 一直开麦";
    else label.textContent = t.gateOpen ? "说话中 · 正在发送" : "静音中 · 未到阈值";
  }
  function startMeter() {
    clearInterval(meterTimer);
    paintMeter();
    meterTimer = setInterval(paintMeter, 120);
  }
  function stopMeter() {
    clearInterval(meterTimer);
    meterTimer = null;
  }

  function startStats() {
    clearInterval(state.statsTimer);
    // 统计轮询的回调是 async：clearInterval 只能阻止「下一次」触发，
    // 已经在途的 getStats() 仍会在离开频道后才 resolve，把旧频道的码率写进新房间。
    // 用自增代号作废在途结果，避免串数据。
    var statSeq = ++state.statsSeq;
    state.statsTimer = setInterval(async function () {
      var transport = state.transport;
      if (!transport) return;
      try {
        var s = await transport.getStats();
        if (statSeq !== state.statsSeq || state.transport !== transport) return;
        state.stats = s;
        renderUserbar(); renderRoom();
        if (state.current && state.sharerId) {
          var video = $("#screen-video");
          var dims = state.sharing && state.sharerId === me().id && state.shareParams
            ? state.shareParams.width + "×" + state.shareParams.height
            : (video && video.videoWidth ? video.videoWidth + "×" + video.videoHeight : "—");
          var actualFps = state.sharing && state.sharerId === me().id ? s.sendFps : s.recvFps;
          var fps = actualFps == null ? "—fps" : Math.round(actualFps) + "fps";
          var actualKbps = state.sharing && state.sharerId === me().id ? s.videoSendKbps : s.videoRecvKbps;
          var bitrate = actualKbps == null ? "— kbps" : Math.round(actualKbps) + " kbps";
          $("#screen-stat").textContent = dims + " · " + fps + " · " + bitrate + " · " +
            (s.rttMs == null ? "—" : Math.round(s.rttMs) + " ms");
        } else $("#screen-stat").textContent = "—";
      } catch (_) {}
    }, 2000);
  }

  /* 成员列表兜底校准。
     WebSocket 广播是主路径，但移动网络下会出现「连接看起来还活着、
     广播却收不到」的假活，界面就卡在只有自己一个人的状态。这里在
     进频道后 8 秒、以及之后每 60 秒（仅在自己看起来很孤单、或连接
     未就绪时）用 HTTP 拉一次快照对齐；顺带发现「服务端已经不认识我」
     时主动触发重连。平时有广播就完全不会发请求。 */
  function startMemberWatch() {
    clearInterval(state.memberWatchTimer);
    var seq = state.joinSeq;
    state.memberWatchFirst = setTimeout(check, 8000);
    state.memberWatchTimer = setInterval(check, 60000);
    async function check() {
      if (seq !== state.joinSeq || !state.current || state.preview) return;
      if (document.visibilityState !== "visible") return;
      var live = state.room && state.room.ws && state.room.ws.readyState === 1;
      if (live && state.members.length > 1) return;
      try {
        var r = await api("/api/voice/channels/" + encodeURIComponent(state.current) + "/members", "GET");
        if (seq !== state.joinSeq || !state.current) return;
        if (r && Array.isArray(r.members)) {
          var changed = r.members.length !== state.members.length ||
            r.members.some(function (m, i) {
              var o = state.members[i];
              return !o || o.id !== m.id || o.mic !== m.mic || !!o.speaking !== !!m.speaking || !!o.sharing !== !!m.sharing;
            });
          if (changed) { state.members = r.members; renderAll(); }
        }
        if (r && r.selfPresent === false && state.room && !state.room.closed &&
            typeof state.room.scheduleReconnect === "function") {
          state.room.scheduleReconnect(true);
        }
      } catch (_) {}
    }
  }
  function stopMemberWatch() {
    clearTimeout(state.memberWatchFirst);
    state.memberWatchFirst = null;
    clearInterval(state.memberWatchTimer);
    state.memberWatchTimer = null;
  }

  /* 从站点拉取本机会话凭证（仅内存缓存；登录态失效时返回 null） */
  async function ensureLocalSession() {
    if (state.localSession) return state.localSession;
    if (!state.user) return null;
    try {
      var d = await api("/api/voice/me", "GET");
      var s = d && d.localSession;
      if (typeof s === "string" && s) {
        state.localSession = s;
        return s;
      }
    } catch (_) {}
    return null;
  }

  /* 本机回环签发：登录后的公开频道凭站点签发的 localSession 向 127.0.0.1:7882
     换取 LiveKit 凭据，进房完全不经过 Cloudflare；服务未启动、版本过旧、私有频道
     或浏览器拦截时返回 null，自动回退站点 /join。与 local-token-server.mjs 配套。 */
  async function tryLocalJoin(id, ch) {
    if (ch.hasPassword) return null;
    var health = null;
    try {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 350);
      var hResp = await fetch("http://127.0.0.1:7882/health", { signal: ctrl.signal });
      clearTimeout(timer);
      if (hResp.ok) health = await hResp.json();
    } catch (_) {}
    if (!health || !health.ok || health.apiKey || !health.version) {
      state.localNotice = "本机服务未就绪或需升级 · 已降级站点链路";
      return null;
    }
    var localSession = await ensureLocalSession();
    if (!localSession) {
      state.localNotice = "未获取到本机会话凭证 · 已降级站点链路";
      return null;
    }
    try {
      var tResp = await fetch("http://127.0.0.1:7882/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: id, localSession: localSession })
      });
      if (!tResp.ok) {
        state.localNotice = "本机服务凭证无效或需升级 · 已降级站点链路";
        return null;
      }
      var data = await tResp.json();
      if (!data || !data.ok || !data.url || !data.token) {
        state.localNotice = "本机服务凭证无效或需升级 · 已降级站点链路";
        return null;
      }
      return {
        transport: "livekit",
        selfHosted: { url: data.url, token: data.token },
        channel: ch,
        settings: ch.settings || {},
        iceServers: [],
        wsUrl: null,
        local: true,
        notice: "本机直连模式（不经过 Cloudflare）· 仅语音，聊天与成员管理暂不可用"
      };
    } catch (_) {
      state.localNotice = "本机服务未就绪 · 已降级站点链路";
      return null;
    }
  }

  /* 本机模式下不建立站点房间 WebSocket，给传输层一个无操作占位以复用
     setState / announce / sendSignal 等接口，避免产生任何 Cloudflare 请求。 */
  function makeLocalRoomStub() {
    return {
      rtt: null,
      on: function () { return this; },
      setState: function () {},
      sendSignal: function () {},
      announce: function () {},
      send: function () {},
      close: function () {},
      connect: function () { return Promise.resolve(); }
    };
  }

  async function joinChannel(id, force) {
    var ch = channelById(id);
    if (!ch) return;
    if (state.current === id && !force) return;
    if (ch.offline) { toast("该自建频道当前离线，不影响其他频道"); return; }
    if (state.preview) { previewJoin(id); return; }

    // 同步占用本次加入的代号。连续点击时每次调用立刻拿到不同值；
    // 不能等 await leaveChannel() 之后再读 —— 那时所有点击的 leaveChannel
    // 都已执行完，会读到同一个值，旧流程就会被误判成「仍然有效」而各建一条
    // WebSocket，正是「频道里堆出一堆管理员」的根因。
    var seq = ++state.joinSeq;
    var room = null, transport = null;
    function cancelled() { return seq !== state.joinSeq; }
    function dispose() {
      if (room) room.close();
      if (transport) { try { transport.disconnect().catch(function () {}); } catch (_) {} }
      if (state.room === room) state.room = null;
      if (state.transport === transport) state.transport = null;
    }

    // 传入 seq：由 joinChannel 自己作废上一次流程，leaveChannel 不再重复自增
    await leaveChannel(true, seq);
    if (cancelled()) return;   // 已被更晚的切换取代，连 UI 都不要碰

    var password = "";
    if (ch.hasPassword) {
      password = window.prompt("这是私有频道，请输入加入口令：", "") || "";
      if (!password) return;
    }
    // 口令输入框是阻塞的，期间可能已有别的流程（被踢 / 管理员删频道 / 另一次点击）
    // 作废了本次加入；进频道前必须再确认一次，否则会把 UI 切到一个已作废的房间。
    if (cancelled()) return;
    state.current = id;
    state.joining = true;
    state.joinError = "";
    state.mediaConnected = false;
    state.connState = "";
    state.expanded[id] = true;
    state.drawer = "";
    state.watching = true;
    state.members = [];
    state.channelSettings = ch.settings;
    state.stats = { rttMs: null, lossPct: null };
    $("#welcome").hidden = true;
    $("#room").hidden = false;
    $("#screen-stage").hidden = true;
    renderAll();

    try {
      var join = await tryLocalJoin(id, ch);
      var localMode = !!join;
      state.localOnlyMode = localMode;
      if (!join) {
        join = await api("/api/voice/channels/" + encodeURIComponent(id) + "/join", "POST", { password: password });
        if (state.localNotice) { toast(state.localNotice); state.localNotice = ""; }
      }
      // 网络往返期间用户可能已经切到别的频道；此时绝不能再建立 WebSocket。
      if (cancelled()) return;
      state.join = join;
      if (join.notice) toast(join.notice);
      /* refresh：票据过期（4401）时自动重新取票，不用用户退出重进。
         私有频道要带上刚才输入的口令，否则二次取票会被 403。 */
      var refreshJoin = function () {
        return api("/api/voice/channels/" + encodeURIComponent(id) + "/join", "POST", { password: password });
      };
      if (localMode) {
        room = makeLocalRoomStub();
        state.members = [{
          id: state.user.id,
          name: state.user.displayName || state.user.name || "我",
          role: state.user.role,
          speaking: false
        }];
      } else {
        room = new VoiceTransport.VoiceRoomClient(join, { refresh: refreshJoin });
      }
      state.room = room;
      room.on("hello", function (m) {
        if (cancelled()) return;
        state.members = m.members || [];
        state.chatMessages = Array.isArray(m.chat) ? m.chat.slice(-50) : [];
        state.chatUnread = 0;
        renderChat();
        $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
        if (m.settings) { state.channelSettings = m.settings; if (state.transport) state.transport.applySettings(m.settings); }
        renderAll();
      });
      room.on("members", function (m) { if (cancelled()) return; state.members = m.members || []; renderAll(); });
      room.on("chat", function (m) {
        if (cancelled() || !m || !m.id || state.chatMessages.some(function (x) { return x.id === m.id; })) return;
        state.chatMessages.push(m);
        if (state.chatMessages.length > 100) state.chatMessages.shift();
        if (!state.chatOpen) state.chatUnread++;
        var box = $("#chat-messages");
        var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
        renderChat();
        if (state.chatPinned || nearBottom) box.scrollTop = box.scrollHeight;
        else $("#chat-new").hidden = false;
      });
      room.on("channel", function (m) {
        if (cancelled()) return;
        var currentChannel = channelById(id);
        if (currentChannel && m.name) currentChannel.name = m.name;
        if (m.name) $("#room-name").textContent = m.name;
        // 列表里暂时找不到该频道（异步时序）也把名字记到展开标记旁，避免渲染时回退旧名
        if (m.name && !currentChannel) { state.expanded[id] = true; }
        renderChannels(); renderRoom();
      });
      room.on("settings", function (m) {
        if (cancelled()) return;
        state.channelSettings = m.settings || state.channelSettings;
        if (state.transport) state.transport.applySettings(m.settings);
        var c = channelById(id);
        if (c) { c.settings = m.settings; c.revision = m.revision; }
        toast("管理员更新了频道音质 / 共享上限，已实时生效");
        renderAll();
      });
      room.on("notice", function (m) { if (!cancelled() && m.text) toast(m.text); });
      room.on("kicked", function (m) {
        if (cancelled()) return;
        toast(m.reason || "你已被移出频道"); leaveChannel(true);
      });
      room.on("forcedMute", function (m) {
        if (cancelled()) return;
        state.mic = false;
        applyMic();
        toast((m.by || "管理员") + " 将你禁言了");
      });
      room.on("error", function (e) { if (!cancelled()) toast(e.message || "房间连接异常"); });
      // 主动离开时 room.closed 为 true，不要再显示「重连中…」
      room.on("close", function () {
        if (!cancelled() && !room.closed) {
          state.connState = "reconnecting";
          renderAll();
        }
      });
      room.on("open", function () {
        if (!cancelled()) {
          if (state.connState === "reconnecting") state.connState = "";
          renderAll();
        }
      });
      transport = VoiceTransport.create(room, {
        join: join, me: state.user,
        deviceId: localStorage.getItem("zf_voice_mic") || "",
        noise: localStorage.getItem("zf_voice_noise") !== "0",
        echo: localStorage.getItem("zf_voice_echo") !== "0",
        agc: localStorage.getItem("zf_voice_agc") !== "0"
      });
      state.transport = transport;
      transport.on("connected", function () {
        if (cancelled()) return;
        state.mediaConnected = true;
        state.connState = "";
        renderAll();
      });
      transport.on("track", function () { if (!cancelled()) renderRoom(); });
      // 先把说话方式 / 激活阈值交给传输层，再等它采集麦克风，
      // 否则进频道最初那几秒会无视阈值一直发声音。
      syncVoiceGate();
      transport.on("speaking", function (on) {
        if (cancelled()) return;
        var now = Date.now();
        if (on || now - state.lastSpeakSent > 700) {
          state.lastSpeakSent = now;
          room.setState({ speaking: !!on });
        }
        var m = state.members.filter(function (x) { return x.id === state.user.id; })[0];
        if (m) m.speaking = !!on;
        renderMemberList(); renderRoom();
      });
      transport.on("stats", function (s) { if (!cancelled()) state.stats = s; });
      transport.on("screenEnded", function () { if (!cancelled()) onShareEnded(); });
      transport.on("micFallback", function () {
        if (!cancelled()) {
          localStorage.setItem("zf_voice_mic", "");
          if ($("#set-in")) $("#set-in").value = "";
          toast("原麦克风已断开，已切回系统默认");
        }
      });
      transport.on("error", function (e) { if (!cancelled()) toast(e.message || "媒体连接异常"); });
      transport.on("notice", function (m) { if (!cancelled() && m.text) toast(m.text); });
      transport.on("reconnecting", function () {
        if (!cancelled()) {
          state.mediaConnected = false; state.connState = "reconnecting";
          renderAll();
          toast("媒体连接中断，正在自动恢复");
        }
      });
      transport.on("reconnected", function () {
        if (!cancelled()) {
          state.mediaConnected = true; state.connState = "";
          renderAll();
          toast("媒体连接已恢复");
        }
      });
      transport.on("disconnected", function () {
        if (!cancelled()) {
          state.mediaConnected = false; state.connState = "disconnected";
          renderAll();
          toast("媒体连接已断开，请重新加入频道");
        }
      });
      /* 两路连接都必须有硬超时：只要有一路永远不结算，弹窗就会一直转圈，
         用户除了刷新页面没有任何出路。超时走 catch，弹窗切成失败态，
         并在文案里明确指出是哪一路卡住，方便对症处理。 */
      function stageTimeout(promise, ms, label) {
        return new Promise(function (resolve, reject) {
          var timer = setTimeout(function () {
            reject(new Error(label + "超时（" + Math.round(ms / 1000) + " 秒未完成）"));
          }, ms);
          promise.then(function (v) { clearTimeout(timer); resolve(v); },
            function (e) { clearTimeout(timer); reject(e); });
        });
      }
      var roomReady = room.connect();
      var mediaReady = transport.connect();
      var ready = await Promise.all([
        stageTimeout(roomReady, 30000, "房间连接"),
        stageTimeout(mediaReady, 30000, "媒体连接")
      ]);
      void ready;
      if (cancelled()) { dispose(); return; }
      state.joining = false;
      state.joinError = "";
      state.mediaConnected = true;
      state.connState = "";
      transport.setInputVolume(Number(localStorage.getItem("zf_voice_vol") || 100));
      transport.setDeaf(state.deaf);
      // 回填上次保存的成员音量（成员列表还没渲染时先记在 transport 上，attach 时会读取）
      var savedVols = loadMemberVolumes();
      Object.keys(savedVols).forEach(function (mid) {
        transport.memberVolumes[mid] = savedVols[mid] / 100;
      });
      applyMic();
      startStats();
      startMemberWatch();
      chime(true);
      renderAll();
      toast("已加入「" + ch.name + "」，正在连接麦克风…");
      transport.publishAudio().then(function () {
        if (cancelled()) return;
        transport.setInputVolume(Number(localStorage.getItem("zf_voice_vol") || 100));
        applyMic();
        toast("麦克风已连接");
      }).catch(function (micError) {
        if (cancelled()) return;
        state.mic = false;
        transport.setMic(false);
        applyMic();
        toast("已进入频道，但麦克风暂不可用：" + (micError.message || "请检查权限后在设置中重试"));
      });
    } catch (e) {
      // 已被更新的切换作废：只清理自己建立的连接，不弹旧频道的错误、不重置新频道 UI
      if (cancelled()) { dispose(); return; }
      dispose();
      state.joining = false;
      state.mediaConnected = false;
      state.connState = "disconnected";
      state.joinError = (e && e.message) || "未知错误";
      toast("加入失败：" + state.joinError);
      renderAll();
    }
  }

  async function leaveChannel(silent, seq) {
    // 独立的离开（挂断 / 被踢 / 频道删除）才让所有在途加入流程立即失效；
    // 由 joinChannel 调用的离开已经自带代号，不要重复自增把它自己也作废。
    if (seq === undefined) state.joinSeq++;
    var leaveSeq = state.joinSeq;
    // 作废在途的统计回调，并清掉所有与房间相关的定时器（含预览用的说话演示）。
    state.statsSeq++;
    clearInterval(state.statsTimer); state.statsTimer = null;
    stopMemberWatch();
    clearInterval(state.demoTimer); state.demoTimer = null;
    clearInterval(state.speakingTimer); state.speakingTimer = null;
    var room = state.room, transport = state.transport;
    state.room = null; state.transport = null; state.join = null;
    state.members = []; state.sharing = false; state.shareParams = null; state.sharerId = null;
    state.localOnlyMode = false;
    state.current = null; state.watching = true; state.stats = { rttMs: null, lossPct: 0 };
    state.joining = false; state.joinError = ""; state.mediaConnected = false; state.connState = "";
    closeScreenWindow(true);
    // 先同步关掉 WebSocket：这是「从旧频道退出」最关键的一步，不能等
    // 媒体清理（可能要等音频设备 / SFU 请求）完成后才执行。
    if (room) room.close();
    if (transport) { try { await transport.disconnect(); } catch (_) {} }
    if (leaveSeq !== state.joinSeq) return;
    var video = $("#screen-video");
    if (video) { video.srcObject = null; video.style.opacity = "0"; }
    $("#screen-placeholder").hidden = false;
    $("#btn-stop-share").hidden = true;
    $("#room").hidden = true;
    $("#welcome").hidden = false;
    $("#screen-stage").hidden = true;
    if (!silent) chime(false);
    renderAll();
  }

  function onShareEnded() {
    state.sharing = false;
    state.shareParams = null;
    var video = $("#screen-video");
    if (video && !state.watching) { video.srcObject = null; }
    if (state.room) state.room.setState({ sharing: false });
    renderAll();
  }

  /* ── 预览模式（仅布局验收） ───────────────────────────────── */
  function previewJoin(id) {
    state.current = id;
    state.drawer = "";
    state.expanded[id] = true;
    $("#welcome").hidden = true;
    $("#room").hidden = false;
    renderAll();
    var ch = channelById(id);
    if (ch && ch.offline) toast("该自建频道当前离线，不影响其他频道");
  }
  function startSpeakingDemo() {
    clearInterval(state.demoTimer);
    state.demoTimer = setInterval(function () {
      var ch = channelById(state.current);
      if (!ch) return;
      var all = roomMembers();
      all.forEach(function (m) { m.speaking = false; });
      if (all.length > 1 && Math.random() > 0.35) all[Math.floor(Math.random() * all.length)].speaking = true;
      renderChannels(); renderMemberList(); renderRoom();
    }, 2600);
  }

  /* ── 身份验证 ──────────────────────────────────────────────── */
  function bindAuth() {
    VoiceAuth.bindForms();
    VoiceAuth.on("message", function (t) { toast(t); });
    VoiceAuth.on("authed", function (user) {
      // 登录页登录成功后回到应用页（/voice/login → /voice），刷新、后退都不会
      // 再落到登录页；带 ?next= 的站内地址（AI Hub 的 /ai/）优先回那里。
      if (onLoginPage()) { location.replace(loginNext() || "/voice/"); return; }
      // auth.js 已经拿到用户对象，再取一次引导数据保证频道列表最新
      bootstrap(user);
    });
  }
  async function saveProfile(patch) {
    try {
      var result = await api("/api/voice/me", "PATCH", patch);
      state.user = result.user;
      var avatar = result.user.avatarUrl;
      if (avatar) result.user.avatarUrl = avatar + "?v=" + Date.now();
      VoiceAuth.session.cache(result.user);
      if (state.room) state.room.send({ t: "profile", name: result.user.displayName, avatarUrl: result.user.avatarUrl || "" });
      renderUserbar(); renderMemberList(); renderRoom();
      $("#profile-name").value = result.user.displayName;
      toast("个人资料已更新");
      return result.user;
    } catch (e) {
      toast("保存资料失败：" + (e.message || "请求失败"));
      throw e;
    }
  }
  function bindLogout() {
    var btn = $("#btn-logout");
    if (!btn) return;
    btn.addEventListener("click", async function () {
      closeDlg("dlg-settings");
      closeAllDialogs();
      clearBootCache();
      try { await VoiceAuth.logout(); } catch (_) { /* 网络失败也照常回登录页 */ }
      // 退出后直接回登录页地址：/voice 里不留任何登录壳，刷新也不会倒退
      location.replace("/voice/login");
    });
  }

  async function bootstrap(presetUser, prefetched) {
    try {
      // 「恢复登录态」路径下，/bootstrap 已经和 /me 并行发出了，这里直接复用，
      // 少一次串行往返——这是「刷新后要等很久才进大厅」的主要等待来源。
      var d = prefetched ? await prefetched : await api("/api/voice/bootstrap");
      if (d && d.__error) throw d.__error;
      var user = presetUser || (d && d.user);
      if (!user) { showAuth("expired"); return; }
      state.capabilities = d.capabilities || {};
      state.settings = d.settings || {};
      state.channels = d.channels || [];
      state.channelsLoading = false;
      if (user) writeBootCache(user, d);
      if (state.current) {
        // 用户已经从本地缓存的频道列表点进了房间：只刷新数据，不要把他踢回大厅
        state.user = user;
        renderAll();
        VoiceAuth.session.ready();
      } else {
        showApp(user, state.capabilities.sfu ? "Cloudflare SFU" : "本地直连降级 · 未配置 SFU");
      }
    } catch (e) {
      toast("无法读取频道配置：" + (e.message || "网络错误"));
      showAuth("error");
    }
  }

  /* ── 设备枚举 ──────────────────────────────────────────────── */
  async function refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      var list = await navigator.mediaDevices.enumerateDevices();
      var ins = list.filter(function (d) { return d.kind === "audioinput"; });
      var outs = list.filter(function (d) { return d.kind === "audiooutput"; });
      var selIn = $("#set-in"), selOut = $("#set-out");
      var keepIn = localStorage.getItem("zf_voice_mic") || "";
      var keepOut = localStorage.getItem("zf_voice_spk") || "";
      if (keepIn && !ins.some(function (d) { return d.deviceId === keepIn; })) {
        keepIn = "";
        localStorage.setItem("zf_voice_mic", "");
      }
      selIn.innerHTML = '<option value="">系统默认麦克风</option>' + ins.map(function (d, i) {
        return '<option value="' + esc(d.deviceId) + '">' + esc(d.label || ("麦克风 " + (i + 1))) + "</option>";
      }).join("");
      selOut.innerHTML = '<option value="">系统默认扬声器</option>' + outs.map(function (d, i) {
        return '<option value="' + esc(d.deviceId) + '">' + esc(d.label || ("扬声器 " + (i + 1))) + "</option>";
      }).join("");
      selIn.value = keepIn; selOut.value = keepOut;
    } catch (_) {}
  }

  async function reacquireMic() {
    if (!state.transport || typeof state.transport.refreshAudio !== "function") return;
    var requestedMic = localStorage.getItem("zf_voice_mic") || "";
    try {
      await state.transport.refreshAudio({
        deviceId: requestedMic,
        noise: localStorage.getItem("zf_voice_noise") !== "0",
        echo: localStorage.getItem("zf_voice_echo") !== "0",
        agc: localStorage.getItem("zf_voice_agc") !== "0"
      });
      applyMic();
      if (!state.transport.opts.deviceId && requestedMic) {
        localStorage.setItem("zf_voice_mic", "");
        if ($("#set-in")) $("#set-in").value = "";
        if (state.transport.kind !== "livekit") toast("麦克风已切回系统默认");
        else toast("麦克风设置已更新");
      } else toast("麦克风设置已更新");
    } catch (e) { toast("更新麦克风失败：" + (e.message || "权限被拒绝")); }
  }

  function setSinkId(deviceId) {
    var els = [$("#screen-video")].concat($$("#media-sink audio, #media-sink video"));
    els.forEach(function (el) {
      if (el && typeof el.setSinkId === "function") el.setSinkId(deviceId || "").catch(function () {});
    });
  }

  /* ── 私有频道对话框 ────────────────────────────────────────── */
  var editingChannel = null;
  var actionChannel = null;
  function openChannelActions(ch) {
    actionChannel = ch;
    $("#channel-action-name").textContent = ch.name;
    openDlg("dlg-channel-actions");
  }
  function openEditChannel(ch) {
    editingChannel = ch;
    $("#dlg-add-title").textContent = "编辑频道";
    $("#add-name").value = ch.name || "";
    $("#add-descr").value = ch.descr || "";
    $("#add-visibility").value = ch.visibility || "private";
    $("#add-password").value = "";
    $("#add-password").placeholder = "留空表示不修改";
    $("#add-backend-group").hidden = true;
    $("#add-self-fields").hidden = true;
    $("#btn-test-conn").hidden = true;
    $("#add-alert").hidden = true;
    openDlg("dlg-add");
  }
  function resetAddDialog() {
    editingChannel = null;
    $("#dlg-add-title").textContent = "添加私有频道";
    $("#add-password").placeholder = "留空则不需要口令";
    $("#add-backend-group").hidden = false;
    $("#add-self-fields").hidden = false;
  }
  async function deleteChannel(ch) {
    try {
      await api("/api/voice/channels/" + encodeURIComponent(ch.id), "DELETE");
      if (state.current === ch.id) await leaveChannel(true);
      state.channels = state.channels.filter(function (x) { return x.id !== ch.id; });
      renderAll(); toast("频道已删除");
    } catch (e) { toast("删除失败：" + (e.message || "网络错误")); }
  }
  function hostFromInput() { return $("#add-host").value.trim(); }
  function tlsChecked() { return $("#add-tls").checked; }
  function validateAdd(showAlert) {
    var alert = $("#add-alert");
    var backend = $("#add-backend").value;
    if (backend !== "self_hosted") { alert.hidden = true; return ""; }
    var host = hostFromInput();
    if (!host) return "请填写服务器域名（不要带 http:// 或路径）";
    if (!tlsChecked() && !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host)) {
      var msg = "当前站点是 HTTPS，浏览器会拦截 ws:// 连接（混合内容）。" +
        (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? "而且纯 IP 通常申请不到 TLS 证书。" : "") +
        " 请改用：① Cloudflare Tunnel 暴露成 wss 域名；② 域名 + DDNS + Let's Encrypt；③ 本机调试用 localhost。";
      if (showAlert) { alert.textContent = msg; alert.hidden = false; }
      return msg;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && tlsChecked()) {
      var m2 = "纯 IP 一般签不到受信任的 TLS 证书，wss 握手会失败；建议用 Cloudflare Tunnel 绑定域名。";
      if (showAlert) { alert.textContent = m2; alert.hidden = false; }
      return m2;
    }
    alert.hidden = true;
    return "";
  }

  /* ── 应用内交互 ────────────────────────────────────────────── */
  function bindApp() {
    /* 手机端输入框改成单行高（rows=2 会在 40px 高度里挤出滚动条） */
    if (window.matchMedia("(max-width:760px)").matches) {
      var ci = $("#chat-input");
      if (ci) ci.rows = 1;
    }
    $("#screen-video").addEventListener("loadedmetadata", function () { renderRoom(); });
    $("#screen-video").addEventListener("playing", function () { renderRoom(); });
    $("#btn-theme").addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      syncThemeMeta();
      try { localStorage.setItem("zf_voice_theme", next); } catch (_) {}
      toast(next === "light" ? "已切换浅色主题" : "已切换深色主题");
    });

    $$(".rail-btn[data-group]").forEach(function (b) {
      b.addEventListener("click", function () {
        state.group = b.getAttribute("data-group");
        $$(".rail-btn[data-group]").forEach(function (x) {
          var on = x === b;
          x.classList.toggle("active", on);
          x.setAttribute("aria-pressed", String(on));
        });
        renderChannels();
      });
    });

    $("#btn-channel-edit").addEventListener("click", function () {
      if (!actionChannel) return;
      closeDlg("dlg-channel-actions");
      openEditChannel(actionChannel);
    });
    $("#btn-channel-delete").addEventListener("click", function () {
      if (!actionChannel) return;
      if (!window.confirm("确定删除频道「" + actionChannel.name + "」？此操作不可撤销。")) return;
      var ch = actionChannel;
      closeDlg("dlg-channel-actions");
      deleteChannel(ch);
    });
    $("#channel-list").addEventListener("click", function (e) {
      var mm = e.target.closest("[data-member-menu]");
      if (mm) {
        e.preventDefault(); e.stopPropagation();
        openMemberMenu(mm.getAttribute("data-member-menu"));
        return;
      }
      var menu = e.target.closest("[data-channel-menu]");
      if (menu) {
        var channel = channelById(menu.getAttribute("data-channel-menu"));
        if (!channel) return;
        openChannelActions(channel);
        return;
      }
      var row = e.target.closest(".channel-row");
      if (!row) return;
      joinChannel(row.getAttribute("data-channel"));
    });

    $("#chat-messages").addEventListener("scroll", function (e) {
      var box = e.target;
      state.chatPinned = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      if (state.chatPinned) $("#chat-new").hidden = true;
    });
    $("#chat-new").addEventListener("click", function () {
      var box = $("#chat-messages"); box.scrollTop = box.scrollHeight;
      state.chatPinned = true; $("#chat-new").hidden = true;
    });
    $("#chat-input").addEventListener("input", function (e) {
      $("#chat-remaining").textContent = String(500 - e.target.value.length);
    });
    $("#chat-input").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); }
    });
    async function uploadChatFile(file) {
      if (!state.current || !state.room) { toast("请先加入频道"); return null; }
      if (!file) return null;
      if (file.size > 8 * 1024 * 1024) { toast("单个文件不能超过 8 MB"); return null; }
      var fd = new FormData();
      fd.append("channelId", state.current);
      fd.append("file", file);
      var btn = $("#btn-chat-file");
      if (btn) btn.disabled = true;
      $("#chat-remaining").textContent = "上传中…";
      try {
        var r = await fetch("/api/voice/files", { method: "POST", credentials: "same-origin", body: fd });
        var raw = await r.text(), d = {};
        try { d = raw ? JSON.parse(raw) : {}; } catch (_) {}
        if (!r.ok || !d.file) throw new Error((d && d.error) || httpMessage(r.status, "/api/voice/files"));
        return d.file;
      } catch (e) {
        toast("附件上传失败：" + (e.message || "网络错误"));
        return null;
      } finally {
        if (btn) btn.disabled = false;
        $("#chat-remaining").textContent = String(500 - ($("#chat-input").value || "").length);
      }
    }

    $("#btn-chat-file").addEventListener("click", function () { $("#chat-file").click(); });
    $("#chat-file").addEventListener("change", async function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      var uploaded = await uploadChatFile(file);
      if (!uploaded || !state.room) return;
      var caption = ($("#chat-input").value || "").trim().slice(0, 500);
      state.room.send({ t: "chat", text: caption, file: uploaded });
      if (caption) { $("#chat-input").value = ""; $("#chat-remaining").textContent = "500"; }
      toast("附件已发送");
    });
    $("#chat-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var text = $("#chat-input").value.trim();
      if (!text) { toast("请输入消息"); return; }
      if (text.length > 500) { toast("消息不能超过 500 个字符"); return; }
      if (!state.room) { toast("请先加入频道"); return; }
      state.room.send({ t: "chat", text: text });
      $("#chat-input").value = ""; $("#chat-remaining").textContent = "500";
    });
    function toggleChat() {
      state.chatOpen = !state.chatOpen;
      if (window.matchMedia("(max-width:760px)").matches) $("#chat-panel").classList.toggle("chat-drawer-open", state.chatOpen);
      if (state.chatOpen) state.chatUnread = 0;
      renderChat();
    }
    /* 同一个按钮只绑一次：2026-11-15 之前 #btn-chat-toggle 绑了两遍，
       两次 toggle 互相抵消，手机端点「聊天」永远打不开面板。 */
    $("#btn-chat-toggle").addEventListener("click", toggleChat);
    $("#btn-chat-mobile").addEventListener("click", toggleChat);
    var pill = $("#btn-msg-pill");
    if (pill) pill.addEventListener("click", function () {
      if (state.current) { state.chatOpen = true; state.chatUnread = 0; renderChat(); }
      else { state.drawer = "channels"; renderAll(); toast("先选一个频道再聊天"); }
    });
    var chatClose = $("#btn-chat-close");
    if (chatClose) chatClose.addEventListener("click", function () {
      state.chatOpen = false; renderChat();
    });
    $("#btn-hangup").addEventListener("click", function () { leaveChannel(false); });
    $("#btn-mic").addEventListener("click", function () {
      state.mic = !state.mic;
      toast(state.mic ? "麦克风已打开" : "麦克风已关闭");
      applyMic();
    });
    $("#btn-deaf").addEventListener("click", function () {
      state.deaf = !state.deaf;
      if (state.transport) state.transport.setDeaf(state.deaf);
      toast(state.deaf ? "已静音全部声音" : "已恢复收听");
      renderUserbar(); renderMemberList();
    });

    $("#btn-members").addEventListener("click", function () {
      if (window.matchMedia("(max-width:760px)").matches) state.drawer = state.drawer === "members" ? "" : "members";
      else {
        state.membersCollapsed = !state.membersCollapsed;
        $("#btn-members").setAttribute("aria-pressed", String(state.membersCollapsed));
      }
      renderAll();
    });
    $("#btn-menu").addEventListener("click", function () {
      state.drawer = state.drawer === "channels" ? "" : "channels"; renderAll();
    });
    /* 手机端吸顶频道条左侧「←」= 打开频道抽屉（等同顶栏菜单按钮） */
    var backBtn = $("#btn-room-back");
    if (backBtn) backBtn.addEventListener("click", function () {
      state.drawer = "channels"; renderAll();
    });
    /* 手机端吸顶条上的成员按钮：打开右侧成员抽屉 */
    var membersM = $("#btn-members-m");
    if (membersM) membersM.addEventListener("click", function () {
      state.drawer = state.drawer === "members" ? "" : "members"; renderAll();
    });
    /* banner 上的「⋯」与「邀请」 */
    var bannerMore = $("#btn-banner-more");
    if (bannerMore) bannerMore.addEventListener("click", function () {
      state.drawer = ""; renderAll(); openDlg("dlg-settings");
    });
    var invite = $("#btn-invite");
    if (invite) invite.addEventListener("click", async function () {
      var link = location.origin + "/voice/";
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(link);
        else throw new Error("no clipboard");
        toast("邀请链接已复制：" + link);
      } catch (_) {
        toast("邀请链接：" + link);
      }
    });
    $("#voice-main").addEventListener("click", function () {
      if (state.drawer) { state.drawer = ""; renderAll(); }
    });

    /* 成员栏：⋯ 菜单 / 观看共享 */
    $("#member-list").addEventListener("click", function (e) {
      var mm = e.target.closest("[data-member-menu]");
      if (mm) {
        if (state.localOnlyMode) return;
        openMemberMenu(mm.getAttribute("data-member-menu"));
        return;
      }
      var watch = e.target.closest("[data-watch]");
      if (watch) { openScreenWindow(watch.getAttribute("data-watch")); return; }
    });
    $("#member-grid").addEventListener("click", function (e) {
      var watch = e.target.closest("[data-watch]");
      if (watch) openScreenWindow(watch.getAttribute("data-watch"));
    });
    $("#member-volume").addEventListener("input", applyMemberMenuVolume);
    $("#btn-member-mute").addEventListener("click", function () {
      if (!state.room || !memberMenuId || !isAdmin()) return;
      state.room.mute(memberMenuId);
      toast("已发送禁言指令");
      closeDlg("dlg-member");
    });
    $("#btn-member-kick").addEventListener("click", function () {
      if (!state.room || !memberMenuId || !isAdmin()) return;
      if (!window.confirm("确定把该成员移出频道？")) return;
      state.room.kick(memberMenuId);
      toast("已发送踢出指令");
      closeDlg("dlg-member");
    });
    $("#btn-join-retry").addEventListener("click", function () {
      if (state.current) joinChannel(state.current, true);
    });
    $("#btn-join-cancel").addEventListener("click", function () { leaveChannel(false); });

    /* 屏幕共享 */
    $("#btn-share").addEventListener("click", function () {
      var ch = channelById(state.current);
      if (!ch) { toast("请先进入一个频道"); return; }
      var s = (state.channelSettings || ch.settings || {}).screen || {};
      if (s.enabled === false) { toast("管理员已关闭该频道的屏幕共享"); return; }
      var sharers = roomMembers().filter(function (m) { return m.sharing; }).length;
      if (!state.sharing && sharers >= (s.maxSharers || 2)) {
        toast("同时共享人数已达上限（" + (s.maxSharers || 2) + " 人）"); return;
      }
      var maxRes = Math.min(Number(s.maxHeight) || 1080, 2160);
      $("#share-limit").textContent = "最高 " + maxRes + "p / " + (s.maxFps || 30) + "fps / " +
        (s.maxBitrateKbps || 4000) + " kbps / 同时 " + (s.maxSharers || 2) + " 人";
      $$("#share-res option").forEach(function (o) { o.disabled = Number(o.value) > maxRes; });
      $$("#share-fps option").forEach(function (o) { o.disabled = Number(o.value) > (s.maxFps || 30); });
      $("#share-bitrate").max = String(Math.min(12000, (s.maxBitrateKbps || 4000) * 2));
      openDlg("dlg-share");
    });
    $("#share-bitrate").addEventListener("input", function (e) {
      var v = Number(e.target.value);
      $("#bitrate-label").textContent = v === 0 ? "自动" : (v >= 1000 ? (v / 1000).toFixed(2) + " Mbps" : v + " kbps");
    });
    $("#form-share").addEventListener("submit", async function (e) {
      e.preventDefault();
      if (state.preview || !state.transport) { toast("预览模式不能真正共享屏幕，请先登录并加入频道"); closeDlg("dlg-share"); return; }
      var res = Number($("#share-res").value);
      var presets = { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080], 1440: [2560, 1440], 2160: [3840, 2160] };
      var p = presets[res] || presets[720];
      var req = {
        width: p[0], height: p[1], fps: Number($("#share-fps").value),
        bitrateKbps: Number($("#share-bitrate").value) || undefined,
        contentHint: $("#share-hint").value, audio: $("#share-audio").checked,
        res: res
      };
      try {
        var effective = await state.transport.publishScreen(req, (state.channelSettings || {}).screen);
        state.shareParams = effective;
        state.sharing = true;
        state.watching = true;
        if (state.room) state.room.setState({ sharing: true });
        closeDlg("dlg-share");
        $("#screen-stat").textContent = effective.width + "×" + effective.height + " · " +
          effective.fps + "fps · " + effective.bitrateKbps + " kbps";
        renderAll();
        toast("开始共享屏幕：" + effective.width + "×" + effective.height + " / " + effective.fps + "fps");
      } catch (err) {
        toast(err.message || "共享失败");
      }
    });
    $("#btn-stop-share").addEventListener("click", async function () {
      if (state.transport) await state.transport.stopScreen();
      onShareEnded();
      toast("已停止共享");
    });
    $("#btn-pip").addEventListener("click", function () {
      var el = $("#screen-video");
      if (document.pictureInPictureEnabled && el && el.requestPictureInPicture && el.srcObject) {
        el.requestPictureInPicture().catch(function () { toast("画中画被浏览器拒绝，请先点击画面"); });
      } else toast("当前浏览器不支持画中画，或还没有可播放的画面");
    });
    $("#btn-stop-watch").addEventListener("click", function () {
      state.watching = !state.watching;
      var video = $("#screen-video");
      if (!state.watching) { if (video) video.style.opacity = "0"; toast("已停止观看该共享，节省带宽"); }
      else { if (video) video.style.opacity = "1"; toast("已恢复观看"); }
      $("#screen-placeholder").hidden = state.watching && !!(video && video.srcObject);
      renderRoom();
    });
    $("#screen-quality").addEventListener("change", async function (e) {
      var v = e.target.value;
      if (!state.transport || !state.sharerId) { toast("当前没有可调整的共享画面"); return; }
      if (state.sharerId === me().id) {
        state.transport.setScreenQuality(v);
        toast("共享画质已调整：" + e.target.options[e.target.selectedIndex].text);
        return;
      }
      if (state.transport.kind === "livekit") {
        state.transport.sharerIdentity = state.sharerId;
        var ok = await state.transport.requestScreenQuality(v);
        toast(ok ? "观看画质已调整：" + e.target.options[e.target.selectedIndex].text : "画质切换失败：对方客户端不支持");
        return;
      }
      if (state.room) state.room.sendSignal(state.sharerId, { kind: "quality", value: v });
      toast("观看画质请求已发送：" + e.target.options[e.target.selectedIndex].text);
    });
    $("#screen-volume").addEventListener("input", function (e) {
      var v = Number(e.target.value);
      if (!isFinite(v)) v = 100;
      var video = $("#screen-video");
      // volume 只吃 0~1，直接把 1.03 赋上去会抛 IndexSizeError；
      // 超过 100% 的放大由传输层用 WebAudio 增益补上（setMemberVolume）。
      if (video) video.volume = Math.max(0, Math.min(1, v / 100));
      if (state.transport && state.sharerId) state.transport.setMemberVolume(state.sharerId, v);
    });
    /* 全屏查看：共享画面本身、双击画面、顶部全屏按钮共用同一个入口 */
    function toggleScreenFullscreen() {
      var doc = document;
      var fsEl = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (fsEl) {
        var exit = doc.exitFullscreen || doc.webkitExitFullscreen;
        if (exit) { try { var ep = exit.call(doc); if (ep && ep.catch) ep.catch(function () {}); } catch (_) {} }
        return;
      }
      var stage = $("#screen-stage");
      var sharing = stage && !stage.hidden;
      // 有共享时放大的应该是「画面」而不是整个语音区（整个区还有成员条、
      // 聊天栏，全屏后画面并不会变大，这正是之前「放大没反应」的原因）。
      var target = sharing ? ($("#screen-main") || stage) : $("#voice-main");
      if (!target) return;
      var req = target.requestFullscreen || target.webkitRequestFullscreen;
      if (!req) { toast("当前浏览器不支持全屏，可按 F11 全屏浏览器"); return; }
      try {
        var p = req.call(target);
        if (p && p.catch) p.catch(function () { toast("全屏被浏览器拒绝：请先点击一下页面再试"); });
      } catch (_) { toast("无法进入全屏，可按 F11 全屏浏览器"); }
    }
    $("#btn-fs-screen").addEventListener("click", toggleScreenFullscreen);
    $("#screen-video").addEventListener("dblclick", toggleScreenFullscreen);
    $("#btn-fullscreen").addEventListener("click", toggleScreenFullscreen);

    /* 设置弹窗 */
    $("#btn-settings").addEventListener("click", function () {
      refreshDevices();
      $("#profile-name").value = state.user ? state.user.displayName : "";
      var preview = $("#profile-avatar-preview");
      var previewUrl = safeCssUrl(state.user && state.user.avatarUrl);
      preview.textContent = previewUrl ? "" : (state.user ? state.user.displayName.slice(0, 1) : "Z");
      preview.style.backgroundImage = previewUrl ? 'url("' + previewUrl + "?v=" + Date.now() + '")' : "";
      renderTalkUI();
      showPane(setPane || "devices");
      openDlg("dlg-settings");
      startMeter();
    });
    $("#dlg-settings").addEventListener("close", stopMeter);
    $$(".set-tab").forEach(function (b) {
      b.addEventListener("click", function () { showPane(b.getAttribute("data-pane")); });
    });
    $$('input[name="set-talkmode"]').forEach(function (r) {
      r.addEventListener("change", function () { if (r.checked) setTalkMode(r.value, true); });
    });
    $("#set-threshold").addEventListener("input", function (e) {
      state.threshold = Number(e.target.value) || 0;
      localStorage.setItem("zf_voice_threshold", String(state.threshold));
      $("#threshold-label").textContent = thresholdLabel(state.threshold);
      $("#set-meter-mark").style.left = thresholdMarkPct(state.threshold) + "%";
      syncVoiceGate();
      paintMeter();
    });
    /**
     * 头像压缩：浏览器端先裁成正方形、缩到 256px 再转 JPEG。
     * 以前是把原图直接 base64 上传，手机照片动辄 3~8 MB，会被前端的
     * 2 MB 限制或服务端 AVATAR_LIMIT 直接拒掉——用户看到的就是
     * 「头像改不了」。压缩后通常只有 20~40 KB，任何图片都能传上去。
     */
    function compressAvatar(file) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            var side = Math.min(w, h);
            if (!side) { URL.revokeObjectURL(url); reject(new Error("图片尺寸无效")); return; }
            var size = Math.min(256, side);
            var cv = document.createElement("canvas");
            cv.width = size; cv.height = size;
            var cx = cv.getContext("2d");
            if (!cx) { URL.revokeObjectURL(url); reject(new Error("浏览器不支持图片处理")); return; }
            cx.imageSmoothingEnabled = true;
            cx.imageSmoothingQuality = "high";
            cx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
            var out = cv.toDataURL("image/jpeg", 0.86);
            URL.revokeObjectURL(url);
            resolve(out);
          } catch (err) { URL.revokeObjectURL(url); reject(err); }
        };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("无法解析这张图片，请换一张试试")); };
        img.src = url;
      });
    }

    $("#profile-name").addEventListener("change", function () { saveProfile({ displayName: $("#profile-name").value.trim() }); });
    $("#btn-profile-save").addEventListener("click", function () {
      var name = $("#profile-name").value.trim();
      if (!name) { toast("请先填写显示名称"); $("#profile-name").focus(); return; }
      saveProfile({ displayName: name }).catch(function () {});
    });
    $("#profile-avatar").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast("头像仅支持 jpg / png / webp 图片"); e.target.value = ""; return; }
      if (file.size > 20 * 1024 * 1024) { toast("图片太大了（超过 20 MB），请换一张"); e.target.value = ""; return; }
      var hint = $("#profile-hint");
      if (hint) hint.textContent = "正在处理头像…";
      compressAvatar(file).then(function (dataUrl) {
        return saveProfile({ avatar: dataUrl }).then(function () {
          var shown = safeCssUrl(dataUrl);
          $("#profile-avatar-preview").style.backgroundImage = shown ? 'url("' + shown + '")' : "";
          $("#profile-avatar-preview").textContent = shown ? "" : $("#profile-name").value.slice(0, 1);
          if (hint) hint.textContent = "头像已更新（约 " + Math.round(dataUrl.length / 1024) + " KB）。";
        });
      }).catch(function (err) {
        // saveProfile 已经弹过错误提示，这里只补充上下文，避免连弹两个 toast
        if (hint) hint.textContent = "头像更新失败：" + (err && err.message || "未知错误");
      }).then(function () { e.target.value = ""; });
    });
    $("#btn-password").addEventListener("click", function () { openDlg("dlg-password"); });
    $("#form-password").addEventListener("submit", async function (e) {
      e.preventDefault();
      var oldPassword = $("#password-old").value;
      var newPassword = $("#password-new").value;
      if (newPassword.length < 10 || !/[a-z]/i.test(newPassword) || !/[0-9]/.test(newPassword)) { toast("新密码至少 10 位，且需同时包含字母和数字"); return; }
      if (newPassword !== $("#password-confirm").value) { toast("两次输入的新密码不一致"); return; }
      try {
        await api("/api/voice/password", "POST", { oldPassword: oldPassword, newPassword: newPassword });
        $("#form-password").reset(); closeDlg("dlg-password"); toast("密码已修改，其他登录会话已退出");
      } catch (err) { toast("修改密码失败：" + (err.message || "请求失败")); }
    });
    $("#set-vol").addEventListener("input", function (e) {
      $("#vol-label").textContent = e.target.value + "%";
      localStorage.setItem("zf_voice_vol", e.target.value);
      if (state.transport) state.transport.setInputVolume(Number(e.target.value));
    });
    ["noise", "echo", "agc"].forEach(function (k) {
      $("#set-" + k).addEventListener("change", function (e) {
        localStorage.setItem("zf_voice_" + k, e.target.checked ? "1" : "0");
        reacquireMic();
      });
    });
    $("#set-in").addEventListener("change", function (e) {
      localStorage.setItem("zf_voice_mic", e.target.value || ""); reacquireMic();
    });
    $("#set-out").addEventListener("change", function (e) {
      localStorage.setItem("zf_voice_spk", e.target.value || ""); setSinkId(e.target.value || "");
      toast("输出设备已切换");
    });
    $("#btn-set-key").addEventListener("click", function () {
      toast("请按下要用的快捷键（例如 V 或 空格），按 Esc 取消");
      var handler = function (ev) {
        ev.preventDefault();
        document.removeEventListener("keydown", handler, true);
        if (ev.key === "Escape") { toast("已取消设置"); return; }
        state.pttKey = ev.code || ev.key;
        localStorage.setItem("zf_voice_ptt_key", state.pttKey);
        $("#set-key").value = ev.key === " " ? "空格" : ev.key;
        toast("快捷键已设为 " + (ev.key === " " ? "空格" : ev.key));
      };
      document.addEventListener("keydown", handler, true);
    });
    $("#set-sounds").addEventListener("change", function (e) {
      state.sounds = e.target.checked;
      localStorage.setItem("zf_voice_sounds", state.sounds ? "1" : "0");
    });
    $("#form-settings").addEventListener("submit", function (e) { e.preventDefault(); });

    document.addEventListener("keydown", function (e) {
      if (state.talkMode !== "ptt" || !state.pttKey || e.repeat) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if ((e.code || e.key) === state.pttKey && !state.pttDown) { state.pttDown = true; applyMic(); }
    });
    document.addEventListener("keyup", function (e) {
      if (state.talkMode !== "ptt" || !state.pttKey) return;
      if ((e.code || e.key) === state.pttKey && state.pttDown) { state.pttDown = false; applyMic(); }
    });

    /* 添加私有频道 */
    function openAdd() {
      if (isGuest()) { toast("游客身份不能创建频道，请用邀请码注册后再试"); return; }
      $("#add-alert").hidden = true;
      var allowSelf = !!(state.settings && state.settings.allowUserSelfHosted) || isAdmin();
      var sel = $("#add-backend");
      sel.options[1].disabled = !allowSelf;
      if (!allowSelf && sel.value === "self_hosted") sel.value = "cloudflare";
      syncAddBackend();
      openDlg("dlg-add");
    }
    function syncAddBackend() {
      var isSelf = $("#add-backend").value === "self_hosted";
      $("#add-self-fields").hidden = !isSelf;
      $("#btn-test-conn").hidden = !isSelf;
      $("#add-alert").hidden = true;
    }
    var addBtn = $("#btn-add");
    if (addBtn) addBtn.addEventListener("click", openAdd);
    $("#btn-add-2").addEventListener("click", openAdd);
    $("#add-backend").addEventListener("change", syncAddBackend);
    $("#add-host").addEventListener("input", function () { $("#add-alert").hidden = true; });
    $("#add-tls").addEventListener("change", function () { $("#add-alert").hidden = true; });
    $("#btn-test-conn").addEventListener("click", async function () {
      var bad = validateAdd(true);
      if (bad) { toast("连接被拦下，请看下方中文指引"); return; }
      toast("正在从 Cloudflare Worker 探测…");
      try {
        var d = await api("/api/voice/servers/test", "POST", {
          host: hostFromInput(), port: Number($("#add-port").value) || 7880, tls: tlsChecked()
        });
        var alert = $("#add-alert");
        alert.textContent = (d.reachable ? "✓ 可达，延迟 " + d.latencyMs + " ms。" : "✗ 不可达。") + " " + d.message;
        alert.hidden = false;
      } catch (err) { toast("探测失败：" + err.message); }
    });
    $("#form-add").addEventListener("submit", async function (e) {
      e.preventDefault();
      var name = $("#add-name").value.trim();
      if (!name) { toast("请填写频道名称"); return; }
      if (editingChannel) {
        try {
          var patch = { name: name, descr: $("#add-descr").value.trim(), visibility: $("#add-visibility").value };
          if ($("#add-password").value) patch.password = $("#add-password").value;
          var updated = await api("/api/voice/channels/" + encodeURIComponent(editingChannel.id), "PATCH", patch);
          var at = state.channels.findIndex(function (x) { return x.id === editingChannel.id; });
          if (at >= 0) state.channels[at] = updated.channel;
          closeDlg("dlg-add"); $("#form-add").reset(); resetAddDialog(); renderAll();
          toast("频道设置已保存");
        } catch (err) { toast("保存失败：" + (err.message || "网络错误")); }
        return;
      }
      var bad = validateAdd(true);
      if (bad) { toast("请先修正连接地址"); return; }
      if (state.preview) {
        state.channels.push({
          id: "preview-" + Date.now(), name: name, descr: $("#add-descr").value.trim(),
          backend: $("#add-backend").value === "self_hosted" ? "self" : "cloudflare",
          visibility: $("#add-visibility").value, private: $("#add-visibility").value === "private",
          hasPassword: !!$("#add-password").value, maxUsers: 20, online: 0,
          offline: $("#add-backend").value === "self_hosted", revision: 1,
          settings: { audio: { bitrateKbps: 48 }, screen: { enabled: true, maxWidth: 1920, maxHeight: 1080, maxFps: 30, maxBitrateKbps: 4000, maxSharers: 2 } },
          members: []
        });
        closeDlg("dlg-add"); $("#form-add").reset(); syncAddBackend(); renderAll();
        toast("预览模式：仅添加到本地列表"); return;
      }
      var body = {
        name: name, descr: $("#add-descr").value.trim(),
        visibility: $("#add-visibility").value, password: $("#add-password").value,
        backend: $("#add-backend").value
      };
      if (body.backend === "self_hosted") {
        body.host = hostFromInput(); body.port = Number($("#add-port").value) || 7880; body.tls = tlsChecked();
      }
      try {
        var d = await api("/api/voice/channels", "POST", body);
        state.channels.push(d.channel);
        closeDlg("dlg-add");
        $("#form-add").reset(); syncAddBackend(); renderAll();
        toast("私有频道已创建，配置保存在 Cloudflare Worker");
      } catch (err) { toast("创建失败：" + err.message); }
    });

    /* 对话框关闭 */
    $$("[data-close]").forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-close");
        var f = b.closest("form");
        if (f && id === "dlg-add") { f.reset(); resetAddDialog(); syncAddBackend(); }
        closeDlg(id);
      });
    });
    /* 点遮罩也能关：<dialog> 原生只支持 ESC，点外面那片空白什么都不发生，
       很容易被当成「这个弹窗关不掉」。
       判据：事件 target 是 dialog 本身（内容区点击会命中子元素），
       且坐标落在 dialog 盒子外面（盒子内部还有 padding）。 */
    $$("dialog.dlg").forEach(function (d) {
      d.addEventListener("click", function (e) {
        if (e.target !== d || !d.open) return;
        var r = d.getBoundingClientRect();
        var outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        if (outside) closeDlg(d.id);
      });
    });
  }

  /* ── 初始化 ────────────────────────────────────────────────── */
  function init() {
    try {
      var saved = localStorage.getItem("zf_voice_theme");
      if (saved === "light" || saved === "dark") document.documentElement.setAttribute("data-theme", saved);
      syncThemeMeta();
      state.sounds = localStorage.getItem("zf_voice_sounds") !== "0";
      // 说话方式：新键 zf_voice_mode 优先，老用户只有 zf_voice_ptt（0/1）
      var savedMode = localStorage.getItem("zf_voice_mode");
      if (savedMode !== "voice" && savedMode !== "ptt") {
        savedMode = localStorage.getItem("zf_voice_ptt") === "1" ? "ptt" : "voice";
      }
      state.talkMode = savedMode;
      state.ptt = state.talkMode === "ptt";
      state.pttKey = localStorage.getItem("zf_voice_ptt_key") || "";
      var savedTh = localStorage.getItem("zf_voice_threshold");
      var thNum = Number(savedTh);
      state.threshold = savedTh !== null && isFinite(thNum)
        ? Math.max(0, Math.min(100, thNum)) : 30;
      $("#set-sounds").checked = state.sounds;
      $("#set-key").value = state.pttKey ? (state.pttKey === "Space" ? "空格" : state.pttKey.replace(/^Key/, "")) : "未设置";
      $("#set-vol").value = localStorage.getItem("zf_voice_vol") || "100";
      $("#vol-label").textContent = $("#set-vol").value + "%";
      ["noise", "echo", "agc"].forEach(function (k) {
        $("#set-" + k).checked = localStorage.getItem("zf_voice_" + k) !== "0";
      });
      renderTalkUI();
    } catch (_) {}

    bindAuth(); bindApp();
    renderTalkUI(); bindLogout();

    var params = new URLSearchParams(location.search);
    if (params.get("preview") === "1") {
      state.preview = true;
      state.channels = MOCK_CHANNELS.map(function (c) { return JSON.parse(JSON.stringify(c)); });
      showApp(null, "预览模式 · 不连后端");
      var preset = params.get("channel");
      if (preset && channelById(preset)) previewJoin(preset);
      startSpeakingDemo();
      return;
    }
    if (onLoginPage()) {
      /* 独立登录页 /voice/login：这里只负责登录。
         如果这台设备其实还登录着（直接访问或书签），判定后自动回 /voice，
         避免「已登录却停在登录页」。 */
      $("#auth-view").hidden = false;
      $("#app-view").hidden = true;
      var reason = params.get("reason");
      VoiceAuth.bootstrap().then(function (user) {
        if (user) { location.replace(loginNext() || "/voice/"); return; }
        VoiceAuth.renderAvatarPreview();
        if (reason === "expired") toast("登录状态已过期，请重新登录");
        else if (reason === "error") toast("无法读取频道配置，请检查网络后重试");
      });
      return;
    }
    if (VoiceAuth.session.hinted()) {
      // <head> 里的同步脚本已经把视图切成「预登录」，登录页一次都不会闪。
      // 现在不再盖全屏「正在恢复登录态」遮罩：有本地缓存就直接把大厅画出来，
      // 没有缓存也立刻显示应用壳 + 「正在同步频道…」，网络回来只做静默刷新。
      var cached = VoiceAuth.session.cached();
      var boot = cached ? readBootCache(cached.id) : null;
      if (boot) {
        state.capabilities = boot.capabilities || {};
        state.settings = boot.settings || {};
        state.channels = boot.channels || [];
        state.channelsLoading = false;
      } else {
        state.channelsLoading = true;
      }
      if (cached) { state.user = cached; renderUserbar(); }
      $("#auth-view").hidden = true;
      $("#app-view").hidden = false;
      if (cached && boot) {
        // 秒开：先用上一份频道列表渲染，/me 与 /bootstrap 在后台继续跑
        showApp(cached, state.capabilities.sfu ? "Cloudflare SFU" : "本地直连降级 · 未配置 SFU");
      } else {
        renderAll();
      }
      // 关键提速：先把 /api/voice/bootstrap 发出去，和 VoiceAuth 内部的 /me
      // 并行跑。以前是 /me 回来 → showApp 之前再等 /bootstrap，两个 RTT 串着，
      // 刷新页面就明显卡一下。
      var prefetch = api("/api/voice/bootstrap").catch(function (e) { return { __error: e }; });
      VoiceAuth.bootstrap().then(function (user) {
        if (user) bootstrap(user, prefetch);
        // Cookie 标记还在但服务端会话已失效（过期 / 被管理员踢下线）：
        // showAuth 会整页跳到 /voice/login，不会在应用壳里留一个登录页
        else showAuth("expired");
      });
    } else {
      // /voice 是应用页，登录壳只住在 /voice/login。没有任何登录痕迹时
      // 直接过去，省掉「先渲染登录页再跳」的那一下闪动。
      location.replace("/voice/login");
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
