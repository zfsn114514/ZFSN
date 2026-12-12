/* 管理后台登录页：图片验证码、记住登录、自动登录入口与无 JS 异常。 */
import assert from 'node:assert/strict';
import { launch, page } from '../tools/dev/cdp.mjs';

const BASE = process.env.ADMIN_TEST_BASE || 'http://127.0.0.1:8911';
const browser = await launch({ port: 9231, url: 'about:blank' });
const tab = await page(browser, BASE + '/admin/');

try {
  const state = await tab.evaluate(`(function(){
    var img = document.getElementById('captcha-img');
    return {
      captcha: !!document.getElementById('captcha'),
      refresh: !!document.getElementById('captcha-refresh'),
      image: !!(img && img.src && img.src.indexOf('data:image/svg+xml') === 0),
      remember: !!document.getElementById('remember'),
      auto: !!document.getElementById('auto-login'),
      hint: (document.querySelector('.lfoot') || {}).innerText || ''
    };
  })()`);
  assert.equal(state.captcha, true);
  assert.equal(state.refresh, true);
  assert.equal(state.image, true, '验证码图片应自动加载');
  assert.equal(state.remember, true);
  assert.equal(state.auto, true);

  const api = await tab.evaluate(`fetch('/api/voice/captcha').then(function(r){return r.json()}).then(function(d){return {ok:!!d.ok, image:String(d.image||'').slice(0,30), id:!!d.captchaId}})()`);
  assert.equal(api.ok, true);
  assert.match(api.image, /^data:image\/svg\+xml;base64,/);
  assert.equal(api.id, true);

  assert.equal(tab.errors.length, 0, tab.errors.join('\n'));
  console.log('admin-login.test: ok');
} finally {
  await tab.close();
  await browser.close();
}
