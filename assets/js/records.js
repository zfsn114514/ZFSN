/* 战绩榜：分页、筛选和渲染都在浏览器端做，服务端只返回最多 50 条。 */
(function () {
  'use strict';
  var state = { game: 'typing', period: 'all', mode: '', difficulty: '', records: [], matches: [] };
  /* 重试动作：默认重走 load()；会话检查失败后可被替换成重新走初始化流程 */
  var retryAction = load;
  var MODE_LABEL = {
    pinyin: '中文单词', 'zh-words': '中文单词', 'zh-sentence': '中文单句',
    words: '英文单词', 'en-words': '英文单词', sentence: '英文单句', 'en-sentence': '英文单句'
  };
  var MS_LABEL = { beginner: '初级', intermediate: '中级', expert: '高级', custom: '自定义' };

  function $(id) { return document.getElementById(id); }
  function text(el, v) { if (el) el.textContent = v == null ? '' : String(v); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function fetchJSON(url, opt) {
    return fetch(url, Object.assign({ credentials: 'include', headers: { accept: 'application/json' } }, opt || {}))
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, data: d }; }); });
  }

  function timeText(ms) {
    var n = Math.max(0, Number(ms) || 0) / 1000;
    if (n < 60) return n.toFixed(1) + 's';
    var m = Math.floor(n / 60);
    return m + 'm ' + (n % 60).toFixed(1) + 's';
  }
  function dateText(ts) {
    if (!ts) return '';
    try { return new Date(ts).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }); }
    catch (_) { return ''; }
  }
  function labelFor(r) {
    if (r.game === 'minesweeper') return MS_LABEL[r.difficulty] || r.difficulty || '扫雷';
    return MODE_LABEL[r.mode] || r.mode || '打字';
  }
  function userInitial(name) {
    name = String(name || 'Z').trim();
    return name ? name.slice(0, 1).toUpperCase() : 'Z';
  }

  function renderUser(user) {
    if (!user) return;
    var box = $('rc-user');
    if (box) box.hidden = false;
    text($('rc-name'), user.displayName || user.username || 'ZFSN 玩家');
    var av = $('rc-avatar');
    if (av) {
      av.textContent = userInitial(user.displayName || user.username);
      av.style.background = 'linear-gradient(145deg,' + (user.avatarColor || '#ff2d4a') + ',#4b0a16)';
    }
  }

  function gameBack(game) {
    if (game === 'minesweeper') return { href: '/minesweeper/', label: '← 扫雷' };
    return { href: '/typing/', label: '← 打字练习' };
  }

  function syncLoginNext() {
    var login = $('rc-login');
    if (!login) return;
    try {
      var u = new URL(login.getAttribute('href') || '/voice/login/?next=/records/', location.origin);
      u.searchParams.set('next', location.pathname + location.search);
      login.href = u.pathname + u.search;
    } catch (_) {}
  }

  function syncLocationState(writeUrl) {
    var back = $('rc-back');
    if (back) {
      var info = gameBack(state.game);
      back.href = info.href;
      back.textContent = info.label;
    }
    if (writeUrl) {
      try {
        var url = new URL(location.href);
        url.searchParams.set('game', state.game);
        if (state.game === 'minesweeper') url.searchParams.delete('mode');
        else url.searchParams.delete('difficulty');
        if (location.pathname + location.search !== url.pathname + url.search) {
          history.replaceState(null, '', url.pathname + url.search + url.hash);
        }
      } catch (_) {}
    }
    syncLoginNext();
  }

  function renderTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-game]'), function (b) {
      b.setAttribute('aria-selected', String(b.dataset.game === state.game));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-period]'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.period === state.period));
    });
  }

  function buildFilters() {
    var box = $('rc-filter');
    if (!box) return;
    box.replaceChildren();
    var items = state.game === 'typing'
      ? [{ v: '', t: '全部模式' }, { v: 'pinyin', t: '中文单词' }, { v: 'zh-sentence', t: '中文单句' }, { v: 'words', t: '英文单词' }, { v: 'sentence', t: '英文单句' }]
      : [{ v: '', t: '全部难度' }, { v: 'beginner', t: '初级' }, { v: 'intermediate', t: '中级' }, { v: 'expert', t: '高级' }, { v: 'custom', t: '自定义' }];
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.t;
      b.dataset.value = it.v;
      b.setAttribute('aria-pressed', String((state.game === 'typing' ? state.mode : state.difficulty) === it.v));
      b.addEventListener('click', function () {
        if (state.game === 'typing') state.mode = it.v; else state.difficulty = it.v;
        buildFilters();
        load();
      });
      box.appendChild(b);
    });
    var note = $('rc-board-note');
    if (note) note.textContent = state.game === 'typing' ? '按 CPM 排序' : '按通关用时排序';
  }

  function renderBoard() {
    var table = $('rc-table');
    if (!table) return;
    table.replaceChildren();
    var head = document.createElement('div');
    head.className = 'rc-row head';
    head.innerHTML = '<span class="rank">#</span><span>玩家</span><span class="rc-score">成绩</span><span class="rc-acc">准确率</span><span class="rc-meta">模式 / 日期</span>';
    table.appendChild(head);
    if (!state.records.length) {
      var empty = document.createElement('div');
      empty.className = 'rc-empty';
      empty.textContent = state.game === 'typing' ? '还没有公开打字成绩。完成一局并勾选「保存到公开榜」试试。' : '还没有公开扫雷成绩。完成一局并勾选「保存到公开榜」试试。';
      table.appendChild(empty);
      return;
    }
    state.records.forEach(function (r, i) {
      var row = document.createElement('div');
      row.className = 'rc-row';
      row.innerHTML =
        '<span class="rank">' + (i + 1) + '</span>' +
        '<span class="rc-player"><span class="rc-dot" style="--c:' + esc(r.player.avatarColor || '#ff2d4a') + '">' + esc(userInitial(r.player.displayName)) + '</span><b>' + esc(r.player.displayName) + '</b></span>' +
        '<span class="rc-score">' + (r.game === 'minesweeper' ? esc(timeText(r.score)) : Math.round(r.score) + '<small>CPM</small>') + '</span>' +
        '<span class="rc-acc rc-meta">' + Math.round(r.accuracy || 0) + '%</span>' +
        '<span class="rc-meta">' + esc(labelFor(r)) + ' · ' + esc(dateText(r.createdAt)) + '</span>';
      table.appendChild(row);
    });
  }

  function renderMatches() {
    var box = $('rc-matches');
    if (!box) return;
    box.replaceChildren();
    if (!state.matches.length) {
      var empty = document.createElement('div');
      empty.className = 'rc-empty';
      empty.textContent = '还没有已结算的 PK 对局。';
      box.appendChild(empty);
      return;
    }
    state.matches.forEach(function (m) {
      var players = m.players || [];
      var winner = players.find(function (p) { return p.id === m.winnerId; });
      var row = document.createElement('div');
      row.className = 'rc-match';
      var names = players.map(function (p) { return p.displayName || '玩家'; }).join(' vs ');
      row.innerHTML =
        '<div class="rc-match-names"><b>' + esc(names) + '</b></div>' +
        '<span class="rc-match-win">' + (winner ? '胜 · ' + esc(winner.displayName) : '平局') + '</span>' +
        '<span class="rc-match-sub">' + esc(m.game === 'minesweeper' ? ('扫雷 · ' + (MS_LABEL[m.difficulty] || m.difficulty || '')) : ('打字 · ' + (MODE_LABEL[m.mode] || m.mode))) + ' · ' + esc(dateText(m.endedAt || m.createdAt)) + '</span>';
      box.appendChild(row);
    });
  }

  function setStatus(msg) {
    var el = $('rc-status');
    if (!el) return;
    if (msg) { el.hidden = false; el.textContent = msg; }
    else { el.hidden = true; el.textContent = ''; }
  }

  function renderLoading() {
    var t = $('rc-table');
    if (t) {
      t.replaceChildren();
      var d = document.createElement('div');
      d.className = 'rc-loading';
      d.textContent = '正在加载战绩…';
      t.appendChild(d);
    }
    var m = $('rc-matches');
    if (m) {
      m.replaceChildren();
      var dm = document.createElement('div');
      dm.className = 'rc-loading';
      dm.textContent = '正在加载对局…';
      m.appendChild(dm);
    }
  }

  function renderError(msg) {
    var t = $('rc-table');
    if (t) {
      t.replaceChildren();
      var e = document.createElement('div');
      e.className = 'rc-error';
      e.textContent = msg || '读取战绩失败，请稍后重试。';
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'rc-btn primary';
      b.textContent = '重试';
      b.addEventListener('click', function () { retryAction(); });
      e.appendChild(b);
      t.appendChild(e);
    }
    var m = $('rc-matches');
    if (m) {
      m.replaceChildren();
      var em = document.createElement('div');
      em.className = 'rc-error';
      em.textContent = '最近对局暂时不可用。';
      m.appendChild(em);
    }
  }

  function load() {
    setStatus('正在加载战绩…');
    renderLoading();
    var q = new URLSearchParams();
    q.set('game', state.game);
    q.set('period', state.period);
    if (state.game === 'typing' && state.mode) q.set('mode', state.mode);
    if (state.game === 'minesweeper' && state.difficulty) q.set('difficulty', state.difficulty);
    var mq = new URLSearchParams();
    mq.set('game', state.game);
    mq.set('limit', '12');
    fetchJSON('/api/games/leaderboard?' + q.toString()).then(function (r) {
      if (r.status === 401) { showGate(r.data && r.data.error); return; }
      if (!r.data || !r.data.ok) throw new Error(r.data && r.data.error || '读取战绩失败');
      state.records = r.data.records || [];
      return fetchJSON('/api/games/matches?' + mq.toString());
    }).then(function (r) {
      if (!r) return;
      if (r.status === 401) { showGate(r.data && r.data.error); return; }
      state.matches = (r.data && r.data.matches) || [];
      renderBoard();
      renderMatches();
      setStatus(state.records.length || state.matches.length ? '' : '当前榜单暂无公开成绩。');
    }).catch(function (e) {
      setStatus('加载失败');
      renderError(e.message || '读取战绩失败，请稍后重试。');
    });
  }

  function showGate(msg) {
    var gate = $('rc-gate');
    var content = $('rc-content');
    if (gate) gate.hidden = false;
    if (content) content.hidden = true;
    var p = gate && gate.querySelector('p');
    if (p && msg) p.textContent = msg + '。登录 ZF 语音后，公开榜与 PK 都会使用这个身份。';
  }

  /* 临时失败（网络 / 5xx / 超时）：展示错误态 + 重试，不落到登录门 */
  function showContentError(msg) {
    var gate = $('rc-gate'), content = $('rc-content');
    if (gate) gate.hidden = true;
    if (content) content.hidden = false;
    renderError(msg);
  }

  function bootSession() {
    setStatus('正在检查登录状态…');
    fetchJSON('/api/games/session').then(function (r) {
      var d = r.data || {};
      if (r.status === 401) {
        showGate(d.error || '这个页面需要登录 ZF 语音才能查看');
        return;
      }
      /* 200 但未登录 / 未 ok：保持登录门语义 */
      if (r.status === 200 && d.ok && d.loggedIn) {
        renderUser(d.user);
        $('rc-gate').hidden = true;
        $('rc-content').hidden = false;
        retryAction = load;
        load();
        return;
      }
      if (r.status === 200) {
        if (d.loginUrl && $('rc-login')) $('rc-login').href = d.loginUrl;
        syncLoginNext();
        showGate('这个页面需要登录 ZF 语音才能查看');
        return;
      }
      /* 5xx / 网关错误等临时失败：抛错进 catch，走错误态 + 重试，不落登录门 */
      throw new Error('HTTP ' + r.status);
    }).catch(function () {
      retryAction = bootSession;
      setStatus('暂时无法连接战绩服务');
      showContentError('网络连接失败，战绩服务暂时不可用。请检查网络后点击重试。');
    });
  }

  function boot() {
    var qg = new URLSearchParams(location.search).get('game');
    if (qg === 'typing' || qg === 'minesweeper') state.game = qg;
    syncLocationState(false);
    renderTabs();
    buildFilters();
    bootSession();

    Array.prototype.forEach.call(document.querySelectorAll('[data-game]'), function (b) {
      b.addEventListener('click', function () {
        state.game = b.dataset.game;
        state.mode = '';
        state.difficulty = '';
        syncLocationState(true);
        renderTabs();
        buildFilters();
        load();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-period]'), function (b) {
      b.addEventListener('click', function () {
        state.period = b.dataset.period;
        renderTabs();
        load();
      });
    });
  }

  boot();
})();
