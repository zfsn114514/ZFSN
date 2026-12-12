/* 游戏底座：内容生成、战绩写入、登录态、榜单和 PK 判定规则。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildTypingContent, buildMinesweeperContent } from '../src/game-content.js';
import { outcomeForTyping, outcomeForMinesweeper } from '../src/game-match.js';
import { handleGameAPI, gameOriginOK, saveSoloRecord } from '../src/games.js';
import { sha256Hex } from '../src/voice-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(':memory:');
for (const file of fs.readdirSync(path.join(ROOT, 'schema')).filter((n) => n.endsWith('.sql')).sort()) {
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
const env = { DB };

const now = Date.now();
db.prepare('INSERT INTO voice_users (id, username, display_name, avatar_ref, avatar_color, password_rec, role, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run('u1', 'tester', '测试玩家', null, '#ff2d4a', '{}', 'user', 'active', now);
db.prepare('INSERT INTO voice_users (id, username, display_name, avatar_ref, avatar_color, password_rec, role, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run('u2', 'rival', '对手', null, '#2d7dff', '{}', 'user', 'active', now);

const sessionToken = 'voice-test-token';
const sessionHash = await sha256Hex(sessionToken);
db.prepare('INSERT INTO voice_sessions (token_hash, user_id, exp, ip, ua, created_at) VALUES (?,?,?,?,?,?)')
  .run(sessionHash, 'u1', now + 3600000, '127.0.0.1', 'test', now);

const req = (pathname, opts = {}) => {
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return new Request('https://www.zfsnnb.dpdns.org' + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
};
const call = async (pathname, opts = {}) => {
  const r = req(pathname, opts);
  return handleGameAPI(r, env, {}, new URL(r.url));
};

/* 内容生成：中文单句带汉字；英文单句是一个完整句子的 token。 */
let c = buildTypingContent('zh-sentence');
assert.ok(c && c.tokens.length > 2);
assert.ok(c.tokens.every((t) => t.han && t.text));
c = buildTypingContent('en-sentence');
assert.ok(c && c.tokens.length > 2);
assert.equal(c.noGap, false);

/* 扫雷：双方雷区完全一致，首点九宫格内无雷，雷数正确。 */
const ms = buildMinesweeperContent('beginner');
assert.equal(ms.rows, 9);
assert.equal(ms.cols, 9);
assert.equal(ms.mines, 10);
assert.equal(ms.mineIndexes.length, 10);
const sr = Math.floor(ms.startIndex / ms.cols);
const sc = ms.startIndex % ms.cols;
for (const idx of ms.mineIndexes) {
  const r = Math.floor(idx / ms.cols);
  const col = idx % ms.cols;
  assert.ok(Math.abs(r - sr) > 1 || Math.abs(col - sc) > 1, '首点九宫格内不能有雷');
}

/* 胜负规则：CPM 优先，再准确率、连击、用时；扫雷先看是否通关。 */
assert.equal(outcomeForTyping({ cpm: 80, accuracy: 90, combo: 3, elapsedMs: 10000 }, { cpm: 70, accuracy: 99, combo: 9, elapsedMs: 9000 }), 'a');
assert.equal(outcomeForTyping({ cpm: 70, accuracy: 99, combo: 2, elapsedMs: 9000 }, { cpm: 70, accuracy: 90, combo: 9, elapsedMs: 8000 }), 'a');
assert.equal(outcomeForMinesweeper({ won: true, elapsedMs: 30000, progress: 1, revealed: 0 }, { won: false, elapsedMs: 1000, progress: 0.9, revealed: 0 }), 'a');
assert.equal(outcomeForMinesweeper({ won: false, elapsedMs: 1000, progress: 0.8, revealed: 8 }, { won: false, elapsedMs: 500, progress: 0.7, revealed: 7 }), 'a');

/* 单人保存：默认不公开；显式保存才写入公开榜。 */
const saved = await saveSoloRecord(env, { id: 'u1', display_name: '测试玩家' }, {
  game: 'typing', mode: 'pinyin', variant: 'zh', cpm: 123, accuracy: 97, combo: 12, elapsedMs: 30000
});
assert.ok(saved.id);
let row = db.prepare('SELECT * FROM game_records WHERE id = ?').get(saved.id);
assert.equal(row.is_public, 1);
assert.equal(row.cpm, 123);

/* 游戏会话：从语音 Cookie 换发跨子域 Cookie。 */
let r = await call('/api/games/session', { headers: { cookie: 'zf_voice_sid=' + encodeURIComponent(sessionToken) } });
assert.equal(r.status, 200);
let d = await r.json();
assert.equal(d.loggedIn, true);
assert.equal(d.user.id, 'u1');
const setCookie = r.headers.get('set-cookie') || '';
assert.match(setCookie, /zf_game_sid=/);
assert.match(setCookie, /Domain=\.zfsnnb\.dpdns\.org/);
const gameToken = decodeURIComponent((setCookie.match(/zf_game_sid=([^;]+)/) || [])[1] || '');
assert.ok(gameToken);

/* 未登录看榜 401；带游戏会话可看，且只返回公开记录。 */
r = await call('/api/games/leaderboard?game=typing');
assert.equal(r.status, 401);
r = await call('/api/games/leaderboard?game=typing', { headers: { cookie: 'zf_game_sid=' + encodeURIComponent(gameToken) } });
assert.equal(r.status, 200);
d = await r.json();
assert.ok(d.records.some((x) => x.id === saved.id));
assert.equal(d.records[0].player.displayName, '测试玩家');

/* 写接口 Origin 校验：主站放行，外站拒绝。 */
assert.equal(gameOriginOK(new Request('https://www.zfsnnb.dpdns.org/api/games/records', { headers: { origin: 'https://www.zfsnnb.dpdns.org' } })), true);
assert.equal(gameOriginOK(new Request('https://www.zfsnnb.dpdns.org/api/games/records', { headers: { origin: 'https://evil.example' } })), false);

console.log('games.test: ok');
