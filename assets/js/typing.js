/* ══════════════════════════════════════════════════════════════
   打字练习场 /typing/
   · 五种模式：拼音（看汉字打拼音）、英文单词、英文句子、符号代码、自定义
   · 实时速度 / 准确率 / 连击，本地最佳成绩
   · 输入手感：字符弹跳、光标滑行、按键火花、连击弹字、速度感光
   · 全部动效可关（按钮 / 站点 data-motion=off / 系统减少动态效果）
   ══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── 词库 ─────────────────────────────────────────────────── */

  // 拼音模式：显示汉字，输入无声调拼音（不出现 ü，统一用 v 表示）
  var PINYIN = [
    ['中国', 'zhongguo'], ['打字', 'dazi'], ['练习', 'lianxi'], ['键盘', 'jianpan'],
    ['速度', 'sudu'], ['准确', 'zhunque'], ['拼音', 'pinyin'], ['英文', 'yingwen'],
    ['世界', 'shijie'], ['时间', 'shijian'], ['朋友', 'pengyou'], ['学习', 'xuexi'],
    ['工作', 'gongzuo'], ['生活', 'shenghuo'], ['音乐', 'yinyue'], ['电影', 'dianying'],
    ['游戏', 'youxi'], ['电脑', 'diannao'], ['屏幕', 'pingmu'], ['输入', 'shuru'],
    ['程序', 'chengxu'], ['代码', 'daima'], ['网络', 'wangluo'], ['未来', 'weilai'],
    ['现在', 'xianzai'], ['过去', 'guoqu'], ['记忆', 'jiyi'], ['星空', 'xingkong'],
    ['月光', 'yueguang'], ['太阳', 'taiyang'], ['大海', 'dahai'], ['春天', 'chuntian'],
    ['夏天', 'xiatian'], ['秋天', 'qiutian'], ['冬天', 'dongtian'], ['城市', 'chengshi'],
    ['街道', 'jiedao'], ['地铁', 'ditie'], ['火车', 'huoche'], ['飞机', 'feiji'],
    ['旅行', 'lvxing'], ['汉字', 'hanzi'], ['声音', 'shengyin'], ['颜色', 'yanse'],
    ['画面', 'huamian'], ['设计', 'sheji'], ['创作', 'chuangzuo'], ['作品', 'zuopin'],
    ['照片', 'zhaopian'], ['相册', 'xiangce'], ['留言', 'liuyan'], ['消息', 'xiaoxi'],
    ['提示', 'tishi'], ['设置', 'shezhi'], ['风格', 'fengge'], ['主题', 'zhuti'],
    ['界面', 'jiemian'], ['动画', 'donghua'], ['效果', 'xiaoguo'], ['粒子', 'lizi'],
    ['光线', 'guangxian'], ['银河', 'yinhe'], ['宇宙', 'yuzhou'], ['星球', 'xingqiu'],
    ['森林', 'senlin'], ['河流', 'heliu'], ['山脉', 'shanmai'], ['风景', 'fengjing'],
    ['空气', 'kongqi'], ['温度', 'wendu'], ['安静', 'anjing'], ['专注', 'zhuanzhu'],
    ['呼吸', 'huxi'], ['节奏', 'jiezou'], ['手指', 'shouzhi'], ['热爱', 'reai'],
    ['坚持', 'jianchi'], ['成长', 'chengzhang'], ['梦想', 'mengxiang'], ['清晨', 'qingchen'],
    ['黄昏', 'huanghun'], ['夜晚', 'yewan'], ['灯塔', 'dengta'], ['海岸', 'haian'],
    ['浪潮', 'langchao'], ['雨声', 'yusheng'], ['风声', 'fengsheng'], ['纸张', 'zhizhang'],
    ['墨水', 'moshui'], ['笔记', 'biji'], ['书桌', 'shuzhuo'], ['窗台', 'chuangtai'],
    ['灯光', 'dengguang'], ['影子', 'yingzi'], ['瞬间', 'shunjian'], ['永远', 'yongyuan']
  ];

  var WORDS = ('the of and to in is you that it he was for on are as with his they be at one have this from or had by hot ' +
    'word but what some we can out other were all there when up use your how said an each she which do their time if will ' +
    'way about many then them write would like so these her long make thing see him two has look more day could go come did ' +
    'number sound no most people my over know water than call first who may down side been now find any new work part take ' +
    'get place made live where after back little only round man year came show every good me give our under name very through ' +
    'just form much great think say help low line before turn cause same mean differ move right boy old too does tell sentence ' +
    'set three want air well also play small end put home read hand port large spell add even land here must big high such ' +
    'follow act why ask men change went light kind off need house picture try again animal point mother world near build self ' +
    'earth father head stand own page should country found answer school grow study still learn plant cover food sun four ' +
    'state keep eye never last let thought city tree cross farm hard start might story saw far sea draw left late run press ' +
    'close night real life few north open seem together next white children begin got walk example ease paper group always ' +
    'music those both mark often letter until mile river car feet care second book carry took science eat room friend began ' +
    'idea fish mountain stop once base hear horse cut sure watch color face wood main enough plain girl usual young ready ' +
    'above ever red list though feel talk bird soon body dog family direct pose leave song measure door product black short ' +
    'class wind question happen complete ship area half rock order fire south problem piece told knew pass since top whole ' +
    'king space heard best hour better true during hundred five remember step early hold west ground interest reach fast ' +
    'verb sing listen six table travel less morning ten simple several vowel toward war lay against pattern slow center love ' +
    'person money serve appear road map rain rule govern pull cool notice voice fall power town fine certain fly unit lead ' +
    'cry dark machine note wait plan figure star box noun field rest correct able pound done beauty drive stood contain front ' +
    'teach week final gave green oh quick develop ocean warm free minute strong special mind behind clear tail produce fact ' +
    'street inch lot nothing course stay wheel full force blue object decide surface deep moon island foot system busy test ' +
    'record boat common gold possible plane age dry wonder laugh thousand ago ran check game shape yes hot miss brought heat ' +
    'snow bed bring sit perhaps fill east weight language among').split(/\s+/);

  var SENTENCES = [
    'The quick brown fox jumps over the lazy dog.',
    'Simplicity is the soul of efficiency.',
    'Practice makes progress, not perfection.',
    'Small steps every day build impossible things.',
    'Stay curious, stay hungry, stay kind.',
    'Type with rhythm and the words will follow.',
    'Good code is easy to read and hard to break.',
    'The quieter you become, the more you can hear.',
    'Every expert was once a beginner.',
    'Fix the cause, not the symptom.',
    'Make it work, make it right, make it fast.',
    'Moonlight on the river looks like broken silver.',
    'Rain writes its own music on the roof.',
    'A calm mind types faster than a hurried one.'
  ];

  // 符号 / 代码模式：短片段，避免整行溢出
  var SYMBOLS = [
    '#ff2d4a', 'const', 'let', 'function', 'return', '=>', '{a:b}', '[i]', '(x+y)', '<div>', '</div>',
    'a&&b', 'a||b', 'x+=1', 'i++', 'i--', '--c1', 'npm', 'run', 'dev', 'git', 'commit', '-m',
    '"fix"', "'main'", 'v2.6.0', '100%', '0.75', '1/2', '(a+b)/2', 'SELECT', 'FROM', 'WHERE',
    '192.168.1.1', '127.0.0.1:8787', 'api/appearance', 'user@mail.com', '2026-12-05',
    '$env:PATH', '&&', '||', '!=', '>=', '<=', '+=', '@media', '!important', 'background',
    'console.log()', 'JSON.parse()', 'async', 'await', '#typing', '.class', 'wpm', 'cpm'
  ];

  /* ── DOM ──────────────────────────────────────────────────── */
  var $ = function (sel) { return document.querySelector(sel); };
  var els = {
    lines: $('#ty-lines'), caret: $('#ty-caret'), stage: $('#ty-stage'), hint: $('#ty-hint'),
    input: $('#ty-input'), linesWrap: $('#ty-lines'),
    wpm: $('#ty-wpm'), acc: $('#ty-acc'), combo: $('#ty-combo'), comboBest: $('#ty-combo-best'),
    time: $('#ty-time'), progress: $('#ty-progress'),
    result: $('#ty-result'), trWpm: $('#tr-wpm'), trAcc: $('#tr-acc'), trCombo: $('#tr-combo'),
    trTime: $('#tr-time'), trBest: $('#tr-best'), trSub: $('#ty-result-sub'), trTitle: $('#ty-result-title'),
    comboPop: $('#ty-combo-pop'), custom: $('#ty-custom'), customText: $('#ty-custom-text'),
    soundBtn: $('#ty-sound'), fxBtn: $('#ty-fx-toggle')
  };

  /* ── 状态 ─────────────────────────────────────────────────── */
  var mode = 'pinyin';
  var duration = 30;              // 秒；0 = 整段
  var chars = [];                 // {ch, el, lastOfToken}
  var tokenCount = 0;
  var idx = 0, started = false, finished = false, paused = false;
  var keystrokes = 0, correctKeys = 0, combo = 0, maxCombo = 0;
  var startAt = 0, endAt = 0, pausedAt = 0, elapsedMs = 0;
  var customTokens = [];
  var customIdx = 0;
  var sentenceQueue = [];
  var lastTimeText = '', lastWpmText = '', lastAccText = '', lastComboText = '';
  var rafTick = 0, lastHudAt = 0;
  var soundOn = false, fxOn = true;
  var composing = false;
  var caretLineY = -1;

  var BEST_KEY = 'zfsn_typing_best_v1';
  var PREF_KEY = 'zfsn_typing_pref_v1';

  function motionOff() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.motion === 'off';
  }
  function accent() {
    return (getComputedStyle(document.documentElement).getPropertyValue('--c1') || '').trim() || '#ff2d4a';
  }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function rand(n) { return Math.floor(Math.random() * n); }

  /* ── 取词 ─────────────────────────────────────────────────── */
  function nextToken() {
    if (mode === 'pinyin') {
      var p = pick(PINYIN);
      return { text: p[1], han: p[0] };
    }
    if (mode === 'words') return { text: pick(WORDS) };
    if (mode === 'sentence') {
      if (!sentenceQueue.length) {
        // 句子拆成单词流，长句也能自然换行
        sentenceQueue = pick(SENTENCES).split(/\s+/).filter(Boolean);
      }
      return { text: sentenceQueue.shift() };
    }
    if (mode === 'symbol') return { text: pick(SYMBOLS) };
    if (mode === 'custom') {
      if (!customTokens.length) return { text: 'type' };
      // 按用户原文顺序依次给出，打完一轮再循环，保持语义连贯
      var t = customTokens[customIdx % customTokens.length];
      customIdx++;
      return { text: t };
    }
    return { text: pick(WORDS) };
  }

  function buildTokens(n) {
    var list = [];
    for (var i = 0; i < n; i++) list.push(nextToken());
    return list;
  }

  /* ── 渲染 ─────────────────────────────────────────────────── */
  function clearStage() {
    Array.prototype.slice.call(els.lines.querySelectorAll('.ty-unit,.ty-ch')).forEach(function (node) {
      node.remove();
    });
    chars = [];
    tokenCount = 0;
    caretLineY = -1;
  }

  function appendTokens(list) {
    var accentSpan = els.caret;   // 光标始终留在容器里，插入内容时移到末尾之前
    list.forEach(function (t) {
      var text = String(t.text || '');
      if (!text) return;

      // 词与词之间补一个空格字符，用户需要真的敲空格
      if (tokenCount > 0) {
        var gap = document.createElement('span');
        gap.className = 'ty-ch ch space ty-gap';
        els.lines.insertBefore(gap, accentSpan);
        chars.push({ ch: ' ', el: gap, lastOfToken: false });
      }

      var unit = document.createElement('span');
      unit.className = 'ty-unit' + (t.han ? ' han' : '');
      if (t.han) {
        var han = document.createElement('span');
        han.className = 'ty-han';
        han.textContent = t.han;
        unit.appendChild(han);
      }
      for (var i = 0; i < text.length; i++) {
        var ch = document.createElement('span');
        ch.className = 'ch' + (text[i] === ' ' ? ' space' : '');
        ch.textContent = text[i] === ' ' ? '' : text[i];
        unit.appendChild(ch);
        chars.push({ ch: text[i], el: ch, lastOfToken: i === text.length - 1, unit: unit });
      }
      tokenCount++;
      els.lines.insertBefore(unit, accentSpan);
    });
  }

  function ensureAhead() {
    if (duration === 0) return;                   // 整段模式一次给够，不再追加
    if (chars.length - idx > 260) return;
    appendTokens(buildTokens(50));
  }

  /* ── 光标 ─────────────────────────────────────────────────── */
  function moveCaret() {
    var caret = els.caret;
    if (!chars.length) { caret.classList.remove('ready'); return; }

    var el = chars[Math.min(idx, chars.length - 1)].el;
    var atEnd = idx >= chars.length;
    var h = Math.round(el.offsetHeight * 0.92) || 26;
    var x = el.offsetLeft + (atEnd ? el.offsetWidth : 0);
    var y = el.offsetTop + (el.offsetHeight - h) / 2;

    if (Math.abs(y - caretLineY) > 4 && caretLineY !== -1) {
      caret.style.transition = 'none';            // 换行直接跳，不横向滑动
      caret.style.height = h + 'px';
      caret.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      // 下一帧恢复过渡
      requestAnimationFrame(function () { caret.style.transition = ''; });
    } else {
      caret.style.height = h + 'px';
      caret.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
    caretLineY = y;
    caret.classList.add('ready');

    // 跟随滚动：始终让当前行落在可视区中部
    var near = el.offsetTop + el.offsetHeight;
    var view = els.lines.clientHeight;
    if (near > els.lines.scrollTop + view - 8) {
      els.lines.scrollTop = Math.max(0, el.offsetTop - view / 2);
    }
  }

  /* ── 输入 ─────────────────────────────────────────────────── */
  function typeChar(ch) {
    if (finished || paused) return;
    if (!started) start();
    if (idx >= chars.length) return;

    var c = chars[idx];
    var ok = ch === c.ch;

    keystrokes++;
    if (ok) {
      correctKeys++;
      combo++;
      if (combo > maxCombo) maxCombo = combo;
    } else {
      combo = 0;
    }

    c.el.classList.add(ok ? 'ok' : 'bad');
    c.el.classList.remove('cur');
    if (ok && !motionOff()) {
      c.el.classList.add('pop');
      setTimeout(function () { c.el.classList.remove('pop'); }, 240);
    }
    if (ok && c.lastOfToken && c.unit) c.unit.classList.add('done');

    idx++;
    if (chars[idx]) chars[idx].el.classList.add('cur');

    burst(c.el, ok);
    beep(ok);
    if (combo > 0 && combo % 10 === 0) showCombo(combo);
    moveCaret();
    updateHud();
    ensureAhead();

    if (idx >= chars.length) finish();
  }

  function backspace() {
    if (finished || !started || idx === 0) return;
    idx--;
    var c = chars[idx];
    c.el.classList.remove('ok', 'bad', 'cur', 'pop');
    if (c.unit) c.unit.classList.remove('done');
    if (chars[idx + 1]) chars[idx + 1].el.classList.remove('cur');
    c.el.classList.add('cur');
    moveCaret();
    updateHud();
  }

  function consumeInput() {
    var v = els.input.value;
    if (!v) return;
    els.input.value = '';
    for (var i = 0; i < v.length; i++) typeChar(v[i]);
  }

  /* ── 计时 / 数据 ───────────────────────────────────────────── */
  function start() {
    started = true;
    startAt = performance.now();
    if (duration > 0) endAt = startAt + duration * 1000;
    els.stage.classList.add('live');
    if (chars[idx]) chars[idx].el.classList.add('cur');
    moveCaret();
    loop(startAt);
  }

  function elapsed() {
    if (!started) return 0;
    if (finished) return elapsedMs;
    var now = paused ? pausedAt : performance.now();
    return Math.max(0, now - startAt);
  }

  function stats() {
    var ms = elapsed();
    var minutes = Math.max(ms / 60000, 1 / 600);
    return {
      ms: ms,
      cpm: Math.round(correctKeys / minutes),
      acc: keystrokes ? Math.round((correctKeys / keystrokes) * 100) : 100
    };
  }

  function updateHud(force) {
    var s = stats();
    var wpmText = String(s.cpm);
    var accText = s.acc + '%';
    var comboText = String(combo);

    if (force || wpmText !== lastWpmText) { els.wpm.textContent = wpmText; lastWpmText = wpmText; }
    if (force || accText !== lastAccText) { els.acc.textContent = accText; lastAccText = accText; }
    if (force || comboText !== lastComboText) { els.combo.textContent = comboText; lastComboText = comboText; }
    els.comboBest.textContent = 'best ' + maxCombo;

    var timeText, pct;
    if (duration > 0) {
      var remain = Math.max(0, duration * 1000 - s.ms) / 1000;
      timeText = remain.toFixed(1);
      pct = Math.min(100, (s.ms / (duration * 1000)) * 100);
    } else {
      timeText = (s.ms / 1000).toFixed(1);
      pct = chars.length ? Math.min(100, (idx / chars.length) * 100) : 0;
    }
    if (force || timeText !== lastTimeText) { els.time.textContent = timeText; lastTimeText = timeText; }
    els.progress.style.width = pct.toFixed(1) + '%';

    // 速度感：热力值驱动顶部扫光，节流到每 120ms 一次
    var heat = Math.max(0, Math.min(1, s.cpm / 320));
    document.documentElement.style.setProperty('--ty-heat', heat.toFixed(2));
  }

  function loop(ts) {
    rafTick = 0;
    if (finished || paused) return;
    if (!ts || ts - lastHudAt > 90) { lastHudAt = ts || 0; updateHud(); }
    if (duration > 0 && performance.now() >= endAt) { finish(); return; }
    rafTick = requestAnimationFrame(loop);
  }

  function showCombo(n) {
    var pop = els.comboPop;
    pop.textContent = 'x' + n;
    pop.classList.remove('show');
    void pop.offsetWidth;
    pop.classList.add('show');
  }

  /* ── 结算 ─────────────────────────────────────────────────── */
  function bestMap() {
    try { return JSON.parse(localStorage.getItem(BEST_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function bestKey() { return mode + ':' + duration; }

  function finish() {
    if (finished) return;
    finished = true;
    paused = false;
    elapsedMs = duration > 0 ? Math.min(duration * 1000, performance.now() - startAt) : performance.now() - startAt;
    cancelAnimationFrame(rafTick);
    rafTick = 0;
    els.stage.classList.remove('live');
    els.caret.classList.remove('ready');

    var s = stats();
    els.trWpm.textContent = s.cpm;
    els.trAcc.textContent = s.acc + '%';
    els.trCombo.textContent = maxCombo;
    els.trTime.textContent = (elapsedMs / 1000).toFixed(1) + 's';

    var map = bestMap();
    var prev = Number(map[bestKey()] || 0);
    var isNew = s.cpm > prev;
    if (isNew && s.cpm > 0) {
      map[bestKey()] = s.cpm;
      try { localStorage.setItem(BEST_KEY, JSON.stringify(map)); } catch (_) {}
    }
    var best = Math.max(prev, s.cpm);
    els.trBest.style.width = '0%';
    requestAnimationFrame(function () {
      els.trBest.style.width = (best ? Math.min(100, (s.cpm / best) * 100) : 0) + '%';
    });
    els.trTitle.textContent = isNew && s.cpm > 0 ? '新纪录' : '本局结束';
    els.trSub.textContent = isNew && s.cpm > 0
      ? '比之前的自己更快了，保持这个手感。'
      : (best ? '本机最佳 ' + best + ' 字/分，继续逼近它。' : '保持节奏，下一局会更稳。');

    els.result.classList.add('show');
  }

  /* ── 音效 ─────────────────────────────────────────────────── */
  var audioCtx = null;
  function beep(ok) {
    if (!soundOn) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = audioCtx || new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t = audioCtx.currentTime;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(ok ? 520 + rand(60) : 180, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.045, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.09);
    } catch (_) { /* 音频不可用就静默跳过 */ }
  }

  /* ── 火花特效 ─────────────────────────────────────────────── */
  var fx = document.getElementById('ty-fx');
  var fxCtx = fx.getContext('2d');
  var parts = [];
  var fxRaf = 0;

  function sizeFx() {
    fx.width = Math.round(window.innerWidth);
    fx.height = Math.round(window.innerHeight);
  }
  sizeFx();
  window.addEventListener('resize', sizeFx);

  function burst(el, ok) {
    if (!fxOn || motionOff() || !el) return;
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    var x = r.left + r.width / 2;
    var y = r.top + r.height / 2;
    var color = ok ? accent() : '#ff5f6d';
    var n = ok ? 5 : 9;
    for (var i = 0; i < n && parts.length < 200; i++) {
      var a = Math.random() * Math.PI * 2;
      var sp = 0.5 + Math.random() * 1.7;
      parts.push({
        x: x, y: y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 0.55,
        life: 1,
        size: 1 + Math.random() * 2,
        color: color
      });
    }
    if (!fxRaf) fxRaf = requestAnimationFrame(fxStep);
  }

  function fxStep() {
    fxRaf = 0;
    fxCtx.clearRect(0, 0, fx.width, fx.height);
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.045;
      p.vx *= 0.985;
      p.life -= 0.035;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      fxCtx.globalAlpha = Math.max(0, p.life) * 0.85;
      fxCtx.fillStyle = p.color;
      fxCtx.beginPath();
      fxCtx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
      fxCtx.fill();
    }
    fxCtx.globalAlpha = 1;
    if (parts.length) fxRaf = requestAnimationFrame(fxStep);
    else fxCtx.clearRect(0, 0, fx.width, fx.height);
  }

  /* ── 局次控制 ─────────────────────────────────────────────── */
  function restart() {
    finished = false;
    started = false;
    paused = false;
    idx = 0;
    keystrokes = 0;
    correctKeys = 0;
    combo = 0;
    maxCombo = 0;
    elapsedMs = 0;
    sentenceQueue = [];
    customIdx = 0;
    lastWpmText = lastAccText = lastComboText = lastTimeText = '';
    cancelAnimationFrame(rafTick);
    rafTick = 0;

    els.result.classList.remove('show');
    els.stage.classList.remove('live');
    els.caret.classList.remove('ready');
    els.lines.scrollTop = 0;
    clearStage();

    // 整段模式：自定义文本按原文长度给（上限 120 词），其它模式固定 90 词
    var n = duration === 0
      ? (mode === 'custom' ? Math.min(Math.max(customTokens.length, 1), 120) : 90)
      : 110;
    appendTokens(buildTokens(n));
    updateHud(true);
    moveCaret();
    focusInput();
  }

  function focusInput() {
    try { els.input.focus({ preventScroll: true }); } catch (_) { els.input.focus(); }
  }

  /* ── 模式 / 时长 ──────────────────────────────────────────── */
  function syncChips() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-duration]'), function (b) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.duration) === duration));
    });
    els.custom.hidden = mode !== 'custom';
    // 拼音模式行距更松，让「汉字提示」明显属于它下面那行拼音
    els.lines.classList.toggle('han-mode', mode === 'pinyin');
  }

  function setMode(next) {
    if (!next) return;
    mode = next;
    syncChips();
    savePref();
    restart();
  }

  function setDuration(next) {
    duration = Number(next);
    syncChips();
    savePref();
    restart();
  }

  function savePref() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify({ mode: mode, duration: duration, sound: soundOn, fx: fxOn })); } catch (_) {}
  }
  function loadPref() {
    try {
      var p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {};
      if (['pinyin', 'words', 'sentence', 'symbol', 'custom'].indexOf(p.mode) >= 0) mode = p.mode;
      if ([15, 30, 60, 0].indexOf(Number(p.duration)) >= 0) duration = Number(p.duration);
      soundOn = !!p.sound;
      if (typeof p.fx === 'boolean') fxOn = p.fx;
    } catch (_) {}
  }

  /* ── 事件绑定 ─────────────────────────────────────────────── */
  els.input.addEventListener('compositionstart', function () { composing = true; });
  els.input.addEventListener('compositionend', function () { composing = false; consumeInput(); });
  els.input.addEventListener('input', function () { if (!composing) consumeInput(); });
  els.input.addEventListener('keydown', function (e) {
    if (e.key === 'Backspace') { e.preventDefault(); backspace(); }
  });

  document.addEventListener('keydown', function (e) {
    var inCustom = e.target === els.customText;
    if (e.key === 'Escape') {
      if (inCustom) { els.customText.blur(); return; }
      e.preventDefault();
      restart();
      return;
    }
    if (e.key === 'Tab' && !inCustom) {
      e.preventDefault();
      var order = ['pinyin', 'words', 'sentence', 'symbol', 'custom'];
      setMode(order[(order.indexOf(mode) + 1) % order.length]);
    }
  });

  els.stage.addEventListener('mousedown', function (e) {
    // 点在结算面板里就不要抢焦点
    if (e.target.closest('.ty-result')) return;
    focusInput();
  });
  els.stage.addEventListener('touchstart', function (e) {
    if (e.target.closest('.ty-result')) return;
    focusInput();
  }, { passive: true });

  Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (b) {
    b.addEventListener('click', function () { setMode(b.dataset.mode); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-duration]'), function (b) {
    b.addEventListener('click', function () { setDuration(b.dataset.duration); });
  });

  $('#ty-again').addEventListener('click', function () { restart(); });
  $('#ty-next-mode').addEventListener('click', function () {
    var order = ['pinyin', 'words', 'sentence', 'symbol', 'custom'];
    setMode(order[(order.indexOf(mode) + 1) % order.length]);
  });

  els.soundBtn.addEventListener('click', function () {
    soundOn = !soundOn;
    els.soundBtn.setAttribute('aria-pressed', String(soundOn));
    savePref();
  });
  els.fxBtn.addEventListener('click', function () {
    fxOn = !fxOn;
    els.fxBtn.setAttribute('aria-pressed', String(fxOn));
    if (!fxOn) { parts.length = 0; fxCtx.clearRect(0, 0, fx.width, fx.height); }
    savePref();
  });

  $('#ty-custom-apply').addEventListener('click', function () {
    var text = String(els.customText.value || '').trim();
    customTokens = text
      ? text.split(/\s+/).filter(Boolean).slice(0, 600)
      : ['hello', 'world', 'typing', 'practice'];
    restart();
    els.customText.blur();
    focusInput();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (started && !finished) {
        paused = true;
        pausedAt = performance.now();
        cancelAnimationFrame(rafTick);
        rafTick = 0;
      }
    } else if (paused && started && !finished) {
      var delta = performance.now() - pausedAt;
      startAt += delta;
      if (duration > 0) endAt += delta;
      paused = false;
      loop(performance.now());
    }
  });

  /* ── 初始化 ───────────────────────────────────────────────── */
  loadPref();
  els.soundBtn.setAttribute('aria-pressed', String(soundOn));
  els.fxBtn.setAttribute('aria-pressed', String(fxOn));
  syncChips();

  // 站点主题：跟随后台默认与访客选择；拿不到接口时退回经典主题
  if (window.ZFSNAppearance) {
    if (!document.documentElement.dataset.theme) document.documentElement.dataset.theme = 'classic';
    fetch('/api/appearance', { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.settings) window.ZFSNAppearance.setSite(d.settings); })
      .catch(function () { /* 离线就用经典配色 */ });
  }

  restart();
  setTimeout(focusInput, 120);
})();
