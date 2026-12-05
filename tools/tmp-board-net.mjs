import { launch, page } from "./dev/cdp.mjs";

const URL_ = process.argv[2] || "https://www.zfsnnb.dpdns.org/board/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch({ port: 9473 });
const bad = [];
try {
  const p = await page(browser, URL_, { waitMs: 1500 });
  await p.call("Network.enable");
  browser.onEvent((m) => {
    if (m.sessionId && m.sessionId !== p.sessionId) return;
    if (m.method === "Network.loadingFailed") bad.push("FAIL " + (m.params.errorText || "") + " " + (m.params.type || ""));
    if (m.method === "Network.responseReceived" && m.params.response && m.params.response.status >= 400) {
      bad.push("HTTP " + m.params.response.status + " " + m.params.response.url.slice(0, 140));
    }
  });
  await p.call("Page.reload", {});
  await sleep(9000);
  console.log("BAD:" + JSON.stringify(bad.slice(0, 12)));
  const s = await p.evaluate(`({canvas: !!document.querySelector('.tl-canvas'), tl: document.querySelectorAll('[class*=tl-]').length})`);
  console.log("STATE:" + JSON.stringify(s));
  console.log("ERRORS:" + JSON.stringify(p.errors.slice(0, 6)));
  await p.close();
} finally {
  await browser.close();
}
