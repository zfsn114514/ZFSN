/* ══════════════════════════════════════════════════════════════
   AI 后端配置接口 —— 单元测试
   用真实 SQLite + schema/0001_init.sql 模拟 D1，直接调用 handleAISettings，
   覆盖：管理员鉴权、Key 不回显、公网 http 拒绝、桥接密钥校验、模型列表。
   运行：npm run ai:test:settings
   ══════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleAISettings, handleAISiteAction, normalizeAISettings, normalizeBaseUrl } from '../src/ai-settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chatId = '0123456789abcdef0123456789abcdef';
const db = new DatabaseSync(':memory:');
for (const file of fs.readdirSync(path.join(ROOT, 'schema')).filter((name) => name.endsWith('.sql')).sort()) {
  db.exec(fs.readFileSync(path.join(ROOT, 'schema', file), 'utf8'));
}

const toBind = (v) => (v === undefined ? null : v);
const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    const withArgs = (args) => ({
      async first() { const r = stmt.get(...args.map(toBind)); return r === undefined ? null : r; },
      async all() { return { results: stmt.all(...args.map(toBind)) }; },
      async run() { const r = stmt.run(...args.map(toBind)); return { success: true, meta: { changes: Number(r.changes) || 0 } }; }
    });
    return Object.assign(withArgs([]), { bind(...args) { return withArgs(args); } });
  }
};

const ADMIN_TOKEN = 'test-admin-token-' + 'a'.repeat(20);
db.prepare('INSERT INTO sessions (token, ip, ua, exp, at) VALUES (?, ?, ?, ?, ?)')
  .run(ADMIN_TOKEN, '127.0.0.1', 'test', Date.now() + 3600000, '2026-11-29 10:00:00');
db.prepare('INSERT INTO works (id, title, descr, link, cover, tag, images, video, files, ord, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run('work123456', '测试作品', '说明', '', '', '', '[]', '', '[]', 0, Date.now(), '2026-11-29 10:00:00');
const BRIDGE_SECRET = 'bridge-' + 'b'.repeat(40);
const env = { DB, AI_BRIDGE_SECRET: BRIDGE_SECRET, TZ_OFFSET: 8 };

const req = (pathname, { method = 'GET', body, token, bridge } = {}) => {
  const headers = {};
  if (token) headers['x-admin-token'] = token;
  if (bridge) headers['x-ai-bridge-secret'] = bridge;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request('https://site.test' + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
};
const call = (pathname, opts) => handleAISettings(req(pathname, opts), env, {}, new URL('https://site.test' + pathname));
const callAction = (pathname, opts) => handleAISiteAction(req(pathname, opts), env, new URL('https://site.test' + pathname));

/* ── 校验函数 ─────────────────────────────────────────────── */
assert.equal(normalizeBaseUrl('https://api.deepseek.com/v1/', 'openai'), 'https://api.deepseek.com/v1');
assert.equal(normalizeBaseUrl('https://api.openai.com/v1/chat/completions', 'openai'), 'https://api.openai.com/v1');
assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/api/chat', 'ollama'), 'http://127.0.0.1:11434');
assert.throws(() => normalizeBaseUrl('http://api.example.com/v1', 'openai'), /https/);
assert.throws(() => normalizeAISettings({ provider: 'openai', baseUrl: 'https://x.test/v1' }, {}), /LLM 模型必填/);

/* ── 管理员读写 ───────────────────────────────────────────── */
let res = await call('/api/admin/ai-settings');
assert.equal(res.status, 401, '没有管理员会话不能读');

res = await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai', hubUrl: 'https://ai.example.dpdns.org', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-1234', llmModel: 'deepseek-chat', vlmModel: 'qwen-vl-max' } });
assert.equal(res.status, 200);
let view = await res.json();
assert.equal(view.provider, 'openai');
assert.equal(view.hubUrl, 'https://ai.example.dpdns.org');
assert.equal(view.hasKey, true);
assert.equal(view.keyHint, '1234');
assert.equal(view.updated.length, 19, '保存时写入时间戳');
assert.equal(JSON.stringify(view).includes('sk-secret'), false, 'Key 明文不能回传给浏览器');

