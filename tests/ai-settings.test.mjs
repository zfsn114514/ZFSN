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
import { handleAISettings, normalizeAISettings, normalizeBaseUrl } from '../src/ai-settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(path.join(ROOT, 'schema/0001_init.sql'), 'utf8'));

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

console.log('AI settings: admin auth, key masking, url rules, bridge secret, model list passed.');
