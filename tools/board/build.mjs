/* 打包 tldraw → board/ 静态页
 * 产物带内容哈希，配合 _headers 的 immutable 缓存规则；index.html 每次重写。
 * 用法：cd tools/board && npm install && npm run build
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const root = path.resolve(".");
const outDir = path.resolve(root, "../../board");
const tmpDir = path.join(root, "dist-tmp");

fs.rmSync(tmpDir, { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, "src/main.jsx")],
  bundle: true,
  minify: true,
  format: "esm",
  target: ["es2020"],
  jsx: "automatic",
  outdir: tmpDir,
  entryNames: "board",
  assetNames: "asset-[hash]",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "none",
  logLevel: "info"
});

const hash8 = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);

const jsBuf = fs.readFileSync(path.join(tmpDir, "board.js"));
const cssBuf = fs.readFileSync(path.join(tmpDir, "board.css"));
const jsName = "board." + hash8(jsBuf) + ".js";
const cssName = "board." + hash8(cssBuf) + ".css";

const assetsDir = path.join(outDir, "assets");
fs.mkdirSync(assetsDir, { recursive: true });
// 只保留本次产物，清掉旧的哈希文件
for (const f of fs.readdirSync(assetsDir)) {
  if (/^board\.[0-9a-f]{8}\.(js|css)$/.test(f)) fs.rmSync(path.join(assetsDir, f));
}
fs.writeFileSync(path.join(assetsDir, jsName), jsBuf);
fs.writeFileSync(path.join(assetsDir, cssName), cssBuf);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>画板 · ZFSN</title>
<meta name="description" content="ZFSN 的公共画板：随手画流程图、思维导图、涂鸦，所有人在同一块板上实时同步。">
<meta name="robots" content="noindex,follow">
<meta name="theme-color" content="#0b0b12">
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/board/assets/${cssName}">
</head>
<body>
<div id="root"></div>
<script type="module" src="/board/assets/${jsName}"></script>
</body>
</html>
`;

fs.writeFileSync(path.join(outDir, "index.html"), html);
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log("built:", {
  js: jsName + " (" + (jsBuf.length / 1024).toFixed(0) + " KB)",
  css: cssName + " (" + (cssBuf.length / 1024).toFixed(0) + " KB)"
});
