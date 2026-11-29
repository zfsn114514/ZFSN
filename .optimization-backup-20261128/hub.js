(function () {
  'use strict';

  /* All HTTP access lives here. Set baseUrl to an explicitly configured,
     same-origin local AI service path only; blank means no network requests. */
  var API = {
    baseUrl: '',
    storageKey: 'zfsn_ai_endpoint',
    endpoints: {
      health: '/health', exchange: '/auth/exchange', session: '/api/session', personas: '/api/personas',
      conversations: '/api/conversations', files: '/api/files'
    },
    setBaseUrl: function (value) {
      var parsed;
      try { parsed = new URL(String(value).trim()); } catch (_) { throw new Error('请输入有效的 http 或 https 服务地址'); }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('服务地址只允许 http 或 https');
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('地址不能包含账号、密码、查询参数或片段');
      this.baseUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '');
      localStorage.setItem(this.storageKey, this.baseUrl);
      return this.baseUrl;
    },
    configured: function () { return typeof this.baseUrl === 'string' && this.baseUrl.trim().length > 0; },
    url: function (path) { return this.baseUrl.replace(/\/$/, '') + path; },
    request: async function (path, options) {
      if (!this.configured()) throw new Error('尚未配置本地 AI 服务');
      var opts = Object.assign({ credentials: 'include' }, options || {});
      /* 普通请求 12 秒超时；SSE 由调用方传自己的 signal，超时交给 stop 按钮控制。 */
      var timer = null;
      if (!opts.signal) {
        var controller = new AbortController();
        opts.signal = controller.signal;
        timer = setTimeout(function () { controller.abort(); }, 12000);
      }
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
    createConversation: async function (body) { return (await this.request(this.endpoints.conversations, jsonOptions('POST', body))).json(); },
    messages: async function (id) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/messages', { headers: { Accept: 'application/json' } })).json(); },
    send: function (id, payload, signal) { return this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/messages', jsonOptions('POST', payload, signal, 'text/event-stream')); },
    stop: async function (id) { return (await this.request(this.endpoints.conversations + '/' + encodeURIComponent(id) + '/stop', jsonOptions('POST', {}))).json(); },
    upload: async function (file, signal) { var form = new FormData(); form.append('file', file); return (await this.request(this.endpoints.files, { method: 'POST', body: form, signal })).json(); },
    fileInfo: async function (id) { return (await this.request(this.endpoints.files + '/' + encodeURIComponent(id), { headers: { Accept: 'application/json' } })).json(); }
  };
  function jsonOptions(method, body, signal, accept) {
    return { method: method, headers: { 'Content-Type': 'application/json', Accept: accept || 'application/json' }, body: JSON.stringify(body), signal: signal };
  }
  window.ZFSNAIHubAPI = API;

  /* 刷新后恢复上次填过的服务地址：之前只写 localStorage 从不读回，
     每次刷新都要重新输入一遍。校验交给 setBaseUrl，非法值直接丢弃。 */
  (function restoreEndpoint() {
    try {
      var saved = localStorage.getItem(API.storageKey);
      if (saved) API.setBaseUrl(saved);
    } catch (_) { try { localStorage.removeItem(API.storageKey); } catch (_) {} }
  })();

  /* 连接 / 登录：地址来自页内表单，不再用 window.prompt / alert
     （那套和页内表单是两套校验规则，且会被浏览器拦截弹窗）。 */
  async function connectAI() {
    var input = document.getElementById('server-url');
    var value = input && input.value ? input.value.trim() : API.baseUrl;
    if (!value) { showError('请先填写本地 AI 服务地址'); if (input) input.focus(); return; }
    clearError();
    try {
      API.setBaseUrl(value);
      if (input) input.value = API.baseUrl;
    } catch (error) { showError(error.message); if (input) input.focus(); return; }
    setService('连接中…', 'pending');
    try {
      await API.health();
      var response = await fetch('/api/voice/ai-assertion', { method: 'POST', credentials: 'include', headers: { Accept: 'application/json' } });
      var assertion = await response.json().catch(function () { return {}; });
      if (!response.ok || !assertion.assertion) throw new Error(assertion.error || '请先登录 ZF 语音');
      await API.request('/auth/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ assertion: assertion.assertion }) });
      toast('已连接本地 AI 服务');
      loadServerData();
    } catch (error) {
      showError('连接或登录失败：' + (error.message || '请检查服务状态与 Tunnel 配置'));
      loadServerData();
    }
  }

  /* 「保存地址」按钮：只保存并在保存后做一次健康检查，不做登录。 */
  function saveEndpoint() {
    var input = document.getElementById('server-url');
    var value = input && input.value ? input.value.trim() : '';
    if (!value) { showError('请先填写本地 AI 服务地址'); if (input) input.focus(); return; }
    clearError();
    try { API.setBaseUrl(value); if (input) input.value = API.baseUrl; }
    catch (error) { showError(error.message); if (input) input.focus(); return; }
    toast('地址已保存');
    loadServerData();
  }

  var el = {};
  ['sidebar','sidebar-open','sidebar-close','sidebar-scrim','new-chat','conversation-list','history-state','persona-list','persona-state','identity-state','identity-dot','user-info','service-status','service-label','welcome','connection-title','connection-detail','messages','inline-error','message-input','send-button','stop-button','input-note','composer-hint','file-input','attachment-strip','composer-wrap','drop-overlay','toast','persona-chip','server-form','server-url','save-server','login-button'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });
  var state = { online: false, session: null, personaId: null, personaName: '', personas: [], conversationId: null, conversations: [], files: [], controller: null, generating: false, sidebarReturnFocus: null, toastTimer: null };
  var objectUrls = new Set();
  var MAX_FILES = 8, MAX_SIZE = 20 * 1024 * 1024;

  function setService(label, mode) {
    el['service-label'].textContent = label;
    var dot = el['service-status'].querySelector('.status-dot');
    dot.className = 'status-dot ' + mode;
  }
  function showError(message) {
    el['inline-error'].textContent = message;
    el['inline-error'].hidden = false;
  }
  function clearError() { el['inline-error'].textContent = ''; el['inline-error'].hidden = true; }
  function toast(message) {
    el.toast.textContent = message; el.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2800);
  }
  function safeArray(value, key) { return Array.isArray(value) ? value : value && Array.isArray(value[key]) ? value[key] : []; }
  function textOf(value) { return typeof value === 'string' ? value : ''; }
  function addPlaceholder(container, text) { var p = document.createElement('p'); p.className = 'side-placeholder'; p.textContent = text; container.replaceChildren(p); }
  function button(label, className) { var b = document.createElement('button'); b.type = 'button'; b.className = className || ''; b.textContent = label; return b; }

  function loadServerData() {
    if (!API.configured()) {
      setService('尚未配置本地 AI 服务', 'pending');
      el['connection-title'].textContent = '尚未配置本地 AI 服务';
      el['connection-detail'].textContent = '点击右上角“连接 / 登录”，填写 Tunnel 服务地址并使用 ZF 语音账号登录。';
      return;
    }
    setService('连接中…', 'pending');
    Promise.allSettled([API.health(), API.session(), API.personas(), API.conversations()]).then(function (results) {
      if (results[0].status === 'fulfilled') {
        state.online = true; setService('在线', 'online');
        el['connection-title'].textContent = '本地 AI 服务在线';
        el['connection-detail'].textContent = '会话与人格数据来自服务端。身份登录状态仍需服务端会话接口确认。';
      } else {
        state.online = false; setService('离线', 'offline');
        el['connection-title'].textContent = '本地 AI 服务不可用';
        el['connection-detail'].textContent = results[0].reason && results[0].reason.message || '健康检查失败';
      }
      if (results[1].status === 'fulfilled') {
        state.session = results[1].value;
        var authenticated = state.session && state.session.authenticated === true;
        el['identity-state'].textContent = authenticated ? '服务端会话已认证' : '身份登录服务尚未连接或未认证';
        el['identity-dot'].className = 'status-dot ' + (authenticated ? 'online' : 'offline');
        el['user-info'].disabled = !authenticated;
      } else {
        el['identity-state'].textContent = '身份登录服务尚未连接';
        el['identity-dot'].className = 'status-dot offline';
      }
      if (results[2].status === 'fulfilled') renderPersonas(safeArray(results[2].value, 'personas'));
      else { addPlaceholder(el['persona-list'], '人格加载失败：' + (results[2].reason.message || '服务错误')); el['persona-state'].textContent = '加载失败'; }
      if (results[3].status === 'fulfilled') renderConversations(safeArray(results[3].value, 'conversations'));
      else { addPlaceholder(el['conversation-list'], '会话加载失败：' + (results[3].reason.message || '服务错误')); el['history-state'].textContent = '加载失败'; }
      updateComposer();
    });
  }
  function renderPersonas(items) {
    state.personas = items.filter(function (persona) { return persona && typeof persona.id === 'string' && typeof persona.name === 'string'; });
    el['persona-state'].textContent = state.personas.length ? String(state.personas.length) + ' 个' : '无可用人格';
    if (!state.personas.length) { addPlaceholder(el['persona-list'], '服务端未提供可用人格。'); return; }
    var fragment = document.createDocumentFragment();
    state.personas.forEach(function (persona) {
      var b = button('✳  ' + persona.name, 'side-entry'); b.dataset.personaId = persona.id;
      b.setAttribute('aria-current', String(persona.id === state.personaId));
      b.addEventListener('click', function () { selectPersona(persona); });
      fragment.appendChild(b);
    });
    el['persona-list'].replaceChildren(fragment);
  }
  function renderConversations(items) {
    state.conversations = items.filter(function (conversation) { return conversation && typeof conversation.id === 'string'; });
    el['history-state'].textContent = state.conversations.length ? String(state.conversations.length) + ' 条' : '暂无会话';
    if (!state.conversations.length) { addPlaceholder(el['conversation-list'], '服务端尚无会话记录。'); return; }
    var fragment = document.createDocumentFragment();
    state.conversations.forEach(function (conversation) {
      var b = button('◷  ' + (textOf(conversation.title) || '未命名会话'), 'side-entry'); b.dataset.conversationId = conversation.id;
      b.setAttribute('aria-current', String(conversation.id === state.conversationId));
      b.addEventListener('click', function () { switchConversation(conversation.id); }); fragment.appendChild(b);
    });
    el['conversation-list'].replaceChildren(fragment);
  }
  function updatePersonaChip() {
    var chip = el['persona-chip'];
    if (!chip) return;
    var name = state.personaName;
    if (!name) {
      var picked = state.personas.filter(function (p) { return p.id === state.personaId; })[0];
      name = picked ? picked.name : '';
    }
    chip.textContent = name ? '人格 · ' + name : '';
    chip.hidden = !name;
  }
  function hasDraft() { return el['message-input'].value.trim().length > 0 || state.files.length > 0; }
  function confirmDiscard() { return !hasDraft() || window.confirm('当前输入或附件尚未发送。切换后会丢弃，是否继续？'); }
  async function selectPersona(persona) {
    if (state.generating || !confirmDiscard()) return;
    state.personaId = persona.id; el['message-input'].value = ''; clearAttachments();
    renderPersonas(state.personas);
    state.personaName = persona.name;
    updatePersonaChip();
    if (state.conversationId) await switchConversation(state.conversationId, true);
    updateComposer();
  }
  async function switchConversation(id, force) {
    if (!force && (state.generating || !confirmDiscard())) return;
    if (!force) { el['message-input'].value = ''; clearAttachments(); }
    state.conversationId = id; clearError();
    /* 会话在服务端绑定的是某个具体人格，切过去时同步过来，避免用 A 人格
       的会话继续按 B 人格发消息。 */
    var target = state.conversations.filter(function (c) { return c.id === id; })[0];
    if (target && typeof target.persona_id === 'string' && target.persona_id !== state.personaId) {
      state.personaId = target.persona_id;
      state.personaName = '';
      renderPersonas(state.personas);
      updatePersonaChip();
    }
    el['conversation-list'].querySelectorAll('.side-entry').forEach(function (item) { item.setAttribute('aria-current', String(item.dataset.conversationId === id)); });
    el.welcome.hidden = true; el.messages.hidden = false; el.messages.replaceChildren();
    setService('载入会话…', 'pending');
    try { var data = await API.messages(id); renderMessages(safeArray(data, 'messages')); setService(state.online ? '在线' : '离线', state.online ? 'online' : 'offline'); }
    catch (error) { showError('会话消息读取失败：' + error.message); setService('会话读取失败', 'offline'); }
    updateComposer();
  }
  function renderMessages(messages) {
    el.messages.replaceChildren();
    messages.forEach(function (item) {
      if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return;
      appendMessage(item.role, item.content, item.id);
    });
  }
  function appendMessage(role, content, messageId) {
    var article = document.createElement('article'); article.className = 'message ' + role;
    var avatar = document.createElement('span'); avatar.className = 'message-avatar'; avatar.textContent = role === 'user' ? '你' : 'AI';
    var body = document.createElement('div'); body.className = 'message-content';
    var text = document.createElement('div'); text.className = 'message-body';
    renderSafeMarkdown(text, content);
    body.appendChild(text);
    if (role === 'assistant' && messageId) {
      var tools = document.createElement('div'); tools.className = 'message-tools';
      var copy = button('复制'); copy.addEventListener('click', function () { navigator.clipboard.writeText(content).then(function () { toast('已复制'); }).catch(function () { toast('复制不可用'); }); }); tools.appendChild(copy);
      body.appendChild(tools);
    }
    article.append(avatar, body); el.messages.appendChild(article); return text;
  }
  function renderSafeMarkdown(target, source) {
    /* No HTML parsing: HTML supplied by either party is always literal text. */
    var lines = String(source).split(/\r?\n/), fragment = document.createDocumentFragment(), paragraph = [];
    var code = false, codeLines = [], lang = '';
    function inline(text, node) {
      var re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g, last = 0, match;
      while ((match = re.exec(text))) {
        node.appendChild(document.createTextNode(text.slice(last, match.index)));
        var token = match[0], out;
        if (token[0] === '`') { out = document.createElement('code'); out.textContent = token.slice(1, -1); }
        else if (token.slice(0, 2) === '**') { out = document.createElement('strong'); out.textContent = token.slice(2, -2); }
        else if (token[0] === '*') { out = document.createElement('em'); out.textContent = token.slice(1, -1); }
        else { out = document.createTextNode(token.slice(1, token.indexOf(']('))); }
        node.appendChild(out); last = re.lastIndex;
      }
      node.appendChild(document.createTextNode(text.slice(last)));
    }
    function flushParagraph() { if (!paragraph.length) return; var p = document.createElement('p'); inline(paragraph.join(' '), p); fragment.appendChild(p); paragraph = []; }
    /* 列表是模型输出里最常见的结构，之前整段塞进 <p>，换行全丢。 */
    var list = null, listTag = '';
    function flushList() { if (list) { fragment.appendChild(list); list = null; listTag = ''; } }
    lines.forEach(function (line) {
      var fence = /^```([^`]*)$/.exec(line);
      if (fence) { if (!code) { flushParagraph(); flushList(); code = true; lang = fence[1]; } else { var pre = document.createElement('pre'), c = document.createElement('code'); c.textContent = codeLines.join('\n'); if (lang) c.dataset.language = lang.slice(0, 24); pre.appendChild(c); fragment.appendChild(pre); code = false; codeLines = []; lang = ''; } return; }
      if (code) { codeLines.push(line); return; }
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
  async function createConversation() {
    if (!API.configured() || !state.online) { toast('本地 AI 服务未连接'); return; }
    if (state.generating || !confirmDiscard()) return;
    el['new-chat'].disabled = true;
    try {
      var conversation = await API.createConversation({ persona_id: state.personaId });
      if (!conversation || typeof conversation.id !== 'string') throw new Error('服务端未返回有效会话 ID');
      state.conversationId = conversation.id; el['message-input'].value = ''; clearAttachments();
      if (state.conversations.every(function (item) { return item.id !== conversation.id; })) state.conversations.unshift(conversation);
      renderConversations(state.conversations);
      /* 建完就切进去：否则消息区还停留在上一个会话的内容，看起来像"新建没生效"。 */
      await switchConversation(conversation.id, true);
    } catch (error) { showError('无法新建会话：' + error.message); }
    finally { el['new-chat'].disabled = false; }
  }
  function updateComposer() {
    var enabled = state.online && Boolean(state.conversationId) && !state.generating;
    el['message-input'].disabled = !enabled;
    el['send-button'].disabled = !enabled || (!el['message-input'].value.trim() && state.files.length === 0);
    el['input-note'].textContent = !state.online ? '服务未连接 · 暂不可发送' : !state.conversationId ? '请先创建或选择会话' : state.generating ? '正在生成…' : 'Enter 发送 · Shift+Enter 换行';
    el['composer-hint'].textContent = state.files.length ? '附件仅暂存，当前接口不接受' : '附件仅本地暂存；当前对话接口只接受纯文本';
  }
  async function sendMessage() {
    if (!state.online || !state.conversationId || state.generating) return;
    var content = el['message-input'].value.trim(); if (!content && !state.files.length) return;
    /* 本地服务 /messages 只接受纯文本，附件没有承载字段；这里明确告知，
       而不是假装上传成功。 */
    if (state.files.length) { toast('当前本地服务只接受纯文本消息，附件不会随对话发送。'); return; }
    var userContent = content; el['message-input'].value = ''; appendMessage('user', userContent); clearError();
    state.controller = new AbortController(); state.generating = true; setService('正在生成', 'generating'); updateComposer();
    el['stop-button'].hidden = false; el['stop-button'].disabled = false;
    var assistant = appendMessage('assistant', ''); var received = '';
    var chatMain = document.getElementById('chat-main');
    var scrollPending = false;
    /* 每个 token 都 scrollTo 会触发大量重排；每帧最多滚一次。 */
    function scrollToBottom() {
      if (scrollPending) return;
      scrollPending = true;
      requestAnimationFrame(function () {
        scrollPending = false;
        if (chatMain) chatMain.scrollTop = chatMain.scrollHeight;
      });
    }
    try {
      var response = await API.send(state.conversationId, { content: userContent, persona_id: state.personaId }, state.controller.signal);
      if (!response.body) throw new Error('服务端未提供 SSE 流');
      await parseSSE(response.body, function (event) {
        if (event.type === 'delta' && typeof event.content === 'string') {
          received += event.content; renderSafeMarkdown(assistant, received); scrollToBottom();
        }
        else if (event.type === 'tool_start') setService('正在执行工具', 'generating');
        else if (event.type === 'error') throw new Error(textOf(event.message) || '生成失败');
      });
    } catch (error) {
      if (error.name !== 'AbortError') showError((received ? '连接中断，已保留已收到的部分内容。' : '发送失败：') + (error.message || '连接中断'));
      /* 出错时主动断开流，避免后台继续下载一个已经没人消费的响应。 */
      if (state.controller) { try { state.controller.abort(); } catch (_) {} }
    } finally {
      state.controller = null; state.generating = false;
      setService(state.online ? '在线' : '离线', state.online ? 'online' : 'offline');
      el['stop-button'].hidden = true; el['stop-button'].disabled = true;
      updateComposer();
    }
  }
  async function parseSSE(stream, onEvent) {
    var reader = stream.getReader(), decoder = new TextDecoder(), buffer = '';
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
      if (file.size > MAX_SIZE) { toast(file.name + ' 超过 20 MB 限制'); return; }
      var item = { id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()), file: file, url: file.type.indexOf('image/') === 0 ? URL.createObjectURL(file) : '', uploaded: false };
      if (item.url) objectUrls.add(item.url); state.files.push(item);
    });
    renderAttachments(); updateComposer();
  }
  function renderAttachments() {
    el['attachment-strip'].replaceChildren(); el['attachment-strip'].hidden = !state.files.length;
    state.files.forEach(function (item) {
      var chip = document.createElement('div'); chip.className = 'attachment-chip';
      if (item.url) { var img = document.createElement('img'); img.src = item.url; img.alt = ''; chip.appendChild(img); }
      else { var icon = document.createElement('span'); icon.className = 'file-icon'; icon.textContent = '▤'; chip.appendChild(icon); }
      var name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = item.file.name + ' · ' + formatSize(item.file.size); chip.appendChild(name);
      var status = document.createElement('span'); status.className = 'attachment-status'; status.textContent = '待本地服务连接后上传'; chip.appendChild(status);
      var remove = button('×', 'attachment-remove'); remove.setAttribute('aria-label', '移除 ' + item.file.name); remove.addEventListener('click', function () { removeFile(item.id); }); chip.appendChild(remove);
      el['attachment-strip'].appendChild(chip);
    });
  }
  function removeFile(id) { var i = state.files.findIndex(function (f) { return f.id === id; }); if (i < 0) return; if (state.files[i].url) { URL.revokeObjectURL(state.files[i].url); objectUrls.delete(state.files[i].url); } state.files.splice(i, 1); renderAttachments(); updateComposer(); }
  function clearAttachments() { state.files.forEach(function (item) { if (item.url) { URL.revokeObjectURL(item.url); objectUrls.delete(item.url); } }); state.files = []; renderAttachments(); }
  function openSidebar() { state.sidebarReturnFocus = document.activeElement; el.sidebar.classList.add('is-open'); el['sidebar-scrim'].hidden = false; el['sidebar-open'].setAttribute('aria-expanded', 'true'); el['sidebar-close'].focus(); }
  function closeSidebar() { el.sidebar.classList.remove('is-open'); el['sidebar-scrim'].hidden = true; el['sidebar-open'].setAttribute('aria-expanded', 'false'); if (state.sidebarReturnFocus && state.sidebarReturnFocus.focus) state.sidebarReturnFocus.focus(); }

  el['new-chat'].addEventListener('click', createConversation);
  document.getElementById('ai-connect').addEventListener('click', connectAI);
  /* 页内表单之前完全没绑事件，「保存地址」是 type=submit，点一下就走
     表单默认提交、整页刷新。这里拦住默认提交，改为保存地址。 */
  if (el['server-form']) {
    el['server-form'].addEventListener('submit', function (event) { event.preventDefault(); saveEndpoint(); });
  } else if (el['save-server']) {
    el['save-server'].addEventListener('click', saveEndpoint);
  }
  if (el['login-button']) el['login-button'].addEventListener('click', connectAI);
  if (el['user-info']) {
    el['user-info'].addEventListener('click', function () {
      if (el['user-info'].disabled) return;
      var user = (state.session && state.session.user) || {};
      toast('服务端身份：' + (user.name || user.id || '已认证') + (user.role ? '（' + user.role + '）' : ''));
    });
  }
  el['send-button'].addEventListener('click', sendMessage);
  el['stop-button'].addEventListener('click', stopGeneration);
  el['message-input'].addEventListener('input', updateComposer);
  el['message-input'].addEventListener('keydown', function (event) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(); } });
  el['file-input'].addEventListener('change', function () { enqueueFiles(el['file-input'].files); el['file-input'].value = ''; });
  el['message-input'].addEventListener('paste', function (event) { var files = Array.from(event.clipboardData && event.clipboardData.items || []).filter(function (item) { return item.kind === 'file' && item.type.indexOf('image/') === 0; }).map(function (item) { return item.getAsFile(); }).filter(Boolean); if (files.length) { enqueueFiles(files); toast('图片已加入本地附件队列，待本地服务连接后上传。'); } });
  var dragDepth = 0;
  el['composer-wrap'].addEventListener('dragenter', function (event) { if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return; event.preventDefault(); dragDepth++; el['composer-wrap'].classList.add('is-dragging'); });
  el['composer-wrap'].addEventListener('dragover', function (event) { if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault(); });
  el['composer-wrap'].addEventListener('dragleave', function () { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) el['composer-wrap'].classList.remove('is-dragging'); });
  el['composer-wrap'].addEventListener('drop', function (event) { event.preventDefault(); dragDepth = 0; el['composer-wrap'].classList.remove('is-dragging'); enqueueFiles(event.dataTransfer.files); toast('文件仅在本地暂存，待本地服务连接后上传。'); });
  el['sidebar-open'].addEventListener('click', openSidebar); el['sidebar-close'].addEventListener('click', closeSidebar); el['sidebar-scrim'].addEventListener('click', closeSidebar);
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && el.sidebar.classList.contains('is-open')) closeSidebar(); });
  window.addEventListener('beforeunload', function () { if (state.controller) state.controller.abort(); objectUrls.forEach(function (url) { URL.revokeObjectURL(url); }); clearTimeout(state.toastTimer); });
  updateComposer(); loadServerData();
})();