res = await call('/api/admin/ai-settings', { token: ADMIN_TOKEN });
view = await res.json();
assert.equal(view.llmModel, 'deepseek-chat');
assert.equal(view.hasKey, true);

res = await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai', baseUrl: 'http://api.example.com/v1', llmModel: 'x' } });
assert.equal(res.status, 400, '公网地址必须 https');
assert.match((await res.json()).error, /https/);

res = await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'off' } });
assert.equal(res.status, 200);
view = await res.json();
assert.equal(view.provider, 'off');
assert.equal(view.baseUrl, 'https://api.deepseek.com/v1', '关闭时保留地址与模型');
assert.equal(view.hasKey, true, '关闭时保留 Key');

/* ── 公开网关入口：不返回 Key，只给前端连接地址 ───────────── */
res = await call('/api/ai/hub-config');
assert.equal(res.status, 200);
const hubConfig = await res.json();
assert.equal(hubConfig.hubUrl, 'https://ai.example.dpdns.org');
assert.equal(hubConfig.provider, 'off');
assert.equal(hubConfig.configured, false);
assert.equal(JSON.stringify(hubConfig).includes('sk-secret'), false);

/* ── 网关桥接接口 ─────────────────────────────────────────── */
res = await call('/api/ai/settings', { bridge: 'wrong' });
assert.equal(res.status, 401);
res = await call('/api/ai/settings');
assert.equal(res.status, 401, '没有密钥头直接拒绝');
res = await call('/api/ai/settings', { bridge: BRIDGE_SECRET });
assert.equal(res.status, 200);
const bridged = await res.json();
assert.equal(bridged.settings.hubUrl, 'https://ai.example.dpdns.org');
assert.equal(bridged.settings.apiKey, 'sk-secret-1234', '网关能读到完整 Key');
assert.equal(bridged.settings.llmModel, 'deepseek-chat');

/* ── 模型列表（mock 上游）────────────────────────────────── */
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  assert.match(String(url), /https:\/\/api\.deepseek\.com\/v1\/models/);
  return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};
