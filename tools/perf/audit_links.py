# -*- coding: utf-8 -*-
"""
全站死链审计（一次性脚本，可重复运行）。

扫描干净（git 已跟踪且无未提交改动）文件中的本地 href / src / url() 引用，
检查目标文件是否存在；忽略：
  · #、http(s)://、//、data:、mailto:、tel:、javascript:、blob:、about:
  · 模板变量（${...}、{{...}}、<%...%>）
  · JS/JSON 中引擎相对的裸 `assets/...` 字符串与无扩展名的目录引用

分区处理：
  · 站点自有干净文件：死引用可在同媒体组内找到兄弟文件时自动改指；
    找不到只写进报告，不臆造目标。
  · 第三方打包应用（gamehub/ fizzdoc/ fnf/ pvz/ lyric/ cyberpunk-newtab/ records/）：
    只记录，不修改。
  · 脏 / 禁改 / 未跟踪目录：只记录，不修改。
  · assets/works/ 下图片不改名、不改引用（D1 可能按文件名引用）。

用法：
  python tools/perf/audit_links.py            # 审计并写报告 tools/perf/audit-report.md
  python tools/perf/audit_links.py --dry-run  # 不写报告、不改文件
"""
import argparse
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REPORT_PATH = os.path.join(ROOT, "tools", "perf", "audit-report.md")

SCAN_EXTS = {".html", ".css", ".js", ".mjs", ".cjs", ".json"}

# 排除前缀（相对站点根，带尾斜杠）
EXCLUDE_PREFIX = (
    ".git/", ".wrangler/", "__pycache__/", ".commandcode/",
    ".asset-backups/", ".optimization-backup-", ".tmp-", ".qoder-input-images/",
    "tools/dev/", "tools/preview-live/", "tools/block-mockup/",
    "admin/ffmpeg/", "tests/",
)

# 路径中包含这些段即排除（任意层级的 node_modules 等）
EXCLUDE_SEGMENTS = ("node_modules",)

# 禁改/脏目录：问题只入报告，绝不修改
DIRTY_PREFIX = (
    "ai/", "board/", "minecraft/", "minesweeper/", "typing/", "voice/", "src/",
    "local-ai/", "rhythm/", "resonance/", "ulb/", "docs/", "asmr/",
    "assets/works/",
)

# 第三方打包应用：内部打包产物，只记录不修改
THIRD_PARTY_PREFIX = (
    "gamehub/", "fizzdoc/", "fnf/", "pvz/", "lyric/",
    "cyberpunk-newtab/", "records/",
)

# 各第三方应用部署根（根路径 `/xxx` 在该应用内的解析基准）
APP_ROOTS = {
    "gamehub/": "gamehub",
}

HTML_ATTR = re.compile(
    r'(?:href|src|poster|data-src|data-href|data-poster)\s*=\s*["\']([^"\']+)["\']', re.I)
SRCSET = re.compile(r'srcset\s*=\s*["\']([^"\']+)["\']', re.I)
CSS_URL = re.compile(r'url\(\s*["\']?([^"\')]+)["\']?\s*\)')
PATH_STR = re.compile(r'["\']([^"\']+)["\']')

IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif", ".svg")
AUDIO_EXT = (".mp3", ".ogg", ".wav", ".m4a", ".flac")
VIDEO_EXT = (".mp4", ".webm", ".mov")
FONT_EXT = (".ttf", ".otf", ".woff", ".woff2")
FILE_EXT = IMG_EXT + AUDIO_EXT + VIDEO_EXT + FONT_EXT + (".ico", ".json", ".js", ".css")

MEDIA_GROUPS = {
    "image": IMG_EXT,
    "audio": AUDIO_EXT,
    "video": VIDEO_EXT,
    "font": FONT_EXT,
}

EXTERNAL_PREFIX = ("http://", "https://", "//", "data:", "mailto:", "tel:",
                   "javascript:", "blob:", "about:", "ftp:")

# 去掉 data: URI（含其内部嵌套的 url(#...)），避免内层片段被误当成本地引用
DATA_URI_RE = re.compile(r'url\(\s*["\']?data:[^"\')\s]+["\']?\s*\)', re.I)


