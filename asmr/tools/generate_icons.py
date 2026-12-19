# -*- coding: utf-8 -*-
"""ZF ASMR PWA 图标生成器（离线可复现）。

用法：python asmr/tools/generate_icons.py
产物：asmr/icons/icon-192.png、icon-512.png、icon-maskable-512.png、apple-touch-icon.png
依赖：Pillow（PIL）；字体使用 Windows 自带 Consolas Bold（缺失时回退默认字体）。
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

S = 1024  # 超采样基准画布
BG_TOP = (22, 9, 15)
BG_BOTTOM = (7, 7, 11)
RED = (255, 59, 92)
RED_DEEP = (200, 30, 69)
RED_SOFT = (255, 143, 163)


def font(size, bold=True):
    for name in (("consolab.ttf" if bold else "consola.ttf"), "seguisb.ttf", "arialbd.ttf"):
        for base in (Path("C:/Windows/Fonts"), Path("/usr/share/fonts/truetype/dejavu")):
            p = base / name
            if p.exists():
                try:
                    return ImageFont.truetype(str(p), size)
                except Exception:
                    pass
    return ImageFont.load_default()


def vertical_gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", (1, h))
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        px[0, y] = tuple(int(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
    return img.resize((w, h))


def draw_content(layer):
    """在透明图层上绘制耳机 + ZF 标识（内容整体落在画布中部，四周留白）。"""
    d = ImageDraw.Draw(layer)

    # 耳机头梁：发光底层 + 主线
    glow = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.arc([236, 210, 788, 762], start=188, end=352, fill=(255, 59, 92, 190), width=64)
    glow = glow.filter(ImageFilter.GaussianBlur(26))
    layer.alpha_composite(glow)
    d.arc([236, 210, 788, 762], start=188, end=352, fill=RED, width=46)
    d.arc([252, 226, 772, 746], start=188, end=352, fill=(255, 160, 178, 140), width=8)

    # 左右耳罩
    for x0 in (176, 706):
        cup = [x0, 470, x0 + 142, 792]
        # 外发光
        g = Image.new("RGBA", layer.size, (0, 0, 0, 0))
        ImageDraw.Draw(g).rounded_rectangle(cup, radius=68, fill=(255, 59, 92, 150))
        layer.alpha_composite(g.filter(ImageFilter.GaussianBlur(24)))
        d.rounded_rectangle(cup, radius=68, fill=RED_DEEP)
        d.rounded_rectangle([x0 + 10, 480, x0 + 132, 782], radius=58, outline=(255, 255, 255, 54), width=4)
        inner = [x0 + 34, 520, x0 + 108, 742]
        d.rounded_rectangle(inner, radius=36, fill=(12, 10, 18, 255))
        d.rounded_rectangle(inner, radius=36, outline=(255, 59, 92, 190), width=5)

    # 中心标识
    f_zf = font(188, True)
    f_sub = font(50, True)
    zf = "ZF"
    bb = d.textbbox((0, 0), zf, font=f_zf)
    zx = (S - (bb[2] - bb[0])) // 2 - bb[0]
    zy = 520 - (bb[3] - bb[1]) // 2 - bb[1]

    glow_text = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow_text).text((zx, zy), zf, font=f_zf, fill=(255, 59, 92, 210))
    layer.alpha_composite(glow_text.filter(ImageFilter.GaussianBlur(18)))
    d.text((zx, zy), zf, font=f_zf, fill=(245, 245, 252, 255))

    sub = "A S M R"
    sb = d.textbbox((0, 0), sub, font=f_sub)
    sx = (S - (sb[2] - sb[0])) // 2 - sb[0]
    d.text((sx, 646), sub, font=f_sub, fill=RED_SOFT + (255,))

    # 顶部中央声波（三段弧）
    for i, r in enumerate((34, 62, 90)):
        alpha = 200 - i * 55
        d.arc([S // 2 - r, 300 - r, S // 2 + r, 300 + r], start=210, end=330,
              fill=RED_SOFT + (alpha,), width=8)


def background(size, rounded):
    bg = vertical_gradient(size, BG_TOP, BG_BOTTOM).convert("RGBA")
    # 红色辉光（右上）与紫色冷光（左下）
    glow = Image.new("RGBA", size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([540, -180, 1140, 420], fill=(255, 59, 92, 120))
    gd.ellipse([-220, 560, 380, 1160], fill=(90, 60, 255, 70))
    bg.alpha_composite(glow.filter(ImageFilter.GaussianBlur(120)))
    # 细网格
    grid = Image.new("RGBA", size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    step = 92
    for i in range(step, size[0], step):
        gd.line([(i, 0), (i, size[1])], fill=(255, 255, 255, 10), width=2)
        gd.line([(0, i), (size[0], i)], fill=(255, 255, 255, 10), width=2)
    bg.alpha_composite(grid)
    if rounded:
        mask = Image.new("L", size, 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=int(size[0] * 0.22), fill=255)
        bg.putalpha(mask)
    return bg


def compose(size, *, rounded=True, scale=0.86):
    bg = background((size, size), rounded)
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    content = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_content(content)
    cw = int(size * scale)
    content = content.resize((cw, cw), Image.LANCZOS)
    off = (size - cw) // 2
    layer.alpha_composite(content, (off, off))
    bg.alpha_composite(layer)
    return bg


def save(img, name):
    path = OUT / name
    img.save(path, "PNG", optimize=True)
    print(f"{path.name}: {img.size[0]}x{img.size[1]} ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    save(compose(192, rounded=True, scale=0.88), "icon-192.png")
    save(compose(512, rounded=True, scale=0.88), "icon-512.png")
    save(compose(512, rounded=False, scale=0.78), "icon-maskable-512.png")
    save(compose(180, rounded=False, scale=0.86).convert("RGB"), "apple-touch-icon.png")