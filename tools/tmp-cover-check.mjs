import { launch, page } from "./dev/cdp.mjs";

const ORIGIN = "https://www.zfsnnb.dpdns.org";
const TOK = process.argv[2];
const TITLE = "封面测试-临时";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launch({ port: 9441 });
try {
  const p = await page(browser, ORIGIN + "/admin", { waitMs: 2500 });
  await p.evaluate(`localStorage.setItem('zfsn_admin_token', ${JSON.stringify(TOK)})`);
  await p.call("Page.reload", {});
  await sleep(4000);

  const logged = await p.evaluate(`!!document.querySelector('#wlist') && !document.querySelector('#login')?.classList.contains('on')`);
  console.log("LOGGED:" + JSON.stringify(logged));

  // ── 1) 列表里的一键按钮 ──
  const clicked = await p.evaluate(`(function(){
    var items = Array.from(document.querySelectorAll('#wlist .it'));
    var it = items.find(function(el){ return el.innerText.indexOf(${JSON.stringify(TITLE)}) >= 0; });
    if (!it) return {found:false, n:items.length};
    var b = it.querySelector('button[data-mkcover]');
    var badge = it.innerText.indexOf('无封面') >= 0;
    if (!b) return {found:true, btn:false, badge:badge};
    b.click();
    return {found:true, btn:true, badge:badge};
  })()`);
  console.log("LIST_CLICK:" + JSON.stringify(clicked));

  let listDone = null;
  for (let i = 0; i < 110; i++) {
    await sleep(1500);
    listDone = await p.evaluate(`(function(){
      var items = Array.from(document.querySelectorAll('#wlist .it'));
      var it = items.find(function(el){ return el.innerText.indexOf(${JSON.stringify(TITLE)}) >= 0; });
      if (!it) return {state:'noitem'};
      var img = it.querySelector('img.thumb');
      var toast = (document.querySelector('#toast')||{}).textContent || '';
      var b = it.querySelector('button[data-mkcover]');
      return {state: img ? 'cover' : 'wait', img: img ? img.getAttribute('src') : '', toast: toast, btn: b ? b.textContent : '', badge: it.innerText.indexOf('无封面') >= 0};
    })()`);
    if (listDone.state === 'cover' || /失败/.test(listDone.toast)) break;
  }
  console.log("LIST_RESULT:" + JSON.stringify(listDone));

  // ── 2) 编辑表单里的按钮：先清空 cover ──
  const cleared = await p.evaluate(`fetch('/api/works/f8376c423beec3a2', {method:'PUT', headers:{'Content-Type':'application/json','X-Admin-Token':${JSON.stringify(TOK)}}, body: JSON.stringify({cover:''})}).then(function(r){return r.json()}).then(function(d){return d.ok})`);
  console.log("COVER_CLEARED:" + JSON.stringify(cleared));
  await p.call("Page.reload", {});
  await sleep(4000);

  const opened = await p.evaluate(`(function(){
    var items = Array.from(document.querySelectorAll('#wlist .it'));
    var it = items.find(function(el){ return el.innerText.indexOf(${JSON.stringify(TITLE)}) >= 0; });
    if (!it) return {found:false};
    var b = it.querySelector('button[data-edit]');
    if (!b) return {found:true, edit:false};
    b.click();
    return {found:true, edit:true};
  })()`);
  await sleep(1500);
  const formState = await p.evaluate(`(function(){
    var b = document.querySelector('#v-cover-btn');
    return {btnExists: !!b, hidden: b ? b.hidden : null, text: b ? b.textContent : '', cover: (document.querySelector('#w-cover')||{}).value};
  })()`);
  console.log("FORM_OPEN:" + JSON.stringify(opened) + " STATE:" + JSON.stringify(formState));

  await p.evaluate(`(function(){ var b=document.querySelector('#v-cover-btn'); if(b) b.click(); })()`);

  let formDone = null;
  for (let i = 0; i < 120; i++) {
    await sleep(1500);
    formDone = await p.evaluate(`(function(){
      var b = document.querySelector('#v-cover-btn');
      var toast = (document.querySelector('#toast')||{}).textContent || '';
      return {cover: (document.querySelector('#w-cover')||{}).value, btn: b ? b.textContent : '', disabled: b ? b.disabled : null, toast: toast, poster: (document.querySelector('#v-prev')||{}).getAttribute ? document.querySelector('#v-prev').getAttribute('poster') : ''};
    })()`);
    if (formDone.cover || /失败/.test(formDone.toast)) break;
  }
  console.log("FORM_RESULT:" + JSON.stringify(formDone));

  // 点保存
  await p.evaluate(`(function(){ var b=document.querySelector('#w-save'); if(b) b.click(); })()`);
  let saved = null;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    saved = await p.evaluate(`({msg: (document.querySelector('#w-msg')||{}).textContent || '', toast: (document.querySelector('#toast')||{}).textContent || ''})`);
    if (/成功|已保存|发布/.test(saved.toast) || saved.msg) break;
  }
  console.log("SAVE:" + JSON.stringify(saved));
  console.log("ERRORS:" + JSON.stringify(p.errors.slice(0, 8)));
  await p.close();
} finally {
  await browser.close();
}
