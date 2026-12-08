#!/usr/bin/env python3
"""Generate store index from actual published archives, never unpublished source."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile

LIMIT = 65536
ROOT = Path(__file__).resolve().parent.parent

def text(value):
    return value.strip() if isinstance(value, str) else ""

def metadata(path):
    data = path.read_bytes()
    sha = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    script_id = path.stem
    with zipfile.ZipFile(path, metadata_encoding="utf-8") as archive:
        candidates = [info for info in archive.infolist()
                      if re.fullmatch(r"(?:[^/]+/)?script\.json", info.filename)
                      and not info.filename.startswith("__MACOSX/")]
        if len(candidates) != 1 or candidates[0].file_size > LIMIT:
            raise ValueError(f"{path.name}: missing or ambiguous manifest")
        info = candidates[0]
        prefix = info.filename[:-len("script.json")]
        m = json.loads(archive.read(info))
        if not isinstance(m, dict):
            raise ValueError(f"{path.name}: invalid manifest")
        name, version = text(m.get("name")), text(m.get("version"))
        entry = text(m.get("entry")) or "index.tsx"
        if not name or not version or prefix + entry not in archive.namelist():
            raise ValueError(f"{path.name}: missing name, version or entry")
        aliases = sorted(set(filter(None, (script_id, prefix.rstrip("/"), name))))
        log = ""
        for filename in ("CHANGELOG.md", "changelog.md", "CHANGELOG.txt"):
            try:
                info = archive.getinfo(prefix + filename)
            except KeyError:
                continue
            if info.file_size <= LIMIT:
                log = archive.read(info).decode("utf-8").strip()[:12000]
                break
        titles = m.get("localizedNames") or {}
        descriptions = m.get("localizedDescriptions") or {}
        return {"id": script_id, "file": path.name, "sha": sha, "size": len(data),
                "meta": {"name": name, "title": text(titles.get("zh")) or name,
                         "description": text(descriptions.get("zh")) or text(m.get("description")),
                         "version": version, "icon": text(m.get("icon")),
                         "changelog": log or text(m.get("changelog")), "aliases": aliases}}

def build(root):
    items = [metadata(p) for p in sorted(root.glob("*.scripting"), key=lambda p: p.name) if p.is_file()]
    if not items:
        raise ValueError("No published .scripting packages")
    owners = {}
    for item in items:
        for alias in item["meta"]["aliases"]:
            previous = owners.setdefault(alias, item["id"])
            if previous != item["id"]:
                raise ValueError(f"Ambiguous script alias: {alias}: {previous}, {item['id']}")
    return {"schema": 1, "items": items}

def encode(catalog):
    return json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = args.root / "catalog.json"
    expected = encode(build(args.root))
    if args.check:
        if not output.is_file() or json.loads(output.read_text(encoding="utf-8")) != json.loads(expected):
            raise SystemExit("catalog.json stale: run python3 scripts/catalog.py")
    else:
        output.write_text(expected, encoding="utf-8")
    print(f"CATALOG_OK {len(json.loads(expected)['items'])} packages")

if __name__ == "__main__":
    main()
