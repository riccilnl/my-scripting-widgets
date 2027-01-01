# Long-input contextual competition — 0.3.128

Baseline: released 0.3.127 source 9510d525 and published main 5d7f18b. Isolated native Linux librime 1.16.1, official Wanxiang Lite 18.4.3, real Octagram and 383,997,996-byte LTS model as in ACCEPTANCE_0.3.127.md. Distinct native grammar query results 4.3853 and −0.4077 verify activation. Test sessions used no user dictionary, phone, or personal typing history. The previous developer-only benchmark examined final output, not every intermediate native menu; the new `--prefixes` option captures each actual key's initial menu.

## Confirmed regression and mechanism

The reported phone input was `jintianwunalichifan`, not the prior example ending in `a`. The actual 0.3.127 native replays produced the same first and second menu entries and the same wrong space selection. Instrumenting native full-span candidate queries (only in a disposable diagnostic copy, no app logging) measured:

| Spelling | Sentence | Native Poet weight |
| --- | --- | ---: |
| jintianwunalichifan | 今天五哪里吃饭 | −41.0651 |
| jintianwunailichifan | 今天无奈里吃饭 | −30.5119 |
| jintianqunalichifan | 今天去哪里吃饭 | −13.2085 |

The old path nominated a missing-letter correction first, and this prevented the independent local language-context search from running at all. A suffix changed whether the first candidate was considered confident, so the same interior misspelling worked with a final `a` but not without it.

Strong isolated-character contextual nominations may now compete against an existing full native sentence of the same length. A competing exact phrase or incomparable score category retains precedence. The new nomination must agree with the native text and improve both the raw sentence and the earlier correction; the latter must be exceeded by at least six native weight units. An already queried spelling is not queried twice. The established low-confidence crossed-word suggestion still only runs in the absence of an earlier preferred correction. The local search retains its bound of two added native queries, and only one if there is an existing candidate. No example-dependent literal or final-suffix rule is in production.

Real first candidate / space commit:

| Input | 0.3.127 | candidate |
| --- | --- | --- |
| jintianwunali | 今天无奈里 | 今天去哪里 |
| jintianwunalichi | 今天去哪里吃 | 今天去哪里吃 |
| jintianwunalichifan | 今天无奈里吃饭 | 今天去哪里吃饭 |
| jintianwunalichifana | 今天去哪里吃饭啊 | 今天去哪里吃饭啊 |
| jintianqunalichifan | 今天去哪里吃饭 | 今天去哪里吃饭 |
| jintianwudianzhongzhunshichufa | 今天五点钟准时出发 | 今天五点钟准时出发 |

The corrected report's raw native alternative remains second. This is a competing-score bug fix, not an all-sentence autocorrection breakthrough.

## Native replay

* Previous 100 long sentences × clean, adjacent valid-syllable substitution, and valid omitted-letter variant. Full clean 83/100 unchanged; 200 error phrases first/space 47→48, top 3 86→87, top 10 88→89. One different independent full sentence, 大家先坐下来喝茶, was corrected from 大家先坐下拍摄茶. In one case homophone spelling remains different from the reference even though the erroneous verb was restored.
* Ten further sentences frozen before measuring, generating **all** one-interior-syllable substitutions through the existing adjacent-key map and all valid one-letter deletions: 172 adjacent + 90 omitted + 10 clean = 272 whole-input rows. Full errors first/space 40/262 unchanged, top 3 86/262 unchanged, top 10 87/262 unchanged. Clean 7/10 unchanged. In one row the first already-incorrect interpretation changed to another incorrect interpretation; this does not demonstrate general language-model improvement.
* Every key is replayed from empty composition and its native first page is recorded. For strict prefix scoring, only complete-syllable boundaries from four Han characters onward, after the physical error, are assigned an expected Chinese prefix. Ambiguous deletion-boundary alignment is excluded. Intermediate and final prefixes are measured separately. In the previous corpus 1,427 such boundaries: first 603→607, top 3 682→686 (1,127 intermediate boundaries: first 473→476, top 3 513→516). In the new corpus 1,244 boundaries: first 223→224, top 3 323→324 (972 intermediate: first 176→177, top 3 230→231). Across **2,671** boundaries, first 826→831, top 3 1005→1010, zero prior-correct losses out of first or top three. Unfinished syllables have no exact intended sentence and are never labelled correct/incorrect.
* 7,577 previous-corpus per-key Linux CPU samples: p50 10.811→10.702 ms, p95 24.424→24.212 ms. New corpus 7,055 samples: p50 10.879→10.768 ms, p95 24.950→25.919 ms. These include the diagnostic menu serialization work on both sides and are not iPhone latency. No claim of improved typing speed; no substantial measured tail regression.
* Previous and new full corpus top 1, 3 and 10 had zero prior-correct losses; 110 clean first choices all identical.

* The remaining 934 frozen historical/segmented/whole-passage replays completed separately (18,578 CPU samples): **every** before/after first native candidate and committed text is byte-identical, first 711/934, top 3 735/934, top 10 743/934. CPU p50 10.904→10.790 ms, p95 22.292→22.130 ms. No prior-correct loss at any tier. Combined with the 572 above, all 1,506 broad full-input rows have zero prior-correct first/3/10 losses. These are native CPU and candidate results, not actual iOS interaction acceptance.

## Reproducibility

The frozen source pinyin boundaries are in tests/wanxiang_legal_context_v127_sources.tsv and tests/wanxiang_context_exhaustive_v128_sources.tsv. The ten-set exhaustive corpus SHA256 is a76d24dc6848e2729ae18a9f9e78e2eb469c694f8c28a3441157baf210a3745f. Use the native driver with `--prefixes --details` and the frozen corpora, then `wanxiang_prefix_report.py --source <source.tsv> --receipts <ab.json>`. The direct reported case plus its natural shorter and longer continuations and correct controls is tests/wanxiang_context_competition_v128.tsv. All these developer fixtures are excluded from the released ZIP.