try {
  res = await call('/api/admin/ai-settings/models', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai' } });
  assert.equal(res.status, 200);
  const models = await res.json();
  assert.deepEqual(models.models, ['deepseek-chat', 'deepseek-reasoner']);
} finally { globalThis.fetch = realFetch; }

/* 清空 Key 后 hasKey 变 false */
res = await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai', clearKey: true } });
assert.equal(res.status, 200);
view = await res.json();
assert.equal(view.hasKey, false);

/* ── 人格管理代理 ─────────────────────────────────────────────
   Cloudflare 只转发：鉴权走管理员 Token，网关那头用桥接密钥。
   人格数据真正存在本地网关，所以这里全部 mock 掉 fetch。 */
const calls = [];
globalThis.fetch = async (url, init) => {
  const method = (init && init.method) || 'GET';
  calls.push({ url: String(url), method, headers: Object.assign({}, (init && init.headers) || {}), body: init && init.body });
  const target = String(url);
  const json = (value, status) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  if (target === 'https://ai.example.dpdns.org/api/admin/personas' && method === 'GET') {
    return json({ personas: [{ id: 'helper', name: 'Helper', model: 'auto', avatar: '/assets/helper.png', public: true, enabled: true, tool_permissions: [], conversation_count: 0 }], tools: [{ name: 'send_sticker', description: 'send one sticker' }] }, 200);
  }
  if (target === 'https://ai.example.dpdns.org/api/admin/personas' && method === 'POST') {
    return json({ ok: true, persona: { id: 'abcdef123456', name: '新人格' } }, 201);
  }
  if (target === 'https://ai.example.dpdns.org/api/admin/personas/helper') return json({ ok: true }, 200);
  if (target === 'https://ai.example.dpdns.org/api/admin/conversations') {
    return json({ ok: true, conversations: [{ id: chatId, persona_id: 'helper', user_id: 'u1', user_name: 'Test', persona_name: 'Helper', message_count: 2, updated_at: 1764400000000, last_user_message: 'hi' }] }, 200);
  }
  if (target === 'https://ai.example.dpdns.org/api/admin/conversations/' + chatId) {
    return json({ ok: true, conversation: { id: chatId, user_id: 'u1', user_name: 'Test' }, persona: { id: 'helper', name: 'Helper', model: 'auto' }, messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] }, 200);
  }
  throw new Error('unexpected upstream call ' + target);
};
try {
  res = await call('/api/admin/ai-personas');
  assert.equal(res.status, 401, '人格接口同样要管理员会话');

  res = await call('/api/admin/ai-personas', { token: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  const personaList = await res.json();
  assert.equal(personaList.personas[0].id, 'helper');
  assert.equal(personaList.tools[0].name, 'send_sticker');
  assert.equal(calls.at(-1).method, 'GET');
  assert.equal(calls.at(-1).headers['x-ai-bridge-secret'], BRIDGE_SECRET, '转发时带上桥接密钥');
  assert.equal(JSON.stringify(personaList).includes(BRIDGE_SECRET), false, '密钥不回传给浏览器');

  res = await call('/api/admin/ai-personas', { method: 'POST', token: ADMIN_TOKEN, body: { name: '', system_prompt: 'x' } });
  assert.equal(res.status, 400, '名称必填');

  res = await call('/api/admin/ai-personas', { method: 'POST', token: ADMIN_TOKEN, body: { name: '新人格', system_prompt: '按这个风格说话', model: 'qwen2.5:7b', avatar: 'https://cdn.example.com/new.webp', public: true, enabled: true, tool_permissions: ['send_sticker'] } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(calls.at(-1).body).model, 'qwen2.5:7b', '每个人格可以单独指定模型');
  assert.equal(JSON.parse(calls.at(-1).body).avatar, 'https://cdn.example.com/new.webp', '头像地址会转发到网关');
  assert.equal((await res.json()).persona.id, 'abcdef123456');

  res = await call('/api/admin/ai-personas', { method: 'POST', token: ADMIN_TOKEN, body: { name: '坏头像', system_prompt: '按这个风格说话', avatar: 'data:image/png;base64,AAA=' } });
  assert.equal(res.status, 400, 'Worker 入口拒绝 data URL 头像');

  res = await call('/api/admin/ai-personas/helper', { method: 'PATCH', token: ADMIN_TOKEN, body: { model: 'deepseek-reasoner', avatar: '/assets/helper.jpg' } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(calls.at(-1).body).model, 'deepseek-reasoner');
  assert.equal(JSON.parse(calls.at(-1).body).avatar, '/assets/helper.jpg');
  assert.equal(Object.keys(JSON.parse(calls.at(-1).body)).includes('system_prompt'), false, 'PATCH 只发改过的字段');

  /* 人格改名后，他此前以 AI 身份留在作品下的评论署名要一起改掉 */
  db.prepare("INSERT INTO comments (id, work_id, name, text, ip, geo, ua, ts, time, avatar) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run('cmtrename01', 'work123456', 'Helper', '改名前的旧评论', 'ai:secret', '{}', 'ai-gateway', Date.now(), '2026-11-29 10:00:00', '');
  res = await call('/api/admin/ai-personas/helper', { method: 'PATCH', token: ADMIN_TOKEN, body: { name: '新名字' } });
  assert.equal(res.status, 200);
  assert.equal(db.prepare("SELECT name FROM comments WHERE id = 'cmtrename01'").get().name, '新名字', '改名后历史 AI 评论署名同步更新');

  res = await call('/api/admin/ai-personas/helper', { method: 'DELETE', token: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  assert.equal(calls.at(-1).method, 'DELETE');

  res = await call('/api/admin/ai-personas/helper', { method: 'PUT', token: ADMIN_TOKEN });
  assert.equal(res.status, 405);

  res = await call('/api/admin/ai-conversations');
  assert.equal(res.status, 401, '聊天记录接口要管理员会话');
  res = await call('/api/admin/ai-conversations', { token: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  const chatList = await res.json();
  assert.equal(chatList.conversations[0].id, chatId);
  assert.equal(chatList.conversations[0].user_name, 'Test');
  assert.equal(calls.at(-1).url, 'https://ai.example.dpdns.org/api/admin/conversations', '转发到网关的只读会话接口');
  assert.equal(calls.at(-1).headers['x-ai-bridge-secret'], BRIDGE_SECRET);

  res = await call('/api/admin/ai-conversations/' + chatId, { token: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  const chatDetail = await res.json();
  assert.equal(chatDetail.messages.length, 2);
  assert.equal(chatDetail.persona.name, 'Helper');
  assert.equal(JSON.stringify(chatDetail).includes(BRIDGE_SECRET), false, '聊天详情也不回传密钥');
} finally { globalThis.fetch = realFetch; }

/* ── AI 网关站点写操作：只认桥接密钥，评论署名由网关人格名带入 ── */
res = await callAction('/api/ai-action/works/work123456/like', { method: 'POST', body: {} });
assert.equal(res.status, 401, '错误桥接密钥不能点赞');
res = await callAction('/api/ai-action/works/work123456/like', { method: 'POST', bridge: BRIDGE_SECRET, body: {} });
assert.equal(res.status, 200);
let action = await res.json();
assert.equal(action.source, 'ai');
assert.equal(action.liked, true);

/* 重复点赞必须是幂等的：第二次不能把赞取消掉 */
res = await callAction('/api/ai-action/works/work123456/like', { method: 'POST', bridge: BRIDGE_SECRET, body: {} });
assert.equal(res.status, 200);
action = await res.json();
assert.equal(action.liked, true, '重复点赞仍返回已点赞');
assert.equal(action.already, true, '重复点赞标记 already');
assert.equal(action.likes, 1, '重复点赞后计数保持 1，不能被取消');

res = await callAction('/api/ai-action/works/work123456/comments', { method: 'POST', bridge: BRIDGE_SECRET, body: { name: '性压抑小妹妹', text: '这张作品氛围很安静。' } });
assert.equal(res.status, 200);
action = await res.json();
assert.equal(action.item.name, '性压抑小妹妹', '评论显示人格名');
assert.equal(action.item.text, '这张作品氛围很安静。');
assert.equal(action.item.source, 'ai');

/* AI 评论把人偏 ID 记进 ua，人格以后改名时能精确找到这些评论 */
res = await callAction('/api/ai-action/works/work123456/comments', { method: 'POST', bridge: BRIDGE_SECRET, body: { name: 'Z酱', text: '带人格 ID 的评论', persona_id: 'helper' } });
assert.equal(res.status, 200);
assert.equal(db.prepare("SELECT ua FROM comments WHERE text = '带人格 ID 的评论'").get().ua, 'ai-gateway:helper', 'ua 里记下人格 ID');

res = await callAction('/api/ai-action/works/work123456/comments', { method: 'POST', bridge: BRIDGE_SECRET, body: { name: '', text: '没有署名' } });
assert.equal(res.status, 400, '空署名被拒绝');

res = await callAction('/api/ai-action/works/notexist/comments', { method: 'POST', bridge: BRIDGE_SECRET, body: { name: 'AI', text: '找不到作品' } });
assert.equal(res.status, 404, '不存在作品不能评论');

res = await callAction('/api/ai-action/works/work123456/delete', { method: 'POST', bridge: BRIDGE_SECRET });
assert.equal(res, null, '未注册的 AI 操作路径返回 null，交给普通 API 路由');

res = await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai', hubUrl: '', baseUrl: 'https://api.deepseek.com/v1', llmModel: 'deepseek-chat' } });
assert.equal(res.status, 200);
res = await call('/api/admin/ai-personas', { token: ADMIN_TOKEN });
assert.equal(res.status, 502);
assert.match((await res.json()).error, /网关地址/, '没填网关地址时给明确提示');
await call('/api/admin/ai-settings', { method: 'POST', token: ADMIN_TOKEN, body: { provider: 'openai', hubUrl: 'https://ai.example.dpdns.org' } });

console.log('AI settings: admin auth, key masking, url rules, bridge secret, model list, persona proxy, chat proxy passed.');
