/* 验证：主题色变化时 html 背景跟随 --bg，不会停在经典色 */
import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const browser = await launch({ port: 9337, url: "about:blank" });
const tab = await page(browser, "http://127.0.0.1:" + PORT + "/", { waitMs: 1800 });

const colors = ["#080c12", "#070d16", "#100b10", "#07070b"];
for (const c of colors) {
  const got = await tab.evaluate(`(function(){
    document.documentElement.style.setProperty('--bg', '${c}');
    return getComputedStyle(document.documentElement).backgroundColor;
  })()`);
  const rgb = got.match(/\d+/g);
  const want = c.replace("#", "").match(/../g).map(x => parseInt(x, 16));
  const ok = rgb && rgb.slice(0, 3).every((v, i) => Number(v) === want[i]);
  console.log((ok ? "✔ " : "✘ ") + "html 背景跟随 --bg " + c + " → " + got);
}
await tab.screenshot("tools/dev/_visual_theme_bgcheck.png");
await tab.close();
await browser.close();
