# Native Wanxiang typing regression

This is a developer-only test. The installed Scripting package is not the test
runner. Use a clean, isolated profile; never copy a user's real dictionary or
input history into this test.

## Reproducing

Use librime 1.13.1 (Debian 13), its Lua and independently packaged Octagram plugins, and the exact official Wanxiang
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
# Install or locally extract librime-dev, libboost-dev, libgoogle-glog-dev,
# librime-plugin-lua and librime-plugin-octagram in an isolated build environment.
c++ -O2 wanxiang_native_probe.cc -lrime -ldl -o wanxiang-native-probe
export RIME_LUA_PLUGIN=/path/to/librime-lua.so
export RIME_OCTAGRAM_PLUGIN=/path/to/librime-octagram.so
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

## Historical native results (Octagram was not active)

During 0.3.96 verification, direct sentence-weight decomposition established
that the Debian native fixture for 0.3.94 and 0.3.95 had loaded the Lua plugin
and the official dictionary and `.gram` file, but **had not loaded the separate
Octagram plugin**. Native `Poet` fell back to a fixed `log(1e-8)` penalty per
word, so prior native candidate and space-commit results below are valid
for the no-Grammar runtime, not a proof that the 384 MB relationship model
was active. This is corrected in the probe: it explicitly loads Octagram and
requires distinct real `Grammar::Query` scores for two word contexts before
accepting benchmark results. The 0.3.96 results use that verified model.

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

## 0.3.95 acceptance (2026-12-29)

Baseline: official 0.3.94 source `31a9ed812a9cc4c684ffad1966a568279e788a61`.
Official Wanxiang Lite v18.4.3, real grammar and librime 1.13.1 + Lua plugin.
The semantic probe uses the schema's native translator with a separate
read-only namespace, no user dictionary or contextual suggestions, and never
changes input or commits to the live session. The real grammar can resolve
homophones and rerank physical one-edit hypotheses; in ambiguous cases the
previous heuristic stays available. Exact and learned native words are not
preempted by the sentence filter. Strong existing spellings are retained.

Two new nonoverlapping corpora: `wanxiang_typo_holdout_v095.tsv` (192 rows)
and `wanxiang_typo_holdout_v095_final.tsv` (120 rows). Both were evaluated
against 0.3.94, with general preservation/latency refinements after early
runs; the final counts are regression replays, not an untouched blind test.
The final candidate's actual native menu first and space commit agreed for
the target in all counted successful cases. Combined:

| Kind | Cases | First/commit before → after | Top ten recall before → after |
|---|---:|---:|---:|
| Adjacent key | 56 | 17 → 37 | 24 → 46 |
| Adjacent transposition | 56 | 24 → 47 | 35 → 50 |
| Missing key | 56 | 14 → 30 | 20 → 40 |
| Repeated key | 56 | 22 → 45 | 25 → 48 |
| All physical errors | 224 | 77 → 159 | 104 → 184 |
| Exact pinyin | 68 | 63 → 63 | 63 → 63 |
| Ordinary shorter inputs/prefix controls | 20 | 20 → 20 | 20 → 20 |

First sample: 39/128 → 92/128 first/commit; second: 38/96 → 67/96.
Zero old correct target commits became incorrect, and all 68 exact inputs
retained their old committed text, including the five existing ambiguous
homophones. Neither corpus overlaps the other by raw spelling or phrase
pinyin. The second set was compared in alternating native session order;
the first set's final candidate was replayed against the earlier same-version
baseline receipt. The combined 71.0% first-choice rate is not an estimate of
all real user typing. Long ambiguous phrases and missing keys remain weaker.

Matched reverse-order native CPU samples on the second 120-case corpus:
2,070 keys, P50 31.941 → 33.494 ms; P95 48.422 → 51.557 ms, paired median
+1.449 ms. Existing 1–16-character span, 1,826 keys: P95 47.710 → 50.104
ms, paired median +1.377 ms; 17–24-character span, 244 keys: P95 49.979 →
62.944 ms, paired median +2.512 ms. This is an actual extra cost of the
semantic work, not an end-to-end speedup. The final revision restricts the
extra weak-sentence search and already-confident native queries.

