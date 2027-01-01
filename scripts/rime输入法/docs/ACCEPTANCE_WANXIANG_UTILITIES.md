# Wanxiang native utilities — 0.3.132

## Implementation boundary

The native Rime composition and commit are distinct objects, as in Hamster's
non-embedded composition, Trime's `InlinePreedit` modes, and Squirrel's native
commit path. Native composition prompts are not document text. Ordinary
pinyin remains inline (only terminal display warnings stay in the keyboard).
An explicitly invoked utility uses a temporary native `Rime.Session` with the
same schema and original input retained in its existing session. The temporary
session reuses the normal controller, native candidate store and paging; there
is no independent calculator or JavaScript result/text matcher.

Wanxiang's existing `calculator` segment tag and genuine candidate type
identify its native calculator candidates. Its successful branches in
`super_calculator.lua` (3044–3045, 3142–3146, 3180–3186 in Lite18.4.3) always
emit the original result followed by the exact equation containing it. The
native filter keeps these pairs, including textual/boolean results, while
excluding mixed English/table candidates, unpaired help/errors and Lua nil.
Explicit date/time utilities additionally retain only the native `shijian` candidate type, preserving all upstream formats without filtering ordinary pinyin.
The expression is never evaluated again. This extends the installed native
filter using the content-versioned module registration introduced in 0.3.130.
Return cancels a tool rather than invoking native `commit_raw_input`; only
explicit candidate selection/confirm transfers its native commit. Native
`=` remains an expression key rather than a guessed selection command.

## Native acceptance and limits

Pin official Wanxiang Lite18.4.3 (`b4312108977121a785bac9f8407450ccc54b2cdaf61df210dcdddd53a318dff2`),
LTS Octagram grammar (`f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b`),
Linux librime1.16.1 with its Lua and Octagram plugins. Use isolated user
profiles; never provide a live keyboard data directory. Prepare the fixture
with `scheme/` (the official unpacked release plus model), `after/` (fresh
user profile, official Lua copied and production content-versioned translator
and filter registered as in CorrectionRuntime), and the native harness:

```sh
c++ -std=c++17 -O2 tests/wanxiang_utility_live.cc -lrime -ldl -o "$FIXTURE/live-multi"
# Set RIME_LUA_PLUGIN and RIME_OCTAGRAM_PLUGIN to actual native plugin paths.
"$FIXTURE/live-multi" "$FIXTURE/scheme" "$FIXTURE/after" deploy
node tests/wanxiang_utility_replay.cjs "$FIXTURE"
```

The `replay` test uses real native sessions in the same process and runs the
actual JavaScript root dispatch, RimeEngine, InputController, native candidate
store, continuous paging, mapped A/X gestures and KeyView backspace-repeat
callback. The host is a documented marked-text/selection contract double, not
an iPhone. It asserts that all 15 temporary sessions are released, ordinary
`nihao` is preserved through opening/cancelling/selecting, native results are
inserted exactly once, invalid calculator input and `=` do not insert text,
reverse paging reaches 45 candidates with stable indices, native date formats
remain usable, and held Delete cannot cross from a tool into the document or
parked composition. The observed run exercised 167 native mutations. This
cannot prove the installed phone's bridge, runtime or UIKit behavior.

The native before/after calculator menu, real commit, and date fixture used
asset `828435:93a40c2a`. The previous 0.3.131 filter `826463:70a2522` offered
`VGA`/`V怪客` on Vg; the current filter yields the native result and equation
only. Explicit `orc` retains all 12 native date/lunar formats, without the
93 ordinary completion/word candidates.

The actual versioned installer was also exercised inside one already-running
native process: old profile and old module first, then actual
`prepareCorrectionRuntime`, one native full deployment, live property
confirmation, and another unchanged warm preparation. The new module
identity was verified by the real session. One deployment; zero warm
deployments; exactly one managed Lua file retained; the pre-existing custom
entry survived. To repeat, make disposable `hot-shared/` and `hot-user/`
from the pinned source and the deployed prior release profile; put the prior
versioned custom registration in `hot-shared/wanxiang_lite.custom.yaml`
(as in CorrectionRuntime), preserve a `# preserve old custom` comment and
remove the duplicate user-side custom. Then run
`node tests/wanxiang_utility_upgrade.cjs "$FIXTURE"`.
