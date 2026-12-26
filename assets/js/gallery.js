/* ═══ 相册前端 ═══
 * 公开浏览复用 window.ZFSN.api；管理员写操作从 localStorage 读取后台 token。
 * 私密文件夹复用私密作品 PIN 票，由主站 api() 自动带 x-private-token。
 */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  /* 第二个参数可选：限定在某个容器内查询。
     漏掉它会让「每行各自绑定按钮」变成「每个按钮被绑 N 次」——点一次的移动
     会弹出 N 个对话框（N = 当前层级的条目数）。 */
  var $$ = function (s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); };
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
  var state = {
    categories: [],
    folders: [],
    items: [],
    photos: [],
    breadcrumb: [{ id: "", name: "相册" }],
    activeCategory: "",
    activeFolder: "",
    photoSize: "m",
    admin: false,
    adminParent: "",
    adminItems: [],
    adminBreadcrumb: [{ id: "", name: "相册" }],
    /* 后台多选：键是 "kind:id"，切层级或操作完成后清空 */
    adminSelected: {},
    editFolderId: "",
    uploadFolder: "",
    uploading: false,
    pendingFiles: [],
    /* 私密相册：服务端只告诉「有没有私密文件夹 / 这张 PIN 票有没有解锁」，
       没解锁时私密文件夹整个不会下发，所以前端得自己留一个上锁的入口卡片，
       否则访客根本不知道有私密相册，更没地方输 PIN。 */
    hasPrivate: false,
    unlocked: false,
    /* 顶部统计 + 工具条的本地筛选状态（都在前端算，不额外发请求） */
    stats: null,
    search: "",
    sort: "default",
    /* 首屏/切换层级的加载与错误态：供空态区域显示“加载中/失败重试”，避免网络慢时先闪一句“相册还没有内容” */
    loading: false,
    loadError: ""
  };

  function api(path, opts) {
    if (!window.ZFSN || !window.ZFSN.api) return Promise.reject(new Error("站点接口尚未就绪"));
    opts = opts || {};
    /* 主站 vaultLoadTicket 会延迟 1 秒执行，刷新私密相册时相册初始化可能更早；
       直接从 sessionStorage 补一次私密票，避免后台回源拿不到票把缓存误判成 404。 */
    var ticket = vaultTicket();
    if (ticket) {
      opts = Object.assign({}, opts, {
        headers: Object.assign({}, opts.headers || {}, { "x-private-token": ticket })
      });
    }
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

  /* 图片加载失败：占位兜底，避免裂图占满卡片 */
  function brokenImage(img) {
    var holder = document.createElement("span");
    /* 相册封面指向的照片被删掉后，卡片不该显示「图片加载失败」这种像故障的文案，
       用一个中性占位说明封面待更新即可，点开相册仍是好的 */
    var isCover = false;
    try { isCover = !!(img.closest && img.closest(".gallery-folder-cover")); } catch (e) {}
    holder.className = isCover ? "img-broken img-broken-cover" : "img-broken";
    holder.textContent = isCover ? "封面待更新" : "图片加载失败";
    if (img.parentNode) img.parentNode.replaceChild(holder, img);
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

  /* ═══ 私密票失效兜底 ═══
   * 服务端会作废票据（改过 PIN、票据到期、清过 sessions），但客户端的票自带 exp，
   * 本地看起来「还没过期」，于是列表继续用 sessionStorage 里解锁态的缓存渲染私密卡片，
   * 而图片/目录请求全部 404 —— 用户看到的就是「封面加载失败、点进去什么都没有」。
   * 这里统一清票 + 清解锁态缓存，并把 PIN 键盘重新拉起来，让用户能立刻重输。 */
  var staleTicketPrompted = false;

  function dropStaleTicket() {
    try { sessionStorage.removeItem("zfsn_vault_ticket"); } catch (e) {}
    try { sessionStorage.removeItem(SCACHE_KEY); } catch (e) {}
    try {
      if (window.ZFSN && typeof window.ZFSN.clearVault === "function") window.ZFSN.clearVault();
    } catch (e) {}
    state.unlocked = false;
    state.loadError = "";
    staleTicketPrompted = false;
  }

  /* 只在真的还有私密内容时弹一次，避免 401 连发导致键盘反复弹 */
  function promptPrivateAgain() {
    if (!state.hasPrivate || state.unlocked || staleTicketPrompted) return;
    staleTicketPrompted = true;
    setTimeout(function () {
      try { openPrivate(); } catch (e) { /* 主站 PIN 模块没就绪就算了 */ }
    }, 60);
  }

  /* 媒体直连主站：8443 镜像的相册图片/GIF 走同源 /media 会被 IIS ARR 反代卡住
     （大 GIF 实测几十秒都拉不完，看起来像“不会动”）。
     与 app.js / appearance.js 保持同一套规则：只有本地镜像端口才直连 443，
     线上访问仍返回空字符串走同源。 */
  function mediaBase() {
    try {
      if (window.ZFSN && typeof window.ZFSN.getMediaBase === "function") {
        return String(window.ZFSN.getMediaBase() || "");
      }
      if (window.ZFSN && typeof window.ZFSN.getBase === "function") {
        return String(window.ZFSN.getBase() || "");
      }
    } catch (e) { /* 接口未就绪时退回同源 */ }
    return "";
  }

  function mediaUrl(u) {
    if (!u) return "";
    var s;
    if (/^(https?:|data:|blob:|\/\/)/i.test(u)) {
      s = u;
    } else {
      s = mediaBase() + "/" + String(u).replace(/^\/+/, "");
    }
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

  /* ═══ 相册本地缓存 / 路径记忆 ═══
   * 相册接口是 no-store，刷新页面会回到根目录并整页重拉；把公开相册树在本地存 30 天，
   * 私密解锁后的数据只存 sessionStorage（关标签页即失效，避免私密元数据落盘）。
   * 读取时先秒开缓存，再后台回源更新（stale-while-revalidate）。 */
  var CACHE_KEY = "zfsn_gallery_cache_v1";
  var SCACHE_KEY = "zfsn_gallery_scache_v1";
  var NAV_KEY = "zfsn_gallery_nav_v1";
  var CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
  var CACHE_MAX = 24;
  var CACHE_VERSION = 1;

  function readCache(storeKey, storage) {
    try {
      var raw = storage.getItem(storeKey);
      var obj = raw ? JSON.parse(raw) : null;
      if (!obj || obj.v !== CACHE_VERSION || !obj.entries || typeof obj.entries !== "object") return {};
      return obj.entries;
    } catch (e) { return {}; }
  }
  function writeCache(storeKey, storage, entries) {
    try { storage.setItem(storeKey, JSON.stringify({ v: CACHE_VERSION, entries: entries })); } catch (e) {}
  }
  function cacheGetIn(storeKey, storage, key) {
    var entries = readCache(storeKey, storage);
    var item = entries[key];
    if (!item || !item.ts || !item.data) return null;
    if (Date.now() - Number(item.ts) > CACHE_TTL) {
      delete entries[key];
      writeCache(storeKey, storage, entries);
      return null;
    }
    return item.data;
  }
  function cacheSetIn(storeKey, storage, key, data) {
    if (!key || !data) return;
    var entries = readCache(storeKey, storage);
    entries[key] = { ts: Date.now(), data: data };
    var keys = Object.keys(entries);
    if (keys.length > CACHE_MAX) {
      keys.sort(function (a, b) { return (Number(entries[a].ts) || 0) - (Number(entries[b].ts) || 0); });
      while (keys.length > CACHE_MAX) delete entries[keys.shift()];
    }
    writeCache(storeKey, storage, entries);
  }
  function cacheDropIn(storeKey, storage, key) {
    var entries = readCache(storeKey, storage);
    if (entries[key]) { delete entries[key]; writeCache(storeKey, storage, entries); }
  }
  function pubCacheGet(key) { return cacheGetIn(CACHE_KEY, localStorage, key); }
  function pubCacheSet(key, data) { cacheSetIn(CACHE_KEY, localStorage, key, data); }
  function pubCacheDrop(key) { cacheDropIn(CACHE_KEY, localStorage, key); }
  function privCacheGet(key) { return cacheGetIn(SCACHE_KEY, sessionStorage, key); }
  function privCacheSet(key, data) { cacheSetIn(SCACHE_KEY, sessionStorage, key, data); }
  function privCacheDrop(key) { cacheDropIn(SCACHE_KEY, sessionStorage, key); }

  function browseCacheKey(parentId, categoryId) {
    return "browse:" + (parentId || "") + ":" + (categoryId || "");
  }
  function readNav() {
    try {
      var o = JSON.parse(localStorage.getItem(NAV_KEY) || "null");
      if (o && typeof o === "object") {
        return {
          folder: /^[A-Za-z0-9]{8,32}$/.test(String(o.folder || "")) ? String(o.folder) : "",
          category: /^[A-Za-z0-9]{8,32}$/.test(String(o.category || "")) ? String(o.category) : ""
        };
      }
    } catch (e) {}
    return { folder: "", category: "" };
  }
  function saveNav() {
    try {
      localStorage.setItem(NAV_KEY, JSON.stringify({
        folder: state.activeFolder || "",
        category: state.activeCategory || "",
        ts: Date.now()
      }));
    } catch (e) {}
  }
  function isCacheFatalError(e) {
    var m = String(e && e.message || "");
    return /PIN|解锁|不存在|无权|未登录|登录|401|403|404|not found/i.test(m);
  }

  function applyCategoriesData(d) {
    state.categories = (d && d.categories) || [];
    renderCategoryFilter();
    renderCategoryOptions();
  }

  function applyFoldersData(d) {
    state.folders = (d && d.folders) || [];
    state.hasPrivate = !!(d && d.hasPrivate);
    state.unlocked = !!(d && d.unlocked);
  }

  function applyBrowseData(d, parentId, categoryId) {
    state.activeFolder = (d && d.parent && d.parent.id) || parentId || "";
    state.activeCategory = categoryId || "";
    state.items = (d && d.items) || [];
    state.photos = (d && d.photos) || [];
    state.breadcrumb = (d && d.breadcrumb) || [{ id: "", name: "相册" }];
    state.hasPrivate = !!(d && d.hasPrivate);
    state.unlocked = !!(d && d.unlocked);
    state.loading = false;
    state.loadError = "";
    /* 统计只从服务端拿，拿不到就沿用上一次，避免第二次切换分类时整条闪掉 */
    if (d && d.stats) state.stats = d.stats;
    renderStats();
    /* chips 的数字和「私密作品」入口都依赖统计，拉到统计后补一次渲染 */
    renderCategoryFilter();
    renderBrowse();
  }

  async function loadCategories() {
    var cached = pubCacheGet("categories");
    if (cached) applyCategoriesData(cached);
    try {
      var d = await api("/api/gallery/categories");
      applyCategoriesData(d);
      pubCacheSet("categories", d);
      return d;
    } catch (e) {
      if (cached) return cached;
      throw e;
    }
  }

  async function loadFolders(admin) {
    if (admin) {
      var ad = await adminApi("/api/gallery/folders");
      applyFoldersData(ad);
      return ad;
    }
    var privCtx = !!vaultTicket();
    var cached = privCtx ? privCacheGet("folders") : pubCacheGet("folders");
    if (cached) applyFoldersData(cached);
    try {
      var d = await api("/api/gallery/folders");
      applyFoldersData(d);
      if (privCtx) {
        if (d && d.unlocked) privCacheSet("folders", d);
      } else if (d && d.unlocked === false) {
        pubCacheSet("folders", d);
      }
      return d;
    } catch (e) {
      /* 超时/5xx/断网继续用本地缓存兜底；只有 404/鉴权失败才说明缓存真的过期了 */
      if (privCtx && isCacheFatalError(e)) {
        dropStaleTicket();
        renderBrowse();
        promptPrivateAgain();
      }
      if (cached && !isCacheFatalError(e)) return cached;
      throw e;
    }
  }

  var browseSeq = 0;
  async function loadBrowse(parentId, categoryId) {
    var seq = ++browseSeq;
    var parent = parentId == null ? state.activeFolder : parentId;
    var cat = categoryId == null ? state.activeCategory : categoryId;
    var q = "/api/gallery/browse?parent=" + encodeURIComponent(parent || "");
    if (cat) q += "&category=" + encodeURIComponent(cat);
    var cacheKey = browseCacheKey(parent, cat);
    var privCtx = !!vaultTicket();
    var cached = privCtx ? privCacheGet(cacheKey) : pubCacheGet(cacheKey);
    if (cached) {
      applyBrowseData(cached, parent, cat);
      saveNav();
    } else {
      state.loading = true;
      state.loadError = "";
      renderBrowse();
    }
    var d;
    try {
      d = await api(q);
    } catch (e) {
      /* 已被后续点击/页面切换取代的请求，静默丢弃，不能覆盖新状态 */
      if (seq !== browseSeq) return cached;
      /* 私密票失效：清票 + 退回锁态 + 重弹 PIN，别让用户卡在「有卡片但什么都打不开」 */
      if (privCtx && isCacheFatalError(e)) {
        dropStaleTicket();
        state.loading = false;
        renderBrowse();
        promptPrivateAgain();
        throw e;
      }
      if (cached && !isCacheFatalError(e)) {
        state.loading = false;
        return cached;
      }
      if (cached) {
        if (privCtx) privCacheDrop(cacheKey); else pubCacheDrop(cacheKey);
        state.loading = false;
        state.loadError = (e && e.message) || "相册加载失败";
        renderBrowse();
      } else {
        state.loading = false;
        state.loadError = (e && e.message) || "相册加载失败";
        renderBrowse();
      }
      throw e;
    }
    if (seq !== browseSeq) return d;
    state.loading = false;
    applyBrowseData(d, parent, cat);
    if (privCtx) {
      if (d && d.unlocked) privCacheSet(cacheKey, d);
    } else if (d && d.unlocked === false) {
      pubCacheSet(cacheKey, d);
    }
    saveNav();
    return d;
  }

  /** 顶部那排统计：总相册 / 照片数 / 最后更新 / 已用存储 */
  function renderStats() {
    var box = $("#gallery-stats");
    if (!box) return;
    var s = state.stats;
    if (!s) { box.hidden = true; return; }
    var parts = [];
    if (s.albums != null) parts.push('<span class="gal-stat">总相册 <b>' + fmtNum(s.albums) + '</b> 个</span>');
    if (s.photos != null) parts.push('<span class="gal-stat">照片统计 <b>' + fmtNum(s.photos) + '</b> 张</span>');
    if (s.lastTs) parts.push('<span class="gal-stat">最后更新 <b>' + esc(timeAgo(s.lastTs)) + '</b></span>');
    if (s.bytes != null) parts.push('<span class="gal-stat">存储空间 <b>' + esc(fmtBytes(s.bytes)) + '</b></span>');
    box.innerHTML = parts.join('<i class="gal-stat-dot" aria-hidden="true"></i>');
    box.hidden = parts.length === 0;
  }

  function fmtNum(n) {
    return String(Number(n) || 0);
  }

  function fmtBytes(n) {
    var b = Number(n) || 0;
    if (b < 1024) return b + " B";
    if (b < 1024 * 1024) return (b / 1024).toFixed(0) + " KB";
    if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + " MB";
    return (b / 1024 / 1024 / 1024).toFixed(2) + " GB";
  }

  /** 相对时间：2 分钟前 / 3 小时前 / 昨天 / 5 天前 / 2 个月前 */
  function timeAgo(ts) {
    var t = Number(ts) || 0;
    if (!t) return "";
    var diff = Date.now() - t;
    if (diff < 0) diff = 0;
    var min = 60 * 1000, hour = 60 * min, day = 24 * hour;
    if (diff < min) return "刚刚";
    if (diff < hour) return Math.floor(diff / min) + " 分钟前";
    if (diff < day) return Math.floor(diff / hour) + " 小时前";
    if (diff < 2 * day) return "昨天";
    if (diff < 30 * day) return Math.floor(diff / day) + " 天前";
    if (diff < 365 * day) return Math.floor(diff / (30 * day)) + " 个月前";
    return Math.floor(diff / (365 * day)) + " 年前";
  }

  function categoryName(id) {
    if (!id) return "";
    var c = state.categories.find(function (x) { return x.id === id; });
    return (c && c.name) || "";
  }

  /** 锁着的私密相册卡片：点了就拉 PIN 键盘，输对了刷新当前层级。 */
  function openPrivate() {
    if (typeof window.ZFSN === "undefined" || typeof window.ZFSN.openPrivatePin !== "function") {
      toast("暂时无法解锁私密相册，请刷新页面后重试", true);
      return;
    }
    /* 不要再写「输入 4 位 PIN」：站点 PIN 已支持 4/6/8 位，位数由 /api/private/meta 决定，
       写死数字只会让输 6 位的人对着 4 个圆点发懵（键盘会按真实位数重建） */
    window.ZFSN.openPrivatePin("输入 PIN 解锁私密相册", function () {
      /* 只重拉当前层级的 browse，不再额外 loadFolders()。
         私密票已经写进 sessionStorage，browse 会直接带回私密文件夹；
         保持滚动位置，避免解锁后视口跳回顶部，像整页刷新了一遍。 */
      var prevUnlocked = state.unlocked;
      var y = window.scrollY;
      state.unlocked = true;
      loadBrowse(state.activeFolder).then(function () {
        requestAnimationFrame(function () { window.scrollTo(0, y); });
      }).catch(function (e) {
        state.unlocked = prevUnlocked;
        toast(e.message || "私密相册加载失败", true);
      });
    });
  }

  function renderCategoryFilter() {
    var box = $("#gallery-categories");
    if (!box) return;
    var counts = {};
    var total = 0;
    var catStats = (state.stats && state.stats.categories) || [];
    catStats.forEach(function (c) { counts[c.id] = Number(c.photos) || 0; });
    if (state.stats && state.stats.photos != null) {
      total = Number(state.stats.photos) || 0;
    } else {
      catStats.forEach(function (c) { total += Number(c.photos) || 0; });
    }
    function chip(id, name, n, cls) {
      return '<button type="button" class="gtag' + (cls || "") + (state.activeCategory === id && !cls ? " on" : "") +
        '" data-cat="' + esc(id) + '">' + esc(name) +
        (n != null ? '<span class="n">' + esc(String(n)) + "</span>" : "") + "</button>";
    }
    var html = [chip("", "全部", total)];
    state.categories.forEach(function (c) {
      html.push(chip(c.id, c.name, counts[c.id] != null ? counts[c.id] : 0));
    });
    /* 未解锁时给一个明显的入口，不然只在卡片网格里出现一张锁卡容易看漏 */
    if (state.hasPrivate && !state.unlocked) {
      html.push('<button type="button" class="gtag gtag-lock" data-private-chip="1">🔒 私密作品</button>');
    }
    box.innerHTML = html.join("");
    $$("#gallery-categories [data-cat]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var cat = btn.dataset.cat;
        var folder = state.folders.find(function (f) { return f.id === state.activeFolder; });
        state.activeCategory = cat;
        renderCategoryFilter();
        /* 当前文件夹不属于新分类时回根层级，避免停在一个永远空着的层级。 */
        if (folder && cat && folder.categoryId !== cat) {
          state.activeFolder = "";
        }
        loadBrowse(state.activeFolder, cat).catch(function (e) { toast(e.message || "相册加载失败", true); });
      });
    });
    var pchip = $("#gallery-categories [data-private-chip]");
    if (pchip) pchip.addEventListener("click", openPrivate);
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

  function folderTitle(f) {
    var bits = [];
    if (Number(f.children)) bits.push(f.children + " 个子文件夹");
    if (Number(f.photos)) bits.push(f.photos + " 张照片");
    if (!bits.length) bits.push("空文件夹");
    var cat = categoryName(f.categoryId);
    if (cat) bits.push(cat);
    return bits.join(" · ");
  }

  /* 骨架屏：首屏加载且尚无数据时占位；shimmer 动画在 reduced-motion / motion=off 下关闭 */
  function skeletonHtml() {
    var cards = [];
    for (var i = 0; i < 7; i++) {
      cards.push('<div class="g-skel" aria-hidden="true">' +
        '<div class="g-skel-cover"></div>' +
        '<div class="g-skel-body"><div class="g-skel-line g-skel-w70"></div>' +
        '<div class="g-skel-line g-skel-w40"></div></div></div>');
    }
    return cards.join("");
  }

  function renderBrowse() {
    var box = $("#gallery-folders");
    var photosBox = $("#gallery-photos");
    var empty = $("#gallery-empty");
    var crumb = $("#gallery-breadcrumb");
    if (!box) return;
    box.hidden = false;
    box.classList.add("gallery-entry-grid");
    if (photosBox) photosBox.hidden = true;

    if (crumb) {
      var trail = state.breadcrumb || [{ id: "", name: "相册" }];
      /* 根层级只有「相册」一节，标题已经是相册了，再挂一行面包屑纯属重复 */
      crumb.hidden = trail.length <= 1;
      crumb.innerHTML = trail.map(function (c, i, arr) {
        var last = i === arr.length - 1;
        return '<button type="button" class="gallery-crumb' + (last ? " current" : "") + '" data-crumb="' + esc(c.id) + '"' +
          (last ? ' aria-current="page"' : "") + ">" + esc(c.name || "相册") + "</button>" +
          (last ? "" : '<span class="gallery-crumb-sep">/</span>');
      }).join("");
      $$("[data-crumb]", crumb).forEach(function (btn) {
        btn.addEventListener("click", function () {
          if (btn.classList.contains("current")) return;
          loadBrowse(btn.dataset.crumb, state.activeCategory).catch(function (e) { toast(e.message || "相册加载失败", true); });
        });
      });
    }

    var locked = state.hasPrivate && !state.unlocked;
    var items = visibleItems();
    var showNew = !!state.admin && !state.activeFolder;
    var busy = state.loading && !items.length;
    var failed = !busy && !!state.loadError && !items.length && !locked && !showNew;
    empty.classList.remove("sr-only");
    empty.hidden = items.length > 0 || locked || showNew || failed;
    if (busy) {
      empty.textContent = "正在加载相册…";
      empty.classList.add("sr-only");
      box.innerHTML = skeletonHtml();
      return;
    }
    if (failed) {
      empty.innerHTML = "";
      var errMsg = document.createElement("span");
      errMsg.textContent = state.loadError;
      var retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn sm gal-retry";
      retry.textContent = "重试";
      retry.addEventListener("click", function () {
        loadBrowse(state.activeFolder, state.activeCategory).catch(function (e) { toast(e.message || "相册加载失败", true); });
      });
      empty.appendChild(errMsg);
      empty.appendChild(retry);
      box.innerHTML = "";
      return;
    }
    if (!items.length && !locked && !showNew) {
      empty.textContent = state.search
        ? "没有匹配“" + state.search + "”的相册。"
        : (state.activeCategory ? "这个分类下还没有内容。" : (state.activeFolder ? "这个文件夹还是空的。" : "相册还没有内容。"));
      box.innerHTML = "";
      return;
    }

    box.innerHTML = items.map(function (item) {
      return item.kind === "folder" ? folderCard(item) : photoCard(item);
    }).join("") + lockedCard(locked) + newFolderCard(showNew);

    $$(".gallery-folder[data-folder]", box).forEach(function (card) {
      card.addEventListener("click", function () { openFolder(card.dataset.folder); });
      card.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openFolder(card.dataset.folder); }
      });
    });
    var pcard = $(".gallery-folder[data-private]", box);
    if (pcard) {
      pcard.addEventListener("click", openPrivate);
      pcard.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPrivate(); }
      });
    }
    var ncard = $(".gallery-folder[data-new-folder]", box);
    if (ncard) ncard.addEventListener("click", function () {
      var open = $("#gallery-admin-open");
      if (open) open.click();
    });
    $$(".gallery-photo", box).forEach(function (fig) {
      fig.addEventListener("click", function () {
        var p = (state.photos || []).find(function (x) { return x.id === fig.dataset.photo; });
        if (p) openLightbox(p);
      });
      fig.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          var p = (state.photos || []).find(function (x) { return x.id === fig.dataset.photo; });
          if (p) openLightbox(p);
        }
      });
    });
    box.querySelectorAll("img").forEach(function (img) {
      img.addEventListener("error", function () { brokenImage(img); });
    });
  }

  /** 当前层级的条目：先按搜索词过滤，再按排序方式重排（照片不参与排序） */
  function visibleItems() {
    var list = state.items || [];
    var q = (state.search || "").trim().toLowerCase();
    if (q) {
      list = list.filter(function (it) {
        if (it.kind !== "folder") return true;
        return String(it.name || "").toLowerCase().indexOf(q) >= 0 ||
          String(it.descr || "").toLowerCase().indexOf(q) >= 0 ||
          String(categoryName(it.categoryId)).toLowerCase().indexOf(q) >= 0;
      });
    }
    var sort = state.sort;
    if (sort && sort !== "default") {
      list = list.slice().sort(function (a, b) {
        if (a.kind !== "folder" || b.kind !== "folder") return 0;
        if (sort === "name") return String(a.name || "").localeCompare(String(b.name || ""), "zh");
        if (sort === "photos") return (Number(b.photos) || 0) - (Number(a.photos) || 0);
        return (Number(b.updated) || Number(b.ts) || 0) - (Number(a.updated) || Number(a.ts) || 0);
      });
    }
    return list;
  }

  function folderCard(item) {
    var cat = categoryName(item.categoryId);
    var priv = Number(item.effectivePrivate);
    var cover = item.cover
      ? '<img src="' + esc(mediaUrl(item.cover)) + '" alt="' + esc(item.name) + '" loading="lazy" decoding="async">'
      : '<span class="folder-empty-cover">' + (Number(item.children) ? "子相册文件夹" : "还没有照片") + "</span>";
    var meta = [];
    if (Number(item.children)) meta.push(item.children + " 个子相册");
    meta.push((Number(item.photos) || 0) + " 张照片");
    /* 相册名常常就是分类名，重复写一遍只是占位置 */
    if (cat && cat !== item.name) meta.push(cat);
    var upd = Number(item.updated) || Number(item.ts) || 0;
    return '<article class="gallery-folder" data-folder="' + esc(item.id) + '" tabindex="0" role="button" aria-label="相册：' + esc(item.name) + '">' +
      '<div class="gallery-folder-cover">' + cover +
        (cat ? '<span class="gf-badge">' + esc(cat) + "</span>" : "") +
        (priv ? '<span class="folder-lock">🔒</span>' : "") +
      "</div>" +
      '<div class="gallery-folder-body">' +
        '<div class="gf-head"><span class="gf-name">' + esc(item.name) + "</span>" +
          (priv ? '<span class="gf-tag">PIN 保护</span>' : "") +
        "</div>" +
        '<div class="gf-meta"><span class="gf-count">' + esc(meta.join(" · ")) + "</span>" +
          (upd ? '<span class="gf-time">' + esc(timeAgo(upd)) + "更新</span>" : "") +
        "</div>" +
      "</div></article>";
  }

  function photoCard(item) {
    var src = item.thumb || item.url;
    var label = item.title || item.originName || "照片";
    return '<figure class="gallery-photo" data-photo="' + esc(item.id) + '" tabindex="0" role="button" aria-label="查看照片：' + esc(label) + '" title="' + esc(label) + '">' +
      '<img src="' + esc(mediaUrl(src)) + '" alt="' + esc(label) + '" loading="lazy" decoding="async">' +
      "</figure>";
  }

  function lockedCard(locked) {
    if (!locked) return "";
    return '<article class="gallery-folder is-locked" data-private="1" tabindex="0" role="button" aria-label="私密作品：需输入 PIN 码解锁">' +
      '<div class="gallery-folder-cover"><span class="gf-blur" aria-hidden="true"></span>' +
        '<span class="folder-lock-big">🔒</span>' +
        '<span class="gf-lock-hint">需输入 PIN 码</span></div>' +
      '<div class="gallery-folder-body">' +
        '<div class="gf-head"><span class="gf-name">私密作品</span><span class="gf-tag">PIN 保护</span></div>' +
        '<div class="gf-meta"><span class="gf-count">解锁后查看照片</span></div>' +
      "</div></article>";
  }

  function newFolderCard(show) {
    if (!show) return "";
    return '<button type="button" class="gallery-folder gf-new" data-new-folder="1">' +
      '<span class="gf-new-plus" aria-hidden="true">+</span><span>创建新相册</span></button>';
  }

  async function openFolder(id) {
    try {
      await loadBrowse(id, state.activeCategory);
    } catch (e) {
      if (/PIN|解锁|401|404|不存在/.test(String(e && e.message || ""))) {
        if (state.hasPrivate && !state.unlocked) openPrivate();
        else toast(e.message || "文件夹加载失败", true);
      } else {
        toast(e.message || "文件夹加载失败", true);
      }
    }
  }

  function goGalleryRoot() {
    state.activeFolder = "";
    return loadBrowse("", state.activeCategory).catch(function (e) {
      toast(e.message || "相册加载失败", true);
    });
  }

  /* ═══ 照片灯箱 ═══
   * 以前点缩略图是 window.open 新标签页 —— 手机上等于把整站跳走了。
   * 现在盖一层黑幕在当前页看：滚轮/按钮/双击/双指缩放，放大后可拖动，
   * 底部一条信息栏给名字、大小、下载和点赞。
   */
  var LB_MIN = 0.01, LB_MAX = 6;   /* 最小可缩放 1%，最大 600% */
  var LB_BASE = 1;                 /* 适配尺寸 100%：居中基准 / 平移起算点 / 双击与切图还原点 */
  var LIKED_KEY = "zfsn_gallery_liked";
  var lbEl = null, lbPhoto = null, lbOpener = null;
  /* 缩放状态提到模块级：切上一张/下一张时要从外面重置视图 */
  var lbView = { scale: LB_BASE, tx: 0, ty: 0 };

  function lbApply() {
    if (!lbEl) return;
    var img = lbEl.querySelector(".glb-img");
    if (!img) return;
    img.style.transform = "translate(" + lbView.tx + "px," + lbView.ty + "px) scale(" + lbView.scale + ")";
  }
  function lbResetView() {
    lbView.scale = LB_BASE; lbView.tx = 0; lbView.ty = 0;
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
    lbOpener = document.activeElement;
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
    var closeBtn = mask.querySelector("[data-close]");
    if (closeBtn) closeBtn.focus();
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
      var r = stage.getBoundingClientRect();
      var w = img.clientWidth * lbView.scale;
      var h = img.clientHeight * lbView.scale;
      var maxX, maxY;
      if (lbView.scale > LB_BASE + 0.001) {
        /* 放大超过 100%：边缘对齐、不露底（原规则） */
        maxX = Math.max(0, (w - r.width) / 2);
        maxY = Math.max(0, (h - r.height) / 2);
      } else {
        /* ≤100%：中心点规则——图片中心始终留在舞台内，至少保留部分可见 */
        maxX = r.width / 2;
        maxY = r.height / 2;
      }
      lbView.tx = Math.max(-maxX, Math.min(maxX, lbView.tx));
      lbView.ty = Math.max(-maxY, Math.min(maxY, lbView.ty));
    }
    function zoomTo(next, cx, cy) {
      next = Math.min(LB_MAX, Math.max(LB_MIN, next));
      if (next === lbView.scale) return;
      var r = stage.getBoundingClientRect();
      /* 以指针位置为锚点缩放：先算锚点相对中心，再按比例挪平移量 */
      var ox = (cx == null ? 0 : cx - r.left - r.width / 2);
      var oy = (cy == null ? 0 : cy - r.top - r.height / 2);
      var ratio = next / lbView.scale;
      lbView.tx = ox - (ox - lbView.tx) * ratio;
      lbView.ty = oy - (oy - lbView.ty) * ratio;
      lbView.scale = next;
      /* 不再在 ≤100% 时强制回中/吸附：保留以指针为锚点的偏移，拖动位置保持 */
      clampPan();
      apply();
      showTip();
    }
    /* 还原到适配尺寸 100% 并居中（双击放大状态 / 0 键还原用） */
    function resetZoom() {
      lbView.scale = LB_BASE; lbView.tx = 0; lbView.ty = 0;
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
    /* 双击：放大超过 100% 时还原到 100% 并居中；100% 及以下双击放大到 250% */
    stage.addEventListener("dblclick", function (e) {
      e.preventDefault();
      if (lbView.scale > LB_BASE + 0.01) resetZoom();
      else zoomTo(2.5, e.clientX, e.clientY);
    });

    /* 单指/鼠标左键拖动 + 双指捏合 */
    var pts = new Map();
    var startDist = 0, startScale = 1, lastX = 0, lastY = 0;
    var downX = 0, downY = 0, dragMoved = false, suppressClick = false;
    stage.addEventListener("pointerdown", function (e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest("button, a")) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      if (pts.size === 1) { lastX = e.clientX; lastY = e.clientY; downX = e.clientX; downY = e.clientY; dragMoved = false; suppressClick = false; }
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
      /* 鼠标左键：任意缩放比例（1%–600%）都可拖动；触屏/笔：仍只在放大超过 100% 后可拖 */
      var isMouse = e.pointerType === "mouse";
      if (!isMouse && lbView.scale <= LB_BASE + 0.001) return;
      lbView.tx += e.clientX - lastX;
      lbView.ty += e.clientY - lastY;
      if (isMouse && !dragMoved && (Math.abs(e.clientX - downX) > 4 || Math.abs(e.clientY - downY) > 4)) dragMoved = true;
      lastX = e.clientX; lastY = e.clientY;
      clampPan();
      apply();
    });
    function endPointer(e) {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size < 2) { startDist = 0; }
      /* 鼠标拖动结束：吞掉随后的 click，避免误触关闭 */
      if (pts.size === 0 && e.pointerType === "mouse" && dragMoved) {
        suppressClick = true;
        setTimeout(function () { suppressClick = false; }, 80);
      }
    }
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);

    /* 工具条 */
    mask.querySelector("[data-zin]").addEventListener("click", function () { zoomTo(lbView.scale * 1.35); });
    mask.querySelector("[data-zout]").addEventListener("click", function () { zoomTo(lbView.scale / 1.35); });
    mask.querySelector("[data-close]").addEventListener("click", closeLightbox);
    mask.addEventListener("click", function (e) {
      if (suppressClick) { suppressClick = false; return; }
      if (e.target === mask) closeLightbox();
    });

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
      if (e.key === "Tab") {
        var focusables = mask.querySelectorAll("button,a[href]");
        if (focusables.length) {
          var first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
        return;
      }
      if (e.key === "Escape") { closeLightbox(); return; }
      if (e.key === "ArrowLeft") { step(-1); return; }
      if (e.key === "ArrowRight") { step(1); return; }
      if (e.key === "+" || e.key === "=") { zoomTo(lbView.scale * 1.35); return; }
      if (e.key === "-") { zoomTo(lbView.scale / 1.35); return; }
      if (e.key === "0") { resetZoom(); }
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
    if (lbOpener && typeof lbOpener.focus === "function") {
      try { lbOpener.focus(); } catch (_) {}
    }
    lbOpener = null;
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
    if (tab === "folders") loadAdminBrowse(state.adminParent).catch(function (e) { toast(e.message || "管理列表加载失败", true); });
  }

  function folderTreeOptions() {
    var map = {};
    (state.folders || []).forEach(function (f) { map[f.id] = f; });
    var children = {};
    (state.folders || []).forEach(function (f) {
      var p = f.parentId || "";
      if (!children[p]) children[p] = [];
      children[p].push(f);
    });
    Object.keys(children).forEach(function (p) {
      children[p].sort(function (a, b) { return (a.order - b.order) || (a.ts - b.ts); });
    });
    var out = [];
    function walk(parent, depth) {
      (children[parent] || []).forEach(function (f) {
        out.push({ f: f, depth: depth });
        walk(f.id, depth + 1);
      });
    }
    walk("", 0);
    return out;
  }

  function renderUploadFolders() {
    var sel = $("#gphoto-folder");
    if (!sel) return;
    var opts = ['<option value="">不指定文件夹（相册根目录）</option>'];
    folderTreeOptions().forEach(function (item) {
      var f = item.f;
      opts.push('<option value="' + esc(f.id) + '">' + "　".repeat(item.depth) + esc(f.name) +
        (Number(f.effectivePrivate || f.private) ? " 🔒" : "") + "</option>");
    });
    sel.innerHTML = opts.join("");
    if (state.uploadFolder && !state.folders.some(function (f) { return f.id === state.uploadFolder; })) {
      state.uploadFolder = "";
    }
    sel.value = state.uploadFolder || "";
  }

  async function loadAdminFolders() {
    var d = await adminApi("/api/gallery/folders");
    state.folders = (d && d.folders) || state.folders;
    await loadAdminBrowse(state.adminParent);
  }

  function renderAdminBreadcrumb() {
    var box = $("#gf-breadcrumb");
    if (!box) return;
    var crumbs = state.adminBreadcrumb || [{ id: "", name: "相册" }];
    var parent = crumbs.length > 1 ? crumbs[crumbs.length - 2].id : "";
    box.innerHTML = '<button type="button" class="gallery-crumb' + (state.adminParent ? "" : " current") +
      '" data-admin-crumb="" data-drop-parent="">相册</button>' +
      crumbs.slice(1).map(function (c, i) {
        return '<span class="gallery-crumb-sep">/</span><button type="button" class="gallery-crumb' +
          (i === crumbs.length - 2 ? " current" : "") + '" data-admin-crumb="' + esc(c.id) +
          '" data-drop-parent="' + esc(c.id) + '">' + esc(c.name) + "</button>";
      }).join("") +
      (state.adminParent ? '<button type="button" class="gallery-up" id="gf-up" data-drop-parent="' + esc(parent) + '">↑ 移到上一层</button>' : "");
    $$("[data-admin-crumb]", box).forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.adminParent = btn.dataset.adminCrumb || "";
        resetFolderEditor();
        loadAdminBrowse(state.adminParent).catch(function (e) { toast(e.message || "管理列表加载失败", true); });
      });
    });
  }

  function adminEntryHtml(item, index) {
    var isFolder = item.kind === "folder";
    var cover = item.cover
      ? '<img src="' + esc(mediaUrl(item.cover)) + '" alt="">'
      : (item.thumb || item.url ? '<img src="' + esc(mediaUrl(item.thumb || item.url)) + '" alt="">' : '<span class="gallery-admin-nocover">' + (isFolder ? "空" : "图") + "</span>");
    var title = isFolder ? item.name : (item.title || item.originName || "照片");
    var meta = isFolder
      ? folderTitle(item)
      : (formatSize(item.size) + (item.width ? " · " + item.width + "×" + item.height : ""));
    var lock = Number(item.effectivePrivate || item.private) ? " 🔒" : "";
    return '<div class="gallery-admin-entry" data-kind="' + esc(item.kind) + '" data-id="' + esc(item.id) +
      '" data-name="' + esc(title) + '" data-index="' + index + '">' +
      '<label class="gallery-pick" title="选择这一项"><input type="checkbox" data-pick="1"' + (isSelected(item) ? " checked" : "") + '></label>' +
      '<button type="button" class="gallery-drag-handle" data-drag="1" aria-label="拖动排序">⋮⋮</button>' +
      '<div class="gallery-admin-thumb">' + cover + "</div>" +
      '<div class="gallery-admin-item-body"><b>' + esc(title) + lock + "</b><small>" + esc(meta) + "</small></div>" +
      '<div class="gallery-admin-actions">' +
        (isFolder ? '<button type="button" class="btn sm" data-act="open">打开</button>' +
          '<button type="button" class="btn sm" data-act="upload">上传</button>' +
          '<button type="button" class="btn sm" data-act="edit">编辑</button>' +
          '<button type="button" class="btn sm" data-act="move">移动</button>' +
          '<button type="button" class="btn sm danger" data-act="delete-folder">删除</button>'
          : '<button type="button" class="btn sm" data-act="view">查看</button>' +
            '<button type="button" class="btn sm" data-act="move">移动</button>' +
            '<button type="button" class="btn sm danger" data-act="delete-photo">删除</button>') +
      "</div>" +
      "</div>";
  }

  function renderAdminEntries() {
    var box = $("#gf-list");
    if (!box) return;
    renderAdminBreadcrumb();
    var items = state.adminItems || [];
    box.innerHTML = items.map(adminEntryHtml).join("") || '<div class="gallery-empty">这一层还没有内容，可以先新建文件夹或上传照片。</div>';
    $$("#gf-list .gallery-admin-entry").forEach(function (row) {
      var kind = row.dataset.kind;
      var id = row.dataset.id;
      var pick = row.querySelector("[data-pick]");
      if (pick) {
        pick.addEventListener("click", function (e) { e.stopPropagation(); });
        pick.addEventListener("change", function () { toggleSelect(kind, id, pick.checked); });
      }
      $$("button[data-act]", row).forEach(function (btn) {
        btn.addEventListener("click", function (e) {
          e.stopPropagation();
          var act = btn.dataset.act;
          if (act === "open") { state.adminParent = id; resetFolderEditor(); loadAdminBrowse(id); }
          if (act === "upload") openUpload(id);
          if (act === "edit") editFolder(id);
          if (act === "delete-folder") deleteFolder(id);
          if (act === "move") {
            var rowItem = state.adminItems.find(function (x) { return x.kind === kind && x.id === id; });
            if (rowItem) openMoveDialog([rowItem]);
          }
          if (act === "view") {
            var photo = state.adminItems.find(function (x) { return x.kind === "photo" && x.id === id; });
            if (photo) openLightbox(photo);
          }
          if (act === "delete-photo") deletePhoto(id);
        });
      });
      row.addEventListener("dblclick", function (e) {
        if (kind === "folder" && !e.target.closest("button, label, input")) {
          state.adminParent = id; resetFolderEditor(); loadAdminBrowse(id);
        }
      });
    });
    syncBatchBar();
  }

  async function loadAdminBrowse(parentId) {
    state.adminSelected = {};
    var parent = parentId == null ? state.adminParent : parentId;
    var d = await adminApi("/api/admin/gallery/browse?parent=" + encodeURIComponent(parent || ""));
    state.adminParent = (d && d.parent && d.parent.id) || "";
    state.adminItems = (d && d.items) || [];
    state.adminBreadcrumb = (d && d.breadcrumb) || [{ id: "", name: "相册" }];
    renderAdminEntries();
    renderUploadFolders();
    return d;
  }

  async function refreshGalleryAll() {
    await loadFolders(true);
    await loadAdminBrowse(state.adminParent);
    try {
      await loadBrowse(state.activeFolder, state.activeCategory);
    } catch (e) {
      /* 当前前台文件夹可能刚被删掉：回到根层级，而不是让整个操作报“失败”。 */
      if (state.activeFolder) {
        state.activeFolder = "";
        await loadBrowse("", state.activeCategory);
      } else {
        throw e;
      }
    }
    renderUploadFolders();
  }

  /* ═══ 选择 / 批量操作 ═══
     勾选左侧复选框即可多选；批量条固定在列表下方，只在有选中项时出现。 */
  function selKey(kind, id) { return kind + ":" + id; }
  function isSelected(item) { return !!state.adminSelected[selKey(item.kind, item.id)]; }

  function selectedItems() {
    return (state.adminItems || []).filter(function (x) { return state.adminSelected[selKey(x.kind, x.id)]; });
  }

  function toggleSelect(kind, id, on) {
    var key = selKey(kind, id);
    if (on) state.adminSelected[key] = true;
    else delete state.adminSelected[key];
    syncBatchBar();
  }

  function setAllSelected(on) {
    state.adminSelected = {};
    if (on) {
      (state.adminItems || []).forEach(function (x) { state.adminSelected[selKey(x.kind, x.id)] = true; });
    }
    renderAdminEntries();
  }

  function syncBatchBar() {
    var bar = $("#gf-batch");
    if (!bar) return;
    var items = selectedItems();
    var total = (state.adminItems || []).length;
    bar.hidden = items.length === 0;
    var count = $("#gf-batch-count");
    if (count) count.textContent = "已选 " + items.length + " / " + total + " 项";
    var all = $("#gf-batch-all");
    if (all) {
      all.checked = items.length > 0 && items.length === total;
      all.indeterminate = items.length > 0 && items.length < total;
    }
    var del = $("#gf-batch-del");
    if (del) {
      var onlyPhotos = items.length > 0 && items.every(function (x) { return x.kind === "photo"; });
      del.textContent = onlyPhotos ? "删除照片" : "删除";
    }
  }

  /* ═══ 移动到…：目标文件夹树 ═══
     比拖拽更确定：任意层级一步到位，触屏也能用；跨私密边界先确认再动。 */
  function folderById(id) {
    return (state.folders || []).find(function (f) { return f.id === id; }) || null;
  }

  function folderPrivate(id) {
    if (!id) return 0;
    var f = folderById(id);
    return f && Number(f.effectivePrivate || f.private) ? 1 : 0;
  }

  function folderTreeRows() {
    var byParent = {};
    (state.folders || []).forEach(function (f) {
      var key = f.parentId || "";
      (byParent[key] = byParent[key] || []).push(f);
    });
    Object.keys(byParent).forEach(function (k) {
      byParent[k].sort(function (a, b) {
        return (Number(a.order) - Number(b.order)) || (Number(a.ts) - Number(b.ts));
      });
    });
    var out = [];
    function walk(pid, depth) {
      (byParent[pid] || []).forEach(function (f) {
        out.push({ folder: f, depth: depth });
        walk(f.id, depth + 1);
      });
    }
    walk("", 0);
    return out;
  }

  function itemPrivate(item) {
    if (item.kind === "folder") return folderPrivate(item.id);
    return folderPrivate(state.adminParent || "");
  }

  async function performMove(items, targetId, label) {
    try {
      for (var i = 0; i < items.length; i++) {
        await adminApi("/api/admin/gallery/move", {
          method: "POST",
          body: JSON.stringify({ kind: items[i].kind, id: items[i].id, parentId: targetId || "" })
        });
      }
    } catch (e) {
      /* 批量移动可能只成功了一部分：先把列表拉回真实状态再报错 */
      try { await refreshGalleryAll(); } catch (_) {}
      throw e;
    }
    state.adminSelected = {};
    await refreshGalleryAll();
    toast("已移动到「" + label + "」");
  }

  function openMoveDialog(items) {
    items = (items || []).filter(Boolean);
    if (!items.length) return;
    var movedFolders = items.filter(function (x) { return x.kind === "folder"; });
    var plain = items.map(function (x) {
      return {
        kind: x.kind,
        id: x.id,
        name: x.kind === "folder" ? (x.name || "文件夹") : (x.title || x.originName || "照片")
      };
    });
    var curParent = state.adminParent || "";
    var chosen = null;

    var mask = document.createElement("div");
    mask.className = "gallery-confirm-mask";
    var rows = ['<button type="button" class="gallery-move-target' + (curParent ? "" : " current") +
      '" data-target=""' + (curParent ? "" : " disabled") + '><span>相册根目录</span><small>公开</small></button>'];
    folderTreeRows().forEach(function (node) {
      var f = node.folder;
      if (movedFolders.some(function (mf) { return mf.id === f.id || folderUnder(f.id, mf.id); })) return;
      var priv = Number(f.effectivePrivate || f.private) ? 1 : 0;
      rows.push('<button type="button" class="gallery-move-target' + (f.id === curParent ? " current" : "") +
        '" data-target="' + esc(f.id) + '" data-private="' + priv + '"' + (f.id === curParent ? " disabled" : "") + ">" +
        '<span style="padding-left:' + (node.depth * 14) + 'px">' + esc(f.name) + "</span>" +
        "<small>" + (priv ? "🔒 私密" : "公开") + "</small></button>");
    });

    mask.innerHTML = '<div class="gallery-confirm" role="dialog" aria-modal="true" aria-label="移动到">' +
      "<h3>移动到…</h3>" +
      "<p>选中的 " + plain.length + " 项：" +
      esc(plain.slice(0, 3).map(function (x) { return x.name; }).join("、")) +
      (plain.length > 3 ? " 等" : "") + "</p>" +
      '<div class="gallery-move-tree">' + rows.join("") + "</div>" +
      '<div class="gallery-move-new"><input type="text" maxlength="60" placeholder="或在选中位置新建文件夹并移入">' +
      '<button type="button" class="btn" data-new="1">新建并移入</button></div>' +
      '<p class="gallery-move-warn" hidden></p>' +
      '<div class="gallery-confirm-actions">' +
      '<button type="button" class="btn ghost" data-close="1">取消</button>' +
      '<button type="button" class="btn primary" data-go="1" disabled>移动到这里</button>' +
      "</div></div>";

    function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }

    function crossing() {
      if (chosen === null) return [];
      var priv = chosen ? folderPrivate(chosen) : 0;
      return plain.filter(function (it) { return itemPrivate(it) !== priv; });
    }

    function paint() {
      $$(".gallery-move-target", mask).forEach(function (b) {
        b.classList.toggle("on", chosen !== null && (b.dataset.target || "") === chosen);
      });
      var goBtn = mask.querySelector("[data-go]");
      if (goBtn) goBtn.disabled = chosen === null;
      var warn = mask.querySelector(".gallery-move-warn");
      if (!warn) return;
      var cross = crossing();
      if (!cross.length) { warn.hidden = true; warn.textContent = ""; return; }
      warn.hidden = false;
      warn.textContent = (chosen ? folderPrivate(chosen) : 0)
        ? "目标是私密文件夹（或私密文件夹里的子目录）：移动后这些内容在前台会隐藏，需要输 PIN 解锁才能看到。"
        : "目标位置是公开的：移动后这些内容（包括原本在私密文件夹里的）在前台会直接公开可见。";
    }

    async function go() {
      if (chosen === null) return;
      if (crossing().length && !(await askConfirm((chosen ? folderPrivate(chosen) : 0)
        ? "这些内容会进入私密区域，前台将隐藏。确定继续？"
        : "这些内容会变成公开可见。确定继续？", {
        title: "跨私密边界移动", ok: "继续"
      }))) return;
      var label = chosen ? ((folderById(chosen) || {}).name || "目标文件夹") : "相册根目录";
      var goBtn = mask.querySelector("[data-go]");
      if (goBtn) goBtn.disabled = true;
      try {
        await performMove(plain, chosen, label);
        close();
      } catch (err) {
        if (goBtn) goBtn.disabled = false;
        toast(err && err.message ? err.message : "移动失败", true);
      }
    }

    async function createAndMove() {
      var input = mask.querySelector(".gallery-move-new input");
      var name = (input && input.value || "").trim();
      if (!name) { toast("先填写文件夹名称", true); if (input) input.focus(); return; }
      var parent = chosen === null ? "" : chosen;
      var btn = mask.querySelector("[data-new]");
      if (btn) btn.disabled = true;
      try {
        var d = await adminApi("/api/admin/gallery/folders", {
          method: "POST",
          body: JSON.stringify({ name: name, parentId: parent })
        });
        var nf = d && d.folder;
        if (!nf) throw new Error("新建文件夹失败");
        if (plain.some(function (it) { return itemPrivate(it) !== folderPrivate(parent); }) &&
          !(await askConfirm(folderPrivate(parent)
            ? "新文件夹在私密区域内，移动后前台隐藏。确定继续？"
            : "新文件夹是公开的，这些内容会公开可见。确定继续？", {
            title: "跨私密边界移动", ok: "继续"
          }))) {
          if (btn) btn.disabled = false;
          return;
        }
        await performMove(plain, nf.id, nf.name || name);
        close();
      } catch (err) {
        if (btn) btn.disabled = false;
        toast(err && err.message ? err.message : "新建文件夹失败", true);
      }
    }

    mask.addEventListener("click", function (e) {
      var t = e.target.closest("[data-target]");
      if (t) { if (!t.disabled) { chosen = t.dataset.target || ""; paint(); } return; }
      if (e.target.closest("[data-close]")) { close(); return; }
      if (e.target.closest("[data-new]")) { createAndMove(); return; }
      if (e.target.closest("[data-go]")) { go(); return; }
      if (e.target === mask) close();
    });
    var nameInput = mask.querySelector(".gallery-move-new input");
    if (nameInput) {
      nameInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); createAndMove(); }
      });
    }
    document.body.appendChild(mask);
    paint();
  }

  /* 统一的确认框：和「删除文件夹」用的是同一套 .gallery-confirm 样式。
     原生 confirm() 在深色界面里会弹系统白框，还会卡住浏览器自动化测试，
     所以这里全部改成页面内的模态框。返回 Promise<boolean>。 */
  function askConfirm(message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var mask = document.createElement("div");
      mask.className = "gallery-confirm-mask";
      mask.innerHTML = '<div class="gallery-confirm" role="dialog" aria-modal="true">' +
        "<h3>" + esc(opts.title || "确认操作") + "</h3>" +
        "<p>" + esc(message) + "</p>" +
        '<div class="gallery-confirm-actions">' +
        '<button type="button" class="btn ghost" data-no="1">取消</button>' +
        '<button type="button" class="btn ' + (opts.danger ? "danger" : "primary") + '" data-yes="1">' +
        esc(opts.ok || "确定") + "</button>" +
        "</div></div>";
      document.body.appendChild(mask);

      function onKey(e) {
        if (e.key === "Escape" && !document.querySelector(".gallery-move-tree")) {
          e.preventDefault();
          done(false);
        }
      }
      function done(v) {
        document.removeEventListener("keydown", onKey);
        if (mask.parentNode) mask.parentNode.removeChild(mask);
        resolve(v);
      }
      document.addEventListener("keydown", onKey);
      mask.addEventListener("click", function (e) {
        if (e.target.closest("[data-yes]")) { done(true); return; }
        if (e.target.closest("[data-no]") || e.target === mask) { done(false); }
      });
    });
  }

  async function deleteSelected() {
    var items = selectedItems();
    if (!items.length) return;
    var photos = items.filter(function (x) { return x.kind === "photo"; });
    var folders = items.filter(function (x) { return x.kind === "folder"; });
    if (photos.length && !(await askConfirm("删除选中的 " + photos.length + " 张照片？此操作不可恢复。", {
      title: "删除照片", ok: "删除", danger: true
    }))) return;
    if (folders.length && !(await askConfirm("选中的 " + folders.length + " 个文件夹需要逐个选择「连同删除」或「移到上一层」，继续？", {
      title: "删除文件夹", ok: "继续"
    }))) return;
    try {
      for (var i = 0; i < photos.length; i++) {
        await adminApi("/api/admin/gallery/photos/" + photos[i].id, { method: "DELETE" });
      }
      for (var j = 0; j < folders.length; j++) {
        var fid = folders[j].id;
        var f = folderById(fid);
        if (!f) continue;
        var mode = await askDeleteMode(f);
        if (!mode) continue;
        if (folderUnder(state.adminParent, fid)) state.adminParent = f.parentId || "";
        await adminApi("/api/admin/gallery/folders/" + fid + "?mode=" + encodeURIComponent(mode), { method: "DELETE" });
      }
      state.adminSelected = {};
      await refreshGalleryAll();
      toast("已删除选中项");
    } catch (e) { toast(e.message || "删除失败", true); }
  }

  /* ═══ 后台拖拽：鼠标和触屏共用 Pointer Events ═══
     整行都能拖：拖到文件夹行中间 = 移入；拖到行上下 1/4 = 同层排序；
     拖到面包屑（含「移到上一层」）= 移到那个层级。排序/移动都写回 D1，刷新后保持。 */
  var dragState = null;
  var dropTarget = null;

  function setDragGhost(text, x, y) {
    var g = $("#gallery-drag-ghost");
    if (!g) {
      if (!text) return;
      g = document.createElement("div");
      g.id = "gallery-drag-ghost";
      document.body.appendChild(g);
    }
    if (!text) { g.hidden = true; return; }
    g.hidden = false;
    g.textContent = text;
    if (x != null) g.style.left = (x + 14) + "px";
    if (y != null) g.style.top = (y + 12) + "px";
  }

  function clearAdminDrop() {
    var list = $("#gf-list");
    if (list) list.classList.remove("is-dragging");
    $$(".gallery-admin-entry.dragging", document).forEach(function (el) { el.classList.remove("dragging"); });
    $$(".gallery-admin-entry.drop-into", document).forEach(function (el) { el.classList.remove("drop-into"); });
    $$("[data-drop-parent].drop-on", document).forEach(function (el) { el.classList.remove("drop-on"); });
    var ph = $("#gallery-admin-placeholder");
    if (ph && ph.parentNode) ph.parentNode.removeChild(ph);
    setDragGhost("");
    dropTarget = null;
  }

  /* 拖到列表上下边缘时自动滚动：先找最近的可滚动祖先 */
  function scrollHostOf(el) {
    var n = el && el.parentNode;
    while (n && n !== document.body) {
      var st = window.getComputedStyle(n);
      if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight > n.clientHeight + 4) return n;
      n = n.parentNode;
    }
    return null;
  }

  function adminDropAt(x, y) {
    var els = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    var crumb = els.map(function (el) { return el.closest && el.closest("[data-drop-parent]"); }).filter(Boolean)[0];
    if (crumb && dragState) {
      var pid = crumb.dataset.dropParent || "";
      if (pid === (state.adminParent || "")) return { type: "noop" };
      return { type: "parent", parentId: pid, label: (crumb.textContent || "").trim(), el: crumb };
    }
    var ph = els.filter(function (el) { return el.id === "gallery-admin-placeholder"; })[0];
    if (ph) {
      var prev = ph.previousElementSibling;
      if (prev && prev.matches && prev.matches(".gallery-admin-entry")) return { type: "reorder", row: prev, after: true };
      var next = ph.nextElementSibling;
      if (next && next.matches && next.matches(".gallery-admin-entry")) return { type: "reorder", row: next, after: false };
    }
    var row = els.map(function (el) { return el.closest && el.closest(".gallery-admin-entry"); }).filter(Boolean)[0];
    if (!row) return null;
    if (dragState && row.dataset.kind === dragState.kind && row.dataset.id === dragState.id) return null;
    var rect = row.getBoundingClientRect();
    var ratio = rect.height ? (y - rect.top) / rect.height : 0.5;
    if (row.dataset.kind === "folder" && ratio > 0.28 && ratio < 0.72 &&
      !(dragState && dragState.kind === "folder" && folderUnder(row.dataset.id, dragState.id))) {
      return { type: "into", folderId: row.dataset.id, name: row.dataset.name || "文件夹", el: row };
    }
    return { type: "reorder", row: row, after: ratio > 0.5 };
  }

  function paintAdminDrop(target, x, y) {
    clearAdminDrop();
    if (!target) return;
    var list = $("#gf-list");
    if (list) list.classList.add("is-dragging");
    var dragging = dragState && dragState.item;
    if (dragging) dragging.classList.add("dragging");
    if (target.type === "parent") {
      if (target.el) target.el.classList.add("drop-on");
      setDragGhost("移到「" + (target.label || "上一层") + "」", x, y);
      dropTarget = target;
      return;
    }
    if (target.type === "into") {
      if (target.el) target.el.classList.add("drop-into");
      setDragGhost("移入「" + (target.name || "文件夹") + "」", x, y);
      dropTarget = target;
      return;
    }
    if (target.type === "noop") {
      setDragGhost("已经在当前层级", x, y);
      dropTarget = target;
      return;
    }
    var row = target.row;
    if (!row) return;
    var ph = document.createElement("div");
    ph.id = "gallery-admin-placeholder";
    ph.className = "gallery-admin-placeholder";
    ph.textContent = "放到这里";
    if (target.after) row.parentNode.insertBefore(ph, row.nextSibling);
    else row.parentNode.insertBefore(ph, row);
    setDragGhost("调整到此处", x, y);
    dropTarget = target;
  }

  function onDragPointerDown(e) {
    var item = e.target.closest && e.target.closest(".gallery-admin-entry");
    if (!item) return;
    /* 按钮、复选框、链接不参与拖拽：点「移动」「删除」时不能被当成拖动 */
    if (e.target.closest("button, a, input, label, select, textarea")) return;
    if (e.button != null && e.button !== 0) return;
    dragState = {
      item: item, kind: item.dataset.kind, id: item.dataset.id,
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, handle: item
    };
    try { item.setPointerCapture(e.pointerId); } catch (_) {}
  }

  function onDragPointerMove(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    var dx = e.clientX - dragState.startX;
    var dy = e.clientY - dragState.startY;
    if (!dragState.active && Math.abs(dx) + Math.abs(dy) < 7) return;
    if (!dragState.active) {
      dragState.active = true;
      document.body.classList.add("gallery-dragging");
    }
    e.preventDefault();
    var host = scrollHostOf($("#gf-list"));
    if (host) {
      var hr = host.getBoundingClientRect();
      if (e.clientY < hr.top + 52) host.scrollTop -= 16;
      else if (e.clientY > hr.bottom - 52) host.scrollTop += 16;
    }
    var target = adminDropAt(e.clientX, e.clientY);
    paintAdminDrop(target, e.clientX, e.clientY);
    if (!target) setDragGhost("拖到文件夹上移入，拖到行间排序", e.clientX, e.clientY);
  }

  async function finishAdminDrag(e) {
    if (!dragState) return;
    var st = dragState;
    var target = dropTarget;
    var wasActive = st.active;
    clearAdminDrop();
    document.body.classList.remove("gallery-dragging");
    try { st.handle.releasePointerCapture(st.pointerId); } catch (_) {}
    dragState = null;
    if (!wasActive) return;
    if (!target) { toast("没有放到可接收的位置：拖到文件夹上可移入，拖到行间可排序", true); return; }
    if (target.type === "noop") return;

    try {
      if (target.type === "parent") {
        if ((target.parentId || "") === (state.adminParent || "")) return;
        await adminApi("/api/admin/gallery/move", {
          method: "POST",
          body: JSON.stringify({ kind: st.kind, id: st.id, parentId: target.parentId || "" })
        });
        await refreshGalleryAll();
        toast("已移到「" + (target.label || "上一层") + "」");
        return;
      }
      if (target.type === "into") {
        if (target.folderId === st.id) return;
        await adminApi("/api/admin/gallery/move", {
          method: "POST",
          body: JSON.stringify({ kind: st.kind, id: st.id, parentId: target.folderId })
        });
        await refreshGalleryAll();
        toast("已移入「" + (target.name || "文件夹") + "」");
        return;
      }
      var order = (state.adminItems || []).slice();
      var from = order.findIndex(function (x) { return x.kind === st.kind && x.id === st.id; });
      if (from < 0) return;
      var moved = order.splice(from, 1)[0];
      var at = order.findIndex(function (x) { return x.kind === target.row.dataset.kind && x.id === target.row.dataset.id; });
      if (at < 0) return;
      if (target.after) at++;
      order.splice(at, 0, moved);
      await adminApi("/api/admin/gallery/reorder", {
        method: "POST",
        body: JSON.stringify({
          parentId: state.adminParent || "",
          items: order.map(function (x) { return { kind: x.kind, id: x.id }; })
        })
      });
      await refreshGalleryAll();
    } catch (err) {
      toast(err && err.message ? err.message : "拖拽操作失败", true);
      try { await loadAdminBrowse(state.adminParent); } catch (_) {}
    }
  }

  function onDragPointerUp(e) {
    if (!dragState || (e.pointerId != null && e.pointerId !== dragState.pointerId)) return;
    finishAdminDrag(e);
  }

  function onDragPointerCancel() {
    if (!dragState) return;
    clearAdminDrop();
    document.body.classList.remove("gallery-dragging");
    dragState = null;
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

  function resetFolderEditor() {
    state.editFolderId = "";
    var btn = $("#gf-create");
    if (btn) btn.textContent = "新建文件夹";
    var name = $("#gf-name"); if (name) name.value = "";
    var priv = $("#gf-private"); if (priv) priv.checked = false;
  }

  async function createFolder() {
    var name = $("#gf-name").value.trim();
    if (!name) return toast("请填写文件夹名称", true);
    var body = {
      name: name,
      parentId: state.adminParent || "",
      categoryId: $("#gf-category").value,
      private: $("#gf-private").checked
    };
    try {
      await adminApi("/api/admin/gallery/folders", { method: "POST", body: JSON.stringify(body) });
      $("#gf-name").value = "";
      await refreshGalleryAll();
    } catch (e) { toast(e.message || "新建文件夹失败", true); }
  }

  function editFolder(id) {
    var f = state.folders.find(function (x) { return x.id === id; });
    if (!f) return;
    state.editFolderId = id;
    $("#gf-name").value = f.name;
    $("#gf-category").value = f.categoryId || "";
    $("#gf-private").checked = !!Number(f.private);
    var btn = $("#gf-create");
    btn.textContent = "保存修改";
  }

  async function saveFolderEdit(id) {
    try {
      await adminApi("/api/admin/gallery/folders/" + id, {
        method: "PUT",
        body: JSON.stringify({
          name: $("#gf-name").value.trim(),
          categoryId: $("#gf-category").value,
          private: $("#gf-private").checked
        })
      });
      resetFolderEditor();
      await refreshGalleryAll();
    } catch (e) { toast(e.message || "保存失败", true); }
  }

  function askDeleteMode(folder) {
    return new Promise(function (resolve) {
      var mask = document.createElement("div");
      mask.className = "gallery-confirm-mask";
      mask.innerHTML = '<div class="gallery-confirm" role="dialog" aria-modal="true">' +
        '<h3>删除「' + esc(folder.name) + '」</h3>' +
        '<p>里面的内容要一起删除，还是移到上一层？此操作不可恢复。</p>' +
        '<div class="gallery-confirm-actions">' +
        '<button type="button" class="btn danger" data-mode="cascade">连同内容一起删除</button>' +
        '<button type="button" class="btn" data-mode="move">内容移到上一层</button>' +
        '<button type="button" class="btn ghost" data-mode="">取消</button>' +
        "</div></div>";
      document.body.appendChild(mask);
      mask.addEventListener("click", function (e) {
        if (e.target === mask) { cleanup(""); return; }
        var btn = e.target.closest("[data-mode]");
        if (btn) cleanup(btn.dataset.mode);
      });
      function cleanup(mode) {
        if (mask.parentNode) mask.parentNode.removeChild(mask);
        resolve(mode);
      }
    });
  }

  function folderUnder(id, ancestorId) {
    if (!id || !ancestorId) return false;
    var cur = (state.folders || []).find(function (f) { return f.id === id; });
    var guard = 0;
    while (cur && guard++ < 12) {
      if (cur.id === ancestorId) return true;
      cur = cur.parentId ? (state.folders || []).find(function (f) { return f.id === cur.parentId; }) : null;
    }
    return false;
  }

  async function deleteFolder(id) {
    var f = state.folders.find(function (x) { return x.id === id; });
    if (!f) return;
    var mode = await askDeleteMode(f);
    if (!mode) return;
    if (folderUnder(state.adminParent, id)) state.adminParent = f.parentId || "";
    if (folderUnder(state.activeFolder, id)) state.activeFolder = "";
    try {
      await adminApi("/api/admin/gallery/folders/" + id + "?mode=" + encodeURIComponent(mode), { method: "DELETE" });
      await refreshGalleryAll();
    } catch (e) { toast(e.message || "删除失败", true); }
  }

  async function deletePhoto(id) {
    if (!(await askConfirm("确定删除这张照片吗？此操作不可恢复。", { title: "删除照片", ok: "删除", danger: true }))) return;
    try {
      await adminApi("/api/admin/gallery/photos/" + id, { method: "DELETE" });
      await refreshGalleryAll();
    } catch (e) { toast(e.message || "删除照片失败", true); }
  }

  async function createCategory() {
    var name = $("#gc-name").value.trim();
    if (!name) return toast("请填写分类名称", true);
    await adminApi("/api/admin/gallery/categories", { method: "POST", body: JSON.stringify({ name: name }) });
    $("#gc-name").value = "";
    await Promise.all([loadCategories(), loadAdminCategories()]);
  }

  async function deleteCategory(id) {
    if (!(await askConfirm("删除分类后，相关照片和文件夹会变为未分类。", { title: "删除分类", ok: "删除", danger: true }))) return;
    await adminApi("/api/admin/gallery/categories/" + id, { method: "DELETE" });
    await Promise.all([loadCategories(), loadAdminCategories(), loadAdminFolders()]);
  }

  function openUpload(folderId) {
    state.uploadFolder = folderId || "";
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
  var MAX_BATCH_BYTES = 48 * 1024 * 1024;

  function looksLikeImageFile(file) {
    if (!file) return false;
    if (/^image\//i.test(file.type || "")) return true;
    /* 部分手机/聊天软件转存的文件 MIME 为空，按扩展名兜底，避免 GIF/WebP 被直接过滤掉 */
    return /\.(gif|png|jpe?g|webp|avif|bmp|svg)$/i.test(file.name || "");
  }

  function readFileHead(file) {
    try {
      if (!file || typeof file.slice !== "function") return Promise.resolve(new Uint8Array(0));
      var blob = file.slice(0, 262144);
      if (typeof blob.arrayBuffer === "function") {
        return blob.arrayBuffer().then(function (b) { return new Uint8Array(b); }).catch(function () { return new Uint8Array(0); });
      }
    } catch (e) {}
    return Promise.resolve(new Uint8Array(0));
  }

  function bufferHasAnimatedSignature(u8) {
    if (!u8 || u8.length < 12) return false;
    var ascii = function (a, start, len) {
      var s = "";
      for (var i = start; i < start + len && i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return s;
    };
    if (ascii(u8, 0, 3) === "GIF") return true;
    /* APNG：acTL 必须在 IDAT 之前出现 */
    if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
      var p = 8;
      while (p + 12 <= u8.length) {
        var len = ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
        var type = ascii(u8, p + 4, 4);
        if (type === "acTL") return true;
        if (type === "IDAT" || type === "IEND") return false;
        p += 12 + len;
      }
      return false;
    }
    /* 动态 WebP：RIFF WEBP，VP8X 的动画标志位（0x02）或 ANIM 块 */
    if (ascii(u8, 0, 4) === "RIFF" && ascii(u8, 8, 4) === "WEBP") {
      var off = 12;
      while (off + 8 <= u8.length) {
        var ctype = ascii(u8, off, 4);
        var clen = (u8[off + 4] | (u8[off + 5] << 8) | (u8[off + 6] << 16) | (u8[off + 7] << 24)) >>> 0;
        if (ctype === "ANIM") return true;
        if (ctype === "VP8X" && off + 8 < u8.length && (u8[off + 8] & 0x02)) return true;
        off += 8 + clen + (clen & 1);
      }
    }
    return false;
  }

  async function isAnimatedImage(file) {
    var type = String(file && file.type || "").toLowerCase();
    var name = String(file && file.name || "");
    if (type === "image/gif" || /\.gif$/i.test(name)) return true;
    var u8 = await readFileHead(file);
    return bufferHasAnimatedSignature(u8);
  }

  function addFiles(fileList) {
    var files = Array.from(fileList || []).filter(looksLikeImageFile);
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
    if (tooBig) toast("单次上传总大小上限 48MB，超出的 " + tooBig + " 张先没加进来，可以分批上传", true);
  }

  async function compressIfNeeded(file) {
    /* 动图（GIF / APNG / 动态 WebP）经过 canvas 只会剩第一帧，必须原样上传保留全部帧；
       除 MIME/扩展名外再按文件头魔数判断，兼容被转存成 .jpg 或 MIME 丢失的动图。 */
    if (file.size <= 2 * 1024 * 1024 || !("createImageBitmap" in window)) return file;
    if (await isAnimatedImage(file)) return file;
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
      var form = new FormData();
      var total = state.pendingFiles.length;
      for (var i = 0; i < total; i++) {
        setUploadProgress(0, "压缩 " + (i + 1) + "/" + total);
        var compressed = await compressIfNeeded(state.pendingFiles[i].file);
        form.append("file", compressed);
      }
      setUploadProgress(0, "上传中…");
      form.set("folderId", state.uploadFolder || "");
      form.set("categoryId", $("#gphoto-category").value || "");
      form.set("title", $("#gphoto-title").value || "");
      var token = "";
      try { token = localStorage.getItem("zfsn_admin_token") || ""; } catch (e) {}
      /* 上传也走主站直连：8443 镜像经 IIS ARR 代理上传大 GIF 很容易被拖到超时。
         主站 Worker 的 CORS 已放行 8443 源与 X-Admin-Token 头。 */
      var base = mediaBase() || (window.ZFSN && window.ZFSN.getBase ? window.ZFSN.getBase() : "");
      var d = await uploadWithProgress(base + "/api/admin/gallery/photos", form, token, function (ratio) {
        setUploadProgress(ratio * 100, Math.round(ratio * 100) + "%");
      });
      state.pendingFiles.forEach(function (f) { if (f.url) URL.revokeObjectURL(f.url); });
      state.pendingFiles = [];
      renderPendingFiles();
      setUploadProgress(100, "完成", true);
      window.setTimeout(function () { setUploadProgress(null); }, 1600);
      msg.textContent = "已上传 " + ((d.photos || []).length) + " 张" +
        (state.uploadFolder ? "" : "到相册根目录");
      await refreshGalleryAll();
      renderUploadFolders();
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
    var close = $("#gallery-close");
    var adminOpener = null;
    var adminKeyHandler = null;

    function closeAdminModal() {
      if (!modal) return;
      modal.hidden = true;
      if (adminKeyHandler) {
        document.removeEventListener("keydown", adminKeyHandler);
        adminKeyHandler = null;
      }
      if (adminOpener && typeof adminOpener.focus === "function") {
        try { adminOpener.focus(); } catch (_) {}
      }
      adminOpener = null;
    }

    if (open) open.addEventListener("click", async function () {
      if (!state.admin) { location.href = "/admin/"; return; }
      adminOpener = document.activeElement;
      modal.hidden = false;
      state.adminParent = state.activeFolder || "";
      state.uploadFolder = "";
      resetFolderEditor();
      switchAdminTab("folders");

      /* 焦点陷阱：Tab/Shift+Tab 限制在弹窗内；ESC 关闭并把焦点归还触发按钮。
         删除二选一确认框打开时优先让它接管，ESC 不关主弹窗。 */
      adminKeyHandler = function (e) {
        if (modal.hidden) return;
        if (document.querySelector(".gallery-confirm-mask")) return;
        if (e.key === "Escape") { e.preventDefault(); closeAdminModal(); return; }
        if (e.key !== "Tab") return;
        var focusables = modal.querySelectorAll(FOCUSABLE);
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      document.addEventListener("keydown", adminKeyHandler);

      /* 焦点移入：优先关闭按钮，否则弹窗内第一个可聚焦控件 */
      var target = close || modal.querySelector(FOCUSABLE);
      if (target) target.focus();

      await Promise.all([loadCategories(), loadFolders(true), loadAdminCategories()]);
      loadAdminBrowse(state.adminParent).catch(function (e) { toast(e.message || "管理列表加载失败", true); });
    });
    if (close) close.addEventListener("click", closeAdminModal);
    if (modal) modal.addEventListener("click", function (e) { if (e.target === modal) closeAdminModal(); });

    $$(".gallery-admin-tabs button").forEach(function (btn) {
      btn.addEventListener("click", function () { switchAdminTab(btn.dataset.gtab); });
    });
    var adminList = $("#gf-list");
    if (adminList) adminList.addEventListener("pointerdown", onDragPointerDown);
    document.addEventListener("pointermove", onDragPointerMove, { passive: false });
    document.addEventListener("pointerup", onDragPointerUp);
    document.addEventListener("pointercancel", onDragPointerCancel);
    $("#gf-create").addEventListener("click", function () {
      if (state.editFolderId) saveFolderEdit(state.editFolderId);
      else createFolder();
    });
    $("#gc-create").addEventListener("click", createCategory);
    var batchAll = $("#gf-batch-all");
    if (batchAll) batchAll.addEventListener("change", function () { setAllSelected(batchAll.checked); });
    var batchMove = $("#gf-batch-move");
    if (batchMove) batchMove.addEventListener("click", function () { openMoveDialog(selectedItems()); });
    var batchDel = $("#gf-batch-del");
    if (batchDel) batchDel.addEventListener("click", deleteSelected);
    var batchClear = $("#gf-batch-clear");
    if (batchClear) batchClear.addEventListener("click", function () { state.adminSelected = {}; renderAdminEntries(); });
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

    /* 工具条的搜索与排序都只在前端重排，不重新请求 */
    var search = $("#gallery-search");
    if (search) {
      var timer = 0;
      search.addEventListener("input", function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          state.search = search.value || "";
          renderBrowse();
        }, 120);
      });
    }
    var sort = $("#gallery-sort");
    if (sort) sort.addEventListener("change", function () {
      state.sort = sort.value || "default";
      renderBrowse();
    });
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
    var emptyBox = $("#gallery-empty");
    if (emptyBox) {
      emptyBox.setAttribute("role", "status");
      emptyBox.setAttribute("aria-live", "polite");
    }
    initSizeSwitch();
    bindEvents();
    /* 刷新后先恢复上次所在的相册层级与本地缓存，再后台回源刷新，避免每次刷新都回到根目录重等接口。 */
    var nav = readNav();
    state.activeFolder = nav.folder;
    state.activeCategory = nav.category;
    var cachedCats = pubCacheGet("categories");
    if (cachedCats) applyCategoriesData(cachedCats);
    var privCtx = !!vaultTicket();
    var cachedFolders = privCtx ? privCacheGet("folders") : pubCacheGet("folders");
    if (cachedFolders) applyFoldersData(cachedFolders);
    var cachedBrowse = privCtx
      ? privCacheGet(browseCacheKey(state.activeFolder, state.activeCategory))
      : pubCacheGet(browseCacheKey(state.activeFolder, state.activeCategory));
    if (cachedBrowse) {
      applyBrowseData(cachedBrowse, state.activeFolder, state.activeCategory);
    } else {
      state.loading = true;
      renderBrowse();
    }
    /* 切回相册页时重拉一次文件夹：可能在作品页刚输过 PIN，
       或者管理员刚在后台新建了相册，别让页面停在旧状态。 */
    document.addEventListener("zfsn:page", function (e) {
      if (!e || !e.detail || e.detail.page !== "gallery") return;
      loadFolders().then(function () {
        return loadBrowse(state.activeFolder, state.activeCategory);
      }).catch(function () {});
    });
    /* 管理员校验独立跑，不阻塞相册首屏；状态变化后再补一次渲染显示「管理相册」入口 */
    var wasAdmin = state.admin;
    refreshAdminState().then(function () {
      if (state.admin !== wasAdmin) renderBrowse();
    }).catch(function () {});
    try {
      await loadCategories();
      await loadFolders();
      await loadBrowse(state.activeFolder, state.activeCategory);
    } catch (e) {
      /* 记住的层级可能已被删除，或私密票失效：回到根目录兜底 */
      if (state.activeFolder || state.activeCategory) {
        state.activeFolder = "";
        state.activeCategory = "";
        saveNav();
        try {
          await loadBrowse("", "");
          return;
        } catch (e2) { e = e2; }
      }
      state.loading = false;
      if (!(state.items || []).length && !(state.photos || []).length) {
        state.loadError = (e && e.message) || "相册加载失败";
        renderBrowse();
      }
    }
  }

  /* 惰性初始化：只在用户真正进入相册页时才 init()。
   * 首屏（首页）不触发，省掉 3 次 API 请求和 DOM 操作，
   * 大幅减少首屏 TBT。 */
  var _inited = false;
  function lazyInit() {
    if (_inited) return;
    _inited = true;
    init();
  }

  /* 如果页面打开时 hash 就是 #gallery，立刻初始化；否则等切页事件 */
  var _hash = (location.hash || "").replace(/^#/, "");
  if (_hash === "gallery") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", lazyInit);
    } else {
      lazyInit();
    }
  }

  document.addEventListener("zfsn:page", function (e) {
    if (e && e.detail && e.detail.page === "gallery") lazyInit();
  });
})();