Separate keyboard feedback-path changes: a known first highlighted candidate
no longer asks the native horizontal ScrollView to recenter on every change
(iOS 18+; 20 sequential changes: 20 → 1 requests in the isolated event replay).
User-scroll phases, viewport changes, empty menus and nonzero highlights
invalidate the optimization; iOS 17 keeps the previous behavior. The native
traits hook now runs in a no-layout observer, and only changed projected host
kind or return-key type updates the keyboard root. Five hundred same-value
notifications → zero root setter requests in the projection fixture; actual
numeric/ascii/normal and Return changes retained. These are operation counts,
not measured on-screen latency; no device installation or iPhone timing was
performed. 104 Node tests and 8 catalog tests passed in the isolated build.

## 0.3.96: feedback and mode-read optimization, unchanged correction

The production correction asset is byte-identical to 0.3.95. This release
changes the native feedback request to one synchronous selection tick, and
reuses the native `ascii_mode` observation until the next native session
mutation. As before, every physical key-down may request one pulse; the
non-physical gesture repeat suppression remains 48 ms, not a delay. In the
bridge fixture 20 consecutive mode observations use 1 native read, and 20
native mutations with before/after mode observations need 21 reads instead
of 40; candidate, current-page selection, composition commit/clear, option
toggle, private key and schema changes invalidate the observation.

The now-verified Octagram fixture reports different actual model scores for
`以后会有` → `机会` / `几乎` (4.3853 vs -0.4077). Three research prototypes
were tested, but **not released**. A larger semantic model search improved
old 56 missing-key cases from 21 to 38 while adding substantial native CPU
work. A cache-only experiment preserved all 7,328 isolated Lua prefix
outputs and reduced isolated Lua P95 3.690→3.238 ms, but the complete native
engine benchmark (2,270 paired keys, real Octagram model) measured P50
38.836→45.328 ms and P95 70.990→96.315 ms; therefore that algorithm/cache
variant was not merged. This release does not claim greater correction
accuracy or any of those experimental engine changes. A separate
syllable-prism word-graph experiment is being evaluated for future omission
correction; the main native input and deployed correction remain unchanged.

Developer-only `wanxiang_prefix_bench.lua` can reproduce the isolated Lua
comparison using extracted CorrectionAsset Lua, a TSV case corpus, and a
path for output. The native probe requires the true Octagram module and
context marker. This release's input-mode bridge and feedback operations
were regression tested, not timed on a physical iPhone; the API does not
expose measured hardware pulse duration.

## 0.3.97: overlapping touch completeness

No change to the released correction asset or dictionary. A regression test
reproduced a second distinct touch-down on the same letter being ignored while
the first finger still owned its native surface. Letters and nine-key digits
that already emit on touch-down now settle the older accepted press without
undoing it or generating a second character. Normal non-speculative function
keys remain single-owner. A real cancellation can undo only the latest
speculative action; a newer queued input seals the old owner. Rollback and
gesture replacement are an atomic FIFO transaction, including asynchronous
clipboard operations. Expiry for a missing end settles the already-accepted
letter without deleting it; obsolete expiry callbacks cannot release a newer
touch.

An integration replay of actual KeyView callback bodies, production native
adapter, resolver, touch-intent machine and action queue sent 400 overlapping
and alternating letter presses: all 400 text outputs and 400 feedback requests
were preserved, and a subsequent isolated swipe replaced its own letter once.
The host insertion and native touch sources in this replay are substitutes,
not a physical iPhone measurement. The previous production keyboard has two
deterministically reproduced lost-input paths; the user’s individual physical
touch misses were not reconstructed in this environment.

