/* Safe, shared appearance settings. The classic layout is always the fallback.
 *
 * 主题 CSS 按需加载：index.html 不再静态预载四个主题包，而是在确定最终主题后
 * 由本模块动态注入对应 <link>。加载 Promise 按主题缓存，避免重复请求；
 * 每次切换都带有序号，快速连点时只有最后一次选择能落地，旧请求被忽略。 */
(function () {
  'use strict';
  var isPreview = new URLSearchParams(location.search).get('appearance-preview') === '1';
  var themes = ['classic','cyberpunk','nightcity','deepdive','eldenring'];

  // 主题包：classic 由 app.css 兜底，无需额外加载；其余各对应一份独立 CSS。
  // 哈希清单由 hash_assets.py 写入 <meta name="theme-assets">，保持 immutable 长缓存；
  // 探测不到清单时回退无哈希源文件（本地/测试环境）。
  var themeStylesheets = {
    cyberpunk: 'assets/css/cyberpunk.css',
    nightcity: 'assets/css/nightcity.css',
    deepdive: 'assets/css/deepdive.css',
    eldenring: 'assets/css/eldenring.css'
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
    if (theme === 'eldenring') return { theme: theme, accent: '#d8b46a', background: '#0a0805', motion: true };
    if (theme === 'deepdive') return { theme: theme, accent: '#ff6a63', background: '#100b10', motion: true };
    if (theme === 'nightcity') return { theme: theme, accent: '#ff4d5c', background: '#070d16', motion: true };
    return theme === 'cyberpunk'
      ? { theme: 'cyberpunk', accent: '#f3e600', background: '#080c12', motion: true }
      : { theme: 'classic', accent: '#ff2d4a', background: '#07070b', motion: true };
  }
  function defaults(theme) { return normalize(themeDefaults(theme)); }
  function normalize(value) {
    var result = themeDefaults(value && value.theme);
    if (value && /^#[0-9a-f]{6}$/i.test(value.accent || '')) result.accent = value.accent;
    if (value && /^#[0-9a-f]{6}$/i.test(value.background || '')) result.background = value.background;
    if (value && typeof value.motion === 'boolean') result.motion = value.motion;
    if(window.ZFSNSiteSettings) Object.assign(result, window.ZFSNSiteSettings.normalizeSite(value || {}));
    return result;
  }

  /* ── 主题样式表按需加载（Promise 缓存，避免同一主题重复请求） ───────────── */
  var cssCache = {};   // theme → 已挂载的 link；不再把一次失败的 Promise 永久缓存
  var activeLink = null; // 当前已挂载并生效的主题 <link>

  /* 经典主题由 app.css 兜底；其他主题必须卸载旧包后再挂新包。
   * 旧逻辑保留了上一个主题的 <link>，切到另一个主题时两份 CSS 同时生效，
   * 后加载/高优先级规则可能把界面留在旧风格上。 */
  function clearThemeLinks() {
    if (activeLink) { activeLink.remove(); activeLink = null; }
    document.head.querySelectorAll('link[data-zfs-theme]').forEach(function(link){ link.remove(); });
  }

  function attachThemeLink(theme, href) {
    return new Promise(function (resolve, reject) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.dataset.zfsTheme = theme;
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
    var href = resolveHref(raw);
    var promise = attachThemeLink(theme, href).then(function (link) {
      cssCache[theme] = link;
      return link;
    }).catch(function (err) {
      delete cssCache[theme];
      throw err;
    });
    return promise;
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

  function applyBody(settings) {
    var root = document.documentElement;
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
    root.style.setProperty('--bg', settings.background);
    root.style.setProperty('--c1', settings.accent);
    root.style.setProperty('--signal', settings.accent);
    if (settings.theme === 'classic') root.style.setProperty('--red', settings.accent);
    else root.style.removeProperty('--red');
    root.style.setProperty('--site-logo-size', settings.logoSize + 'px');
    root.style.setProperty('--site-avatar-size', settings.avatarSize + 'px');
    var backgroundImage = settings.backgroundImage;
    if (/^\/?(?:api\/)?media\//.test(backgroundImage) && window.ZFSN) backgroundImage = (window.ZFSN.getBase() || '') + '/' + backgroundImage.replace(/^\/+/, '');
    root.style.setProperty('--site-background-image', backgroundImage ? 'url("' + backgroundImage + '")' : 'none');
    var siteAvatar = settings.siteAvatar;
    if (/^\/?(?:api\/)?media\//.test(siteAvatar) && window.ZFSN) siteAvatar = (window.ZFSN.getBase() || '') + '/' + siteAvatar.replace(/^\/+/, '');
    root.dataset.siteAvatar = siteAvatar ? 'on' : 'off';
    root.dataset.customBackground = settings.backgroundImage ? 'on' : 'off';
    root.dataset.danmaku = settings.danmaku ? 'on' : 'off';
    // PWA：手机状态栏/标题栏颜色跟随主题底色
    var themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) themeColorMeta.setAttribute('content', settings.background);
    document.querySelectorAll('.nav button[data-go] > span, .game-main-menu a[data-go] > span').forEach(function(label){
      var key = label.parentElement.dataset.go;
      if (settings.menu && settings.menu[key]) label.textContent = settings.menu[key];
    });
    syncBrand();
    document.dispatchEvent(new CustomEvent('zfsn:appearance', { detail: settings }));
  }

  function sameSettings(a, b) {
    return a && b && a.theme === b.theme && a.accent === b.accent &&
      a.background === b.background && a.motion === b.motion &&
      a.logoSize === b.logoSize && a.avatarSize === b.avatarSize &&
      a.backgroundImage === b.backgroundImage && a.siteAvatar === b.siteAvatar && a.danmaku === b.danmaku &&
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

    /* 经典主题由 app.css 兜底；其余主题包已经缓存为 <link>。
     * 这里同步切换 data-theme 与缓存 link，避免等异步请求期间旧主题样式残留。 */
    if (theme === 'classic' || cssCache[theme]) {
      if (seq !== requestSeq) return Promise.resolve();
      clearThemeLinks();
      activeLink = cssCache[theme] || null;
      currentSettings = settings;
      applyBody(settings);
      return Promise.resolve();
    }

    return loadThemeCss(theme).then(function (link) {
      if (seq !== requestSeq) return; // 有更新的切换，丢弃本次结果
      clearThemeLinks();
      activeLink = link || null;
      currentSettings = settings;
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
  var preferred = null;
  var siteLoaded = false;
  try { preferred = localStorage.getItem(preferenceKey); } catch (_) {}
  if (!themes.includes(preferred)) preferred = null;
  var site = defaults('classic');
  function effective(){
    if (!preferred || isPreview) return site;
    var palette = themeDefaults(preferred);
    return Object.assign({}, site, {theme:palette.theme, accent:palette.accent, background:palette.background});
  }
  function setSite(value){
    siteLoaded = true;
    site = normalize(value);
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
  if (!isPreview) {
    if (preferred) apply(effective());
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
