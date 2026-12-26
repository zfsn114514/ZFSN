/*!
 * ZFSN 统一图片查看器
 *   滚轮 / 按钮 / 双击 / 双指捏合缩放，任意比例可拖动平移，多图可上一张/下一张
 *   （左右键、箭头、触屏左右滑），Esc 关闭，0 / 适应按钮回到「铺满屏幕」。
 *
 *   尺寸策略：打开时先按舞台算一个「适配尺寸」（contain，小图会放大、大图会缩小），
 *   写进 img 的 width/height，之后所有缩放都是相对这个适配尺寸的倍数。
 *   以前只写 max-width/max-height，百分比在网格行里没解析成功 ——
 *   1024×1024 的图在 960 高的舞台里会溢出被裁掉 82px，这是本次修掉的主缺陷。
 *
 * 自动接入：
 *   作品详情大图 #wd-img、留言图片 .msg-imgs img、AI Hub 附件图 .message-attachments img
 * 也可手动调用：
 *   ZFSNImageViewer.open(
 *     [{src, alt, caption, name, meta, like:{count,on}, download:{href,filename}}],
 *     index,
 *     {label, wrap, onLike(item), onClose}
 *   )
 */
(function () {
  "use strict";
  if (window.ZFSNImageViewer) return;

  var MIN_SCALE = 0.02;   /* 相对适配尺寸的最小 2%（再小就只剩几个像素的点） */
  var BASE_SCALE = 1;     /* 1 = 适配屏幕 */
  var MAX_SCALE = 6;
  var DBL_SCALE = 2.5;
  var ZOOM_STEP = 1.35;

  var docEl = document.documentElement;
  var S = {
    open: false,
    items: [],
    index: 0,
    opts: {},
    el: null,
    view: { scale: BASE_SCALE, tx: 0, ty: 0 },
    fit: { w: 0, h: 0 },
    lastFocus: null,
    onKey: null,
    onResize: null,
    onPop: null,
    tipTimer: 0,
    pointers: new Map(),
    pinchDist: 0,
    pinchScale: 1,
    moved: false,
    downX: 0,
    downY: 0,
    lastTap: 0,
    tapX: 0,
    tapY: 0,
    suppressClick: false,
    downBlank: false,
    likeBusy: false
  };

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function focusables(root) {
    return Array.prototype.slice.call(root.querySelectorAll(
      'button:not([hidden]):not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) { return el.offsetParent !== null || el === document.activeElement; });
  }

  function normalize(items) {
    var out = [];
    (Array.isArray(items) ? items : [items]).forEach(function (it) {
      if (!it) return;
      if (typeof it === "string") it = { src: it };
      var src = it.src || it.url || "";
      if (!src) return;
      out.push({
        src: src,
        alt: it.alt || it.title || it.caption || it.name || "图片预览",
        caption: it.caption || "",
        name: it.name || "",
        meta: it.meta || "",
        like: it.like || null,
        download: it.download || null
      });
    });
    return out;
  }

  function refs() {
    var root = S.el;
    if (!root) return {};
    return {
      mask: root,
      stage: root.querySelector(".ziv-stage"),
      img: root.querySelector(".ziv-img"),
      err: root.querySelector(".ziv-err"),
      load: root.querySelector(".ziv-load"),
      tip: root.querySelector(".ziv-zoomtip"),
      counter: root.querySelector(".ziv-counter"),
      caption: root.querySelector(".ziv-caption"),
      info: root.querySelector(".ziv-info"),
      infoName: root.querySelector(".ziv-info-name"),
      infoMeta: root.querySelector(".ziv-info-meta"),
      like: root.querySelector(".ziv-like"),
      likeIcon: root.querySelector(".ziv-like i"),
      likeNum: root.querySelector(".ziv-like span"),
      dl: root.querySelector(".ziv-dl"),
      prev: root.querySelector("[data-ziv-prev]"),
      next: root.querySelector("[data-ziv-next]")
    };
  }

  function applyView() {
    var r = refs();
    if (!r.img) return;
    r.img.style.transform = "translate(" + S.view.tx + "px," + S.view.ty + "px) scale(" + S.view.scale + ")";
  }

  /* 按舞台算适配尺寸：contain，小图放大、大图缩小，写死 px 供后续倍数缩放 */
  function refit(keepView) {
    var r = refs();
    if (!r.stage || !r.img) return;
    var iw = r.img.naturalWidth, ih = r.img.naturalHeight;
    if (!iw || !ih) return;
    var st = r.stage.getBoundingClientRect();
    var cs = window.getComputedStyle(r.stage);
    var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var availW = Math.max(40, st.width - padX);
    var availH = Math.max(40, st.height - padY);
    var k = Math.min(availW / iw, availH / ih);
    S.fit.w = Math.round(iw * k);
    S.fit.h = Math.round(ih * k);
    r.img.style.width = S.fit.w + "px";
    r.img.style.height = S.fit.h + "px";
    if (!keepView) {
      S.view.scale = BASE_SCALE;
      S.view.tx = 0;
      S.view.ty = 0;
    } else {
      clampPan();
    }
    applyView();
  }

  function resetView() {
    S.view.scale = BASE_SCALE;
    S.view.tx = 0;
    S.view.ty = 0;
    var r = refs();
    if (r.img) r.img.style.transform = "";
    if (r.tip) r.tip.hidden = true;
  }

  function clampPan() {
    var r = refs();
    if (!r.stage || !r.img) return;
    var rect = r.stage.getBoundingClientRect();
    var w = (S.fit.w || r.img.clientWidth) * S.view.scale;
    var h = (S.fit.h || r.img.clientHeight) * S.view.scale;
    var maxX, maxY;
    if (S.view.scale > BASE_SCALE + 0.001) {
      /* 放大超过适配尺寸：边缘对齐、不露底 */
      maxX = Math.max(0, (w - rect.width) / 2);
      maxY = Math.max(0, (h - rect.height) / 2);
    } else {
      /* 缩到适配尺寸以下：最多把图片拖到舞台边，至少留一半在图内，
         以前是半个舞台，能把小图拖成"完全看不见" */
      maxX = Math.max(0, rect.width / 2 - w / 2);
      maxY = Math.max(0, rect.height / 2 - h / 2);
    }
    S.view.tx = clamp(S.view.tx, -maxX, maxX);
    S.view.ty = clamp(S.view.ty, -maxY, maxY);
  }

  function showTip() {
    var r = refs();
    if (!r.tip) return;
    r.tip.hidden = false;
    r.tip.textContent = Math.round(S.view.scale * 100) + "%";
    clearTimeout(S.tipTimer);
    S.tipTimer = setTimeout(function () {
      var rr = refs();
      if (rr.tip) rr.tip.hidden = true;
    }, 1000);
  }

  function zoomTo(next, cx, cy) {
    next = clamp(next, MIN_SCALE, MAX_SCALE);
    if (next === S.view.scale) return;
    var r = refs();
    if (!r.stage) return;
    var rect = r.stage.getBoundingClientRect();
    var ox = (cx == null ? 0 : cx - rect.left - rect.width / 2);
    var oy = (cy == null ? 0 : cy - rect.top - rect.height / 2);
    var ratio = next / S.view.scale;
    S.view.tx = ox - (ox - S.view.tx) * ratio;
    S.view.ty = oy - (oy - S.view.ty) * ratio;
    S.view.scale = next;
    clampPan();
    applyView();
    showTip();
  }

  function resetZoom() {
    S.view.scale = BASE_SCALE;
    S.view.tx = 0;
    S.view.ty = 0;
    applyView();
    showTip();
  }

  /* ── 预加载相邻图片，切图不再白屏 ── */
  var preloaded = {};
  function preload(i) {
    var it = S.items[i];
    if (!it || preloaded[it.src]) return;
    preloaded[it.src] = true;
    var im = new Image();
    im.decoding = "async";
    im.src = it.src;
  }

  function syncItemUI(item) {
    var r = refs();
    if (r.info) {
      var hasInfo = !!(item.name || item.meta);
      r.info.hidden = !hasInfo;
      if (r.infoName) r.infoName.textContent = item.name || "";
      if (r.infoMeta) r.infoMeta.textContent = item.meta || "";
    }
    if (r.like) {
      var lk = item.like;
      r.like.hidden = !lk;
      if (lk) {
        r.like.classList.toggle("on", !!lk.on);
        r.like.setAttribute("aria-pressed", lk.on ? "true" : "false");
        r.like.setAttribute("aria-label", lk.on ? "取消点赞" : "点赞");
        if (r.likeIcon) r.likeIcon.textContent = lk.on ? "♥" : "♡";
        if (r.likeNum) r.likeNum.textContent = String(lk.count || 0);
      }
    }
    if (r.dl) {
      var dl = item.download;
      r.dl.hidden = !dl;
      if (dl) {
        r.dl.href = dl.href || item.src;
        r.dl.setAttribute("download", dl.filename || item.name || "image");
      }
    }
  }

  function show(index) {
    var n = S.items.length;
    if (!n) return;
    var wrap = !!S.opts.wrap;
    if (index < 0) index = wrap ? n - 1 : 0;
    if (index >= n) index = wrap ? 0 : n - 1;
    S.index = index;
    var item = S.items[index];
    var r = refs();
    if (!r.img) return;
    resetView();
    r.img.classList.remove("is-broken");
    if (r.err) r.err.hidden = true;
    r.img.alt = item.alt;
    if (r.img.getAttribute("src") !== item.src) {
      if (r.load) r.load.hidden = false;
      r.img.src = item.src;
    }
    var multi = n > 1;
    if (r.counter) {
      r.counter.hidden = !multi;
      r.counter.textContent = (index + 1) + " / " + n;
    }
    if (r.prev) r.prev.hidden = !multi || (!wrap && index === 0);
    if (r.next) r.next.hidden = !multi || (!wrap && index === n - 1);
    if (r.caption) {
      r.caption.textContent = item.caption || "";
      r.caption.hidden = !item.caption;
    }
    syncItemUI(item);
    preload(index - 1);
    preload(index + 1);
    /* 命中缓存时 load 事件可能已经过去了，直接按当前尺寸排版 */
    if (r.img.complete && r.img.naturalWidth) {
      if (r.load) r.load.hidden = true;
      refit(false);
    }
  }

  function step(dir) {
    if (!S.open || S.items.length < 2) return;
    var wrap = !!S.opts.wrap;
    var next = S.index + dir;
    if (!wrap && (next < 0 || next >= S.items.length)) return;
    show(next);
  }

  function buildDOM(label) {
    var mask = document.createElement("div");
    mask.className = "ziv-mask";
    mask.setAttribute("role", "dialog");
    mask.setAttribute("aria-modal", "true");
    mask.setAttribute("aria-label", label || "图片预览");
    mask.tabIndex = -1;
    mask.innerHTML =
      '<div class="ziv-stage">' +
        '<img class="ziv-img" alt="" draggable="false" decoding="async">' +
        '<div class="ziv-load" hidden><span></span></div>' +
        '<div class="ziv-err" hidden>图片加载失败</div>' +
        '<button type="button" class="ziv-arrow prev" data-ziv-prev aria-label="上一张">‹</button>' +
        '<button type="button" class="ziv-arrow next" data-ziv-next aria-label="下一张">›</button>' +
        '<div class="ziv-counter" aria-live="polite" hidden></div>' +
        '<div class="ziv-caption" hidden></div>' +
        '<div class="ziv-zoomtip" hidden></div>' +
      '</div>' +
      '<div class="ziv-bar">' +
        '<div class="ziv-info" hidden><b class="ziv-info-name"></b><span class="ziv-info-meta"></span></div>' +
        '<div class="ziv-acts">' +
          '<button type="button" class="ziv-ico" data-ziv-fit title="适应屏幕（0）" aria-label="适应屏幕">⤢</button>' +
          '<button type="button" class="ziv-ico" data-ziv-zout title="缩小" aria-label="缩小">−</button>' +
          '<button type="button" class="ziv-ico" data-ziv-zin title="放大" aria-label="放大">＋</button>' +
          '<button type="button" class="ziv-like" hidden><i>♡</i><span>0</span></button>' +
          '<a class="ziv-ico ziv-dl" download title="下载原图" aria-label="下载原图" hidden>⤓</a>' +
          '<button type="button" class="ziv-ico" data-ziv-close title="关闭（Esc）" aria-label="关闭">✕</button>' +
        '</div>' +
      '</div>';
    return mask;
  }

  function bind(mask) {
    var r = refs();
    var stage = r.stage;
    var img = r.img;

    img.addEventListener("load", function () {
      img.classList.remove("is-broken");
      if (r.err) r.err.hidden = true;
      if (r.load) r.load.hidden = true;
      refit(false);
    });
    img.addEventListener("error", function () {
      if (!img.getAttribute("src")) return;
      img.classList.add("is-broken");
      if (r.load) r.load.hidden = true;
      if (r.err) r.err.hidden = false;
    });

    /* 滚轮缩放：鼠标滚轮（±100）与触控板小步长统一用指数平滑 */
    mask.addEventListener("wheel", function (e) {
      if (e.target && e.target.closest && e.target.closest(".ziv-acts")) return;
      e.preventDefault();
      var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 100 : 1);
      var dy = e.deltaY * unit;
      if (!dy) return;
      var factor = clamp(Math.exp(-dy * 0.0015), 0.5, 2);
      zoomTo(S.view.scale * factor, e.clientX, e.clientY);
    }, { passive: false });

    img.addEventListener("dblclick", function (e) {
      e.preventDefault();
      if (S.view.scale > BASE_SCALE + 0.01) resetZoom();
      else zoomTo(DBL_SCALE, e.clientX, e.clientY);
    });

    stage.addEventListener("pointerdown", function (e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest("button, a")) return;
      S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      if (S.pointers.size === 1) {
        S.moved = false;
        S.downX = e.clientX;
        S.downY = e.clientY;
        S.pinchDist = 0;
        S.suppressClick = false;
        S.downBlank = (e.target === stage);
      } else if (S.pointers.size === 2) {
        var a = Array.from(S.pointers.values());
        S.pinchDist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
        S.pinchScale = S.view.scale;
        S.moved = true;
      }
    });

    stage.addEventListener("pointermove", function (e) {
      if (!S.pointers.has(e.pointerId)) return;
      var prev = S.pointers.get(e.pointerId);
      var dx = e.clientX - prev.x;
      var dy = e.clientY - prev.y;
      S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (S.pointers.size >= 2) {
        var a = Array.from(S.pointers.values());
        var d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
        if (S.pinchDist) {
          zoomTo(S.pinchScale * (d / S.pinchDist), (a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2);
        }
        S.moved = true;
        return;
      }
      /* 鼠标左键：任意缩放比例都可拖动平移；触屏/笔：放大超过适配尺寸后也能拖 */
      var isMouse = e.pointerType === "mouse";
      if (isMouse || S.view.scale > BASE_SCALE + 0.001) {
        var dragPx = isMouse ? 4 : 3;
        if (Math.abs(e.clientX - S.downX) > dragPx || Math.abs(e.clientY - S.downY) > dragPx) S.moved = true;
        S.view.tx += dx;
        S.view.ty += dy;
        clampPan();
        applyView();
      } else if (Math.abs(e.clientX - S.downX) > 6 || Math.abs(e.clientY - S.downY) > 6) {
        S.moved = true;
      }
    });

    function endPointer(e) {
      if (!S.pointers.has(e.pointerId)) return;
      S.pointers.delete(e.pointerId);
      if (S.pointers.size < 2) S.pinchDist = 0;
      if (S.pointers.size === 0) {
        var dx = e.clientX - S.downX;
        var dy = e.clientY - S.downY;
        if (e.pointerType !== "mouse" && S.view.scale <= BASE_SCALE + 0.001 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          step(dx < 0 ? 1 : -1);
          S.suppressClick = true;
          setTimeout(function () { S.suppressClick = false; }, 60);
          return;
        }
        if (e.pointerType === "touch" && !S.moved && S.view.scale <= BASE_SCALE + 0.001) {
          var now = Date.now();
          if (now - S.lastTap < 320 && Math.abs(e.clientX - S.tapX) < 30 && Math.abs(e.clientY - S.tapY) < 30) {
            zoomTo(DBL_SCALE, e.clientX, e.clientY);
            S.lastTap = 0;
          } else {
            S.lastTap = now;
            S.tapX = e.clientX;
            S.tapY = e.clientY;
          }
        }
        if (e.pointerType === "mouse" && S.moved) {
          S.suppressClick = true;
          setTimeout(function () { S.suppressClick = false; }, 80);
        }
      }
    }
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);

    r.prev.addEventListener("click", function (e) { e.stopPropagation(); step(-1); });
    r.next.addEventListener("click", function (e) { e.stopPropagation(); step(1); });
    mask.querySelector("[data-ziv-zin]").addEventListener("click", function () { zoomTo(S.view.scale * ZOOM_STEP); });
    mask.querySelector("[data-ziv-zout]").addEventListener("click", function () { zoomTo(S.view.scale / ZOOM_STEP); });
    mask.querySelector("[data-ziv-fit]").addEventListener("click", function () { resetZoom(); });
    mask.querySelector("[data-ziv-close]").addEventListener("click", function () { close(); });

    /* 点赞：具体请求交给调用方（相册走 /api/gallery/photos/:id/like） */
    if (r.like) {
      r.like.addEventListener("click", function () {
        var item = S.items[S.index];
        if (!item || !item.like || S.likeBusy) return;
        var fn = S.opts.onLike;
        if (typeof fn !== "function") return;
        S.likeBusy = true;
        r.like.disabled = true;
        Promise.resolve(fn(item)).then(function (d) {
          if (!d) return;
          item.like.on = !!d.on;
          if (typeof d.count === "number") item.like.count = d.count;
          syncItemUI(item);
        }).catch(function () { /* 失败时保持原状，调用方自己 toast */ })
          .then(function () {
            S.likeBusy = false;
            if (r.like) r.like.disabled = false;
          });
      });
    }

    mask.addEventListener("keydown", function (e) {
      if (!S.open || e.key !== "Tab") return;
      var f = focusables(mask);
      if (!f.length) { e.preventDefault(); return; }
      var idx = f.indexOf(document.activeElement);
      idx = e.shiftKey ? (idx <= 0 ? f.length - 1 : idx - 1)
                       : (idx === f.length - 1 || idx < 0 ? 0 : idx + 1);
      f[idx].focus();
      e.preventDefault();
    });

    /* 点图片外的空白关闭；拖动结束、点图片本身都不关闭 */
    mask.addEventListener("click", function (e) {
      if (S.suppressClick) { S.suppressClick = false; return; }
      if (e.target === mask) { close(); return; }
      if (e.target === stage && S.downBlank) { S.downBlank = false; close(); }
    });
  }

  function open(items, index, opts) {
    var list = normalize(items);
    if (!list.length) return;
    if (S.open) close(true);
    opts = opts || {};
    S.items = list;
    S.index = 0;
    S.opts = opts;
    S.lastFocus = document.activeElement;
    S.el = buildDOM(opts.label);
    document.body.appendChild(S.el);
    docEl.classList.add("ziv-open");
    S.open = true;
    bind(S.el);
    show(typeof index === "number" && !isNaN(index) ? index : 0);

    S.onKey = function (e) {
      if (!S.open) return;
      var k = e.key;
      if (k === "Escape") {
        e.preventDefault(); e.stopPropagation(); close();
      } else if (k === "ArrowLeft") {
        e.preventDefault(); e.stopPropagation(); step(-1);
      } else if (k === "ArrowRight") {
        e.preventDefault(); e.stopPropagation(); step(1);
      } else if (k === "+" || k === "=") {
        e.preventDefault(); e.stopPropagation(); zoomTo(S.view.scale * ZOOM_STEP);
      } else if (k === "-" || k === "_") {
        e.preventDefault(); e.stopPropagation(); zoomTo(S.view.scale / ZOOM_STEP);
      } else if (k === "0" || k === "f" || k === "F") {
        e.preventDefault(); e.stopPropagation(); resetZoom();
      }
    };
    document.addEventListener("keydown", S.onKey, true);

    /* 窗口尺寸变了要重算适配尺寸，否则图片按旧舞台排布会错位 */
    S.onResize = function () { refit(true); };
    window.addEventListener("resize", S.onResize);
    window.addEventListener("orientationchange", S.onResize);

    /* 浏览器后退/前进时不再让灯箱盖在换过的页面上 */
    S.onPop = function () { close(true); };
    window.addEventListener("popstate", S.onPop);
    window.addEventListener("hashchange", S.onPop);

    var f0 = focusables(S.el);
    if (f0.length) {
      try { f0[0].focus({ preventScroll: true }); } catch (err) { f0[0].focus(); }
    } else {
      try { S.el.focus({ preventScroll: true }); } catch (err) { try { S.el.focus(); } catch (err2) {} }
    }
  }

  function close(silent) {
    if (!S.open) return;
    if (S.onKey) {
      document.removeEventListener("keydown", S.onKey, true);
      S.onKey = null;
    }
    if (S.onResize) {
      window.removeEventListener("resize", S.onResize);
      window.removeEventListener("orientationchange", S.onResize);
      S.onResize = null;
    }
    if (S.onPop) {
      window.removeEventListener("popstate", S.onPop);
      window.removeEventListener("hashchange", S.onPop);
      S.onPop = null;
    }
    clearTimeout(S.tipTimer);
    S.pointers.clear();
    if (S.el && S.el.parentNode) S.el.parentNode.removeChild(S.el);
    S.el = null;
    S.open = false;
    S.items = [];
    S.fit = { w: 0, h: 0 };
    docEl.classList.remove("ziv-open");
    var back = S.lastFocus;
    S.lastFocus = null;
    if (!silent && back && back.focus && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (err) { try { back.focus(); } catch (err2) {} }
    }
    var cb = S.opts && S.opts.onClose;
    if (typeof cb === "function" && !silent) { try { cb(); } catch (err3) {} }
  }

  window.ZFSNImageViewer = {
    open: open,
    close: function () { close(); },
    isOpen: function () { return S.open; }
  };

  /* ═══ 站点自动接入（事件委托，不依赖页面各自改造） ═══ */
  function imgSrc(img) {
    return img.currentSrc || img.getAttribute("src") || img.src || "";
  }

  function collectFrom(container, clicked, fallbackAlt) {
    var imgs = Array.prototype.slice.call(container.querySelectorAll("img"));
    var items = [];
    var idx = 0;
    imgs.forEach(function (im) {
      var src = imgSrc(im);
      if (!src) return;
      if (im === clicked) idx = items.length;
      items.push({ src: src, alt: im.alt || fallbackAlt });
    });
    return { items: items, index: idx };
  }

  function openNode(target) {
    if (!target || !target.closest) return false;

    /* 1. 作品详情大图 */
    var wImg = target.closest("#wd-img");
    if (wImg) {
      var titleEl = document.querySelector(".wd-title");
      var cap = titleEl ? titleEl.textContent.trim() : "";
      var thumbs = Array.prototype.slice.call(document.querySelectorAll("#wd-thumbs button img"));
      var items = [];
      thumbs.forEach(function (im, i) {
        var src = imgSrc(im);
        if (!src) return;
        var raw = Number(im.parentNode && im.parentNode.getAttribute("data-i"));
        items.push({ src: src, alt: im.alt || cap || "作品图片", caption: cap, rawIndex: isNaN(raw) ? i : raw });
      });
      if (!items.length) {
        var selfSrc = imgSrc(wImg);
        if (!selfSrc || selfSrc.indexOf("data:") === 0) return false;
        items.push({ src: selfSrc, alt: wImg.alt || cap || "作品大图", caption: cap, rawIndex: 0 });
      }
      var cur = Number(wImg.getAttribute("data-cur") || 0);
      var pick = 0;
      for (var i = 0; i < items.length; i++) {
        if (items[i].rawIndex === cur) { pick = i; break; }
        if (i === cur) pick = i;
      }
      open(items, pick, { label: "作品大图预览" });
      return true;
    }

    /* 2. 留言图片 */
    var gImg = target.closest(".msg-imgs img");
    if (gImg) {
      var box = gImg.closest(".msg-imgs");
      if (!box) return false;
      var got = collectFrom(box, gImg, "留言图片");
      if (!got.items.length) return false;
      open(got.items, got.index, { label: "留言图片查看器" });
      return true;
    }

    /* 3. AI Hub 聊天附件图 / 表情包 */
    var aImg = target.closest(".message-attachments img");
    if (aImg) {
      var aBox = aImg.closest(".message-attachments");
      if (!aBox) return false;
      var aot = collectFrom(aBox, aImg, "图片");
      if (!aot.items.length) return false;
      open(aot.items, aot.index, { label: "图片预览" });
      return true;
    }

    return false;
  }

  document.addEventListener("click", function (e) {
    if (S.open) return;
    var t = e.target;
    if (!t || !t.closest) return;
    var hit = t.closest("#wd-img, .msg-imgs img, .message-attachments img");
    if (!hit) return;
    if (openNode(hit)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
  }, true);

  document.addEventListener("keydown", function (e) {
    if (S.open) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    var t = e.target;
    if (!t || !t.closest) return;
    var hit = t.closest(".msg-imgs img");
    if (hit && openNode(hit)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
  }, true);
})();