The optional input report now distinguishes delivered vs accepted/ignored/
superseded presses (superseded is a subset of accepted), dispatched character
commands, native haptic requests/normal API returns, and host text/marked/delete
requests. Reports include the engine version and previous completed diagnostic
checkpoint cost; no actual typed key, touch identifiers or candidate content
are stored. A normal native API return is not proof of a physical pulse, and
receivedAt minus timestamp is not screen latency. The first completed checkpoint
remains reliable and synchronous after measured input, subsequent saves remain
throttled; measured checkpoint overhead is included in the next saved report.

Official upstream librime 1.17.0 introduced multiple sentence candidates;
Scripting's public Rime guide only demonstrates a version example of 1.16.1.
The actual installed engine version is needed before assuming newer native
capabilities. No external native library loading or cross-thread Rime call was
introduced.

## 0.3.98: honor the selected schema's contextual suggestions

Re-audited the actual 0.3.97 package source (`389d56d24ad637a92141e8904981e3903086abfa`,
correction asset Git blob `05b1433fd57872025b3fdc4d17bae1e9705c0716`, byte-identical
to 0.3.95). Within the current typed sentence the private native translator
uses the named native grammar. But it used to unconditionally disable
`contextual_suggestions`, even if the selected main schema enabled the
existing setting. Official Wanxiang Lite v18.4.3 defaults that option off.
The private correction translator now inherits the main setting (absent or
false stays false); the main config, user dictionary, physical edit search,
score thresholds, candidate limits and keyboard feedback are unchanged.

Native verification was freshly rebuilt with the same official archive and
383,997,996-byte grammar (SHA256 values above). The independent Octagram
marker remains `4.3853 -0.4077`. In an isolated actual native session, first
typed and space-committed `以后会有`, then queried the identical private
translator for `jihui` with the main contextual setting enabled. Before: probe
setting false, native candidate `机会`, weight -6.3998057668406. After: probe
setting true, same candidate weight -2.0145057668405. The exact change of
+4.3853 is the native word-context score, not a simulated frequency rule.
A different actual commit `我正在路上` and query `liudianqichuang` produced
`六点起床` weight -12.671287757655 → -13.340587757655, also confirming the
context is not merely a universal bonus.

Default-off native comparison: all 20 menus, preedits and actual space
commits identical. With contextual suggestions enabled, 16 deliberately
difficult omission cases with real preceding commits remained 0/16 target
first/commit in both builds; 16 exact controls (one initially misspelled
fixture corrected and separately rerun) were 15/16 in both. One lower-ranked
menu candidate changed; all first/commit texts and previous correct cases
were preserved. Isolated 479-key native CPU comparison (including identical
initial exact fixture misspelling) P50 26.951 → 27.933 ms, P95 37.160 →
36.344 ms; not evidence of hardware latency or statistically better speed.
This fixes an option inconsistency, not the overall omission recall.

The remaining bottleneck is upstream of native scoring: the 30k-word
frequency/edit decoder can accept a plausible but wrong segmentation and
return no hypothesis. For example the released Lua `liudianqichang` decoded
`流电器常` with score -25.096, triggering the early exit, and no `六点起床`
was available in the real menu. `geioyidianshijian` had zero local hypotheses
and actually committed `给哦一点时间`; `hebeiresui` offered only `河北的虽`
from the local correction generator. The active grammar does not invent
missing hypotheses. A joint correction/word lattice with several competing
sentence paths and a whole-input edit budget remains the structural solution;
not shipped here. Actual mobile engine and grammar activation are not
verified by these Linux tests.

### 0.3.99: no complete raw spelling, existing native alternatives

A second issue was reproduced using the active, genuine Octagram model:
when the full raw spelling has no native translation, the existing branch
can discard the best native sentence ranking and keep the local frequency
decoder's first word sequence. For `yihouhuiyoujihi`, the generated code for
`以后会有机会` was already present and its native complete sentence weight
(-17.37918) beat `以后会有机制` (-19.55355), but the first choice was still
`以后会有机质`.

