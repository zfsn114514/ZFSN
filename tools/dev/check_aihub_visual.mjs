/* 视觉回归：主页与 AI Hub 在多尺寸、多主题下是否仍露白 */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const BASE = "http://127.0.0.1:" + PORT;
const browser = await launch({ port: 9336, url: "about:blank" });
const cases = [
  { w: 1440, h: 900, tag: "desktop" },
  { w: 1024, h: 768, tag: "laptop" },
  { w: 390, h: 844, tag: "mobile" }
];

for (const c of cases) {
  for (const path of ["/", "/ai/"]) {
    const tab = await page(browser, BASE + path, { waitMs: 1600 });
    await tab.call("Emulation.setDeviceMetricsOverride", {
      width: c.w, height: c.h, deviceScaleFactor: 1, mobile: c.w < 500
    });
    await new Promise((r) => setTimeout(r, 700));
    const probe = await tab.evaluate(`(function(){
      var de = document.documentElement, b = document.body;
      return {
        htmlBg: getComputedStyle(de).backgroundColor,
        bodyBg: getComputedStyle(b).backgroundColor,
        gapBottom: Math.round(de.scrollHeight - (b.offsetTop + b.offsetHeight)),
        gapRight: Math.round(de.scrollWidth - de.clientWidth),
        overflowX: Math.round(de.scrollWidth - de.clientWidth),
        colorScheme: getComputedStyle(de).colorScheme,
        bodyMargin: getComputedStyle(b).margin
      };
    })()`);
    const name = (path === "/" ? "主页" : "AI Hub") + " @" + c.tag;
    const ok = probe.htmlBg !== "rgba(0, 0, 0, 0)" && probe.gapBottom === 0 && probe.colorScheme === "dark";
    console.log((ok ? "✔ " : "✘ ") + name + "  " + JSON.stringify(probe));
    const file = "tools/dev/_visual_" + (path === "/" ? "home" : "hub") + "_" + c.tag + ".png";
    await tab.screenshot(file);
    await tab.close();
  }
}

/* 深色主题切换后是否仍无白边 */
const tab = await page(browser, BASE + "/", { waitMs: 1600 });
for (const theme of ["classic", "cyberpunk", "nightcity", "deepdive", "eldenring"]) {
  await tab.evaluate(`(function(){
    var url = new URL(location.href);
    document.documentElement.dataset.theme = '${theme}';
  })()`);
  await new Promise((r) => setTimeout(r, 500));
  const p = await tab.evaluate(`({
    htmlBg: getComputedStyle(document.documentElement).backgroundColor,
    gap: Math.round(document.documentElement.scrollHeight - (document.body.offsetTop + document.body.offsetHeight))
  })`);
  const ok = p.htmlBg !== "rgba(0, 0, 0, 0)" && p.gap === 0;
  console.log((ok ? "✔ " : "✘ ") + "主题 " + theme + "  " + JSON.stringify(p));
}
await tab.screenshot("tools/dev/_visual_theme_final.png");
await tab.close();
await browser.close();
