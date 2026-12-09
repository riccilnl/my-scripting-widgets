// Whitelisted diagnostic events. No URLs, identifiers, tokens, raw errors or response bodies.
type EventCode =
  | "api_read_ok"
  | "api_write_ok"
  | "api_http_error"
  | "api_network_error"
  | "api_parse_error"
  | "ws_ok"
  | "ws_error"
  | "sync_live"
  | "sync_polling"
  | "sync_connecting"
  | "metadata_error"
  | "control_error"
  | "prefs_restore_ok"
  | "prefs_restore_error";
const codes = new Set<string>([
  "api_read_ok",
  "api_write_ok",
  "api_http_error",
  "api_network_error",
  "api_parse_error",
  "ws_ok",
  "ws_error",
  "sync_live",
  "sync_polling",
  "sync_connecting",
  "metadata_error",
  "control_error",
  "prefs_restore_ok",
  "prefs_restore_error",
]);
export function isDiagnosticCode(code: string) {
  return codes.has(code);
}
type Entry = { at: number; code: EventCode; ms?: number; status?: number };
export function makeDiagnostics(limit = 120) {
  let entries: Entry[] = [];
  function add(code: EventCode, ms?: number, status?: number) {
    if (!codes.has(code)) return;
    const e: Entry = { at: Date.now(), code };
    if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0)
      e.ms = Math.min(600000, Math.round(ms));
    if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599)
      e.status = status;
    entries.push(e);
    if (entries.length > limit) entries = entries.slice(-limit);
  }
  return {
    add,
    read: () => entries.map((e) => ({ ...e })),
    clear: () => {
      entries = [];
    },
  };
}
export const diagnostics = makeDiagnostics();
