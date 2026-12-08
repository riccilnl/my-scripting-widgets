import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("catalog", Path(__file__).with_name("catalog.py"))
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)

def package(root, filename, folder, name, version="1.0.0", entry="index.tsx"):
    path = root / (filename + ".scripting")
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
        prefix = folder + "/" if folder else ""
        z.writestr(prefix + "script.json", json.dumps({"name": name, "version": version, "entry": entry, "description": "desc"}))
        z.writestr(prefix + "index.tsx", "export {}")
    return path

class CatalogTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_archive_truth_and_aliases(self):
        p = package(self.root, "IP检测", "IP", "IP检测")
        (self.root / "scripts" / "IP检测").mkdir(parents=True)
        (self.root / "scripts" / "IP检测" / "script.json").write_text('{"version":"99.0.0"}')
        item = catalog.build(self.root)["items"][0]
        self.assertEqual(item["id"], "IP检测")
        self.assertEqual(item["meta"]["aliases"], ["IP", "IP检测"])
        self.assertEqual(item["meta"]["version"], "1.0.0")
        self.assertEqual(item["size"], p.stat().st_size)
        self.assertEqual(len(item["sha"]), 40)

    def test_new_and_removed_package(self):
        p = package(self.root, "A", "A", "A")
        package(self.root, "B", "B", "B")
        self.assertEqual(len(catalog.build(self.root)["items"]), 2)
        p.unlink()
        self.assertEqual([x["id"] for x in catalog.build(self.root)["items"]], ["B"])

    def test_version_and_hash_change(self):
        package(self.root, "A", "A", "A")
        before = catalog.build(self.root)["items"][0]
        package(self.root, "A", "A", "A", "2.0.0")
        after = catalog.build(self.root)["items"][0]
        self.assertNotEqual(before["sha"], after["sha"])
        self.assertEqual(after["meta"]["version"], "2.0.0")

    def test_legacy_package_root(self):
        package(self.root, "A", "", "A")
        self.assertEqual(catalog.build(self.root)["items"][0]["meta"]["aliases"], ["A"])

    def test_legacy_unflagged_utf8_name(self):
        p = package(self.root, "财联社", "财联社", "财联社电报")
        data = bytearray(p.read_bytes())
        for signature, offset in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
            start = 0
            while True:
                i = data.find(signature, start)
                if i < 0:
                    break
                data[i + offset + 1] &= ~8
                start = i + 4
        p.write_bytes(data)
        self.assertEqual(catalog.build(self.root)["items"][0]["meta"]["aliases"], ["财联社", "财联社电报"])

    def test_invalid_entry(self):
        package(self.root, "A", "A", "A", entry="missing.tsx")
        with self.assertRaises(ValueError):
            catalog.build(self.root)

    def test_alias_collision(self):
        package(self.root, "A", "A", "Shared")
        package(self.root, "B", "B", "Shared")
        with self.assertRaises(ValueError):
            catalog.build(self.root)

    def test_source_only_not_listed(self):
        package(self.root, "A", "A", "A")
        (self.root / "scripts" / "B").mkdir(parents=True)
        (self.root / "scripts" / "B" / "script.json").write_text("{}")
        self.assertEqual([x["id"] for x in catalog.build(self.root)["items"]], ["A"])

if __name__ == "__main__":
    unittest.main()
