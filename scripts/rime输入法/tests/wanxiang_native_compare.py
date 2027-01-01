#!/usr/bin/env python3
"""Compare two production typo assets using fresh, isolated Wanxiang sessions.

Requires librime+Lua, the official Wanxiang Lite release (including its
grammar model), and a previously deployed build in a disposable profile.
Never point this at a live keyboard; all profiles are copied into /tmp.
"""
import argparse
import json
import os
import shutil
import statistics
import sys
import subprocess
import tempfile
from collections import Counter
from pathlib import Path


def asset(path):
    text = Path(path).read_text()
    prefix = "export const TYPO_CORRECTOR_LUA = `"
    return text.split(prefix, 1)[1].rsplit("`;", 1)[0] if prefix in text else text


def summary(values):
    values = sorted(values)
    return {"samples": len(values), "p50_ms": round(statistics.median(values), 3),
            "p95_ms": round(values[max(0, int(len(values) * .95) - 1)], 3)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", required=True, type=Path)
    parser.add_argument("--scheme", required=True, type=Path)
    parser.add_argument("--build", required=True, type=Path)
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--corpus", type=Path, default=Path(__file__).with_name("wanxiang_typo_holdout.tsv"))
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--reverse", action="store_true")
    parser.add_argument("--progress", action="store_true", help="print progress to stderr during a long native run")
    parser.add_argument("--details", action="store_true",
                        help="include menus and per-key [CPU ms, wall ms] for pooled comparisons")
    parser.add_argument("--prefixes", action="store_true", help="include actual first-page candidate order after every key")
    args = parser.parse_args()
    if not os.environ.get("RIME_LUA_PLUGIN"):
        parser.error("Set RIME_LUA_PLUGIN to the actual librime-lua plugin")
    if not os.environ.get("RIME_OCTAGRAM_PLUGIN"):
        parser.error("Set RIME_OCTAGRAM_PLUGIN to the actual librime-octagram plugin")
    rows = [line.split("\t") for line in args.corpus.read_text().splitlines() if line]
    rows = rows * args.repeat
    order = ["after", "before"] if args.reverse else ["before", "after"]
    timings, counters, regressions, receipts = [], Counter(), [], []
    with tempfile.TemporaryDirectory(prefix="wanxiang-typing-ab-") as work:
        work = Path(work)
        procs, files = {}, []
        try:
            for side in order:
                user = work / side
                shutil.copytree(args.build, user / "build")
                shutil.copytree(args.scheme / "lua", user / "lua")
                (user / "lua" / "typo_corrector.lua").write_text(asset(getattr(args, side)))
                schema = user / "build" / "wanxiang_lite.schema.yaml"
                content = schema.read_text()
                assert "lua_translator@*typo_corrector" in content and "lua_filter@*typo_corrector*preferred_filter" in content
                # Deterministic A/B only: do not train either test profile
                # with previous generated sentences. Production is unchanged.
                schema.write_text(content.replace("  enable_user_dict: true\n", "  enable_user_dict: false\n"))
                err = (work / (side + ".err")).open("w+")
                files.append(err)
                procs[side] = subprocess.Popen(
                    [str(args.probe.resolve()), str(args.scheme.resolve()), str(user), "bench-prefix" if args.prefixes else "bench"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, text=True, bufsize=1
                )

            def input_raw(side, raw):
                process = procs[side]
                process.stdin.write(raw + "\n")
                process.stdin.flush()
                times, prefixes = [], []
                while True:
                    line = process.stdout.readline()
                    if not line:
                        raise RuntimeError(side + " native probe exited")
                    if line.startswith("KEY "):
                        _, wall, process_cpu, context_cpu = line.split()
                        times.append((float(process_cpu) + float(context_cpu), float(wall)))
                    elif line.startswith("PREFIX ") and args.prefixes:
                        prefixes.append(line[len("PREFIX "):].rstrip("\n").split("|"))
                    else:
                        result = line.rstrip("\n").split("\t")
                        if result[0] != raw or len(result) not in (4, 5) or len(times) != len(raw) or (args.prefixes and len(prefixes) != len(raw)):
                            raise RuntimeError("unexpected native probe receipt: " + line)
                        return times, result[3].split("|"), result[4] if len(result) == 5 else "", prefixes

            grammar_evidence = {}
            for side in order:
                input_raw(side, "nihao")  # identical initial warm-up
                lines = (work / (side + ".err")).read_text().splitlines()
                marker = next((line for line in lines if line.startswith("GRAMMAR_CONTEXT_ACTIVE ")), None)
                if not marker:
                    raise RuntimeError(side + " missing verified word-context model marker")
                grammar_evidence[side] = [float(x) for x in marker.split()[1:]]
            if grammar_evidence["before"] != grammar_evidence["after"]:
                raise RuntimeError("baseline and candidate have different grammar scores")
            for i, (pinyin, expected, kind, raw) in enumerate(rows):
                if args.progress and i % 20 == 0:
                    print(f"Native cases {i}/{len(rows)}", file=sys.stderr, flush=True)
                both = {side: input_raw(side, raw) for side in (order if i % 2 == 0 else order[::-1])}
                counters[kind, "total"] += 1
                for side in order:
                    _, menu, commit, _ = both[side]
                    counters[kind, side + "_recall"] += expected in menu
                    counters[kind, side + "_top3"] += expected in menu[:3]
                    counters[kind, side + "_first"] += bool(menu and menu[0] == expected)
                    counters[kind, side + "_commit"] += commit == expected
                if both["before"][2] == expected and both["after"][2] != expected:
                    regressions.append({"raw": raw, "kind": kind, "expected": expected, "actual": both["after"][2]})
                for pos, (a, b) in enumerate(zip(both["before"][0], both["after"][0]), 1):
                    timings.append((pos, a[0], b[0], kind))
                receipts.append({"raw": raw, "kind": kind, "expected": expected,
                                 "before_first": both["before"][1][0], "before_commit": both["before"][2],
                                 "after_first": both["after"][1][0], "after_commit": both["after"][2]})
                if args.details:
                    for side in order:
                        receipts[-1][side + "_keys_ms"] = both[side][0]
                        receipts[-1][side + "_menu"] = both[side][1]
                if args.prefixes:
                    for side in order:
                        receipts[-1][side + "_prefixes"] = both[side][3]
        finally:
            for process in procs.values():
                if process.stdin:
                    process.stdin.close()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait()
            for err in files:
                err.close()
    perf = {}
    for label, data in [("all", timings), ("existing_span", [r for r in timings if r[0] <= 16]),
                        ("new_span", [r for r in timings if r[0] > 16]),
                        ("normal_input", [r for r in timings if r[3] in ("exact", "prefix")]),
                        ("physical_errors", [r for r in timings if r[3] not in ("exact", "prefix")])]:
        if data:
            perf[label] = {"before": summary([r[1] for r in data]), "after": summary([r[2] for r in data]),
                           "paired_median_delta_ms": round(statistics.median(r[2]-r[1] for r in data), 3)}
    print(json.dumps({"comparison": {kind: {key: counters[kind, key] for key in
        ("total", "before_recall", "before_top3", "before_first", "before_commit", "after_recall", "after_top3", "after_first", "after_commit")}
        for kind in sorted(set(r[2] for r in rows))}, "regressions": regressions, "cpu": perf, "grammar_context_scores": grammar_evidence, "receipts": receipts},
        ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
