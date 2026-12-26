/*
 * 首页副标题逐字机
 * 目标：The more we know...
 * 先量出完整高度并锁定，避免逐字时下方卡片跳动；两行依次打出。
 */
(function () {
  'use strict';

  var root = document.querySelector('#page-home .mc-hero-sub');
  if (!root) return;

  var source = [
    root.querySelector('.mc-sub'),
    root.querySelector('.mc-motto')
  ].filter(Boolean);
  if (!source.length) return;

  var reduce = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    document.documentElement.dataset.motion === 'off';
  var lines = [];
  var started = false;

  function prepare(el) {
    var full = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!full) return;

    el.setAttribute('aria-label', full);

    // 锁定完整文案的高度，逐字过程中下面的按钮/卡片不上下跳。
    var height = Math.ceil(el.getBoundingClientRect().height);
    if (height > 0) el.style.minHeight = height + 'px';

    el.textContent = '';
    var text = document.createElement('span');
    text.className = 'mc-type-text';
    var caret = document.createElement('span');
    caret.className = 'mc-type-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.hidden = true;
    el.appendChild(text);
    el.appendChild(caret);
    lines.push({ el: el, full: full, text: text, caret: caret });
  }

  // 字体真正就绪后重新量一次，保留当前打出的进度与光标状态。
  function remeasure() {
    lines.forEach(function (line) {
      var progress = line.text.textContent;
      var caretHidden = line.caret.hidden;
      line.text.textContent = line.full;
      line.caret.hidden = true;
      var height = Math.ceil(line.el.getBoundingClientRect().height);
      if (height > 0) line.el.style.minHeight = height + 'px';
      line.text.textContent = progress;
      line.caret.hidden = caretHidden;
    });
  }

  function revealAll() {
    lines.forEach(function (line) {
      line.text.textContent = line.full;
      line.caret.hidden = true;
    });
  }

  function typeAt(index) {
    if (index >= lines.length) return;
    var line = lines[index];
    var i = 0;
    line.caret.hidden = false;

    var timer = setInterval(function () {
      i += 1;
      line.text.textContent = line.full.slice(0, i);
      if (i >= line.full.length) {
        clearInterval(timer);
        if (index === lines.length - 1) return;
        line.caret.hidden = true;
        setTimeout(function () { typeAt(index + 1); }, 170);
      }
    }, 32);
  }

  function begin() {
    if (reduce) {
      revealAll();
      return;
    }
    typeAt(0);
  }

  function isVisible() {
    return root.getClientRects().length > 0 && getComputedStyle(root).display !== 'none';
  }

  function startIfVisible() {
    if (started || !isVisible()) return;
    started = true;
    // 立即清空原始整段文案，避免先闪一下完整文本再从头打字。
    source.forEach(prepare);
    if (!lines.length) return;
    if (reduce) {
      revealAll();
      return;
    }
    // 不把开场拖到字体加载结束；字体回来后再补量一次高度。
    setTimeout(begin, 420);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(remeasure);
    }
  }

  function boot() {
    startIfVisible();

    // 默认主题可能是 galaxy，此时这两行是隐藏的；
    // 切到深潜/方块主题后再开始，不要在没有显示时先把文案打完。
    var tries = 0;
    var poll = setInterval(function () {
      startIfVisible();
      tries += 1;
      if (started || tries > 25) clearInterval(poll);
    }, 200);

    new MutationObserver(function () {
      setTimeout(startIfVisible, 180);
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-block-theme']
    });

    window.addEventListener('load', function () {
      setTimeout(startIfVisible, 120);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
