import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleSiteAvatarsAPI } from '../src/site-avatars.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

const ADMIN_TOKEN = 'avatar-admin-' + 'a'.repeat(20);
db.prepare('INSERT INTO sessions (token, ip, ua, exp, at) VALUES (?, ?, ?, ?, ?)')
  .run(ADMIN_TOKEN, '127.0.0.1', 'test', Date.now() + 3600000, '2026-12-05 10:00:00');

const KV = new Map();
const env = {
  DB,
  MEDIA: {
    async put(key, buf) { KV.set(key, Buffer.from(buf)); },
    async get(key) { return KV.has(key) ? KV.get(key) : null; },
    async delete(key) { KV.delete(key); }
  },
  TZ_OFFSET: 8
};

const req = (pathname, { method = 'GET', body, token, form } = {}) => {
  const headers = {};
  if (token) headers['x-admin-token'] = token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request('https://site.test' + pathname, { method, headers, body: body === undefined ? form : JSON.stringify(body) });
};
const call = (pathname, opts) => handleSiteAvatarsAPI(req(pathname, opts), env, {}, new URL('https://site.test' + pathname));
const json = async (r) => r.json();

let r = await call('/api/admin/avatars');
assert.equal(r.status, 401);

r = await call('/api/admin/avatars', { token: ADMIN_TOKEN });
let data = await json(r);
assert.equal(r.status, 200);
assert.deepEqual(data.avatars, []);

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
const form = new FormData();
form.append('file', new File([png], 'me.png', { type: 'image/png' }));
r = await call('/api/admin/avatars', { method: 'POST', token: ADMIN_TOKEN, form });
data = await json(r);
assert.equal(r.status, 200);
assert.ok(KV.has(data.avatar.path.replace(/^\//, '')));

r = await call('/api/admin/avatars', { token: ADMIN_TOKEN });
data = await json(r);
assert.equal(data.avatars.length, 1);

const avatar = data.avatars[0];
r = await call('/api/admin/avatars/' + avatar.id, { method: 'DELETE', token: ADMIN_TOKEN });
data = await json(r);
assert.equal(r.status, 200, JSON.stringify(data));
assert.equal(KV.size, 0);

r = await call('/api/admin/avatars', { token: ADMIN_TOKEN });
data = await json(r);
assert.equal(data.avatars.length, 0);