Only when the raw spelling is not fully segmentable, the native raw
translation is absent, and the existing first correction has no preferred
signal, compare already-produced full-sentence alternatives of equal
character length using native path weight and the physical-key penalty.
The native sentence's entry weights establish that its residual differs from
the missing-model fallback. If the component is absent or unreadable, keep
the old ranking. There are no additional native queries, no newly generated
spelling hypotheses, and no new preferred signal that may pass a real native
phrase. A regression fixture covers the actual failure, fallback, and query
count; this fixture is not native accuracy evidence.

All 432 cases across the three existing native holdouts were replayed with
the original and corrected production Lua using the same verified official
model, deterministic isolated sessions (user dictionary disabled), and real
first candidate plus space commit:
- 313/432 to 315/432 first and committed; 347/432 recall unchanged.
- Omission 30/80 to 32/80. Adjacent 44/80, swap 70/80, repeated 63/80
  unchanged. Exact 86/92 and incomplete prefix 20/20 unchanged, including all
  candidate menus and preedits.
- No existing target-correct commit regressed. Three omission cases changed
  menu: two became correct (also `zaigiwoyidian` => `再给我一点`), one
  changed from one incorrect choice to another.
- Paired independent execution order on a deterministic stratified 63-case
  subset (1,008 native per-key process/context CPU timings per side): P50
  26.289 to 25.235 ms, P95 36.970 to 35.788 ms. Normal input P95 33.342 to
  33.804 ms; physical error P95 37.650 to 36.003 ms. Median paired delta
  -0.650 ms; this run does not establish a mobile speed improvement.
  Both models produced the identical verified context score marker.

This is a bounded correction of an existing native-scoring bypass, not
improved hypothesis recall or a replacement for a joint edit-aware word
lattice. Actual mobile engine activation, typing feel and accuracy remain
separate from this isolated native evidence.


## 0.3.100: use word context during spelling generation

Baseline: 0.3.99 on main `c3438456a5812b73c0b88dda5bcd7136fb2c1cbc`.
This is a new spelling generator, not a second rerank of the 0.3.99 shortlist.
The 26-key translator traverses a minimized automaton of the existing dictionary
with a one-missing-key budget across the full current composition. Its beam
keeps both the spelling and the recent Han characters, and reads local
Octagram collocations *when extending the path*. It asks the active native
translator to render the resulting spelling. No previously committed text is
harvested, and no additional model, service or network access is required.

