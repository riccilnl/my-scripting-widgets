# Native Wanxiang typing regression

This is a developer-only test. The installed Scripting package is not the test
runner. Use a clean, isolated profile; never copy a user's real dictionary or
input history into this test.

## Reproducing

Use librime 1.13.1 (Debian 13), its Lua plugin, and the exact official Wanxiang
Lite v18.4.3 scheme archive. The interpreter is the genuine librime engine with
Wanxiang's bundled dictionary, Lua processors/filters, and official grammar,
not a Lua candidate substitute:

- [Wanxiang Lite archive](https://github.com/amzxyz/rime_wanxiang/releases/download/v18.4.3/rime-wanxiang-lite.zip)
  SHA256 `b4312108977121a785bac9f8407450ccc54b2cdaf61df210dcdddd53a318dff2`
- [Wanxiang LTS language model](https://github.com/amzxyz/rime-wanxiang-data/releases/download/LTS/wanxiang-lts-zh-hans.gram)
  SHA256 `f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b`

Extract the archive into a temporary scheme directory, place the model there,
copy `custom/wanxiang_lite.custom.yaml` to the scheme directory root, and insert
the same components as CorrectionRuntime under its existing `patch:`:

```yaml
  "engine/translators/@before 0": lua_translator@*typo_corrector
  "engine/filters/@before 0": lua_filter@*typo_corrector*preferred_filter
```

Copy the official `lua/` directory into a separate temporary user directory.
Install the production Lua from the asset into that user directory's
`lua/typo_corrector.lua`. Compile `wanxiang_native_probe.cc` against librime,
set `RIME_LUA_PLUGIN` to the actual plugin path, and deploy:

```sh
c++ -O2 wanxiang_native_probe.cc -lrime -ldl -o wanxiang-native-probe
export RIME_LUA_PLUGIN=/path/to/librime-lua.so
./wanxiang-native-probe /tmp/wanxiang-scheme /tmp/wanxiang-test-user deploy
python3 wanxiang_native_compare.py \
  --probe ./wanxiang-native-probe --scheme /tmp/wanxiang-scheme \
  --build /tmp/wanxiang-test-user/build \
  --before /tmp/baseline-CorrectionAsset.ts --after ../core/rime/CorrectionAsset.ts
```

The driver copies the compiled build and official Lua into two *new* profiles
and disables learning only in the experiment. It alternates the order of
native input per utterance, gets the real candidate menu and performs a real
space selection/commit. Use `--reverse` for the reverse order. CPU is measured
inside `process_key` + `get_context`; it is not UIKit display or touch latency.
No input from the user's device is read. No third-party services are involved
in the actual test.

## 0.3.94 acceptance (2026-12-29)

Baseline: release 0.3.93, source commit
`7ea16395b1b8425ff37fc018ad68b643a5091187`.

Fixed holdout: 42 exact common phrases + 30 samples of each physical error
class, selected independently of the candidate's native results. Counts below
are the true first native candidate and actual space commit, both identical
within each build. Top ten recall is measured on the actual native menu.

| Kind | Cases | First/commit before → after | Top ten recall before → after |
|---|---:|---:|---:|
| Exact pinyin | 42 | 40 → 40 | 40 → 40 |
| Adjacent key | 30 | 10 → 19 | 15 → 22 |
| Adjacent transposition | 30 | 10 → 20 | 18 → 24 |
| Missing key | 30 | 6 → 10 | 9 → 19 |
| Repeated key | 30 | 11 → 23 | 13 → 23 |

No correct prior commit became incorrect in the final comparison. All 42 exact
commits retained their previous text (two homophone ambiguities unchanged).
This is not universal accuracy: e.g. missing keys with plausible alternate raw
spellings or ambiguously decoded homophones can still fail or rank lower.

Matched native CPU samples: 2,486. P50 31.047 → 31.904 ms, P95 49.992 →
50.030 ms. Existing 1–16-character span (2,383 keys): P95 49.987 → 49.679
ms; 6–16: 52.953 → 50.425 ms. Newly supported 17–24 span (103 keys): P50
31.411 → 36.922 ms and P95 49.492 → 53.641 ms, median paired delta
3.911 ms. Long spelling support adds actual work. The comparable existing
span does not show a stable tail degradation.

An independent deterministic Lua corpus (2,809 rows; 2,265 physical errors,
502 prefixes, 42 exact phrases) was also compared against the previous
implementation. For <=16-character raw inputs the missed-key first returned
correction improved 22/446 → 102/446; adjacent 162/344 → 177/344;
transposition 188/341 → 205/341. The full 17–24 range was not previously
eligible. The optimized scoring and full-decoding versions returned equivalent
first candidate, score/priority and target rank on all 4,325 train/holdout
rows before the confidence-retention refinement. The checked-in Lua tests
add direct local-vs-full score equivalence across edit positions. That evidence
is separate from the native results above.

Remaining boundary: this is native Linux CPU and candidate/commit acceptance,
not actual iPhone keyboard feedback, pixels or user-specific adaptation.
