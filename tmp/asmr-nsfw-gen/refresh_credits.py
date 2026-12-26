# -*- coding: utf-8 -*-
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(r"D:\ZFSNwebsite")
AUDIO = ROOT / "asmr" / "audio"
man = json.loads((AUDIO / "manifest.json").read_text(encoding="utf-8"))
tz = timezone(timedelta(hours=8))
now = datetime.now(tz).isoformat(timespec="seconds")

tools = man.get("tools", [])
total_files = 0
total_bytes = 0
rows = []
for t in tools:
    files = t.get("files") or []
    total_files += len(files)
    # sum actual file sizes when possible
    size = 0
    for f in files:
        p = AUDIO / f["path"]
        if p.exists():
            size += p.stat().st_size
        else:
            size += int(f.get("bytes") or 0)
    total_bytes += size
    primary = t.get("primary") or (files[0]["path"] if files else "")
    primary_size = 0
    pp = AUDIO / primary if primary else None
    if pp and pp.exists():
        primary_size = pp.stat().st_size
    else:
        primary_size = int(t.get("size_bytes") or 0)
    loop = "是" if t.get("loop") else "否"
    src = t.get("source") or "ai"
    lic = t.get("license") or "AI-generated"
    dur = t.get("duration_sec") or 0
    rows.append(
        f"| {t.get('name_zh','')} (`{t['id']}`) | {t.get('category','')} | `{primary}` | {dur} | {primary_size/1024:.1f} | {loop} | {src} | {lic} | - |"
    )

ai_count = sum(1 for t in tools if (t.get("source") or "ai") in ("ai", "procedural", "AI-generated"))
body = []
body.append("# ASMR 音频素材授权与署名清单")
body.append("")
body.append(f"_生成时间：{now}_")
body.append("")
body.append(f"- AI / 程序生成音频（筛选后入库）：{ai_count} 项")
body.append("- CC0 / CC-BY 外部素材：0 项")
body.append(f"- 素材总数：{len(tools)} 项，文件数：{total_files}，总大小：{total_bytes/1024:.0f} KB")
body.append("")
body.append("## 外部素材署名（CC0 / CC-BY）")
body.append("")
body.append("无（全部素材为 AI 文生音频或程序合成筛选入库）。")
body.append("")
body.append("## 工具与 AI 生成记录")
body.append("")
body.append("| 工具 | 分类 | 主文件 | 时长(s) | 大小(KB) | 循环 | 来源 | 许可 | 候选数 |")
body.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
body.extend(rows)
body.append("")
body.append("## 内容说明")
body.append("")
body.append("- NSFW 分类素材仅为亲密暗示氛围声（耳语、呼吸、吹气、轻吻、心跳、床单摩擦、轻叹、轻吟、轻喘、贴耳轻蹭、衣料摩挲、低哼、颈侧轻吻），不含任何露骨色情内容与可辨对白。")
body.append("- 第一次工具扩充新增 9 个 AI 素材（tactile 触发音 6：气泡纸 / 翻书 / 梳头 / 头皮 / 玻璃敲击 / 木质敲击；water→bottle 冰饮 3：冰块 / 气泡水 / 吸管）。")
body.append("- 第二次工具扩充新增 6 个 AI 素材（tactile 触发音 4：撕纸 / 金属勺轻碰 / 键盘打字 / 理发推子；water→bottle 饮品 2：倒茶 / 咖啡机）。")
body.append("- 第三次素材新增：为非色情触发类工具新生产 6 组 AI 音频并入库至 `hair/` 与 `trigger/`。")
body.append("- 第四次素材新增：为非露骨耳语类工具新增 6 组 AI 音频，统一归入 `whisper/`。")
body.append("- 第五次素材新增（本次）：程序合成 7 组亲密暗示向 NSFW 氛围声（`nsfw_sigh` / `nsfw_moan` / `nsfw_gasp` / `nsfw_nuzzle` / `nsfw_fabric` / `nsfw_hum` / `nsfw_neck_kiss`），双耳近场、无可辨语音，由 `tools/dev/generate-asmr-nsfw-extra.py` 生成。")
body.append("")
(AUDIO / "CREDITS.md").write_text("\n".join(body), encoding="utf-8")
print("CREDITS refreshed", len(tools), "tools")
