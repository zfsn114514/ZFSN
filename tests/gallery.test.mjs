/* ══════════════════════════════════════════════════════════════
   相册后端接口 —— 单元测试
   覆盖：公开分类/文件夹读取、管理员创建分类/文件夹/上传、私密文件夹未解锁隔离。
   ══════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleGalleryAPI, photoAccessible } from '../src/gallery.js';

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

/* 动图 GIF 超过 2MB 压缩阈值也必须保留原始字节与 image/gif 类型，不能在服务端/链路被转成静态图。 */
const gifBuf = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.alloc(2 * 1024 * 1024 + 64)]);
const gifForm = new FormData();
gifForm.append('title', '测试动图');
gifForm.append('file', new File([gifBuf], 'anim.gif', { type: 'image/gif' }));
r = await call('/api/admin/gallery/folders/' + publicFolder.id + '/photos', { method: 'POST', token: ADMIN_TOKEN, form: gifForm });
data = await json(r);
const gifPhoto = data.photos.find((p) => p.originName === 'anim.gif');
assert.ok(gifPhoto, 'GIF 上传后应出现在照片列表');
assert.equal(gifPhoto.mime, 'image/gif');
assert.match(gifPhoto.url, /\.gif$/);
assert.equal(gifPhoto.size, gifBuf.length);
assert.equal(gifPhoto.compressed, 0);
assert.ok(Buffer.from(KV.get(gifPhoto.url.replace(/^\//, '') + '!0')).equals(gifBuf), 'GIF 原始帧数据必须完整保留');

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

/* 根层级上传：不指定 folderId 也能落库，folder_id 为空字符串。 */
const rootForm = new FormData();
rootForm.append('categoryId', daily.id);
rootForm.append('title', '根层级照片');
rootForm.append('file', new File([png], 'root.png', { type: 'image/png' }));
r = await call('/api/admin/gallery/photos', { method: 'POST', token: ADMIN_TOKEN, form: rootForm });
data = await json(r);
assert.equal(r.status, 200);
const rootPhoto = data.photos[0];
assert.equal(rootPhoto.folderId, '');
assert.equal(rootPhoto.parentId, '');

/* 文件夹嵌套：父级下可创建子文件夹，公开混合列表同时返回子文件夹和照片。 */
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { name: '子文件夹', parentId: publicFolder.id, categoryId: daily.id }
});
assert.equal(r.status, 200);
const childFolder = (await json(r)).folder;
assert.equal(childFolder.parentId, publicFolder.id);

r = await call('/api/gallery/browse?parent=' + encodeURIComponent(publicFolder.id));
data = await json(r);
assert.equal(r.status, 200);
assert.ok(data.items.some((x) => x.kind === 'folder' && x.id === childFolder.id));
assert.ok(data.items.some((x) => x.kind === 'photo' && x.id === photo.id));

/* 同一层级拖拽排序：文件夹与照片统一 ord，刷新读取顺序一致。 */
r = await call('/api/admin/gallery/reorder', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { parentId: publicFolder.id, items: [{ kind: 'folder', id: childFolder.id }, { kind: 'photo', id: photo.id }, { kind: 'photo', id: gifPhoto.id }] }
});
assert.equal(r.status, 200);
r = await call('/api/gallery/browse?parent=' + encodeURIComponent(publicFolder.id));
data = await json(r);
assert.deepEqual(data.items.map((x) => x.kind), ['folder', 'photo', 'photo']);

/* 移动：文件夹可以移到根层级，也可以移回文件夹；循环嵌套必须被服务端拒绝。 */
r = await call('/api/admin/gallery/folders/' + childFolder.id, {
  method: 'POST', token: ADMIN_TOKEN, body: { parentId: '' }
});
assert.equal(r.status, 200);
r = await call('/api/admin/gallery/move', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { kind: 'folder', id: childFolder.id, parentId: publicFolder.id }
});
assert.equal(r.status, 200);
r = await call('/api/admin/gallery/move', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { kind: 'folder', id: publicFolder.id, parentId: childFolder.id }
});
assert.equal(r.status, 400);

