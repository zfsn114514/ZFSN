import { launch, page } from "./dev/cdp.mjs";
import os from "node:os";
import path from "node:path";

const URL_ = "https://www.zfsnnb.dpdns.org/board/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch({ port: 9467 });
try {
  const p = await page(browser, URL_, { waitMs: 6500 });
  const st = await p.evaluate(`(function(){
    var c = document.querySelector('.tl-canvas');
    return {canvas: !!c, size: c ? [c.clientWidth, c.clientHeight] : null, title: document.title,
            bar: (document.querySelector('.zb-bar')||{}).innerText};
  })()`);
  console.log("LOAD:" + JSON.stringify(st));

  await p.evaluate(`(function(){var b=document.querySelector('[data-testid="tools.draw"]'); if(b) b.click();})()`);
  await sleep(700);
  const box = await p.evaluate(`(function(){var c=document.querySelector('.tl-canvas');var r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
  const cx = Math.round(box.x + box.w * 0.3), cy = Math.round(box.y + box.h * 0.35);
  const pts = [[0,0],[60,-40],[130,10],[210,-30]];
  await p.call("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", buttons: 1, clickCount: 1 });
  for (const [dx, dy] of pts.slice(1)) {
    await p.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx + dx, y: cy + dy, button: "left", buttons: 1 });
    await sleep(150);
  }
  await p.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx + 210, y: cy - 30, button: "left", buttons: 0, clickCount: 1 });
  await sleep(1200);
  const before = await p.evaluate(`document.querySelectorAll('.tl-shape').length`);
  console.log("SHAPES_BEFORE:" + before);

  await p.call("Page.reload", {});
  await sleep(6000);
  const after = await p.evaluate(`document.querySelectorAll('.tl-shape').length`);
  console.log("SHAPES_AFTER_RELOAD:" + after);

  await p.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  const shot = path.join(os.tmpdir(), "board_live.png");
  await p.screenshot(shot);
  console.log("SHOT:" + shot);
  console.log("ERRORS:" + JSON.stringify(p.errors.slice(0, 6)));
  await p.close();
} finally {
  await browser.close();
}
