# 0.3.119 candidate: bounded directional reserve
This is the acceptance record for the isolated change, not an installation
or iPhone acceptance receipt. The code does not change the primary candidate
ranking, direct touch/haptic handling, existing QWERTY/9-key gesture maps,
clipboard, omission/transposition costs, or language model.

## Evaluation baseline and source
Official 0.3.117 correction asset, GitHub main 100f07e69285c5c1d354618856c01fa3527b5cd9.
Real librime 1.16.1 + Wanxiang Lite v18.4.3 + official Octagram
model SHA256 f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b.
The native test asserted context sensitivity via Grammar::Query (4.3853/-0.4077).
The directional prior uses Google TSI public data only. The [source notice](../third-party/google-tsi-prior-notice.txt)
and the generated training counts identify its limited provenance. No phone
touch samples or real personal dictionary were used.

## Acceptance
76 previous isolated words and 4 cut-off candidate cases were considered
diagnostic, not used for the independent benchmark. The independent benchmark
selected 240 Chinese word/pronunciation pairs from CC-CEDICT
(https://cc-cedict.org/wiki/start, CC BY-SA 4.0; downloaded snapshot SHA256
89f3e9b658f7ebc0bca9b8ffe62d6f0f4258d39a7cd7040ac186b8a44bde1fb4)
and THU Open Chinese Lexicon (https://github.com/thunlp/THUOCL, a30ce79d895d01ab5132a5c74c29703ff7efb4cc),
using fixed seed 10481 and independent frequency bands. 使用了清华大学开放中文词库。
Synthetic adjacent substitutions were sampled from TSI participants 09–16
only, conditioned on supported miss-keys; this is a stress test, not the
real-world natural typo-rate. Independent clean, omission and mixed inputs
were compared as well. Totals:

| Group | N | A top1 | P top1 | A top10 | P top10 |
|---|---:|---:|---:|---:|---:|
| clean | 240 | 198 | 198 | 238 | 238 |
| substitution | 240 | 94 | 94 | 168 | 170 |
| omission | 80 | 22 | 22 | 39 | 39 |
| mixed | 44 | 34 | 34 | 34 | 34 |

No original correct first-choice regressed. The native space commit agreed
with the measured first choice. The recovered independent cases included
two words absent from the former top ten. The explicit cut-off cases
ganean/eandian/muanhe/muanfeng all regain 干完/晚点/暖和/暖风 at rank 6,
without changing their previous first candidates. An unweighted single
reserve had the same aggregate scores. English directional weights have
not demonstrated an independent first-choice benefit; all-path weighting
was rejected because it regressed one omission case.

CPU process (not iPhone touch-to-display latency), P50/P95 ms:
clean A 7.746/14.395 vs P 7.759/14.678;
substitution A 8.439/16.843 vs P 8.443/16.081.
On a targeted 15-input, 12-round warm replay, last key P50/P95 was
7.723/13.229 vs 7.857/14.753 ms; four focal cases 7.997/13.801 vs
8.146/16.338 ms. This is a measured limited tail-cost tradeoff, not zero
cost or a speedup claim. The reserve keeps the current native candidate
stream and issues at most one additional lazy word/phrase query, reusing
the same translation's earlier query if available.

No phone operation or phone acceptance is claimed. Full test data,
pair-by-pair results, CPU receipts and license materials are available in
the accompanying development evidence archive.

## Demand-driven query instrumentation
In a separate non-timing profile, 604 cases / 5281 key inputs produced 112 actual reserve queries and 0 cached results. This counter was not included in the measured candidate. Approximately 2.12 extra queries per 100 input keys; not a per-key redundant query.

## Isolated source validation
Full LuaJIT, runtime, clipboard and nine-key contract tests: 136/136 before provenance test; subsequent specific correction/fixture tests 6/6. The actual original source/patches are not changed outside the isolated copy. UI and final version integration can be verified separately.