The local model reader follows the official
[librime-octagram](https://github.com/lotem/librime-octagram) GramDb,
GramEncoding and Octagram implementations, using a bounded 256 × 4 KiB page
cache, not a second 384 MB copy. If the selected model isn't available in a
supported format, the previous spelling path remains in place. A competing
lower-quality missing-key interpretation does not outrank a stronger existing
native edit; for already fully spelled sentences the affected dictionary
entries, not just the popularity of the other whole sentence, must support a
rewrite. True native words and user words still take priority.

The 30,000 dictionary rows and their content digest are unchanged.
`python3 tests/build_spelling_graph.py` (from the Rime project) regenerates
the finite-state encoding in memory and independently enumerates all 29,998
spellings of up to 18 keys that it supports. Its 35,638 transitions encode
into 142,552 ASCII bytes. The remaining two long words remain available in the
original dictionary. Keeping dictionary rows packed and decoding only
individual recent hits avoids retaining tables for every word in a queried
prefix bucket.

### Real engine and space commit

Same verified native setup above: official Wanxiang Lite v18.4.3 and official
383,997,996-byte grammar, real librime 1.13.1, Lua and Octagram. Both model
markers returned `4.3853` and `-0.4077`. No device or personal user data.
Input is fed one key at a time and followed by an actual space key, not
direct string substitution or scoring of a hand-constructed candidate list.

| Corpus | Omissions: first and actual commit | Correct spellings: first / commit |
|---|---:|---:|
| Existing v095 + v095_final + v096 | 32/80 → 47/80 | 86/92 → 86/92 |
| 40 additional daily phrases, fixed before prototype evaluation | 15/40 → 21/40 | 37/40 → 37/40 |
| 40 further disjoint phrases, frozen before final lexical guard | 14/40 → 20/40 | 34/40 → 34/40 |

Across 592 cases, first/commit 415 → 442 and top-ten recall 459 → 482.
Of 160 missing-key cases, 61 → 88 were selected correctly. None of the
previously correct commits became incorrect. All 172 exact-spelling and
20 unfinished-prefix **commit strings** stayed byte-for-byte unchanged.
Adjacent, swap and repeat first/commit were unchanged at 44/80, 70/80 and
63/80. Some previously incorrect answers changed to other incorrect answers.
These two new corpora are synthetic: distinct phrases, one reproducibly omitted
letter per phrase. The first additional set was also used during evaluation;
the final edit-type arbitration fix came from a regression in the legacy set.

The same local letters in different contexts are not rewritten mechanically:
`liudianqichang` now commits 六点起床, while `zhegeqichanghenqiang` still
commits 这个气场很强. `geioyidianshijian` now commits 给我一点时间.
`hebeiresui` still commits 喝杯热随 instead of 喝杯热水. The compact model of
word paths and a single missing key do not solve every ambiguous spelling.

Run the native compare script above with the concatenation of v095,
v095_final, v096, `wanxiang_typo_holdout_context_v100.tsv` and
`wanxiang_typo_holdout_context_blind_v100.tsv`. For the main run rows were
split round-robin across four independent pairs; two pairs used reversed
process order. Pooled per-key CPU (`process_key + get_context`, 10,164
matched keys): P50 52.680 → 13.415 ms, P95 100.704 → 34.709 ms. Machine
contention, warmed caches and session length affect those absolute values.
A separate serial reverse-order run, ten cases per error/control type selected
by SHA-256 order, covered 944 matched keypresses:
P50 26.436 → 10.902 ms, P95
38.193 → 27.624 ms. This is native
Linux CPU, **not** iPhone touch delivery, physical haptics or first visible
text latency. No iPhone was operated or updated.

## 0.3.101: word connections and competing physical edits

Baseline: GitHub main `92b9a1b31cdbf53413b253e7614c92d80bed5046` (0.3.100).
The dictionary, beam width, maximum input length, official model and keyboard
bridge are unchanged. The runtime contains no test sentences or special
pinyin mappings. It now asks the native translator to resolve close spellings
inside the existing three-path beam. It also compares already decoded physical
repairs when Rime expands a malformed syllable as a sequence of initials.
The existing lexical check can reject a rare but contextually appropriate
repair. The additional check subtracts the native entry weights and requires
a substantial gain in both sentence and connection scores, with a weak
original connection and either a nonnegative result or a word join. A
duplicate vowel is removable only under a separate, conservative sentence
check. Real words, learned words and unfinished prefixes retain their guards.

For long strings the direct dictionary search stops enumerating unrelated
letters after an impossible prefix. The incremental graph skips unreachable
spans and only looks up exact words once all paths at a position have spent
their edit. Reuse native translations from the current key and retain fewer
decoded entries in the Lua caches. The grammar file page limit is unchanged.

### What was missing in 0.3.100

See `wanxiang_omission_misses_v100.tsv` for all 72 failed space selections.
The additional `rank` probe mode reads raw pinyin, a tab and the target. It
types each key and iterates the actual menu until the target is found or the
iterator ends, always collecting the first ten if available. The two extra
columns before the commit are one-based target rank (0 means absent) and
entries examined. The TSV marks absent commits as `<no-commit>`. For example, with the same isolated, learning-disabled
0.3.100 user profile as above:

```sh
tail -n +2 wanxiang_omission_misses_v100.tsv | cut -f1,2 |
  ./wanxiang-native-probe "$scheme" "$profile" rank
```

The menu and space commit were checked against a separate uninstrumented
replay. For absent targets, a developer-only diagnostic pass inspected the
0.3.100 final word graph even when production would skip it, and queried the
native translator for each surviving spelling. This is a counterfactual
check. A spelling in the graph does not mean that text reached the menu.

| Diagnostic | Cases | Corrected by 0.3.101 |
|---|---:|---:|
| lower-ranked, target in menu at ranks 2/3/4/5 (6/9/2/2 cases) | 19 | 12 |
| beam-match, target absent but the retained spelling could produce it | 26 | 9 |
| other-text, target spelling produced different text | 9 | 0 |
| missing-spelling, target spelling absent from the final beam | 17 | 0 |
| length-limit, input longer than the 24-key limit | 1 | 0 |

The 19 ranked cases and 53 absent cases are mutually exclusive. For example
`wobawenjianfagini` moved 我把文件发给你 from third to first. For
`hebeiresui` the native dictionary could produce 喝杯热水 but the spelling
gap prevented it from entering the old menu. Both now commit the target.
The old ambiguity 我明天会去 / 我明天回去 remains.

### Paired native acceptance

Debian 13 x86-64, librime 1.13.1, Lua and Octagram, verified Wanxiang Lite
v18.4.3 and LTS digests above. All native sessions gave the same two grammar
scores, 4.3853 and -0.4077. The five existing sets are concatenated in the
order listed in 0.3.100. New validation uses `wanxiang_typo_holdout_v101.tsv`
(SHA-256 `41275fcf1ca2e632afdcecf3e59804dd4749b7e70eb3169b3cc1885e5843cf2b`).
It contains 60 new sentences, each with clean spelling, omission, adjacent
key, swap and repeated key, with no sentence, pinyin or raw input shared
with the 592 cases. The candidate was frozen before testing the new rows.
For each error, use the first four SHA-256 bytes of `kind:pinyin` as an
unsigned big-endian integer modulo the number of valid positions. A swap
requires unequal adjacent letters. The same rule with `key:pinyin` selects
an adjacent key in the existing ADJ string.

Each set ran as four independent A/B pairs. Zero-based row i went to pair
i modulo four. Odd pairs started in reverse order and all pairs alternated
order after every row. Each side used an isolated profile, learning off,
identical warmup, key-by-key replay and a real space key. The optional
`--details` flag of `wanxiang_native_compare.py` provides the first ten
menu entries and per-key [CPU ms, elapsed ms] for pooling across processes.

First place and space commit agreed on target success for every row.

| Input | Existing cases, first and commit | New cases, first and commit |
|---|---:|---:|
| All | 442 → 482 / 592 | 201 → 228 / 300 |
| Omission | 88 → 109 / 160 | 28 → 35 / 60 |
| Adjacent | 44 → 59 / 80 | 30 → 40 / 60 |
| Swap | 70 → 71 / 80 | 43 → 49 / 60 |
| Repeat | 63 → 66 / 80 | 45 → 49 / 60 |
| Exact | 157 → 157 / 172 | 55 → 55 / 60 |
| Prefix controls | 20 → 20 / 20 | No prefix cases |
| Target anywhere in top ten, all inputs | 482 → 495 / 592 | 223 → 236 / 300 |

Existing cases gained 40 correct commits and lost none. New cases gained
28 and lost one. The omission `tamenhimeilai` changed from 他们还没来
to 他们是没来. No further tuning used the new set. Some other wrong outputs
changed to different wrong outputs.

All 232 exact and 20 prefix controls retained their old top-ten menus and
space commits. A third key-by-key pass removed only the script's two
translator/filter registrations. Of the 213 exact spellings that unassisted
Wanxiang got right, both versions overrode one incorrectly (你想喝热的吗
became 你想喝的的吗). No new false correction was observed. Both versions
preserved all 20 correct prefix results.

| Corpus | Matched keys | CPU P50 / P95 ms, before → after | Elapsed P50 / P95 ms, before → after |
|---|---:|---:|---:|
| Existing | 10,164 | 68.510 / 116.469 → 54.183 / 92.473 | 77.369 / 158.149 → 60.699 / 125.039 |
| New | 4,895 | 63.826 / 110.812 → 50.628 / 87.660 | 69.284 / 131.606 → 55.238 / 105.208 |

Per-key CPU P50 and P95 decreased in every individual pair and in each
error class in both sets. A separate single-pair run used reverse starting
order and the first ten rows of each old category in SHA-256 order (hash
the entire UTF-8 TSV line including LF). All 60 pairs reproduced the same
commits. For 959 matched keys, CPU P50 / P95 in ms went from 32.105 /
66.727 to 25.936 / 50.874.

Timings cover process_key plus get_context on the Linux test host. The key
counts exclude warmup, menu inspection and the final space press. Scheduling,
host load, session lifetime and model cache state affect absolute times.
The rates describe these synthetic input sets. No iPhone, personal dictionary
or mobile UI timings were involved.

## 0.3.102: retain the native first choice when a repair invents a word-boundary echo

Unmodified 0.3.101 with the actual Wanxiang Lite v18.4.3 dictionary and LTS Octagram model
reproduced the known false promotion. For `nixiangheredema`, space committed
“你想喝的的吗” instead of native “你想喝热的吗”. Both are scored by the native engine:
the proposed path (你想喝 | 的 | 的吗) actually had a **better** aggregate
weight (-27.998 vs -34.503). Raising the generic contextual score is not a fix.

When an otherwise valid full sentence's same-length physical correction replaces one
character by a copy of its neighbour *across an actual native word boundary*, keep
the original first choice and leave the alternative selectable. Unchanged repeats,
within-word reduplications and missing native segmentation are not grounds to inhibit
promotion. The existing candidate query supplies the word boundaries; no second
query, no word blacklist and no per-phrase production exceptions.

Paired real librime 1.13.1 / Lua / Octagram replays, with separate profiles, learning
disabled, alternating order, one key at a time and actual space commits.
Both model probes returned 4.3853 and -0.4077. This is not iOS end-to-end timing.

| Fixed corpus | Size | 0.3.101 → 0.3.102 correct space commits |
|---|---:|---:|
| Original five sets | 592 | 482 → 483 |
| v101 independent set | 300 | 228 → 228 |
| Fresh v102 controls (15 exact including ordinary repeats, 8 physical errors, fixed before replay) | 23 | 18 → 18 |

No old correct commit became incorrect. The target is the only new correct result;
one already wrong input (`woaohebeikafei`) changed between two wrong answers and is
not counted as progress. First-10 recall was unchanged at 495/592, 236/300 and
18/23. Physical omission, transposition, adjacent and repeated-key counts on the
existing corpora were unchanged. The 15,059 paired native CPU samples across the
892 existing cases had P50/P95 12.079/29.513 → 12.192/30.095 ms (shared host).
The release does not claim faster key delivery or universal correctness.

A separate A/B test disabled the correction translator/promoter while retaining the
same native scheme and model. Of 232 exact inputs, plain Wanxiang committed 213
expected target strings. 0.3.102 preserved all 213. This removes the one known
false promotion in this corpus; the other 19 are not new corrections or regressions.

### 0.3.104: native clause protection, real space commits

Compared against 0.3.103 with official Wanxiang Lite v18.4.3, the same LTS
Octagram model loaded, and per-key native replay followed by space. In the
44-row audit (`wanxiang_audit_v103.tsv`), exact first/space rose from 17/22
to 18/22; short omissions stayed 7/12 and long omissions 2/10. The previous
false promotion of “这既然是要记住” over “这件事要记住” is gone. Rejecting
every correction that splits a word was tested but rejected: it broke real
omission corrections. The new rule only withholds automatic promotion when
an insertion fragments an intact native word and needs extra segmentation;
it does not delete the alternative from the menu.

All 915 previous space commits stayed byte-identical (729/915 correct). On
39 separate held-out cases, exact 12/13, omissions 7/13, transpositions 12/13
were unchanged. Native CPU P50/P95 across 15,495 paired keys was
12.804/31.924 → 12.693/31.990 ms (Linux, not on-screen iPhone timing). On the
44 audit cases the same native model with correction disabled took
6.143/11.956 ms versus 14.778/34.992 ms enabled. The 24-letter full-string
bound was left unchanged: long omissions remain a limitation. A second
known overcorrection (“银行卡放…” → “银行开放…”) remains; the broader
veto that prevented it also broke “马上就到了” on a previously passing
omission, so that variant was not shipped.

### Long-form physical-input regression (0.3.105)

The three fixed passages in `wanxiang_longform_v105.json` have 687 Han characters in 30 sentences, 120 ordinary commit chunks, and 45 deterministically injected physical typos. The third passage was kept independent of development. `wanxiang_longform_v105.tsv` contains the same data as the four-column native runner input. Compare the production asset with the prior release using the command above and add `--corpus wanxiang_longform_v105.tsv --details`. Pass that JSON to `python3 wanxiang_longform_report.py <receipt.json>` to score actual first-space commits, not top-ten recall. Character accuracy is one minus sentence-level Levenshtein edits divided by expected characters; supplied punctuation is excluded. Distinguish a partial Space with remaining composition from an incorrect committed character. Natural chunking and full uninterrupted sentences are separate cases, as are clean and mistyped input. Native process CPU must not be reported as iOS touch-to-display delay.

## 0.3.133: exact English learning regression

Use an isolated, freshly deployed 26-key Lite profile with the production
versioned correction/English translator registered by CorrectionRuntime.
Retain the vendor English filter/processor; the compiled translator list must
contain **one** English table-translator wrapper, not an extra translator with
another writable user dictionary.

With the unchanged v18.4.3 asset and actual 384 MB Octagram model, run:

```sh
./wanxiang-native-probe /tmp/wanxiang-scheme /tmp/wanxiang-clean english-learning
./wanxiang-native-probe /tmp/wanxiang-scheme /tmp/wanxiang-clean english-learning-verify
```

The first run uses actual absolute candidate selection and gets real native
commit text. It learns the ordinary English rows into the native en.userdb,
destroys/recreates the Session after each selection, and verifies the same
word takes the first candidate. The second run is a separate process using
that **same temporary** learning database. Both verify actual context model
scores, component identity, display case, and the prior Chinese correction.
On the fixed official asset, MCP (mcp) moves 32 → 1, GPT (gpt) 24 → 1 and
python 2 → 1; the existing GitHub and iPhone first candidates are preserved.
Mcp/MCP, Gpt/GPT, nihao, and jintianwunalichifan remain valid first choices.

To test pre-upgrade history, learn MCP/GPT three times each with .132 on a
blank disposable profile, then deploy .133 using the actual existing
customization and unchanged en.userdb. Both become first candidates before
any new selection. A subsequent real selection increments each original
uppercase record from 3 to 4 exactly once. No database migration, case-alias
writes, dictionary replacement, or change to fresh/unselected words is used.

Additional real acceptance on the same isolated engine:

- Exact same-code choices remain adaptive: ai → AI originally rank 154,
  one deliberate AI selection raises it to rank 1; three subsequent deliberate
  selections of 爱 return 爱 to rank 1 and AI to rank 2. Unlearned English
  candidates are never globally promoted.
- GPT's full expansion, Generative Pre-trained Transformer, moves rank 25 →
  1 after explicit selection without adding a separate database or alias.
- Frozen untrained comparison: 592 Chinese/correction cases plus 44 mixed
  Chinese-English cases, 10,675 typed keys per side. The script's previous
  and candidate production configurations were independently deployed.
  Learning was disabled only for this deterministic benchmark. Model context
  scores verified 4.3853 and -0.4077 on both sides. All 636 preedits, top-ten
  menus (including order), first choices and real space commits were identical.
  Per-key engine CPU P50/P95 11.256/22.766 → 11.252/22.485 ms; no material
  timing regression in this fixture. This is not real iPhone display latency.
- The native separate-session calculator/reverse/date/Unicode utility suite
  passed 30 select/cancel cases while retaining ordinary nihao composition.
