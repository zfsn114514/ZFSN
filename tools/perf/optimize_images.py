# -*- coding: utf-8 -*-
"""
静态图片 WebP 优化（可重复运行，无新增依赖）。

策略：
  · 源 jpg 保留不删，另存同名 .webp 兄弟文件；
  · 只更新已审计为「干净」（git 无未提交改动）的引用文件；脏文件只在报告中列出；
  · 每张图输出压缩前后字节对比；--dry-run 只演练、不写盘；
  · assets/works/ 不在扫描范围（D1 数据可能按文件名引用）。

用法：
  python tools/perf/optimize_images.py --dry-run   # 演练
  python tools/perf/optimize_images.py             # 实际转换并更新干净引用
"""
import argparse
import io
import json
import os
import re
import subprocess
import sys

try:
    from PIL import Image
except ImportError:
    print("需要 Pillow（Python 3.13 环境已装 Pillow 13）")
    sys.exit(1)

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

WEBP_QUALITY = 82

# 审计过的转换组。
# source_dir: 图片所在目录（相对站点根）
# files: None 表示目录下全部 .jpg；列表表示只转指定文件名
# json_refs: 待同步的 JSON 文件（list_key 下每个对象的 cover_key 字段）
# text_refs: 待同步的干净 CSS/文本文件（只替换同名 basename）
GROUPS = [
    {
        "name": "xbox-covers",
        "source_dir": "assets/xbox",
        "files": None,
        "max_width": 720,
        "json_refs": [
            {"file": "xbox_games.json", "list_key": "games", "cover_key": "cover"},
        ],
        "text_refs": [],
    },
    {
        "name": "elden-reference",
        "source_dir": "assets/branding",
        "files": ["elden-bg-reference.jpg"],
        "max_width": 1280,
        "json_refs": [],
        "text_refs": [
            "assets/css/eldenring.css",
            "assets/css/eldenring.c08ce286.css",
        ],
    },
]


def git_clean(rel):
    """文件已跟踪且 git 无未提交改动；未跟踪/已改动均视为不干净。"""
    out = subprocess.run(
        ["git", "status", "--porcelain", "--", rel],
        cwd=ROOT, capture_output=True, text=True,
    ).stdout.strip()
    return out == ""


def convert_image(src, dst, max_width, dry_run):
    """转 WebP，返回 (原始字节, 新字节, 状态)。新字节为 None 表示未写盘。
    WebP 不小于原图时丢弃产物，保留 jpg 引用。"""
    size0 = os.path.getsize(src)
    if dry_run:
        return size0, None, "dry-run"
    im = Image.open(src)
    if im.mode not in ("RGB", "RGBA", "L", "LA"):
        im = im.convert("RGB")
    if im.width > max_width:
        h = round(im.height * max_width / im.width)
        im = im.resize((max_width, h), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=WEBP_QUALITY, method=6)
    data = buf.getvalue()
    if len(data) >= size0:
        if os.path.exists(dst):
            os.remove(dst)
        return size0, None, "webp 未更小，保留 jpg"
    with open(dst, "wb") as fh:
        fh.write(data)
    return size0, len(data), "converted"


def collect_sources(group):
    d = os.path.join(ROOT, group["source_dir"])
    if group["files"] is not None:
        return [os.path.join(d, f) for f in group["files"]]
    return [
        os.path.join(d, f) for f in sorted(os.listdir(d))
        if f.lower().endswith((".jpg", ".jpeg"))
    ]


def update_json_refs(group, stem_to_webp, dry_run, report):
    for ref in group["json_refs"]:
        rel = ref["file"]
        path = os.path.join(ROOT, rel)
        if not os.path.exists(path):
            report.append(("missing-json", rel, "", ""))
            continue
        if not git_clean(rel):
            report.append(("dirty-json", rel, "", ""))
            continue
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        changed = 0
        for item in data.get(ref["list_key"], []):
            cover = item.get(ref["cover_key"], "")
            if not cover:
                continue
            base = os.path.basename(cover)
            stem = os.path.splitext(base)[0]
            if stem in stem_to_webp:
                new = cover[: -len(base)] + stem_to_webp[stem]
                item[ref["cover_key"]] = new
                changed += 1
        if changed and not dry_run:
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(data, fh, ensure_ascii=False, indent=2)
                fh.write("\n")
        report.append(("json-ref", rel, f"{changed} 条封面路径", ""))


def update_text_refs(group, stem_to_webp, dry_run, report):
    for rel in group["text_refs"]:
        path = os.path.join(ROOT, rel)
        if not os.path.exists(path):
            report.append(("missing-text", rel, "", ""))
            continue
        if not git_clean(rel):
            report.append(("dirty-text", rel, "", ""))
            continue
        with open(path, "r", encoding="utf-8") as fh:
            text = fh.read()
        orig = text
        for stem, webp_name in stem_to_webp.items():
            # 只改 url(...) 里的 basename，不动注释/文档串；保留原有相对前缀
            pattern = re.compile(
                r'(url\(\s*["\']?)([^"\')]*?/)' + re.escape(stem + ".jpg") + r'(["\']?\s*\))'
            )
            text = pattern.sub(lambda m: m.group(1) + m.group(2) + webp_name + m.group(3), text)
        if text != orig and not dry_run:
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)
        report.append(("text-ref", rel, "引用已更新" if text != orig else "无匹配", ""))


def main():
    ap = argparse.ArgumentParser(description="静态图片 WebP 优化")
    ap.add_argument("--dry-run", action="store_true", help="只演练，不写盘")
    args = ap.parse_args()

    rows = []
    report = []

    for group in GROUPS:
        sources = collect_sources(group)
        stem_to_webp = {}
        for src in sources:
            base = os.path.basename(src)
            stem = os.path.splitext(base)[0]
            webp_name = stem + ".webp"
            dst = os.path.join(os.path.dirname(src), webp_name)
            size0, size1, status = convert_image(src, dst, group["max_width"], args.dry_run)
            if size1 is not None and size1 < size0:
                stem_to_webp[stem] = webp_name
            elif size1 is not None:
                status = "webp 未更小，保留 jpg"
            rows.append({
                "group": group["name"],
                "file": os.path.relpath(src, ROOT).replace(os.sep, "/"),
                "orig": size0,
                "webp": size1,
                "status": status,
            })
        update_json_refs(group, stem_to_webp, args.dry_run, report)
        update_text_refs(group, stem_to_webp, args.dry_run, report)

    # ── 输出 ──────────────────────────────────────────────────
    print("== 图片压缩对比 ==")
    total0 = total1 = 0
    for r in rows:
        w = f"{r['webp']:,} B" if r["webp"] is not None else "未生成"
        if r["webp"]:
            total0 += r["orig"]
            total1 += r["webp"]
            saved = r["orig"] - r["webp"]
            pct = saved / r["orig"] * 100
            print(f"  [{r['group']}] {r['file']}\n    {r['orig']:,} B -> {w}（-{saved:,} B，{pct:.1f}%）  {r['status']}")
        else:
            print(f"  [{r['group']}] {r['file']}  原始 {r['orig']:,} B  {r['status']}")
    if total1:
        print(f"  合计：{total0:,} B -> {total1:,} B（-{total0-total1:,} B，{(total0-total1)/total0*100:.1f}%）")

    print("\n== 引用文件处理 ==")
    for kind, rel, note, _ in report:
        print(f"  [{kind}] {rel}  {note}")

    if args.dry_run:
        print("\n(dry-run) 未写入任何文件。")


if __name__ == "__main__":
    main()
