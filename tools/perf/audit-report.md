# 死链审计报告

- 扫描文件数：2864
- 站点自有干净文件死引用：0（自动修复 0，待人工 0）
- 第三方打包应用死引用：14（未修改）
- 脏/禁改/未跟踪目录死引用：20（未修改）

## 站点自有干净文件中的死引用

无。

## 第三方打包应用（未修改，仅记录）

| 文件 | 行 | 引用 | 解析目标 |
| --- | --- | --- | --- |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 6 | `/_next/static/css/df3dd519541c7575.css` | `gamehub/_next/static/css/df3dd519541c7575.css` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 7 | `/_next/static/css/342c457f2a977624.css` | `gamehub/_next/static/css/342c457f2a977624.css` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 8 | `/_next/static/css/fb9a9af3f6f81ba5.css` | `gamehub/_next/static/css/fb9a9af3f6f81ba5.css` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 9 | `/_next/static/chunks/webpack-9f28bba2e040b893.js` | `gamehub/_next/static/chunks/webpack-9f28bba2e040b893.js` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 13 | `/_next/static/chunks/fd9d1056-9f5920cad6045013.js` | `gamehub/_next/static/chunks/fd9d1056-9f5920cad6045013.js` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 14 | `/_next/static/chunks/2117-eddce90b6802d7b8.js` | `gamehub/_next/static/chunks/2117-eddce90b6802d7b8.js` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 15 | `/_next/static/chunks/main-app-a63cc644a52f5b1c.js` | `gamehub/_next/static/chunks/main-app-a63cc644a52f5b1c.js` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 19 | `/manifest.json` | `gamehub/manifest.json` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 39 | `/favicon.ico` | `gamehub/favicon.ico` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 44 | `/_next/static/chunks/polyfills-42372ed130431b0a.js` | `gamehub/_next/static/chunks/polyfills-42372ed130431b0a.js` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 45 | `/_next/static/media/7b0b24f36b1a6d0b-s.p.woff2` | `gamehub/_next/static/media/7b0b24f36b1a6d0b-s.p.woff2` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 46 | `/_next/static/media/8a1d8947e5852e30-s.p.woff2` | `gamehub/_next/static/media/8a1d8947e5852e30-s.p.woff2` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 47 | `/_next/static/media/e4af272ccee01ff0-s.p.woff2` | `gamehub/_next/static/media/e4af272ccee01ff0-s.p.woff2` |
| `gamehub/games/puzzle/memory/hdjdkd.html` | 65 | `/_next/static/chunks/webpack-9f28bba2e040b893.js` | `gamehub/_next/static/chunks/webpack-9f28bba2e040b893.js` |

## 脏 / 禁改 / 未跟踪目录（未修改，仅记录）

| 区域 | 文件 | 行 | 引用 | 解析目标 |
| --- | --- | --- | --- | --- |
| 工作区改动 | `index.html` | 44 | `/feed.xml` | `feed.xml` |
| 工作区改动 | `index.html` | 883 | `/feed.xml` | `feed.xml` |
| 未跟踪 | `assets/js/app.2f432b38.js` | 2234 | `/header.jpg` | `header.jpg` |
| 工作区改动 | `assets/js/app.js` | 2234 | `/header.jpg` | `header.jpg` |
| 工作区改动 | `records/index.html` | 45 | `/voice/login/?next=/records/` | `voice/login/` |
| 禁改/脏目录 | `typing/index.html` | 12 | `assets/favicon.svg` | `typing/assets/favicon.svg` |
| 禁改/脏目录 | `typing/index.html` | 13 | `favicon-32.png` | `typing/favicon-32.png` |
| 禁改/脏目录 | `typing/index.html` | 14 | `apple-touch-icon.png` | `typing/apple-touch-icon.png` |
| 禁改/脏目录 | `typing/index.html` | 17 | `assets/css/typing.7cbac52c.css` | `typing/assets/css/typing.7cbac52c.css` |
| 禁改/脏目录 | `typing/index.html` | 168 | `/voice/login/?next=/typing/` | `voice/login/` |
| 禁改/脏目录 | `typing/index.html` | 181 | `assets/js/site-settings-browser.f8e83e10.js` | `typing/assets/js/site-settings-browser.f8e83e10.js` |
| 禁改/脏目录 | `typing/index.html` | 182 | `assets/js/theme-sync.js?v=20261213a` | `typing/assets/js/theme-sync.js` |
| 禁改/脏目录 | `typing/index.html` | 183 | `assets/js/appearance.45b46df6.js` | `typing/assets/js/appearance.45b46df6.js` |
| 禁改/脏目录 | `typing/index.html` | 184 | `assets/js/block/textures.js?v=20261213c` | `typing/assets/js/block/textures.js` |
| 禁改/脏目录 | `typing/index.html` | 185 | `assets/js/block/sfx.js?v=20261213c` | `typing/assets/js/block/sfx.js` |
| 禁改/脏目录 | `typing/index.html` | 186 | `assets/js/block/theme.js?v=20261213o` | `typing/assets/js/block/theme.js` |
| 禁改/脏目录 | `typing/index.html` | 187 | `assets/js/typing.7369e8fd.js` | `typing/assets/js/typing.7369e8fd.js` |
| 禁改/脏目录 | `ulb/js/main.js` | 79 | `./data/manifest.json` | `ulb/js/data/manifest.json` |
| 禁改/脏目录 | `ulb/js/main.js` | 133 | `./data/mods/index.json` | `ulb/js/data/mods/index.json` |
| 禁改/脏目录 | `ulb/js/main.js` | 279 | `./data/templates.json` | `ulb/js/data/templates.json` |

## 备注
- `assets/works/` 下图片未改名、未改引用（D1 数据可能按文件名引用）。
- 已忽略外链、data:、锚点、模板变量，以及 JS/JSON 中引擎相对的裸资源目录串。
