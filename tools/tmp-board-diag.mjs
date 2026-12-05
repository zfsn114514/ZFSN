import { launch, page } from "./dev/cdp.mjs";

const URL_ = "https://www.zfsnnb.dpdns.org/board/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch({ port: 9469 });
try {
  const p = await page(browser, URL_, { waitMs: 7000 });
  const st = await p.evaluate(`(function(){
    return {
      title: document.title,
      rootHtml: (document.getElementById('root')||{}).innerHTML ? document.getElementById('root').innerHTML.slice(0,300) : '',
      canvas: !!document.querySelector('.tl-canvas'),
      anyTl: document.querySelectorAll('[class*=tl-]').length,
      bodyText: document.body.innerText.slice(0,200)
    };
  })()`);
  console.log("STATE:" + JSON.stringify(st));
  console.log("ERRORS:" + JSON.stringify(p.errors.slice(0, 10)));
  await p.close();
} finally {
  await browser.close();
}
