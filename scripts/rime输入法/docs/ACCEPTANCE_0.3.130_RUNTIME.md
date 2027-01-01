# 0.3.130 — fix the actual native correction upgrade

The reported phone remained incorrect after updating to the already-published
0.3.128 and after manually redeploying Rime. Do not assume a failed download:
the old installation shows the same symptom in a real warm librime process.

## Upstream behavior (not a new engine or proprietary reload)

- [librime-lua 1e4707c, lua_gears.cc:81–86](https://github.com/hchunhui/librime-lua/blob/1e4707c3eeddfbdc199b75f548bb494c477dd155/src/lua_gears.cc#L81-L86) uses standard Lua require for star-prefixed configured modules. [modules.cc:93–105](https://github.com/hchunhui/librime-lua/blob/1e4707c3eeddfbdc199b75f548bb494c477dd155/src/modules.cc#L93-L105) shares one Lua instance across the engine's components.
- [Hamster 6fdc80b, Rime.swift:86–114](https://github.com/imfuxiao/Hamster/blob/6fdc80b2bec64dd2f15d29f60e44c78f2b27b571/Packages/RimeKit/Sources/Swift/Rime.swift#L86-L114) initializes/stops the native engine and calls finalize on shutdown. [RimeContext.swift:297–340](https://github.com/imfuxiao/Hamster/blob/6fdc80b2bec64dd2f15d29f60e44c78f2b27b571/Packages/HamsterKeyboardKit/Sources/RimeContext/RimeContext.swift#L297-L340) shuts down after deployment and synchronizes files to the extension. [Trime 09f3b72, Rime.kt:147–160](https://github.com/osfans/trime/blob/09f3b729518323a6420e52a042174a9bb16da7ac/app/src/main/java/com/osfans/trime/core/Rime.kt#L147-L160) exits the native engine, drops sessions, starts a complete deployment, waits for its outcome and restores the requested session. [Squirrel upstream discussion #1009](https://github.com/rime/squirrel/issues/1009) distinguishes full deployment from quick maintenance that may skip rebuilding based on timestamps.
- [Scripting's public Rime API](https://scriptingapp.github.io/TestFlight/guide/Rime) exposes a process-global engine, setup, deploy and per-session close; it does not advertise an engine finalize API. No unsupported FFI or attempt to kill the keyboard process is needed here.

## Verified failure and single installation path

The former installation used one unversioned filename and the same required
module name forever, even when its embedded Lua fingerprint changed.
Deployment plus successful filesystem writes were treated as successful
activation. They are not. New sessions and even complete deployment in a
live process could still require the old loaded Lua module.

The new installation uses the already existing build-time content
fingerprint as the native module identity, via the upstream standard
translator and filter configuration. Replace the existing registration
tokens in place; do not append another copy. Use full config deployment on
actual installation or configuration changes; warm launches use the existing
stamp fast path, not a full asset scan or full deployment. The two real
component initializers expose their actual module namespace as native
session properties; the success marker is written only after the selected
session confirms both identities. Unconfirmed activation leaves no
successful v3 marker. Clean up only no-longer-referenced generated files
after activation, with ownership checked against the old marker for the
legacy filename and the exact content fingerprint for versioned files; keep
user customization, other Lua files and dictionaries. The new installer
uses the same resource identity mechanism in both forward and reverse
directions. A downgrade to an unmodified pre-fix legacy installer is not
claimed to understand the migration.

The actual scoring implementation and dictionaries from 0.3.129 (which
contains the corrected 0.3.128 sentence competitor) are not changed. The
only correction Lua changes are component initialization's load receipts.
No additional candidate ranking conditions or sentence literals are added.

## Warm native old-installation replay

Developer-only Node test wanxiang_native_upgrade.cjs drives the real
librime 1.16.1 process with the actual old and new TypeScript installation
functions; FileManager and Storage are a disposable host bridge, not iOS.
Wanxiang Lite 18.4.3 and genuine 383,997,996-byte Octagram model, with
independent native context scores 4.3853 and -0.4077. The existing synthetic
user profile is retained for the entire sequence.

| Step | Native first choice and actual space commit for jintianwunalichifan |
| --- | --- |
| 0.3.127 legacy module initially loaded | 今天无奈里吃饭 |
| Actual legacy installer writes verified 0.3.128 Lua and deploys | 今天无奈里吃饭 |
| Full native deployment, same process | 今天无奈里吃饭 |
| New installer migrates both registrations and deploys | 今天去哪里吃饭 |
| Full native redeployment again | 今天去哪里吃饭 |
| Next content identity | 今天去哪里吃饭 |
| Roll back a versioned content identity | 今天去哪里吃饭 |
| Native engine finalize/reinitialize, same persisted installed data | 今天去哪里吃饭 |

The production replacement actually registers both
typo_corrector_v826463_70a2522 components, as confirmed both by compiled
schema and selected native Session properties. The native semantic probe is
created; a separate native Grammar query confirms the test fixture's model
is active. A simulated missing activation receipt cannot set the success
marker or delete the legacy file before the real successful receipt.
Correct spelling of 今天五点钟准时出发 remains unchanged. Repeated version
migration preserves a user custom YAML comment and setting as well as an
unrelated Lua file. Five installer-requested deploys (two legacy and three
actual resource migrations), plus explicit full deployments and engine
restart, finish with **one** generated module file and three verified old
generated files removed. The unchanged warm path performs two file stats,
zero file content reads and zero deployments. Native load verification uses
two Session property reads, not a per-key operation.

An initial quick-maintenance replay intermittently kept the old compiled
configuration after rapid writes. The final implementation follows the
native clients' full-config-deploy mechanism only for the slow migration
path. Two complete final full-deployment/migration runs returned the
correct output (the last also exercises restart and missing receipt).

The existing startup report now additionally shows script metadata version,
expected asset fingerprint, whether both actual native components match,
and whether the sentence probe was created (not a claim that a real
Octagram score was verified on a user's device). It stores no typed text.

## Reproduction

Build tests/wanxiang_native_upgrade.cc with a real librime+Lua+Octagram
installation. See tests/README-wanxiang-native.md for the isolated official
scheme and model setup. Pass the actual 0.3.128 CorrectionRuntime.ts source
(commit ad5dc6a366586c7dd27315f287e515846dc5c725), and exact Lua text from the
shipped CorrectionAsset.ts of 0.3.127 (9510d525) and 0.3.128 (ad5dc6a3). The
test copies a disposable official scheme and already-deployed legacy build.
Run node tests/wanxiang_native_upgrade.cjs with native probe, scheme dir,
compiled build dir, legacy installer path, old Lua and stale Lua. It prints
NATIVE_UPGRADE_PASS only after all assertions. This is actual native
same-process activation and commit verification, not iPhone interaction
acceptance. No user device was operated.
