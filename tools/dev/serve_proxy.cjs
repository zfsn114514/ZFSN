// 本地调试：静态文件走本机，/api/* 转发到线上 Worker。
// 用于在改动前端后、推送前验证真实接口形态（相册 hasPrivate / unlocked 等）。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ROOT = path.resolve(process.argv[3] || 'D:/ZFSNwebsite');
const PORT = Number(process.argv[2] || 8914);
const ORIGIN = 'https://www.zfsnnb.dpdns.org';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};

function proxy(req, res) {
  const u = new URL(ORIGIN + req.url);
  const headers = Object.assign({}, req.headers, { host: u.host });
  const up = https.request({ method: req.method, hostname: u.hostname, path: u.pathname + u.search, headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('proxy error: ' + e.message); });
  req.pipe(up);
}

http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) return proxy(req, res);
  let rel = decodeURIComponent(req.url.split('?')[0]);
  let file = path.join(ROOT, rel);
  if (!path.resolve(file).startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  try { if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html'); } catch { /* ignore */ }
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log('dev proxy on http://127.0.0.1:' + PORT));
