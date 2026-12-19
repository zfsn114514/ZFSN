/* Safe, shared appearance settings. The classic layout is always the fallback.
 *
 * 主题 CSS 按需加载：index.html 不再静态预载四个主题包，而是在确定最终主题后
 * 由本模块动态注入对应 <link>。加载 Promise 按主题缓存，避免重复请求；
 * 每次切换都带有序号，快速连点时只有最后一次选择能落地，旧请求被忽略。 */
(function () {
  'use strict';
  var isPreview = new URLSearchParams(location.search).get('appearance-preview') === '1';
  var isAdminConsole = /^\/admin(?:\/|$)/.test(location.pathname);
  var themes = ['classic','cyberpunk','nightcity','deepdive','eldenring','blockcraft','galaxy','sakura'];

  /* 8443 镜像的 /media 走 IIS ARR 反代，大 GIF 会卡几十秒；
     app.js 会暴露主站媒体基地址，这里统一优先使用它。 */
  function mediaBase() {
    if (window.ZFSN && typeof window.ZFSN.getMediaBase === 'function') return window.ZFSN.getMediaBase() || '';
    if (window.ZFSN && typeof window.ZFSN.getBase === 'function') return window.ZFSN.getBase() || '';
    return '';
  }

  // 主题包：classic 由 app.css 兜底，无需额外加载；其余各对应一份独立 CSS。
  // blockcraft（方块世界）拆成令牌 + 组件两份，按顺序并行加载。
  // 哈希清单由 hash_assets.py 写入 <meta name="theme-assets">，保持 immutable 长缓存；
  // 探测不到清单时回退无哈希源文件（本地/测试环境）。
  var themeStylesheets = {
    cyberpunk: '/assets/css/cyberpunk.css',
    nightcity: '/assets/css/nightcity.css',
    deepdive: '/assets/css/deepdive.css',
    eldenring: '/assets/css/eldenring.css',
    blockcraft: ['/assets/css/block/tokens.css', '/assets/css/block/components.css', '/assets/css/block/world.css'],
    // 樱花甜心复用方块骨架，sakura.css 必须最后加载才能覆盖材质
    sakura: ['/assets/css/block/tokens.css', '/assets/css/block/components.css', '/assets/css/block/world.css', '/assets/css/sakura.css'],
    galaxy: '/assets/css/galaxy.css'
  };

  var hashPattern = /^(.*\/)([^/]+)\.([0-9a-f]{8})\.([^.]+)$/;
  var assetMap = null;
  function readAssetMap() {
    if (assetMap !== null) return assetMap;
    assetMap = {};
    var meta = document.querySelector('meta[name="theme-assets"]');
    if (meta && meta.content) {
      try { assetMap = JSON.parse(meta.content) || {}; } catch (_) { assetMap = {}; }
    }
    return assetMap;
  }
  function resolveHref(href) {
    var dir = href.slice(0, href.lastIndexOf('/') + 1);
    var dot = href.lastIndexOf('.');
    if (dot < 0) return href;
    var stem = href.slice(dir.length, dot);
    var ext = href.slice(dot + 1);
    var hashed = readAssetMap()[stem + '.' + ext];
    if (hashed) return dir + hashed;
    // 兜底：从 head 已加载的同名哈希样式表取哈希（本地或清单缺失时）。
    var links = document.head ? document.head.querySelectorAll('link[rel="stylesheet"]') : [];
    for (var i = 0; i < links.length; i++) {
      var m = hashPattern.exec(links[i].href || '');
      if (m && m[2] === stem && m[4] === ext) return m[1] + m[2] + '.' + m[3] + '.' + m[4];
    }
    return href;
  }

  function themeDefaults(theme) {
    if (theme === 'galaxy') return { theme: theme, accent: '#8b7cff', background: '#05060f', motion: true };
    if (theme === 'sakura') return { theme: theme, accent: '#e8749f', background: '#fff7fa', motion: true };
    if (theme === 'blockcraft') return { theme: theme, accent: '#5fa93a', background: '#121216', motion: true };
    if (theme === 'eldenring') return { theme: theme, accent: '#d8b46a', background: '#0a0805', motion: true };
    if (theme === 'deepdive') return { theme: theme, accent: '#ff6a63', background: '#100b10', motion: true };
    if (theme === 'nightcity') return { theme: theme, accent: '#ff4d5c', background: '#070d16', motion: true };
    return theme === 'cyberpunk'
      ? { theme: 'cyberpunk', accent: '#f3e600', background: '#080c12', motion: true }
      : { theme: 'classic', accent: '#22d3ee', background: '#0a0f14', motion: true };
  }
  function defaults(theme) { return normalize(themeDefaults(theme)); }
  function normalize(value) {
    var result = themeDefaults(value && value.theme);
    if (value && /^#[0-9a-f]{6}$/i.test(value.accent || '')) result.accent = value.accent;
    if (value && /^#[0-9a-f]{6}$/i.test(value.background || '')) result.background = value.background;
    if (value && typeof value.motion === 'boolean') result.motion = value.motion;
    /* classic 已改造为青色赛博科技风：把历史遗留的「红黑」默认值平滑迁移为
       新配色（仅命中旧默认，用户自定义的其他颜色不受影响），
       避免数据库里旧 appearance 配置把整站又拉回红色。 */
    if (result.theme === 'classic') {
      if ((result.accent || '').toLowerCase() === '#ff2d4a') result.accent = '#22d3ee';
      if ((result.background || '').toLowerCase() === '#07070b') result.background = '#0a0f14';
    }
    if(window.ZFSNSiteSettings) Object.assign(result, window.ZFSNSiteSettings.normalizeSite(value || {}));
    return result;
  }

  /* ── 主题样式表按需加载 ──────────────────────────────────────────────
   * 每个主题包只加载一次，之后常驻 <head>，用 media 开关控制生效：
   *   media="all"      → 当前主题，样式生效
   *   media="not all"  → 已加载但不参与渲染
   * 这样切换主题不需要"删旧 link / 插新 link"，不会出现样式被删除后
   * 回落到默认主题的闪烁，也不会重复请求同一份 CSS。 */
  var cssCache = {};    // theme → 已加载的 link
  var activeLink = null;

  function setActiveThemeLink(theme) {
    document.head.querySelectorAll('link[data-zfs-theme]').forEach(function(link){
      link.media = link.dataset.zfsTheme === theme ? 'all' : 'not all';
    });
    /* 缓存值可能是单个 link（旧主题）或 link 数组（方块世界） */
    activeLink = cssCache[theme] ? (Array.isArray(cssCache[theme]) ? cssCache[theme][0] : cssCache[theme]) : null;
  }

  function attachThemeLink(theme, href) {
    return new Promise(function (resolve, reject) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.dataset.zfsTheme = theme;
      link.media = 'not all';     // 加载期间不参与渲染，避免未选中主题抢样式
      link.href = href;
      link.addEventListener('load', function () { resolve(link); }, { once: true });
      link.addEventListener('error', function () { reject(new Error('theme css failed: ' + href)); }, { once: true });
      document.head.appendChild(link);
    });
  }

  function loadThemeCss(theme) {
    var raw = themeStylesheets[theme];
    if (!raw) return Promise.resolve(null); // classic：基础主题，无需加载
    if (cssCache[theme]) return Promise.resolve(cssCache[theme]);
    /* 一个主题可以对应多份样式（方块世界 = 令牌 + 组件）。
       并行加载，全部到齐才算这个主题"可用"，避免只到一半就切过去闪样式。 */
    var hrefs = (Array.isArray(raw) ? raw : [raw]).map(resolveHref);
    var created = [];
    return Promise.all(hrefs.map(function (href) {
      return attachThemeLink(theme, href).then(function (link) { created.push(link); return link; });
    })).then(function (links) {
      cssCache[theme] = links;
      return links;
    }).catch(function (err) {
      /* 失败时清掉半成品，否则下次重试会重复插入 link */
      created.forEach(function (link) { if (link.parentNode) link.parentNode.removeChild(link); });
      delete cssCache[theme];
      throw err;
    });
  }

  function syncBrand(){
    var theme = document.documentElement.dataset.theme || 'classic';
    var loaded = ['nightcity','deepdive','eldenring'].indexOf(theme) === -1 || !!activeLink;
    document.querySelectorAll('.deepdive-logo').forEach(function(logo){logo.hidden = !loaded || theme !== 'deepdive';});
    document.querySelectorAll('.nightcity-logo').forEach(function(logo){logo.hidden = !loaded || theme !== 'nightcity';});
    document.querySelectorAll('.eldenring-logo').forEach(function(logo){logo.hidden = !loaded || theme !== 'eldenring';});
    document.querySelectorAll('.name-text').forEach(function(label){label.hidden = loaded && (theme === 'deepdive' || theme === 'nightcity' || theme === 'eldenring');});
  }
  document.addEventListener('DOMContentLoaded',syncBrand);

  /* ═══ 首页动态背景（视频 / GIF）════════════════════════════════════
   * 只在 data-page="home" 的首页铺一层固定背景，其它页面完全不创建节点。
   * 视频静音 + 循环 + 内联播放（iOS 必须 playsinline 才不弹全屏）；
   * 透明度/模糊用 CSS 变量下发，改数值不需要重建元素。
   * 节能：标签页隐藏或系统开启「减少动态效果」时暂停。 */
  var bgVideo = null, bgVideoSrc = '', bgVideoKind = '';
  var bgImage = null, bgImageSrc = '';
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  /* ═══ 背景图层（按主题 / 通用背景图）═════════════════════════════════
   * 以前背景图挂在 body::before 上，但各主题的 body::before 各自带格子、
   * 星云、城市图等装饰；一旦主题规则和站点规则打架，图上就"什么都看不到"。
   * 现在改成独立的 .site-bg-image 固定层，和动态背景一样由 JS 管理，
   * 主题 CSS 再怎么写都遮不住它，也省得每个主题各写一套覆盖规则。 */
  function removeBgImage(){
    if (bgImage && bgImage.parentNode) bgImage.parentNode.removeChild(bgImage);
    bgImage = null; bgImageSrc = '';
  }
  function applyBackgroundImage(src, scrim, brightness){
    var root = document.documentElement;
    var url = String(src || '').trim();
    if (!url) { removeBgImage(); root.dataset.customBackground = 'off'; return; }
    root.dataset.customBackground = 'on';
    root.style.setProperty('--site-bg-scrim-strong', (Math.max(0, Math.min(100, scrim)) / 100).toFixed(2));
    root.style.setProperty('--site-bg-scrim-soft', (Math.max(0, Math.min(100, scrim)) * 0.45 / 100).toFixed(2));
    var bright = typeof brightness === 'number' && isFinite(brightness) ? brightness : 100;
    root.style.setProperty('--site-bg-brightness', (Math.max(20, Math.min(180, bright)) / 100).toFixed(2));
    if (!bgImage) {
      bgImage = document.createElement('div');
      bgImage.className = 'site-bg-image';
      bgImage.setAttribute('aria-hidden', 'true');
      /* 图片单独一层：亮度 filter 只作用在照片上，不会顺带把压暗遮罩提亮 */
      var photo = document.createElement('span');
      photo.className = 'site-bg-image-photo';
      bgImage.appendChild(photo);
      var scrimEl = document.createElement('span');
      scrimEl.className = 'site-bg-image-scrim';
      bgImage.appendChild(scrimEl);
      document.body.insertBefore(bgImage, document.body.firstChild);
    }
    if (bgImageSrc !== url) {
      bgImageSrc = url;
      var layer = bgImage.querySelector('.site-bg-image-photo') || bgImage;
      layer.style.backgroundImage = 'url("' + url.replace(/"/g, '%22') + '")';
    }
  }

  function removeBgVideo(){
    if (bgVideo && bgVideo.parentNode) bgVideo.parentNode.removeChild(bgVideo);
    bgVideo = null; bgVideoSrc = ''; bgVideoKind = '';
  }
  function syncBgVideoPlayback(){
    if (!bgVideo) return;
    var media = bgVideo.firstElementChild;
    if (!media || media.tagName !== 'VIDEO') return;
    var paused = document.hidden || document.documentElement.dataset.motion === 'off' || (reduceMotion && reduceMotion.matches);
    if (paused) { try { media.pause(); } catch (_) {} }
    else { var p = media.play(); if (p && p.catch) p.catch(function () {}); }
  }
  function applyBackgroundVideo(raw, settings){
    var scope = (settings && settings.scope) || 'home';
    var isHome = document.body && document.body.dataset.page === 'home';
    var src = String(raw || '').trim();
    var root = document.documentElement;
    if ((scope === 'home' && !isHome) || !src) {
      removeBgVideo();
      root.dataset.customVideo = 'off';
      return;
    }
    root.dataset.customVideo = 'on';
    var opacity = settings && settings.videoOpacity != null ? settings.videoOpacity : 45;
    var blur = settings && settings.videoBlur != null ? settings.videoBlur : 0;
    var bright = settings && settings.brightness != null ? settings.brightness : 100;
    root.style.setProperty('--site-video-opacity', (Math.max(0, Math.min(100, opacity)) / 100).toFixed(2));
    root.style.setProperty('--site-video-blur', Math.max(0, Math.min(24, blur)) + 'px');
    root.style.setProperty('--site-video-brightness', (Math.max(20, Math.min(180, bright)) / 100).toFixed(2));

    var kind = /\.gif(?:[?#].*)?$/i.test(src) ? 'img' : 'video';
    if (bgVideo && bgVideoKind !== kind) removeBgVideo();
    if (!bgVideo) {
      bgVideo = document.createElement('div');
      bgVideo.className = 'site-bg-video';
      bgVideo.setAttribute('aria-hidden', 'true');
      var media;
      if (kind === 'img') {
        media = document.createElement('img');
        media.alt = '';
        media.decoding = 'async';
      } else {
        media = document.createElement('video');
        media.autoplay = true;
        media.loop = true;
        media.muted = true;
        media.defaultMuted = true;
        media.playsInline = true;
        media.setAttribute('muted', '');
        media.setAttribute('playsinline', '');
        media.setAttribute('webkit-playsinline', '');
        media.preload = 'auto';
      }
      bgVideo.appendChild(media);
      var scrim = document.createElement('span');
      scrim.className = 'site-bg-video-scrim';
      bgVideo.appendChild(scrim);
      /* 插在 body 第一个子节点：与 #bg 画布同为 z-index:0，靠文档顺序压在画布下面 */
      document.body.insertBefore(bgVideo, document.body.firstChild);
      bgVideoKind = kind;
    }
    if (bgVideoSrc !== src) {
      bgVideoSrc = src;
      var el = bgVideo.firstElementChild;
      el.src = src;
      if (el.tagName === 'VIDEO') { try { el.load(); } catch (_) {} }
    }
    syncBgVideoPlayback();
  }
  document.addEventListener('visibilitychange', syncBgVideoPlayback);
  if (reduceMotion && reduceMotion.addEventListener) reduceMotion.addEventListener('change', syncBgVideoPlayback);

  function applyBody(settings) {
    var root = document.documentElement;
    /* 按主题背景：每套主题可以有自己的底色 / 背景图 / 动态背景。
     * 任一项留空就回落到「站点通用」的那份设置，所以老配置行为不变。 */
    var perTheme = (settings.themeBackgrounds && settings.themeBackgrounds[settings.theme]) || {};
    var accentColor = perTheme.color || settings.background;
    var avatarImgs = document.querySelectorAll('.avatar-stage .face.front img');
    avatarImgs.forEach(function(img){
      var src = String(settings.siteAvatar || '').trim();
      if (src) {
        img.src = src;
        img.alt = 'ZFSN avatar';
      } else if (img.dataset.defaultSrc) {
        img.src = img.dataset.defaultSrc;
      }
    });
    root.dataset.theme = settings.theme;
    root.dataset.motion = settings.motion ? 'on' : 'off';
    root.style.setProperty('--bg', accentColor);
    root.style.setProperty('--c1', settings.accent);
    root.style.setProperty('--signal', settings.accent);
    if (settings.theme === 'classic') root.style.setProperty('--red', settings.accent);
    else root.style.removeProperty('--red');
    root.style.setProperty('--site-logo-size', settings.logoSize + 'px');
    root.style.setProperty('--site-avatar-size', settings.avatarSize + 'px');
    var backgroundImage = perTheme.image || settings.backgroundImage;
    if (/^\/?(?:api\/)?media\//.test(backgroundImage) && window.ZFSN) backgroundImage = (mediaBase() || '') + '/' + backgroundImage.replace(/^\/+/, '');
    /* 兼容老主题里对 --site-background-image 的引用，但真正的图层由 JS 管理 */
    root.style.setProperty('--site-background-image', backgroundImage ? 'url("' + backgroundImage + '")' : 'none');
    var perVideo = String(perTheme.video || '').trim();
    /* 遮罩 / 亮度跟着各自的图层走：主题有自己那张图才用主题的数值，
       否则回落到通用默认；动态背景单独判断，避免主题只配了图时把通用视频的亮度卡死。 */
    var scrim = perTheme.image && typeof perTheme.scrim === 'number' ? perTheme.scrim
      : (typeof settings.backgroundScrim === 'number' ? settings.backgroundScrim : 78);
    var brightness = perTheme.image && typeof perTheme.brightness === 'number' ? perTheme.brightness
      : (typeof settings.backgroundBrightness === 'number' ? settings.backgroundBrightness : 100);
    applyBackgroundImage(backgroundImage, scrim, brightness);
    var siteAvatar = settings.siteAvatar;
    if (/^\/?(?:api\/)?media\//.test(siteAvatar) && window.ZFSN) siteAvatar = (mediaBase() || '') + '/' + siteAvatar.replace(/^\/+/, '');
    root.dataset.siteAvatar = siteAvatar ? 'on' : 'off';
    var backgroundVideo = perVideo || String(settings.backgroundVideo || '').trim();
    if (/^\/?(?:api\/)?media\//.test(backgroundVideo) && window.ZFSN) backgroundVideo = (mediaBase() || '') + '/' + backgroundVideo.replace(/^\/+/, '');
    applyBackgroundVideo(backgroundVideo, {
      videoOpacity: perVideo ? perTheme.opacity : settings.videoOpacity,
      videoBlur: perVideo ? perTheme.blur : settings.videoBlur,
      brightness: perVideo && typeof perTheme.brightness === 'number' ? perTheme.brightness
        : (typeof settings.backgroundBrightness === 'number' ? settings.backgroundBrightness : 100),
      scope: perVideo ? perTheme.scope : (settings.backgroundScope === 'all' ? 'all' : 'home')
    });
    root.dataset.danmaku = settings.danmaku ? 'on' : 'off';
    // PWA：手机状态栏/标题栏颜色跟随主题底色
    var themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) themeColorMeta.setAttribute('content', accentColor);
    document.querySelectorAll('.nav button[data-go] > span, .game-main-menu a[data-go] > span').forEach(function(label){
      var key = label.parentElement.dataset.go;
      if (settings.menu && settings.menu[key]) label.textContent = settings.menu[key];
    });
    /* 首页身份舱的两段小标签（打字机文案由 app.js 读取 settings.hero.taglines） */
    var eyebrow = document.querySelector('.profile-eyebrow');
    var hero = settings.hero || {};
    if (eyebrow) {
      var kicker = String(hero.kicker == null ? '01 / IDENTITY' : hero.kicker).trim();
      var kickerSub = String(hero.kickerSub == null ? '个人终端' : hero.kickerSub).trim();
      eyebrow.textContent = '';
      if (kicker) {
        var tag = document.createElement('span');
        tag.textContent = kicker;
        eyebrow.appendChild(tag);
      }
      if (kickerSub) eyebrow.appendChild(document.createTextNode((kicker ? ' ' : '') + kickerSub));
      eyebrow.hidden = !kicker && !kickerSub;
    }
    syncBrand();
    /* 供首页「接入节点」等延后加载的模块直接读取当前配置（它们可能在事件之后才就绪） */
    window.__zfsnAppearance = settings;
    document.dispatchEvent(new CustomEvent('zfsn:appearance', { detail: settings }));
  }

  function sameSettings(a, b) {
    return a && b && a.theme === b.theme && a.accent === b.accent &&
      a.background === b.background && a.motion === b.motion &&
      a.logoSize === b.logoSize && a.avatarSize === b.avatarSize &&
      a.backgroundImage === b.backgroundImage && a.siteAvatar === b.siteAvatar && a.danmaku === b.danmaku &&
      a.backgroundVideo === b.backgroundVideo && a.videoOpacity === b.videoOpacity && a.videoBlur === b.videoBlur &&
      a.backgroundScrim === b.backgroundScrim && a.backgroundScope === b.backgroundScope && a.backgroundBrightness === b.backgroundBrightness &&
      JSON.stringify(a.themeBackgrounds) === JSON.stringify(b.themeBackgrounds) &&
      JSON.stringify(a.typing) === JSON.stringify(b.typing) &&
      JSON.stringify(a.nodes) === JSON.stringify(b.nodes) &&
      JSON.stringify(a.menu) === JSON.stringify(b.menu);
  }

  /* 序号竞态：一次切换一个序号，异步 CSS 回来时若序号已过期则丢弃，保证最后一次选择生效。 */
  var requestSeq = 0;
  var currentSettings = null; // 已落地的设置，避免相同配置重复执行 apply

  function apply(value) {
    var settings = normalize(value);
    /* 预览/保存消息必须落地；sameSettings 只跳过真正相同的配置。 */
    if (currentSettings && sameSettings(currentSettings, settings)) return Promise.resolve();

    var seq = ++requestSeq;
    var theme = settings.theme;

    /* 已加载过的主题（含 classic）同步生效，不等网络。 */
    if (theme === 'classic' || cssCache[theme]) {
      currentSettings = settings;
      setActiveThemeLink(theme);
      applyBody(settings);
      return Promise.resolve();
    }

    return loadThemeCss(theme).then(function () {
      if (seq !== requestSeq) return; // 有更新的切换，丢弃本次结果
      currentSettings = settings;
      setActiveThemeLink(theme);
      applyBody(settings);
    }).catch(function () {
      if (seq !== requestSeq) return;
      // 加载失败：保留当前主题，不破坏页面；尚无有效主题时回退 classic 兜底。
      if (!currentSettings) {
        currentSettings = themeDefaults('classic');
        applyBody(currentSettings);
      }
    });
  }

  var preferenceKey = 'zfsn_visitor_theme_v1';
  var siteCacheKey = 'zfsn_site_appearance_v1';
  var preferred = null;
  var siteLoaded = false;
  var siteCacheLoaded = false;
  try { preferred = localStorage.getItem(preferenceKey); } catch (_) {}
  if (!themes.includes(preferred)) preferred = null;
  var site = defaults('classic');
  /* 2026-12-06：首屏先用上次的站点外观兜底。
   * 以前必须等 /api/appearance 返回（冷启动约 1s）才 apply，
   * 访客会先看到 classic 红黑、再整页闪成赛博朋克，CLS 0.24。
   * 缓存只用于「跟随站点默认」的访客；手动选过主题的人本来就会
   * 在下面的 preferred 分支里立即生效。 */
  if (!isPreview) {
    try {
      var cachedSite = JSON.parse(localStorage.getItem(siteCacheKey) || 'null');
      if (cachedSite && typeof cachedSite === 'object') {
        site = normalize(cachedSite);
        siteCacheLoaded = true;
      }
    } catch (_) {}
  }
  function effective(){
    if (!preferred || isPreview) return site;
    var palette = themeDefaults(preferred);
    return Object.assign({}, site, {theme:palette.theme, accent:palette.accent, background:palette.background});
  }
  function setSite(value){
    siteLoaded = true;
    site = normalize(value);
    if (!isPreview) {
      try { localStorage.setItem(siteCacheKey, JSON.stringify(site)); } catch (_) {}
    }
    /* 站点设置更新只刷新“跟随默认”的访客；已经手动选了主题的人不能被回弹。
     * 旧逻辑这里直接 apply(effective())，而 chooseTheme 后异步返回的 /api/appearance
     * 会再触发一次 setSite，把刚闪出来的手动主题覆盖回站点默认主题。 */
    if (!preferred) {
      currentSettings = null;
      apply(effective());
      return;
    }
    /* 手动主题已生效后，后台站点设置只更新菜单、头像、背景图等附属项，
     * 主题/强调色仍保留访客本次选择。 */
    if (currentSettings) {
      var merged = Object.assign({}, effective(), {
        theme: currentSettings.theme,
        accent: currentSettings.accent,
        background: currentSettings.background
      });
      currentSettings = null;
      apply(merged);
    }
  }
  function chooseTheme(theme){
    if (theme !== null && !themes.includes(theme)) return;
    preferred = theme;
    try { if (theme) localStorage.setItem(preferenceKey,theme); else localStorage.removeItem(preferenceKey); } catch (_) {}
    /* 手动选择必须立刻落地；清掉重复判断缓存，保证下一次 setSite 只做附属项合并。 */
    currentSettings = null;
    apply(effective());
  }
  window.ZFSNAppearance = { defaults: defaults, normalize: normalize, apply: apply, isPreview: isPreview,
    setSite:setSite, chooseTheme:chooseTheme, preference:function(){return preferred;}, siteTheme:function(){return site.theme;}, siteSettings:function(){return site;} };
  if (!isPreview && !isAdminConsole) {
    if (preferred) apply(effective());
    else if (siteCacheLoaded) apply(effective());
    window.addEventListener('storage',function(event){
      if (event.key !== preferenceKey && event.key !== null) return;
      preferred = themes.includes(event.newValue) ? event.newValue : null;
      apply(effective());
    });
  }
  if (isPreview) {
    window.addEventListener('message', function (event) {
      if (event.source !== window.parent || !event.data) return;
      if (event.data.type === 'zfsn:appearance-preview-ready') { apply(site); return; }
      if (event.data.type !== 'zfsn:appearance-preview') return;
      apply(event.data.settings);
    });
  }
})();
