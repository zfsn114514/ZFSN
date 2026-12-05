// 把游戏里"文字烤进图片"的按钮重画成中文（保留原图标、配色、圆角、高光）
//
// 做法：不整张重画。把原文笔画逐像素擦成背景色，原位置用原字号/原颜色写中文，
//      图标（▶ ↻）不动、渐变高光不动。文字区靠"列投影分簇"自动定位。
//
// 用法：
//   node tools/redraw-buttons.mjs             只生成预览，不改原图
//   node tools/redraw-buttons.mjs --apply     覆盖原图（原图备份到 .asset-backups\gamehub-buttons）
//   预览产物：tools\_btnpreview\index.html（含原图 / 识别框 / 重画后 三联）

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const puppeteer = require('C:/Users/Administrator/AppData/Local/Temp/hoverprobe/node_modules/puppeteer-core');

const ROOT = 'D:\\ZFSNwebsite\\gamehub\\games';
const BACKUP = 'D:\\ZFSNwebsite\\.asset-backups\\gamehub-buttons';
const PREVIEW = 'D:\\ZFSNwebsite\\tools\\_btnpreview';
const APPLY = process.argv.includes('--apply');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

// 文件名 → 中文文案（图标位置不变）
function zhFor(base) {
  if (/(lvl_replay|replay|replay_button|replay_level)/.test(base)) return '重玩';
  if (/next/.test(base)) return '下一关';
  if (/lvlbox/.test(base)) return '关卡完成';
  if (/level_complete/.test(base)) return '过关';
  if (/restart/.test(base)) return '重新开始';
  if (/htpbox/.test(base)) return '玩法说明';
  if (/(playbtn|play_game|play_button)/.test(base)) return '开始游戏';
  return null;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.png')) out.push(p);
  }
  return out;
}

const files = walk(ROOT).filter((p) => zhFor(path.basename(p, '.png')) && fs.statSync(p).size < 400 * 1024);
const groups = new Map();
for (const f of files) {
  const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  if (!groups.has(h)) groups.set(h, []);
  groups.get(h).push(f);
}
console.log(`候选 ${files.length} 张，去重后 ${groups.size} 组`);

if (!fs.existsSync(PREVIEW)) fs.mkdirSync(PREVIEW, { recursive: true });
if (APPLY && !fs.existsSync(BACKUP)) fs.mkdirSync(BACKUP, { recursive: true });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();

