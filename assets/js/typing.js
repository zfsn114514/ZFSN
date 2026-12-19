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

  // 中文单句：按词拆开，汉字提示，拼音连续输入；一句结束用空格隔开下一句。
  var ZH_SENTENCES = [
    [['今天', 'jintian'], ['的', 'de'], ['天气', 'tianqi'], ['很', 'hen'], ['好', 'hao'], ['适合', 'shihe'], ['安静', 'anjing'], ['地', 'de'], ['练习', 'lianxi'], ['打字', 'dazi']],
    [['把', 'ba'], ['每', 'mei'], ['一个', 'yige'], ['字', 'zi'], ['打', 'da'], ['准', 'zhun'], ['比', 'bi'], ['打', 'da'], ['得', 'de'], ['快', 'kuai'], ['更', 'geng'], ['重要', 'zhongyao']],
    [['窗外', 'chuangwai'], ['的', 'de'], ['雨', 'yu'], ['声', 'sheng'], ['让', 'rang'], ['人', 'ren'], ['心里', 'xinli'], ['变得', 'biande'], ['很', 'hen'], ['平静', 'pingjing']],
    [['保持', 'baochi'], ['自己', 'ziji'], ['的', 'de'], ['节奏', 'jiezou'], ['不要', 'buyao'], ['被', 'bei'], ['别人', 'bieren'], ['的', 'de'], ['速度', 'sudu'], ['打乱', 'daluan']]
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

  // 文章模式的内置文章（纯 ASCII：英文字母、数字、常用标点）
  var ARTICLES = [
    { name: '小狗与打字机',
      text: 'The quick brown fox jumps over the lazy dog. It is a sentence that holds every letter ' +
        'of the alphabet, which is why people use it to test a keyboard. Sit down, place your hands ' +
        'on the home row, and let each finger find its own key. Speed comes later. First comes the ' +
        'calm habit of pressing the right key without looking down.' },
    { name: '清晨的键盘',
      text: 'Early morning is the best time to practice. The room is quiet, the screen is bright, ' +
        'and your thoughts have not yet been scattered by the day. Type slowly and breathe with each ' +
        'word. When a mistake appears, do not rush to fix it; finish the line, then go back. Rhythm ' +
        'matters more than raw speed, and rhythm is built from small, steady choices.' },
    { name: '代码评审',
      text: 'A good code review is a conversation, not a verdict. Read the change twice: first for ' +
        'the idea, then for the details. Ask why before asking how. If a function is hard to name, it ' +
        'is probably doing too much. If a comment explains what the code does, the code should say it ' +
        'instead. Small, clear steps beat one clever trick that nobody can debug at midnight.' },
    { name: '星夜',
      text: 'The night sky over the river is full of small lights. Each one is a sun that is very far ' +
        'away, and each one has been burning for longer than any of us can imagine. Standing there, ' +
        'you feel small and calm at the same time. The water moves, the stars do not, and the silence ' +
        'between them is the quietest thing you will ever hear.' }
  ];

  /* ── DOM ──────────────────────────────────────────────────── */
  var $ = function (sel) { return document.querySelector(sel); };
  var els = {
    lines: $('#ty-lines'), caret: $('#ty-caret'), stage: $('#ty-stage'),
    input: $('#ty-input'), linesWrap: $('#ty-lines'),
    wpm: $('#ty-wpm'), acc: $('#ty-acc'), combo: $('#ty-combo'), comboBest: $('#ty-combo-best'),
    time: $('#ty-time'), progress: $('#ty-progress'),
    result: $('#ty-result'), trWpm: $('#tr-wpm'), trAcc: $('#tr-acc'), trCombo: $('#tr-combo'),
    trTime: $('#tr-time'), trBest: $('#tr-best'), trSub: $('#ty-result-sub'), trTitle: $('#ty-result-title'),
    comboPop: $('#ty-combo-pop'), custom: $('#ty-custom'), customText: $('#ty-custom-text'),
    soundBtn: $('#ty-sound'), fxBtn: $('#ty-fx-toggle'),
    toast: $('#ty-toast'), articles: $('#ty-articles'), customFile: $('#ty-custom-file'),
    emptyHint: $('#ty-empty-hint'),
    bgRow: $('#ty-bg-row'), fontRow: $('#ty-font-row'), fontVal: $('#ty-font-val'),
    modeCustom: $('#ty-mode-custom'), stylePanel: $('#ty-style'),
    pkPanel: $('#ty-pk-panel'), pkStatus: $('#ty-pk-status'), pkMode: $('#ty-pk-mode'),
    pkStart: $('#ty-pk-start'), pkCancel: $('#ty-pk-cancel'), pkClose: $('#ty-pk-close'),
    pkLogin: $('#ty-pk-login'), pkVs: $('#ty-pk-vs'), pkMe: $('#ty-pk-me'),
    pkMeScore: $('#ty-pk-me-score'), pkOp: $('#ty-pk-op'), pkOpScore: $('#ty-pk-op-score'),
    trPublic: $('#tr-public'), trSave: $('#tr-save'), trSaveRow: $('#tr-save-row'),
    trSaveState: $('#tr-save-state')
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
  function customTextIsEmpty() { return !String(els.customText.value || '').trim(); }
  /* 文章模式既无预设文章也无自定义文本：舞台给占位提示，而不是空白或兜底词 */
  function customEmpty() { return mode === 'custom' && !customTokens.length && customTextIsEmpty(); }
  var sentenceQueue = [];
  var zhSentenceQueue = [];
  var zhSentencePos = 0;
  var lastResult = null;
  var pk = {
    active: false, pending: false, begun: false, submitted: false,
    ws: null, mode: '', matchId: '', content: null, opponent: null,
    savedDuration: 30, loggedIn: false, user: null
  };
  var lastTimeText = '', lastWpmText = '', lastAccText = '', lastComboText = '';
  var rafTick = 0, lastHudAt = 0;
  var soundOn = false, fxOn = true;
  var composing = false;
  var caretLineY = -1;

  /* 站点（后台）下发的打字页设置 + 访客自己的覆盖 */
  var siteTyping = { background: 'aurora', glow: 45, fontSize: 27, lockIME: true, allowArticles: true, allowFontSize: true };
  var userBg = '';        // '' = 跟随后台
  var userFont = 0;       // 0 = 跟随后台
  var savedArticle = '';  // 上次用过的文章，刷新后还能接着打
  var lastImeWarn = 0;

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
    if (mode === 'zh-sentence') {
      if (!zhSentenceQueue.length) {
        zhSentenceQueue = pick(ZH_SENTENCES).slice();
        zhSentencePos = 0;
      }
      var pair = zhSentenceQueue.shift();
      zhSentencePos++;
      return {
        text: pair[1],
        han: pair[0],
        // 同一句内的拼音连续输入；新句子开头补一个空格，句与句才分得开。
        gap: zhSentencePos > 1 ? false : tokenCount > 0
      };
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

      // 词与词之间补一个空格字符；中文单句内部不补，句首才补。
      if (tokenCount > 0 && t.gap !== false) {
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
  /* 不能用 offsetLeft/offsetTop：拼音模式的 .ty-unit.han 是 position:relative，
     .ch 的 offsetParent 因此变成词卡本身，每个词都会从 0 重新计数，
     光标就会跳回词首或第一行。统一走 getBoundingClientRect，再换算到
     滚动容器的内容坐标。 */
  function contentRect(el) {
    var r = el.getBoundingClientRect();
    var lr = els.lines.getBoundingClientRect();
    return {
      x: r.left - lr.left + els.lines.scrollLeft,
      y: r.top - lr.top + els.lines.scrollTop,
      w: r.width,
      h: r.height
    };
  }

  function caretAnchor(index) {
    var c = chars[index];
    if (!c) return null;

    /* 空格是一个空内容的 inline-block，高度为 0，没法当锚点。空格本身
       没有可见字形，直接锚定到前一个字的右缘：敲下空格之前，光标应紧贴
       已打完的单词；敲下之后 idx 到下一个词，光标才跨过空格。
       只有行首空格没有前字时才用后一个字的左缘。 */
    if (c.ch === ' ') {
      var prev = null, next = null;
      for (var j = index - 1; j >= 0; j--) {
        if (chars[j].ch !== ' ') { prev = chars[j]; break; }
      }
      if (prev) {
        var pr = contentRect(prev.el);
        return { x: pr.x + pr.w, y: pr.y, h: pr.h, edge: 'right' };
      }
      for (var i = index + 1; i < chars.length; i++) {
        if (chars[i].ch !== ' ') { next = chars[i]; break; }
      }
      if (next) {
        var nr = contentRect(next.el);
        return { x: nr.x, y: nr.y, h: nr.h, edge: 'left' };
      }
    }

    var own = contentRect(c.el);
    return { x: own.x, y: own.y, w: own.w, h: own.h, edge: 'left' };
  }

  function moveCaret() {
    var caret = els.caret;
    if (!chars.length) { caret.classList.remove('ready'); return; }

    var atEnd = idx >= chars.length;
    var anchor = caretAnchor(Math.min(idx, chars.length - 1));
    if (!anchor) { caret.classList.remove('ready'); return; }
    var h = Math.round(anchor.h * 0.92) || 26;
    var x = anchor.edge === 'right' ? anchor.x : anchor.x + (atEnd ? anchor.w || 0 : 0);
    var y = anchor.y + (anchor.h - h) / 2;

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
    var near = anchor.y + anchor.h;
    var view = els.lines.clientHeight;
    if (near > els.lines.scrollTop + view - 8) {
      els.lines.scrollTop = Math.max(0, anchor.y - view / 2);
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
    for (var i = 0; i < v.length; i++) {
      // 只接受 ASCII：中文/表情即使被输入法提交也跟着丢弃，不污染进度
      if (v.charCodeAt(i) > 126) { warnIME(); continue; }
      typeChar(v[i]);
    }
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
    lastResult = {
      mode: mode,
      cpm: s.cpm,
      accuracy: s.acc,
      combo: maxCombo,
      elapsedMs: Math.round(elapsedMs)
    };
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

    if (pk.active) {
      els.trTitle.textContent = '已交卷';
      els.trSub.textContent = '等待对手完成；双方都交卷后按 CPM 判定胜负。';
      if (els.trSaveRow) els.trSaveRow.hidden = true;
      pkSubmit(lastResult);
    } else {
      if (els.trSaveRow) els.trSaveRow.hidden = false;
      if (els.trPublic) els.trPublic.checked = false;
      if (els.trSaveState) els.trSaveState.textContent = '默认只存本机；公开榜需登录 ZF 语音';
      els.trTitle.textContent = isNew && s.cpm > 0 ? '新纪录' : '本局结束';
      els.trSub.textContent = isNew && s.cpm > 0
        ? '比之前的自己更快了，保持这个手感。'
        : (best ? '本机最佳 ' + best + ' 字/分，继续逼近它。' : '保持节奏，下一局会更稳。');
    }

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
    zhSentenceQueue = [];
    zhSentencePos = 0;
    customIdx = 0;
    lastResult = null;
    lastWpmText = lastAccText = lastComboText = lastTimeText = '';
    cancelAnimationFrame(rafTick);
    rafTick = 0;

    els.result.classList.remove('show');
    els.stage.classList.remove('live');
    els.caret.classList.remove('ready');
    els.lines.scrollTop = 0;
    clearStage();

    if (els.emptyHint) els.emptyHint.hidden = true;

    // PK 只打服务端下发的固定内容，不再本地续词。
    if (pk.active && pk.content && pk.content.tokens) {
      appendTokens(pk.content.tokens);
      updateHud(true);
      moveCaret();
      focusInput();
      return;
    }

    /* 文章模式没有可用内容：占位提示，不渲染兜底词 */
    if (customEmpty()) {
      if (els.emptyHint) els.emptyHint.hidden = false;
      updateHud(true);
      moveCaret();
      focusInput();
      return;
    }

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
    // 中文模式行距更松，让「汉字提示」明显属于它下面那行拼音
    els.lines.classList.toggle('han-mode', mode === 'pinyin' || mode === 'zh-sentence');
  }

  function setMode(next) {
    if (!next || pk.active || pk.pending) return;
    if (next === 'custom' && siteTyping.allowArticles === false) next = 'words';
    var enteringArticles = next === 'custom' && mode !== 'custom';
    mode = next;
    // 第一次进「文章」还没有内容：直接放第一篇，别让舞台堆满 type
    if (mode === 'custom' && !customTokens.length && ARTICLES.length) useArticle(0, true);
    syncChips();
    savePref();
    restart();
    if (enteringArticles && els.custom && els.custom.scrollIntoView) {
      try { els.custom.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
    }
  }

  function setDuration(next) {
    duration = Number(next);
    syncChips();
    savePref();
    restart();
  }

  function savePref() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        mode: mode, duration: duration, sound: soundOn, fx: fxOn, bg: userBg, font: userFont,
        article: String((els.customText && els.customText.value) || '').slice(0, 4000)
      }));
    } catch (_) {}
  }
  function loadPref() {
    try {
      var p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {};
      if (['pinyin', 'zh-sentence', 'words', 'sentence', 'symbol', 'custom'].indexOf(p.mode) >= 0) mode = p.mode;
      if ([15, 30, 60, 0].indexOf(Number(p.duration)) >= 0) duration = Number(p.duration);
      soundOn = !!p.sound;
      if (typeof p.fx === 'boolean') fxOn = p.fx;
      if (typeof p.bg === 'string') userBg = p.bg;
      if (Number.isInteger(p.font) && p.font >= 16 && p.font <= 44) userFont = p.font;
      if (typeof p.article === 'string') savedArticle = p.article;
    } catch (_) {}
  }

  /* ── 外观设置：背景风格 / 字号 / 输入法锁 ──────────────────── */
  var BG_LIST = ['aurora', 'grid', 'stars', 'scan', 'gradient', 'plain'];

  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { els.toast.classList.remove('show'); }, 2600);
  }

  function paintBgSwatches(active) {
    if (!els.bgRow) return;
    Array.prototype.forEach.call(els.bgRow.querySelectorAll('[data-bg]'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.bg === active));
    });
  }
  function applyBg(name) {
    var bg = BG_LIST.indexOf(name) >= 0 ? name : 'aurora';
    document.body.dataset.tyBg = bg;
    paintBgSwatches(bg);
  }
  function chooseBg(name) {
    userBg = name;
    applyBg(name);
    savePref();
  }

  function paintFont(size) {
    if (!els.fontVal) return;
    els.fontVal.textContent = String(size);
  }
  function applyFont(size) {
    var px = Math.max(16, Math.min(44, Number(size) || 27));
    document.documentElement.style.setProperty('--ty-font', px + 'px');
    paintFont(px);
    requestAnimationFrame(moveCaret);
    return px;
  }
  function chooseFont(size) {
    userFont = applyFont(size);
    savePref();
  }

  function applySiteTyping(next) {
    if (!next || typeof next !== 'object') return;
    var t = Object.assign({}, siteTyping, next);
    siteTyping = t;

    applyBg(userBg || t.background);
    document.documentElement.style.setProperty('--ty-glow', (Math.max(0, Math.min(100, Number(t.glow))) / 100).toFixed(2));
    applyFont(userFont || t.fontSize);

    // 后台关掉「文章」模式时，把入口收起并切回英文单词
    var allowArticles = t.allowArticles !== false;
    if (els.modeCustom) els.modeCustom.hidden = !allowArticles;
    if (!allowArticles && mode === 'custom') { mode = 'words'; syncChips(); restart(); }

    // 后台关掉「访客调字号」时，隐藏字号步进
    if (els.fontRow) els.fontRow.hidden = t.allowFontSize === false;

    els.input.setAttribute('data-lock-ime', t.lockIME === false ? '0' : '1');
  }

  function imeBlocked() {
    return siteTyping.lockIME !== false;
  }
  function warnIME() {
    var now = Date.now();
    if (now - lastImeWarn < 3000) return;
    lastImeWarn = now;
    toast('已锁定英文输入：请把输入法切到英文（或按 Shift）再继续');
  }

  /* ── 事件绑定 ─────────────────────────────────────────────── */
  els.input.addEventListener('compositionstart', function () {
    composing = true;
    if (!imeBlocked()) return;
    // 中文输入法会先进入候选状态：直接清空并提示，不让它污染进度
    els.input.value = '';
    warnIME();
  });
  els.input.addEventListener('compositionend', function () {
    composing = false;
    if (imeBlocked()) { els.input.value = ''; return; }
    consumeInput();
  });
  els.input.addEventListener('input', function () { if (!composing) consumeInput(); });
  els.input.addEventListener('beforeinput', function (e) {
    if (imeBlocked() && e.inputType === 'insertCompositionText') e.preventDefault();
  });
  els.input.addEventListener('keydown', function (e) {
    if (e.isComposing && imeBlocked()) { e.preventDefault(); warnIME(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); backspace(); }
  });

  function modeOrder() {
    var list = ['pinyin', 'zh-sentence', 'words', 'sentence', 'symbol', 'custom'];
    return siteTyping.allowArticles === false ? list.filter(function (m) { return m !== 'custom'; }) : list;
  }
  function nextMode() {
    var order = modeOrder();
    setMode(order[(order.indexOf(mode) + 1) % order.length]);
  }

  document.addEventListener('keydown', function (e) {
    var inCustom = e.target === els.customText;
    if (pk.active || pk.pending) {
      if (e.key === 'Escape') e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      if (inCustom) { els.customText.blur(); return; }
      e.preventDefault();
      restart();
      return;
    }
    if (e.key === 'Tab' && !inCustom) {
      e.preventDefault();
      nextMode();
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
  $('#ty-next-mode').addEventListener('click', nextMode);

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

  /* 文章：预设一键套用 + 导入 txt */
  function tokensFromText(text) {
    return String(text || '').trim().split(/\s+/).filter(Boolean).slice(0, 600);
  }

  function paintArticleChips(active) {
    if (!els.articles) return;
    Array.prototype.forEach.call(els.articles.querySelectorAll('button'), function (x) {
      x.setAttribute('aria-pressed', String(x.dataset.article === String(active)));
    });
  }

  function useArticle(i, silent) {
    var item = ARTICLES[i];
    if (!item) return;
    els.customText.value = item.text;
    customTokens = tokensFromText(item.text);
    paintArticleChips(i);
    if (!silent) {
      if (mode !== 'custom') { mode = 'custom'; syncChips(); }
      restart();
      focusInput();
      toast('已载入《' + item.name + '》，在下方还能换一篇');
    }
  }

  function renderArticles() {
    if (!els.articles) return;
    els.articles.replaceChildren();
    ARTICLES.forEach(function (item, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.name;
      b.dataset.article = String(i);
      b.addEventListener('click', function () { useArticle(i); savePref(); });
      els.articles.appendChild(b);
    });
    if (!ARTICLES.length) {
      var hint = document.createElement('div');
      hint.className = 'ty-empty-hint inline';
      hint.textContent = '暂无可用文章，可在下方粘贴自定义文本。';
      els.articles.appendChild(hint);
    }
  }

  function applyCustomText() {
    var text = String(els.customText.value || '').trim();
    customTokens = text ? tokensFromText(text) : ['hello', 'world', 'typing', 'practice'];
    paintArticleChips(-1);
    if (mode !== 'custom') { mode = 'custom'; syncChips(); }
    savePref();
    restart();
    els.customText.blur();
    focusInput();
  }

  renderArticles();

  $('#ty-custom-apply').addEventListener('click', applyCustomText);

  if (els.customFile) {
    els.customFile.addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = '';
      if (!file) return;
      if (file.size > 200 * 1024) { toast('文件太大了，建议 200KB 以内'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var text = String(reader.result || '').replace(/\r/g, '').trim().slice(0, 40000);
        if (!text) { toast('这个文件里没有可用的文本'); return; }
        els.customText.value = text;
        applyCustomText();
        toast('已导入 ' + file.name);
      };
      reader.onerror = function () { toast('读取文件失败了'); };
      reader.readAsText(file, 'utf-8');
    });
  }

  /* 外观浮层：背景 + 字号 */
  if (els.bgRow) {
    els.bgRow.addEventListener('click', function (e) {
      var b = e.target.closest('[data-bg]');
      if (!b) return;
      chooseBg(b.dataset.bg);
    });
  }
  if (els.fontRow) {
    els.fontRow.addEventListener('click', function (e) {
      var id = e.target.id;
      var current = userFont || siteTyping.fontSize;
      if (id === 'ty-font-inc') chooseFont(current + 2);
      else if (id === 'ty-font-dec') chooseFont(current - 2);
      else if (id === 'ty-font-reset') { userFont = 0; applyFont(siteTyping.fontSize); savePref(); }
    });
  }

  // 点浮层外面收起
  document.addEventListener('mousedown', function (e) {
    var panel = els.stylePanel;
    if (!panel || !panel.open) return;
    if (!panel.contains(e.target)) panel.open = false;
  });

  // 后台设置一变（切主题/保存站点设置），打字页立刻跟着变
  document.addEventListener('zfsn:appearance', function (e) {
    if (e.detail && e.detail.typing) applySiteTyping(e.detail.typing);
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

  /* ── PK 对战 / 公开战绩 ───────────────────────────────────── */
  var PK_MODES = ['pinyin', 'zh-sentence', 'words', 'sentence'];
  var PK_LABELS = { pinyin: '中文单词', 'zh-sentence': '中文单句', words: '英文单词', sentence: '英文单句' };

  function pkSetStatus(text) {
    if (els.pkStatus) els.pkStatus.textContent = text;
  }

  function pkShow(show) {
    if (!els.pkPanel) return;
    els.pkPanel.hidden = !show;
    if (show) {
      pkRenderModes();
      pkRenderSession();
    }
  }

  function pkRenderModes() {
    if (!els.pkMode) return;
    els.pkMode.replaceChildren();
    PK_MODES.forEach(function (m) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ty-chip slim';
      b.textContent = PK_LABELS[m];
      b.dataset.pkMode = m;
      b.setAttribute('aria-pressed', String(mode === m));
      b.addEventListener('click', function () {
        if (pk.pending || pk.active) return;
        setMode(m);
        pkRenderModes();
      });
      els.pkMode.appendChild(b);
    });
  }

  function pkRenderSession() {
    if (!els.pkLogin) return;
    els.pkLogin.hidden = !!pk.loggedIn;
    if (els.pkStart) els.pkStart.disabled = !!pk.pending;
    if (els.pkCancel) els.pkCancel.hidden = !pk.pending;
    if (els.pkVs && !pk.active && !pk.matchId) els.pkVs.hidden = true;
  }

  async function pkCheckSession() {
    try {
      var res = await fetch('/api/games/session', { credentials: 'include', headers: { accept: 'application/json' } });
      var data = await res.json();
      pk.loggedIn = !!(data && data.ok && data.loggedIn);
      pk.user = data && data.user || null;
    } catch (_) {
      pk.loggedIn = false;
      pk.user = null;
    }
    pkRenderSession();
    return pk.loggedIn;
  }

  function pkReset(keepPanel) {
    if (pk.ws) {
      try { pk.ws.onclose = null; pk.ws.close(); } catch (_) {}
      pk.ws = null;
    }
    pk.active = false;
    pk.pending = false;
    pk.begun = false;
    pk.submitted = false;
    pk.matchId = '';
    pk.content = null;
    pk.opponent = null;
    if (els.pkStart) { els.pkStart.disabled = false; els.pkStart.textContent = '开始匹配'; }
    if (els.pkCancel) els.pkCancel.hidden = true;
    if (!keepPanel) pkSetStatus('准备匹配同一模式的对手');
  }

  function pkOpenSocket() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var ws;
    try {
      ws = new WebSocket(proto + '//' + location.host + '/api/games/pk/ws');
    } catch (_) {
      pkSetStatus('当前浏览器无法建立 PK 连接');
      return;
    }
    pk.ws = ws;
    ws.onopen = function () {
      ws.send(JSON.stringify({ type: 'join', game: 'typing', mode: pk.mode }));
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      pkOnMessage(msg);
    };
    ws.onclose = function () {
      if (pk.active && !pk.submitted) {
        pkSetStatus('连接已断开，本局按弃权处理');
        pk.active = false;
      } else if (pk.pending) {
        pkSetStatus('匹配连接已断开，请重试');
      }
      pk.pending = false;
      pkRenderSession();
    };
    ws.onerror = function () {
      if (!pk.active) pkSetStatus('PK 连接失败，请确认已登录 ZF 语音');
    };
  }

  function pkStart() {
    if (pk.pending || pk.active) return;
    pkCheckSession().then(function (logged) {
      if (!logged) {
        pkSetStatus('请先登录 ZF 语音，再开始 PK');
        return;
      }
      if (PK_MODES.indexOf(mode) < 0) setMode('pinyin');
      pk.mode = PK_MODES.indexOf(mode) >= 0 ? mode : 'pinyin';
      pkReset(true);
      pk.pending = true;
      pkSetStatus('正在匹配 ' + PK_LABELS[pk.mode] + ' 对手…');
      if (els.pkStart) { els.pkStart.disabled = true; els.pkStart.textContent = '匹配中…'; }
      if (els.pkCancel) els.pkCancel.hidden = false;
      if (els.pkVs) els.pkVs.hidden = true;
      pkOpenSocket();
    });
  }

  function pkBeginRound() {
    if (!pk.active || pk.begun) return;
    pk.begun = true;
    pk.savedDuration = duration;
    duration = 0;
    syncChips();
    pkShow(false);
    restart();
    pkSetStatus('对局开始，打完自动交卷');
    focusInput();
  }

  function pkSubmit(result) {
    if (!pk.active || pk.submitted) return;
    pk.submitted = true;
    if (els.pkMeScore) els.pkMeScore.textContent = result.cpm + ' CPM · ' + result.accuracy + '%';
    pkSetStatus('已交卷，等待对手完成…');
    if (pk.ws && pk.ws.readyState === 1) {
      pk.ws.send(JSON.stringify({ type: 'result', result: result }));
    }
  }

  function pkOnMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'queued') {
      pk.pending = true;
      pkSetStatus('匹配中 · 当前在线 ' + (msg.online || 1) + ' 人');
      if (els.pkCancel) els.pkCancel.hidden = false;
      return;
    }
    if (msg.type === 'matched') {
      pk.pending = false;
      pk.active = true;
      pk.begun = false;
      pk.submitted = false;
      pk.matchId = msg.matchId || '';
      pk.content = msg.content || null;
      pk.opponent = msg.opponent || null;
      if (els.pkCancel) els.pkCancel.hidden = true;
      if (els.pkVs) els.pkVs.hidden = false;
      if (els.pkMe) els.pkMe.textContent = (pk.user && (pk.user.displayName || pk.user.username)) || '你';
      if (els.pkOp) els.pkOp.textContent = pk.opponent ? (pk.opponent.displayName || '对手') : '对手';
      if (els.pkMeScore) els.pkMeScore.textContent = '准备中';
      if (els.pkOpScore) els.pkOpScore.textContent = '准备中';
      pkSetStatus('找到对手，倒计时后开始');
      var delay = Math.max(0, Number(msg.startAt) - Date.now());
      setTimeout(pkBeginRound, delay);
      return;
    }
    if (msg.type === 'start') {
      pkBeginRound();
      return;
    }
    if (msg.type === 'result_saved') {
      pkSetStatus(msg.waiting ? '已交卷，等待对手完成…' : '双方已交卷，正在结算');
      return;
    }
    if (msg.type === 'opponent_submitted') {
      if (els.pkOpScore) els.pkOpScore.textContent = '已交卷';
      pkSetStatus('对手已交卷，等待结算');
      return;
    }
    if (msg.type === 'finish') {
      pkFinish(msg);
      return;
    }
    if (msg.type === 'error') {
      pkSetStatus(msg.message || 'PK 服务返回错误');
    }
  }

  function pkFinish(msg) {
    var saved = pk.savedDuration || 30;
    pk.active = false;
    pk.pending = false;
    pk.begun = false;
    pk.submitted = false;
    duration = saved;
    syncChips();
    pkShow(true);
    if (els.pkVs) els.pkVs.hidden = false;
    var players = Array.isArray(msg.players) ? msg.players : [];
    var me = null, op = null;
    players.forEach(function (p) {
      if (pk.user && p.id === pk.user.id) me = p;
      else if (!op) op = p;
    });
    if (!me) me = players[0] || null;
    if (!op) op = players[1] || null;
    if (els.pkMe && me) els.pkMe.textContent = me.displayName || '你';
    if (els.pkOp && op) els.pkOp.textContent = op.displayName || '对手';
    if (els.pkMeScore && me) {
      els.pkMeScore.textContent = me.metrics ? (Math.round(me.metrics.cpm) + ' CPM · ' + Math.round(me.metrics.accuracy) + '%') : '—';
    }
    if (els.pkOpScore && op) {
      els.pkOpScore.textContent = op.metrics ? (Math.round(op.metrics.cpm) + ' CPM · ' + Math.round(op.metrics.accuracy) + '%') : '—';
    }
    var outcome = msg.outcome || '';
    pkSetStatus(outcome === 'win' ? '你赢了 · 战绩已记录' : outcome === 'loss' ? '这局输了 · 再来一次' : '平局 · 双方都很快');
    if (els.pkStart) els.pkStart.textContent = '再来一局';
    if (pk.ws) {
      try { pk.ws.close(); } catch (_) {}
      pk.ws = null;
    }
  }

  function pkCancel() {
    if (pk.ws && pk.ws.readyState === 1) {
      try { pk.ws.send(JSON.stringify({ type: 'leave' })); } catch (_) {}
    }
    var wasActive = pk.active;
    pkReset(false);
    if (wasActive) {
      duration = pk.savedDuration || 30;
      syncChips();
      restart();
    }
    if (els.pkStart) els.pkStart.textContent = '开始匹配';
    pkSetStatus('已取消，随时可以重新匹配');
    pkRenderSession();
  }

  function pkClose() {
    if (pk.active || pk.pending) pkCancel();
    pkShow(false);
  }

  function saveSoloRecord() {
    if (pk.active || !lastResult) return;
    if (!els.trPublic || !els.trPublic.checked) {
      if (els.trSaveState) els.trSaveState.textContent = '未勾选公开：本局只保留在本机';
      toast('未勾选公开榜，本机最佳已保存');
      return;
    }
    pkCheckSession().then(function (logged) {
      if (!logged) {
        if (els.trSaveState) els.trSaveState.textContent = '请先登录 ZF 语音，再保存到公开榜';
        toast('公开榜需要登录 ZF 语音');
        return;
      }
      var variant = (mode === 'pinyin' || mode === 'zh-sentence') ? 'zh' : 'en';
      fetch('/api/games/records', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          game: 'typing', mode: mode, variant: variant, difficulty: '',
          cpm: lastResult.cpm, accuracy: lastResult.accuracy,
          combo: lastResult.combo, elapsedMs: lastResult.elapsedMs
        })
      }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || !d.ok) throw new Error(d && d.error || '保存失败');
        if (els.trSaveState) els.trSaveState.textContent = '已保存到公开榜，可在「战绩」查看';
        toast('战绩已保存');
      }).catch(function (e) {
        if (els.trSaveState) els.trSaveState.textContent = e.message || '保存失败，请稍后再试';
        toast(e.message || '保存战绩失败');
      });
    });
  }

  if (els.pkStart) els.pkStart.addEventListener('click', pkStart);
  if (els.pkCancel) els.pkCancel.addEventListener('click', pkCancel);
  if (els.pkClose) els.pkClose.addEventListener('click', pkClose);
  var pkOpenBtn = document.getElementById('ty-pk-open');
  if (pkOpenBtn) {
    pkOpenBtn.addEventListener('click', function () {
      pkShow(true);
      pkCheckSession();
    });
  }
  if (els.pkPanel) {
    els.pkPanel.addEventListener('click', function (e) {
      if (e.target === els.pkPanel) pkClose();
    });
  }
  if (els.trSave) els.trSave.addEventListener('click', saveSoloRecord);

  /* 初始化时先静默拿一次登录态，但不强弹登录框。 */
  pkCheckSession();


  loadPref();
  if (savedArticle) {
    els.customText.value = savedArticle;
    customTokens = tokensFromText(savedArticle);
  }
  els.soundBtn.setAttribute('aria-pressed', String(soundOn));
  els.fxBtn.setAttribute('aria-pressed', String(fxOn));
  syncChips();
  // 先用站点默认值把背景/字号铺好，接口回来后再覆盖（离线也不至于没样式）
  applySiteTyping((window.ZFSNSiteSettings && window.ZFSNSiteSettings.siteDefaults.typing) || siteTyping);

  // 站点主题：跟随后台默认与访客选择；拿不到接口时退回经典主题
  if (window.ZFSNAppearance) {
    if (!document.documentElement.dataset.theme) document.documentElement.dataset.theme = 'classic';
    fetch('/api/appearance', { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.settings) return;
        if (d.settings.typing) applySiteTyping(d.settings.typing);
        window.ZFSNAppearance.setSite(d.settings);
      })
      .catch(function () { /* 离线就用经典配色 */ });
  }

  if (mode === 'custom' && !customTokens.length && ARTICLES.length) useArticle(0, true);

  restart();
  setTimeout(focusInput, 120);
})();
