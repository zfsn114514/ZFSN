/* ══════════════════════════════════════════════════════════════
   相册后端接口 —— 单元测试
   覆盖：公开分类/文件夹读取、管理员创建分类/文件夹/上传、私密文件夹未解锁隔离。
   ══════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleGalleryAPI } from '../src/gallery.js';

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

const ADMIN_TOKEN = 'gallery-admin-' + 'a'.repeat(20);
db.prepare('INSERT INTO sessions (token, ip, ua, exp, at) VALUES (?, ?, ?, ?, ?)')
  .run(ADMIN_TOKEN, '127.0.0.1', 'test', Date.now() + 3600000, '2026-11-29 10:00:00');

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

const canSeePrivate = async (envArg, request) => request.headers.get('x-private-token') === 'vault-token';

const req = (pathname, { method = 'GET', body, token, form, headers = {} } = {}) => {
  const h = Object.assign({}, headers);
  if (token) h['x-admin-token'] = token;
  if (body !== undefined) h['content-type'] = 'application/json';
  return new Request('https://site.test' + pathname, { method, headers: h, body: body === undefined ? form : JSON.stringify(body) });
};
const call = (pathname, opts) => handleGalleryAPI(req(pathname, opts), env, {}, new URL('https://site.test' + pathname), canSeePrivate);
const json = async (r) => r.json();

/* 未登录不能创建分类。 */
let r = await call('/api/admin/gallery/categories', { method: 'POST', body: { name: '日常' } });
assert.equal(r.status, 401);

r = await call('/api/admin/gallery/categories', { method: 'POST', token: ADMIN_TOKEN, body: { name: '日常' } });
assert.equal(r.status, 200);
const daily = (await json(r)).category;
assert.equal(daily.name, '日常');

r = await call('/api/admin/gallery/folders', { method: 'POST', token: ADMIN_TOKEN, body: { name: '公开相册', categoryId: daily.id } });
assert.equal(r.status, 200);
const publicFolder = (await json(r)).folder;

r = await call('/api/admin/gallery/folders', { method: 'POST', token: ADMIN_TOKEN, body: { name: '私密相册', categoryId: daily.id, private: true } });
assert.equal(r.status, 200);
const privateFolder = (await json(r)).folder;

/* 公开列表未解锁时看不到私密文件夹。 */
r = await call('/api/gallery/folders');
let data = await json(r);
assert.equal(data.folders.length, 1);
assert.equal(data.folders[0].id, publicFolder.id);
assert.equal(data.hasPrivate, true);
assert.equal(data.unlocked, false);

r = await call('/api/gallery/folders', { headers: { 'x-private-token': 'vault-token' } });
data = await json(r);
assert.equal(data.folders.length, 2);
assert.equal(data.unlocked, true);

/* 私密文件夹照片未解锁 404；解锁后可读取。 */
r = await call('/api/gallery/folders/' + privateFolder.id + '/photos');
assert.equal(r.status, 404);
r = await call('/api/gallery/folders/' + privateFolder.id + '/photos', { headers: { 'x-private-token': 'vault-token' } });
assert.equal(r.status, 200);

/* 上传有效 PNG；单张大小元数据与 KV 落盘可验证。 */
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
const form = new FormData();
form.append('categoryId', daily.id);
form.append('title', '测试照片');
form.append('file', new File([png], 'test.png', { type: 'image/png' }));
r = await call('/api/admin/gallery/folders/' + publicFolder.id + '/photos', { method: 'POST', token: ADMIN_TOKEN, form });
data = await json(r);
assert.equal(r.status, 200);
assert.equal(data.photos.length, 1);
const photo = data.photos[0];
assert.equal(photo.title, '测试照片');
assert.ok(KV.has(photo.url.replace(/^\//, '')));

/* 非图片拒绝。 */
const badForm = new FormData();
badForm.append('file', new File([Buffer.from('not image')], 'x.txt', { type: 'text/plain' }));
r = await call('/api/admin/gallery/folders/' + publicFolder.id + '/photos', { method: 'POST', token: ADMIN_TOKEN, form: badForm });
assert.equal(r.status, 400);

/* 分类可删除，关联照片/文件夹解绑为未分类。 */
r = await call('/api/admin/gallery/categories/' + daily.id, { method: 'DELETE', token: ADMIN_TOKEN });
assert.equal(r.status, 200);
r = await call('/api/gallery/folders');
data = await json(r);
assert.equal(data.folders[0].categoryId, '');

console.log('gallery tests passed');