async function redraw(dataUrl, text) {
  return page.evaluate(async (dataUrl, text) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
    const W = img.naturalWidth, H = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, W, H);
    const px = imgData.data;
    const at = (x, y) => (y * W + x) * 4;
    const q = (v) => v >> 4;
    const d2 = (r, g, b, c) => Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]);

    // 1. 背景色：不透明像素里出现最多的颜色
    const histBg = new Map();
    let opaque = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 200) continue;
      opaque++;
      const k = (q(px[i]) << 8) | (q(px[i + 1]) << 4) | q(px[i + 2]);
      histBg.set(k, (histBg.get(k) || 0) + 1);
    }
    if (!opaque) return { ok: false, msg: '全透明' };
    let bk = 0, bn = -1;
    for (const [k, v] of histBg) if (v > bn) { bn = v; bk = k; }
    const bg = [((bk >> 8) & 15) * 17, ((bk >> 4) & 15) * 17, (bk & 15) * 17];

    // 2. 粗前景（与背景差异大）
    const fg = new Uint8Array(W * H);
    let fgN = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = at(x, y);
        if (px[i + 3] > 100 && d2(px[i], px[i + 1], px[i + 2], bg) > 120) { fg[y * W + x] = 1; fgN++; }
      }
    if (fgN < 30) return { ok: false, msg: '没有字形像素' };

    // 3. 文字色：前景里出现最多的颜色（区分"白字"和"高光/渐变"）
    const histFg = new Map();
    for (let k = 0; k < W * H; k++) {
      if (!fg[k]) continue;
      const i = k * 4;
      const key = (q(px[i]) << 8) | (q(px[i + 1]) << 4) | q(px[i + 2]);
      histFg.set(key, (histFg.get(key) || 0) + 1);
    }
    let tk = 0, tn2 = -1;
    for (const [k, v] of histFg) if (v > tn2) { tn2 = v; tk = k; }
    const tc = [((tk >> 8) & 15) * 17, ((tk >> 4) & 15) * 17, (tk & 15) * 17];

    // 4. 只保留接近文字色的像素（高光、阴影、彩色装饰会被排除）
    let kept = 0;
    for (let k = 0; k < W * H; k++) {
      if (!fg[k]) continue;
      const i = k * 4;
      if (d2(px[i], px[i + 1], px[i + 2], tc) <= 140) kept++;
      else fg[k] = 0;
    }
    if (kept < 30) return { ok: false, msg: '文字色像素太少' };
    fgN = kept;

    // 5. 去掉描边横竖条 / 整张底板这类连通块（会把文字框撑满整图）
    {
      const lab = new Int32Array(W * H);
      const kill = [];
      for (let start = 0; start < W * H; start++) {
        if (!fg[start] || lab[start]) continue;
        const st = [start];
        lab[start] = 1;
        const members = [];
        let minX = W, maxX = -1, minY = H, maxY = -1;
        while (st.length) {
          const k = st.pop();
          const x = k % W, y = (k - x) / W;
          members.push(k);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const nk = ny * W + nx;
            if (fg[nk] && !lab[nk]) { lab[nk] = 1; st.push(nk); }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        const bigFrame = bw > W * 0.85 && bh > H * 0.8 && members.length < W * H * 0.5;
        const edgeBar = (minX <= 2 || maxX >= W - 3 || minY <= 2 || maxY >= H - 3) && (bh > H * 0.5 || bw > W * 0.5);
        if (bigFrame || edgeBar) for (const m of members) kill.push(m);
      }
      for (const k of kill) fg[k] = 0;
      fgN -= kill.length;
    }
    if (fgN < 30) return { ok: false, msg: '去掉描边/底板后没有字形了' };

    // 6. 列投影分簇
    const col = new Uint32Array(W);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) col[x]++;
    const clusters = [];
    let s = -1, gap = 0;
    for (let x = 0; x < W; x++) {
      if (col[x]) { if (s < 0) s = x; gap = 0; }
      else if (s >= 0) { gap++; if (gap > H * 0.2) { clusters.push([s, x - gap]); s = -1; gap = 0; } }
    }
    if (s >= 0) clusters.push([s, W - 1 - gap]);
    if (!clusters.length) return { ok: false, msg: '分簇失败' };

    // 极窄的簇（1~4px 的描边残渣）直接丢掉
    const clusters2 = clusters.filter(([a, b]) => {
      if (b - a + 1 <= 4) return false;
      if (a > 2 && b < W - 3) return true;
      let t = H, bo = -1;
      for (let x = a; x <= b; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) { if (y < t) t = y; if (y > bo) bo = y; }
      return bo - t + 1 < H * 0.55;
    });
    if (!clusters2.length) return { ok: false, msg: '分簇后只剩描边' };
    clusters.length = 0;
    for (const c of clusters2) clusters.push(c);

    const info = clusters.map(([a, b]) => {
      let t = H, bo = -1;
      for (let x = a; x <= b; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) { if (y < t) t = y; if (y > bo) bo = y; }
      return { a, b, w: b - a + 1, h: bo - t + 1, t };
    });

    // 7. 图标：最左/最右、近似方形，而且"和邻居有空档"或"是三角/箭头那种一头粗一头尖的形状"
    const iconIdx = new Set();
    {
      // 三角判定：把簇分成左右四分之一，比较两侧像素总量（▶ 左粗右尖）
      const triRatio = (c) => {
        const q = Math.max(1, Math.round(c.w / 4));
        let left = 0, right = 0;
        for (let x = c.a; x < c.a + q; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) left++;
        for (let x = c.b - q + 1; x <= c.b; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) right++;
        return (Math.max(left, right) + 1) / (Math.min(left, right) + 1);
      };
      const isIcon = (c, nb) => {
        if (c.w >= c.h * 1.7 || c.w >= W * 0.32) return false;
        const gap = Math.max(nb.a - c.b, c.a - nb.b);
        return gap > Math.max(4, H * 0.12) || triRatio(c) > 1.7;
      };
      if (info.length > 1) {
        if (isIcon(info[0], info[1])) iconIdx.add(0);
        if (isIcon(info[info.length - 1], info[info.length - 2])) iconIdx.add(info.length - 1);
      }
    }

    // 8. 文字区
    const texts = info.filter((_, i) => !iconIdx.has(i));
    if (!texts.length) return { ok: false, msg: '只有图标没有文字' };
    const tx0 = texts[0].a, tx1 = texts[texts.length - 1].b;
    let ty0 = H, ty1 = -1;
    for (const c of texts) { if (c.t < ty0) ty0 = c.t; if (c.t + c.h - 1 > ty1) ty1 = c.t + c.h - 1; }
    const boxW = tx1 - tx0 + 1, boxH = ty1 - ty0 + 1;

    // 尺寸合理性：小图标（77x77 那种对勾）、太矮的一行都不处理
    if (Math.min(W, H) < 110) return { ok: false, msg: `图太小 ${W}x${H}，是图标不是按钮文字` };
    { let inBox = 0; for (let y = ty0; y <= ty1; y++) for (let x = tx0; x <= tx1; x++) if (fg[y * W + x]) inBox++; const fill = inBox / (boxW * boxH); if (fill > 0.55) return { ok: false, msg: `文字区实心占比 ${(fill * 100).toFixed(0)}%，是图标/色块` }; }if (boxH < 24 || boxW < 40) return { ok: false, msg: `文字框 ${boxW}x${boxH} 太扁/太小` };

    // 整块面板/大幅插图不处理（只换一行标题）

    
    if (boxW * boxH > 0.62 * W * H || (boxW * boxH > 0.4 * W * H && W / H < 2.0)) return { ok: false, msg: `文字框占 ${Math.round((boxW * boxH * 100) / (W * H))}% 画面，像整块背景` };
    
    
    
        // 单行校验（多行说明正文不处理）
    {
      const rowHas = new Uint8Array(H);
      for (let y = 0; y < H; y++) for (let x = tx0; x <= tx1; x++) if (fg[y * W + x]) { rowHas[y] = 1; break; }
      const bandsList = [];
      {
        let bands = 0, inBand = false, gapRun = 0, curStart = 0;
        const gapMax = Math.max(2, Math.round(boxH * 0.12));
        for (let y = 0; y < H; y++) {
          if (rowHas[y]) { if (!inBand) { bands++; inBand = true; curStart = y; } gapRun = 0; }
          else if (inBand) { gapRun++; if (gapRun > gapMax) { inBand = false; bandsList.push([curStart, y - gapRun]); } }
        }
        if (inBand) bandsList.push([curStart, H - 1]);
        // 极窄的行段（描边残留的几个像素）不算一行
        const real = bandsList.filter(([a, b]) => b - a + 1 > Math.max(4, H * 0.03) && a > 2 && b < H - 3);
        if (real.length > 1) return { ok: false, msg: `文字区有 ${real.length} 行，属于多行说明，跳过（框 ${boxW}x${boxH} 图 ${W}x${H} 行段=${real.map((r) => r.join('-')).join(',')}）` };
      }
    }

    // 文字区之外还有前景 = 图里还有别的烘焙文字，跳过
    let outside = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (!fg[y * W + x]) continue;
        if (x >= tx0 - 3 && x <= tx1 + 3 && y >= ty0 - 3 && y <= ty1 + 3) continue;
        if (info.some((c, i) => iconIdx.has(i) && x >= c.a && x <= c.b)) continue;
        outside++;
      }
    if (outside > fgN * 0.04) return { ok: false, msg: `文字区外仍有 ${outside}px 前景，图里不止一行字` };

    // 9. 擦除：只擦"文字色 → 背景色"这条过渡带上的像素（字芯 + 抗锯齿边），
    //    高光、渐变、彩色装饰不在这条线上，不会被碰。
    const dir = [tc[0] - bg[0], tc[1] - bg[1], tc[2] - bg[2]];
    const dd = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2] || 1;
    const pad = Math.max(6, Math.round(boxH * 0.2));
    const x0 = Math.max(0, tx0 - pad), x1 = Math.min(W - 1, tx1 + pad);
    const y0 = Math.max(0, ty0 - pad), y1 = Math.min(H - 1, ty1 + pad);
    let erased = 0;
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const i = at(x, y);
        if (px[i + 3] < 60) continue;
        const v = [px[i] - bg[0], px[i + 1] - bg[1], px[i + 2] - bg[2]];
        const t = (v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2]) / dd;
        if (t < -0.55 || t > 1.15) continue;
        const pr = [v[0] - t * dir[0], v[1] - t * dir[1], v[2] - t * dir[2]];
        if (Math.abs(pr[0]) + Math.abs(pr[1]) + Math.abs(pr[2]) > 55) continue;
        px[i] = bg[0]; px[i + 1] = bg[1]; px[i + 2] = bg[2]; px[i + 3] = 255;
        erased++;
      }
    if (erased < 20) return { ok: false, msg: '没有可擦除的字形像素' };
    ctx.putImageData(imgData, 0, 0);

    // 10. 写中文
    let label = text;
    if (label === '重玩' && boxW / boxH > 4.2) label = '重玩本关';
    let size = boxH * 1.12;
    let font;
    for (let k = 0; k < 60; k++) {
      font = `700 ${size}px "Microsoft YaHei","PingFang SC",sans-serif`;
      ctx.font = font;
      if (ctx.measureText(label).width <= boxW + 2 || size < 7) break;
      size *= 0.95;
    }
    ctx.font = font;
    ctx.fillStyle = `rgb(${tc[0]},${tc[1]},${tc[2]})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fitted = ctx.measureText(label).width;
    ctx.fillText(label, tx0 + boxW / 2, ty0 + boxH / 2 + boxH * 0.02);

    const after = cv.toDataURL('image/png');

    ctx.strokeStyle = '#ff2d4a';
    ctx.lineWidth = Math.max(2, H * 0.012);
    ctx.strokeRect(tx0, ty0, boxW, boxH);
    ctx.font = `${Math.max(12, H * 0.09)}px monospace`;
    ctx.fillStyle = '#ff2d4a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`box ${boxW}x${boxH} icons=${iconIdx.size}`, 4, 4);
    const zone = cv.toDataURL('image/png');

    return { ok: true, after, zone, msg: `框 ${boxW}x${boxH}@${tx0},${ty0} 图标=${[...iconIdx].join("/")} 簇=${info.map((c) => c.a + "-" + c.b).join(",")} 图=${W}x${H}` };
  }, dataUrl, text);
}

const results = [];
let okN = 0, skipN = 0;
for (const [hash, list] of groups) {
  const sample = list[0];
  const base = path.basename(sample, '.png');
  const zh = zhFor(base);
  const res = await redraw(`data:image/png;base64,${fs.readFileSync(sample).toString('base64')}`, zh);
  const tag = `${hash.slice(0, 8)}_${base}`;
  const rel = sample.replace(ROOT + '\\', '');
  if (!res.ok) {
    console.log(`跳过 ${rel}（${zh}）: ${res.msg}`);
    skipN++;
    continue;
  }
  okN++;
  console.log(`重画 ${rel} →「${zh}」 ×${list.length}  ${res.msg}`);
  fs.writeFileSync(path.join(PREVIEW, `${tag}_after.png`), Buffer.from(res.after.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(PREVIEW, `${tag}_zone.png`), Buffer.from(res.zone.split(',')[1], 'base64'));
  results.push({ tag, rel, zh, n: list.length, msg: res.msg, list });

  if (APPLY) {
    fs.writeFileSync(path.join(BACKUP, `${tag}.png`), fs.readFileSync(sample));
    const buf = Buffer.from(res.after.split(',')[1], 'base64');
    for (const f of list) fs.writeFileSync(f, buf);
  }
}

const rows = results.map((r) => {
  const b64o = fs.readFileSync(r.list[0]).toString('base64');
  return `<div class=row><div class=lbl>${r.rel}<br><b>${r.zh}</b> ×${r.n}<br><span>${r.msg}</span></div>
  <div class=cell><img src="data:image/png;base64,${b64o}"><div class=cap>原图</div></div>
  <div class=cell><img src="${r.tag}_zone.png"><div class=cap>识别框</div></div>
  <div class=cell><img src="${r.tag}_after.png"><div class=cap>重画后</div></div></div>`;
});
fs.writeFileSync(path.join(PREVIEW, 'index.html'),
  `<!doctype html><meta charset=utf-8><style>body{background:#111;color:#ddd;font:13px system-ui;margin:16px}
  .row{display:flex;gap:12px;align-items:center;border-bottom:1px solid #333;padding:8px 0}
  .lbl{width:320px;flex:none;font-family:Consolas,monospace;font-size:12px;line-height:1.35}
  .lbl span{color:#888}
  .cell{background:#1b1b22;border:1px solid #333;padding:4px;text-align:center}
  .cell img{max-width:330px;max-height:190px}
  .cap{color:#777;font-size:11px}</style>${rows.join('')}`);

await browser.close();
console.log(`\n可重画 ${okN} 组，跳过 ${skipN} 组${APPLY ? '（已覆盖，原图备份 ' + BACKUP + '）' : '（仅预览，加 --apply 落盘）'}`);












