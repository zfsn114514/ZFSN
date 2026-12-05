/* 多页版「切换风格」——
 *
 * 旧版（assets/js/visitor-theme.js）只把选择写进 localStorage，靠
 * appearance.js 就地换 CSS。站点拆成 Home/<主题>/<栏目>/ 之后，URL 本身
 * 才是"当前用哪套风格"的真相：直接跳对应主题的同一个栏目页，
 * 刷新、分享、后退都稳定，也不会出现"地址是 A 主题、页面是 B 主题"。
 *
 * 面板结构与类名沿用 visitor-theme 那套（样式在 visitor-theme.css 与
 * 各主题包里按 html[data-theme=…] #visitor-theme-panel 覆盖），
 * 所以这里只负责渲染 + 跳转，不碰任何 CSS。
 */
(function () {
  'use strict';

  var m = location.pathname.match(/^\/home\/(classic|cyberpunk|nightcity|deepdive|eldenring)(?:\/([a-z]+))?\/?$/);
  if (!m) return;                       // 不在 Home 结构里（老单页），交给旧的切风格逻辑
  var current = m[1];
  var page = m[2] || 'home';

  var names = {
    classic: '经典红黑',
    cyberpunk: '赛博朋克终端',
    nightcity: '2077 游戏主菜单',
    deepdive: '深潜协议',
    eldenring: '黄金律法'
  };
  var choices = [
    { id: 'classic', desc: '居中布局 · 柔和圆角 · 红色高亮' },
    { id: 'cyberpunk', desc: '切角面板 · 黄色与青色 · 终端风格' },
    { id: 'nightcity', desc: '游戏主菜单 · 暗红侧栏 · 锋利标志' },
    { id: 'deepdive', desc: '酒红终端 · 双层切角 · 青色高亮' },
    { id: 'eldenring', desc: '黑金交界地 · 破碎法环 · 赐福粒子' }
  ];

  function target(theme) {
    return '/home/' + theme + '/' + (page === 'home' ? '' : page + '/');
  }

  var trigger = document.createElement('button');
  trigger.id = 'visitor-theme-toggle';
  trigger.type = 'button';
  trigger.innerHTML = '<span aria-hidden="true">◈</span> 切换风格';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', 'visitor-theme-panel');

  var panel = document.createElement('dialog');
  panel.id = 'visitor-theme-panel';
  panel.setAttribute('aria-labelledby', 'visitor-theme-title');
  panel.innerHTML =
    '<div class="vt-heading"><div><small>PERSONAL APPEARANCE</small><h2 id="visitor-theme-title">选择你的界面风格</h2></div>' +
    '<button type="button" class="vt-close" aria-label="关闭风格选择">×</button></div>' +
    '<p>选好后会跳到该风格的同一个页面，地址可以收藏。</p>' +
    '<div class="vt-options"></div>' +
    '<div class="vt-foot" role="status"></div>';

  var options = panel.querySelector('.vt-options');
  choices.forEach(function (choice) {
    var b = document.createElement('a');
    b.className = 'vt-option';
    b.href = target(choice.id);
    b.dataset.theme = choice.id;
    b.setAttribute('aria-pressed', String(choice.id === current));
    b.innerHTML = '<span class="vt-swatch" aria-hidden="true"></span>' +
      '<span><strong></strong><small></small></span>' +
      '<span class="vt-check" aria-hidden="true">✓</span>';
    b.querySelector('strong').textContent = names[choice.id];
    b.querySelector('small').textContent = choice.desc;
    options.append(b);
  });

  panel.querySelector('.vt-foot').textContent = '当前：' + names[current] + ' · 点击即跳转';

  trigger.addEventListener('click', function () {
    panel.showModal();
    var active = panel.querySelector('[aria-pressed="true"]');
    if (active) active.focus();
  });
  panel.querySelector('.vt-close').addEventListener('click', function () { panel.close(); });
  panel.addEventListener('click', function (event) {
    if (event.target !== panel) return;
    var r = panel.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom) panel.close();
  });

  /* 后台「站点外观」可以关掉访客切换入口：读的是同一份站点设置缓存。 */
  function syncVisible() {
    var s = window.ZFSNAppearance && window.ZFSNAppearance.siteSettings
      ? window.ZFSNAppearance.siteSettings() : null;
    trigger.hidden = !!(s && s.visitorThemeSwitcher === false);
    if (trigger.hidden && panel.open) panel.close();
  }
  document.addEventListener('zfsn:appearance', syncVisible);

  document.body.append(trigger, panel);
  syncVisible();
})();
