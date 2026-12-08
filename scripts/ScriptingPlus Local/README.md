# ScriptingPlus Local 1.0.10

Independent LAN MCP server derived from ScriptingPlus 1.4.4. The original OpenAI Tunnel project is unchanged. index.tsx retains the upstream core with Local-specific deployment and archive safety fixes; local.tsx is the HTTP transport and UI. No OpenAI API calls are made by the local entry point.

## Interface

1.0.2 replaces the settings list with an adaptive native dashboard: service controls, request counters, copyable connection fields, two permission cards, and collapsible advanced settings. Key rotation requires confirmation. MCP transport and tool implementation are unchanged from 1.0.1.

## Operation

Start in the main Scripting app, authorize file system access, choose read-only (default, 7 tools) or management (19 tools), then start. Copy the displayed URL and Authorization header into the HTTP MCP client. When starting the service in the main app, v1.0.3 requests BackgroundKeeper while still in the foreground and displays the result and any failure. It holds its own request until service stop or actual script exit; it checks actual state when available, retries on scene transitions if inactive, and offers manual retry. v1.0.4 avoids native minimization: the Hide control page button dismisses the page but retains the existing HTTP service. While the service is running, dismissal also leaves it alive. Reopening the running script or triggering the ordinary scripting://run URL delivers onResume, and one presenter restores the page from the live service's mode, port, request counters and keep-alive state. Do not use run_single, which terminates the old instance. Stop the service before closing the page if shutdown is intended; explicitly ending the script also terminates it. iOS may still interrupt or suspend the process; a reported active keeper is not proof of network reachability. The authenticated scripting_status tool includes background_keep_alive_status and control_page (state, resume_count). A running interactive script may delay shutdown.

Management permits arbitrary script execution, project/file changes, and optional GitHub operations requiring native permissions. Direct access to the control projects is blocked, but arbitrary script execution is privileged and is not a sandbox. Use only on trusted private Wi-Fi. HTTP is unencrypted; never expose the port publicly. The independent bearer key is kept in this script's Keychain. Rotate only while stopped. No request arguments, credentials or results are logged.

Stateless Streamable HTTP POST JSON; GET/DELETE 405; notifications 202. Supported initialize versions: 2025-03-26, 2025-06-18, 2025-11-25. No SSE listener. Only registered tools are callable; preview operations and apply are distinct. Preview TTL 10 minutes; one-time application and stale snapshot revalidation.

## Development workflow

For small edits, use scripting_edit or scripting_change_preview, then scripting_change_apply. For complete projects, use scripting_compressed_replace_preview with path="@project": ZIP must contain the project's files at its root, including script.json with matching name and runnable entry. Omitted files are removed on apply. Supply archive_sha256; empty preview_id means no changes. A normal file path instead requires a ZIP containing only a UTF-8 file named payload. Validate structure, run applicable tests, and separately verify UI behavior.

1.0.1 validates ZIP local/central filename, type, size and header consistency, rejects path and case collisions, overlapping entries and special files. It revalidates deployment targets after staging, retains a recovery backup when rollback fails, and does not roll back a verified deployment solely because obsolete backup cleanup fails. Changes consisting solely of empty directories are no longer treated as identical. Native extraction is still subject to the platform's behavior; ZIP checks are not a formal security proof.

## Self-test

Open Advanced Settings and use the on-device self-test button while stopped. The test runs an ephemeral loopback listener and temporary token, tests HTTP/auth/mode gates, invalid ZIPs and archive discovery. With filesystem access it also creates a dedicated ScriptingPlus Local Audit Fixture project via @project, verifies it, tests no-op deployment, replaces it with a directory-only change, reads back content, then deletes the fixture. If that project already exists, it refuses to reuse or delete it. If the remote execution context lacks filesystem access, filesystem checks fail and the deployment test is skipped. No unrelated project changes. Test failure may leave the fixture for manual inspection.

## Remaining validation

Remote 1.0.1 self-test: 23/25 checks passed; project enumeration and filtering blocked by the remote execution context's file permission. Full on-device ZIP deployment, rollback fault injection, and long-duration iOS background behavior remain unverified. Restart the Local script to load 1.0.4. Physical hide/resume and restoration of the same service instance still require on-device acceptance. Actual background reachability and lock-screen behavior still require a LAN client test. Existing bearer key and default port are unchanged.

## Network recovery (1.0.5)

The monitor runs for the lifetime of the script, independently of presentation. The native network-path listener, periodic path query and private Wi-Fi IPv4 checks detect cellular transitions and address changes. The logical service remains enabled; the HTTP listener drains active work, closes on Wi-Fi loss, and rebinds on return, preserving mode, port, token, counters and core preview state. A successful authenticated local ping is required before displaying running. Failed health checks restart the listener with bounded backoff. Foreground/resume and long timer gaps invalidate stale health. Native server state alone is not a reachability test. A local ping is not proof that a remote client can reach the phone. iOS may suspend the script; network monitoring itself does not guarantee background execution. A long-running tool can delay rebind. If DHCP changes the address, clients must update their URL. No runtime credentials or settings are published. Device network-switch acceptance remains pending. The existing self-test also tests same-port native rebind, authenticated ping and preservation of counters.

