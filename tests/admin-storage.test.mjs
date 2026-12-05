/* ══════════════════════════════════════════════════════════════
   后台存储用量接口 —— 单元测试
   覆盖：管理员鉴权、作品/相册/头像/留言附件大小汇总、KV 对象数分类。
   ══════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleAPI } from '../src/index.js';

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

const ADMIN_TOKEN = 'storage-admin-' + 'a'.repeat(20);
db.prepare('INSERT INTO sessions (token, ip, ua, exp, at) VALUES (?, ?, ?, ?, ?)')
  .run(ADMIN_TOKEN, '127.0.0.1', 'test', Date.now() + 3600000, '2026-12-05 10:00:00');

const KV = new Map();
const MEDIA = {
  async list({ prefix = '', cursor, limit = 1000 }) {
    const keys = [...KV.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name }));
    return { keys, list_complete: true };
  },
  async put(key, buf) { KV.set(key, Buffer.from(buf)); },
  async get(key) { return KV.has(key) ? KV.get(key) : null; },
  async delete(key) { KV.delete(key); }
};

const env = { DB, MEDIA, TZ_OFFSET: 8 };

db.prepare(`INSERT INTO works (id, title, descr, link, cover, tag, images, video, files, ord, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run('workstorage', '存储测试作品', '说明', '', '', '',
    JSON.stringify([{ path: 'media/works/image/a.png', size: 2048 }]),
    JSON.stringify({ path: 'media/works/video/a.mp4', size: 4096 }),
    JSON.stringify([{ path: 'media/works/file/a.zip', size: 1024 }]),
    0, Date.now(), '2026-12-05 10:00:00');

db.prepare(`INSERT INTO messages (id, name, text, avatar, ts, time, ip, geo, ua, images, voices, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run('msgstorage', '访客', '留言', '', Date.now(), '2026-12-05 10:00:00', '127.0.0.1', '{}', 'test',
    JSON.stringify([{ path: 'msg/msgstorage/img.jpg', size: 512 }]),
    JSON.stringify([{ path: 'msg/msgstorage/voice.webm', size: 1536 }]), 0);

db.prepare(`INSERT INTO gallery_photos (id, folder_id, category_id, title, path, thumb, mime, size, width, height, compressed, origin_name, ord, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run('gal1', 'folder1', '', '相册照片', 'media/gallery/gal.jpg', '', 'image/jpeg', 3072, 1, 1, 0, 'gal.jpg', 0, Date.now(), '2026-12-05 10:00:00');

db.prepare(`INSERT INTO site_avatars (id, path, mime, size, width, height, origin_name, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run('ava1', 'media/site-avatars/ava.jpg', 'image/jpeg', 768, 1, 1, 'ava.jpg', Date.now(), '2026-12-05 10:00:00');

['media/works/image/a.png', 'media/works/video/a.mp4', 'media/works/file/a.zip',
  'msg/msgstorage/img.jpg', 'msg/msgstorage/voice.webm',
  'media/gallery/gal.jpg', 'media/site-avatars/ava.jpg', 'voice/avatars/u1.webp'
].forEach((k) => KV.set(k, Buffer.alloc(1)));

const req = (pathname, { token } = {}) => {
  const headers = {};
  if (token) headers['x-admin-token'] = token;
  return new Request('https://site.test' + pathname, { method: 'GET', headers });
};
const call = (pathname, opts) => handleAPI(req(pathname, opts), env, {}, new URL('https://site.test' + pathname));

let res = await call('/api/admin/stats');
assert.equal(res.status, 401, '未登录不能查看用量');

res = await call('/api/admin/stats', { token: ADMIN_TOKEN });
assert.equal(res.status, 200);
const data = await res.json();
const storage = data.storage;

assert.equal(storage.kv.bytes, 2048 + 1024 + 3072 + 768);
assert.equal(storage.kv.categories.works.files, 6);
assert.equal(storage.kv.categories.works.bytes, 3072);
assert.equal(storage.kv.categories.gallery.files, 2);
assert.equal(storage.kv.categories.gallery.bytes, 3072);
assert.equal(storage.kv.categories.avatars.files, 2);
assert.equal(storage.kv.categories.avatars.bytes, 768);
assert.equal(storage.kv.categories.messages.files, 2);
assert.equal(storage.kv.categories.messages.bytes, 0);
assert.equal(storage.kv.categories.voice.files, 1);
assert.equal(storage.kv.keys, 8);
assert.equal(storage.d1.works, 1);
assert.equal(storage.d1.messages, 1);
assert.equal(storage.d1.gallery, 1);
assert.equal(storage.d1.avatars, 1);

console.log('admin storage summary passed');
