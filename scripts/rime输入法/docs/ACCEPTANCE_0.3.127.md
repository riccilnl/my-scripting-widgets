# 26-key context-aware correction (0.3.127)

Baseline: official main 3d56ffe (0.3.126); isolated Linux librime 1.16.1, real Lua and Octagram plugins, official Wanxiang Lite v18.4.3 and 383,997,996-byte LTS grammar. File digests and native test instructions are in tests/README-wanxiang-native.md. Both profiles returned distinct reference scores 4.3853 and −0.4077. No phone, personalized dictionary, cloud service or user typing history used.

## Reproduction

In the .126 menu, `jintianwunalichifana` had 今天五哪里吃饭啊 first and at space; 今天去哪里吃饭啊 was not in the first ten. Independently asking Wanxiang about the corrected spelling returned 今天去哪里吃饭啊. The raw sentence score was −37.6122 (今天 / 五 / 哪里 / 吃饭 / 啊), versus −9.7556 (今天 / 去哪里 / 吃饭 / 啊). These model scores are not calibrated event probabilities.

.127 nominates physically adjacent substitutions or an omitted character from an aligned full pinyin sentence. The small local grammar search scores the words on both sides of the edit. A strong isolated-word change also needs the native decoder to return the agreed single-character change with a clear full-sentence advantage; lower-confidence words spanning the potential edit can be offered behind the original rather than replacing it. The encoder does not contain the example or a mapping from wu to qu. No calls to an online model. The existing short-input path, learned words, unfinished spelling, and nine-key behavior are not replaced. At most two additional distinct native full-spelling queries are made by this path per eligible composition; the transfer of dictionary/model scores back into the full native candidate is verified, not assumed.

Now both the mistyped and correct spellings actually commit 今天去哪里吃饭啊 with space; the old interpretation is the second item for the mistyped spelling. 今天五点钟准时出发 still commits unaltered. The native selection API, not a menu-only assertion, also committed 今天下班回家做饭 and 老师把答案写在黑板上 after selecting their respective second candidates.

## Results

Three developer fixtures contain 100 different long sentences. Each is replayed as clean, one adjacent substitution leaving a valid syllable, and one missing letter leaving a valid syllable. The edited position and alternative are selected deterministically from interior syllables by hashing the sentence and error class, not selected for successful examples. The first two corpora were seen during development; the last 30 sentences (90 rows) were frozen before measuring the final ranking strategy and are reported separately. Includes counterexamples involving 五, 舞, 午 and 屋. Synthetic cases test point behavior, not the distribution of actual phone errors.

| Target | Count | Exact first / space | Exact top 3 | Exact top 10 |
| --- | ---: | ---: | ---: | ---: |
| Clean | 100 | 83 → 83 | 83 → 83 | 83 → 83 |
| Valid adjacent substitution | 100 | 7 → 14 | 7 → 36 | 8 → 37 |
| Valid omitted letter | 100 | 27 → 33 | 28 → 50 | 29 → 51 |
| All 200 errors | 200 | 34 → 47 | 35 → 86 | 37 → 88 |
| Last holdout's 60 errors only | 60 | 6 → 10 | 6 → 23 | 7 → 24 |

The 100 clean first choices were byte-for-byte unchanged (including pre-existing ambiguities). On the 200 *errors* combined, 114 still did not have the target in the top three. Native Linux CPU time for process_key+get_context over 7,577 keystrokes: p50 11.17 → 11.56 ms, p95 27.38 → 28.41 ms. This improves ranking, not speed. These are host replays, not iPhone touch-to-screen or user acceptance.

Historical regression: 634 input cases plus 300 segmented/whole-sentence passage replays. Historical cases first/space 521 → 522, top 3 538 → 543. Passage segments first/space 189 → 189, top 3 191 → 192. Before/after passage CER for natural noisy text remained 67/687 (90.25% character accuracy); for long noisy text 144 → 143 character edits. No claim of substantially better automatic conversion for arbitrary prose. For reproducibility, rerun tests/wanxiang_native_compare.py with --details and each tests/wanxiang_legal_context_{a,b,c}_v127.tsv; tests and this report are excluded from the released ZIP.
