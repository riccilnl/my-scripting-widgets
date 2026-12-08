# ScriptingPlus 1.5.9

ScriptingPlus is a low-frequency project control plane for Scripting on iPhone. It is not a remote IDE.

## Normal workflow

1. Use `@github push_preview` to publish the current phone project to its GitHub folder.
2. Develop, search, refactor, test, and package in the container.
3. ZIP the project contents at the archive root.
4. Call `scripting_compressed_replace_preview` with `path="@project"`.
5. Review the project-level added / modified / deleted summary.
6. Apply with `scripting_change_apply`.
7. Validate on the iPhone and do real-device testing.
8. Push the accepted project state to GitHub.

## Project deployment

`scripting_compressed_replace_preview(project, path="@project", archive_base64, archive_sha256)`
reuses the existing published compressed-transfer tool without adding a new MCP tool.

The ZIP must contain the Scripting project files directly at its root, including `script.json`.

Preview verifies archive structure, size, paths, symbolic-link metadata, manifest name, runnable entrypoint, and the current project snapshot. Apply extracts to staging, revalidates the package, swaps the project directory, verifies the final snapshot, and rolls back on failure.

Project deployment uses the existing compressed-tool payload limit and the existing 1000-entry / 8 MiB archive safety boundaries.

## GitHub push

Use `scripting_run` with virtual project `@github`.

- `action=status`: GitHub availability and permission state.
- `action=push_preview`: compare a complete local project with a repository prefix and prepare one stale-protected logical push.
- `action=queue_preview`: compatibility alias for `push_preview`.

The GitHub token remains in Scripting Settings > GitHub. ScriptingPlus never stores or returns it.

Scripting's native GitHub API writes files with `putContent`, so one logical project apply may still create multiple GitHub commits.

## Compatibility surface

The public MCP inventory remains the existing 19-tool contract. Read/tree/search/edit and small file mutation tools remain available for diagnostics and recovery, but normal development should not use them as a file-by-file remote editing loop.

## Tunnel runtime

Closing the control page does not intentionally stop an active Tunnel. In 1.4.5 the explicit Hide control page action dismisses the UI, and Script.onResume restores a new control page on the same live Tunnel. Reopen the running script normally; do not use run_single. Stop the Tunnel before closing the page to terminate the instance. A runtime lease and heartbeat prevent duplicate active instances; the existing background execution and Tunnel transport are unchanged. iOS can still suspend or terminate the process. The stable remote update URL is https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/ScriptingPlus.scripting (3600-second check interval). Device hide/resume acceptance is pending.

## Design rules

- Container-first development.
- Project-level transfer instead of file-by-file transfer.
- Preview before mutation.
- Revalidate before apply.
- Stage before replacing live project data.
- Roll back failed deployments.
- GitHub is the durable source/history layer.
- Runtime API Key stays in the script Keychain.
- GitHub token stays in Scripting's Keychain.
- Debug logging is off by default.

## Control page

1.4.6 adopts the Local adaptive card design. The active Tunnel, transport, lease, 19-tool contract and background policy remain unchanged. Connection editing and key deletion are disabled while a Tunnel is active; deletion requires confirmation. UI rendering and hide/resume require device acceptance.

## 1.5.0 hardening

Project deployment revalidates the target after staging and preserves recovery backups on rollback failure. Archive metadata checks reuse the Local inspector. Direct mutations to control projects are blocked; GitHub remains the update route. Previews are claimed before asynchronous apply and mutation transactions use a global nonblocking gate; retry after a busy error. Read-only tools and ordinary script runs retain concurrency; Script.run is privileged, not sandboxed. Polling uses bounded queue backpressure and shutdown waits for active commands (interactive scripts can delay stopping). BackgroundKeeper is requested at startup and its actual state is refreshed; network retries are reflected in the control page. The published 19 tool names and Tunnel wire contract remain unchanged. Native extraction, interruption, device resume, rollback injection, and full device integration must still be accepted on hardware. Static invariant checks are not runtime acceptance.

Additional release checks: executed extracted writer gate, control target guard, and control page loop in a JavaScript harness. Actual iOS API transitions remain unverified. Background active requires both the current script's request and app-wide active state. Release awaits active operations and keeper cleanup before permitting restart. Oversized nonconforming poll batches are bounded and logged; requests beyond capacity may time out. Direct writes outside this script (other scripts and apps) cannot be locked by its in-process gate.

## 1.5.1 network recovery

