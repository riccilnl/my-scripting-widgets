#!/usr/bin/env python3
"""Score real menu prefixes at unambiguous completed-syllable boundaries.

The source file contains Han text and space-separated full pinyin, one
syllable per Han character. The replay's clean or single-error spellings
are supplied independently by the TSV fixture. For a deletion with
identical adjacent letters, do not score a boundary unless every possible
deletion position agrees. No expected text is assigned to a partial
syllable. This is strict textual recall, not proof of the intended choice.
"""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path


def boundaries(text, syllables, raw):
    clean = "".join(syllables)
    if raw == clean:
        edits = [None]
        deletion = False
    elif len(raw) == len(clean):
        edits = [i for i, (a, b) in enumerate(zip(raw, clean)) if a != b]
        if len(edits) != 1:
            raise ValueError(f"not a one-substitution input: {raw}")
        deletion = False
    elif len(raw) == len(clean) - 1:
        edits = [i for i in range(len(clean)) if clean[:i] + clean[i+1:] == raw]
        if not edits:
            raise ValueError(f"not a one-deletion input: {raw}")
        deletion = True
    else:
        raise ValueError(f"unsupported spelling: {raw}")
    pos = 0
    for n, syllable in enumerate(syllables, 1):
        pos += len(syllable)
        if n < 4 or any(i is not None and i >= pos for i in edits):
            continue
        offsets = {pos - int(deletion and i is not None and i < pos) for i in edits}
        if len(offsets) == 1:
            yield offsets.pop(), text[:n], n == len(text)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", required=True, type=Path, nargs="+")
    ap.add_argument("--receipts", required=True, type=Path)
    args = ap.parse_args()
    sources = {}
    for file in args.source:
        for line in file.read_text().splitlines():
            if not line:
                continue
            text, pinyin = line.split("\t")
            syllables = pinyin.split()
            assert len(text) == len(syllables)
            sources[text] = syllables
    stats = defaultdict(Counter)
    regressions = []
    for row in json.loads(args.receipts.read_text())["receipts"]:
        raw, text, kind = (row[k] for k in ("raw", "expected", "kind"))
        before, after = [row[side + "_prefixes"] for side in ("before", "after")]
        assert len(before) == len(after) == len(raw)
        for pos, target, final in boundaries(text, sources[text], raw):
            for label in ((kind, "total") if final else (kind, "total", kind + "_interior", "total_interior")):
                counts = stats[label]
                counts["boundaries"] += 1
                for n in (1, 3):
                    a = target in before[pos - 1][:n]
                    b = target in after[pos - 1][:n]
                    counts[f"before_top{n}"] += a
                    counts[f"after_top{n}"] += b
                    counts[f"lost_top{n}"] += a and not b
                    counts[f"gained_top{n}"] += b and not a
            if target in before[pos-1][:3] and target not in after[pos-1][:3]:
                regressions.append({"kind": kind, "raw_prefix": raw[:pos], "target": target,
                                    "before": before[pos-1][:3], "after": after[pos-1][:3]})
    print(json.dumps({"comparison": stats, "lost_top3": regressions}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
