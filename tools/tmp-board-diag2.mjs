import { launch, page } from "./dev/cdp.mjs";

const URL_ = "https://www.zfsnnb.dpdns.org/board/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch({ port: 9471 });
try {
  const p = await page(browser, URL_, { waitMs: 3000 });
  for (let i = 0; i < 15; i++) {
    const s = await p.evaluate(`({t: Date.now()%100000, canvas: !!document.querySelector('.tl-canvas'), tl: document.querySelectorAll('[class*=tl-]').length, ready: document.readyState})`);
    console.log(i, JSON.stringify(s));
    await sleep(2000);
  }
  const html = await p.evaluate(`(document.querySelector('.tl-container')||{}).outerHTML ? document.querySelector('.tl-container').outerHTML.slice(0,600) : 'none'`);
  console.log("CONTAINER:" + html);
  console.log("ERRORS:" + JSON.stringify(p.errors.slice(0, 10)));
  await p.close();
} finally {
  await browser.close();
}
