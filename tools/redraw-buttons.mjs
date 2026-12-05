// 把游戏里"文字烤进图片"的按钮重画成中文（保留原图标、配色、圆角、渐变）
//
// 做法：不整张重画。把原文笔画逐像素擦成背景色，原位置用接近原字号/原颜色写中文；
//      图标（▶ / ↻）不动。文字区靠"列投影分簇"自动定位，图标簇和文字簇分开。
//
// 用法：
//   node tools/redraw-buttons.mjs            只生成预览图，不改原文件
//   node tools/redraw-buttons.mjs --apply    覆盖原文件（原图备份到 .asset-backups\gamehub-buttons）
//   预览产物：tools\_btnpreview\（每张图 xxx_after.png / xxx_zone.png）+ index.png 拼图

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

// 文件名 → 中文文案（图标位置与样式不变）
function zhFor(base) {
  if (/^(lvl_replay|replay|replay_button|replay_level)/.test(base)) return '重玩';
  if (/^next/.test(base)) return '下一关';
  if (/^lvlbox/.test(base)) return '关卡完成';
  if (/^level_complete/.test(base)) return '过关';
  if (/^restart/.test(base)) return '重新开始';
  if (/^htpbox/.test(base)) return '玩法说明';
  if (/^(playbtn|play_game|play_button)/.test(base)) return '开始游戏';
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

const files = walk(ROOT).filter((p) => {
  const b = path.basename(p, '.png');
  return zhFor(b) && fs.statSync(p).size < 400 * 1024;
});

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

// 在页面里跑：给 PNG dataURL，返回 {ok, msg, after(dataURL), zone(dataURL)}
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

    // 背景色 = 不透明像素中出现最多的颜色（量化到 16 级）
    const hist = new Map();
    let opaque = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 200) continue;
      opaque++;
      const k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
      hist.set(k, (hist.get(k) || 0) + 1);
    }
    if (!opaque) return { ok: false, msg: '全透明' };
    let bk = 0, bn = -1;
    for (const [k, v] of hist) if (v > bn) { bn = v; bk = k; }
    const bg = [((bk >> 8) & 15) * 17, ((bk >> 4) & 15) * 17, (bk & 15) * 17];
    const dist = (x, y) => {
      const i = at(x, y);
      return Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]);
    };

    // 前景掩膜
    const fg = new Uint8Array(W * H);
    let fgN = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = at(x, y);
        if (px[i + 3] > 100 && dist(x, y) > 120) { fg[y * W + x] = 1; fgN++; }
      }
    if (fgN < 30) return { ok: false, msg: '没有字形像素' };

    // 去掉"整张图大的外框"连通块（圆角描边、阴影、整体底板）。
    // 这类东西会把文字框撑成整张图，让中文写到边框上；但同一个连通块里既可能有边框
    // 也可能有文字（比如描边+字连在一起），所以只丢掉"宽高都接近整图"的块。
    {
      const lab = new Int32Array(W * H);
      let id = 0;
      const removedPx = [];
      for (let start = 0; start < W * H; start++) {
        if (!fg[start] || lab[start]) continue;
        id++;
        const st = [start];
        lab[start] = id;
        let minX = W, maxX = -1, minY = H, maxY = -1, cnt = 0;
        const members = [];
        while (st.length) {
          const k = st.pop();
          const x = k % W, y = (k - x) / W;
          cnt++; members.push(k);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const nk = ny * W + nx;
            if (fg[nk] && !lab[nk]) { lab[nk] = id; st.push(nk); }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw > W * 0.85 && bh > H * 0.8 && cnt < W * H * 0.5) for (const m of members) removedPx.push(m);
      }
      for (const k of removedPx) fg[k] = 0;
      fgN -= removedPx.length;
    }
    // 边框被整个吃掉了（比如整张图是一块纯色底 + 文字），那就退回原始掩膜
    if (fgN < 30) return { ok: false, msg: '去掉大外框后没有字形了' };

    // 列投影分簇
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

    // 每个簇的宽高
    const info = clusters.map(([a, b]) => {
      let t = H, bo = -1;
      for (let x = a; x <= b; x++) for (let y = 0; y < H; y++) if (fg[y * W + x]) { if (y < t) t = y; if (y > bo) bo = y; }
      return { a, b, w: b - a + 1, h: bo - t + 1, t };
    });

    // 图标：最左或最右、近似方形（宽 < 高×1.6）的独立簇，比如 ▶ ↻ ❚❚
    const iconIdx = new Set();
    if (info.length > 1) {
      const first = info[0], last = info[info.length - 1];
      if (first.w < first.h * 1.6 && first.w < W * 0.3) iconIdx.add(0);
      if (last.w < last.h * 1.6 && last.w < W * 0.3) iconIdx.add(info.length - 1);
    }

    // 文字区 = 去掉图标后的所有簇
    const texts = info.filter((_, i) => !iconIdx.has(i));
    if (!texts.length) return { ok: false, msg: '只有图标没有文字' };
    const tx0 = texts[0].a, tx1 = texts[texts.length - 1].b;
    let ty0 = H, ty1 = -1;
    for (const c of texts) { if (c.t < ty0) ty0 = c.t; if (c.t + c.h - 1 > ty1) ty1 = c.t + c.h - 1; }

    const boxW = tx1 - tx0 + 1, boxH = ty1 - ty0 + 1;
    const textW = boxW;

    // 文字区之外还有大量前景 = 这张图里除了这一行标题还有别的烘焙文字（说明正文），
    // 只换标题会留下半张英文，所以整张跳过。
    let outside = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (!fg[y * W + x]) continue;
        if (x >= tx0 - 3 && x <= tx1 + 3 && y >= ty0 - 3 && y <= ty1 + 3) continue;
        if (info.some((c, i) => iconIdx.has(i) && x >= c.a && x <= c.b)) continue;
        outside++;
      }
    if (outside > fgN * 0.04) return { ok: false, msg: `文字区外仍有 ${outside}px 前景，图里不止一行字` };

    // 原文字色
    let tr = 0, tg = 0, tb = 0, tn = 0;
    for (let x = tx0; x <= tx1; x++)
      for (let y = ty0; y <= ty1; y++)
        if (fg[y * W + x]) { const i = at(x, y); tr += px[i]; tg += px[i + 1]; tb += px[i + 2]; tn++; }
    tr = Math.round(tr / tn); tg = Math.round(tg / tn); tb = Math.round(tb / tn);

    // 软掩膜擦除（阈值 60，把抗锯齿边缘一起擦掉）
    const x0 = Math.max(0, tx0 - 2), x1 = Math.min(W - 1, tx1 + 2);
    const y0 = Math.max(0, ty0 - 2), y1 = Math.min(H - 1, ty1 + 2);
    const sw = x1 - x0 + 1;
    const soft = new Uint8Array(sw * (y1 - y0 + 1));
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const i = at(x, y);
        if (px[i + 3] > 100 && dist(x, y) > 60) soft[(y - y0) * sw + (x - x0)] = 1;
      }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        if (!soft[(y - y0) * sw + (x - x0)]) continue;
        const i = at(x, y);
        px[i] = bg[0]; px[i + 1] = bg[1]; px[i + 2] = bg[2]; px[i + 3] = 255;
      }
    ctx.putImageData(imgData, 0, 0);

    // 写中文：字号按原文字高度推（中文字面比拉丁字母高，系数不能大），撑不下就缩
    let label = text;
    if (label === '重玩' && boxW / boxH > 4.2) label = '重玩本关';
    let size = boxH * 1.12;
    let font;
    for (let k = 0; k < 60; k++) {
      font = `700 ${size}px "Microsoft YaHei","PingFang SC",sans-serif`;
      ctx.font = font;
      if (ctx.measureText(label).width <= textW + 2 || size < 7) break;
      size *= 0.95;
    }
    ctx.font = font;
    ctx.fillStyle = `rgb(${tr},${tg},${tb})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fitted = ctx.measureText(label).width;
    ctx.fillText(label, tx0 + textW / 2, ty0 + boxH / 2 + boxH * 0.02);

    const after = cv.toDataURL('image/png');

    // 调试：标出识别到的文字区
    ctx.strokeStyle = '#ff2d4a';
    ctx.lineWidth = Math.max(2, H * 0.012);
    ctx.strokeRect(tx0, ty0, boxW, boxH);
    ctx.font = `${Math.max(11, H * 0.09)}px monospace`;
    ctx.fillStyle = '#ff2d4a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`box ${boxW}x${boxH} icons=\$\{iconIdx.size\}`, 4, 4);
    const zone = cv.toDataURL('image/png');

    return { ok: true, after, zone, msg: `框 ${boxW}x${boxH}@${tx0},${ty0} 图标簇=${iconIdx.size} 字号=${size.toFixed(0)} 写宽=${fitted.toFixed(0)}` };
  }, dataUrl, text);
}

const results = [];
let okN = 0, skipN = 0;
for (const [hash, list] of groups) {
  const sample = list[0];
  const base = path.basename(sample, '.png');
  const zh = zhFor(base);
  const b64 = fs.readFileSync(sample).toString('base64');
  const res = await redraw(`data:image/png;base64,${b64}`, zh);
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

// 拼一张对比图（原图 / 识别框 / 重画后），方便一眼核对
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
  .lbl{width:330px;flex:none;font-family:Consolas,monospace;font-size:12px;l