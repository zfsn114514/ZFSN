import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const puppeteer = require('C:/Users/Administrator/AppData/Local/Temp/hoverprobe/node_modules/puppeteer-core');

const browser = await puppeteer.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1560, height: 1000, deviceScaleFactor: 1 });
await page.goto('file:///D:/ZFSNwebsite/tools/_btnpreview/index.html', { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 600));
const h = await page.evaluate(() => document.body.scrollHeight);
const step = 950;
let i = 0;
for (let y = 0; y < h; y += step, i++) {
  await page.screenshot({ path: `D:\\ZFSNwebsite\\tools\\_btnpreview\\sheet${String(i).padStart(2, '0')}.png`, clip: { x: 0, y, width: 1560, height: Math.min(step, h - y) } });
}
console.log('pages', i, 'height', h);
await browser.close();