ScriptingPlus uses a native network-path observer, interface fingerprint and periodic path queries. Wi-Fi, cellular and other supported network paths are allowed. A path change, foreground resume or stale control request invalidates the connection health and cancels only the current control request. The sequential polling owner retries without recreating the logical Tunnel, lease, credentials, or command execution context. The readiness and steady-state poll loops are unified. Only a valid current-path 200/204 response confirms online state; a valid delivered command from a previous path is still processed without marking the new path online. Transient metadata errors retry, while invalid credentials and terminal protocol errors stop. Local backoff is interruptible; Retry-After remains respected. Keeper state is periodically checked and retried with throttling. The watchdog depends on the native fetch honoring cancellation; OS suspension cannot be overcome. In-flight result delivery remains subject to response deadlines and the existing POST retry policy; this does not guarantee cross-server redelivery deduplication. Verified 18 simulated source-level cases and 14 native device checks (full source executed with a diagnostic entry point, native network listener and real local HTTP cancellation/reconnection). The temporary verification project was removed. Actual background Wi-Fi/cellular switching against the OpenAI service requires user acceptance.

## 1.5.2 robustness hardening

Text and binary replacements and project deployments share the staged, verified commit helper with Local 1.0.6. A recovery journal is written before destructive renames; an ambiguous failure retains backup and journal instead of deleting an unknown destination. `scripting_projects.recovery_transactions` lists reserved recovery/staging directories (including active ones), and apply may return an optional cleanup warning. To recover after an interruption, stop BOTH connectors and inspect the `__ScriptingPlus_Txn_*` directory in the scripts root, its `transaction.json`, `stage`, `backup`, and the destination; never blindly overwrite a destination or remove a retained backup. No automatic crash recovery or proven cross-instance write lock is enabled. Avoid simultaneous mutations through the two connectors, including while running scripts that modify project files. Unzip uses a verified temporary snapshot instead of reopening the original archive. A bounded request registry suppresses duplicate command execution within the runtime for ten minutes after completion, with backpressure at capacity. It is not a persistent exactly-once or response-replay mechanism. Native path queries have a bounded outstanding count and stale-path fallback; keeper acquisition no longer gates initial metadata requests. Source-level simulation passed 12 shared transaction fault cases and 8 command registry cases. Native file-semantic probes returned internal tool errors; real device filesystem commits, interrupted recovery, and complete integration remain to be accepted. This release is not a claim of full production robustness.

## 1.5.3 connection diagnostics and bounded recovery

Connection events are always collected as an allowlisted ring of 48 records in Storage; `scripting_status.connection_events` returns the latest 20, and Advanced Settings can copy diagnostics. Persistent events include only UTC timestamps, event names and optional HTTP status; raw debug logs remain opt-in and separate from the ring. On a poll/response authorization anomaly, the single control-plane loop revalidates metadata, including the matching Tunnel ID, without re-executing a tool. Explicit recognized authorization errors remain terminal. Ambiguous metadata authorization failures and repeated authorization recovery cycles have bounded retry budgets; successful current-path polls reset the latter. Malformed 409 responses back off and retry the poll rather than applying unverified routing corrections. Other terminal protocol responses remain terminal. The incident that motivated this change had no retained log, so its original cause is not established. Verified 18 source-level cases and 8 on-device diagnostic checks with an isolated temporary script; structure check 0 errors/warnings. Real proxy flapping and normal live Tunnel operation of this installed version remain to be accepted. No guarantee against OS suspension or provider-side failures.

## 1.5.4 avoid unnecessary control-plane cancellations

Live diagnostics from v1.5.3 showed repeated foreground-resume cancellations while waiting for a valid poll, plus successful recovery after actual transport failures. Foreground and scheduler resume now record observations and check the existing watchdog instead of unconditionally aborting control requests. Satisfied network-interface changes are advisory; temporary interface address changes no longer invalidate control health. An explicitly unsatisfied path cancels once on entry, and restoration wakes local backoff without canceling an already active request. A real transport error or an overdue control request still triggers recovery. First and recovery polls request 3000 ms while healthy polls request 30000 ms; the normal 35000 ms native HTTP deadline is retained because the service may clamp the requested wait. Startup status distinguishes waiting for the first valid poll from reconnecting after a failure. New connection events include readiness_poll, network_hint and network_restored; foreground_resume/background_resume now denote observations, not unconditional cancellation. One sequential poll owner, command dispatch, authorization and transactions are unchanged. Source-derived simulation passed 13 cases including six successive foreground resumes, satisfied interface changes, actual offline/restore, deadline cancellation, and short/normal/recovery poll selection. Actual network switching and full installed-device acceptance remain pending; a route change without explicit offline status may still require the current request to finish or time out. No guarantee against iOS suspension or provider outages.

## 1.5.5 type declaration fix

