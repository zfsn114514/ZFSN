/*
 * 深潜主题身份牌逐字机
 * 只负责首页头像下方的 “IDENTITY CARD · 点击翻转”，
 * 其他主题保持原样；主题切走时恢复完整文案，切回时重新播放。
 */
(function () {
  'use strict';

  var hint = document.querySelector('#page-home .profile-visual .flip-hint');
  if (!hint) return;

  var full = (hint.textContent || '').replace(/\s+/g, ' ').trim();
  if (!full) return;
  hint.setAttribute('aria-label', full);

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var textEl = null;
  var caretEl = null;
  var timer = 0;
  var pending = 0;
  var active = false;

  function build() {
    if (textEl && hint.contains(textEl)) return;
    hint.textContent = '';
    textEl = document.createElement('span');
    textEl.className = 'dd-hint-text';
    caretEl = document.createElement('span');
    caretEl.className = 'dd-hint-caret';
    caretEl.setAttribute('aria-hidden', 'true');
    hint.appendChild(textEl);
    hint.appendChild(caretEl);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
  }

  function restore() {
    stop();
    active = false;
    if (!textEl) return;
    hint.classList.remove('dd-hint-typing');
    hint.style.width = '';
    hint.textContent = full;
    textEl = null;
    caretEl = null;
  }

  function type() {
    stop();
    build();
    active = true;
    hint.classList.add('dd-hint-typing');

    // 先用完整文案量出最终宽度，再把文字清空逐个填回，
    // 这样打字过程中外框不会左右跳。
    textEl.textContent = full;
    caretEl.style.visibility = 'hidden';
    var width = Math.ceil(hint.getBoundingClientRect().width);
    if (width > 0) hint.style.width = width + 'px';
    caretEl.style.visibility = '';
    textEl.textContent = '';

    if (reduce) {
      textEl.textContent = full;
      hint.classList.remove('dd-hint-typing');
      return;
    }

    var i = 0;
    timer = setInterval(function () {
      i += 1;
      textEl.textContent = full.slice(0, i);
      if (i >= full.length) {
        stop();
      }
    }, 58);
  }

  function sync() {
    var on = document.documentElement.getAttribute('data-theme') === 'deepdive';
    if (on && !active) {
      clearTimeout(pending);
      if (reduce) {
        type();
        return;
      }
      // 先清空并亮起光标，避免「完整文案闪一下再从头打字」。
      build();
      hint.classList.add('dd-hint-typing');
      textEl.textContent = '';
      pending = setTimeout(function () {
        pending = 0;
        if (!active && document.documentElement.getAttribute('data-theme') === 'deepdive') type();
      }, 320);
    } else if (!on) {
      clearTimeout(pending);
      pending = 0;
      if (active || textEl) restore();
    }
  }

  sync();
  new MutationObserver(sync).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });

  // 桌面/手机切换会改变字号与量出来的宽度，重新量一次再播放。
  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    if (!active) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      restore();
      sync();
    }, 260);
  });
})();
