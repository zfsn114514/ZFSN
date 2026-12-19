(function () {
  'use strict';

  /* All HTTP access lives here. Requests go through the site's own
     /api/ai/gw proxy, so the gateway session cookie stays first-party. */
  var API = {
    baseUrl: '',
    configuredHubUrl: '',
    proxyBase: '/api/ai/gw',
    endpoints: {
      health: '/health', exchange: '/auth/exchange', session: '/api/session', personas: '/api/personas',
      conversations: '/api/conversations', files: '/api/files', systemStatus: '/api/system/status'
    },
    setBaseUrl: function (value) {
      var parsed;
      try { parsed = new URL(String(value).trim()); } catch (_) { throw new Error('AI 网关地址不是有效的 http 或 https 地址'); }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('服务地址只允许 http 或 https');
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('地址不能包含账号、密码、查询参数或片段');
      this.baseUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '');
      return this.baseUrl;
    },
    fetchHubConfig: async function () {
      var response = await fetch('/api/ai/hub-config', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('AI 网关配置读取失败（HTTP ' + response.status + '）');
      var body = await response.json().catch(function () { return {}; });
      var hubUrl = String(body.hubUrl || '').trim();
      this.configuredHubUrl = hubUrl;
      /* 不再直连网关域名：手机浏览器会把它的会话 Cookie 当第三方
         Cookie 拦掉，导致“已登录却未认证”。统一走同源代理。 */
      if (hubUrl) this.baseUrl = this.proxyBase;
      return body;
    },
    configured: function () { return typeof this.baseUrl === 'string' && this.baseUrl.trim().length > 0; },
    url: function (path) { return this.baseUrl.replace(/\/$/, '') + path; },
    request: async function (path, options) {
      if (!this.configured()) throw new Error('尚未配置本地 AI 服务');
      var opts = Object.assign({ credentials: 'include' }, options || {});
      /* 普通请求 12 秒超时；上传给 60 秒；SSE 由调用方传自己的 signal，
         超时交给 stop 按钮控制。timeoutMs 只对这里的定时器生效。 */
      var timeoutMs = opts.timeoutMs == null ? 12000 : Number(opts.timeoutMs);
      var timer = null;
      if (!opts.signal && timeoutMs > 0) {
        var controller = new AbortController();
        opts.signal = controller.signal;
        timer = setTimeout(function () { controller.abort(); }, timeoutMs);
      }
      delete opts.timeoutMs;
      var response;
      try { response = await fetch(this.url(path), opts); }
      catch (error) {
        if (timer) clearTimeout(timer);
        if (error && error.name === 'AbortError') throw new Error('本地服务请求超时（12 秒）：' + path);
        if (error instanceof TypeError) throw new Error('无法连接本地 AI Server：网络或 CORS/OPTIONS 失败，请检查服务运行状态和预检配置');
        throw error;
      }
      if (timer) clearTimeout(timer);
      if (!response.ok) {
        var detail = ''; try { var body = await response.clone().json(); detail = typeof body.error === 'string' ? ': ' + body.error : typeof body.message === 'string' ? ': ' + body.message : ''; } catch (_) {}
        if (response.status === 401 || response.status === 403) throw new Error('本地 AI 会话未认证或已过期（HTTP ' + response.status + '）' + detail);
        if (response.status === 404 && path === this.endpoints.exchange) throw new Error('本地服务尚未实现 /auth/exchange（HTTP 404）');
        throw new Error('本地服务请求失败（HTTP ' + response.status + '）' + detail);
      }
      return response;
    },
    exchange: function (assertion) { return this.request(this.endpoints.exchange, jsonOptions('POST', { assertion: assertion })); },
    getJson: async function (path) { return (await this.request(path, { headers: { Accept: 'application/json' } })).json(); },
    health: function () { return this.getJson(this.endpoints.health); },
    session: function () { return this.getJson(this.endpoints.session); },
    personas: function () { return this.getJson(this.endpoints.personas); },
    conversations: function () { return this.getJson(this.endpoints.conversations); },
    systemStatus: function () { return this.getJson(this.endpoints.systemStatus); },
    stickers: function (query, limit) { return this.getJson('/api/stickers?limit=' + encodeURIComponent(String(limit || 60)) + (query ? '&q=' + encodeURIComponent(query) : '')); },
    createConversation: async function (body) { return (await this.request(this.endpoints.conversations, jsonOptions('POST', body))).json(); },
    renameConversation: async function (id, title) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id), jsonOptions('PATCH', { title: title }))).json(); },
    deleteConversation: async function (id) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id), { method: 'DELETE', headers: { Accept: 'application/json' } })).json(); },
    messages: async function (id) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/messages', { headers: { Accept: 'application/json' } })).json(); },
    send: function (id, payload, signal) { return this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/messages', jsonOptions('POST', payload, signal, 'text/event-stream')); },
    stop: async function (id) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/stop', jsonOptions('POST', {}))).json(); },
    upload: async function (file, signal) { var form = new FormData(); form.append('file', file); return (await this.request(this.endpoints.files, { method: 'POST', body: form, signal: signal, timeoutMs: 60000 })).json(); },
    fileInfo: async function (id) { return (await this.request(this.endpoints.files + '/' + encodeURIComponent(id), { headers: { Accept: 'application/json' } })).json(); },
    fileBlob: async function (id) { return (await this.request(this.endpoints.files + '/' + encodeURIComponent(id) + '?download=1', { headers: { Accept: '*/*' } })).blob(); }
  };
  function jsonOptions(method, body, signal, accept) {
    return { method: method, headers: { 'Content-Type': 'application/json', Accept: accept || 'application/json' }, body: JSON.stringify(body), signal: signal };
  }
  window.ZFSNAIHubAPI = API;


  async function voiceMe() {
    return fetch('/api/voice/me', { method: 'GET', credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async function (response) { var body = null; try { body = await response.json(); } catch (_) {} /* 站点这个接口未登录也回 200，必须看 user 是否为空 */ return response.ok && body && body.user ? { ok: true, user: body.user } : { ok: false, error: body && body.error || 'ZF 语音账号未登录' }; })
      .catch(function () { return { ok: false, error: '无法检查 ZF 语音账号状态' }; });
  }

  async function exchangeAssertion() {
    var response = await fetch('/api/voice/ai-assertion', { method: 'POST', credentials: 'include', headers: { Accept: 'application/json' } });
    var assertion = await response.json().catch(function () { return {}; });
    if (!response.ok || !assertion.assertion) throw new Error(assertion.error || '请先登录 ZF 语音');
    await API.request('/auth/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ assertion: assertion.assertion }) });
  }

  /* 自动连接：管理员配置好网关地址后，已登录用户进入页面即兑换 AI 会话，
     不再要求每个人手动填写地址或点击连接。 */
  async function connectAI(options) {
    if (state.busy.connect) return;
    state.busy.connect = true;
    setBusy(true, options && options.auto ? '正在自动连接…' : '正在兑换身份凭据…');
    clearError();
    try {
      if (!API.configured()) throw new Error('管理员尚未在后台配置本地 AI 网关地址');
      await API.health();
      await loadServerData();
      var voice = await voiceMe();
      if (!voice.ok) throw new Error('尚未登录 ZF 语音，点右上角「登录 ZF 语音」去登录');
      await exchangeAssertion();
      if (!(options && options.quiet)) toast('已连接本地 AI 服务');
      await loadServerData();
    } catch (error) {
      showError('连接或登录失败：' + (error.message || '请检查服务状态与 Tunnel 配置'));
      await loadServerData();
    } finally {
      state.busy.connect = false;
      setBusy(false);
    }
  }

  function setBusy(active, label) {
    /* 「清空当前对话」按钮已移除：每人格固定一条对话，历史一直保留。 */
    if (el['ai-connect']) {
      el['ai-connect'].disabled = active;
      el['ai-connect'].title = active ? (label || '正在连接…') : '连接 / 登录本地 AI 服务';
    }
  }

  var el = {};
  ['sidebar','sidebar-open','sidebar-close','sidebar-scrim','conversation-list','history-state','persona-list','persona-state','identity-state','identity-dot','user-info','service-status','service-label','welcome','messages','inline-error','message-input','send-button','stop-button','input-note','composer-hint','file-input','attachment-strip','composer-wrap','drop-overlay','toast','persona-chip','ai-connect'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });
  var state = { online: false, authenticated: false, session: null, hubConfig: null, personaId: null, personaName: '', personaAvatar: '', personas: [], conversationId: null, conversations: [], files: [], controller: null, generating: false, sending: false, sidebarReturnFocus: null, toastTimer: null, retry: null, busy: { connect: false, newChat: false, bootstrap: false } };
  var objectUrls = new Set();
  var MAX_FILES = 8, MAX_SIZE = 8 * 1024 * 1024;
  /* 对话附件只支持图片：本地服务会把图片交给 VLM 转成文字摘要后再对话，
     PDF/文本没有对应通道，传上去也只会 415，所以前端提前拦住。 */
  var ALLOWED_IMAGE = /^image\/(png|jpeg|webp)$/;

  /* ── 跟随主站外观 ────────────────────────────────────────────────
     独立页面不加载主站 appearance.js，这里只读同源访客偏好：
       1) localStorage `zfsn_visitor_theme_v1`（手动选择，优先）；
       2) 站点默认外观缓存 `zfsn_site_appearance_v1`；
       3) 异步问一次 /api/appearance，失败静默回退深色默认。
     只在 <html> 上落 data-theme 与 --hub-* 强调/底色，不加载主站主题 CSS。 */
  var THEME_PREF_KEY = 'zfsn_visitor_theme_v1';
  var THEME_SITE_CACHE_KEY = 'zfsn_site_appearance_v1';
  var KNOWN_THEMES = ['classic', 'cyberpunk', 'nightcity', 'deepdive', 'eldenring', 'blockcraft', 'galaxy', 'sakura'];
  function readStorage(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function themeFromStorage() {
    var pref = readStorage(THEME_PREF_KEY);
    if (KNOWN_THEMES.indexOf(pref) >= 0) return { theme: pref, accent: null, background: null };
    try {
      var cached = JSON.parse(readStorage(THEME_SITE_CACHE_KEY) || 'null');
      if (cached && KNOWN_THEMES.indexOf(cached.theme) >= 0) {
        return { theme: cached.theme, accent: cached.accent, background: cached.background };
      }
    } catch (_) {}
    return null;
  }
  function applyHubTheme(theme, accent, background) {
    if (KNOWN_THEMES.indexOf(theme) < 0) return;
    var root = document.documentElement;
    root.dataset.theme = theme;
    if (accent && /^#[0-9a-f]{6}$/i.test(accent)) root.style.setProperty('--hub-accent', accent);
    if (background && /^#[0-9a-f]{6}$/i.test(background)) root.style.setProperty('--hub-bg', background);
  }
  function bootstrapHubTheme() {
    var initial = themeFromStorage();
    if (initial) applyHubTheme(initial.theme, initial.accent, initial.background);
    fetch('/api/appearance', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (data) {
        if (!data || !data.settings) return;
        var settings = data.settings;
        try { localStorage.setItem(THEME_SITE_CACHE_KEY, JSON.stringify(settings)); } catch (_) {}
        var pref = readStorage(THEME_PREF_KEY);
        if (KNOWN_THEMES.indexOf(pref) >= 0) { applyHubTheme(pref, null, null); return; }
        applyHubTheme(settings.theme, settings.accent, settings.background);
      })
      .catch(function () { /* 离线或接口失败：保留本地兜底，维持当前深色外观 */ });
    window.addEventListener('storage', function (event) {
      if (event.key !== THEME_PREF_KEY && event.key !== null) return;
      var next = event.newValue;
      if (KNOWN_THEMES.indexOf(next) >= 0) applyHubTheme(next, null, null);
      else document.documentElement.removeAttribute('data-theme');
    });
  }

  function setService(label, mode, detail) {
    if (el['service-label']) el['service-label'].textContent = label;
    var dot = el['service-status'] && el['service-status'].querySelector('.status-dot');
    if (dot) dot.className = 'status-dot ' + mode;
    /* 窄屏只留状态点，完整文案挂到 title / aria-label，别丢信息。 */
    if (el['service-status']) {
      el['service-status'].title = detail || label;
      el['service-status'].setAttribute('aria-label', detail || label);
    }
  }
  function showError(message) {
    el['inline-error'].textContent = message;
    el['inline-error'].hidden = false;
  }
  /* 发送失败一键重试：横幅上的「重试发送」按钮，键盘可聚焦。
     state.retry 保存失败上下文：
       · stage='stream'：userBubble 已追加，重试只重跑 streamAssistant，不重复加 user 气泡；
       · stage='upload'：失败发生在附件上传阶段，重试重新走上传 + 发送。 */
  function clearRetryButton() {
    var old = el['inline-error'].querySelector('.retry-send');
    if (old) old.remove();
  }
  function showRetryButton(label) {
    clearRetryButton();
    var btn = button(label, 'retry-send');
    btn.type = 'button';
    btn.setAttribute('aria-label', '重试发送');
    btn.addEventListener('click', onRetrySend);
    el['inline-error'].appendChild(btn);
  }
  function clearError() { el['inline-error'].textContent = ''; el['inline-error'].hidden = true; state.retry = null; }
  function toast(message) {
    el.toast.textContent = message; el.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2800);
  }
  function safeArray(value, key) { return Array.isArray(value) ? value : value && Array.isArray(value[key]) ? value[key] : []; }
  function textOf(value) { return typeof value === 'string' ? value : ''; }
  function addPlaceholder(container, text) { var p = document.createElement('p'); p.className = 'side-placeholder'; p.textContent = text; container.replaceChildren(p); }
  function button(label, className) { var b = document.createElement('button'); b.type = 'button'; b.className = className || ''; b.textContent = label; return b; }

  async function bootstrap() {
    state.busy.bootstrap = true;
    setBusy(true, '正在读取 AI 网关配置…');
    try {
      var config = await API.fetchHubConfig();
      state.hubConfig = config;
      await loadServerData();
      if (API.configured() && state.online && !state.authenticated) {
        /* 没登录 ZF 语音就直接送去登录页，登录完带 ?next= 回 AI Hub；
           之前只看 /api/voice/me 的 HTTP 200，会把“未登录”误判成已登录。 */
        var voice = await voiceMe();
        if (!voice.ok) { gotoVoiceLogin(); return; }
        await connectAI({ auto: true, quiet: true });
      }
    } catch (error) {
      showError('AI Hub 初始化失败：' + (error.message || '配置读取失败'));
      await loadServerData();
    } finally {
      state.busy.bootstrap = false;
      setBusy(false);
    }
  }

  async function loadServerData() {
    if (!API.configured()) {
      state.online = false;
      state.authenticated = false;
      state.session = null;
      setService('尚未配置本地 AI 服务', 'pending', '请管理员在后台「AI 设置」填写本地 AI 网关地址；已登录访客进入页面后会自动连接。');
      addPlaceholder(el['conversation-list'], '尚未连接本地服务，无法载入会话。');
      addPlaceholder(el['persona-list'], '尚未连接本地服务，无法载入人格。');
      el['history-state'].textContent = '等待连接';
      el['persona-state'].textContent = '等待连接';
      applyIdentity();
      updateComposer();
      return;
    }
    setService('连接中…', 'pending');
    addPlaceholder(el['conversation-list'], '正在载入会话…');
    addPlaceholder(el['persona-list'], '正在载入人格…');
    const results = await Promise.allSettled([API.health(), API.session(), API.personas(), API.conversations(), API.systemStatus()]);
    return (function () {
      if (results[0].status === 'fulfilled') {
        state.online = true; setService('在线', 'online');
      } else {
        state.online = false; state.authenticated = false; state.session = null;
        setService('离线', 'offline', '本地 AI 服务不可用：' + ((results[0].reason && results[0].reason.message) || '健康检查失败'));
      }
      if (results[1].status === 'fulfilled') {
        state.session = results[1].value;
        state.authenticated = !!(state.session && state.session.authenticated === true);
      } else {
        state.session = null;
        state.authenticated = false;
      }
      state.system = results[4].status === 'fulfilled' ? results[4].value : null;
      if (state.online && state.authenticated && state.system) {
        var providerName = { openai: 'OpenAI 兼容', ollama: '本机 Ollama', off: '未启用' }[state.system.provider] || state.system.provider || '未知';
        if (state.system.settingsError) {
          setService('在线 · 模型配置异常', 'online', '本地服务在线，但后台模型配置读取失败：' + state.system.settingsError);
        } else if (state.system.provider === 'off' || !state.system.llmModel) {
          setService('在线 · 未配置模型', 'online', '本地服务在线，但尚未配置可用 LLM 模型；请在后台「AI 设置」启用后端。');
        } else {
          var modelText = '在线 · ' + providerName + (state.system.llmModel ? ' · ' + state.system.llmModel : '');
          setService(modelText, 'online');
        }
      }
      if (results[2].status === 'fulfilled') renderPersonas(safeArray(results[2].value, 'personas'));
      else { addPlaceholder(el['persona-list'], '人格加载失败：' + (results[2].reason.message || '服务错误')); el['persona-state'].textContent = '加载失败'; }
      if (results[3].status === 'fulfilled') renderConversations(safeArray(results[3].value, 'conversations'));
      else { addPlaceholder(el['conversation-list'], '会话加载失败：' + (results[3].reason.message || '服务错误')); el['history-state'].textContent = '加载失败'; }
      applyIdentity();
      updateComposer();
      maybeOpenInitialConversation();
    })();
  }
  /* 后台删掉/改了人格后，已经打开的页面不该一直显示旧名单：
     回到页面（窗口 focus 或标签页重新可见）时静默拉一次人格列表。 */
  function refreshPersonasQuietly() {
    if (!API.configured() || !state.online || !state.authenticated) return;
    API.personas().then(function (data) {
      renderPersonas(safeArray(data, 'personas'));
    }).catch(function () { /* 静默：刷新失败不值得打扰用户 */ });
  }
  window.addEventListener('focus', refreshPersonasQuietly);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshPersonasQuietly(); });
  function currentPersona() { return state.personas.find(function (p) { return p.id === state.personaId; }) || null; }
  function avatarLabel(name) { var v = String(name || 'AI'); return v.trim() ? Array.from(v)[0] : 'AI'; }
  function avatarUrl(src) {
    var v = String(src || '').trim();
    if (!v) return '';
    if (/^(https?:|blob:)/i.test(v)) return v;
    return v.replace(/^\/+/, '/');
  }
  function applyIdentity() {
    var authenticated = state.authenticated && state.session && state.session.authenticated === true;
    var user = authenticated ? state.session.user : null;
    var uname = user ? String(user.name || user.displayName || user.username || '') : '';
    var persona = currentPersona();
    state.personaAvatar = persona && persona.avatar ? String(persona.avatar) : '';
    el['identity-state'].textContent = authenticated ? (uname ? '已认证：' + uname : '服务端会话已认证') : '身份登录服务尚未连接或未认证';
    el['identity-dot'].className = 'status-dot ' + (authenticated ? 'online' : 'offline');
    el['user-info'].disabled = !authenticated;
    var avatar = document.querySelector('.identity-card .avatar');
    if (avatar) avatar.textContent = uname ? Array.from(uname)[0] : '?';
    var lock = el['user-info'] && el['user-info'].querySelector('.lock-note');
    if (lock) lock.textContent = authenticated ? String(user.role || '已连接') : '未连接';
    if (el['persona-chip']) {
      el['persona-chip'].hidden = !authenticated || !state.personaName;
      el['persona-chip'].textContent = state.personaName ? '人格 · ' + state.personaName : '';
    }
  }
  function renderPersonas(items) {
    state.personas = items.filter(function (persona) { return persona && typeof persona.id === 'string' && typeof persona.name === 'string'; });
    el['persona-state'].textContent = state.personas.length ? String(state.personas.length) + ' 个' : '无可用人格';
    if (!state.personas.length) {
      addPlaceholder(el['persona-list'], '服务端未提供可用人格。');
      state.personaId = null;
      state.personaName = '';
      return;
    }
    if (!state.personaId || !state.personas.some(function (p) { return p.id === state.personaId; })) {
      state.personaId = state.personas[0].id;
      state.personaName = state.personas[0].name;
    } else {
      var picked = state.personas.find(function (p) { return p.id === state.personaId; });
      state.personaName = picked ? picked.name : '';
    }
    var activePersona = currentPersona();
    state.personaAvatar = activePersona && activePersona.avatar ? String(activePersona.avatar) : '';
    var fragment = document.createDocumentFragment();
    state.personas.forEach(function (persona) {
      var b = button('', 'side-entry'); b.dataset.personaId = persona.id;
      var av = document.createElement('span'); av.className = 'persona-avatar';
      if (persona.avatar) {
        var avImg = document.createElement('img'); avImg.src = avatarUrl(persona.avatar); avImg.alt = ''; avImg.loading = 'lazy';
        avImg.onerror = function () { this.replaceWith(document.createTextNode(avatarLabel(persona.name))); };
        av.appendChild(avImg);
      } else {
        av.textContent = avatarLabel(persona.name);
      }
      var label = document.createElement('span'); label.className = 'persona-entry-name'; label.textContent = persona.name;
      b.append(av, label);
      /* 后台给每个人格单独配了模型时，这里标出来，方便一眼分辨。 */
      var model = typeof persona.model === 'string' ? persona.model : '';
      if (model && model.toLowerCase() !== 'auto') {
        var tag = document.createElement('span'); tag.className = 'side-model'; tag.textContent = model;
        b.appendChild(tag);
      }
      b.setAttribute('aria-current', String(persona.id === state.personaId));
      b.addEventListener('click', function () { selectPersona(persona); });
      fragment.appendChild(b);
    });
    el['persona-list'].replaceChildren(fragment);
    applyIdentity();
  }
  function renderConversations(items) {
    closeConversationActions();
    state.conversations = items.filter(function (conversation) { return conversation && typeof conversation.id === 'string'; });
    /* 现在一个人格只有一个固定对话：左侧不再列会话，只保留 state 用于查找。 */
    el['history-state'].textContent = state.conversations.length ? String(state.conversations.length) : '无';
    el['conversation-list'].replaceChildren();
  }
  /* 会话改名 / 删除：改名走内联输入框，不弹 prompt；删除保留二次确认。 */
  function openConversationActions(conversation, row) {
    closeConversationActions();
    if (row.querySelector('.conv-actions')) return;
    var box = document.createElement('div'); box.className = 'conv-actions';
    var rename = button('改名', 'conv-action'); rename.addEventListener('click', function () { startRename(conversation, row, box); });
    var del = button('删除', 'conv-action danger'); del.addEventListener('click', function () { removeConversation(conversation.id); });
    box.append(rename, del); row.appendChild(box);
  }
  function startRename(conversation, row, box) {
    closeConversationActions();
    var renameBox = document.createElement('div'); renameBox.className = 'conv-actions';
    row.appendChild(renameBox); box = renameBox;
    var input = document.createElement('input');
    input.type = 'text'; input.maxLength = 60; input.className = 'conv-rename';
    input.value = textOf(conversation.title) || '未命名会话';
    box.replaceChildren(input);
    input.focus(); input.select();
    var done = false;
    async function commit() {
      if (done) return; done = true;
      var title = input.value.trim();
      if (!title || title === conversation.title) { renderConversations(state.conversations); return; }
      try {
        var result = await API.renameConversation(conversation.id, title);
        conversation.title = (result && result.conversation && result.conversation.title) || title;
        toast('已改名');
      } catch (error) { showError('改名失败：' + error.message); }
      renderConversations(state.conversations);
    }
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); commit(); }
      else if (event.key === 'Escape') { done = true; renderConversations(state.conversations); }
    });
    input.addEventListener('blur', commit);
  }
  function closeConversationActions() {
    el['conversation-list'].querySelectorAll('.conv-actions').forEach(function (box) { box.remove(); });
  }
  document.addEventListener('click', function (event) {
    if (!event.target.closest || !event.target.closest('.side-row')) closeConversationActions();
  });
  async function removeConversation(id) {
    if (state.generating) { toast('正在生成回复，暂不能删除当前会话'); return; }
    var item = state.conversations.filter(function (c) { return c.id === id; })[0];
    if (!window.confirm('删除会话「' + ((item && item.title) || '未命名') + '」？消息将一并删除，不可恢复。')) return;
    try {
      await API.deleteConversation(id);
      state.conversations = state.conversations.filter(function (c) { return c.id !== id; });
      if (state.conversationId === id) {
        state.conversationId = null; el.welcome.hidden = false; el.messages.hidden = true; el.messages.replaceChildren();
        if (state.conversations[0]) await switchConversation(state.conversations[0].id, true);
      }
      renderConversations(state.conversations); updateComposer(); toast('会话已删除');
    } catch (error) { showError('删除失败：' + error.message); }
  }
  function hasDraft() { return el['message-input'].value.trim().length > 0 || state.files.length > 0; }
  function confirmDiscard() { return !hasDraft() || window.confirm('当前输入或附件尚未发送。切换后会丢弃，是否继续？'); }
  function selectPersona(persona) {
    if (state.generating) { toast('正在生成回复，稍后再切换人格'); return; }
    if (!confirmDiscard()) return;
    state.personaId = persona.id;
    state.personaName = persona.name;
    state.personaAvatar = persona.avatar ? String(persona.avatar) : '';
    resetDraft();
    renderPersonas(state.personas);
    applyIdentity();
    updateComposer();
    openPersonaConversation(persona.id, true);
  }
  /* 一个人格 = 一条固定对话：找它已有的最新会话，多出来的旧会话静默清掉；
     没有就建一条。这样切换人格时右侧立刻换成该人格自己的历史。 */
  async function openPersonaConversation(personaId, force) {
    if (!API.configured() || !state.online) return;
    if (!state.authenticated || !personaId) return;
    if (state.generating) { toast('正在生成回复，稍后再切换人格'); return; }
    if (!force && !confirmDiscard()) return;
    var mine = state.conversations.filter(function (c) { return c && c.persona_id === personaId; });
    mine.sort(function (a, b) { return (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0); });
    var keep = mine[0];
    var extras = mine.slice(1);
    for (var i = 0; i < extras.length; i++) {
      try {
        await API.deleteConversation(extras[i].id);
        state.conversations = state.conversations.filter(function (c) { return c.id !== extras[i].id; });
      } catch (_) { /* 删不掉也不阻塞进入对话 */ }
    }
    if (keep) { if (state.conversationId !== keep.id) await switchConversation(keep.id, true); return; }
    try {
      var result = await API.createConversation({ persona_id: personaId });
      var conversation = result && result.conversation ? result.conversation : result;
      if (!conversation || typeof conversation.id !== 'string') throw new Error('服务端未返回有效会话 ID');
      if (!conversation.persona_id) conversation.persona_id = personaId;
      state.conversations.unshift(conversation);
      renderConversations(state.conversations);
      await switchConversation(conversation.id, true);
    } catch (error) { showError('无法打开这个模型的对话：' + error.message); }
  }
  /* 打开页面时直接落到当前人格的对话里，不再停在一片空白 */
  function maybeOpenInitialConversation() {
    if (!state.online || !state.authenticated || state.conversationId || !state.personaId) return;
    openPersonaConversation(state.personaId, true);
  }
  async function switchConversation(id, force) {
    if (!force && (state.generating || !confirmDiscard())) return;
    if (!force) resetDraft();
    state.conversationId = id; clearError();
    /* 会话在服务端绑定的是某个具体人格，切过去时同步过来，避免用 A 人格
       的会话继续按 B 人格发消息。 */
    var target = state.conversations.filter(function (c) { return c.id === id; })[0];
    if (target && typeof target.persona_id === 'string' && target.persona_id !== state.personaId) {
      state.personaId = target.persona_id;
      state.personaName = '';
      state.personaAvatar = '';
      renderPersonas(state.personas);
      applyIdentity();
    }
    el['conversation-list'].querySelectorAll('.side-entry').forEach(function (item) { item.setAttribute('aria-current', String(item.dataset.conversationId === id)); });
    el.welcome.hidden = true; el.messages.hidden = false; el.messages.replaceChildren();
    setService('载入会话…', 'pending');
    try { var data = await API.messages(id); renderMessages(safeArray(data, 'messages'), data.conversation); setService(state.online ? '在线' : '离线', state.online ? 'online' : 'offline'); }
    catch (error) { showError('会话消息读取失败：' + error.message); setService('会话读取失败', 'offline'); }
    updateComposer();
  }
  function compactedFromConversation(conversation) {
    var summary = conversation && (conversation.summary !== undefined ? conversation.summary : conversation.summary_text);
    var count = Number(conversation && conversation.summary_count) || 0;
    return !!String(summary || '').trim() || count > 0;
  }

  function appendCompactedNote(afterElement) {
    var note = document.createElement('p');
    note.className = 'context-note';
    note.textContent = '早期对话已压缩为摘要，要点仍保留';
    if (afterElement) {
      el.messages.insertBefore(note, afterElement);
    } else {
      el.messages.appendChild(note);
    }
    return note;
  }

  /* 切人格/开会话后要停在最新一条，而不是回到顶部。
     DOM 刚替换时高度还没算准、图片又是异步加载的，所以：立刻贴一次 → 下一帧再贴一次
     → 没加载完的图片 onload 再贴。用户一旦自己滚动就放弃，不跟人抢滚动条。 */
  function stickToBottom() {
    var chat = document.getElementById('chat-main');
    if (!chat) return;
    var cancelled = false;
    var cancel = function () { cancelled = true; };
    var pin = function () { if (!cancelled) chat.scrollTop = chat.scrollHeight; };
    chat.addEventListener('wheel', cancel, { passive: true, once: true });
    chat.addEventListener('touchmove', cancel, { passive: true, once: true });
    pin();
    requestAnimationFrame(pin);
    el.messages.querySelectorAll('img').forEach(function (img) {
      if (img.complete) return;
      img.addEventListener('load', pin, { once: true });
      img.addEventListener('error', pin, { once: true });
    });
    setTimeout(function () {
      chat.removeEventListener('wheel', cancel);
      chat.removeEventListener('touchmove', cancel);
    }, 4000);
  }

  /* 统一滚动入口。force=true：无条件贴底（发消息、生成中都用它）；
     force=false：只在已经靠近底部时跟随，避免用户正在翻历史被拽回去。 */
  function scrollChatToBottom(force) {
    var chat = document.getElementById('chat-main');
    if (!chat) return;
    if (!force && chat.scrollHeight - chat.scrollTop - chat.clientHeight > 120) return;
    chat.scrollTop = chat.scrollHeight;
  }

  function renderMessages(messages, conversation) {
    el.messages.replaceChildren();
    var compacted = compactedFromConversation(conversation);
    if (!messages.length) {
      var empty = document.createElement('p');
      empty.className = 'empty-messages';
      empty.textContent = '这个会话还没有消息，输入内容开始对话。';
      el.messages.appendChild(empty);
      return;
    }
    var renderedCount = 0;
    messages.forEach(function (item) {
      if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return;
      /* 服务端把附件存在 meta.images（[{id,name,mime}]），没有 url；
         这里补成可渲染的图片地址，并带上 VLM 摘要。 */
      var meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
      var images = Array.isArray(item.attachments) ? item.attachments : (Array.isArray(meta.images) ? meta.images : []);
      var attachments = images.map(function (img) {
        return { kind: img.kind || '', file_id: img.file_id || img.id, id: img.id || img.file_id, name: img.name, mime: img.mime, url: img.url || '/api/files/' + (img.file_id || img.id) + '?download=1' };
      });
      if (item.role === 'assistant') {
        var segments = splitAssistantSegments(item.content);
        if (!segments.length) segments = [''];
        segments.forEach(function (segment, index) {
          var bubble = appendMessage('assistant', segment, item.id, index === segments.length - 1 ? attachments : null, item.created_at);
          if (meta.vision && index === 0) appendVisionNote(bubble, meta.vision);
        });
        renderedCount += segments.length;
        return;
      }
      var bubble = appendMessage(item.role, item.content, item.id, attachments, item.created_at);
      if (meta.vision) appendVisionNote(bubble, meta.vision);
      renderedCount += 1;
    });
    /* 压缩提示只作为一段历史分隔线，插到最早可见消息上方；不再常驻输入框上方。 */
    if (compacted && renderedCount > 0) appendCompactedNote(el.messages.firstChild);
    stickToBottom();
  }
  /* 图片理解摘要：贴在该条用户消息下面，明确表示"模型看到的是这段描述"。 */
  function appendVisionNote(bubble, summary) {
    if (!bubble || !summary) return;
    var note = document.createElement('p'); note.className = 'vision-note';
    note.textContent = '图片理解：' + String(summary).slice(0, 400);
    (bubble.body || bubble).appendChild(note);
  }
  /* 图片区：一条消息可带多张缩略图；工具发图也复用这里，避免另开空消息。 */
  function attachmentStrip(attachments) {
    var list = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
    if (!list.length) return null;
    var strip = document.createElement('div'); strip.className = 'message-attachments';
    list.forEach(function (attachment) {
      var attachmentId = attachment.file_id || attachment.id;
      if (attachment.mime && attachment.mime.indexOf('image/') === 0 && (attachment.url || attachmentId)) {
        var img = document.createElement('img');
        img.src = attachment.url ? API.url(attachment.url) : API.url('/api/files/' + encodeURIComponent(attachmentId) + '?download=1');
        img.alt = attachment.name || '附件'; img.loading = 'lazy';
        if (attachment.kind === 'sticker' || (attachment.url && attachment.url.indexOf('/api/stickers/') === 0)) img.className = 'message-sticker';
        strip.appendChild(img);
      } else {
        var chip = document.createElement('span'); chip.className = 'message-file'; chip.textContent = '▤ ' + (attachment.name || '附件'); strip.appendChild(chip);
      }
    });
    return strip;
  }
  function addImagesToBubble(bubble, attachments) {
    var strip = attachmentStrip(attachments);
    if (!bubble || !strip) return;
    var existing = bubble.body.querySelector('.message-attachments');
    if (existing) { while (strip.firstChild) existing.appendChild(strip.firstChild); return; }
    bubble.body.insertBefore(strip, bubble.body.firstChild);
  }
  /* 让 AI 像真人一样分多条短消息回复：服务端要求在段之间写 [[SEP]]，
     渲染时按标记拆成多个气泡；模型没写标记就还是一条，不会出错。 */
  var SEGMENT_MARK = '[[SEP]]';
  function splitAssistantSegments(content) {
    return String(content || '').split(SEGMENT_MARK).map(function (part) { return part.replace(/^\s+|\s+$/g, ''); }).filter(function (part) { return part.length > 0; });
  }

  function appendMessage(role, content, messageId, attachments, timestamp) {
    var article = document.createElement('article'); article.className = 'message ' + role;
    var avatar = document.createElement('span'); avatar.className = 'message-avatar';
    if (role === 'user') {
      avatar.textContent = '你';
    } else if (state.personaAvatar) {
      var avImg = document.createElement('img'); avImg.src = avatarUrl(state.personaAvatar); avImg.alt = ''; avImg.onerror = function () { this.replaceWith(document.createTextNode(avatarLabel(state.personaName))); };
      avatar.appendChild(avImg);
    } else {
      avatar.textContent = avatarLabel(state.personaName);
    }
    var body = document.createElement('div'); body.className = 'message-content';
    var strip = attachmentStrip(attachments);
    if (strip) body.appendChild(strip);
    var text = document.createElement('div'); text.className = 'message-body';
    renderSafeMarkdown(text, content);
    body.appendChild(text);
    if (timestamp) appendTime(body, timestamp);
    article.append(avatar, body); el.messages.appendChild(article); return { article: article, body: body, text: text };
  }
  /* 消息时间：今年的省略年份，只到分钟 */
  function formatMessageTime(ts) {
    var d = new Date(Number(ts) || Date.now());
    if (isNaN(d.getTime())) return '';
    var now = new Date(), pad = function (n) { return n < 10 ? '0' + n : String(n); };
    var day = (d.getFullYear() === now.getFullYear() ? pad(d.getMonth() + 1) + '-' + pad(d.getDate()) : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()));
    return day + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function appendTime(body, ts) {
    if (!body || body.querySelector('.msg-time')) return;
    var time = document.createElement('time'); time.className = 'msg-time';
    var d = new Date(Number(ts));
    if (!isNaN(d.getTime())) time.dateTime = d.toISOString();
    time.textContent = formatMessageTime(ts);
    body.appendChild(time);
  }
  function renderSafeMarkdown(target, source) {
    /* No HTML parsing: HTML supplied by either party is always literal text. */
    var lines = String(source).split(/\r?\n/), fragment = document.createDocumentFragment(), paragraph = [];
    var code = false, codeLines = [], lang = '', skipTo = -1;
    function inline(text, node) {
      var re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|(?:^|[\s(])(?:https?:\/\/|mailto:)[^\s<>"'）)]+)/g, last = 0, match;
      while ((match = re.exec(text))) {
        var raw = match[0], leading = '';
        if (/^[\s(]/.test(raw) && /^(?:https?:|mailto:)/i.test(raw.slice(1))) { leading = raw.charAt(0); raw = raw.slice(1); }
        node.appendChild(document.createTextNode(text.slice(last, match.index) + leading));
        var token = raw, out;
        if (token[0] === '`') { out = document.createElement('code'); out.textContent = token.slice(1, -1); }
        else if (token.slice(0, 2) === '**') { out = document.createElement('strong'); out.textContent = token.slice(2, -2); }
        else if (token[0] === '*') { out = document.createElement('em'); out.textContent = token.slice(1, -1); }
        else if (token[0] === '[') {
          /* [文字](url) → 可点链接；非 http/https/mailto 的只显示文字，不生成 javascript: 之类 */
          var close = token.indexOf(']('), label = token.slice(1, close), href = token.slice(close + 2, -1);
          if (/^(https?:\/\/|mailto:)/i.test(href)) {
            out = document.createElement('a'); out.href = href; out.textContent = label || href;
            out.target = '_blank'; out.rel = 'noopener noreferrer';
          } else {
            out = document.createTextNode(label + '（' + href + '）');
          }
        } else {
          out = document.createElement('a'); out.href = token; out.textContent = token;
          out.target = '_blank'; out.rel = 'noopener noreferrer';
        }
        node.appendChild(out); last = re.lastIndex;
      }
      node.appendChild(document.createTextNode(text.slice(last)));
    }
    function flushParagraph() { if (!paragraph.length) return; var p = document.createElement('p'); inline(paragraph.join(' '), p); fragment.appendChild(p); paragraph = []; }
    /* 列表是模型输出里最常见的结构，之前整段塞进 <p>，换行全丢。 */
    var list = null, listTag = '';
    function flushList() { if (list) { fragment.appendChild(list); list = null; listTag = ''; } }
    lines.forEach(function (line, index) {
      if (skipTo > index) return;
      var fence = /^```([^`]*)$/.exec(line);
      if (fence) { if (!code) { flushParagraph(); flushList(); code = true; lang = fence[1]; } else { var pre = document.createElement('pre'), c = document.createElement('code'); c.textContent = codeLines.join('\n'); if (lang) c.dataset.language = lang.slice(0, 24); pre.appendChild(c); fragment.appendChild(pre); code = false; codeLines = []; lang = ''; } return; }
      if (code) { codeLines.push(line); return; }
      /* Markdown 表格：当前行含 | 且下一行是分隔行（|---|）才认，避免把普通竖线文字误判。
         兼容不带首尾竖线的写法：`项目 | 状态`。 */
      if (line.indexOf('|') >= 0 && index + 1 < lines.length && /^[\s|:-]+$/.test(lines[index + 1].trim()) && lines[index + 1].indexOf('-') >= 0 && lines[index + 1].indexOf('|') >= 0) {
        var rows = [], j = index;
        while (j < lines.length && lines[j].indexOf('|') >= 0 && lines[j].trim()) { rows.push(lines[j]); j++; }
        skipTo = j;
        flushParagraph(); flushList();
        var table = document.createElement('table'), head = null, tbody = document.createElement('tbody');
        rows.forEach(function (row, ri) {
          if (ri === 1) return; /* 分隔行 */
          var cells = row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
          var tr = document.createElement('tr');
          if (ri === 0) head = document.createElement('thead'), head.appendChild(tr);
          cells.forEach(function (cellText) {
            var cell = document.createElement(ri === 0 ? 'th' : 'td');
            inline(cellText.trim(), cell); tr.appendChild(cell);
          });
          if (ri !== 0) tbody.appendChild(tr);
        });
        if (head) table.appendChild(head);
        if (tbody.childNodes.length) table.appendChild(tbody);
        fragment.appendChild(table);
        return;
      }
      var heading = /^(#{1,3})\s+(.+)$/.exec(line);
      if (heading) { flushParagraph(); flushList(); var h = document.createElement('h' + heading[1].length); inline(heading[2], h); fragment.appendChild(h); return; }
      var bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
      var ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
      if (bullet || ordered) {
        flushParagraph();
        var tag = bullet ? 'ul' : 'ol';
        if (!list || listTag !== tag) { flushList(); list = document.createElement(tag); listTag = tag; }
        var li = document.createElement('li'); inline((bullet || ordered)[1], li); list.appendChild(li);
        return;
      }
      flushList();
      if (!line.trim()) flushParagraph();
      else paragraph.push(line);
    });
    if (code) { var pre2 = document.createElement('pre'), c2 = document.createElement('code'); c2.textContent = codeLines.join('\n'); pre2.appendChild(c2); fragment.appendChild(pre2); }
    flushParagraph(); flushList(); target.replaceChildren(fragment);
  }
  /* 输入框随内容自动长高（上限约 6 行），写完长消息不用在小框里滚来滚去。 */
  function autoGrowInput() {
    var box = el['message-input'];
    box.style.height = 'auto';
    box.style.height = Math.min(box.scrollHeight, 168) + 'px';
    box.style.overflowY = box.scrollHeight > 168 ? 'auto' : 'hidden';
  }
  function modelUnavailable() { return state.system && (state.system.provider === 'off' || !state.system.llmModel); }
  function updateComposer() {
    var enabled = state.online && state.authenticated && Boolean(state.conversationId) && !state.generating && !modelUnavailable();
    el['message-input'].disabled = !enabled;
    el['send-button'].disabled = !enabled || state.sending || (!el['message-input'].value.trim() && state.files.length === 0);
    el['input-note'].textContent = !state.online ? '服务未连接 · 暂不可发送'
      : !state.authenticated ? '请先登录 · 暂不可发送'
      : modelUnavailable() ? '后台尚未配置可用 LLM 模型'
      : !state.conversationId ? '请先创建或选择会话'
      : state.generating ? '正在生成…'
      : 'Enter 发送 · Shift+Enter 换行';
    el['composer-hint'].textContent = state.files.length ? '图片会先上传给 VLM 识别，再交给 LLM 回答' : '支持粘贴或拖入图片，交给 VLM 识别；普通文字直接走 LLM';
    /* 已连上且认证成功时「连接 / 登录」就没用了，藏起来，别留个点不动的灰按钮。 */
    if (el['ai-connect']) {
      el['ai-connect'].hidden = Boolean(state.authenticated && state.online);
      /* 未认证时它就是登录入口，文案直接说清楚点它会发生什么。 */
      if (!el['ai-connect'].hidden) el['ai-connect'].textContent = API.configured() ? '登录 ZF 语音' : '连接 / 登录';
    }
    if (el['stop-button']) el['stop-button'].hidden = !state.generating;
  }
  async function uploadItem(item) {
    item.uploadState = 'uploading'; renderAttachments();
    try {
      var result = await API.upload(item.file, state.controller && state.controller.signal);
      if (!result || !result.file || typeof result.file.id !== 'string') throw new Error('上传响应缺少文件 ID');
      item.remote = { file_id: result.file.id, id: result.file.id, name: result.file.name, mime: result.file.mime, size: result.file.size, url: '/api/files/' + result.file.id + '?download=1' };
      item.uploaded = true; item.uploadState = 'done';
      renderAttachments();
      return item.remote;
    } catch (error) {
      item.uploadState = 'error'; renderAttachments();
      throw new Error('附件「' + item.file.name + '」上传失败：' + error.message);
    }
  }
  async function uploadPendingFiles(files) {
    var list = files || state.files;
    var uploaded = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item.uploaded && item.remote) { uploaded.push(item.remote); continue; }
      uploaded.push(await uploadItem(item));
    }
    return uploaded;
  }
  /* 单个附件失败后的独立重试：只重传该文件，更新 uploading/done/error 状态。 */
  async function retryUploadItem(item) {
    if (!item || item.uploadState === 'uploading') return;
    try { await uploadItem(item); } catch (_) { /* 状态已标 error，chip 上保留重试入口 */ }
    updateComposer();
  }
  async function sendMessage() {
    if (!state.online || !state.authenticated || !state.conversationId || state.generating || state.sending || modelUnavailable()) return;
    var content = el['message-input'].value.trim(); if (!content && !state.files.length) return;
    clearError();
    state.sending = true; state.controller = new AbortController();
    updateComposer();
    var uploaded = [];
    var pendingFiles = state.files.slice();
    try {
      if (pendingFiles.length) uploaded = await uploadPendingFiles();
    } catch (error) {
      showError(error.message);
      state.retry = { stage: 'upload', files: pendingFiles, content: content };
      showRetryButton('重试发送');
      state.controller = null; state.sending = false; updateComposer(); return;
    }
    var userContent = content;
    /* 消息一旦提交就先清掉草稿和附件，避免流还没结束时再次回车，把同一批图片重复发出。 */
    el['message-input'].value = ''; autoGrowInput(); clearAttachments();
    var userBubble = appendMessage('user', userContent || '（图片）', null, uploaded); clearError();
    /* 发出就翻到底：新气泡 + 附件图列表本身有高度，图加载完还要再贴一次。 */
    stickToBottom();
    await streamAssistant(userBubble, { content: userContent, persona_id: state.personaId, attachments: uploaded });
    state.sending = false;
  }

  /* 失败横幅「重试发送」入口：不重复追加 user 气泡；重试期间禁用按钮防连点。 */
  async function onRetrySend() {
    if (state.generating || state.sending) return;
    if (!state.retry) return;
    var ctx = state.retry;
    var btn = el['inline-error'].querySelector('.retry-send');
    /* 重试开始：隐藏旧横幅与按钮，保留本轮失败上下文；新一轮失败会重新落地。 */
    clearError();
    if (btn) { btn.disabled = true; btn.textContent = '重试中…'; }
    if (ctx.stage === 'upload') {
      await resendFromUpload(ctx);
    } else {
      state.controller = new AbortController();
      await streamAssistant(ctx.userBubble, ctx.payload);
    }
    /* 重试结束（无论成败）恢复按钮；新一轮失败会重写 state.retry 与文案。 */
    if (btn) { btn.disabled = false; btn.textContent = '重试发送'; }
  }
  /* 上传阶段失败后的重发：重新上传附件，成功后再追加 user 气泡并流回复。 */
  async function resendFromUpload(ctx) {
    state.sending = true; state.controller = new AbortController();
    updateComposer();
    var uploaded = [];
    try {
      uploaded = await uploadPendingFiles(ctx.files);
    } catch (error) {
      showError(error.message);
      state.retry = ctx;
      showRetryButton('重试发送');
      state.controller = null; state.sending = false; updateComposer();
      return;
    }
    el['message-input'].value = ''; autoGrowInput(); clearAttachments();
    var userBubble = appendMessage('user', ctx.content || '（图片）', null, uploaded);
    clearError();
    stickToBottom();
    await streamAssistant(userBubble, { content: ctx.content, persona_id: state.personaId, attachments: uploaded });
    state.sending = false;
  }

  /* 发一张表情包：不配文字，服务端记进 meta.sticker，AI 知道对方发的是哪张。 */
  async function sendSticker(sticker) {
    if (!state.online || !state.authenticated || !state.conversationId || state.generating || modelUnavailable()) { toast('连上 AI 服务后才能发表情'); return; }
    closeStickerPanel();
    state.controller = new AbortController();
    var bubble = appendMessage('user', '', null, [{ kind: 'sticker', name: sticker.name, mime: sticker.mime, url: sticker.url }]);
    var emptyBody = bubble.body.querySelector('.message-body'); if (emptyBody) emptyBody.remove();
    clearError();
    scrollChatToBottom(true);
    await streamAssistant(bubble, { content: '', persona_id: state.personaId, sticker_id: sticker.id });
  }

  async function streamAssistant(userBubble, payload) {
    var startedAt = Date.now();
    state.generating = true; setService('正在生成', 'generating'); updateComposer();
    el['stop-button'].hidden = false; el['stop-button'].disabled = false;
    /* 兜底：流卡死（网络断了但没抛错）时最多等 150 秒，主动收尾，别让界面永远停在「正在生成」。 */
    var watchdog = setTimeout(function () {
      if (!state.generating) return;
      try { if (state.controller) state.controller.abort(); } catch (_) {}
      showError('生成超时，已中止。请检查本地 AI 网关或稍后重试。');
    }, 150000);
    var assistant = appendMessage('assistant', ''); var received = ''; var bubbles = [assistant]; var anyText = ''; var hasMedia = false;
    /* 空气泡（含三点波浪）一出现就翻到底，别让「正在回复」被挡在视口外面。 */
    scrollChatToBottom(true);
    /* 等第一个字期间，在气泡里放三点波浪；首字一到就撤掉。 */
    var typing = null;
    (function () {
      typing = document.createElement('span'); typing.className = 'typing-wave'; typing.setAttribute('aria-label', 'AI 正在回复');
      for (var i = 0; i < 3; i++) typing.appendChild(document.createElement('i'));
      assistant.text.appendChild(typing);
    })();
    /* 收到 [[SEP]] 就收尾当前气泡、另起一条；还没收到标记时继续往当前气泡里长。 */
    function consumeSegments() {
      for (var guard = 0; guard < 12; guard++) {
        var idx = received.indexOf(SEGMENT_MARK);
        if (idx < 0) { renderSafeMarkdown(assistant.text, received.trim()); return; }
        var before = received.slice(0, idx).trim();
        /* 标记出现在开头（模型先吐分隔符）时复用当前空气泡，别留一条空白消息。 */
        if (!before && !assistant.text.textContent.trim() && !assistant.body.querySelector('.message-attachments')) {
          received = received.slice(idx + SEGMENT_MARK.length).replace(/^\s+/, '');
          continue;
        }
        renderSafeMarkdown(assistant.text, before);
        received = received.slice(idx + SEGMENT_MARK.length).replace(/^\s+/, '');
        assistant = appendMessage('assistant', '');
        bubbles.push(assistant);
        scrollToBottom();
      }
    }
    var scrollPending = false;
    /* 每个 token 都 scrollTo 会触发大量重排；每帧最多滚一次。
       生成期间强制贴底（用户要求的「边生成边往下翻」），不判断当前是否在底部。 */
    function scrollToBottom() {
      if (scrollPending) return;
      scrollPending = true;
      requestAnimationFrame(function () {
        scrollPending = false;
        scrollChatToBottom(true);
      });
    }
    try {
      var response = await API.send(state.conversationId, payload, state.controller.signal);
      if (!response.body) throw new Error('服务端未提供 SSE 流');
      await parseSSE(response.body, function (event) {
        if (event.type === 'delta' && typeof event.content === 'string') {
          if (typing) { typing.remove(); typing = null; }
          received += event.content; anyText += event.content; consumeSegments(); scrollToBottom();
        }
        else if (event.type === 'vision_start') setService('正在理解图片…', 'generating');
        else if (event.type === 'notice') {
          if (event.message) {
            var noticeText = textOf(event.message);
            if (/压缩|摘要|上下文/.test(noticeText)) {
              if (!el.messages.querySelector('.context-note')) appendCompactedNote(el.messages.firstChild);
              toast(noticeText);
            } else {
              toast(noticeText);
            }
          }
        }
        else if (event.type === 'vision' && event.summary) appendVisionNote(userBubble, event.summary);
        else if (event.type === 'tool_start') setService('正在执行工具', 'generating');
        else if (event.type === 'image') { hasMedia = true; addImagesToBubble(assistant, [{ url: event.url, name: event.name || '本地图片', mime: 'image/*' }]); }
        else if (event.type === 'sticker') { hasMedia = true; addImagesToBubble(assistant, [{ kind: 'sticker', url: event.url, name: event.name || '表情包', mime: event.mime || 'image/gif' }]); }
        else if (event.type === 'error') throw new Error(textOf(event.message) || '生成失败');
      });
      /* 模型最后多写了一个分隔符，会留下一条空气泡；没内容没附件就删掉。 */
      if (bubbles.length > 1 && !received.trim() && !assistant.body.querySelector('.message-attachments')) assistant.article.remove();
    } catch (error) {
      var interrupted = error.name !== 'AbortError';
      if (interrupted) {
        /* 断线自动重连：服务端在客户端断开后仍会继续生成并写库（不再 abort），
           这里轮询消息接口，等本轮 assistant 消息落库后整体重绘。 */
        var recovered = await recoverAfterDrop(startedAt, anyText);
        if (recovered) { clearError(); }
        else {
          showError((anyText ? '连接中断，已保留已收到的部分内容。' : '发送失败：') + (error.message || '连接中断') + '。可以再发一次。');
          if (!anyText && !hasMedia) bubbles.forEach(function (item) { if (item.article.parentNode) item.article.remove(); });
          state.retry = { stage: 'stream', userBubble: userBubble, payload: payload };
          showRetryButton('重试发送');
        }
      } else if (!anyText && !hasMedia) {
        bubbles.forEach(function (item) { if (item.article.parentNode) item.article.remove(); });
      }
      /* 出错时主动断开流，避免后台继续下载一个已经没人消费的响应。 */
      if (state.controller) { try { state.controller.abort(); } catch (_) {} }
    } finally {
      clearTimeout(watchdog);
      bubbles.forEach(function (item) { if (item.article.parentNode) appendTime(item.body, Date.now()); });
      /* 收尾补一次时间戳会让内容再高一截；人本来就贴着底部时顺势滚到最新一条。 */
      scrollChatToBottom(false);
      state.controller = null; state.generating = false;
      setService(state.online ? '在线' : '离线', state.online ? 'online' : 'offline');
      el['stop-button'].hidden = true; el['stop-button'].disabled = true;
      /* 发完消息后服务端 updated_at 变了，重排会话列表让它排到最前；
         失败不影响聊天，用 .catch 静默处理即可。 */
      if (state.online) API.conversations().then(function (data) {
        renderConversations(safeArray(data, 'conversations'));
      }).catch(function () {});
      clearAttachments();
      updateComposer();
    }
  }
  /* 断线重连：轮询本轮回复是否已落库，成功后整体重绘消息区 */
  async function recoverAfterDrop(startedAt, prevText) {
    if (!state.online || !state.conversationId) return false;
    setService('连接中断，正在重连…', 'pending');
    for (var i = 0; i < 6; i++) {
      await new Promise(function (resolve) { setTimeout(resolve, 1200 + i * 700); });
      try {
        var data = await API.messages(state.conversationId);
        var list = safeArray(data, 'messages');
        var fresh = null;
        for (var k = list.length - 1; k >= 0; k--) {
          if (list[k] && list[k].role === 'assistant' && Number(list[k].created_at) >= startedAt - 2000) { fresh = list[k]; break; }
        }
        if (fresh && String(fresh.content || '').length > String(prevText || '').length) {
          el.messages.replaceChildren();
          renderMessages(list, data.conversation);
          setService(state.online ? '在线' : '离线', 'online');
          toast('连接中断，已自动恢复回复');
          return true;
        }
      } catch (_) { /* 服务端还在生成，下一轮再试 */ }
    }
    return false;
  }
  async function parseSSE(stream, onEvent) {    var reader = stream.getReader(), decoder = new TextDecoder(), buffer = '';
    try {
      while (true) {
        var part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        var boundary;
        while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
          var chunk = buffer.slice(0, boundary); var sep = /^\r?\n\r?\n/.exec(buffer.slice(boundary))[0]; buffer = buffer.slice(boundary + sep.length);
          var data = [], eventName = 'message';
          chunk.split(/\r?\n/).forEach(function (line) { if (line.indexOf('data:') === 0) data.push(line.slice(5).replace(/^ /, '')); else if (line.indexOf('event:') === 0) eventName = line.slice(6).trim(); });
          if (data.length) {
            var parsed;
            try { parsed = JSON.parse(data.join('\n')); } catch (_) { throw new Error('SSE 数据格式错误'); }
            if (!parsed || typeof parsed !== 'object') parsed = {};
            if (eventName === 'end' || eventName === 'done' || parsed.type === 'end' || parsed.type === 'done') return;
            /* 本地服务发的是命名事件（event: token / error / tool_start），
               而渲染侧只看 payload.type。这里把事件名翻成 type，否则 token
               会被当成未知类型丢掉 —— 表现就是"AI 回复永远是空白"。 */
            if (eventName === 'token' || eventName === 'delta' || eventName === 'message') {
              if (parsed.type === undefined) parsed.type = 'delta';
              if (typeof parsed.content !== 'string' && typeof parsed.delta === 'string') parsed.content = parsed.delta;
            }
            if (eventName === 'error') {
              parsed.type = 'error';
              if (!parsed.message && typeof parsed.error === 'string') parsed.message = parsed.error;
            }
            if ((eventName === 'tool_start' || eventName === 'tool') && parsed.type === undefined) parsed.type = 'tool_start';
            if (eventName === 'image' && parsed.type === undefined) parsed.type = 'image';
            if (eventName === 'sticker' && parsed.type === undefined) parsed.type = 'sticker';
            /* 服务端每 15 秒一个心跳，避免中间层掐断静默连接；前端不需要响应。
               这里只能 continue：return 会直接终止整条流。 */
            if (eventName === 'ping') continue;
            if (eventName === 'vision_start' && parsed.type === undefined) parsed.type = 'vision_start';
            if (eventName === 'vision' && parsed.type === undefined) parsed.type = 'vision';
            if (eventName === 'notice' && parsed.type === undefined) parsed.type = 'notice';
            onEvent(parsed);
          }
        }
      }
      if (buffer.trim()) throw new Error('SSE 流意外结束');
    } finally { reader.releaseLock(); }
  }
  async function stopGeneration() {
    if (!state.generating || !state.conversationId) return;
    if (state.controller) state.controller.abort();
    try { await API.stop(state.conversationId); } catch (error) { showError('停止请求未确认：' + error.message); }
  }
  function formatSize(bytes) { return bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB'; }
  function enqueueFiles(files) {
    Array.from(files).forEach(function (file) {
      if (state.files.length >= MAX_FILES) { toast('最多暂存 ' + MAX_FILES + ' 个附件'); return; }
      /* 后端 /messages 只接受图片附件并交给 VLM；PDF/文本传上去会被 415 拒绝，
         这里提前拦，别让用户白等一次上传。 */
      if (!ALLOWED_IMAGE.test(file.type)) { toast('对话附件只支持 PNG / JPEG / WebP 图片'); return; }
      if (file.size > MAX_SIZE) { toast(file.name + ' 超过 ' + Math.round(MAX_SIZE / 1024 / 1024) + ' MB 限制'); return; }
      var item = { id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()), file: file, url: file.type.indexOf('image/') === 0 ? URL.createObjectURL(file) : '', uploaded: false, uploadState: 'pending', remote: null };
      if (item.url) objectUrls.add(item.url); state.files.push(item);
    });
    renderAttachments(); updateComposer();
  }
  function renderAttachments() {
    el['attachment-strip'].replaceChildren(); el['attachment-strip'].hidden = !state.files.length;
    state.files.forEach(function (item) {
      var chip = document.createElement('div'); chip.className = 'attachment-chip' + (item.uploadState === 'error' ? ' is-error' : '');
      if (item.url) { var img = document.createElement('img'); img.src = item.url; img.alt = ''; chip.appendChild(img); }
      else { var icon = document.createElement('span'); icon.className = 'file-icon'; icon.textContent = '▤'; chip.appendChild(icon); }
      var name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = item.file.name + ' · ' + formatSize(item.file.size); chip.appendChild(name);
      var status = document.createElement('span'); status.className = 'attachment-status'; status.textContent = item.uploadState === 'uploading' ? '上传中…' : item.uploadState === 'done' ? '已准备' : item.uploadState === 'error' ? '上传失败' : '待发送时上传'; chip.appendChild(status);
      var remove = button('×', 'attachment-remove'); remove.setAttribute('aria-label', '移除 ' + item.file.name); remove.addEventListener('click', function () { removeFile(item.id); }); chip.appendChild(remove);
      if (item.uploadState === 'error') {
        var retry = button('重试', 'attachment-retry');
        retry.setAttribute('aria-label', '重试上传 ' + item.file.name);
        retry.addEventListener('click', function () { retryUploadItem(item); });
        chip.appendChild(retry);
      }
      el['attachment-strip'].appendChild(chip);
    });
  }
  function removeFile(id) { var i = state.files.findIndex(function (f) { return f.id === id; }); if (i < 0) return; if (state.files[i].url) { URL.revokeObjectURL(state.files[i].url); objectUrls.delete(state.files[i].url); } state.files.splice(i, 1); renderAttachments(); updateComposer(); }
  function clearAttachments() { state.files.forEach(function (item) { if (item.url) { URL.revokeObjectURL(item.url); objectUrls.delete(item.url); } }); state.files = []; renderAttachments(); }
  /* 切会话/换人格时把草稿连同输入框高度一起复位。 */
  function resetDraft() { el['message-input'].value = ''; autoGrowInput(); clearAttachments(); }
  function openSidebar() { state.sidebarReturnFocus = document.activeElement; el.sidebar.classList.add('is-open'); el['sidebar-scrim'].hidden = false; el['sidebar-open'].setAttribute('aria-expanded', 'true'); el['sidebar-close'].focus(); }
  function closeSidebar() { el.sidebar.classList.remove('is-open'); el['sidebar-scrim'].hidden = true; el['sidebar-open'].setAttribute('aria-expanded', 'false'); if (state.sidebarReturnFocus && state.sidebarReturnFocus.focus) state.sidebarReturnFocus.focus(); }

  /* ── 表情面板 ────────────────────────────────────────────────
     连上网关后用 /api/stickers 拉本机表情包，点一张就作为消息发出去。 */
  var stickerState = { open: false, query: '', offset: 0, total: 0, items: [], loading: false };
  var stickerPanel = null, stickerButton = null, stickerGrid = null, stickerSearch = null, stickerMore = null, stickerSearchTimer = null;
  function buildStickerPanel() {
    if (stickerPanel) return;
    stickerButton = button('🙂', 'icon-btn sticker-toggle'); stickerButton.type = 'button';
    stickerButton.title = '表情包'; stickerButton.setAttribute('aria-label', '选择表情包');
    stickerButton.setAttribute('aria-expanded', 'false');
    var toolsBar = el['composer-wrap'].querySelector('.composer-tools');
    if (toolsBar) toolsBar.insertBefore(stickerButton, toolsBar.querySelector('.composer-hint'));

    stickerPanel = document.createElement('div'); stickerPanel.className = 'sticker-panel'; stickerPanel.hidden = true;
    var head = document.createElement('div'); head.className = 'sticker-panel-head';
    stickerSearch = document.createElement('input'); stickerSearch.type = 'search'; stickerSearch.className = 'sticker-search';
    stickerSearch.placeholder = '搜情绪或关键词，如 开心 / 猫';
    head.appendChild(stickerSearch);
    stickerGrid = document.createElement('div'); stickerGrid.className = 'sticker-grid';
    var foot = document.createElement('div'); foot.className = 'sticker-panel-foot';
    stickerMore = button('加载更多', 'sticker-more'); stickerMore.type = 'button';
    foot.appendChild(stickerMore);
    stickerPanel.append(head, stickerGrid, foot);
    el['composer-wrap'].appendChild(stickerPanel);

    stickerButton.addEventListener('click', function () { stickerState.open ? closeStickerPanel() : openStickerPanel(); });
    stickerSearch.addEventListener('input', function () {
      clearTimeout(stickerSearchTimer);
      stickerSearchTimer = setTimeout(function () { stickerState.query = stickerSearch.value.trim(); loadStickers(true); }, 220);
    });
    stickerMore.addEventListener('click', function () { loadStickers(false); });
    document.addEventListener('click', function (event) {
      if (!stickerState.open) return;
      if (stickerPanel.contains(event.target) || stickerButton.contains(event.target)) return;
      closeStickerPanel();
    });
  }
  function openStickerPanel() {
    buildStickerPanel();
    if (!state.online || !state.authenticated) { toast('连上 AI 服务后才能用表情包'); return; }
    stickerState.open = true; stickerPanel.hidden = false; stickerButton.setAttribute('aria-expanded', 'true');
    loadStickers(true);
  }
  function closeStickerPanel() {
    if (!stickerPanel) return;
    stickerState.open = false; stickerPanel.hidden = true; if (stickerButton) stickerButton.setAttribute('aria-expanded', 'false');
  }
  async function loadStickers(reset) {
    if (!stickerPanel || stickerState.loading) return;
    if (reset) { stickerState.offset = 0; stickerState.items = []; stickerGrid.replaceChildren(); stickerMore.hidden = true; }
    stickerState.loading = true;
    try {
      var data = await API.stickers(stickerState.query, 60);
      var page = safeArray(data, 'stickers').map(function (s) { return { id: s.id, name: s.name, mime: s.mime, url: s.url, emotion: s.emotion }; });
      stickerState.total = Number(data && data.total) || page.length;
      stickerState.items = stickerState.items.concat(page);
      stickerState.offset += page.length;
      renderStickerGrid(page);
      if (!stickerState.items.length) {
        var empty = document.createElement('p'); empty.className = 'sticker-empty';
        empty.textContent = stickerState.query ? '没有匹配的表情，换个词试试' : '还没有索引到表情包';
        stickerGrid.appendChild(empty);
      }
      stickerMore.hidden = stickerState.total <= stickerState.items.length;
    } catch (error) { showError('表情包加载失败：' + error.message); }
    finally { stickerState.loading = false; }
  }
  function renderStickerGrid(items) {
    items.forEach(function (sticker) {
      var cell = button('', 'sticker-item'); cell.type = 'button';
      cell.title = sticker.name + (sticker.emotion ? ' · ' + sticker.emotion : '');
      var img = document.createElement('img'); img.src = API.url(sticker.url); img.alt = sticker.name; img.loading = 'lazy';
      cell.appendChild(img);
      cell.addEventListener('click', function () { sendSticker(sticker); });
      stickerGrid.appendChild(cell);
    });
  }

  /* 清空按钮已移除，这里不再绑定 createConversation。 */
  /* 页内表单之前完全没绑事件，「保存地址」是 type=submit，点一下就走
     表单默认提交、整页刷新。这里拦住默认提交，改为保存地址。 */
  /* 未登录时点「连接 / 登录」直接送去 ZF 语音登录页，登录完带 next 回 AI Hub。
     游客账号也可以进入 AI Hub；站点写操作工具仍由服务端按 admin 角色拦截。 */
  function gotoVoiceLogin() {
    var next = location.pathname + location.search;
    location.href = '/voice/login?next=' + encodeURIComponent(next);
  }
  async function connectOrLogin() {
    if (!API.configured()) { showError('管理员尚未在后台配置本地 AI 网关地址'); return; }
    var voice = await voiceMe();
    if (!voice.ok) { gotoVoiceLogin(); return; }
    connectAI({ auto: false });
  }

  /* 顶栏「连接 / 登录」同时承担手动重试与首次登录入口。 */
  if (el['ai-connect']) el['ai-connect'].addEventListener('click', function () { connectOrLogin(); });
  if (el['user-info']) {
    el['user-info'].addEventListener('click', function () {
      if (el['user-info'].disabled) return;
      var user = (state.session && state.session.user) || {};
      var name = user.name || user.displayName || user.username || user.id || '已认证';
      window.alert('本地 AI 身份\n\n昵称：' + name + '\n角色：' + (user.role === 'admin' ? '管理员' : user.role === 'user' ? '普通用户' : user.role === 'guest' ? '游客' : String(user.role || '用户')) + '\nID：' + user.id);
    });
  }
  el['send-button'].addEventListener('click', sendMessage);
  el['stop-button'].addEventListener('click', stopGeneration);
  el['message-input'].addEventListener('input', function () { autoGrowInput(); updateComposer(); });
  el['message-input'].addEventListener('keydown', function (event) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(); } });
  el['file-input'].addEventListener('change', function () { enqueueFiles(el['file-input'].files); el['file-input'].value = ''; });
  el['message-input'].addEventListener('paste', function (event) { var files = Array.from(event.clipboardData && event.clipboardData.items || []).filter(function (item) { return item.kind === 'file' && item.type.indexOf('image/') === 0; }).map(function (item) { return item.getAsFile(); }).filter(Boolean); if (files.length) { enqueueFiles(files); toast('图片已加入附件队列，发送时将上传到本地服务。'); } });
  var dragDepth = 0;
  el['composer-wrap'].addEventListener('dragenter', function (event) { if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return; event.preventDefault(); dragDepth++; el['composer-wrap'].classList.add('is-dragging'); });
  el['composer-wrap'].addEventListener('dragover', function (event) { if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault(); });
  el['composer-wrap'].addEventListener('dragleave', function () { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) el['composer-wrap'].classList.remove('is-dragging'); });
  el['composer-wrap'].addEventListener('drop', function (event) { event.preventDefault(); dragDepth = 0; el['composer-wrap'].classList.remove('is-dragging'); enqueueFiles(event.dataTransfer.files); });
  el['sidebar-open'].addEventListener('click', openSidebar); el['sidebar-close'].addEventListener('click', closeSidebar); el['sidebar-scrim'].addEventListener('click', closeSidebar);
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if (stickerState.open) { closeStickerPanel(); return; }
    if (el.sidebar.classList.contains('is-open')) closeSidebar();
  });
  window.addEventListener('beforeunload', function () { if (state.controller) state.controller.abort(); objectUrls.forEach(function (url) { URL.revokeObjectURL(url); }); clearTimeout(state.toastTimer); });
  autoGrowInput();
  /* 表情包面板入口按钮是运行时建出来的，这里先挂上。 */
  try { buildStickerPanel(); } catch (err) { console.warn('[ai-hub] panel init failed', err); }
  /* 把恢复出来的地址回填到输入框，否则用户看不到当前连的是哪台服务。 */
  bootstrapHubTheme();
  updateComposer(); bootstrap();
})();