## 1.0.6 robustness hardening

Uses the same staged verified transaction helper as ScriptingPlus 1.5.2. Journal, stage, and original backup are retained on ambiguous failure; successful commits can return a cleanup warning. `scripting_projects.recovery_transactions` lists reserved recovery directories (active or retained). Before manually recovering, stop BOTH connectors, inspect `transaction.json`, `stage`, `backup` and target in the scripts root, and preserve any externally modified target. No automatic crash recovery or verified cross-instance write lock is enabled; avoid concurrent mutations across the two connectors. ZIP extraction uses a verified temporary snapshot. Network observations expire after 30 seconds; stale observations cannot permanently prevent private en0 IPv4 recovery. Fallback still requires authenticated local HTTP ping and LAN source/Host restrictions; fresh cellular or offline observations prevent listening. At most two outstanding path queries are allowed. Drained listeners require rebind even if the address returns unchanged; failed Stop must not restart the listener. Background keep-alive is checked and re-requested with throttling, and does not gate listener startup. Shared transaction source simulation passed 12 fault cases and Local network decision simulation passed 9 cases. Native file probes were blocked by tool internal errors; full device acceptance of this version and physical network switching remain pending. No guarantee against iOS process suspension, indefinite native API hangs or external writers.

## 1.0.7 type declaration fix

Declare the existing GitHub preview SHA and existence fields (`githubExpectedSha?: string | null`, `githubExpectedExists?: boolean`) in `PendingChangePreview`. No runtime logic change. A strict TypeScript reproduction of the nine diagnostics passes after this change; complete on-device SDK type checking remains pending.


## 1.0.8 tool capability parity

Aligned with Tunnel 1.5.7, whose new run/session and archive paths were accepted on-device. Local retains its independent LAN transport, bearer key, default read-only mode (7 tools), management mode (19 tools), protected-project policy, serialized HTTP tool execution, network recovery and background lifecycle. No Tunnel is started by Local.

The authenticated scripting_status response retains existing Local-specific fields and adds host_app_version, host_app_build, host_system_version, session_call_available and native_archive_extract_available. These availability flags do not guarantee native authorization or runtime success. The scripting_validate result explicitly reports validation_scope=structure_only; no TSX compiler or external checking service is installed.

Management scripting_run retains legacy string query_parameters and accepts optional query_parameters_json for typed JSON objects, with the same byte/key/depth limits and reserved-property rejection as Tunnel. Use mode=session, session_message_json and optional session_timeout_ms (100–30000, default 30000) for projects exposing ScriptSession.serve. Session calls may start a service, do not fall back to Script.run, and a timeout does not undo accepted work. Read-only mode denies both run modes. The @github path remains string-only and cannot bypass protected-project checks through typed/session arguments.

All four ZIP extraction paths now use the same bounded native Archive.extractZip implementation (PRO) as Tunnel when present. Missing native API retains legacy FileManager.unzip; a native failure is never retried with legacy extraction. Existing ZIP admission checks, staging, snapshots, stale-preview checks and rollback remain. Native ZIP creation remains unchanged. Local self-test also checks the new status fields, run schema, read-only/session/protected-project and typed GitHub denial, and structure-only scope.

No device connection or installed-script changes were made for this release. Local-specific HTTP integration and native device acceptance remain pending. Regression tests are repository-only and excluded from the installation package.

## 1.0.9 focused post-acceptance fixes

Project creation now returns created=true and directory_created=true after successful verification. The legacy copied=true for ZIP creation and target_exists/target_kind for the source path are unchanged; tool descriptions and schemas explain how to interpret these flags. No transport, permission, keeper, protocol-version, tool count or archive transaction changes.

Session timeout remains 100–30000 ms (default 30000), including compile/startup, registration, queueing and reply. Native call failures report an allowlisted documented error.code, or SCRIPTINGPLUS_SESSION_UNKNOWN if absent or unrecognized, plus elapsed_ms and budget_ms in the existing MCP error text. Arbitrary native/handler messages are not echoed. Timing cannot identify the phase at which a timeout occurred; accepted work may still be running. No automatic retry or fallback, and no claim that intermittent cold-start timeouts are fixed. Actual native error-code delivery and device regression remain pending.

## 1.0.10 lifecycle simplification

Restore the pre-network-observer v1.4.6 / rescue bridge background lifecycle: request once on entering background, release on foreground or stop, serialize only native acquire/release. The keep-alive indicator describes the last granted request, not proof of current audio or scheduler health. No periodic native keeper queries/retries or network-path observers in the active transport. Tunnel retries actual transport errors and retains deadline, auth, routing, ownership and transaction safeguards. Local retains private en0/Host/Origin/bearer checks, drains on actual private IPv4 loss or failed native listener, and requires two failed idle HTTP probes before rebuilding a running listener; network-interface changes alone do not rebuild it. No automatic session retry. Real lock-screen and network-switch acceptance pending.
