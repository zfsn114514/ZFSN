#!/usr/bin/env python3
"""把单页 index.html 生成成 Home/ 下的多页结构。

为什么这么做（设计取舍）：
  原站是一个 SPA：所有栏目（首页/作品/相册/B站/游戏/留言）的 DOM 都在
  同一个 index.html 里，进站即全量加载。现在改成每个主题、每个栏目一个
  独立 HTML —— 地址可分享、可被搜索引擎单独收录，而且每页只跑自己那栏
  的数据请求（app.js 按 body[data-page] 分流）。

  但 DOM 壳保持完整：app.js 是一个高度耦合的 IIFE，任何一页缺少某个
  元素都可能让后面的初始化整段崩掉。所以这里只做「换主题 + 换导航目标 +
  标记当前页」三件事，页面结构原样保留 —— 零崩溃风险，功能与旧站完全一致。

生成规则：
  home/<主题>/<栏目>/index.html
  首页是 home/<主题>/index.html（栏目目录为空时省略一级）

⚠ 目录名必须是小写 home：Cloudflare 的静态资源在 Linux 上大小写敏感，
  URL 是 /home/…，文件放在 Home/ 下会直接 404。

用法：python tools/build_home.py
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "index.html"
OUT = ROOT / "home"

THEMES = ["classic", "cyberpunk", "nightcity", "deepdive", "eldenring"]
# 栏目 → 中文名；home 对应根，其余对应子目录
PAGES = {
    "home": "首页",
    "works": "作品",
    "gallery": "相册",
    "bili": "B站",
    "steam": "游戏",
    "guest": "留言",
}

# 每页只在这些页面上才需要的数据/模块（写进 body 的 data-page，app.js 读）
PAGE_TITLE = {
    "home": "ZFSN 的个人主页 · 二次元 / 游戏 / 创作",
    "works": "作品展示墙 · ZFSN",
    "gallery": "相册 · ZFSN",
    "bili": "B站投稿 · ZFSN",
    "steam": "游戏记录 · ZFSN",
    "guest": "留言板 · ZFSN",
}


def hashed_css(theme: str) -> str | None:
    """找 assets/css/<theme>.<8位哈希>.css；找不到就退无哈希版本。"""
    for p in sorted((ROOT / "assets/css").glob(f"{theme}.*.css")):
        if re.fullmatch(rf"{theme}\.[0-9a-f]{{8}}\.css", p.name):
            return f"/assets/css/{p.name}"
    plain = ROOT / "assets/css" / f"{theme}.css"
    return f"/assets/css/{theme}.css" if plain.exists() else None


def absolutize(html: str) -> str:
    """把 HTML 里的相对资源路径改成站点根绝对路径。

    页面位于 /home/<主题>/<栏目>/，相对路径会解析到那层目录里直接 404。
    外链（http/https）、锚点、已是绝对路径的一律不动。
    """
    # 属性值以 assets/ / favicon / manifest / site.webp 开头的
    html = re.sub(r'(href|src)="(?!https?:|/|#|mailto:|javascript:)(assets/[^"]*)"',
                  r'\1="/\2"', html)
    for name in ("favicon.ico", "favicon-16.png", "favicon-32.png", "apple-touch-icon.png",
                 "manifest.json", "site.webp"):
        html = html.replace(f'href="{name}"', f'href="/{name}"')
        html = html.replace(f'src="{name}"', f'src="/{name}"')
    # 站内相对目录
    html = html.replace('href="admin/"', 'href="/admin/"')
    return html


def retarget_links(html: str, theme: str) -> str:
    """把 SPA 的 data-go 锚点改成对应主题页的真实地址。

    ⚠ 必须改成绝对路径：不然浏览器按当前目录解析，会跳到
    /home/<主题>/works/works/ 这种不存在的地址。
    """
    def target(key: str) -> str:
        return f"/home/{theme}/" if key == "home" else f"/home/{theme}/{key}/"

    # <a ... href="#xxx" data-go="xxx">（顺序可能是 data-go 在前）
    html = re.sub(r'href="#(home|works|gallery|bili|steam|guest)"(\s+data-go="[^"]*")?',
                  lambda m: f'href="{target(m.group(1))}"', html)
    # 导航按钮：<button data-go="x" ...> 换成链接更符合多页语义，
    # 但样式挂在 .nav button 上，所以保留 button + data-go，由 app.js 跳转。
    return html


def set_page(html: str, page: str) -> str:
    """标记当前页：body[data-page] 决定 app.js 跑哪一栏的模块。"""
    html = html.replace('<body data-page="home">', f'<body data-page="{page}">')
    # 跳转链接要指向本页 section，否则会把键盘用户带到首页那一块
    html = html.replace('class="skip-link" href="#page-home"',
                        f'class="skip-link" href="#page-{page}"')
    # 只有对应 section 加 active，其余保持原样（CSS 只显示 .active）
    html = re.sub(r'<section class="page( active)?" id="page-([a-z]+)"',
                  lambda m: f'<section class="page{" active" if m.group(2) == page else ""}" id="page-{m.group(2)}"',
                  html)
    return html


def set_theme(html: str, theme: str) -> str:
    """把主题钉死在这一页：静态引入主题包，首屏就是对的风格，不再闪。

    classic 是 app.css 的基色，不需要额外样式表。
    """
    html = html.replace('<html lang="zh-CN">', f'<html lang="zh-CN" data-theme="{theme}">')
    # 告诉 appearance.js：本站页主题已固定，别再被后台站点设置覆盖
    marker = f'<script>window.__ZFS_HOME_THEME="{theme}";</script>\n'
    html = html.replace('<script src="/assets/js/site-settings-browser',
                        marker + '<script src="/assets/js/site-settings-browser', 1)
    css = hashed_css(theme)
    if css:
        link = f'<link rel="stylesheet" href="{css}">\n'
        html = html.replace('</head>', link + '</head>', 1)
    return html


def set_meta(html: str, theme: str, page: str) -> str:
    title = PAGE_TITLE[page]
    html = re.sub(r"<title>[^<]*</title>", f"<title>{title}</title>", html, count=1)
    canon = "/home/" + theme + "/" + ("" if page == "home" else page + "/")
    html = re.sub(r'<meta property="og:url" content="[^"]*">',
                  f'<meta property="og:url" content="https://www.zfsnnb.dpdns.org{canon}">', html, count=1)
    # 原页已有一条指向站点根的 canonical：先摘掉，避免一页两条 canonical 打架
    html = re.sub(r'<link rel="canonical" href="[^"]*">\s*', "", html)
    html = html.replace("</head>", f'<link rel="canonical" href="https://www.zfsnnb.dpdns.org{canon}">\n</head>', 1)
    return html


def swap_theme_switcher(html: str, theme: str) -> str:
    """访客切换风格：从「就地换 CSS」改成「跳到对应主题页」。

    旧模块只改 localStorage、不换 URL，多页结构下会让人以为没生效。
    ⚠ 必须换成页面自己的版本，不能直接引旧的（旧版会改 localStorage 并
      与固定主题打架）。
    """
    html = re.sub(r'<script defer src="/assets/js/visitor-theme\.[^"]*"></script>',
                  '<script defer src="/assets/js/home-theme-switch.js"></script>', html)
    return html


def build(theme: str, page: str) -> str:
    html = SRC.read_text(encoding="utf-8")
    html = absolutize(html)
    html = retarget_links(html, theme)
    html = set_page(html, page)
    html = set_theme(html, theme)
    html = set_meta(html, theme, page)
    html = swap_theme_switcher(html, theme)
    return html


def main() -> None:
    if not SRC.exists():
        raise SystemExit("找不到 index.html")
    count = 0
    for theme in THEMES:
        for page in PAGES:
            path = OUT / theme / ("index.html" if page == "home" else f"{page}/index.html")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(build(theme, page), encoding="utf-8")
            count += 1
    print(f"生成 {count} 个页面到 {OUT}")


if __name__ == "__main__":
    main()
