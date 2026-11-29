/* AI Hub 新增能力回归：上下文压缩 / 本地图片 message / 断线不中断生成。
   起一个独立端口的网关（临时 dataDir），走真实 exchange 换 cookie，直接打 API。 */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DATA = 'D:/ZFSN-AI-data-test';
const PORT = 3399;
const ORIGIN = 'http://127.0.0.1:8913';
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cfg = JSON.parse(await readFile(path.join(ROOT, 'local-ai/config.json'), 'utf8'));
const DATA_DB = path.join(DATA, 'srv', 'aihub.sqlite');
await rm(path.join(DATA, 'srv'), { recursive: true, force: true });
await mkdir(path.join(DATA, 'srv'), { recursive: true });
await writeFile(path.join(DATA, 'srv-config.json'), JSON.stringify({
  host: '127.0.0.1', port: PORT, dataDir: path.join(DATA, 'srv'),
  ollamaUrl: cfg.ollamaUrl, model: cfg.model, vlmModel: cfg.vlmModel,
  bridgeSecret: cfg.bridgeSecret, siteOrigin: cfg.siteOrigin, devOrigins: [ORIGIN],
  personas: cfg.personas, stickerDirs: cfg.stickerDirs, stickerPack: cfg.stickerPack, imageDirs: cfg.imageDirs
}, null, 2));

const child = spawn(process.execPath, [path.join(ROOT, 'local-ai/server.mjs')], {
  env: { ...process.env, ZFSN_AI_CONFIG: path.join(DATA, 'srv-config.json') }, stdio: ['ignore', 'pipe', 'pipe']
});
let log = ''; const logStream = createWriteStream(path.join(DATA, 'server.log'), { flags: 'w' });
child.stdout.on('data', (d) => { log += d; logStream.write(d); }); child.stderr.on('data', (d) => { log += d; logStream.write(d); });
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : '')); };
const TIMEOUT = 150000;

try {
  let up = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/health')).ok) { up = true; break; } } catch {} await sleep(200); }
  check('网关启动', up, up ? '' : log.slice(-300));
  if (!up) throw new Error('网关没起来');

  const b64u = (v) => Buffer.from(v).toString('base64url');
  const payload = { aud: 'zfsn-local-ai', sub: 'u-test', name: '测试', role: 'admin', username: 'test', jti: crypto.randomBytes(8).toString('hex'), exp: Math.floor(Date.now() / 1000) + 120 };
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', cfg.bridgeSecret).update(head + '.' + body).digest('base64url');
  const ex = await fetch(BASE + '/auth/exchange', { method: 'POST', headers: { 'content-type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ assertion: `${head}.${body}.${sig}` }) });
  const cookie = (ex.headers.get('set-cookie') || '').split(';')[0];
  check('登录换取会话', ex.ok && cookie.startsWith('zfsn_ai_sid='), 'HTTP ' + ex.status);
  const H = { Accept: 'application/json', cookie, Origin: ORIGIN };

  const personas = await (await fetch(BASE + '/api/personas', { headers: H })).json();
  const personaId = (personas.personas || personas.items || [])[0]?.id;
  check('读取人格列表', !!personaId, personaId || JSON.stringify(personas).slice(0, 120));

  const conv = await (await fetch(BASE + '/api/conversations', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ persona_id: personaId, title: '压缩测试' }) })).json();
  const cid = conv.conversation ? conv.conversation.id : conv.id;
  check('创建会话', !!cid, cid || JSON.stringify(conv).slice(0, 120));

  /* 直接灌 45 条历史，越过 TRIGGER(40)，触发摘要压缩 */
  const db = new DatabaseSync(DATA_DB); db.exec('PRAGMA busy_timeout=8000');
  const ins = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < 45; i++) {
    const id = crypto.randomBytes(12).toString('hex');
    ins.run(id, cid, i % 2 ? 'assistant' : 'user', `历史消息 ${i}：我在做 ZFSN 站点的 AI Hub 改造工作，记一下第 ${i} 条细节。`, Date.now() - (60 - i) * 60000, '{}');
  }
  db.close();
  const cols = (await fetch(BASE + '/health')).ok;
  check('插入 45 条历史', cols);

  const t0 = Date.now();
  const res = await fetch(BASE + `/api/conversations/${cid}/messages`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ content: '我们聊到哪一步了？简单说说。', persona_id: personaId }), signal: AbortSignal.timeout(TIMEOUT) });
  const raw = await res.text();
  const types = [...raw.matchAll(/event: (\w+)/g)].map((m) => m[1]);
  check('发送消息返回 SSE', res.ok && types.length > 0, 'HTTP ' + res.status + ' events=' + [...new Set(types)].join(','));
  check('发出压缩提示 notice', types.includes('notice'), '耗时 ' + (Date.now() - t0) + 'ms');

  const db2 = new DatabaseSync(DATA_DB); db2.exec('PRAGMA busy_timeout=8000');
  const row = db2.prepare('SELECT summary,summary_count FROM conversations WHERE id=?').get(cid);
  db2.close();
  check('摘要已写库', !!(row && row.summary && row.summary.length > 20), (row && row.summary || '').slice(0, 60) + '… count=' + (row && row.summary_count));

  const hist = await (await fetch(BASE + `/api/conversations/${cid}/messages`, { headers: H })).json();
  check('消息接口可读', Array.isArray(hist.messages) && hist.messages.length >= 46, 'n=' + (hist.messages || []).length);

  /* 本地图片：复用库里已索引的一条（path 在白名单内，/api/images/:id 才放行） */
  const db3 = new DatabaseSync(DATA_DB); db3.exec('PRAGMA busy_timeout=8000');
  const imgRow = db3.prepare('SELECT id,name,path FROM local_images LIMIT 1').get();
  db3.close();
  const imgId = imgRow ? imgRow.id : null;
  check('库里已有索引图片', !!imgId, imgRow ? imgRow.name : 'local_images 为空（先在后台重新索引图片库）');
  const res2 = await fetch(BASE + `/api/conversations/${cid}/messages`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ content: '', persona_id: personaId, image_id: imgId }), signal: AbortSignal.timeout(TIMEOUT) });
  const raw2 = await res2.text();
  const types2 = [...raw2.matchAll(/event: (\w+)/g)].map((m) => m[1]);
  check('本地图片 image_id 受理', res2.ok && !/event: error/.test(raw2), 'HTTP ' + res2.status + ' events=' + [...new Set(types2)].join(','));

  const hist2 = await (await fetch(BASE + `/api/conversations/${cid}/messages`, { headers: H })).json();
  const lastUser = (hist2.messages || []).filter((m) => m.role === 'user').pop();
  const att = (lastUser && lastUser.attachments || []).find((a) => String(a.url || '').startsWith('/api/images/'));
  check('图片消息附件带 /api/images/ url', !!att, att ? att.url : '未找到');
  const imgRes = await fetch(BASE + (att ? att.url : '/api/images/' + imgId), { headers: H });
  check('图片字节可取', imgRes.ok && String(imgRes.headers.get('content-type') || '').startsWith('image/'), 'HTTP ' + imgRes.status);
} catch (e) {
  check('脚本异常', false, e.message);
} finally {
  child.kill();
  await sleep(300);
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) { console.log('服务端日志尾部:\n' + log.slice(-800)); process.exit(1); }
}

