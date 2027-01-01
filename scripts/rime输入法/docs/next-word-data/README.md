# Wanxiang Lite post-commit fallback (0.3.110)

Scope: 26-key Wanxiang Lite; not T9, not ASCII and not general sentence generation. The
stock model still controls composition and native results. Only an empty native menu
after a real commit in post-prediction mode is eligible. The longest matching suffix
(up to six Han characters) provides at most five offline *next words*. There are no
network requests, text telemetry or writes to Rime's personal prediction database.

In official Wanxiang v18.4.3, lua/wanxiang/user_predict.lua:273–289 reads S; (stock/manual)
and A; (personal) entries. On commit it marks a request; lines 443–459 create a zero-width
prediction segment only if the lookup returned suggestions. A previously tested
training-then-replay sequence is not proof of ordinary fresh-install coverage.

## Build and attribution

The accompanying generate.py is a development-only, stdlib Python program. To use
the same data, supply files source-sent, source-seg and source-t2s with the individual
hashes in stats.json and run python3 generate.py /path/to/that/directory. With no
snapshot it downloads from the official sources (Tatoeba's rolling export can change).
The f2k5 configuration is used. Output PostCommitData.ts should be byte-compared
before replacing core/rime/PostCommitData.ts. The keyboard only loads the other
words from the matching one of 128 shards, once per shard.

Tatoeba Mandarin sentence export: credits/license in the shipped
../../third-party/next-word-notice.txt; attribution.tsv.gz maps each retained
training source sentence ID to its credited contributor. The runtime contains only
derived word-pair rankings, not the sentences, contributor names as input history, or the corpus.

## Evidence and limitations

Chinese runs were segmented with fixed Jieba word frequencies after single-character
OpenCC simplification. The split hashes normalized deduplicated sentences before counting.
80,000 training and 8,856 held-out sentences. For 47,410 true adjacent tokens at
known word boundaries the *word-head* coverage was 43,519 (91.79%); actual next word
in top five 12,646 (26.67%), top one 6,315 (13.32%). These are held-out corpus
scores, not iPhone acceptance, per-user conversational accuracy or the accuracy of
arbitrary longest-suffix lookups. Repeated topics and near-paraphrases may occur.

The automated runtime replay extracts the production publish, select and expand
functions and uses live keyboard state/store and the real offline table. With no personal
history and no native candidates, committing 今天天气 produces 很/不错/比/真/太.
Selecting 不错 inserts it exactly once; an obsolete tap is ignored. A normal next key
continues composition and space remains literal at idle. A populated native menu wins;
disabled and host-ASCII suppress fallback. This test uses a simulated host and engine
snapshot. It is not an on-device Scripting acceptance of a particular user's install.