/* 照片也能移动：根层级照片进入文件夹，再移回根层级。 */
r = await call('/api/admin/gallery/move', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { kind: 'photo', id: rootPhoto.id, parentId: publicFolder.id }
});
assert.equal(r.status, 200);
r = await call('/api/gallery/browse?parent=' + encodeURIComponent(publicFolder.id));
data = await json(r);
assert.ok(data.items.some((x) => x.kind === 'photo' && x.id === rootPhoto.id));
r = await call('/api/admin/gallery/move', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { kind: 'photo', id: rootPhoto.id, parentId: '' }
});
assert.equal(r.status, 200);

/* 跨站写请求被 Origin 检查拒绝（无 Origin 的 curl/同源请求不受影响）。 */
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN,
  headers: { origin: 'https://evil.test' },
  body: { name: '跨站请求' }
});
assert.equal(r.status, 403);

/* 私密继承：父文件夹私密时，子文件夹自己的 private=0 也不能公开访问。 */
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { name: '私密父级', private: true }
});
const privateParent = (await json(r)).folder;
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN,
  body: { name: '继承子级', parentId: privateParent.id }
});
const inheritedChild = (await json(r)).folder;

const inheritedForm = new FormData();
inheritedForm.append('folderId', inheritedChild.id);
inheritedForm.append('title', '继承私密照片');
inheritedForm.append('file', new File([png], 'inherited.png', { type: 'image/png' }));
r = await call('/api/admin/gallery/photos', { method: 'POST', token: ADMIN_TOKEN, form: inheritedForm });
data = await json(r);
assert.equal(r.status, 200);
const inheritedPhoto = data.photos[0];

r = await call('/api/gallery/browse?parent=' + encodeURIComponent(privateParent.id));
assert.equal(r.status, 404);
r = await call('/api/gallery/browse?parent=' + encodeURIComponent(inheritedChild.id));
assert.equal(r.status, 404);
r = await call('/api/gallery/folders');
data = await json(r);
assert.ok(!data.folders.some((x) => x.id === inheritedChild.id));
r = await call('/api/gallery/folders', { headers: { 'x-private-token': 'vault-token' } });
data = await json(r);
assert.ok(data.folders.some((x) => x.id === inheritedChild.id));
r = await call('/api/gallery/photos/' + inheritedPhoto.id);
assert.equal(r.status, 404);
assert.equal(await photoAccessible(env, req('/media/gallery/test.png'), inheritedPhoto.id, canSeePrivate), false);
assert.equal(await photoAccessible(env, req('/media/gallery/test.png', { headers: { 'x-private-token': 'vault-token' } }), inheritedPhoto.id, canSeePrivate), true);

/* 删除文件夹二选一：move 模式把直接子内容移到上一层，cascade 模式连同后代删除。 */
r = await call('/api/admin/gallery/folders', { method: 'POST', token: ADMIN_TOKEN, body: { name: '删除移动测试' } });
const delMove = (await json(r)).folder;
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN, body: { name: '删除移动子级', parentId: delMove.id }
});
const delMoveChild = (await json(r)).folder;
r = await call('/api/admin/gallery/folders/' + delMove.id + '?mode=move', { method: 'DELETE', token: ADMIN_TOKEN });
assert.equal(r.status, 200);
r = await call('/api/admin/gallery/browse?parent=', { token: ADMIN_TOKEN });
data = await json(r);
assert.ok(data.items.some((x) => x.kind === 'folder' && x.id === delMoveChild.id));

r = await call('/api/admin/gallery/folders', { method: 'POST', token: ADMIN_TOKEN, body: { name: '删除级联测试' } });
const delCascade = (await json(r)).folder;
r = await call('/api/admin/gallery/folders', {
  method: 'POST', token: ADMIN_TOKEN, body: { name: '删除级联子级', parentId: delCascade.id }
});
const delCascadeChild = (await json(r)).folder;
r = await call('/api/admin/gallery/folders/' + delCascade.id + '?mode=cascade', { method: 'DELETE', token: ADMIN_TOKEN });
assert.equal(r.status, 200);
r = await call('/api/gallery/folders', { headers: { 'x-private-token': 'vault-token' } });
data = await json(r);
assert.ok(!data.folders.some((x) => x.id === delCascade.id || x.id === delCascadeChild.id));

console.log('gallery tests passed');