Declare the existing GitHub preview SHA and existence fields (`githubExpectedSha?: string | null`, `githubExpectedExists?: boolean`) in `PendingChangePreview`. No runtime logic change. A strict TypeScript reproduction of the nine reported diagnostics passes after this change; complete on-device SDK type checking remains pending.

## 1.5.6 BackgroundKeeper recovery and diagnostics

Serialize native keeper observations, acquisition and release. Check every 5 seconds while the runtime executes, recheck on scene/scheduler resume, retry a freshly observed inactive keeper at most every 15 seconds, and do not attempt to restart during an active audio interruption or against a background resume-not-permitted state. Stale samples older than 15 seconds no longer report a confirmed active keeper. A stalled native operation is logged once rather than overlapped. The persistent 48-event ring now records measured heartbeat gaps, scene phase, allowlisted native keeper state, ownership, activity, failure reason, and the age of the observation; the first fresh sample after a gap is recorded separately. No credentials, URLs or raw failure messages enter these records. Tunnel polling, authorization and transactions remain unchanged. Source-level keeper simulation passed 14 cases, and isolated native state/diagnostic verification passed 7 checks on the phone without acquiring a second audio keeper. Test fixture removed. A scheduler gap is not proof of the exact OS/audio cause; recovery cannot execute while iOS suspends the runtime, and stalled native calls cannot safely be overlapped. Real locked-screen/other-app long-duration acceptance remains pending.


## 1.5.7 native API compatibility

The 19 tool names, transport, background keeper, legacy string query parameters and @github compatibility route are unchanged. `scripting_status` adds host App version/build, OS version ScriptSession.call availability and native Archive.extractZip availability (empty version strings when unavailable; availability is not permission or runtime acceptance). `scripting_validate` explicitly reports structure_only, not TypeScript compilation.

`scripting_run` accepts optional `query_parameters_json` (a JSON object, mutually exclusive with legacy string query_parameters). The typed path is bounded to 64 KiB, 50 top-level keys and depth 32; non-finite numbers and reserved property names are rejected. `@github` retains its string-only compatibility contract.

For a project that explicitly exposes ScriptSession.serve, use mode=session with session_message_json (any valid JSON value) and optional session_timeout_ms (100–30000, default 30000). This invokes the native public service API; it may cold-start a target with the host's permission decisions. It never falls back to Script.run or automatically retries. A timeout does not undo accepted work. Control projects remain blocked. Legacy callers can continue using the previous schema; clients may need to refresh their tool schemas to discover optional fields.

The existing ZIP header checks, extracted snapshot checks and transaction/rollback code remain in place. On hosts exposing Archive.extractZip (PRO), the four extraction paths now use its native per-entry, total expansion and entry-count limits; the destination must not already exist. Hosts lacking that API use the previous FileManager.unzip path. A native extraction failure is never retried with the legacy extractor. The previous ZIP creation API remains unchanged. Native extraction and adversarial archive tests on hardware are still pending; this change is not a claim of native security acceptance. No native SDK declarations were synced from the phone. Scripting-cli type checking and actual host/session/Tunnel acceptance remain pending. The test harness is excluded from the installation package.

## 1.5.8 focused post-acceptance fixes

Project creation now returns created=true and directory_created=true after successful verification. The legacy copied=true for ZIP creation and target_exists/target_kind for the source path are unchanged; tool descriptions and schemas explain how to interpret these flags. No transport, permission, keeper, protocol-version, tool count or archive transaction changes.

Session timeout remains 100–30000 ms (default 30000), including compile/startup, registration, queueing and reply. Native call failures report an allowlisted documented error.code, or SCRIPTINGPLUS_SESSION_UNKNOWN if absent or unrecognized, plus elapsed_ms and budget_ms in the existing MCP error text. Arbitrary native/handler messages are not echoed. Timing cannot identify the phase at which a timeout occurred; accepted work may still be running. No automatic retry or fallback, and no claim that intermittent cold-start timeouts are fixed. Actual native error-code delivery and device regression remain pending.

## 1.5.9 lifecycle simplification

Restore the pre-network-observer v1.4.6 / rescue bridge background lifecycle: request once on entering background, release on foreground or stop, serialize only native acquire/release. The keep-alive indicator describes the last granted request, not proof of current audio or scheduler health. No periodic native keeper queries/retries or network-path observers in the active transport. Tunnel retries actual transport errors and retains deadline, auth, routing, ownership and transaction safeguards. Local retains private en0/Host/Origin/bearer checks, drains on actual private IPv4 loss or failed native listener, and requires two failed idle HTTP probes before rebuilding a running listener; network-interface changes alone do not rebuild it. No automatic session retry. Real lock-screen and network-switch acceptance pending.
