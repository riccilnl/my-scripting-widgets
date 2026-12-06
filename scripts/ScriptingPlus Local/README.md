# ScriptingPlus Local 1.0.5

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
