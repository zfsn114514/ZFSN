import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(r"D:\ZFSNwebsite")
man_path = ROOT / "asmr" / "audio" / "manifest.json"
extra = json.loads((ROOT / "tmp" / "asmr-nsfw-gen" / "nsfw_extra_manifest_tools.json").read_text(encoding="utf-8"))
man = json.loads(man_path.read_text(encoding="utf-8"))
existing = {t["id"]: i for i, t in enumerate(man.get("tools", []))}
added = []
for t in extra:
    if t["id"] in existing:
        man["tools"][existing[t["id"]]] = t
    else:
        man["tools"].append(t)
        added.append(t["id"])
nsfw_ids = list(man.get("categories", {}).get("nsfw", []))
for t in extra:
    if t["id"] not in nsfw_ids:
        nsfw_ids.append(t["id"])
man.setdefault("categories", {})["nsfw"] = nsfw_ids
tz = timezone(timedelta(hours=8))
man["generatedAt"] = datetime.now(tz).isoformat(timespec="seconds")
man_path.write_text(json.dumps(man, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("added", added)
print("nsfw cats", man["categories"]["nsfw"])
print("total tools", len(man["tools"]))
