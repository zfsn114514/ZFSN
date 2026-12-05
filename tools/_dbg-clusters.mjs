import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const puppeteer = require('C:/Users/Administrator/AppData/Local/Temp/hoverprobe/node_modules/puppeteer-core');

const file = process.argv[2];
const b64 = fs.readFileSync(file).toString('base64');
const browser = await puppeteer.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: 'new' });
const page = await browser.newPage();
const out = await page.evaluate(async (dataUrl) => {
  const img = new Image();
  await new Promise((r, j) => { img.onload = r; img.onerror = j; img.src = dataUrl; });
  const W = img.naturalWidth, H = img.naturalHeight;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, W, H).data;
  const at = (x, y) => (y * W + x) * 4;
  const hist = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue;
    const k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  let bk = 0, bn = -1;
  for (const [k, v] of hist) if (v > bn) { bn = v; bk = k; }
  const bg = [((bk >> 8) & 15) * 17, ((bk >> 4) & 15) * 17, (bk & 15) * 17];
  const dist = (x, y) => { const i = at(x, y); return Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]); };
  const fg = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = at(x, y); if (px[i + 3] > 100 && dist(x, y) > 120) fg[y * W + x] = 1; }
  // 去边缘连通
  const seen = new Uint8Array(W * H), st = [];
  for (let x = 0; x < W; x++) for (const y of [0, H - 1]) { const k = y * W + x; if (fg[k] && !seen[k]) { seen[k] = 1; st.push(k); } }
  for (let y = 0; y < H; y++) for (const x of [0, W - 1]) { const k = y * W + x; if (fg[k] && !seen[k]) { seen[k] = 1; st.push(k); } }
  while (st.length) { const k = st.pop(); const x = k % W, y = (k - x) / W; for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) { if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const nk = ny * W + nx; if (fg[nk] && !seen[nk]) { seen[nk] = 1; st.push(nk); } } }
  for (let k = 0; k < W * H; k++) if (seen[k]) fg[k] = 0;
  const col = new Uint32Array(W);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) col[x]++;
  const cl = []; let s = -1, gap = 0;
  for (let x = 0; x < W; x++) { if (col[x]) { if (s < 0) s = x; gap = 0; } else if (s >= 0) { gap++; if (gap > H * 0.2) { cl.push([s, x - gap]); s = -1; gap = 0; } } }
  if (s >= 0) cl.push([s, W - 1 - gap]);
  const info = cl.map(([a, b]) => { let t = H, bo = -1; for (let x = a; x <= b; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) { if (y < t) t = y; if (y > bo) bo = y; } return `[${a},${b}] w=${b - a + 1} h=${bo - t + 1}`; });
  return { W, H, bg, clusters: info };
}, `data:image/png;base64,${b64}`);
console.log(JSON.stringify(out, null, 1));
await browser.close();
