const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const memory = new Map();
global.Keychain = {
  get: (key) => memory.get(key) ?? null,
  set: (key, value) => (memory.set(key, value), true),
  remove: (key) => memory.delete(key),
};
global.fetch = async () => {
  throw new Error("Unexpected external fetch in offline test");
};
let results;
const Script = {
  queryParameters: { selftest: "1" },
  exit: (value) => {
    results = JSON.parse(value);
  },
};
global.Script = Script;
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === "scripting") return { Script };
  return load.call(this, name, ...args);
};
for (const ext of [".ts", ".tsx"]) {
  require.extensions[ext] = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8");
    const result = ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
      },
      reportDiagnostics: true,
    });
    const errors = result.diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (errors.length)
      throw new Error(
        ts.formatDiagnosticsWithColorAndContext(errors, {
          getCanonicalFileName: (x) => x,
          getCurrentDirectory: () => process.cwd(),
          getNewLine: () => "\n",
        }),
      );
    module._compile(result.outputText, filename);
  };
}
require(path.resolve(process.argv[2] || path.join(__dirname, "index.test.tsx")));
const timeout = setTimeout(() => {
  console.error("Test result timeout");
  process.exit(1);
}, 15000);
const poll = setInterval(() => {
  if (!results) return;
  clearTimeout(timeout);
  clearInterval(poll);
  const failed = Object.entries(results.checks || {}).filter(([, v]) => !v);
  console.log(
    JSON.stringify({
      passed: results.passed,
      total: results.total,
      failed,
      error: results.error,
      checks: Object.keys(results.checks || {}).sort(),
    }),
  );
  process.exit(results.passed === results.total && results.total > 0 && !failed.length ? 0 : 1);
}, 50);
