import { launch, page } from "./cdp.mjs";

const URL = process.argv[2] || "https://www.zfsnnb.dpdns.org/ai/";
const browser = await launch({ port: 9342, url: "about:blank" });
const tab = await page(browser, URL, { waitMs: 2500 });
await tab.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const state = await tab.evaluate(`(function(){
  var svc = document.getElementById('service-label');
  var card = document.getElementById('connection-title');
  return {
    loaded: !!document.querySelector('.hub'),
    service: svc ? svc.textContent : null,
    connection: card ? card.textContent : null,
    hasInput: !!document.getElementById('message-input'),
    bodyGap: document.documentElement.scrollHeight - document.body.scrollHeight,
    cssLoaded: !!getComputedStyle(document.body).backgroundColor.match(/rgb/)
  };
})()`);
console.log(JSON.stringify(state));
console.log("errors:", JSON.stringify(tab.errors));
if (process.argv[3] === "--shot") await tab.screenshot("D:/ZFSNwebsite/tools/dev/_visual_hub_online.png");
await browser.close();
