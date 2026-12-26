/* ZF语音 · 直播广场（网页端观看，只读订阅） */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var listEl = $("#live-list");
  var mask = $("#watch-mask");
  var videoEl = $("#watch-video");
  var statusEl = $("#watch-status");
  var titleEl = $("#watch-title");
  var currentRoom = null;
  var audioEl = null;
  var timer = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function fmtTime(ts) {
    if (!ts) return "";
    var d = new Date(Number(ts));
    var hh = String(d.getHours()).padStart(2, "0");
    var mm = String(d.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  async function api(path, opts) {
    var r = await fetch(path, opts);
    var j = await r.json().catch(function () { return {}; });
    return { status: r.status, data: j };
  }

  async function loadList() {
    var res = await api("/api/voice/live");
    if (res.status !== 200) {
      listEl.innerHTML = '<div class="empty">直播列表加载失败（' + res.status + "）</div>";
      return;
    }
    var items = (res.data && res.data.items) || [];
    $("#live-count").textContent = items.length ? "在线 " + items.length + " 路" : "";
    if (!items.length) {
      listEl.innerHTML = '<div class="empty">当前没有正在直播的频道，稍后再来看看吧。</div>';
      return;
    }
    listEl.innerHTML = "";
    items.forEach(function (it) {
      var card = document.createElement("div");
      card.className = "card";
      card.innerHTML =
        '<div class="thumb">🔴 直播中</div>' +
        '<div class="body">' +
          '<p class="title">' + esc(it.title) + "</p>" +
          '<div class="meta">' + esc(it.ownerName || "匿名") + " · 开播 " + fmtTime(it.startedAt) + "</div>" +
          '<div class="actions"><button type="button" class="btn primary">观看</button></div>' +
        "</div>";
      card.querySelector("button").addEventListener("click", function () { watch(it); });
      listEl.appendChild(card);
    });
  }

  async function watch(stream) {
    statusEl.textContent = "正在获取观看令牌…";
    titleEl.textContent = stream.title || "直播";
    mask.classList.add("on");

    var res;
    try {
      res = await api("/api/voice/live/" + encodeURIComponent(stream.liveId) + "/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
    } catch (e) {
      statusEl.textContent = "网络错误：" + (e && e.message);
      return;
    }
    if (res.status === 401) {
      statusEl.textContent = "需要登录后才能观看；";
      var a = document.createElement("a");
      a.href = "/voice/login"; a.textContent = "去登录";
      statusEl.appendChild(a);
      return;
    }
    if (res.status !== 200) {
      statusEl.textContent = (res.data && res.data.error) || "获取令牌失败（" + res.status + "）";
      return;
    }

    var SDK = window.LivekitClient;
    if (!SDK || !SDK.Room) { statusEl.textContent = "LiveKit 组件加载失败，请刷新重试。"; return; }

    var room = new SDK.Room();
    currentRoom = room;

    room.on("trackSubscribed", function (track) {
      if (track.kind === "video") {
        track.attach(videoEl);
      } else if (track.kind === "audio") {
        if (!audioEl) { audioEl = new Audio(); audioEl.autoplay = true; }
        track.attach(audioEl);
      }
    });
    room.on("trackUnsubscribed", function (track) {
      if (track.detach) track.detach();
    });
    room.on("disconnected", function () { statusEl.textContent = "已断开直播。"; });

    try {
      await room.connect(res.data.livekitUrl, res.data.token, { autoSubscribe: true });
      statusEl.textContent = "已接入，等待主播画面…";
    } catch (e) {
      statusEl.textContent = "连接直播失败：" + (e && e.message);
    }
  }

  function closeWatch() {
    try { if (currentRoom) currentRoom.disconnect(); } catch (_) {}
    currentRoom = null;
    if (audioEl) { try { audioEl.pause(); } catch (_) {} audioEl = null; }
    videoEl.innerHTML = "";
    mask.classList.remove("on");
  }

  $("#watch-close").addEventListener("click", closeWatch);
  mask.addEventListener("click", function (e) { if (e.target === mask) closeWatch(); });

  loadList().catch(function (e) { listEl.innerHTML = '<div class="empty">加载失败：' + esc(e && e.message) + "</div>"; });
  timer = setInterval(loadList, 8000);
})();
