/* 管理后台：记住登录令牌、自动登录轮换、改密失效与图片验证码复用。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  issueRemember, consumeRemember, revokeAllRemember,
  clearRememberCookie, ADMIN_REMEMBER_COOKIE
} from '../src/admin-auth.js';
import { verifyCaptchaChallenge } from '../src/voice-auth.js';
import { captchaHash } from '../src/voice-core.js';
import { handleAPI } from '../src/index.js';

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
const env = { DB, VOICE_CAPTCHA_SECRET: 'test-captcha-secret' };
const request = (cookie) => new Request('https://www.zfsnnb.dpdns.org/api/admin/remember', {
  method: 'POST', headers: cookie ? { cookie } : {}
});

const issued = await issueRemember(env, request(), 'ZFSN', 'test-agent');
assert.ok(issued.token.startsWith('ar'));
assert.ok(issued.ttl >= 29 * 864e5);
const row = db.prepare('SELECT token_hash, username, ip, ua, exp FROM admin_remember').get();
assert.equal(row.username, 'ZFSN');
assert.notEqual(row.token_hash, issued.token);
assert.ok(row.exp > Date.now());

const rotated = await consumeRemember(env, request(`${ADMIN_REMEMBER_COOKIE}=${encodeURIComponent(issued.token)}`), 'test-agent');
assert.ok(rotated && rotated.token && rotated.token !== issued.token);
const oldAgain = await consumeRemember(env, request(`${ADMIN_REMEMBER_COOKIE}=${encodeURIComponent(issued.token)}`), 'test-agent');
assert.equal(oldAgain, null, '旧令牌必须一次性作废');
const newAgain = await consumeRemember(env, request(`${ADMIN_REMEMBER_COOKIE}=${encodeURIComponent(rotated.token)}`), 'test-agent');
assert.ok(newAgain && newAgain.token);
const newOldAgain = await consumeRemember(env, request(`${ADMIN_REMEMBER_COOKIE}=${encodeURIComponent(rotated.token)}`), 'test-agent');
assert.equal(newOldAgain, null, '轮换后的旧令牌必须作废');

await revokeAllRemember(env);
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM admin_remember').get().c, 0);
assert.match(clearRememberCookie(request()), new RegExp('^' + ADMIN_REMEMBER_COOKIE + '=;'));
assert.match(clearRememberCookie(request()), /Max-Age=0/);

const captchaId = 'captcha-test';
const exp = Date.now() + 60000;
db.prepare(
  'INSERT INTO captcha_challenges (id, answer_hash, exp, consumed, ip, created_at) VALUES (?,?,?,0,?,?)'
).run(captchaId, await captchaHash(captchaId, '12345', env.VOICE_CAPTCHA_SECRET), exp, '127.0.0.1', Date.now());
const wrong = await verifyCaptchaChallenge(env, captchaId, '00000');
assert.equal(wrong.ok, false);
const used = await verifyCaptchaChallenge(env, captchaId, '12345');
assert.equal(used.ok, false, '答错后挑战立即作废');

const captchaId2 = 'captcha-test-2';
db.prepare(
  'INSERT INTO captcha_challenges (id, answer_hash, exp, consumed, ip, created_at) VALUES (?,?,?,0,?,?)'
).run(captchaId2, await captchaHash(captchaId2, '54321', env.VOICE_CAPTCHA_SECRET), exp, '127.0.0.1', Date.now());
const ok = await verifyCaptchaChallenge(env, captchaId2, '54321');
assert.equal(ok.ok, true);

/* 缺少密码记录且未配置部署 Secret 时，登录必须 fail closed，不能创建公开默认密码。 */
const noBootstrapCaptchaId = 'captcha-no-bootstrap';
db.prepare(
  'INSERT INTO captcha_challenges (id, answer_hash, exp, consumed, ip, created_at) VALUES (?,?,?,0,?,?)'
).run(noBootstrapCaptchaId, await captchaHash(noBootstrapCaptchaId, '13579', env.VOICE_CAPTCHA_SECRET), exp, '127.0.0.1', Date.now());
const noBootstrapUrl = 'https://www.zfsnnb.dpdns.org/api/admin/login';
const noBootstrapRes = await handleAPI(new Request(noBootstrapUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'test-agent' },
  body: JSON.stringify({
    username: 'ZFSN', password: 'anything',
    captchaId: noBootstrapCaptchaId, captcha: '13579'
  })
}), { DB, VOICE_CAPTCHA_SECRET: env.VOICE_CAPTCHA_SECRET, PBKDF2_ITERATIONS: 1000 }, { waitUntil() {} }, new URL(noBootstrapUrl));
assert.equal(noBootstrapRes.status, 503);
assert.equal(db.prepare("SELECT v FROM config WHERE k = 'password'").get(), undefined,
  '未配置部署 Secret 时不得自动创建管理员密码记录');

/* 登录接口：验证码通过 → 发放 30 天 Cookie → 自动登录 → 改密全部失效 */
const adminEnv = {
  DB, VOICE_CAPTCHA_SECRET: env.VOICE_CAPTCHA_SECRET,
  DEFAULT_ADMIN_PASSWORD: 'test-password', PBKDF2_ITERATIONS: 1000, TZ_OFFSET: 8
};
const loginCaptchaId = 'captcha-login';
db.prepare(
  'INSERT INTO captcha_challenges (id, answer_hash, exp, consumed, ip, created_at) VALUES (?,?,?,0,?,?)'
).run(loginCaptchaId, await captchaHash(loginCaptchaId, '24680', adminEnv.VOICE_CAPTCHA_SECRET), exp, '127.0.0.1', Date.now());

const loginUrl = 'https://www.zfsnnb.dpdns.org/api/admin/login';
const loginRes = await handleAPI(new Request(loginUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'test-agent' },
  body: JSON.stringify({
    username: 'ZFSN', password: 'test-password',
    captchaId: loginCaptchaId, captcha: '24680',
    remember: true, autoLogin: true
  })
}), adminEnv, { waitUntil() {} }, new URL(loginUrl));
const loginJson = await loginRes.json();
assert.equal(loginJson.ok, true);
assert.equal(loginJson.remembered, true);
const rememberHeader = loginRes.headers.get('set-cookie') || '';
assert.match(rememberHeader, new RegExp('^' + ADMIN_REMEMBER_COOKIE + '='));
const rememberPair = rememberHeader.split(';')[0];

const rememberUrl = 'https://www.zfsnnb.dpdns.org/api/admin/remember';
const autoRes = await handleAPI(new Request(rememberUrl, {
  method: 'POST', headers: { cookie: rememberPair, 'user-agent': 'test-agent' }
}), adminEnv, { waitUntil() {} }, new URL(rememberUrl));
const autoJson = await autoRes.json();
assert.equal(autoJson.ok, true);
assert.ok(autoJson.token);

const passUrl = 'https://www.zfsnnb.dpdns.org/api/admin/password';
const passRes = await handleAPI(new Request(passUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-admin-token': autoJson.token },
  body: JSON.stringify({ old: 'test-password', new: 'next-password' })
}), adminEnv, { waitUntil() {} }, new URL(passUrl));
const passJson = await passRes.json();
assert.equal(passJson.ok, true);

const autoAfter = await handleAPI(new Request(rememberUrl, {
  method: 'POST', headers: { cookie: rememberPair, 'user-agent': 'test-agent' }
}), adminEnv, { waitUntil() {} }, new URL(rememberUrl));
assert.equal(autoAfter.status, 401, '改密码后记住登录必须失效');

console.log('admin-auth.test: ok');