def git_sets():
    tracked = set()
    out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True,
                          text=True).stdout
    for line in out.splitlines():
        p = line.strip().strip('"')
        if p:
            tracked.add(p.replace(os.sep, "/"))

    dirty, untracked = set(), set()
    out = subprocess.run(["git", "status", "--porcelain"], cwd=ROOT,
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        if not line.strip():
            continue
        if line.startswith("??"):
            p = line[3:].strip().strip('"')
            untracked.add(p.replace(os.sep, "/"))
            continue
        p = line[3:].strip()
        if " -> " in p:
            p = p.split(" -> ", 1)[1]
        p = p.strip('"').replace(os.sep, "/")
        dirty.add(p)
    return tracked, dirty, untracked


def match_prefix(rel, prefixes):
    return any(rel.startswith(p) for p in prefixes)


def skip_ref(ref):
    r = ref.strip()
    if not r or r.startswith("#") or r.startswith("%23"):
        return True
    if r.startswith(EXTERNAL_PREFIX):
        return True
    if "${" in r or "{{" in r or "<%" in r:
        return True
    return False


def app_root(rel):
    for prefix, root in APP_ROOTS.items():
        if rel.startswith(prefix):
            return root
    return ""


def resolve(ref, file_rel):
    r = ref.split("#", 1)[0].split("?", 1)[0].strip()
    if r.startswith("/"):
        base = app_root(file_rel)
        return (base + "/" + r.lstrip("/")) if base else r.lstrip("/")
    base = os.path.dirname(file_rel)
    return os.path.normpath(os.path.join(base, r)).replace(os.sep, "/")


def existing(rel):
    return os.path.exists(os.path.join(ROOT, rel))


def media_group(ext):
    for g, exts in MEDIA_GROUPS.items():
        if ext in exts:
            return g
    return None


def find_sibling(rel):
    """同目录找同媒体组的兄弟文件；返回相对路径，找不到返回 None。"""
    d = os.path.dirname(rel)
    stem = os.path.splitext(os.path.basename(rel))[0]
    ext = os.path.splitext(rel)[1].lower()
    group = media_group(ext)
    abs_dir = os.path.join(ROOT, d)
    if not os.path.isdir(abs_dir):
        return None
    for f in sorted(os.listdir(abs_dir)):
        if os.path.splitext(f)[0] != stem:
            continue
        f_ext = os.path.splitext(f)[1].lower()
        if group is None:
            if f_ext in FILE_EXT:
                return os.path.join(d, f).replace(os.sep, "/")
        elif f_ext in MEDIA_GROUPS[group]:
            return os.path.join(d, f).replace(os.sep, "/")
    return None


def extract_refs(text, ext, allow_js_strings=True):
    refs = []
    if ext in (".html", ".htm"):
        for m in HTML_ATTR.finditer(text):
            refs.append(m.group(1))
        for m in SRCSET.finditer(text):
            for part in m.group(1).split(","):
                refs.append(part.strip().split()[0])
    elif ext == ".css":
        cleaned = DATA_URI_RE.sub("", text)
        for m in CSS_URL.finditer(cleaned):
            refs.append(m.group(1))
    elif allow_js_strings:
        for m in PATH_STR.finditer(text):
            ref = m.group(1)
            # JS/JSON：只收根路径或相对路径、带已知文件扩展名的引用
            if not (ref.startswith("/") or ref.startswith("./") or ref.startswith("../")):
                continue
            if os.path.splitext(ref)[1].lower() not in FILE_EXT:
                continue
            refs.append(ref)
    return refs


def main():
    ap = argparse.ArgumentParser(description="死链审计")
    ap.add_argument("--dry-run", action="store_true", help="不写报告文件")
    args = ap.parse_args()

    tracked, dirty, untracked = git_sets()
    site_broken = []     # 站点自有干净文件
    third_broken = []   # 第三方打包应用
    dirty_broken = []   # 脏/禁改/未跟踪
    scanned = 0

    for dirpath, dirnames, filenames in os.walk(ROOT):
        rel_dir = os.path.relpath(dirpath, ROOT).replace(os.sep, "/")
        if rel_dir == ".":
            rel_dir = ""
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in SCAN_EXTS:
                continue
            rel = (os.path.join(rel_dir, fn) if rel_dir else fn).replace(os.sep, "/")
            if match_prefix(rel, EXCLUDE_PREFIX):
                continue
            if any(seg in rel.split("/") for seg in EXCLUDE_SEGMENTS):
                continue
            scanned += 1

            in_dirty_zone = match_prefix(rel, DIRTY_PREFIX) or rel in dirty or rel in untracked
            in_third = match_prefix(rel, THIRD_PARTY_PREFIX)

            try:
                with open(os.path.join(ROOT, rel), "r", encoding="utf-8") as fh:
                    text = fh.read()
            except (UnicodeDecodeError, OSError):
                continue

            for idx, line in enumerate(text.splitlines(), start=1):
                for ref in extract_refs(line, ext, allow_js_strings=not in_third):
                    if skip_ref(ref):
                        continue
                    resolved = resolve(ref, rel)
                    if not resolved or existing(resolved):
                        continue
                    item = {"file": rel, "line": idx, "ref": ref,
                            "resolved": resolved}
                    if in_dirty_zone:
                        zone = "禁改/脏目录" if match_prefix(rel, DIRTY_PREFIX) else (
                            "未跟踪" if rel in untracked else "工作区改动")
                        item["zone"] = zone
                        dirty_broken.append(item)
                    elif in_third:
                        third_broken.append(item)
                    else:
                        sibling = find_sibling(resolved)
                        item["sibling"] = sibling
                        item["action"] = "可改指兄弟文件" if sibling else "需人工确认"
                        site_broken.append(item)

    # 站点自有干净文件：能自动改指同媒体组兄弟文件的直接改
    fixed = []
    if not args.dry_run:
        by_file = {}
        for b in site_broken:
            if b["sibling"]:
                by_file.setdefault(b["file"], []).append(b)
        for rel, items in by_file.items():
            abs_path = os.path.join(ROOT, rel)
            with open(abs_path, "r", encoding="utf-8") as fh:
                text = fh.read()
            for b in items:
                old_rel = b["resolved"]
                new_rel = b["sibling"]
                # 用文件里实际写的引用串替换，保持相对/绝对形式
                old_ref = b["ref"]
                new_ref = new_rel if old_ref.startswith("/") else os.path.join(
                    os.path.dirname(old_ref), os.path.basename(new_rel)).replace(os.sep, "/")
                text = text.replace(old_ref, new_ref)
                fixed.append(b)
            with open(abs_path, "w", encoding="utf-8") as fh:
                fh.write(text)

    # ── 报告 ──────────────────────────────────────────────────
    lines = []
    lines.append("# 死链审计报告")
    lines.append("")
    lines.append(f"- 扫描文件数：{scanned}")
    lines.append(f"- 站点自有干净文件死引用：{len(site_broken)}（自动修复 {len(fixed)}，待人工 {len(site_broken)-len(fixed)}）")
    lines.append(f"- 第三方打包应用死引用：{len(third_broken)}（未修改）")
    lines.append(f"- 脏/禁改/未跟踪目录死引用：{len(dirty_broken)}（未修改）")
    lines.append("")

    lines.append("## 站点自有干净文件中的死引用")
    if site_broken:
        lines.append("")
        lines.append("| 文件 | 行 | 引用 | 解析目标 | 处理 |")
        lines.append("| --- | --- | --- | --- | --- |")
        for b in site_broken:
            lines.append(f"| `{b['file']}` | {b['line']} | `{b['ref']}` | `{b['resolved']}` | {b['action']} |")
    else:
        lines.append("")
        lines.append("无。")

    lines.append("")
    lines.append("## 第三方打包应用（未修改，仅记录）")
    if third_broken:
        lines.append("")
        lines.append("| 文件 | 行 | 引用 | 解析目标 |")
        lines.append("| --- | --- | --- | --- |")
        for b in third_broken:
            lines.append(f"| `{b['file']}` | {b['line']} | `{b['ref']}` | `{b['resolved']}` |")
    else:
        lines.append("")
        lines.append("无。")

    lines.append("")
    lines.append("## 脏 / 禁改 / 未跟踪目录（未修改，仅记录）")
    if dirty_broken:
        lines.append("")
        lines.append("| 区域 | 文件 | 行 | 引用 | 解析目标 |")
        lines.append("| --- | --- | --- | --- | --- |")
        for b in dirty_broken:
            lines.append(f"| {b['zone']} | `{b['file']}` | {b['line']} | `{b['ref']}` | `{b['resolved']}` |")
    else:
        lines.append("")
        lines.append("无。")

    lines.append("")
    lines.append("## 备注")
    lines.append("- `assets/works/` 下图片未改名、未改引用（D1 数据可能按文件名引用）。")
    lines.append("- 已忽略外链、data:、锚点、模板变量，以及 JS/JSON 中引擎相对的裸资源目录串。")
    report = "\n".join(lines) + "\n"

    if args.dry_run:
        print(report)
    else:
        with open(REPORT_PATH, "w", encoding="utf-8") as fh:
            fh.write(report)
        print(f"报告已写入：{REPORT_PATH}")
        print(f"站点自有死引用 {len(site_broken)}（修复 {len(fixed)}），第三方 {len(third_broken)}，脏区 {len(dirty_broken)}。")


if __name__ == "__main__":
    main()
