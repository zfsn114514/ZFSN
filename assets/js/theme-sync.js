/*
 * 访客主题偏好跨端口同步
 *
 * 背景图 / GIF 是「主题级」配置（例如方块主题的动态背景只在 blockcraft 下加载）。
 * 主站 443 和本地镜像 8443 是两个不同的 origin，localStorage 不共享，
 * 结果就是 443 选了方块主题、8443 却回到站点默认主题，看起来像背景没同步。
 *
 * Cookie 不区分端口，所以把主题偏好额外写一份到 .zfsnnb.dpdns.org 的 Cookie，
 * 两个端口都读同一份；localStorage 仍然保留，作为同端口快速读取和 Cookie
 * 被浏览器禁用时的兜底。
 */
(function () {
  'use strict';

  var KEY = 'zfsn_visitor_theme_v1';
  var THEMES = {
    classic: 1,
    cyberpunk: 1,
    nightcity: 1,
    deepdive: 1,
    eldenring: 1,
    blockcraft: 1,
    galaxy: 1,
    sakura: 1
  };
  var host = location.hostname || '';
  var isMirror = host === 'zfsnnb.dpdns.org' && location.port && location.port !== '443';
  var cookieDomain = /(^|\.)zfsnnb\.dpdns\.org$/i.test(host) ? '; Domain=.zfsnnb.dpdns.org' : '';
  var secure = location.protocol === 'https:' ? '; Secure' : '';
  var baseAttrs = '; Path=/; SameSite=Lax' + cookieDomain + secure;

  function readCookie() {
    var parts = String(document.cookie || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var item = parts[i].replace(/^\s+/, '');
      if (item.indexOf(KEY + '=') !== 0) continue;
      try { return decodeURIComponent(item.slice(KEY.length + 1)); } catch (e) { return ''; }
    }
    return '';
  }

  function writeCookie(theme) {
    document.cookie = KEY + '=' + encodeURIComponent(theme) + baseAttrs + '; Max-Age=31536000';
  }

  function clearCookie() {
    document.cookie = KEY + '=; Max-Age=0' + baseAttrs;
    // 兼容历史上没带 Domain 的同名 Cookie。
    document.cookie = KEY + '=; Max-Age=0; Path=/' + secure;
  }

  if (location.search.indexOf('appearance-preview=1') !== -1) return;

  var local = null;
  try { local = localStorage.getItem(KEY); } catch (e) {}
  var cookie = readCookie();

  if (cookie && THEMES[cookie]) {
    // Cookie 是跨端口的最新选择；用它覆盖当前 origin 可能过期的 localStorage。
    if (local !== cookie) {
      try { localStorage.setItem(KEY, cookie); } catch (e) {}
    }
  } else if (local && THEMES[local]) {
    // 老用户第一次加载新脚本：把已有选择迁移到共享 Cookie。
    writeCookie(local);
  } else if (isMirror) {
    /* 8443 是本地镜像，也是用户查看方块主题背景的入口。
     * 如果这个浏览器从未访问过主站，没有 Cookie 可读，先默认方块主题，
     * 保证上传的背景/GIF 首屏就能看到；只做一次，之后用户在镜像里
     * 选「跟随站点默认」或别的主题都不会被强行改回来。 */
    var bootKey = 'zfsn_mirror_default_v1';
    var booted = null;
    try { booted = localStorage.getItem(bootKey); } catch (e) {}
    if (!booted) {
      try {
        localStorage.setItem(bootKey, '1');
        localStorage.setItem(KEY, 'blockcraft');
      } catch (e) {}
      writeCookie('blockcraft');
    }
  }

  // chooseTheme 才会改变访客偏好；setSite / 站点默认主题不应写入 Cookie。
  var wrapTries = 0;
  function wrapChooseTheme() {
    var appearance = window.ZFSNAppearance;
    if (!appearance || !appearance.chooseTheme) {
      if (wrapTries++ < 125) setTimeout(wrapChooseTheme, 80);
      return;
    }
    if (appearance.__zfsnThemeSyncWrapped) return;

    var original = appearance.chooseTheme;
    appearance.chooseTheme = function (theme) {
      var result = original.apply(this, arguments);
      if (theme && THEMES[theme]) writeCookie(theme);
      else clearCookie();
      return result;
    };
    appearance.__zfsnThemeSyncWrapped = true;
  }

  wrapChooseTheme();
})();
