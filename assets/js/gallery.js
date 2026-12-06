/* ═══ 相册前端 ═══
 * 公开浏览复用 window.ZFSN.api；管理员写操作从 localStorage 读取后台 token。
 * 私密文件夹复用私密作品 PIN 票，由主站 api() 自动带 x-private-token。
 */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var state = {
    categories: [],
    folders: [],
    photos: [],
    activeCategory: "",
    activeFolder: "",
    photoSize: "m",
    admin: false,
    uploadFolder: "",
    uploading: false,
    pendingFiles: [],
    /* 私密相册：服务端只告诉「有没有私密文件夹 / 这张 PIN 票有没有解锁」，
       没解锁时私密文件夹整个不会下发，所以前端得自己留一个上锁的入口卡片，
       否则访客根本不知道有私密相册，更没地方输 PIN。 */
    hasPrivate: false,
    unlocked: false
  };

  function api(path, opts) {
    if (!window.ZFSN || !window.ZFSN.api) return Promise.reject(new Error("站点接口尚未就绪"));
    return window.ZFSN.api(path, opts);
  }

  function adminApi(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({}, opts.headers || {});
    var token = "";
    try { token = localStorage.getItem("zfsn_admin_token") || ""; } catch (e) {}
    if (token) opts.headers["X-Admin-Token"] = token;
    return api(path, opts);
  }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  /* 私密票：主站解锁后存在 sessionStorage（zfsn_vault_ticket），
     图片标签不能带 x-private-token，所以拼到 URL 的 ?pt= 上。 */
  function vaultTicket() {
    try {
      var o = JSON.parse(sessionStorage.getItem("zfsn_vault_ticket") || "null");
      if (o && o.token && (!o.exp || Number(o.exp) > Date.now())) return String(o.token);
    } catch (e) { /* 隐私模式读不到就算了 */ }
    return "";
  }

  function mediaUrl(u) {
    if (!u) return "";
    var s = /^https?:/i.test(u) ? u : "/" + String(u).replace(/^\/+/, "");
    /* 私密相册的图走 ?pt=；后台登录态走 ?at=（都是 img 带不了请求头的替代） */
    var t = vaultTicket();
    if (t) return s + (s.indexOf("?") < 0 ? "?" : "&") + "pt=" + encodeURIComponent(t);
    var at = "";
    try { at = localStorage.getItem("zfsn_admin_token") || ""; } catch (e) { at = ""; }
    if (at) return s + (s.indexOf("?") < 0 ? "?" : "&") + "at=" + encodeURIComponent(at);
    return s;
  }

  function formatSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  function toast(msg, bad) {
    var el = $("#gallery-empty");
    if (!el) return;
    el.hidden = false;
    el.textContent = msg;
    el.style.color = bad ? "#ff9bad" : "";
  }

  function categoryName(id) {
    var c = state.categories.find(function (x) { return x.id === id; });
    return c ? c.name : "";
  }

  async function loadCategories() {
    var d = await api("/api/gallery/categories");
    state.categories = (d && d.categories) || [];
    renderCategoryFilter();
    renderCategoryOptions();
  }

  async function loadFolders() {
    var d = await api("/api/gallery/folders");
    state.folders = (d && d.folders) || [];
    state.hasPrivate = !!(d && d.hasPrivate);
    state.unlocked = !!(d && d.unlocked);
    renderFolders();
  }

  /** 锁着的私密相册卡片：点了就拉 PIN 键盘，输对了由回调刷新列表并直接进去。
      中途关掉键盘不用管 —— 状态没变，再点一次就能重开。 */
  function openPrivate() {
    if (typeof window.ZFSN === "undefined" || typeof window.ZFSN.openPrivatePin !== "function") {
      toast("暂时无法解锁私密相册，请刷新页面后重试", true);
      return;
    }
    window.ZFSN.openPrivatePin("输入 4 位 PIN 查看私密相册", function () {
      state.unlocked = true;
      loadFolders().then(function () {
        var folder = state.folders.filter(function (f) { return Number(f.private); })[0];
        if (folder) openFolder(folder.id);
      }).catch(function (e) {
        toast(e.message || "私密相册加载失败", true);
      });
    });
  }

  function renderCategoryFilter() {
    var box = $("#gallery-categories");
    if (!box) return;
    var all = [{ id: "", name: "全部" }].concat(state.categories);
    box.innerHTML = all.map(function (c) {
      return '<button type="button" class="gtag' + (state.activeCategory === c.id ? " on" : "") + '" data-cat="' + esc(c.id) + '">' + esc(c.name) + "</button>";
    }).join("");
    $$("#gallery-categories [data-cat]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.activeCategory = btn.dataset.cat;
        /* 正在看某个文件夹时切分类：只要它还属于新分类，就留在照片页，别把照片“切没” */
        var keep = state.activeFolder && state.folders.some(function (f) {
          return f.id === state.activeFolder && (!state.activeCategory || f.categoryId === state.activeCategory);
        });
        renderCategoryFilter();
        if (keep) { openFolder(state.activeFolder); return; }
        state.activeFolder = "";
        renderFolders();
      });
    });
  }

  function renderCategoryOptions() {
    ["#gf-category", "#gphoto-category"].forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      el.innerHTML = '<option value="">未分类</option>' + state.categories.map(function (c) {
        return '<option value="' + esc(c.id) + '">' + esc(c.name) + "</option>";
      }).join("");
    });
  }

  function visibleFolders() {
    return state.folders.filter(function (f) {
      return !state.activeCategory || f.categoryId === state.activeCategory;
    });
  }

  function renderFolders() {
    var box = $("#gallery-folders");
    var photosBox = $("#gallery-photos");
    var empty = $("#gallery-empty");
    if (!box) return;
    photosBox.hidden = true;
    var list = visibleFolders();
    var locked = state.hasPrivate && !state.unlocked;
    empty.hidden = list.length > 0 || locked;
    if (!list.length && !locked) {
      empty.textContent = state.activeCategory ? "这个分类下还没有文件夹。" : "相册还没有内容。";
      box.innerHTML = "";
      return;
    }
    box.innerHTML = list.map(function (f, index) {
      var cover = f.cover
        ? '<img src="' + esc(mediaUrl(f.cover)) + '" alt="' + esc(f.name) + '" loading="' + (index < 3 ? "eager" : "lazy") + '" decoding="async">'
        : '<span class="folder-empty-cover">还没有照片</span>';
      var lock = Number(f.private) ? '<span class="folder-lock">🔒</span>' : "";
      var cat = categoryName(f.categoryId);
      return '<article class="gallery-folder" data-folder="' + esc(f.id) + '">' +
        '<div class="gallery-folder-cover">' + cover + lock + "</div>" +
        '<div class="gallery-folder-body"><b>' + esc(f.name) + "</b>" +
        "<small>" + esc(f.photos + " 张照片" + (cat ? " · " + cat : "")) + "</small>" +
        (f.descr ? '<div class="gallery-folder-desc">' + esc(f.descr) + "</div>" : "") +
        "</div></article>";
    }).join("") + (locked
      ? '<article class="gallery-folder is-locked" data-private="1">' +
          '<div class="gallery-folder-cover"><span class="folder-lock-big">🔒</span></div>' +
          '<div class="gallery-folder-body"><b>私密相册</b>' +
          "<small>需要私密作品 PIN 解锁</small>" +
          '<div class="gallery-folder-desc">输入 4 位 PIN 后显示，解锁一次 2 小时内不用重复输入。</div>' +
          "</div></article>"
      : "");
    $$(".gallery-folder[data-folder]", box).forEach(function (card) {
      card.addEventListener("click", function () { openFolder(card.dataset.folder); });
    });
    var pcard = $(".gallery-folder[data-private]", box);
    if (pcard) pcard.addEventListener("click", openPrivate);
  }

  async function openFolder(id) {
    var folder = state.folders.find(function (f) { return f.id === id; });
    if (!folder) return;
    var d;
    try {
      d = await api("/api/gallery/folders/" + id + "/photos");
    } catch (e) {
      /* 票过期 / 没解锁：直接给 PIN 键盘，别只丢一句「文件夹不存在」 */
      if (/PIN|解锁|401|404|不存在/.test(String(e && e.message || ""))) {
        if (state.hasPrivate && !state.unlocked) openPrivate();
        else toast(e.message || "照片加载失败", true);
      } else {
        toast(e.message || "照片加载失败", true);
      }
      return;
    }
    state.activeFolder = id;
    state.photos = (d && d.photos) || [];
    renderPhotos(folder);
  }

  function renderPhotos(folder) {
    var box = $("#gallery-photos");
    var foldersBox = $("#gallery-folders");
    var empty = $("#gallery-empty");
    foldersBox.hidden = true;
    box.hidden = false;
    empty.hidden = state.photos.length > 0;
    empty.textContent = state.photos.length ? "" : "这个文件夹还没有照片。";
    box.innerHTML =
      '<div class="gallery-photo-bar">' +
        '<button type="button" class="gallery-back" id="gallery-back">← 返回文件夹</button>' +
        '<span class="gallery-photo-count">' + esc(folder && folder.name ? folder.name : "") +
          (state.photos.length ? " · " + state.photos.length + " 张" : "") + '</span>' +
      '</div>' +
      '<div class="gallery-photo-grid">' + state.photos.map(function (p) {
        var src = p.thumb || p.url;
        /* 网格里只留图：名字和大小挪进灯箱，鼠标悬停 / 读屏靠 title + alt 兜底 */
        return '<figure class="gallery-photo" data-photo="' + esc(p.id) + '" title="' + esc(p.title || p.originName || "照片") + '">' +
          '<img src="' + esc(mediaUrl(src)) + '" alt="' + esc(p.title || p.originName || "照片") + '" loading="lazy">' +
          "</figure>";
      }).join("") + "</div>";
    var back = $("#gallery-back");
    if (back) back.addEventListener("click", function () {
      state.activeFolder = "";
      foldersBox.hidden = false;
      box.hidden = true;
      renderFolders();
    });
    $$(".gallery-photo", box).forEach(function (fig) {
      fig.addEventListener("click", function () {
        var p = state.photos.find(function (x) { return x.id === fig.dataset.photo; });
        if (p) openLightbox(p);
      });
    });
  }

  /* ═══ 照片灯箱 ═══
   * 以前点缩略图是 window.open 新标签页 —— 手机上等于把整站跳走了。
   * 现在盖一层黑幕在当前页看：滚轮/按钮/双击/双指缩放，放大后可拖动，
   * 底部一条信息栏给名字、大小、下载和点赞。
   */
  var LB_MIN = 1, LB_MAX = 6;
  var LIKED_KEY = "zfsn_gallery_liked";
  var lbEl = null, lbPhoto = null;
  /* 缩放状态提到模块级：切上一张/下一张时要从外面重置视图 */
  var lbView = { scale: 1, tx: 0, ty: 0 };

  function lbApply() {
    if (!lbEl) return;
    var img = lbEl.querySelector(".glb-img");
    if (!img) return;
    img.style.transform = "translate(" + lbView.tx + "px," + lbView.ty + "px) scale(" + lbView.scale + ")";
  }
  function lbResetView() {
    lbView.scale = 1; lbView.tx = 0; lbView.ty = 0;
    if (lbEl) {
      var img = lbEl.querySelector(".glb-img");
      if (img) img.style.transform = "";
      var tip = lbEl.querySelector(".glb-zoomtip");
      if (tip) tip.hidden = true;
    }
  }

  function likedList() {
    try { return JSON.parse(localStorage.getItem(LIKED_KEY) || "[]") || []; } catch (e) { return []; }
  }
  function markLiked(id, on) {
    var arr = likedList();
    var i = arr.indexOf(id);
    if (on && i < 0) arr.push(id);
    if (!on && i >= 0) arr.splice(i, 1);
    try { localStorage.setItem(LIKED_KEY, JSON.stringify(arr.slice(-300))); } catch (e) {}
  }

  function photoLabel(p) {
    return p.title || p.originName || "未命名照片";
  }
  function photoSizeText(p) {
    var t = formatSize(p.size);
    if (p.width && p.height) t += " · " + p.width + "×" + p.height;
    if (p.compressed) t += " · 已压缩";
    return t;
  }

  function openLightbox(photo) {
    closeLightbox();
    lbPhoto = photo;

    var mask = document.createElement("div");
    mask.className = "glb-mask";
    mask.innerHTML =
      '<div class="glb" role="dialog" aria-modal="true" aria-label="照片预览">' +
        '<div class="glb-stage">' +
          '<img class="glb-img" alt="" draggable="false">' +
          '<button type="button" class="glb-arrow prev" data-prev aria-label="上一张">‹</button>' +
          '<button type="button" class="glb-arrow next" data-next aria-label="下一张">›</button>' +
          '<div class="glb-zoomtip" hidden></div>' +
        '</div>' +
        '<div class="glb-bar">' +
          '<div class="glb-info"><b class="glb-name"></b><span class="glb-size"></span></div>' +
          '<div class="glb-acts">' +
            '<button type="button" class="glb-ico" data-zout title="缩小" aria-label="缩小">−</button>' +
            '<button type="button" class="glb-ico" data-zin title="放大" aria-label="放大">＋</button>' +
            '<button type="button" class="glb-like" data-like aria-pressed="false"><i>♡</i><span>0</span></button>' +
            '<a class="glb-ico" data-dl download title="下载原图" aria-label="下载原图">⤓</a>' +
            '<button type="button" class="glb-ico" data-close title="关闭" aria-label="关闭">✕</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    document.body.classList.add("glb-open");
    lbEl = mask;

    fillLightbox(photo);
    bindLightbox(mask);
  }

  function fillLightbox(p) {
    if (!lbEl || !p) return;
    var img = lbEl.querySelector(".glb-img");
    img.src = mediaUrl(p.url);
    img.alt = photoLabel(p);
    lbEl.querySelector(".glb-name").textContent = photoLabel(p);
    lbEl.querySelector(".glb-size").textContent = photoSizeText(p);

    var dl = lbEl.querySelector("[data-dl]");
    dl.href = mediaUrl(p.url);
    dl.setAttribute("download", p.originName || photoLabel(p));

    var like = lbEl.querySelector("[data-like]");
    var on = likedList().indexOf(p.id) >= 0;
    like.classList.toggle("on", on);
    like.setAttribute("aria-pressed", on ? "true" : "false");
    like.querySelector("i").textContent = on ? "♥" : "♡";
    like.querySelector("span").textContent = String(p.likes || 0);

    /* 首尾张不显示对应箭头 */
    var idx = state.photos.findIndex(function (x) { return x.id === p.id; });
    var prev = lbEl.querySelector("[data-prev]");
    var next = lbEl.querySelector("[data-next]");
    prev.hidden = idx <= 0;
    next.hidden = idx < 0 || idx >= state.photos.length - 1;

    lbResetView();
  }

  function bindLightbox(mask) {
    var stage = mask.querySelector(".glb-stage");
    var img = mask.querySelector(".glb-img");
    var tip = mask.querySelector(".glb-zoomtip");

    function apply() { lbApply(); }

    function clampPan() {
      /* 只允许在放大后平移，且不许把图拖出视口 */
      var r = stage.getBoundingClientRect();
      var w = img.clientWidth * lbView.scale;
      var h = img.clientHeight * lbView.scale;
      var maxX = Math.max(0, (w - r.width) / 2);
      var maxY = Math.max(0, (h - r.height) / 2);
      lbView.tx = Math.max(-maxX, Math.min(maxX, lbView.tx));
      lbView.ty = Math.max(-maxY, Math.min(maxY, lbView.ty));
    }
    function zoomTo(next, cx, cy) {
      next = Math.min(LB_MAX, Math.max(LB_MIN, next));
      if (Math.abs(next - lbView.scale) < 0.001) return;
      var r = stage.getBoundingClientRect();
      /* 以指针位置为锚点缩放：先算锚点相对中心，再按比例挪平移量 */
      var ox = (cx == null ? 0 : cx - r.left - r.width / 2);
      var oy = (cy == null ? 0 : cy - r.top - r.height / 2);
      var ratio = next / lbView.scale;
      lbView.tx = ox - (ox - lbView.tx) * ratio;
      lbView.ty = oy - (oy - lbView.ty) * ratio;
      lbView.scale = next;
      if (lbView.scale <= 1.001) { lbView.tx = 0; lbView.ty = 0; }
      clampPan();
      apply();
      showTip();
    }
    var tipTimer = null;
    function showTip() {
      if (!tip) return;
      tip.hidden = false;
      tip.textContent = Math.round(lbView.scale * 100) + "%";
      clearTimeout(tipTimer);
      tipTimer = setTimeout(function () { tip.hidden = true; }, 900);
    }

    /* 滚轮缩放 */
    stage.addEventListener("wheel", function (e) {
      e.preventDefault();
      zoomTo(lbView.scale * (e.deltaY < 0 ? 1.16 : 0.86), e.clientX, e.clientY);
    }, { passive: false });

    /* 双击放大 / 还原 */
    stage.addEventListener("dblclick", function (e) {
      e.preventDefault();
      zoomTo(lbView.scale > 1.01 ? 1 : 2.5, e.clientX, e.clientY);
    });

    /* 单指拖动 + 双指捏合 */
    var pts = new Map();
    var startDist = 0, startScale = 1, lastX = 0, lastY = 0;
    stage.addEventListener("pointerdown", function (e) {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      stage.setPointerCapture(e.pointerId);
      if (pts.size === 1) { lastX = e.clientX; lastY = e.clientY; }
      if (pts.size === 2) {
        var a = Array.from(pts.values());
        startDist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
        startScale = lbView.scale;
      }
    });
    stage.addEventListener("pointermove", function (e) {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size >= 2) {
        var a = Array.from(pts.values());
        var d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
        zoomTo(startScale * (d / startDist), (a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2);
        return;
      }
      if (lbView.scale <= 1.001) return;
      lbView.tx += e.clientX - lastX;
      lbView.ty += e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      clampPan();
      apply();
    });
    function endPointer(e) {
      pts.delete(e.pointerId);
      if (pts.size < 2) { startDist = 0; }
    }
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);

    /* 工具条 */
    mask.querySelector("[data-zin]").addEventListener("click", function () { zoomTo(lbView.scale * 1.35); });
    mask.querySelector("[data-zout]").addEventListener("click", function () { zoomTo(lbView.scale / 1.35); });
    mask.querySelector("[data-close]").addEventListener("click", closeLightbox);
    mask.addEventListener("click", function (e) { if (e.target === mask) closeLightbox(); });

    /* 下载：同源媒体直接交给浏览器，避免二次请求 */
    var dl = mask.querySelector("[data-dl]");
    dl.addEventListener("click", function (e) {
      if (!dl.href) { e.preventDefault(); toast("这张照片没有可下载的地址", true); }
    });

    /* 点赞：服务端按 IP 去重，返回最终计数 */
    var like = mask.querySelector("[data-like]");
    var pending = false;
    like.addEventListener("click", function () {
      if (pending || !lbPhoto) return;
      pending = true;
      like.disabled = true;
      api("/api/gallery/photos/" + encodeURIComponent(lbPhoto.id) + "/like", { method: "POST" })
        .then(function (d) {
          var on = !!(d && d.liked);
          var n = (d && typeof d.likes === "number") ? d.likes : (lbPhoto.likes || 0);
          lbPhoto.likes = n;
          markLiked(lbPhoto.id, on);
          like.classList.toggle("on", on);
          like.setAttribute("aria-pressed", on ? "true" : "false");
          like.querySelector("i").textContent = on ? "♥" : "♡";
          like.querySelector("span").textContent = String(n);
        })
        .catch(function (err) { toast(err && err.message ? err.message : "点赞失败", true); })
        .then(function () { pending = false; like.disabled = false; });
    });

    /* 上一张 / 下一张 */
    function step(dir) {
      var idx = state.photos.findIndex(function (x) { return x.id === (lbPhoto && lbPhoto.id); });
      var next = state.photos[idx + dir];
      if (next) { lbPhoto = next; fillLightbox(next); }
    }
    mask.querySelector("[data-prev]").addEventListener("click", function (e) { e.stopPropagation(); step(-1); });
    mask.querySelector("[data-next]").addEventListener("click", function (e) { e.stopPropagation(); step(1); });

    /* 键盘 */
    function onKey(e) {
      if (e.key === "Escape") { closeLightbox(); return; }
      if (e.key === "ArrowLeft") { step(-1); return; }
      if (e.key === "ArrowRight") { step(1); return; }
      if (e.key === "+" || e.key === "=") { zoomTo(lbView.scale * 1.35); return; }
      if (e.key === "-") { zoomTo(lbView.scale / 1.35); }
    }
    document.addEventListener("keydown", onKey);
    mask.__onKey = onKey;
  }

  function closeLightbox() {
    if (!lbEl) return;
    if (lbEl.__onKey) document.removeEventListener("keydown", lbEl.__onKey);
    if (lbEl.parentNode) lbEl.parentNode.removeChild(lbEl);
    lbEl = null;
    lbPhoto = null;
    document.body.classList.remove("glb-open");
  }

  async function refreshAdminState() {
    try {
      var d = await adminApi("/api/admin/check");
      state.admin = !!(d && d.valid);
    } catch (e) { state.admin = false; }
    var btn = $("#gallery-admin-open");
    if (btn) btn.hidden = !state.admin;
  }

  function switchAdminTab(tab) {
    $$(".gallery-admin-tabs button").forEach(function (b) { b.classList.toggle("on", b.dataset.gtab === tab); });
    ["folders", "categories", "upload"].forEach(function (name) {
      var pane = $("#gadmin-" + name);
      if (pane) pane.hidden = name !== tab;
    });
    if (tab === "upload") { renderUploadFolders(); renderPendingFiles(); }
  }

  /* 上传面板里的「上传到」下拉：直接列出所有相册，不用先回文件夹点按钮 */
  function renderUploadFolders() {
    var sel = $("#gphoto-folder");
    if (!sel) return;
    var list = state.folders || [];
    if (!list.length) {
      sel.innerHTML = '<option value="">暂无相册 · 上传时自动新建「默认相册」</option>';
      state.uploadFolder = "";
      sel.value = "";
      return;
    }
    sel.innerHTML = list.map(function (f) {
      return '<option value="' + esc(f.id) + '">' + esc(f.name) + (Number(f.photos) ? "" : "（空）") + (Number(f.private) ? " 🔒" : "") + "</option>";
    }).join("");
    if (!state.uploadFolder || !list.some(function (f) { return f.id === state.uploadFolder; })) state.uploadFolder = list[0].id;
    sel.value = state.uploadFolder;
  }

  /* 没有相册时别卡住用户：自动建一个「默认相册」再传。
     ⚠ 必须先用服务端最新列表判断，否则页面刚打开、列表还没拉回来时点上传，
       会重复建出一堆同名「默认相册」。 */
  async function ensureUploadFolder() {
    if (!(state.folders || []).length) {
      try { await loadFolders(); await loadAdminFolders(); } catch (_) { /* 拉不到就按空处理 */ }
    }
    var list = state.folders || [];
    if (state.uploadFolder) {
      var current = list.filter(function (f) { return f.id === state.uploadFolder; })[0];
      if (current) return current.id;
    }
    if (list.length) {
      var prefer = list.filter(function (f) { return f.name === "默认相册" && Number(f.photos) > 0; })[0] || list[0];
      state.uploadFolder = prefer.id;
      renderUploadFolders();
      return prefer.id;
    }
    var d = await adminApi("/api/admin/gallery/folders", { method: "POST", body: JSON.stringify({ name: "默认相册", categoryId: "", private: false }) });
    var folder = d && d.folder;
    if (!folder || !folder.id) throw new Error("新建相册失败，请先到「文件夹」里手动建一个");
    state.folders.unshift(folder);
    state.uploadFolder = folder.id;
    renderUploadFolders();
    await loadAdminFolders();
    toast("已新建「默认相册」");
    return folder.id;
  }

  async function loadAdminFolders() {
    var d = await adminApi("/api/gallery/folders");
    state.folders = (d && d.folders) || state.folders;
    var box = $("#gf-list");
    if (!box) return;
    var list = visibleFolders();
    box.innerHTML = list.map(function (f) {
      var cover = f.cover ? '<img src="' + esc(mediaUrl(f.cover)) + '" alt="">' : '<span class="gallery-admin-nocover">空</span>';
      return '<div class="gallery-admin-item" data-id="' + esc(f.id) + '">' + cover +
        '<div class="gallery-admin-item-body"><b>' + esc(f.name) + (Number(f.private) ? " 🔒" : "") + "</b>" +
        "<small>" + esc((f.photos || 0) + " 张 · " + (categoryName(f.categoryId) || "未分类")) + "</small></div>" +
        '<div class="gallery-admin-actions">' +
        '<button type="button" class="btn sm" data-act="upload">上传</button>' +
        '<button type="button" class="btn sm" data-act="edit">编辑</button>' +
        '<button type="button" class="btn sm danger" data-act="delete">删除</button>' +
        "</div></div>";
    }).join("") || '<div class="gallery-empty">还没有文件夹</div>';
    $$("#gf-list [data-id]").forEach(function (item) {
      var id = item.dataset.id;
      $$("button", item).forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.dataset.act;
          if (act === "upload") openUpload(id);
          if (act === "edit") editFolder(id);
          if (act === "delete") deleteFolder(id);
        });
      });
    });
  }

  async function loadAdminCategories() {
    var d = await adminApi("/api/gallery/categories");
    state.categories = (d && d.categories) || state.categories;
    renderCategoryOptions();
    var box = $("#gc-list");
    if (!box) return;
    box.innerHTML = state.categories.map(function (c) {
      return '<div class="gallery-admin-item" data-id="' + esc(c.id) + '">' +
        '<div class="gallery-admin-item-body"><b>' + esc(c.name) + "</b><small>分类</small></div>" +
        '<div class="gallery-admin-actions"><button type="button" class="btn sm danger" data-act="delete">删除</button></div></div>';
    }).join("") || '<div class="gallery-empty">还没有分类</div>';
    $$("#gc-list [data-id]").forEach(function (item) {
      var id = item.dataset.id;
      var del = item.querySelector('[data-act="delete"]');
      if (del) del.addEventListener("click", function () { deleteCategory(id); });
    });
  }

  async function createFolder() {
    var name = $("#gf-name").value.trim();
    if (!name) return toast("请填写文件夹名称", true);
    var body = {
      name: name,
      categoryId: $("#gf-category").value,
      private: $("#gf-private").checked
    };
    await adminApi("/api/admin/gallery/folders", { method: "POST", body: JSON.stringify(body) });
    $("#gf-name").value = "";
    await Promise.all([loadFolders(), loadAdminFolders(), loadAdminCategories()]);
  }

  function editFolder(id) {
    var f = state.folders.find(function (x) { return x.id === id; });
    if (!f) return;
    $("#gf-name").value = f.name;
    $("#gf-category").value = f.categoryId || "";
    $("#gf-private").checked = !!Number(f.private);
    var btn = $("#gf-create");
    btn.textContent = "保存修改";
    btn.onclick = async function () {
      await adminApi("/api/admin/gallery/folders/" + id, {
        method: "PUT",
        body: JSON.stringify({
          name: $("#gf-name").value.trim(),
          categoryId: $("#gf-category").value,
          private: $("#gf-private").checked
        })
      });
      btn.textContent = "新建文件夹";
      btn.onclick = createFolder;
      await Promise.all([loadFolders(), loadAdminFolders()]);
    };
  }

  async function deleteFolder(id) {
    if (!confirm("确定删除这个文件夹和里面的照片吗？此操作不可恢复。")) return;
    await adminApi("/api/admin/gallery/folders/" + id, { method: "DELETE" });
    await Promise.all([loadFolders(), loadAdminFolders()]);
  }

  async function createCategory() {
    var name = $("#gc-name").value.trim();
    if (!name) return toast("请填写分类名称", true);
    await adminApi("/api/admin/gallery/categories", { method: "POST", body: JSON.stringify({ name: name }) });
    $("#gc-name").value = "";
    await Promise.all([loadCategories(), loadAdminCategories()]);
  }

  async function deleteCategory(id) {
    if (!confirm("删除分类后，相关照片和文件夹会变为未分类。")) return;
    await adminApi("/api/admin/gallery/categories/" + id, { method: "DELETE" });
    await Promise.all([loadCategories(), loadAdminCategories(), loadAdminFolders()]);
  }

  function openUpload(folderId) {
    if (folderId) state.uploadFolder = folderId;
    $("#gphoto-title").value = "";
    var msg = $("#gphoto-msg"); if (msg) msg.textContent = "";
    state.pendingFiles.forEach(function (f) { if (f.url) URL.revokeObjectURL(f.url); });
    state.pendingFiles = [];
    renderPendingFiles();
    setUploadProgress(null);
    switchAdminTab("upload");
  }

  function renderPendingFiles() {
    var box = $("#gphoto-preview");
    box.innerHTML = state.pendingFiles.map(function (f, i) {
      return '<div class="gallery-preview-chip"><img src="' + esc(f.url) + '" alt="">' +
        '<button type="button" class="remove" data-i="' + i + '">×</button></div>';
    }).join("");
    $$("#gphoto-preview .remove").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var item = state.pendingFiles[Number(btn.dataset.i)];
        if (item && item.url) URL.revokeObjectURL(item.url);
        state.pendingFiles.splice(Number(btn.dataset.i), 1);
        renderPendingFiles();
      });
    });
  }

  /* 单批上限按总字节数算：不再卡张数，只防整包超过 Workers 请求体上限 */
  var MAX_BATCH_BYTES = 80 * 1024 * 1024;

  function addFiles(fileList) {
    var files = Array.from(fileList || []).filter(function (f) { return /^image\//.test(f.type); });
    var added = 0;
    var tooBig = 0;
    var totalBytes = state.pendingFiles.reduce(function (sum, x) { return sum + ((x.file && x.file.size) || 0); }, 0);
    files.forEach(function (file) {
      /* 拖拽事件会从拖拽区冒泡到弹窗，同一次拖放可能进来两遍同一批文件，按名字+大小+时间戳去重 */
      var key = file.name + "|" + file.size + "|" + (file.lastModified || 0);
      if (state.pendingFiles.some(function (x) { return x.key === key; })) return;
      if (totalBytes + (file.size || 0) > MAX_BATCH_BYTES) { tooBig++; return; }
      totalBytes += file.size || 0;
      var url = URL.createObjectURL(file);
      state.pendingFiles.push({ file: file, url: url, name: file.name, key: key });
      added++;
    });
    renderPendingFiles();
    if (tooBig) toast("单次上传总大小上限 80MB，超出的 " + tooBig + " 张先没加进来，可以分批上传", true);
  }

  async function compressIfNeeded(file) {
    if (file.size <= 2 * 1024 * 1024 || !("createImageBitmap" in window)) return file;
    try {
      var bitmap = await createImageBitmap(file);
      var scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      var ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.82); });
      bitmap.close();
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
    } catch (e) { return file; }
  }

  /* 上传进度条：percent=null 收起；done=true 绿色完成态 */
  function setUploadProgress(percent, label, done) {
    var wrap = $("#gphoto-progress");
    if (!wrap) return;
    if (percent === null) { wrap.hidden = true; return; }
    wrap.hidden = false;
    var p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    var fill = $("#gphoto-progress-fill");
    var text = $("#gphoto-progress-text");
    var track = $("#gphoto-progress-track");
    if (fill) fill.style.width = p + "%";
    if (text) { text.textContent = label || p + "%"; text.classList.toggle("done", !!done); }
    if (track) { track.classList.toggle("done", !!done); track.setAttribute("aria-valuenow", String(p)); }
  }

  /* fetch 拿不到上传进度，改用 XHR：xhr.upload.onprogress 才是真实字节进度 */
  function uploadWithProgress(url, form, token, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      if (token) xhr.setRequestHeader("X-Admin-Token", token);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
      };
      xhr.onload = function () {
        var d;
        try { d = JSON.parse(xhr.responseText || "{}"); } catch (_) { return reject(new Error("服务返回异常")); }
        if (xhr.status < 200 || xhr.status >= 300 || d.ok === false) return reject(new Error(d.error || "HTTP " + xhr.status));
        resolve(d);
      };
      xhr.onerror = function () { reject(new Error("网络错误，上传中断")); };
      xhr.onabort = function () { reject(new Error("上传已取消")); };
      xhr.send(form);
    });
  }

  async function uploadPhotos() {
    if (state.uploading) return;
    if (!state.pendingFiles.length) return toast("请先选择照片", true);
    var msg = $("#gphoto-msg");
    var btn = $("#gphoto-upload");
    state.uploading = true;
    if (btn) { btn.disabled = true; btn.textContent = "上传中…"; }
    try {
      msg.textContent = "正在准备…";
      try {
        state.uploadFolder = await ensureUploadFolder();
      } catch (error) {
        msg.textContent = "";
        return toast(error.message, true);
      }
      var form = new FormData();
      var total = state.pendingFiles.length;
      for (var i = 0; i < total; i++) {
        setUploadProgress(0, "压缩 " + (i + 1) + "/" + total);
        var compressed = await compressIfNeeded(state.pendingFiles[i].file);
        form.append("file", compressed);
      }
      setUploadProgress(0, "上传中…");
      form.set("categoryId", $("#gphoto-category").value || "");
      form.set("title", $("#gphoto-title").value || "");
      var token = "";
      try { token = localStorage.getItem("zfsn_admin_token") || ""; } catch (e) {}
      var base = window.ZFSN && window.ZFSN.getBase ? window.ZFSN.getBase() : "";
      var d = await uploadWithProgress(base + "/api/admin/gallery/folders/" + state.uploadFolder + "/photos", form, token, function (ratio) {
        setUploadProgress(ratio * 100, Math.round(ratio * 100) + "%");
      });
      state.pendingFiles.forEach(function (f) { if (f.url) URL.revokeObjectURL(f.url); });
      state.pendingFiles = [];
      renderPendingFiles();
      setUploadProgress(100, "完成", true);
      window.setTimeout(function () { setUploadProgress(null); }, 1600);
      msg.textContent = "已上传 " + ((d.photos || []).length) + " 张";
      await Promise.all([loadFolders(), loadAdminFolders()]);
      renderUploadFolders();
      if (state.activeFolder === state.uploadFolder) openFolder(state.uploadFolder);
    } catch (error) {
      msg.textContent = "";
      setUploadProgress(null);
      toast("上传失败：" + (error.message || "网络错误"), true);
    } finally {
      state.uploading = false;
      if (btn) { btn.disabled = false; btn.textContent = "开始上传"; }
    }
  }

  function bindEvents() {
    var modal = $("#gallery-modal");
    var open = $("#gallery-admin-open");
    if (open) open.addEventListener("click", async function () {
      if (!state.admin) { location.href = "/admin/"; return; }
      modal.hidden = false;
      switchAdminTab("folders");
      await Promise.all([loadCategories(), loadAdminFolders(), loadAdminCategories()]);
    });
    var close = $("#gallery-close");
    if (close) close.addEventListener("click", function () { modal.hidden = true; });
    if (modal) modal.addEventListener("click", function (e) { if (e.target === modal) modal.hidden = true; });

    $$(".gallery-admin-tabs button").forEach(function (btn) {
      btn.addEventListener("click", function () { switchAdminTab(btn.dataset.gtab); });
    });
    $("#gf-create").addEventListener("click", createFolder);
    $("#gc-create").addEventListener("click", createCategory);
    $("#gphoto-upload").addEventListener("click", uploadPhotos);
    var back = $("#gadmin-back");
    if (back) back.addEventListener("click", function () { switchAdminTab("folders"); });

    var drop = $("#gphoto-drop");
    var input = $("#gphoto-file");
    if (drop && input) {
      drop.addEventListener("click", function () { input.click(); });
      drop.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
      });
      input.addEventListener("change", function () { addFiles(input.files); input.value = ""; });
      drop.addEventListener("dragover", function (e) { e.preventDefault(); drop.classList.add("drag"); });
      drop.addEventListener("dragleave", function () { drop.classList.remove("drag"); });
      drop.addEventListener("drop", function (e) {
        e.preventDefault(); e.stopPropagation();
        drop.classList.remove("drag");
        addFiles(e.dataTransfer && e.dataTransfer.files);
      });
    }
    /* 整个弹窗都能接拖拽：照片拖到面板任意位置都算，自动切到上传页 */
    if (modal) {
      modal.addEventListener("dragover", function (e) {
        if (!e.dataTransfer) return;
        e.preventDefault();
        if (drop) drop.classList.add("drag");
      });
      modal.addEventListener("dragleave", function (e) {
        if (e.target === modal && drop) drop.classList.remove("drag");
      });
      modal.addEventListener("drop", function (e) {
        if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
        e.preventDefault();
        if (drop) drop.classList.remove("drag");
        /* 拖拽区自己已经处理过（并 stopPropagation 了），这里是兜底：拖到弹窗其他位置也算 */
        if (e.target && e.target.closest && e.target.closest("#gphoto-drop")) return;
        switchAdminTab("upload");
        addFiles(e.dataTransfer.files);
      });
    }
    var folderSelect = $("#gphoto-folder");
    if (folderSelect) folderSelect.addEventListener("change", function () { state.uploadFolder = folderSelect.value; });
  }

  /* ═══ 照片显示尺寸 ═══
   * 只改网格列宽（CSS 里的 data-gsize），不重新拉数据；选择存在 localStorage，
   * 下次进相册还是上次那档。
   */
  var SIZE_KEY = "zfsn_gallery_size";
  var SIZE_STEPS = ["s", "m", "l"];

  function applyGallerySize() {
    var page = $("#page-gallery");
    if (page) page.dataset.gsize = state.photoSize || "m";
    $$("#gallery-size [data-size]").forEach(function (b) {
      var on = b.dataset.size === (state.photoSize || "m");
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function initSizeSwitch() {
    var box = $("#gallery-size");
    if (!box) return;
    var saved = "";
    try { saved = localStorage.getItem(SIZE_KEY) || ""; } catch (e) {}
    state.photoSize = SIZE_STEPS.indexOf(saved) >= 0 ? saved : "m";
    applyGallerySize();
    box.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-size]");
      if (!btn) return;
      state.photoSize = btn.dataset.size;
      try { localStorage.setItem(SIZE_KEY, state.photoSize); } catch (e2) {}
      applyGallerySize();
    });
  }

  async function init() {
    if (!$("#page-gallery")) return;
    initSizeSwitch();
    bindEvents();
    /* 切回相册页时重拉一次文件夹：可能在作品页刚输过 PIN，
       或者管理员刚在后台新建了相册，别让页面停在旧状态。 */
    document.addEventListener("zfsn:page", function (e) {
      if (!e || !e.detail || e.detail.page !== "gallery") return;
      if (state.activeFolder) return;
      loadFolders().catch(function () {});
    });
    await refreshAdminState();
    await loadCategories();
    await loadFolders();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
