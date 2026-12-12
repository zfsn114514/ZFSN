(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var params = new URLSearchParams(location.search);
  var memberId = params.get("member") || "";
  var memberName = params.get("name") || "成员";
  var video = $("#view-video");
  var audio = $("#view-audio");
  var stageEmpty = $("#stage-empty");
  var stageError = $("#stage-error");
  var qualityPop = $("#quality-pop");
  var state = { muted: false, volume: 1, lastVolume: 1, playing: true, quality: "auto", qualityLockUntil: 0 };
  var attachTimer = null;

  function bridge() {
    try { return window.opener && window.opener.__ZFVoiceScreenBridge; } catch (_) { return null; }
  }
  function status(text) { $("#view-sub").textContent = text; }
  function fail(text) {
    stageEmpty.hidden = true;
    stageError.hidden = false;
    $("#stage-error-text").textContent = text || "共享轨道尚未就绪。";
    status("连接失败");
  }
  function qualityText(q) {
    return { "1080": "1080P 高清", "720": "720P 标清", "480": "480P 流畅", "360": "360P 省流", auto: "自动" }[q] || "自动";
  }
  function paintQuality() {
    $("#quality-label").textContent = qualityText(state.quality);
    document.querySelectorAll("#quality-pop [data-quality]").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-quality") === state.quality);
    });
  }
  function paintVolume() {
    var muted = state.muted || state.volume <= 0;
    $("#btn-mute").setAttribute("aria-pressed", String(muted));
    $("#btn-mute").setAttribute("aria-label", muted ? "取消静音" : "静音");
    $("#btn-mute .ico-volume").hidden = muted;
    $("#btn-mute .ico-muted").hidden = !muted;
    $("#volume").value = String(Math.round((state.muted ? 0 : state.volume) * 100));
    var v = state.muted ? 0 : state.volume;
    try { video.volume = v; } catch (_) {}
    try { audio.volume = v; } catch (_) {}
  }
  function paintPlay() {
    $("#btn-play .ico-pause").hidden = !state.playing;
    $("#btn-play .ico-play").hidden = state.playing;
    $("#btn-play").setAttribute("aria-label", state.playing ? "暂停" : "继续观看");
    $("#btn-play").title = state.playing ? "暂停" : "继续观看";
  }
  function playAll() {
    var p1 = video.play ? video.play() : Promise.resolve();
    /* 音频轨可能被浏览器自动播放策略单独拦下；不能因为音频被拦就把
       视频也标记成「暂停」，否则中间按钮的图标会和画面状态相反。 */
    if (audio.srcObject && audio.play) audio.play().catch(function () {});
    p1.then(function () {
      state.playing = true; paintPlay(); stageEmpty.hidden = true;
    }).catch(function () {
      state.playing = false; paintPlay();
      status("点击中间的播放按钮开始观看");
    });
  }
  function setStreams(data) {
    if (!data || !data.video) return false;
    video.srcObject = data.video;
    if (data.audio) {
      audio.srcObject = data.audio;
      video.muted = true;
      audio.muted = false;
    } else {
      audio.srcObject = null;
      video.muted = false;
    }
    $("#view-title").textContent = (data.name || memberName) + " 的屏幕共享";
    stageError.hidden = true;
    stageEmpty.hidden = false;
    paintVolume();
    playAll();
    status("正在播放共享画面");
    return true;
  }
  function attach(attempt) {
    attempt = attempt || 0;
    var b = bridge();
    if (!b || !b.attach) {
      if (attempt < 12) { attachTimer = setTimeout(function () { attach(attempt + 1); }, 350); return; }
      fail("无法连接父窗口。请从 ZF语音页面重新点击「观看共享」。");
      return;
    }
    var data = null;
    try { data = b.attach(); } catch (e) { data = null; }
    if (!data || !data.video) {
      if (attempt < 18) { attachTimer = setTimeout(function () { attach(attempt + 1); }, 350); return; }
      fail("共享轨道还没有就绪，可能是对方刚开启共享或网络较慢。");
      return;
    }
    setStreams(data);
  }
  function toggleMute() {
    if (state.muted || state.volume <= 0) {
      state.muted = false;
      if (state.volume <= 0) state.volume = state.lastVolume || 1;
    } else {
      state.lastVolume = state.volume;
      state.muted = true;
    }
    paintVolume();
  }
  function togglePlay() {
    if (state.playing) {
      try { video.pause(); } catch (_) {}
      try { audio.pause(); } catch (_) {}
      state.playing = false; paintPlay();
    } else {
      playAll();
    }
  }
  function setQuality(q) {
    state.quality = q || "auto";
    /* 切层后解码尺寸要一两秒才跟上；先别让统计立刻把用户刚点的档位改回去。 */
    state.qualityLockUntil = Date.now() + 3000;
    paintQuality();
    var b = bridge();
    if (b && b.control) {
      Promise.resolve(b.control("quality", state.quality)).catch(function () {});
    }
    status("观看画质：" + qualityText(state.quality));
  }
  function refreshStats() {
    var b = bridge();
    if (!b || !b.stats) { status("父窗口已关闭"); return; }
    var s = b.stats();
    var w = video.videoWidth || s.width || 0, h = video.videoHeight || s.height || 0;
    /* 分辨率按钮显示实际解码高度，而不是只显示「我点了什么」：
       切 720 档但发送端没有对应层时，这里会诚实回显真实画面。 */
    if (h) {
      var actual = h >= 1000 ? "1080" : (h >= 700 ? "720" : (h >= 450 ? "480" : "360"));
      if (actual !== state.quality && state.quality !== "auto" && Date.now() > state.qualityLockUntil) {
        state.quality = actual;
        paintQuality();
      }
    }
    var bits = [];
    if (w && h) bits.push(w + "×" + h);
    if (s.fps != null) bits.push(s.fps + " fps");
    if (s.kbps != null) bits.push(s.kbps + " kbps");
    if (s.rttMs != null) bits.push(s.rttMs + " ms");
    if (s.lost != null && s.lost > 0) bits.push("丢包 " + s.lost.toFixed(1) + "%");
    $("#view-stat").textContent = bits.join(" · ") || "—";
    if (!video.paused) stageEmpty.hidden = true;
  }

  $("#btn-close").addEventListener("click", function () {
    var b = bridge(); if (b && b.closed) b.closed();
    try { window.close(); } catch (_) {}
  });
  $("#btn-mute").addEventListener("click", toggleMute);
  $("#volume").addEventListener("input", function (e) {
    var v = Math.max(0, Math.min(100, Number(e.target.value))) / 100;
    state.volume = v;
    if (v > 0) { state.lastVolume = v; state.muted = false; }
    paintVolume();
  });
  $("#btn-play").addEventListener("click", togglePlay);
  $("#btn-full").addEventListener("click", function () {
    var el = document.documentElement;
    if (document.fullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen || function () {}).call(document);
      return;
    }
    var req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) { status("当前浏览器不支持全屏"); return; }
    try {
      var p = req.call(el);
      if (p && p.catch) p.catch(function () { status("全屏被浏览器拒绝"); });
    } catch (_) { status("无法进入全屏"); }
  });
  $("#btn-quality").addEventListener("click", function (e) {
    e.stopPropagation();
    qualityPop.hidden = !qualityPop.hidden;
    $("#btn-quality").setAttribute("aria-expanded", String(!qualityPop.hidden));
  });
  document.addEventListener("click", function (e) {
    if (qualityPop.hidden) return;
    if (!e.target.closest(".quality-wrap")) {
      qualityPop.hidden = true;
      $("#btn-quality").setAttribute("aria-expanded", "false");
    }
  });
  document.querySelectorAll("#quality-pop [data-quality]").forEach(function (b) {
    b.addEventListener("click", function () {
      setQuality(b.getAttribute("data-quality"));
      qualityPop.hidden = true;
      $("#btn-quality").setAttribute("aria-expanded", "false");
    });
  });
  $("#btn-retry").addEventListener("click", function () {
    stageError.hidden = true; stageEmpty.hidden = false;
    clearTimeout(attachTimer); attach(0);
  });
  video.addEventListener("loadedmetadata", function () { stageEmpty.hidden = true; refreshStats(); });
  video.addEventListener("error", function () { fail("视频解码失败，请重试。"); });
  window.addEventListener("beforeunload", function () {
    clearTimeout(attachTimer);
    var b = bridge(); if (b && b.closed) b.closed();
  });

  paintQuality(); paintVolume(); paintPlay();
  status("正在连接共享画面…");
  attach(0);
  setInterval(refreshStats, 2000);
})();
