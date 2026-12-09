import { isDiagnosticCode } from "../diagnostics";
import { makeDiagnostics } from "../diagnostics";

export function diagnosticTests() {
  const d = makeDiagnostics(2);
  d.add("api_read_ok", 5, 200);
  d.add("api_network_error", NaN, 0);
  d.add("ws_ok", 7);
  d.add("https://secret.invalid" as any);
  const rows = d.read();
  return {
    diagBounded: rows.length === 2,
    diagWhitelist: rows.every((x) => isDiagnosticCode(x.code)),
    diagNoRawData:
      !JSON.stringify(rows).includes("secret") &&
      rows[0].ms === undefined &&
      rows[0].status === undefined,
    diagClear: (d.clear(), d.read().length === 0),
  };
}
