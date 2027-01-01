const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");

const root = path.join(__dirname, "..");
function load(relative, exportsList, overrides = {}) {
  if (relative === "keyboard/input/keyActionResolver.ts") {
    const {utilityForCommand}=load("keyboard/actions/utilityActions.ts",["utilityForCommand"]);
    overrides={utilityForCommand,...overrides};
  }
  let code = fs.readFileSync(path.join(root, relative), "utf8");
  code = code.replace(/^import\b[\s\S]*?;\s*/gm, "");
  code = stripTypeScriptTypes(code, { mode: "transform" });
  code = code.replace(/\bexport\s+(?=(?:async\s+)?(?:class|function|const|let|var)\b)/g, "");
  const scope = vm.createContext({
    console, Promise, Intl, Date, Math, Set, Map, Uint8Array,
    setTimeout, clearTimeout, ...overrides
  });
  const statement = "\nglobalThis.__exports = {" + exportsList.join(",") + "};";
  vm.runInContext(code + statement, scope, { filename: relative, timeout: 1000 });
  return scope.__exports;
}
const state = { shifted: false, capsLocked: false, lastShiftTapAt: 0 };

test("multi-character Rime action preserves each intermediate commit and literal fallback", () => {
  const outputs = [
    { consumed: true, commit: "甲", context: { preedit: "a" } },
    { consumed: false, commit: null, context: { preedit: "ab" } },
    { consumed: true, commit: "乙", context: { preedit: "" } }
  ];
  const engine = {
    asciiMode: false,
    peek: () => ({ context: null, commit: null }),
    processKey: () => outputs.shift()
  };
  const { InputController } = load("core/input/InputController.ts", ["InputController"],
    { KEY_BACKSPACE: 8, KEY_RETURN: 13, KEY_SPACE: 32 });
  const effect = new InputController(engine).dispatch({ type: "rimeText", text: "abc" }, state);
  assert.equal(effect.steps.length, 3);
  assert.deepEqual(Array.from(effect.steps, s => [s.snapshot.commit, s.insertText || null]),
    [["甲", null], [null, "b"], ["乙", null]]);
});

test("Rime ASCII action inserts whole string without touching engine keys", () => {
  let calls = 0;
  const engine = {
    asciiMode: true, peek: () => ({ context: null, commit: null }),
    processKey: () => { calls++; throw Error("engine should be bypassed"); }
  };
  const { InputController } = load("core/input/InputController.ts", ["InputController"],
    { KEY_BACKSPACE: 8, KEY_RETURN: 13, KEY_SPACE: 32 });
  const effect = new InputController(engine).dispatch({ type: "rimeText", text: "hello" }, state);
  assert.equal(effect.insertText, "hello");
  assert.equal(calls, 0);
});

test("async host action blocks later keypresses while sync taps stay immediate", async () => {
  const { dispatchKeyboardAction: dispatch, clearKeyboardActionQueue: clear } =
    load("keyboard/input/actionQueue.ts", ["dispatchKeyboardAction", "clearKeyboardActionQueue"]);
  const history = [];
  let finishPaste;
  const deferred = new Promise(resolve => { finishPaste = resolve; });
  dispatch(() => { history.push("paste-start"); return deferred; });
  dispatch(() => { history.push("key"); });
  assert.deepEqual(history, ["paste-start"]);
  finishPaste();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(history, ["paste-start", "key"]);
  clear();
  dispatch(() => { history.push("immediate"); });
  assert.equal(history.at(-1), "immediate");
});

test("queue maintains FIFO for reentrant calls and ignores abandoned promises", async () => {
  const { dispatchKeyboardAction: dispatch, clearKeyboardActionQueue: clear } =
    load("keyboard/input/actionQueue.ts", ["dispatchKeyboardAction", "clearKeyboardActionQueue"]);
  const a = [];
  dispatch(() => { a.push(1); dispatch(() => a.push(2)); dispatch(() => a.push(3)); });
  await Promise.resolve();
  assert.deepEqual(a, [1, 2, 3]);
  let oldResolve;
  dispatch(() => new Promise(resolve => { oldResolve = resolve; }));
  dispatch(() => a.push(4));
  clear();
  dispatch(() => a.push(5));
  oldResolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(a, [1, 2, 3, 5]);
});

test("short keyboard haptics use one synchronous selection tick without Core Haptics backlog", () => {
  let now = 1000;
  const stats = { rigid: 0, medium: 0, selection: 0, light: 0, transient: 0, engines: 0 };
  const h = load("keyboard/feedback/haptics.ts",
    ["playKeyboardHaptic", "disposeKeyboardHaptics"], {
      Date: { now: () => now },
      HapticFeedback: { rigidImpact() { stats.rigid++; }, mediumImpact() { stats.medium++; }, selection() { stats.selection++; }, lightImpact() { stats.light++; } },
      Haptics: { transient() { stats.transient++; throw new Error("async forbidden"); } },
      HapticEngine: class { constructor() { stats.engines++; } }
    });
  for (let i = 0; i < 20; i++) { h.playKeyboardHaptic(true); now += 5; }
  assert.deepEqual(stats, { rigid: 0, medium: 0, selection: 2, light: 0, transient: 0, engines: 0 });
  h.playKeyboardHaptic(false);
  assert.equal(stats.selection, 2, "disabled feedback must be silent");
  h.disposeKeyboardHaptics();
  h.playKeyboardHaptic(true);
  assert.equal(stats.selection, 3, "after keyboard lifecycle restart live taps resume");
  const before = stats.selection;
  for (let i = 0; i < 20; i++) { now += 60; h.playKeyboardHaptic(true); }
  assert.equal(stats.selection - before, 20, "normal rapid typing has one pulse per key");
  const previous = stats.selection;
  for (let i=0;i<20;i++) { now += 10; h.playKeyboardHaptic(true, true); }
  assert.equal(stats.selection - previous,20,"every accepted physical key-down has an immediate pulse request");
  h.playKeyboardHaptic(false,true);
  assert.equal(stats.selection - previous,20,"disabled physical feedback remains silent");
  assert.equal(stats.medium + stats.light + stats.rigid + stats.transient + stats.engines, 0);
});

test("native feedback failure cannot block input or create a future replay", () => {
  let now = 1000;
  let attempts = 0;
  let secondPulses = 0;
  const h = load("keyboard/feedback/haptics.ts",
    ["playKeyboardHaptic", "disposeKeyboardHaptics"], {
      Date: { now: () => now },
      HapticFeedback: { selection() { attempts++; throw new Error("unavailable"); }, lightImpact() { secondPulses++; }, mediumImpact() { secondPulses++; } }
    });
  for (let i = 0; i < 20; i++) { h.playKeyboardHaptic(true); now += 10; }
  assert.equal(attempts, 20);
  assert.equal(secondPulses, 0, "failed native call cannot trigger an additional pulse");
  h.disposeKeyboardHaptics();
});

test("older feedback APIs fall back to one available synchronous impact or selection", () => {
  const calls = [];
  const available = {
    mediumImpact() { calls.push("medium"); },
    lightImpact() { calls.push("light"); }
  };
  const h = load("keyboard/feedback/haptics.ts", ["playKeyboardHaptic", "disposeKeyboardHaptics"], {
    HapticFeedback: available, Date: { now: () => 1000 }
  });
  h.playKeyboardHaptic(true);
  delete available.lightImpact;
  h.disposeKeyboardHaptics();
  h.playKeyboardHaptic(true);
  delete available.mediumImpact;
  h.disposeKeyboardHaptics();
  h.playKeyboardHaptic(true);
  assert.deepEqual(calls, ["light", "medium"]);
});
test("bounded clipboard wait unblocks queued typing and drops late paste", async () => {
  let resolvePaste;
  const callbacks = [];
  const inserted = [];
  const { KeyboardEditController } = load(
    "keyboard/edit/EditController.ts", ["KeyboardEditController"], {
      CustomKeyboard: {
        insertText: (value) => inserted.push(value),
        get selectedText() { return ""; },
        get textBeforeCursor() { return ""; },
        get textAfterCursor() { return ""; },
        get allText() { return ""; }
      },
      Pasteboard: {
        getString: () => new Promise(resolve => { resolvePaste = resolve; })
      },
      setTimeout: (callback) => { callbacks.push(callback); return callbacks.length; },
      clearTimeout: () => {}
    }
  );
  const { dispatchKeyboardAction: dispatch, clearKeyboardActionQueue: clear } =
    load("keyboard/input/actionQueue.ts", ["dispatchKeyboardAction", "clearKeyboardActionQueue"]);
  clear();
  const controller = new KeyboardEditController();
  dispatch(() => controller.execute({ type: "paste" }));
  dispatch(() => controller.insertTextReplacingSelectAll("后续输入"));
  assert.deepEqual(inserted, [], "key action waits for paste but is not lost");
  assert.equal(callbacks.length, 1, "only one deadline timer for the native clipboard operation");
  callbacks[0]();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.deepEqual(inserted, ["后续输入"], "typing resumes after native clipboard timeout");
  resolvePaste("过期粘贴");
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.deepEqual(inserted, ["后续输入"], "late paste cannot reorder text");
  controller.dispose();
  clear();
});

test("host command forwards async edit completion to callers", async () => {
  let resolvePaste;
  const deferred = new Promise(resolve => { resolvePaste = resolve; });
  const { executeHostCommand } = load("keyboard/toolbar/hostCommand.ts",
    ["executeHostCommand"]);
  const answer = executeHostCommand({ type: "paste" }, {
    edit: () => deferred, nextKeyboard() {}, dismissToHome() {}
  });
  assert.equal(answer, deferred);
  resolvePaste();
  await answer;
});

test("clipboard paste callback does not edit keyboard after unmount", async () => {
  let resolveRead;
  const events = [];
  const host = {
    get selectedText() { return ""; },
    get textBeforeCursor() { return ""; },
    get textAfterCursor() { return ""; },
    get allText() { return ""; },
    insertText: text => events.push(text)
  };
  const pasteboard = { getString: () => new Promise(resolve => { resolveRead = resolve; }) };
  const { KeyboardEditController } = load("keyboard/edit/EditController.ts",
    ["KeyboardEditController"], { CustomKeyboard: host, Pasteboard: pasteboard });
  const controller = new KeyboardEditController();
  const operation = controller.execute({ type: "paste" });
  controller.dispose();
  resolveRead("late text");
  await operation;
  assert.deepEqual(events, []);
});

test("cut completion after unmount may not delete host text", async () => {
  let resolveWrite;
  const events = [];
  const host = {
    selectedText: "selected", deleteBackward: () => events.push("deleted")
  };
  const clipboard = { setString: () => new Promise(resolve => { resolveWrite = resolve; }) };
  const { KeyboardEditController } = load("keyboard/edit/EditController.ts",
    ["KeyboardEditController"], { CustomKeyboard: host, Pasteboard: clipboard });
  const controller = new KeyboardEditController();
  const operation = controller.execute({ type: "cut" });
  controller.dispose();
  resolveWrite();
  await operation;
  assert.deepEqual(events, []);
});

test("delete count uses grapheme clusters rather than UTF-16 units", () => {
  const { backspaceUnitCount } = load("keyboard/edit/EditController.ts",
    ["backspaceUnitCount"]);
  assert.equal(backspaceUnitCount("A👨‍👩‍👧‍👦好"), 3);
});

test("candidate paging restores original page and highlight index", () => {
  let page = 0, highlight = 1;
  const session = {
    get context() {
      return { menu: { pageNo: page, pageSize: 2, highlightedIndex: highlight,
        isLastPage: page === 2, candidates: [{ text: "a" }, { text: "b" }] } };
    },
    processKey(key) {
      if (key === 0xFF56 && page < 2) { page++; highlight = 0; return true; }
      if (key === 0xFF55 && page > 0) { page--; highlight = 0; return true; }
      if (key === 0xFF54 && highlight < 1) { highlight++; return true; }
      if (key === 0xFF52 && highlight > 0) { highlight--; return true; }
      return false;
    }
  };
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    KEY_PAGE_DOWN: 0xFF56, KEY_PAGE_UP: 0xFF55,
    KEY_UP: 0xFF52, KEY_DOWN: 0xFF54, KEY_ESCAPE: 0xFF1B,
    T9_SCHEMA_ID: "wanxiang_t9"
  });
  const result = new RimeEngine(session).collectCandidateBatch(5);
  assert.equal(result.items.length, 5);
  assert.equal(page, 0);
  assert.equal(highlight, 1);
});

function mockWanxiang(overrides = {}) {
  const fileMap = new Map();
  const directories = new Set(["/", "/rime", "/stage"]);
  const normalize = p => path.posix.normalize(String(p));
  let copies = 0;
  const fm = {
    temporaryDirectory: "/stage",
    async exists(p) { return fileMap.has(normalize(p)) || directories.has(normalize(p)); },
    async isDirectory(p) { return directories.has(normalize(p)); },
    async isFile(p) { return fileMap.has(normalize(p)); },
    async createDirectory(p) { directories.add(normalize(p)); },
    async remove(p) {
      p = normalize(p);
      fileMap.delete(p);
      for (const file of [...fileMap.keys()]) if (file.startsWith(p + "/")) fileMap.delete(file);
      for (const dir of [...directories]) if (dir === p || dir.startsWith(p + "/")) directories.delete(dir);
    },
    async rename(from, to) {
      from=normalize(from);to=normalize(to);
      if (!fileMap.has(from)) throw Error("rename missing source " + from);
      fileMap.set(to, fileMap.get(from));fileMap.delete(from);
    },
    async copyFile(from, to) {
      from=normalize(from);to=normalize(to);copies++;
      if (overrides.failCopy === copies) throw Error("injected copy failure");
      if (!fileMap.has(from)) throw Error("copy missing source " + from);
      fileMap.set(to, fileMap.get(from));
    }
  };
  const Path = { join: path.posix.join, dirname: path.posix.dirname };
  const globals = {
    Path, Crypto: {}, fetch: () => { throw Error("unexpected network call"); },
    FileManager: fm, sharedRimeDataDir: () => "/rime",
    readWanxiangUpdaterMetadata: () => ({}),
    wanxiangAssetMark: () => "m",
    writeWanxiangUpdaterMetadata: () => {},
  };
  const { applyManagedUpdates } = load("settings/wanxiang/WanxiangInstall.ts",
    ["applyManagedUpdates"], globals);
  return { applyManagedUpdates, fileMap, directories };
}

test("Wanxiang transaction commits replacements, removals, and additions", async () => {
  const e = mockWanxiang();
  e.fileMap.set("/rime/a.yaml", "old-a");
  e.fileMap.set("/rime/stale.yaml", "old-stale");
  e.fileMap.set("/stage/new-a", "new-a");
  e.fileMap.set("/stage/new-b", "new-b");
  await e.applyManagedUpdates("/rime", [
    { relative: "a.yaml", source: "/stage/new-a" },
    { relative: "stale.yaml" },
    { relative: "dicts/b.yaml", source: "/stage/new-b" }
  ]);
  assert.equal(e.fileMap.get("/rime/a.yaml"), "new-a");
  assert.equal(e.fileMap.has("/rime/stale.yaml"), false);
  assert.equal(e.fileMap.get("/rime/dicts/b.yaml"), "new-b");
  assert.equal([...e.directories].some(d => d.includes("update-backup")), false);
});

test("Wanxiang transaction restores old files when later copy fails", async () => {
  const e = mockWanxiang({ failCopy: 2 });
  e.fileMap.set("/rime/a.yaml", "old-a");
  e.fileMap.set("/rime/b.yaml", "old-b");
  e.fileMap.set("/stage/new-a", "new-a");
  e.fileMap.set("/stage/new-b", "new-b");
  await assert.rejects(e.applyManagedUpdates("/rime", [
    { relative: "a.yaml", source: "/stage/new-a" },
    { relative: "b.yaml", source: "/stage/new-b" }
  ]), /injected copy failure/);
  assert.equal(e.fileMap.get("/rime/a.yaml"), "old-a");
  assert.equal(e.fileMap.get("/rime/b.yaml"), "old-b");
  assert.equal([...e.directories].some(d => d.includes("update-backup")), false);
});

test("Wanxiang updater rejects duplicate, path traversal, and protected custom files", async () => {
  const e = mockWanxiang();
  await assert.rejects(e.applyManagedUpdates("/rime", [
    { relative: "a.yaml" }, { relative: "a.yaml" }
  ]), /重复更新路径/);
  await assert.rejects(e.applyManagedUpdates("/rime", [{ relative: "../escape.yaml" }]),
    /不安全/);
  await assert.rejects(e.applyManagedUpdates("/rime", [{ relative: "user.custom.yaml" }]),
    /禁止覆盖/);
  assert.equal(e.fileMap.size, 0);
});

test("main controller retains accepted gapless candidate grid", () => {
  const panel = fs.readFileSync(path.join(root, "keyboard/components/ExpandedCandidatePanel.tsx"),"utf8");
  // Packed rows replaced the fixed grid; the accepted invariant is zero
  // spacing with full-slot hit surfaces, not a specific container type.
  assert.match(panel, /<LazyVStack spacing=\{0\}/);
  assert.match(panel, /<HStack key=\{row\.key\} spacing=\{0\}/);
  assert.match(panel, /contentShape="rect"/);
  assert.doesNotMatch(panel, /spacing=\{(?!0\})\d/);
});

test("Wanxiang preserves backup when rollback rename itself fails", async () => {
  const e = mockWanxiang({ failCopy: 1 });
  e.fileMap.set("/rime/a.yaml", "old-a");
  e.fileMap.set("/stage/new-a", "new-a");
  // Simulate failure during the attempt to restore the parked original.
  const oldRename = e.fileMap;
  // The mock is intentionally scoped: replace the module's FileManager by
  // using the same test function with a dedicated failing runtime below.
  const dirs = new Set(["/", "/rime", "/stage"]);
  const files = new Map(oldRename);
  const fm = {
    async exists(p) { return files.has(p) || dirs.has(p); },
    async isFile(p) { return files.has(p); },
    async isDirectory(p) { return dirs.has(p); },
    async createDirectory(p) { dirs.add(p); },
    async remove(p) {
      files.delete(p);
      for (const k of [...files.keys()]) if (k.startsWith(p + "/")) files.delete(k);
      for (const k of [...dirs]) if (k === p || k.startsWith(p + "/")) dirs.delete(k);
    },
    async rename(a,b) {
      if (a.includes(".wanxiang-update-backup-")) throw Error("cannot restore");
      files.set(b, files.get(a)); files.delete(a);
    },
    async copyFile() { throw Error("copy failure"); }
  };
  const { applyManagedUpdates } = load("settings/wanxiang/WanxiangInstall.ts",
    ["applyManagedUpdates"], { Path: { join: path.posix.join, dirname: path.posix.dirname },
      FileManager: fm, Crypto: {}, fetch: () => {} });
  await assert.rejects(applyManagedUpdates("/rime", [
    { relative: "a.yaml", source: "/stage/new-a" }
  ]), /回滚不完整/);
  const backups = [...files.keys()].filter(k => k.includes(".wanxiang-update-backup-"));
  assert.equal(backups.length, 1);
  assert.equal(files.get(backups[0]), "old-a");
});

test("Wanxiang download rejects SHA256 mismatch before editing Rime files", async () => {
  const files = new Map([["/rime/wanxiang-lts-zh-hans.gram", "old-model"]]);
  const dirs = new Set(["/", "/stage", "/rime"]);
  const fm = {
    temporaryDirectory: "/stage",
    async exists(p) { return files.has(p) || dirs.has(p); },
    async isFile(p) { return files.has(p); },
    async isDirectory(p) { return dirs.has(p); },
    async createDirectory(p) { dirs.add(p); },
    async remove(p) { files.delete(p); dirs.delete(p); },
    async writeAsBytes(p, bytes) { files.set(p, bytes); },
    async stat(p) { return { size: files.get(p)?.length || 0 }; },
    async readAsData(p) { return files.get(p); },
    async copyFile() { throw Error("must not copy after bad digest"); }
  };
  const { installWanxiangAsset } = load("settings/wanxiang/WanxiangInstall.ts",
    ["installWanxiangAsset"], {
      Path: { join: path.posix.join, dirname: path.posix.dirname },
      FileManager: fm, sharedRimeDataDir: () => "/rime",
      fetch: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1,2,3]).buffer }),
      Crypto: { sha256: () => ({ toHexString: () => "a".repeat(64) }) }
    });
  const remoteAsset = { kind: "model", name: "wanxiang-lts-zh-hans.gram",
    url: "https://example.com/model", size: 3, digest: "b".repeat(64) };
  await assert.rejects(installWanxiangAsset(remoteAsset), /SHA256 校验失败/);
  assert.equal(files.get("/rime/wanxiang-lts-zh-hans.gram"), "old-model");
  assert.equal([...files.keys()].filter(p => p.includes("/wanxiang-")).length, 1);
});

test("T9 refuses to replace existing configuration when reading it fails", async () => {
  const calls = [];
  const fm = {
    existsSync: () => true,
    readAsStringSync() { throw Error("temporary I/O error"); },
    async stat() { return null; },
    async writeAsString() { calls.push("WRITE"); },
  };
  const { prepareT9BridgeRuntime } = load("core/rime/T9BridgeRuntime.ts",
    ["prepareT9BridgeRuntime"], {
      Path: { dirname: path.posix.dirname, join: path.posix.join },
      T9_BRIDGE_LUA: "some Lua",
      FileManager: fm,
      Rime: { sharedDataDir: "/rime/shared", userDataDir: "/rime/user" }
    });
  await assert.rejects(prepareT9BridgeRuntime(), /无法读取当前九键 Lua 配置/);
  assert.deepEqual(calls, []);
});

test("T9 existence-check errors cannot be mistaken for absent user configuration", async () => {
  const calls = [];
  const fm = {
    existsSync() { throw Error("file provider unavailable"); },
    async createDirectory() { calls.push("CREATE"); },
    async writeAsString() { calls.push("WRITE"); }
  };
  const { prepareT9BridgeRuntime } = load("core/rime/T9BridgeRuntime.ts",
    ["prepareT9BridgeRuntime"], {
      Path: { dirname: path.posix.dirname, join: path.posix.join },
      T9_BRIDGE_LUA: "some Lua",
      FileManager: fm,
      Rime: { sharedDataDir: "/rime/shared", userDataDir: "/rime/user" }
    });
  const result = await prepareT9BridgeRuntime();
  assert.equal(result.ready, false);
  assert.deepEqual(calls, []);
});

test("candidate view store publishes only visible changes and reuses stable lists", () => {
  const { CandidateViewStore } = load("keyboard/runtime/CandidateViewStore.ts", ["CandidateViewStore"]);
  const store = new CandidateViewStore();
  const initial = store.getSnapshot();
  assert.deepEqual(Array.from(initial.candidates), []);
  assert.equal(initial.highlightedIndex, 0);

  const updates = [];
  const unsubscribe = store.subscribe(snapshot => updates.push(snapshot));
  const first = [{ originalIndex: 0, candidate: { text: "甲", comment: "a" } },
    { originalIndex: 1, candidate: { text: "乙", comment: "b" } }];
  assert.equal(store.publish(first, 0), true);
  assert.equal(updates.length, 1);
  assert.equal(store.getSnapshot().candidates, first);
  const snap1 = store.getSnapshot();

  const same = first.map(entry => ({ originalIndex: entry.originalIndex,
    candidate: { text: entry.candidate.text, comment: "changed comment" } }));
  // CandidateBar renders only firstDisplayLine(text), not comments.
  assert.equal(store.publish(same, 0), false);
  assert.equal(store.getSnapshot(), snap1);
  assert.equal(updates.length, 1);

  // Highlight-only changes must notify CandidateBar but reuse its candidate list.
  assert.equal(store.publish(same, 1), true);
  assert.equal(updates.length, 2);
  assert.equal(store.getSnapshot().candidates, first);
  assert.equal(store.getSnapshot().highlightedIndex, 1);

  // Candidate page selection changes displayed indices, even if text repeats.
  const nextPage = [{ originalIndex: 5, candidate: { text: "甲" } }];
  assert.equal(store.publish(nextPage, 0), true);
  assert.equal(updates.length, 3);
  assert.equal(store.getSnapshot().candidates, nextPage);
  unsubscribe();
  assert.equal(store.publish([], 0), true);
  assert.equal(updates.length, 3);
  store.dispose();
  assert.equal(store.getSnapshot().candidates.length, 0);
  assert.equal(store.publish(first, 0), false);
  const late = store.subscribe(() => { throw Error("should not notify"); });
  late();
  assert.equal(updates.length, 3);
});

test("candidate-only updates are isolated from keyboard root, preserving space swipe thresholds", () => {
  const rootSource = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  const subscriber = fs.readFileSync(path.join(root,
    "keyboard/components/CandidateBarSubscriber.tsx"), "utf8");
  const bar = fs.readFileSync(path.join(root, "keyboard/components/CandidateBar.tsx"), "utf8");

  assert.match(rootSource, /const candidateStoreRef = useRef<CandidateViewStore \| null>\(null\);/);
  assert.match(rootSource, /candidateStore\.publish\(nextCandidates, Math\.max\(0,/);
  assert.doesNotMatch(rootSource, /setCandidateActionCount\(|setCompositionActive\(/);
  assert.match(rootSource, /<CompositionKey key=\{definition\.id\}[\s\S]*?store=\{candidateStore\}/);
  assert.match(subscriber, /compositionActive=\{snapshot\.compositionActive\}/);
  assert.match(rootSource, /<CandidateBarSubscriber\s+store=\{candidateStore\}/);
  assert.match(rootSource, /candidateStore\.dispose\(\)/);
  assert.doesNotMatch(rootSource, /setCandidates\(|setHighlightedCandidateIndex\(/);
  assert.match(subscriber, /const unsubscribe = store\.subscribe\(setSnapshot\)/);
  assert.match(subscriber, /setSnapshot\(store\.getSnapshot\(\)\)/);
  assert.match(subscriber, /return unsubscribe/);
  assert.match(subscriber, /<CandidateBar[\s\S]*?candidates=\{snapshot\.candidates\}/);
  assert.doesNotMatch(bar, /props\.candidates\.slice\(0, 12\)/);

  const { spaceActionMap } = load("keyboard/actions/specialKeyActions.ts", ["spaceActionMap"]);
  const serialized = count => JSON.stringify(spaceActionMap({
    compositionActive: true, candidateCount: Math.min(3, count), t9: false
  }));
  for (const count of [0, 1, 2, 3, 4, 7, 12]) {
    const baseline = JSON.stringify(spaceActionMap({
      compositionActive: true, candidateCount: count, t9: false
    }));
    assert.equal(serialized(count), baseline, "space action count " + count);
  }
});

test("nine-key pinyin choices are published only when displayed values change", () => {
  const { T9PinyinViewStore } = load("keyboard/runtime/T9PinyinViewStore.ts", ["T9PinyinViewStore"]);
  const store = new T9PinyinViewStore();
  const snap = (options, revision = 1) => ({
    options, selected: [], partial: "", compositionActive: true,
    canUndo: false, revision
  });
  const updates = [];
  const unsubscribe = store.subscribe(snapshot => updates.push(snapshot));
  const first = snap(["ni", "hao"]);
  assert.equal(store.publish(first), true);
  assert.equal(store.getSnapshot(), first);
  assert.equal(updates.length, 1);

  // Same displayed values and same candidate revision: no repaint.
  assert.equal(store.publish(snap(["ni", "hao"])), false);
  assert.equal(store.getSnapshot(), first);
  assert.equal(updates.length, 1);

  // A new candidate revision must republish so column taps validate
  // against the live revision, even when the labels are unchanged.
  assert.equal(store.publish(snap(["ni", "hao"], 2)), true);
  assert.equal(updates.length, 2);

  // Equal count alone is insufficient: the left column must update on new pinyin.
  const changed = snap(["na", "hao"], 2);
  assert.equal(store.publish(changed), true);
  assert.equal(store.getSnapshot(), changed);
  assert.equal(updates.length, 3);
  unsubscribe();
  assert.equal(store.publish(snap(["after-unsubscribe"], 3)), true);
  assert.equal(updates.length, 3);
  store.dispose();
  assert.equal(JSON.stringify(store.getSnapshot()), JSON.stringify({
    options: [], selected: [], partial: "", compositionActive: false,
    canUndo: false, revision: 0
  }));
  assert.equal(store.publish(snap(["late"], 4)), false);
  const lateUpdates = [];
  store.subscribe(snapshot => lateUpdates.push(snapshot));
  assert.equal(store.publish(snap(["late"], 5)), false);
  assert.equal(lateUpdates.length, 0);
});

test("T9 right-rail custom key shares the system color role with delete and enter", () => {
  const { createKeyboardKeyCatalog } = load("keyboard/layout/KeyCatalog.ts",
    ["createKeyboardKeyCatalog"], {
      FROZEN_QWERTY_ROWS: [], FROZEN_T9_ROWS: [], FROZEN_NUMERIC_DIGIT_ROWS: [],
      backspaceActionMap: () => ({ tap: { type: "backspace" } }),
      spaceActionMap: () => ({ tap: { type: "space" } })
    });
  const command = { type: "clearComposition" };
  const catalog = createKeyboardKeyCatalog({}, { label: "清", command });
  assert.equal(catalog.t9.delimiter.id, "t9-delimiter");
  assert.equal(catalog.t9.delimiter.visualRole, "system");
  assert.equal(catalog.t9.backspace.visualRole, "system");
  assert.equal(catalog.t9.enter.visualRole, "system");
  assert.equal(catalog.t9.delimiter.semantic.text, "清");
  assert.equal(catalog.t9.delimiter.actions.tap.type, "clearComposition");
  const view = fs.readFileSync(path.join(root, "keyboard/components/KeyView.tsx"), "utf8");
  assert.match(view, /skin\.keyVisualRoleOverrides\?\.\[definition\.id\] \?\? definition\.visualRole/);
  assert.match(view, /colors\.keyBackgroundOverrides\?\.\[definition\.id\] \?\? colors\.keyBackgrounds\[visualRole\]/);
});

test("T9 pinyin updates repaint subscribed column without changing frozen touch geometry", () => {
  const rootSource = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  const subscriber = fs.readFileSync(path.join(root,
    "keyboard/components/T9PinyinColumnSubscriber.tsx"), "utf8");
  const column = fs.readFileSync(path.join(root,
    "keyboard/components/T9PinyinColumn.tsx"), "utf8");

  assert.match(rootSource, /const t9PinyinStoreRef = useRef<T9PinyinViewStore \| null>\(null\)/);
  assert.match(rootSource, /t9PinyinStore\.publish\(\{/);
  assert.match(rootSource, /t9PinyinStore\.dispose\(\)/);
  assert.match(rootSource, /<T9PinyinColumnSubscriber[\s\S]*?store=\{t9PinyinStore\}[\s\S]*?asciiMode=\{asciiMode\}/);
  assert.doesNotMatch(rootSource, /setT9PinyinOptions\(/);
  assert.doesNotMatch(rootSource, /options=\{asciiMode \? \[\] : t9PinyinOptions\}/);
  assert.match(subscriber, /const unsubscribe = store\.subscribe\(setSnapshot\)/);
  assert.match(subscriber, /setSnapshot\(store\.getSnapshot\(\)\)/);
  assert.match(subscriber, /return unsubscribe/);
  // When switching to ASCII mode, show punctuation rather than stale pinyin.
  assert.match(subscriber, /snapshot=\{asciiMode\s*\? \{ options: \[\], selected: \[\], partial: "", compositionActive: false, canUndo: false, revision: snapshot\.revision \}\s*: snapshot\}/);
  assert.match(column, /compositionActive && options\.length === 0/);
  assert.match(column, /<ScrollView[\s\S]*?axes="vertical"/);
  assert.match(column, /props\.onPunctuation\?\.\(option\)/);
});

test("horizontal candidate bar uses gapless full-rectangle native buttons", () => {
  const bar = fs.readFileSync(path.join(root, "keyboard/components/CandidateBar.tsx"), "utf8");
  const candidateScroll = bar.slice(bar.indexOf('<ScrollView\n'), bar.indexOf('</ScrollView>') + '</ScrollView>'.length);
  assert.match(candidateScroll, /axes="horizontal"/);
  assert.match(candidateScroll, /<LazyHStack\s+spacing=\{0\}/);
  assert.doesNotMatch(candidateScroll, /<HStack spacing=\{props\.skin\.visuals\.candidateItemSpacing\}/);
  assert.match(candidateScroll, /<Button[\s\S]*?action=\{\(\) => props\.onSelect\(entry\.originalIndex, props\.revision\)\}/);
  assert.match(candidateScroll, /buttonStyle="plain"/);
  assert.match(candidateScroll, /frame=\{\{ minWidth: cellMinWidth, height: props\.height \}\}/);
  assert.match(candidateScroll, /background=\{edgeHitSurface as any\}[\s\S]*?contentShape="rect"/);
  assert.match(candidateScroll, /allowsHitTesting=\{false\}/);
  assert.doesNotMatch(candidateScroll, /onTapGesture=/);
  assert.match(bar, /candidateScrollProxyRef\.current\.scrollTo\(highlightedKey, "center"\)/);
  assert.match(bar, /onToggleExpanded\(\)/);
});

test("host-traits projection ignores same-value selection/text notifications and retains input modes", () => {
  const { projectHostTraits, sameHostTraits, hostReturnKey } = load("keyboard/runtime/HostInputTraits.ts", ["projectHostTraits", "sameHostTraits", "hostReturnKey"]);
  let current = projectHostTraits({ keyboardType: "default", returnKeyType: "default" });
  let changes = 0;
  const next = values => {
    const projection = projectHostTraits(values);
    if (!sameHostTraits(current, projection)) { current = projection; changes++; }
  };
  for (let i = 0; i < 500; i++) next({ keyboardType: "default", returnKeyType: "default", unrelated: i });
  assert.equal(changes, 0);
  next({ keyboardType: "emailAddress", returnKeyType: "go" });
  assert.equal(current.kind, "ascii");
  next({ keyboardType: "numberPad", returnKeyType: "done" });
  assert.equal(current.kind, "numeric");
  next({ keyboardType: "default", returnKeyType: "send" });
  assert.equal(current.kind, "normal");
  assert.equal(hostReturnKey({actions:{tap:{type:"return"}}}, current.returnKeyType, false).semantic.text, "发送");
  assert.equal(changes, 3);
  const source = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  assert.match(source,/function HostTraitsObserver[\s\S]*?CustomKeyboard\.useTraits\(\)/);
  assert.match(source,/if \(sameHostTraits\(hostTraitsRef\.current, next\)\) return;/);
  assert.match(source,/<HostTraitsObserver onChange=\{syncHostTraits\} \/>/);
});

test("normal candidate changes do not repeatedly scroll a known first item on iOS 18+", () => {
  const { createCandidateAutoScroll } = load("keyboard/runtime/CandidateAutoScroll.ts", ["createCandidateAutoScroll"]);
  for (const supportsPhases of [true, false]) {
    const policy = createCandidateAutoScroll(supportsPhases);
    let scrollCalls = 0;
    const update = index => {
      if (policy.shouldScroll(index)) { scrollCalls++; policy.didScroll(index); }
    };
    for (let i = 0; i < 20; i++) update(0);
    assert.equal(scrollCalls, supportsPhases ? 1 : 20);
    policy.invalidate(); // manual scroll, geometry change or new candidate surface
    assert.equal(policy.shouldScroll(0), true);
    assert.equal(policy.shouldScroll(0), true); // cancellation cannot move anchor
    update(0);
    update(2);
    assert.equal(policy.shouldScroll(0), true);
    update(0);
  }
});

test("single and multi-character candidate slots absorb visual spacing inside touch width", () => {
  const bar = fs.readFileSync(path.join(root, "keyboard/components/CandidateBar.tsx"), "utf8");
  assert.match(bar, /const visualGap = Math\.max\(0, props\.skin\.visuals\.candidateItemSpacing\);/);
  assert.match(bar, /const cellMinWidth = minTouchWidth \+ visualGap;/);
  assert.match(bar, /padding=\{\{ leading: visualGap \/ 2, trailing: visualGap \/ 2 \}\}/);
  assert.match(bar, /const candidateKey = /);
  const skins = [
    "skin/wechatSkin.ts", "skin/appleClassicSkin.ts", "skin/ios26Skin.ts", "skin/defaultSkin.ts"
  ];
  for (const source of skins) {
    const skin = fs.readFileSync(path.join(root, source), "utf8");
    const property = name => Number(new RegExp(name + ":\\s*(\\d+)").exec(skin)?.[1]);
    const gap = property("candidateItemSpacing");
    const single = property("candidateSingleCharTouchWidth");
    const multiple = property("candidateMinTouchWidth");
    assert.ok(Number.isFinite(gap) && Number.isFinite(single) && Number.isFinite(multiple), source);
    assert.ok(single + gap >= single, source);
    assert.ok(multiple + gap >= multiple, source);
  }
});

function createPagedRimeSession(total, pageSize, initialPage = 0, initialHighlight = 0) {
  let page = initialPage;
  let highlight = initialHighlight;
  const counts = { pageDown: 0, pageUp: 0, highlight: 0, context: 0 };
  const session = {
    get context() {
      counts.context++;
      const from = page * pageSize;
      return { menu: {
        pageNo: page, pageSize,
        highlightedIndex: highlight,
        isLastPage: from + pageSize >= total,
        candidates: Array.from({ length: Math.min(pageSize, Math.max(0, total - from)) },
          (_, index) => ({ text: "第" + (from + index), comment: null }))
      }};
    },
    processKey(key) {
      if (key === 0xff56 && (page + 1) * pageSize < total) {
        page++;
        highlight = 0;
        counts.pageDown++;
        return true;
      }
      if (key === 0xff55 && page > 0) {
        page--;
        highlight = 0;
        counts.pageUp++;
        return true;
      }
      if (key === 0xff54 && highlight + 1 < Math.min(pageSize, total - page * pageSize)) {
        highlight++;
        counts.highlight++;
        return true;
      }
      if (key === 0xff52 && highlight > 0) {
        highlight--;
        counts.highlight++;
        return true;
      }
      return false;
    }
  };
  return { session, counts, state: () => ({ page, highlight }) };
}

test("incremental candidate collector preserves exact original indices, order, hasMore and cursor", () => {
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    KEY_PAGE_DOWN: 0xff56, KEY_PAGE_UP: 0xff55,
    KEY_UP: 0xff52, KEY_DOWN: 0xff54,
    KEY_ESCAPE: 0xff1b, T9_SCHEMA_ID: "wanxiang_t9"
  });
  for (const fixture of [
    { total: 50, size: 8, page: 0, highlight: 3 },
    { total: 41, size: 5, page: 1, highlight: 2 },
    { total: 19, size: 7, page: 0, highlight: 0 },
    { total: 68, size: 8, page: 2, highlight: 6 }
  ]) {
    const baseline = createPagedRimeSession(fixture.total, fixture.size, fixture.page, fixture.highlight);
    const optimized = createPagedRimeSession(fixture.total, fixture.size, fixture.page, fixture.highlight);
    const oldEngine = new RimeEngine(baseline.session);
    const newEngine = new RimeEngine(optimized.session);
    let accumulated = [];
    for (let limit = 8; limit <= fixture.total + 16; limit += 8) {
      const reference = oldEngine.collectCandidateBatch(limit);
      const next = newEngine.collectCandidateBatch(limit, accumulated.length);
      accumulated = [...accumulated, ...next.items];
      assert.deepEqual(JSON.parse(JSON.stringify(accumulated)),
        JSON.parse(JSON.stringify(reference.items)), JSON.stringify({ fixture, limit }));
      assert.equal(next.hasMore, reference.hasMore);
      assert.equal(optimized.state().page, fixture.page);
      assert.equal(optimized.state().highlight, fixture.highlight);
      assert.equal(baseline.state().page, fixture.page);
      assert.equal(baseline.state().highlight, fixture.highlight);
      assert.deepEqual(optimized.counts, baseline.counts);
    }
  }
});

test("incremental collector avoids rebuilding prior candidate wrappers without changing native work", () => {
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    KEY_PAGE_DOWN: 0xff56, KEY_PAGE_UP: 0xff55,
    KEY_UP: 0xff52, KEY_DOWN: 0xff54,
    KEY_ESCAPE: 0xff1b, T9_SCHEMA_ID: "wanxiang_t9"
  });
  const old = createPagedRimeSession(1024, 8, 0, 3);
  const next = createPagedRimeSession(1024, 8, 0, 3);
  const before = new RimeEngine(old.session);
  const after = new RimeEngine(next.session);
  let baselineWrappers = 0;
  let incrementalWrappers = 0;
  let previousCount = 0;
  for (let limit = 96; limit <= 576; limit += 96) {
    const original = before.collectCandidateBatch(limit);
    const increment = after.collectCandidateBatch(limit, previousCount);
    baselineWrappers += original.items.length;
    incrementalWrappers += increment.items.length;
    previousCount += increment.items.length;
    assert.equal(previousCount, original.items.length);
    assert.equal(original.hasMore, increment.hasMore);
  }
  assert.equal(baselineWrappers, 2016);
  assert.equal(incrementalWrappers, 576);
  assert.equal(baselineWrappers - incrementalWrappers, 1440);
  assert.deepEqual(next.counts, old.counts);
  assert.equal(next.state().highlight, 3);
  assert.equal(next.state().page, 0);
});

test("Shift/Caps never mutates Rime and keyboard skips T9 publish for it", () => {
  let probes = 0;
  let peeks = 0;
  const engine = {
    peek: () => { peeks++; return { context: { preedit: "ni" }, commit: null }; },
    get asciiMode() { return false; },
    processKey() { probes++; throw Error("Shift must not process Rime"); },
    clearComposition() { probes++; throw Error("Shift must not clear Rime"); },
    toggleAsciiMode() { probes++; throw Error("Shift must not change mode"); }
  };
  const { InputController } = load("core/input/InputController.ts", ["InputController"], {
    KEY_BACKSPACE: 8, KEY_RETURN: 13, KEY_SPACE: 32
  });
  let state = { shifted: false, capsLocked: false, lastShiftTapAt: 0 };
  let first = new InputController(engine).dispatch({ type: "toggleShift" }, state, 1000);
  assert.equal(first.shifted, true);
  assert.equal(first.capsLocked, false);
  state = { shifted: first.shifted, capsLocked: first.capsLocked, lastShiftTapAt: first.lastShiftTapAt };
  const second = new InputController(engine).dispatch({ type: "toggleShift" }, state, 1200);
  assert.equal(second.capsLocked, true);
  assert.equal(second.shifted, true);
  assert.equal(probes, 0);
  assert.equal(peeks, 0);
  const root = fs.readFileSync(path.join(__dirname, "../keyboard.tsx"), "utf8");
  assert.match(root, /if \(!effect\.steps && command\.type !== "toggleShift"\) publish\(effect\.snapshot\);/);
});

test("grapheme segmenter is reused and produces unchanged character counts", () => {
  let created = 0;
  class SegmenterCounter {
    constructor() { created++; this.impl = new Intl.Segmenter(undefined, { granularity: "grapheme" }); }
    segment(text) { return this.impl.segment(text); }
  }
  const { backspaceUnitCount } = load("keyboard/edit/EditController.ts",
    ["backspaceUnitCount"], { Intl: { Segmenter: SegmenterCounter } });
  const inputs = ["", "hello", "A👨‍👩‍👧‍👦好", "🇸🇬", "e\u0301", "👍🏽👍🏽"];
  for (const input of inputs) {
    const oldValue = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(input)).length;
    assert.equal(backspaceUnitCount(input), oldValue);
  }
  assert.equal(created, 1);
  assert.equal(backspaceUnitCount("复合字符"), 4);
  assert.equal(created, 1);
});

test("keyboard editor disposal releases large undo data and leaves host untouched", () => {
  const calls = [];
  const host = { insertText(value) { calls.push(value); } };
  const { KeyboardEditController } = load("keyboard/edit/EditController.ts",
    ["KeyboardEditController"], { CustomKeyboard: host });
  const controller = new KeyboardEditController();
  controller.rememberDeletedText("字".repeat(50000));
  assert.equal(controller.deletedText.length, 50000);
  controller.dispose();
  assert.equal(controller.deletedText, "");
  assert.equal(controller.snapshot, null);
  assert.equal(controller.disposed, true);
  controller.restoreDeleted();
  controller.execute({ type: "deleteAll" });
  assert.deepEqual(calls, []);
});

test("only space tracks candidate thresholds; return tracks idle vs composition", () => {
  const src = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  const start = src.indexOf("function CompositionKey(");
  const end = src.indexOf("  const active = count >= 0;", start);
  assert.ok(start >= 0 && end > start);
  // Run the component's actual hooks without its JSX or a keyboard host.
  const { CandidateViewStore } = load("keyboard/runtime/CandidateViewStore.ts", ["CandidateViewStore"]);
  const store = new CandidateViewStore();
  const updates = { space: [], enter: [] };
  const cleanups = [];
  for (const kind of ["space", "enter"]) {
    const scope = vm.createContext({
      store, kind,
      useState(init) {
        updates[kind].push(init());
        return [updates[kind][0], value => updates[kind].push(value)];
      },
      useEffect(effect) { cleanups.push(effect()); }
    });
    vm.runInContext(stripTypeScriptTypes(src.slice(start, end) +
      "\n}\nCompositionKey({store, definition:{semantic:{kind}}});", {mode:"transform"}), scope);
  }
  const entries = n => Array.from({length:n}, (_,i)=>({originalIndex:i,candidate:{text:String(i)}}));
  assert.equal(store.publish([], 0, true), true, "zero candidates can still be composing");
  for (const n of [1,2,3,4,7]) store.publish(entries(n),0,true);
  store.publish(entries(7),1,true);
  store.publish([],0,false);
  for (const stop of cleanups) stop();
  store.publish(entries(1),0,true);
  assert.deepEqual(updates.space,[-1,0,1,2,3,-1]);
  assert.deepEqual(updates.enter,[-1,0,-1]);
});

test("F23 returns one projection, preserving repeated syllables and falling back on legacy or truncated replies", () => {
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {T9_SCHEMA_ID:"wanxiang_t9"});
  const props = {};
  let response = "v1||||end", probes = 0;
  const reads = [];
  const engine = new RimeEngine({
    currentSchema: {id:"wanxiang_t9"},
    get commit() { throw Error("probe drained commit"); },
    setProperty(k,v) { props[k]=v; },
    getProperty(k) { reads.push(k); return props[k]; },
    processKey(code) {
      assert.equal(code,0xffd4);
      probes++;
      props.t9_bridge_ready="1";
      props.t9_bridge_batch_capability="v1";
      props.t9_bridge_options=response;
      props.t9_bridge_selected="ni'ni";
      props.t9_bridge_partial_prefix="h";
      return true;
    }
  });
  assert.equal(engine.probeT9Bridge(),true);
  assert.equal(props.t9_bridge_options_format,"v1");
  for (const raw of ["v1|ha;hao|ni'ni|h|end","ha;hao","v1|ha;hao|ni'ni|h|en"]) {
    response=raw;
    reads.length=0;
    probes=0;
    const state=engine.queryT9PinyinState();
    const constraints=state.constraints ?? engine.readT9Constraints();
    assert.deepEqual(Array.from(state.options),["ha","hao"]);
    assert.deepEqual(Array.from(constraints.selected),["ni","ni"]);
    assert.equal(constraints.partial,"h");
    assert.equal(engine.supportsT9ConstraintUndo(),true);
    assert.equal(probes,1);
    assert.deepEqual(reads,raw.endsWith("|end") ? ["t9_bridge_options"] :
      ["t9_bridge_options","t9_bridge_selected","t9_bridge_partial_prefix"]);
  }
});

test("T9 publish reads runtime mode/schema once before Lua probe", () => {
  const source = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  const start = source.indexOf("  function publish(snapshot:");
  const end = source.indexOf("\n  function dispatch(", start);
  const publish = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  // One ascii sample drives T9 activation and the root state sync; the
  // probe cannot change ascii mode in between.
  assert.match(publish, /const t9Layout = selection\.chineseLayout === "t9";/);
  assert.match(publish, /engineAsciiBefore = engine && t9Layout \? engine\.asciiMode : undefined/);
  assert.match(publish, /const t9Active = Boolean\(t9Layout && engine && !hostAsciiRef\.current &&\s*!engineAsciiBefore && engine\.isT9BridgeTargetSchema\(\)\);/);
  assert.equal((publish.match(/engine\.isT9BridgeTargetSchema\(\)/g) || []).length, 1);
  assert.match(publish, /const t9State = needsProbe && engine \? engine\.queryT9PinyinState\(\) : null;/);
  assert.match(publish, /t9State\?\.constraints \?\? engine\.readT9Constraints\(\)/);
  assert.match(publish, /needsProbe && engine \? engine\.peek\(\)\.context : snapshot\.context/);
  assert.match(publish, /if \(finalStep && engine\) syncAsciiMode\(engineAsciiBefore \?\? engine\.asciiMode\);/);
  // Idle-to-idle publishes skip store/host work entirely.
  assert.match(publish, /const idleNoop = Boolean\(finalStep && !continuedText && !snapshot\.commit && !nextPreedit && !context\?\.menu\?\.candidates\?\.length &&\s*!markedTextActiveRef\.current && !candidateExpanded &&\s*!compositionActiveRef\.current &&\s*candidateStore\.getSnapshot\(\)\.candidates\.length === 0 &&\s*!t9PinyinStore\.getSnapshot\(\)\.compositionActive\);/);
});

test("keyboard metrics cache reuses geometry and invalidates on width/layout/skin changes", () => {
  const { resolveKeyboardMetrics, createKeyboardMetricsResolver } =
    load("layout/metrics.ts", ["resolveKeyboardMetrics", "createKeyboardMetricsResolver"]);
  const layout = { keyboardBodyHeight: 220, topSurfaceHeight: 46, requestedHeight: 278 };
  const geometry = {
    t9LeftColumn: { min: 40, max: 200, fraction: 0.19 },
    t9RightColumn: { min: 40, max: 90, fraction: 0.19 },
    numericLeftColumn: { min: 35, max: 75, fraction: 0.17 },
    numericRightColumn: { min: 35, max: 75, fraction: 0.17 }
  };
  const resolver = createKeyboardMetricsResolver();
  const a = resolver(390, layout, geometry);
  for (let i = 0; i < 100; i++) {
    assert.equal(resolver(390, layout, geometry), a);
  }
  const rotated = resolver(760, layout, geometry);
  assert.notEqual(rotated, a);
  assert.deepEqual(JSON.parse(JSON.stringify(rotated)),
    JSON.parse(JSON.stringify(resolveKeyboardMetrics(760, layout, geometry))));
  const changedLayout = { ...layout, keyboardBodyHeight: 240 };
  const changedSize = resolver(760, changedLayout, geometry);
  assert.notEqual(changedSize, rotated);
  assert.notEqual(changedSize.keyHeight, rotated.keyHeight);
  const changedGeometry = {
    ...geometry, t9LeftColumn: { ...geometry.t9LeftColumn, fraction: 0.27 }
  };
  const changedSkin = resolver(760, changedLayout, changedGeometry);
  assert.notEqual(changedSkin, changedSize);
  assert.notEqual(changedSkin.t9.leftWidth, changedSize.t9.leftWidth);
  assert.equal(resolver(760, changedLayout, changedGeometry), changedSkin);
  const source = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  assert.match(source, /const metricsResolverRef = useRef<ReturnType<typeof createKeyboardMetricsResolver> \| null>\(null\);/);
  assert.match(source, /metricsResolverRef\.current!\(width, layout, skin\.geometry\)/);
});

test("Scripting 3.2.2 native key touch: one owner, ended commits exactly once", () => {
  const timers = new Map();
  let nextId = 0;
  const fired = [];
  const { createNativeTouchAdapter } = load(
    "keyboard/input/NativeTouchAdapter.ts", ["createNativeTouchAdapter"], {
      setTimeout: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, ms }); return id; },
      clearTimeout: id => timers.delete(id)
    }
  );
  const adapter = createNativeTouchAdapter({
    began: e => fired.push("begin:" + e.touchId),
    moved: e => fired.push("move:" + e.touchId),
    ended: e => fired.push("commit:" + e.touchId),
    cancelled: () => fired.push("cancel")
  });
  const event = (touchId, phase) => ({ touchId, phase, translation: { width: 0, height: 0 } });
  adapter.receive(event("a", "began"));
  adapter.receive(event("b", "began"));
  adapter.receive(event("b", "ended"));
  adapter.receive(event("a", "moved"));
  adapter.receive(event("a", "ended"));
  adapter.receive(event("a", "ended"));
  assert.deepEqual(fired, ["begin:a","move:a","commit:a"]);
  assert.equal(timers.size, 0);
  adapter.dispose();
});

test("Scripting native cancelled and lost-ended watchdog never commit stale keys", () => {
  const timers = new Map();
  let nextId = 0;
  const fired = [];
  const { createNativeTouchAdapter } = load(
    "keyboard/input/NativeTouchAdapter.ts", ["createNativeTouchAdapter"], {
      setTimeout: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, ms }); return id; },
      clearTimeout: id => timers.delete(id)
    }
  );
  const adapter = createNativeTouchAdapter({
    began: e => fired.push("begin:" + e.touchId),
    moved: () => {},
    ended: e => fired.push("commit:" + e.touchId),
    cancelled: () => fired.push("cancel")
  });
  const event = (touchId, phase) => ({ touchId, phase, translation: { width: 0, height: 0 } });
  adapter.receive(event("a", "began"));
  adapter.receive(event("a", "cancelled"));
  adapter.receive(event("a", "ended"));
  adapter.receive(event("b", "began"));
  assert.equal(timers.size, 1);
  const safety = Array.from(timers.values())[0];
  assert.equal(safety.ms, 1800);
  safety.fn();
  adapter.receive(event("b", "ended"));
  adapter.receive(event("c", "began"));
  adapter.receive(event("c", "ended"));
  assert.deepEqual(fired, ["begin:a", "cancel", "begin:b", "cancel", "begin:c", "commit:c"]);
  assert.equal(timers.size, 0);
  adapter.dispose();
});

test("native key handler on iOS >=18 replaces rather than overlaps DragGesture", () => {
  const code = fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  assert.ok(code.includes("Device.systemVersion"));
  assert.ok(code.includes("USE_NATIVE_KEY_TOUCH ? nativeTouchProps : { highPriorityGesture: manualGesture }"));
  assert.ok(code.includes("nativeTouchAdapterRef.current?.dispose()"));
  assert.ok(code.includes("function cancelTouchWithoutCommit()"));
  assert.ok(code.includes("BACKSPACE_REPEAT_SAFETY_DURATION + 100"));
});

test("keyface memo cache remains tied to semantic and mode changes, not candidate state", () => {
  const view = fs.readFileSync(path.join(root, "keyboard/components/KeyView.tsx"), "utf8");
  assert.match(view, /const face = useMemo\(\(\) => projectBaseKeyFace\(/);
  assert.match(view, /\[definition, preferences, props\.shifted, props\.capsLocked, props\.asciiMode\]\)/);
  assert.doesNotMatch(view, /\[candidate|highlightedIndex/);
  assert.match(view, /const manualGesture = useMemo\(\(\) => USE_NATIVE_KEY_TOUCH \? undefined/);
  assert.match(view, /onTouchGesture:/);
  assert.match(view, /nativeTouchAdapterRef\.current\?\.receive\(event\)/);
});

test("expanded grid reuses packed candidate rows without changing hit layout", () => {
  const source = fs.readFileSync(path.join(root, "keyboard/components/ExpandedCandidatePanel.tsx"), "utf8");
  assert.match(source, /const rows = useMemo\(\(\) => packCandidateRows\(props\.candidates, props\.width, font, gap \+ 12\),/);
  assert.match(source, /\[props\.candidates, props\.width, font, gap\]\)/);
  assert.match(source, /<LazyVStack spacing=\{0\}/);
  assert.match(source, /<HStack key=\{row\.key\} spacing=\{0\}/);
  assert.match(source, /contentShape="rect"/);
});

test("official haptic toggle writes existing preference and uses live value", () => {
  const settings = fs.readFileSync(path.join(root, "ui/settings/KeyboardSettingsPage.tsx"), "utf8");
  const source = fs.readFileSync(path.join(root, "keyboard/feedback/haptics.ts"), "utf8");
  assert.match(settings, /title="按键震动反馈"/);
  assert.match(settings, /value=\{hapticsEnabled\}/);
  assert.match(settings, /onChanged=\{changeHapticsEnabled\}/);
  assert.match(settings, /persistKeyboardPatch\(\{ feedbackPreferences \}\)/);
  assert.match(settings, /feedbackPreferences = \{ \.\.\.current\.feedbackPreferences, hapticsEnabled: value \}/);
  assert.doesNotMatch(settings, /诊断版暂停|disabled=\{true\}/);
  assert.match(source, /HapticFeedback\.selection\(\)/);
  assert.doesNotMatch(source, /HapticEngine|Haptics\.transient\(/);
});
test("keyboard gestures continue to use the common haptic wrapper", () => {
  const keyboard = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  assert.match(keyboard, /onTouchStart=\{physicalTouchFeedback\}/);
  assert.match(keyboard, /playKeyboardHaptic\(enabled, true\)/);
  assert.match(keyboard, /dispatchKeyboardAction\(\(\) => dispatch\(command\)\)/);
  assert.doesNotMatch(keyboard, /\bHaptics\.transient\(|new HapticEngine\(/);
});

test("keyboard dismiss retains a harmless no-op haptic cleanup hook", () => {
  const source = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  const start = source.indexOf("  function dismissKeyboard() {");
  const end = source.indexOf("\n  function renderKey(", start);
  const block = source.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.match(block, /CustomKeyboard\.dismiss\(\);[\s\S]*?disposeKeyboardHaptics\(\);/);
  assert.match(source, /onDismissKeyboard=\{dismissKeyboard\}/);
});

function runtimeFixture(overrides = {}) {
  const stats = { setup: 0, list: 0, sessions: 0, closed: 0, deploymentReads: 0 };
  let cancelled = false;
  let setupResolve;
  class Session {
    constructor() {
      stats.sessions++;
      if (overrides.cancelOnSession) cancelled = true;
    }
    get currentSchema() { return { id: "wanxiang" }; }
    close() { stats.closed++; }
  }
  const Rime = {
    isSetUp: !overrides.setupPending,
    get isDeploying() {
      stats.deploymentReads++;
      return Boolean(overrides.isDeploying);
    },
    Session,
    setup: () => {
      stats.setup++;
      return new Promise(resolve => { setupResolve = resolve; });
    },
    listSchemas: async () => { stats.list++; return [{ id: "wanxiang" }]; }
  };
  const { prepareKeyboardRimeRuntime, RimeRuntimeCancelled } =
    load("keyboard/runtime/RimeRuntimeCoordinator.ts",
      ["prepareKeyboardRimeRuntime", "RimeRuntimeCancelled"], {
        Rime,
        RimeEngine: class {
          constructor(session) { this.session = session; }
          get currentSchemaId() { return "wanxiang"; }
          close() { this.session.close(); }
        },
        listRuntimeSupportedRimeSchemes: items => items,
        resolveSchemaForChineseLayout: () => ({ id: "wanxiang", name: "万象" }),
        describeSchemes: () => "wanxiang",
        listInstalledRimeSchemes: async () => [],
        prepareT9BridgeRuntime: async () => ({ ready: true, changed: false }),
        prepareCorrectionRuntime: async () => ({ ready: true, changed: false })
      });
  return {
    stats, RimeRuntimeCancelled, prepareKeyboardRimeRuntime,
    setCancelled: () => { cancelled = true; },
    isCancelled: () => cancelled,
    resolveSetup: () => { if (setupResolve) setupResolve(); }
  };
}

test("late Rime setup completion after keyboard dismissal does not start schema or session", async () => {
  const f = runtimeFixture({ setupPending: true });
  const promise = f.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang",
    isCancelled: f.isCancelled
  });
  assert.equal(f.stats.setup, 1);
  f.setCancelled();
  f.resolveSetup();
  await assert.rejects(promise, err => err instanceof f.RimeRuntimeCancelled);
  assert.equal(f.stats.list, 0);
  assert.equal(f.stats.sessions, 0);
  assert.equal(f.stats.closed, 0);
});

test("cancel during native session constructor releases newly allocated Rime session", async () => {
  const f = runtimeFixture({ cancelOnSession: true });
  await assert.rejects(f.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang",
    isCancelled: f.isCancelled
  }), err => err instanceof f.RimeRuntimeCancelled);
  assert.equal(f.stats.sessions, 1);
  assert.equal(f.stats.closed, 1);
});

test("normal Rime initialization still returns open session with identical schema", async () => {
  const f = runtimeFixture();
  const engine = await f.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang"
  });
  assert.equal(engine.currentSchemaId, "wanxiang");
  assert.equal(f.stats.sessions, 1);
  assert.equal(f.stats.closed, 0);
  engine.close();
  assert.equal(f.stats.closed, 1);
});

test("native ascii mode reads are reused until a native mutation and never stale after a key or selection", () => {
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    KEY_ESCAPE: 27, KEY_DOWN: 40, KEY_UP: 38, KEY_PAGE_DOWN: 34, KEY_PAGE_UP: 33, T9_SCHEMA_ID: "t9"
  });
  let current = false, reads = 0;
  const session = {
    currentSchema: {id: "wanxiang"}, context: null, commit: null,
    getOption(name) { assert.equal(name,"ascii_mode"); reads++; return current; },
    setOption(name,value) { current=value; },
    processKey() { current=!current; return true; },
    selectCandidate() { current=!current; return true; },
    selectCandidateOnCurrentPage() { current=!current; return true; },
    commitComposition() { current=!current; return true; },
    clearComposition() { current=false; },
    selectSchema(id) { this.currentSchema.id=id; current=true; return true; }
  };
  const engine = new RimeEngine(session);
  for (let i=0;i<20;i++) assert.equal(engine.asciiMode,false);
  assert.equal(reads,1,"20 idle/direct-text mode checks need one bridge read");
  for (let i=0;i<20;i++) {
    assert.equal(engine.asciiMode,current);
    engine.processKey(97);
    assert.equal(engine.asciiMode,current);
  }
  assert.equal(reads,21,"before/after 20 ordinary native keys: 40 reads become 21 including warm-up");
  engine.selectCandidate(0); assert.equal(engine.asciiMode,current);
  engine.selectCandidateOnCurrentPage(0); assert.equal(engine.asciiMode,current);
  engine.commitComposition(); assert.equal(engine.asciiMode,current);
  engine.clearComposition(); assert.equal(engine.asciiMode,current);
  engine.toggleAsciiMode(); assert.equal(engine.asciiMode,current);
  engine.selectSchema("other"); assert.equal(engine.asciiMode,current);
});

test("synchronous haptic bridge uses no timers, promises or retained native players", () => {
  const source = fs.readFileSync(path.join(root, "keyboard/feedback/haptics.ts"), "utf8");
  assert.doesNotMatch(source, /\bsetTimeout\s*\(|\bPromise\s*\.|\bawait\b/);
  assert.doesNotMatch(source, /new HapticEngine\(|\.makePlayer\(|\.startAsync\(/);
  assert.match(source, /MIN_FEEDBACK_INTERVAL_MS = 48/);
});

function mockTraceStorage() {
  const map = new Map();
  const counters = { reads: 0, writes: 0 };
  const Storage = {
    get(key, opts) {
      assert.equal(opts.shared, true);
      counters.reads++;
      return map.get(key) ?? null;
    },
    set(key, value, opts) {
      assert.equal(opts.shared, true);
      counters.writes++;
      map.set(key, value);
      return true;
    }
  };
  return { map, counters, Storage };
}

test("startup trace is disabled by default, with zero events and no writes", () => {
  const env = mockTraceStorage();
  const { createStartupTrace, STARTUP_TRACE_LAST_KEY } =
    load("keyboard/runtime/StartupTrace.ts",
      ["createStartupTrace", "STARTUP_TRACE_LAST_KEY"], { Storage: env.Storage });
  assert.equal(createStartupTrace(), null);
  assert.equal(env.counters.reads, 1);
  assert.equal(env.counters.writes, 0);
  assert.equal(env.map.has(STARTUP_TRACE_LAST_KEY), false);
});

test("startup trace writes exactly once on ready, with safe timing records", () => {
  const env = mockTraceStorage();
  let time = 1000;
  const clock = { now: () => time };
  const exports = load("keyboard/runtime/StartupTrace.ts", [
    "STARTUP_TRACE_ENABLED_KEY", "STARTUP_TRACE_LAST_KEY",
    "createStartupTrace", "readLastStartupTrace", "setStartupTraceEnabled",
    "clearLastStartupTrace", "isStartupTraceEnabled"
  ], { Storage: env.Storage, performance: clock });
  assert.equal(exports.setStartupTraceEnabled(true), true);
  assert.equal(exports.isStartupTraceEnabled(), true);
  const trace = exports.createStartupTrace();
  trace.setLayout("qwerty");
  trace.mark("ui.settings.begin");
  time += 12.24;
  trace.mark("ui.settings.end");
  time += 34.32;
  trace.mark("rime.runtimeReady");
  trace.finish("ready");
  trace.mark("ignoredAfterFinish");
  trace.finish("cancelled");
  const latest = exports.readLastStartupTrace();
  assert.equal(latest.version, 1);
  assert.equal(latest.layout, "qwerty");
  assert.equal(latest.outcome, "ready");
  assert.equal(latest.marks.length, 4);
  assert.deepEqual(Array.from(latest.marks, e => e.phase), [
    "ui.settings.begin", "ui.settings.end", "rime.runtimeReady", "startup.ready"
  ]);
  assert.equal(latest.marks[0].elapsedMs, 0);
  assert.equal(latest.marks[1].elapsedMs, 12.2);
  assert.equal(latest.marks[2].elapsedMs, 46.6);
  assert.equal(env.counters.writes, 2);
  assert.equal(JSON.stringify(latest).includes("preedit"), false);
  assert.equal(JSON.stringify(latest).includes("candidate"), false);
  assert.equal(exports.clearLastStartupTrace(), true);
  assert.equal(exports.readLastStartupTrace(), null);
});

test("startup trace handles cancellation, storage failures, and bounds retained events", () => {
  const env = mockTraceStorage();
  env.map.set("rime_keyboard_startup_trace_enabled_v1", true);
  const { createStartupTrace, readLastStartupTrace } =
    load("keyboard/runtime/StartupTrace.ts",
      ["createStartupTrace", "readLastStartupTrace"], { Storage: env.Storage });
  const trace = createStartupTrace();
  trace.setLayout("t9");
  for (let i = 0; i < 100; i++) trace.mark("rime.schemas.begin");
  trace.finish("cancelled");
  const stored = readLastStartupTrace();
  assert.equal(stored.outcome, "cancelled");
  assert.equal(stored.marks.length, 48);
  assert.ok(stored.marks.every(item => item.phase.length <= 64));
  const noStorage = load("keyboard/runtime/StartupTrace.ts",
    ["createStartupTrace", "setStartupTraceEnabled", "readLastStartupTrace"],
    { Storage: { get() { throw Error("Unavailable"); }, set() { throw Error("Unavailable"); } } });
  assert.equal(noStorage.createStartupTrace(), null);
  assert.equal(noStorage.setStartupTraceEnabled(true), false);
  assert.equal(noStorage.readLastStartupTrace(), null);
});

test("startup view diagnostics remain decoupled from production UI and avoid first-paint claims", () => {
  const root = fs.readFileSync(path.join(__dirname, "../keyboard.tsx"), "utf8");
  const settings = fs.readFileSync(path.join(__dirname, "../ui/settings/SettingsHomePage.tsx"), "utf8");
  const diagnostics = fs.readFileSync(path.join(__dirname, "../ui/settings/StartupDiagnosticsPage.tsx"), "utf8");
  assert.match(root, /const startupTrace = createStartupTrace\(\)/);
  assert.match(root, /startupTrace\?\.mark\("ui\.present\.begin"\)/);
  assert.match(root, /startupTrace\?\.mark\("ui\.present\.return"\)/);
  assert.match(root, /startupTrace\?\.mark\("ui\.firstPublished"\)/);
  assert.match(root, /startupTrace\?\.finish\("ready"\)/);
  assert.match(root, /startupTrace\?\.finish\("error"\)/);
  assert.match(root, /startupTrace\?\.finish\("cancelled"\)/);
  assert.match(settings, /<NavigationLink title="性能诊断" destination=\{<StartupDiagnosticsPage \/>\} \/>/);
  assert.match(diagnostics, /呈现接口返回，不等于实际画面出现/);
  assert.doesNotMatch(diagnostics, /Clipboard|candidate\.text|preedit\.text/);
  assert.match(fs.readFileSync(path.join(__dirname, "../keyboard/runtime/RimeRuntimeCoordinator.ts"), "utf8"),
    /trace\?\.mark\("rime\.schemas\.begin"\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "../core/rime/T9BridgeRuntime.ts"), "utf8"),
    /trace\?\.mark\("t9\.fastpath"\)/);
});

test("native session timing is isolated from wrapper and records deployment status only when enabled", async () => {
  const events = [];
  const tracing = runtimeFixture({ isDeploying: true });
  const withTrace = await tracing.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang",
    startupTrace: { mark: name => events.push(name) }
  });
  withTrace.close();
  const stages = [
    "rime.deployStatus.beforeSchemas.busy",
    "rime.schemas.begin",
    "rime.schemas.end",
    "rime.deployStatus.beforeSession.busy",
    "rime.session.begin",
    "rime.session.native.begin",
    "rime.session.native.end",
    "rime.session.wrap.begin",
    "rime.session.wrap.end",
    "rime.session.end",
    "rime.schemaSelection.begin",
    "rime.runtimeReady"
  ];
  assert.deepEqual(events.filter(name => stages.includes(name)), stages);
  assert.equal(tracing.stats.sessions, 1);
  assert.equal(tracing.stats.closed, 1);
  assert.equal(tracing.stats.deploymentReads, 2);
  const withoutTrace = runtimeFixture();
  const normal = await withoutTrace.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang"
  });
  normal.close();
  assert.equal(withoutTrace.stats.sessions, 1);
  assert.equal(withoutTrace.stats.deploymentReads, 0);
});

test("warm Rime startup stages exclude setup and T9, cold startup includes setup", async () => {
  const phases = [];
  const warm = runtimeFixture();
  const warmEngine = await warm.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang",
    startupTrace: { mark: name => phases.push(name) }
  });
  warmEngine.close();
  assert.ok(phases.indexOf("rime.schemas.begin") < phases.indexOf("rime.schemas.end"));
  assert.ok(phases.indexOf("rime.session.begin") < phases.indexOf("rime.session.end"));
  assert.ok(phases.indexOf("rime.session.end") < phases.indexOf("rime.runtimeReady"));
  assert.ok(phases.includes("rime.setup.skipped"));
  assert.ok(!phases.some(name => name.startsWith("t9.")));
  const cold = runtimeFixture({ setupPending: true });
  const names = [];
  const pending = cold.prepareKeyboardRimeRuntime({
    chineseLayout: "qwerty", preferredSchemaId: "wanxiang",
    startupTrace: { mark: name => names.push(name) }
  });
  assert.deepEqual(names, ["rime.setup.begin"]);
  cold.resolveSetup();
  const coldEngine = await pending;
  coldEngine.close();
  assert.ok(names.indexOf("rime.setup.end") < names.indexOf("rime.schemas.begin"));
  assert.ok(names.includes("rime.runtimeReady"));
});

test("cancelled startup has no runtime ready milestone and closes no unused session", async () => {
  const events = [];
  const f = runtimeFixture({ setupPending: true });
  const waiting = f.prepareKeyboardRimeRuntime({
    chineseLayout: "t9", preferredSchemaId: "wanxiang_t9",
    isCancelled: f.isCancelled,
    startupTrace: { mark: name => events.push(name) }
  });
  f.setCancelled();
  f.resolveSetup();
  await assert.rejects(waiting);
  assert.deepEqual(events, ["rime.setup.begin", "rime.setup.end"]);
  assert.equal(f.stats.sessions, 0);
});

test("startup composition keeps the first key, subsequent space/delete and native order exactly once", () => {
  const { StartupInputBuffer } = load("keyboard/input/UnreadyInputFallback.ts", ["StartupInputBuffer"]);
  const q = new StartupInputBuffer();
  const character = text => ({ type: "character", text });
  const first = character("n");
  assert.equal(q.offer({ type: "space" }, false), false); // no composition: literal now
  assert.equal(q.offer(first, true), false); // ASCII host is ready without Rime
  assert.equal(q.offer(first, false), true);
  for (const cmd of [character("i"), {type:"backspace"}, {type:"rimeText",text:"hao"}, {type:"space"}])
    assert.equal(q.offer(cmd, false), true);
  const commands = []; q.drain(cmd => commands.push(cmd.type + (cmd.text || "")));
  q.drain(() => assert.fail("duplicate replay"));
  assert.deepEqual(commands, ["charactern","characteri","backspace","rimeTexthao","space"]);
  q.offer(character("a"), false); q.cancel(); q.drain(() => assert.fail("wrong host"));
  q.offer(character("b"), false); q.offer(character("c"), false); const replay = [];
  q.drain(cmd => { replay.push(cmd.text); q.cancel(); });
  assert.deepEqual(replay, ["b"]);
  const src = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
  for (const name of ["textDidChange","selectionDidChange"]) assert.ok(src.includes('addListener("'+name+'", onHostChange)'));
  assert.match(src, /onDisappear=\{\(\) => \{\s*cancelStartupInput\(\);\s*if \(utilityRef.current\) closeUtility\(undefined, false\)/);
  assert.ok(src.indexOf("controllerRef.current = new InputController") < src.indexOf("startupInput.drain("));
  assert.match(src, /input\.firstBeforeReady/);
});

test("actual keyboard dispatch replays startup letters through Rime, not stale host edits or duplicate commands", () => {
  const source=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const { StartupInputBuffer, executeUnreadyInputFallback }=load("keyboard/input/UnreadyInputFallback.ts",
    ["StartupInputBuffer","executeUnreadyInputFallback"]);
  const q=new StartupInputBuffer(),ref=current=>({current});
  const native=[], host=[], marks=[];
  const mode=ref(false), ctrl=ref(null);
  const scope=vm.createContext({
    touchDiagnosticsRef:ref(null), controllerRef:ctrl, rimeFailedRef:ref(false), hostAsciiRef:mode,
    startupInput:q, firstInputBeforeReadyRef:ref(false), activeStartupTraceRef:ref({mark:s=>marks.push(s)}), props:{},
    engineRef:ref(null), utilityRef:ref(null), utilityForCommand:()=>undefined, isHostCommand:cmd=>cmd.type==="nextKeyboard", cancelStartupInput:()=>q.cancel(),
    executeHostCommand:cmd=>{host.push(cmd.type)}, executeUnreadyInputFallback,
    editController:{insertTextReplacingSelectAll:s=>host.push(s),consumeSelectionForDeletion:()=>false},
    CustomKeyboard:{deleteBackward:()=>host.push("DELETE")}, shiftedRef:ref(false),capsLockedRef:ref(false),
    lastShiftTapRef:ref(0),compositionActiveRef:ref(false),asciiMode:false, surfaceLayer:"main",sync:{idle(){}}
  });
  const fn=source.slice(source.indexOf("  function dispatch(command:"),source.indexOf("  function moveSpaceDrag("));
  vm.runInContext(stripTypeScriptTypes(fn,{mode:"transform"})+"\nglobalThis.key=dispatch",scope);
  function ready(){ctrl.current={dispatch(cmd){native.push(cmd.text ?? cmd.type);return {skipPublish:true,shifted:false,capsLocked:false,lastShiftTapAt:0}}};
    q.drain(cmd=>scope.key(cmd,true));}
  scope.key({type:"character",text:"n"});scope.key({type:"character",text:"i"});
  scope.key({type:"backspace"});scope.key({type:"space"}); assert.deepEqual(host,[]);
  ready();assert.deepEqual(native,["n","i","backspace","space"]);assert.deepEqual(marks,["input.firstBeforeReady"]);
  ctrl.current=null; scope.key({type:"rimeText",text:"234"});scope.key({type:"nextKeyboard"});ready();
  assert.deepEqual(native,["n","i","backspace","space"]);assert.deepEqual(host,["nextKeyboard"]);
  ctrl.current=null;mode.current=true;scope.key({type:"character",text:"x"});ready();
  assert.deepEqual(host,["nextKeyboard","x"]);assert.equal(native.length,4);
});

test("expanded menu highlights the same native candidate across pages and retains original click identity", () => {
  const { highlightedOriginalIndex } = load("keyboard/runtime/CandidateViewStore.ts", ["highlightedOriginalIndex"]);
  assert.equal(highlightedOriginalIndex({candidates:[{originalIndex:5},{originalIndex:6}],highlightedIndex:1}),6);
  assert.equal(highlightedOriginalIndex({candidates:[],highlightedIndex:0}),-1);
  const src = fs.readFileSync(path.join(root,"keyboard/components/ExpandedCandidatePanel.tsx"),"utf8");
  assert.match(src, /entry.originalIndex === props.highlightedOriginalIndex/);
  assert.match(src, /candidateSelectedBackground/); assert.match(src, /candidateSelectedForeground/);
  assert.match(src, /props.onSelect\(entry.originalIndex\)/);
});

test("unready fallback passes only safe literal host actions during Rime startup", () => {
  const { executeUnreadyInputFallback: run } = load(
    "keyboard/input/UnreadyInputFallback.ts", ["executeUnreadyInputFallback"]);
  const actions = [];
  const host = {
    insertText: value => actions.push(["insert", value]),
    deleteBackward: () => actions.push(["delete"])
  };
  assert.equal(run({type:"character",text:"n"},false,host), false);
  assert.equal(run({type:"rimeText",text:"orc"},false,host), false);
  assert.equal(run({type:"toggleAscii"},false,host), false);
  assert.equal(run({type:"insertDirect",text:"1"},false,host), true);
  assert.equal(run({type:"insertLiteral",text:"+"},false,host), true);
  assert.equal(run({type:"space"},false,host), true);
  assert.equal(run({type:"return"},false,host), true);
  assert.equal(run({type:"backspace"},false,host), true);
  assert.deepEqual(actions,[["insert","1"],["insert","+"],["insert"," "],["insert","\n"],["delete"]]);
});
test("failed Rime switches to explicit QWERTY ASCII fallback; never leaks T9 shortcuts", () => {
  const { executeUnreadyInputFallback: run } = load(
    "keyboard/input/UnreadyInputFallback.ts", ["executeUnreadyInputFallback"]);
  const text = [];
  const host = { insertText: x => text.push(x), deleteBackward: () => text.push("<delete>") };
  assert.equal(run({type:"character",text:"h"},true,host),true);
  assert.equal(run({type:"rimeText",text:"t9-raw-shortcut"},true,host),false);
  assert.equal(run({type:"selectCandidateOnPage",index:2},true,host),false);
  assert.deepEqual(text,["h"]);
  const src = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  assert.match(src, /rimeFailedRef\.current = true;\s*syncAsciiMode\(true\)/);
  assert.match(src, /Rime 启动失败，已切换基础英文输入/);
});
test("native touch project contract matches Scripting 3.2.2 event phases and timing", () => {
  const src = fs.readFileSync(path.join(root,"keyboard/input/ScriptingNativeTouchTypes.ts"),"utf8");
  for (const field of ["touchId: string","sequence: number","startLocation: { x: number; y: number }",
    "location: { x: number; y: number }","translation: { width: number; height: number }",
    "velocity: { width: number; height: number }","timestamp: number",
    "receivedAt: number","dispatchAt: number","reason?: string"]) {
    assert.ok(src.includes(field),field);
  }
  assert.match(src,/onEvent: \(event: ScriptingNativeTouchEvent\) => void/);
  const keyview=fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  assert.match(keyview,/nativeTouchProps: ScriptingNativeTouchViewProps/);
  assert.doesNotMatch(keyview,/nativeTouchProps as any/);
});
test("F23 timing is strictly opt-in and does not change probe processing", () => {
  let time=100;
  const native={process:0,read:0};
  const session={
    currentSchema:{id:"wanxiang_t9"},
    processKey: () => { native.process++; return true; },
    getProperty: () => { native.read++; return "ni;na"; }
  };
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{
    T9_SCHEMA_ID:"wanxiang_t9",
    t9ProbeNow:()=> ++time
  });
  const engine=new RimeEngine(session);
  assert.deepEqual(Array.from(engine.queryT9PinyinOptions()),["ni","na"]);
  assert.equal(time,100,"disabled trace does not call performance clock");
  const seen=[];
  engine.setT9ProbeObserver(report=> seen.push(report));
  assert.deepEqual(Array.from(engine.queryT9PinyinOptions()),["ni","na"]);
  assert.equal(native.process,2);
  assert.equal(native.read,2);
  assert.equal(seen.length,1);
  assert.equal(seen[0].failed,false);
  assert.equal(seen[0].totalMs,3);
  assert.equal(seen[0].processMs,1);
  assert.equal(seen[0].propertyMs,1);
  assert.equal(seen[0].parseMs,1);
});
test("F23 diagnostics records aggregate timing only and flushes short sessions", () => {
  const values=new Map();
  const counts={writes:0};
  const Storage={
    get:(key)=>values.get(key)??null,
    set:(key,value)=>{ values.set(key,value);counts.writes++; return true; }
  };
  const {T9ProbeDiagnostics,createT9ProbeDiagnostics,isT9ProbeEnabled,
    setT9ProbeEnabled,readT9ProbeReport}=load("keyboard/runtime/T9ProbeDiagnostics.ts",
    ["T9ProbeDiagnostics","createT9ProbeDiagnostics","isT9ProbeEnabled",
     "setT9ProbeEnabled","readT9ProbeReport"],{Storage});
  assert.equal(isT9ProbeEnabled(),false);
  assert.equal(createT9ProbeDiagnostics(),null);
  assert.equal(setT9ProbeEnabled(true),true);
  const diag=createT9ProbeDiagnostics();
  assert.ok(diag);
  for(let i=0;i<32;i++)diag.record({processMs:1,propertyMs:2,parseMs:1,totalMs:4,failed:false});
  diag.flush();
  assert.equal(counts.writes,2); // control + aggregate checkpoint
  const report=readT9ProbeReport();
  assert.equal(report.count,32);
  assert.equal(report.totalMs,128);
  assert.equal(report.processMs,32);
  assert.equal(report.maxMs,4);
  assert.equal(report.failures,0);
  assert.equal("key" in report,false);
  assert.equal("text" in report,false);
  assert.equal("candidate" in report,false);
  diag.record({processMs:12,propertyMs:1,parseMs:1,totalMs:14,failed:true});
  diag.flush();
  assert.equal(readT9ProbeReport().slowCount,1);
  assert.equal(readT9ProbeReport().failures,1);
});

test("copied startup report includes all phases and accurate differences", () => {
  const { formatStartupTraceReport } = load("ui/settings/formatStartupTraceReport.ts", ["formatStartupTraceReport"]);
  const report = { version: 1, recordedAt: 1780000000000, layout: "t9", outcome: "ready", marks: [
    { phase: "ui.settings.begin", elapsedMs: 0 },
    { phase: "rime.setup.begin", elapsedMs: 14.7 },
    { phase: "rime.setup.end", elapsedMs: 80.2 },
    { phase: "startup.ready", elapsedMs: 90.4 }
  ] };
  const output = formatStartupTraceReport(report);
  assert.ok(output.includes("Rime 启动性能诊断报告"));
  assert.ok(output.includes("布局：九键"));
  assert.ok(output.includes("状态：可输入"));
  assert.ok(output.includes("JS 启动阶段累计：90.4 ms"));
  assert.ok(output.includes("rime.setup.end：累计 80.2 ms，本阶段 +65.5 ms"));
  assert.equal(output.split("\n").filter(line => line.includes("：累计 ") && line.includes("本阶段 +")).length, 4);
  assert.ok(output.includes("不含静态模块加载、系统键盘切换和屏幕首次绘制"));
});
test("cold-start report separates native Session constructor, JS wrapping, and deployment snapshot", () => {
  const { formatStartupTraceReport } = load("ui/settings/formatStartupTraceReport.ts", ["formatStartupTraceReport"]);
  const report = { version: 1, recordedAt: 1780000000000, layout: "t9", outcome: "ready", marks: [
    { phase: "ui.present.return", elapsedMs: 5 },
    { phase: "ui.effect.begin", elapsedMs: 122 },
    { phase: "rime.setup.begin", elapsedMs: 125 },
    { phase: "rime.setup.end", elapsedMs: 140 },
    { phase: "rime.deployStatus.beforeSchemas.idle", elapsedMs: 140 },
    { phase: "rime.schemas.begin", elapsedMs: 140 },
    { phase: "rime.schemas.end", elapsedMs: 212 },
    { phase: "rime.deployStatus.beforeSession.busy", elapsedMs: 213 },
    { phase: "rime.session.native.begin", elapsedMs: 218 },
    { phase: "rime.session.native.end", elapsedMs: 383 },
    { phase: "rime.session.wrap.begin", elapsedMs: 383 },
    { phase: "rime.session.wrap.end", elapsedMs: 384 },
    { phase: "startup.ready", elapsedMs: 389 }
  ] };
  const output = formatStartupTraceReport(report);
  assert.ok(output.includes("初始化路径：本次执行 Rime.setup"));
  assert.ok(output.includes("这不等同于判断 iOS 进程是否冷启动"));
  assert.ok(output.includes("部署状态采样：枚举前 未部署；Session 前 忙碌"));
  assert.ok(output.includes("Effect 调度等待 117 ms"));
  assert.ok(output.includes("Schema 枚举 72 ms"));
  assert.ok(output.includes("Session 构造调用（含 JS/原生桥接） 165 ms"));
  assert.ok(output.includes("Session JS 包装 1 ms"));
  assert.ok(!output.includes("wanxiang") && !output.includes("候选词："));
});

test("startup report handles cancelled and failed sessions with zero phases", () => {
  const { formatStartupTraceReport } = load("ui/settings/formatStartupTraceReport.ts", ["formatStartupTraceReport"]);
  const empty = { version: 1, recordedAt: 0, layout: "qwerty", outcome: "cancelled", marks: [] };
  assert.ok(formatStartupTraceReport(empty).includes("状态：提前关闭"));
  assert.ok(formatStartupTraceReport(empty).includes("JS 启动阶段累计：0 ms"));
  assert.ok(formatStartupTraceReport({ ...empty, outcome: "error", marks: [
    { phase: "startup.error", elapsedMs: 7.8 }
  ] }).includes("本阶段 +7.8 ms"));
});
test("one-tap diagnostic copy reads latest persisted trace and awaits pasteboard", () => {
  const source = fs.readFileSync(path.join(root, "ui/settings/StartupDiagnosticsPage.tsx"), "utf8");
  assert.ok(source.includes('title="一键复制完整诊断报告"'));
  assert.ok(source.includes("const latest = readLastStartupTrace();"));
  assert.ok(source.includes("await Pasteboard.setString(formatStartupTraceReport(latest));"));
  assert.ok(source.includes("复制失败"));
  assert.ok(source.includes("没有可复制的启动记录"));
});

test("auxiliary clipboard and common-phrase scroll panes expose continuous hit geometry", () => {
  const source = fs.readFileSync(path.join(root, "keyboard/components/AuxiliarySurfaceHost.tsx"), "utf8");
  assert.equal((source.match(/<ScrollView\b/g) || []).length, 3);
  assert.ok(source.includes('const HIT_SURFACE = "rgba(0,0,0,0.001)"'));
  assert.ok((source.match(/background=\{HIT_SURFACE as any\}\s+contentShape="rect"/g) || []).length >= 7,
    "scroll view, content and visual gaps must own transparent rectangular hit regions");
  assert.ok(source.includes("padding={{ bottom: index < clipboardItems.length - 1 ? 2 : 0 }}"));
  assert.ok(source.includes('frame={{ width: navigationWidth, height: hitTargetSize + 1, alignment: "leading" as any }}'));
  assert.ok(source.includes("padding={{ bottom: categoryIndex < categories.length - 1 ? 12 : 0 }}"));
  assert.ok(source.includes("padding={{ bottom: phraseIndex < category.phrases.length - 1 ? 6 : 0 }}"));
  assert.ok(source.includes('simultaneousGesture={DragGesture({ minDistance: 28, coordinateSpace: "local" })'));
  assert.doesNotMatch(source, /\s+gesture=\{DragGesture\(/);
  assert.ok(source.includes("onTapGesture={() => selectPhrase(phrase.text)}"));
  assert.ok(source.includes("onTapGesture={() => setSelectedCategoryId(category.id)}"));
  assert.ok(source.includes("if (horizontal && dx <= -deleteThreshold) props.onDelete()"));
});


test("toolbar visibility switch defaults on and migrates old preferences", () => {
  const { defaultToolbarPreferencesValue, normalizeToolbarPreferencesValue } =
    load("contracts/preferences.ts", [
      "defaultToolbarPreferencesValue", "normalizeToolbarPreferencesValue"
    ]);
  assert.equal(defaultToolbarPreferencesValue().showToolbar, true);
  const old = normalizeToolbarPreferencesValue({ items: ["copy", "paste"] });
  assert.equal(old.showToolbar, true);
  assert.deepEqual(Array.from(old.items), ["copy", "paste"]);
  const off = normalizeToolbarPreferencesValue({ ...old, showToolbar: false });
  assert.equal(off.showToolbar, false);
  assert.deepEqual(Array.from(off.items), ["copy", "paste"]);
  assert.equal(normalizeToolbarPreferencesValue({ showToolbar: false }).showToolbar, false);
  const dirty = normalizeToolbarPreferencesValue({
    showToolbar: false, items: ["copy", "copy", "invalid", "paste"]
  });
  assert.deepEqual(Array.from(dirty.items), ["copy", "paste"]);
  assert.equal(dirty.showToolbar, false);
  assert.equal(normalizeToolbarPreferencesValue({ items: [] }).showToolbar, true);
});

test("toolbar and candidates suppress iOS 26+ scroll-edge blur without disabling horizontal scroll", () => {
  for (const file of ["keyboard/toolbar/ToolbarStrip.tsx", "keyboard/components/CandidateBar.tsx"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert.match(source, /<ScrollView\s+scrollEdgeEffectHidden=\{true\}/);
    assert.match(source, /axes="horizontal"/);
    assert.match(source, /scrollIndicator="hidden"/);
    assert.doesNotMatch(source, /blur=\{/);
  }
});

test("candidate/status header is independent from idle toolbar preference", () => {
  const { resolveKeyboardHeaderMode } = load("keyboard/toolbar/headerMode.ts",
    ["resolveKeyboardHeaderMode"]);
  const idle = { ready: true, error: null, compositionActive: false, candidateCount: 0 };
  assert.equal(resolveKeyboardHeaderMode(idle), "toolbar");
  for (const candidateCount of [1, 2, 3, 12]) {
    assert.equal(resolveKeyboardHeaderMode({ ...idle, candidateCount }), "candidate");
  }
  assert.equal(resolveKeyboardHeaderMode({ ...idle, compositionActive: true }), "status");
  assert.equal(resolveKeyboardHeaderMode({ ...idle, ready: false }), "status");
  assert.equal(resolveKeyboardHeaderMode({ ...idle, error: "failure" }), "status");
});

test("keyboard viewport fitting keeps the candidate strip visible", () => {
  const { fitKeyboardLayoutToViewport, resolveKeyboardMetrics } =
    load("layout/metrics.ts", ["fitKeyboardLayoutToViewport", "resolveKeyboardMetrics"],
      { TOP_SURFACE_HEIGHT_MIN: 34 });
  const layout = { keyboardBodyHeight: 258, topSurfaceHeight: 56, requestedHeight: 332 };
  const geometry = {
    t9LeftColumn: { min: 40, max: 200, fraction: 0.19 },
    t9RightColumn: { min: 40, max: 90, fraction: 0.19 },
    numericLeftColumn: { min: 35, max: 75, fraction: 0.17 },
    numericRightColumn: { min: 35, max: 75, fraction: 0.17 }
  };
  assert.equal(fitKeyboardLayoutToViewport(layout, 0), layout);
  assert.equal(fitKeyboardLayoutToViewport(layout, 400), layout);
  for (const viewport of [180, 200, 240, 280, 320]) {
    const fitted = fitKeyboardLayoutToViewport(layout, viewport);
    const metrics = resolveKeyboardMetrics(390, fitted, geometry);
    assert.ok(fitted.requestedHeight <= viewport, "height must fit the host");
    assert.ok(metrics.candidateHeight >= 34, "candidate strip must remain present");
    assert.ok(metrics.bodyHeight + metrics.candidateHeight + 12 <= viewport);
  }
});

test("toolbar switch is persisted and does not change keyboard or candidate hit geometry", () => {
  const source = relative => fs.readFileSync(path.join(root, relative), "utf8");
  const rootSource = source("keyboard.tsx");
  const settings = source("ui/settings/KeyboardSettingsPage.tsx");
  const editor = source("ui/settings/ToolbarSettingsPage.tsx");
  const runtime = source("keyboard/runtime/KeyboardRuntimeSettings.ts");
  const bar = source("keyboard/components/CandidateBar.tsx");
  assert.match(settings, /title="显示工具栏（性能对照）"/);
  assert.match(settings, /toolbarPreferences = \{ \.\.\.current\.toolbarPreferences, showToolbar: value \}/);
  assert.match(settings, /onChanged=\{changeShowToolbar\}/);
  assert.match(editor, /toolbarPreferences: \{ \.\.\.current\.toolbarPreferences, items: currentIds \}/);
  assert.match(runtime, /showToolbar: settings\.toolbarPreferences\.showToolbar/);
  assert.match(rootSource, /const showToolbar = initialSettings\.showToolbar/);
  // An unmounted subscriber cannot receive candidates if the root's
  // candidate count is stale. Keep one live header independent of idle settings.
  assert.doesNotMatch(rootSource, /shouldRenderKeyboardHeader\(\{/);
  assert.match(rootSource, /<CandidateBarSubscriber[\s\S]*?showToolbar=\{showToolbar\}/);
  assert.match(rootSource, /const layout = fitKeyboardLayoutToViewport\(surfaceLayout, measuredHeight\)/);
  assert.match(rootSource, /alignment: "topLeading" as any/);
  assert.match(bar, /Rime 暂无候选词/);
  assert.match(bar, /工具栏已关闭（可在设置中开启）/);
  assert.match(bar, /<ToolbarStrip/);
  assert.doesNotMatch(bar, /props\.candidates\.slice\(0, 12\)/);
  assert.match(rootSource, /CustomKeyboard\.setToolbarVisible\(false\)/);
  assert.doesNotMatch(rootSource, /CustomKeyboard\.setToolbarVisible\(true\)/);
});

test("Rime engine caches schema identity and bridge capability between mutations", () => {
  let schemaReads = 0;
  let capabilityReads = 0;
  const session = {
    schemaId: "wanxiang_t9",
    get currentSchema() { schemaReads++; return { id: this.schemaId }; },
    context: { preedit: "", menu: null },
    commit: null,
    processKey() { return true; },
    getProperty(name) {
      if (name === "t9_bridge_batch_capability") capabilityReads++;
      return "v1";
    },
    getOption() { return false; },
    setOption() {},
    clearComposition() {},
    selectSchema(id) { this.schemaId = id; return true; }
  };
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    T9_SCHEMA_ID: "wanxiang_t9",
    KEY_DOWN: 1, KEY_ESCAPE: 2, KEY_PAGE_DOWN: 3, KEY_PAGE_UP: 4, KEY_UP: 5,
    t9ProbeNow: () => 0
  });
  const engine = new RimeEngine(session);
  // A publish transaction checks the schema repeatedly: one native read.
  assert.equal(engine.isT9BridgeTargetSchema(), true);
  assert.equal(engine.isT9BridgeTargetSchema(), true);
  assert.equal(engine.supportsT9ConstraintUndo(), true);
  assert.equal(engine.supportsT9ConstraintUndo(), true);
  assert.equal(schemaReads, 1);
  assert.equal(capabilityReads, 1);
  // An ordinary key may switch schemas inside Rime: cache must invalidate.
  session.schemaId = "wanxiang";
  engine.processKey(97);
  assert.equal(engine.isT9BridgeTargetSchema(), false);
  assert.equal(schemaReads, 2);
  // Explicit schema switch invalidates both caches.
  engine.selectSchema("wanxiang_t9");
  assert.equal(engine.isT9BridgeTargetSchema(), true);
  assert.equal(engine.supportsT9ConstraintUndo(), true);
  assert.equal(capabilityReads, 2);
});

test("T9 Lua normalization keeps a bounded cache and plain-pinyin fast path", () => {
  const asset = fs.readFileSync(path.join(root, "core/rime/T9BridgeAsset.ts"), "utf8");
  assert.match(asset, /local NORMALIZE_CACHE_LIMIT = 1024/);
  assert.ok(asset.includes('value:match("^[a-zv%s\']+$") == nil'));
  assert.match(asset, /NORMALIZE_CACHE\[key\] = result/);
  // The unresolved tail is computed once per filter run, not per candidate.
  assert.equal((asset.match(/unresolved_tail\(context, selected\)/g) || []).length >= 1, true);
  const filter = asset.slice(asset.indexOf("local function filter_func"));
  assert.equal((filter.match(/unresolved_tail\(/g) || []).length, 1);
});

test("old bridge answering ready without capability is not cached as capable", () => {
  const props = new Map();
  const session = {
    schemaId: "wanxiang_t9",
    get currentSchema() { return { id: this.schemaId }; },
    context: { preedit: "", menu: null },
    commit: null,
    // Old bridge: F23 consumed and ready published, capability never set.
    processKey() { props.set("t9_bridge_ready", "1"); return true; },
    getProperty(name) { return props.get(name) ?? ""; },
    setProperty(name, value) { props.set(name, value); },
    getOption() { return false; },
    setOption() {},
    clearComposition() {},
    selectSchema(id) { this.schemaId = id; return true; }
  };
  const { RimeEngine } = load("core/rime/RimeEngine.ts", ["RimeEngine"], {
    T9_SCHEMA_ID: "wanxiang_t9",
    KEY_DOWN: 1, KEY_ESCAPE: 2, KEY_PAGE_DOWN: 3, KEY_PAGE_UP: 4, KEY_UP: 5,
    t9ProbeNow: () => 0
  });
  const engine = new RimeEngine(session);
  assert.equal(engine.probeT9Bridge(), true);
  assert.equal(engine.supportsT9ConstraintUndo(), false);
  // A negative capability read must not poison the session: once a current
  // bridge publishes v1, the next check sees it without a schema switch.
  props.set("t9_bridge_batch_capability", "v1");
  assert.equal(engine.supportsT9ConstraintUndo(), true);
});

test("correction registration patches custom.yaml once and preserves existing patch entries", () => {
  const { ensureCorrectionRegistration } = load(
    "core/rime/CorrectionRuntime.ts",
    ["ensureCorrectionRegistration"],
    { Path: { join: (...parts) => parts.join("/"), dirname: (p) => p.split("/").slice(0, -1).join("/") },
      TYPO_CORRECTOR_LUA: "-- test asset", TYPO_CORRECTOR_FINGERPRINT:"5:abcd" }
  );
  const empty = ensureCorrectionRegistration("");
  assert.equal(empty.changed, true);
  assert.match(empty.text, /patch:\n {2}"engine\/translators\/@before 0": lua_translator@\*typo_corrector_v5_abcd\n/);
  assert.match(empty.text, /"engine\/filters\/@before 0": lua_filter@\*typo_corrector_v5_abcd\*preferred_filter\n/);
  const again = ensureCorrectionRegistration(empty.text);
  assert.equal(again.changed, false);
  assert.equal(again.text, empty.text);
  const existing = ensureCorrectionRegistration(
    "patch:\n  \"engine/translators/@before 0\": lua_translator@*other\n  translator/enable_correction: true\n"
  );
  assert.equal(existing.changed, true);
  assert.match(existing.text, /"engine\/translators\/@before 1": lua_translator@\*typo_corrector_v5_abcd/);
  assert.match(existing.text, /translator\/enable_correction: true/);
  assert.throws(
    () => ensureCorrectionRegistration("patch: { translator/enable_correction: true }\n"),
    /行内 patch/
  );
});

test("correction runtime is fail-open and wired only for qwerty layout", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const runtime = fs.readFileSync(path.join(root, "core/rime/CorrectionRuntime.ts"), "utf8");
  assert.match(runtime, /catch \{[\s\S]*ready: false, changed: false/);
  const coordinator = fs.readFileSync(
    path.join(root, "keyboard/runtime/RimeRuntimeCoordinator.ts"), "utf8");
  assert.match(coordinator, /chineseLayout === "qwerty"[\s\S]*prepareCorrectionRuntime/);
});

test("press-down speculative tap: eligibility and undo command plans", () => {
  const { speculativeTapCommand, commandsForSpeculativeResolution } =
    load("keyboard/input/keyActionResolver.ts",
      ["speculativeTapCommand", "commandsForSpeculativeResolution"]);
  const letter = {
    semantic: { kind: "letter", text: "q" },
    actions: { tap: { type: "character", text: "q" }, swipeUp: { type: "rimeText", text: "1" } }
  };
  assert.equal(JSON.stringify(speculativeTapCommand(letter)), JSON.stringify({ type: "character", text: "q" }));
  assert.equal(speculativeTapCommand({
    semantic: { kind: "space" }, actions: { tap: { type: "space" } }
  }), null);
  assert.equal(speculativeTapCommand({
    semantic: { kind: "letter", text: "q" },
    actions: { tap: { type: "rimeText", text: "onl" } }
  }), null);
  // Tap resolution: character already emitted on touch-down, emit nothing.
  assert.equal(
    commandsForSpeculativeResolution(letter.actions, { type: "gesture", gesture: "tap" }).length, 0);
  // Swipe/long-press: undo speculative character, then gesture command.
  assert.equal(
    JSON.stringify(commandsForSpeculativeResolution(letter.actions, { type: "gesture", gesture: "swipeUp" })),
    JSON.stringify([{ type: "backspace" }, { type: "rimeText", text: "1" }]));
  // Consumed/cancelled touch: undo only.
  assert.equal(
    JSON.stringify(commandsForSpeculativeResolution(letter.actions, { type: "consumed" })),
    JSON.stringify([{ type: "backspace" }]));
  assert.equal(
    JSON.stringify(commandsForSpeculativeResolution(letter.actions, { type: "none" })),
    JSON.stringify([{ type: "backspace" }]));
});

test("KeyView emits speculative tap on touch-down and resolves swipe at lock", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const keyView = fs.readFileSync(path.join(root, "keyboard/components/KeyView.tsx"), "utf8");
  assert.match(keyView, /machine\.begin\(\)[\s\S]*speculativeTapCommand\(definition\)/);
  assert.match(keyView, /snapshot\.state === "swipeLocked"[\s\S]*emitResolution\(\{ type: "gesture"/);
  assert.match(keyView, /cancelTouchWithoutCommit[\s\S]*undoSpeculativeTap\(\)/);
});


test("layout choice is saved first and never rolled back", () => {
  const page = fs.readFileSync(
    path.join(root, "ui/settings/SettingsHomePage.tsx"), "utf8");
  assert.doesNotMatch(page, /writeKeyboardSettings\(before\)/);
  assert.match(page, /已保存：/);
});

function layoutStorageFixture() {
  const disk = new Map();
  let stored = null, refuse = false, denyFile = false;
  const api = load("settings/keyboardSettings.ts", [
    "readKeyboardSettings", "readKeyboardSettingsSnapshot", "writeKeyboardSettings"
  ], {
    defaultKeyboardSettingsValue: () => ({ chineseLayout: "t9", schemes: { t9: "wanxiang_t9", qwerty: "" } }),
    normalizeKeyboardSettingsValue: x => JSON.parse(JSON.stringify(x)),
    ...load("contracts/preferences.ts",["normalizeKeyActionPreferencesValue","normalizeT9CustomKeyPreferencesValue","normalizeKeyboardLayoutPreferencesValue"],
      load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"])),
    Storage: {
      get: (_, opts) => opts?.shared ? stored : null,
      set: (_, value, opts) => {
        if (refuse || !opts?.shared) return false;
        stored = value;
        return true;
      }
    },
    FileManager: {
      appGroupDocumentsDirectory: "/shared",
      readAsStringSync: p => { if (denyFile) throw Error("blocked"); return disk.get(p); },
      writeAsStringSync: (p, value) => { if (denyFile) throw Error("blocked"); disk.set(p, value); }
    }
  });
  return { ...api, disk, get: () => stored, restore: x => { stored = x; },
    refuse: () => { refuse = true; }, blockFile: () => { denyFile = true; } };
}

test("a stale extension snapshot picks up the selected Chinese layout and its scheme in both directions", () => {
  const f = layoutStorageFixture();
  const q = { chineseLayout: "qwerty", schemes: { t9: "wanxiang_t9", qwerty: "wanxiang" }, custom: "private" };
  assert.equal(f.writeKeyboardSettings(q), true);
  const old = f.get();
  assert.equal(f.writeKeyboardSettings({ ...q, chineseLayout: "t9" }), true);
  const t9 = f.get();
  f.restore(old);
  assert.equal(f.readKeyboardSettings().chineseLayout, "t9");
  assert.equal(f.writeKeyboardSettings({ ...q, schemes: { ...q.schemes, qwerty: "wanxiang_lite" } }), true);
  f.restore(t9);
  const fresh = f.readKeyboardSettings();
  assert.equal(fresh.chineseLayout, "qwerty");
  assert.equal(fresh.schemes.qwerty, "wanxiang_lite");
  assert.equal(f.disk.size, 1);
  assert.ok(![...f.disk.values()][0].includes("private"));
  f.refuse();
  assert.equal(f.writeKeyboardSettings({ ...q, chineseLayout: "t9" }), false);
  assert.equal(f.readKeyboardSettings().chineseLayout, "qwerty");
});

test("corrupt or inaccessible layout file cannot override a successful Storage save", () => {
  const f = layoutStorageFixture();
  assert.equal(f.readKeyboardSettingsSnapshot(), null);
  const q = { chineseLayout: "qwerty", schemes: { t9: "wanxiang_t9", qwerty: "wanxiang" } };
  f.restore({ __rime_script_storage_v1__: true, v: q });
  assert.equal(f.readKeyboardSettings().chineseLayout, "qwerty");
  assert.ok(f.writeKeyboardSettings(q));
  const [path, oldFile] = [...f.disk][0];
  f.disk.set(path, "{");
  assert.equal(f.readKeyboardSettings().chineseLayout, "qwerty");
  assert.ok(f.writeKeyboardSettings({ ...q, chineseLayout: "t9" }));
  f.disk.set(path, oldFile);
  assert.equal(f.readKeyboardSettings().chineseLayout, "t9");
  f.blockFile();
  assert.ok(f.writeKeyboardSettings(q));
  assert.equal(f.readKeyboardSettings().chineseLayout, "qwerty");
  assert.ok(f.writeKeyboardSettings({ ...q, chineseLayout: "t9" }));
  assert.equal(f.readKeyboardSettings().chineseLayout, "t9");
});

test("reused keyboard refreshes on appearance or resume, defers composition and rejects stale reads", () => {
  const { createLayoutSync } = load("keyboard/runtime/LayoutSync.ts", ["createLayoutSync"]);
  const q = { chineseLayout: "qwerty", preferredSchemaId: "wanxiang", revision: 1 };
  const t = { chineseLayout: "t9", preferredSchemaId: "wanxiang_t9", revision: 2 };
  let value = q, reads = 0, composing = false, time = 1000;
  const changes = [];
  const sync = createLayoutSync(q, () => { reads++; return value; }, () => composing,
    next => changes.push(next), () => time);
  sync.appear();
  for (let i = 0; i < 50; i++) { time += 100; sync.hostEvent(); }
  assert.equal(reads, 1);
  value = t;
  sync.appear();
  sync.appear();
  assert.deepEqual(changes, [t]);
  value = q;
  sync.appear();
  assert.deepEqual(changes, [t]);
  composing = true;
  value = { ...q, revision: 3 };
  time += 3000;
  sync.hostEvent();
  assert.equal(changes.length, 1);
  value = { ...q, preferredSchemaId: "wanxiang_lite", revision: 4 };
  composing = false;
  sync.idle();
  assert.deepEqual(changes, [t, value]);
  value = { ...q, revision: 5 };
  sync.appear();
  assert.equal(changes.length, 3);
  value = null;
  sync.appear();
  assert.equal(changes.length, 3);
});

test("a pending switch survives an old resume callback but is cancelled by a newer reversal", () => {
  const { createLayoutSync } = load("keyboard/runtime/LayoutSync.ts", ["createLayoutSync"]);
  const q = { chineseLayout: "qwerty", preferredSchemaId: "wanxiang", revision: 1 };
  const t = { chineseLayout: "t9", preferredSchemaId: "wanxiang_t9", revision: 2 };
  let saved = t, busy = true;
  const changes = [];
  const sync = createLayoutSync(q, () => saved, () => busy, x => changes.push(x));
  sync.appear();
  saved = q;
  busy = false;
  sync.idle();
  assert.deepEqual(changes, [t]);
  busy = true;
  saved = { ...q, revision: 3 };
  sync.appear();
  saved = { ...t, revision: 4 };
  sync.appear();
  busy = false;
  sync.idle();
  assert.deepEqual(changes, [t]);
});

test("cached extension observes haptics off/on and popup changes with the default QWERTY scheme", () => {
  const f = layoutStorageFixture();
  const prefs = (on) => ({ hapticsEnabled: on, keyPopupEnabled: on });
  const q = { chineseLayout: "qwerty", schemes: { t9: "wanxiang_t9", qwerty: "" },
    feedbackPreferences: prefs(true) };
  assert.ok(f.writeKeyboardSettings(q));
  const staleOn = f.get();
  assert.ok(f.writeKeyboardSettings({ ...q, feedbackPreferences: prefs(false) }));
  const staleOff = f.get();
  f.restore(staleOn);
  assert.deepEqual({ ...f.readKeyboardSettings().feedbackPreferences }, prefs(false));
  assert.ok(f.writeKeyboardSettings(q));
  f.restore(staleOff);
  assert.deepEqual({ ...f.readKeyboardSettings().feedbackPreferences }, prefs(true));
});

test("idle English letters insert immediately without fetching the native candidate context", () => {
  let peeks = 0;
  const engine = { asciiMode: true, peek: () => { peeks++; return { context: null, commit: null }; } };
  const { InputController } = load("core/input/InputController.ts", ["InputController"]);
  const ic = new InputController(engine);
  let out = "";
  for (const ch of "hello") {
    const effect = ic.dispatch({ type: "character", text: ch }, { ...state, idleAsciiView: true });
    out += effect.insertText;
    assert.equal(effect.skipPublish, true);
  }
  assert.equal(out, "hello");
  assert.equal(peeks, 0);
  const pending = ic.dispatch({ type: "character", text: "a" }, { ...state, shifted: true });
  assert.equal(pending.insertText, "A");
  assert.equal(pending.skipPublish, undefined);
  assert.equal(peeks, 1);
});


test("normal mixed ASCII editing leaves native candidates untouched and preserves shift and composition boundaries", () => {
  let peeks = 0, nativeModeReads = 0, nativeKeys = 0, ascii = true;
  let context = null;
  const engine = {
    get asciiMode() { nativeModeReads++; return ascii; },
    peek() { peeks++; return { context, commit: null }; },
    processKey() { nativeKeys++; return { context, commit: null, consumed: true }; }
  };
  const { InputController } = load("core/input/InputController.ts", ["InputController"],
    { KEY_SPACE: 32, KEY_BACKSPACE: 8, KEY_RETURN: 13 });
  const ic = new InputController(engine);
  const commands = [
    [{type:"character",text:"a"}, "A"],
    [{type:"space"}, " "],
    [{type:"insertDirect",text:"."}, "."],
    [{type:"insertLiteral",text:"!"}, "!"],
    [{type:"rimeText",text:"xyz"}, "xyz"],
    [{type:"return"}, "\n"],
    [{type:"backspace"}, undefined]
  ];
  for (const [command, expected] of commands) {
    const effect = ic.dispatch(command, { ...state, shifted:true, idleAsciiView:true });
    assert.equal(effect.insertText, expected);
    assert.equal(effect.skipPublish, true);
    assert.equal(Boolean(effect.deleteBackward),command.type==="backspace");
    assert.equal(effect.shifted,command.type!=="character");
  }
  assert.equal(peeks, 0);
  assert.equal(nativeModeReads, commands.length);
  assert.equal(nativeKeys, 0);
  // Native Rime has already changed mode before the host view rerenders.
  ascii = false;
  context = { preedit: "ni" };
  for (const command of [{type:"character",text:"a"}, {type:"space"}, {type:"backspace"}]) {
    assert.equal(ic.dispatch(command, { ...state, idleAsciiView:true }).skipPublish, undefined);
  }
  assert.equal(nativeKeys, 3);
  // Outstanding marked text must use the existing publish path.
  ascii = true;
  assert.equal(ic.dispatch({type:"space"}, { ...state, idleAsciiView:false }).skipPublish, undefined);
  assert.equal(peeks, 3);
});

test("actual root publishes composition via the store and only updates root state on mode transitions", () => {
  const src = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const take = (from, to) => src.slice(src.indexOf(from),src.indexOf(to,src.indexOf(from)));
  const body = take("  function publish(snapshot:", "\n  function dispatch(");
  const syncAsciiMode = take("  function syncAsciiMode(", "\n  const asciiMode");
  const { CandidateViewStore } = load("keyboard/runtime/CandidateViewStore.ts", ["CandidateViewStore"]);
  const { T9PinyinViewStore } = load("keyboard/runtime/T9PinyinViewStore.ts", ["T9PinyinViewStore"]);
  const { currentPageEntries } = load("core/rime/CandidateView.ts", ["currentPageEntries"]);
  const { applyRimeHostText } = load("keyboard/input/RimeHostTextBridge.ts", ["applyRimeHostText"]);
  const calls = [], host = [], order = [];
  const candidateStore = new CandidateViewStore();
  let candidateChanges = 0;
  candidateStore.subscribe(() => { candidateChanges++; order.push("candidates"); });
  const t9PinyinStore = new T9PinyinViewStore();
  let ascii = false;
  const engine = {
    get asciiMode(){ order.push("mode");return ascii },
    set asciiMode(v){ ascii=v },
    isT9BridgeTargetSchema(){ throw Error("26-key path queried nine-key schema") }
  };
  const scope = vm.createContext({
    engineRef:{current:engine}, selection:{chineseLayout:"qwerty"},
    touchDiagnosticsRef:{current:null}, expandedDirtyRef:{current:false},
    rimeAsciiModeRef:{current:false}, hostAsciiRef:{current:false},
    lastT9ActiveRef:{current:false}, markedTextActiveRef:{current:false},
    compositionActiveRef:{current:false}, candidateExpanded:false,
    appliedHostKindRef:{current:"normal"}, hostTraitsRef:{current:{kind:"normal"}},
    candidateStore, t9PinyinStore, currentPageEntries, applyRimeHostText,
    displayedPreeditCursor:(_s,cursor)=>cursor,
    CustomKeyboard:{setMarkedText(t){host.push(t); order.push("host")},unmarkText(){host.push("unmark")}},
    editController:{insertTextReplacingSelectAll(t){host.push(t)}},
    setCompositionActive(v){calls.push(["composition",v])},
    setCandidateActionCount(v){calls.push(["count",v])},
    setAsciiMode(v){calls.push(["ascii",v])},
    resetExpandedCandidates(){},
    sync:{idle(){}, noteLocalEdit(){}}
  });
  vm.runInContext(stripTypeScriptTypes(syncAsciiMode+"\n"+body+"\n globalThis.publishTest=publish", {mode:"transform"}),scope);
  for (let i=0;i<6;i++) {
    scope.publishTest({context:{preedit:"n"+"i".repeat(i),menu:{
      candidates:[0,1,2,3,4].map(j=>({text:"candidate-"+i+"-"+j})), highlightedIndex:0
    }},commit:null});
  }
  assert.deepEqual(calls,[], "composition and threshold changes stay off the root");
  assert.equal(candidateStore.getSnapshot().compositionActive,true);
  assert.equal(scope.compositionActiveRef.current,true);
  assert.equal(candidateChanges,6,"candidate bar still updates for each changed candidate list");
  assert.equal(host.length,6,"marked text still reaches host for each key");
  assert.deepEqual(order,Array.from({length:6},()=>["host","candidates","mode"]).flat(),"host always precedes candidate repaint");
  scope.publishTest({context:null,commit:"你"});
  assert.deepEqual(calls,[]);
  assert.equal(candidateStore.getSnapshot().compositionActive,false);
  assert.equal(scope.compositionActiveRef.current,false);
  assert.deepEqual(host.slice(-2),["你","unmark"]);
  engine.asciiMode=true;
  scope.publishTest({context:null,commit:null});
  scope.publishTest({context:null,commit:null});
  assert.deepEqual(calls.splice(-1),[["ascii",true]]);
  assert.equal(candidateChanges,7);
});


test("every accepted touch-down requests feedback and visual before synchronous output, exactly once", () => {
  const source = fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  const start = source.indexOf("        if (machine.begin()) {");
  const end = source.indexOf("\n        const activeDrag",start);
  for (const [ascii, speculative, expected] of [
    [true,true,["feedback","pressed","output"]],
    [false,true,["feedback","pressed","output"]],
    [true,false,["feedback","pressed"]]
  ]) {
    const trace = [];
    const scope = vm.createContext({
      machine:{begin:()=>true},
      speculativeResolvedRef:{current:false}, speculativeTapRef:{current:false},
      definition:{}, props:{asciiMode:ascii}, details:{}, correctedActionsRef:{current:undefined}, gapLetterAtRef:{current:null}, popupOverrideRef:{current:null},
      speculativeTapCommand:()=>speculative ? {type:"character", text:"q"} : null,
      onTouchStartRef:{current:()=>trace.push("feedback")},
      onCommandRef:{current:(_cmd, options)=>{assert.equal(options.feedback,false); assert.equal(options.speculation.phase,"begin"); assert.ok(options.speculation.token); trace.push("output")}},
      setPressedVisual:()=>trace.push("pressed"),
      activeHorizontalDragRef:{current:null},horizontalDragRef:{current:null},
      spaceDrag:{begin(){}}, scheduleLongPress(){}, scheduleBackspaceRepeatStart(){},
      backspaceRepeatConsumedRef:{current:false}
    });
    vm.runInContext(source.slice(start,end),scope);
    assert.deepEqual(trace,expected);
    assert.equal(Boolean(scope.speculativeTapRef.current),speculative);
  }
});


test("local text notifications do not run synchronous preference reads after typing pauses", () => {
  const { createLayoutSync } = load("keyboard/runtime/LayoutSync.ts", ["createLayoutSync"]);
  let now=1000, reads=0, updates=0;
  const initial={chineseLayout:"qwerty",preferredSchemaId:"test",revision:1};
  const sync=createLayoutSync(initial,()=>{reads++;return initial;},()=>false,()=>{updates++},()=>now);
  sync.appear();
  for(let i=0;i<20;i++){
    now+=900;
    sync.noteLocalEdit();
    sync.hostEvent();sync.hostEvent();
  }
  assert.equal(reads,1,"self-generated events do not reread settings during input");
  now+=900;sync.hostEvent();
  assert.equal(reads,2,"external focus remains a settings-refresh path");
  assert.equal(updates,0);
});

test("26-key opt-in stage histograms separate press delivery, JS, and host writes", () => {
  let clock=0;
  const mem=new Map();
  const { createT9ProbeDiagnostics, setT9ProbeEnabled, readT9ProbeReport } =
    load("keyboard/runtime/T9ProbeDiagnostics.ts",["createT9ProbeDiagnostics","setT9ProbeEnabled","readT9ProbeReport"],{
      performance:{now:()=>clock}, Storage:{get:k=>mem.get(k),set:(k,v)=>{mem.set(k,v);return true;}}
    });
  assert.equal(createT9ProbeDiagnostics(),null);
  setT9ProbeEnabled(true);const d=createT9ProbeDiagnostics();
  for(let i=0;i<40;i++){
    clock+=100;d.setNativePhase("began");clock+=2;
    d.markHostRequest();d.markHostRequest();d.setNativePhase(null);
    d.recordStage("hostWrite",i===39?17:1);
    d.recordTouch({phase:"began",deliveryMs:3,nativeMs:1,jsMs:4});
    d.recordTouch({phase:"ended",deliveryMs:1,nativeMs:2,jsMs:0.25});
  }
  d.flush();const r=readT9ProbeReport();
  assert.equal(r.stages.beganToHostRequest.count,40);
  assert.equal(r.stages.beganToHostRequest.p95UpperMs,2);
  assert.equal(r.stages.beganJS.p50UpperMs,4);
  assert.equal(r.stages.endedJS.p95UpperMs,0.25);
  assert.equal(r.stages.hostWrite.maxMs,17);
  assert.equal(r.stages.hostWrite.p95UpperMs,1);
  assert.equal(r.stages.beganDelivery.count,40);
  d.setNativePhase("spaceEnded"); clock+=3; d.markHostRequest();d.setNativePhase(null); // swipe/drag: exclude
  d.setNativePhase("spaceEnded"); d.markSpaceCommand();clock+=7;d.markHostRequest();d.markHostRequest();d.setNativePhase(null);
  d.setNativePhase("spaceEnded");d.markSpaceCommand();d.setNativePhase(null);d.markHostRequest(); // not a late outcome
  d.flush();const sp=readT9ProbeReport().stages.spaceEndedJSToHostRequest;
  assert.equal(sp.count,1);assert.equal(sp.maxMs,7);
});

test("input diagnostics saves one native key across cached process Storage and survives missing uptime fields", () => {
  const files=new Map();
  const path="/appgroup";
  const FileManager={appGroupDocumentsDirectory:path,
    readAsStringSync:p=>{if(!files.has(p))throw Error("not found");return files.get(p)},
    writeAsStringSync:(p,v)=>{files.set(p,v)}};
  const staleStorage={get:()=>false,set:()=>true};
  const names=["createT9ProbeDiagnostics","setT9ProbeEnabled","readT9ProbeReport","clearT9ProbeReport"];
  const app=load("keyboard/runtime/T9ProbeDiagnostics.ts",names,{FileManager,Storage:staleStorage});
  const ext=load("keyboard/runtime/T9ProbeDiagnostics.ts",names,{FileManager,Storage:staleStorage});
  assert.equal(ext.createT9ProbeDiagnostics(),null);
  assert.ok(app.setT9ProbeEnabled(true));
  const d=ext.createT9ProbeDiagnostics();
  assert.ok(d);
  d.recordStage("hostWrite",1);
  d.recordTouch({phase:"began",deliveryMs:NaN,nativeMs:NaN,jsMs:4});
  assert.equal(app.readT9ProbeReport().stages.beganJS.count,1);
  assert.equal(app.readT9ProbeReport().stages.hostWrite.count,1);
  assert.equal(app.readT9ProbeReport().stages.beganNative,undefined);
  assert.ok(app.clearT9ProbeReport());
  d.recordStage("hostWrite",2);d.flush();
  assert.equal(app.readT9ProbeReport(),null,"old extension cannot resurrect cleared values");
  const next=ext.createT9ProbeDiagnostics();
  next.recordStage("rimeDispatch",5);next.flush();
  assert.equal(app.readT9ProbeReport().stages.rimeDispatch.count,1,"stage-only session persists");
  assert.ok(app.setT9ProbeEnabled(false));
  next.recordStage("rimeDispatch",6);next.flush();
  assert.equal(app.readT9ProbeReport().stages.rimeDispatch.count,1);
  assert.equal(ext.createT9ProbeDiagnostics(),null);
});
test("one stage-only sample gets a first nonblocking checkpoint without an unmount",async () => {
  const values=new Map();
  const {createT9ProbeDiagnostics,setT9ProbeEnabled,readT9ProbeReport}=load(
    "keyboard/runtime/T9ProbeDiagnostics.ts",["createT9ProbeDiagnostics","setT9ProbeEnabled","readT9ProbeReport"],
    {Storage:{get:k=>values.get(k),set:(k,v)=>{values.set(k,v);return true;}}});
  setT9ProbeEnabled(true);const d=createT9ProbeDiagnostics();
  d.recordStage("hostWrite",1);
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(readT9ProbeReport().stages.hostWrite.count,1);
  d.dispose();
});

// A press-down letter already emitted its text. A later press on the same
// key may overlap its release: it must be accepted independently, and the
// older touch must not undo the new letter even if its release is lost.
test("same-key rapid down preserves both accepted letters and ignores the old release", () => {
  const timers = new Map(); let next = 0; const history = [];
  const { createNativeTouchAdapter } = load("keyboard/input/NativeTouchAdapter.ts", ["createNativeTouchAdapter"], {
    setTimeout: (fn, ms) => { const id = ++next; timers.set(id, {fn, ms}); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const adapter = createNativeTouchAdapter({
    began: e => history.push("down:" + e.touchId), moved: e => history.push("move:" + e.touchId),
    ended: e => history.push("end:" + e.touchId), cancelled: () => history.push("cancel"),
    settled: () => history.push("settle")
  });
  const receive = (touchId, phase) => adapter.receive({touchId, phase});
  receive("a", "began"); const oldWatchdog = Array.from(timers.values())[0].fn;
  receive("a", "began"); // duplicate must remain a no-op
  receive("b", "began"); oldWatchdog(); // stale expiry cannot settle the new owner
  receive("a", "moved"); receive("a", "cancelled");
  receive("b", "ended"); receive("a", "ended");
  assert.deepEqual(history, ["down:a", "settle", "down:b", "end:b"]);
  assert.equal(timers.size, 0);
  receive("c", "began"); Array.from(timers.values())[0].fn();
  receive("c", "ended"); receive("d", "began"); receive("d", "ended");
  assert.deepEqual(history.slice(-4), ["down:c", "settle", "down:d", "end:d"]);
  assert.equal(timers.size, 0);
});

test("speculative rollback owns only the latest queued input and never deletes a later letter", () => {
  const { dispatchKeyboardAction: dispatch, clearKeyboardActionQueue: clear } =
    load("keyboard/input/actionQueue.ts", ["dispatchKeyboardAction", "clearKeyboardActionQueue"]);
  let text = "";
  const a = {}, b = {}, c = {}, d = {};
  const begin = (token, s) => dispatch(() => { text += s }, {token, phase:"begin"});
  const resolve = (token, replacement = "") => dispatch(() => { text = text.slice(0,-1) + replacement }, {token, phase:"resolve"});
  begin(a, "a"); begin(b, "b"); resolve(a); // old A cancelled after B started
  assert.equal(text,"ab");
  resolve(b,"2"); // still-eligible swipe replaces precisely B
  assert.equal(text,"a2");
  resolve(b); // duplicate release cannot undo the replacement
  assert.equal(text,"a2");
  begin(c,"c"); dispatch(() => {text += " "}); resolve(c);
  assert.equal(text,"a2c "); // a newer space seals the previous press
  begin(d,"d"); clear(); resolve(d);
  assert.equal(text,"a2c d"); // keyboard generation change invalidates old ownership
});

test("real TypeScript checks the production mixed sync/async command batch", () => {
  const {spawnSync} = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "rime-command-"));
  const fixture = path.join(dir, "command.ts");
  try {
    const source = fs.readFileSync(path.join(root, "keyboard.tsx"), "utf8");
    const start = source.indexOf("  function executeKeyCommand(");
    const end = source.indexOf("\n  function pressT9Pinyin(", start);
    assert.ok(start >= 0 && end > start);
    const mod = file => JSON.stringify(path.join(root, file).replaceAll("\\", "/"));
    fs.writeFileSync(fixture, [
      `import {dispatchKeyboardAction, type TouchSpeculation} from ${mod("keyboard/input/actionQueue")};`,
      `import type {KeyboardCommand} from ${mod("contracts/action")};`,
      `import type {executeHostCommand} from ${mod("keyboard/toolbar/hostCommand")};`,
      "declare function dispatch(c: KeyboardCommand): ReturnType<typeof executeHostCommand>;",
      "declare const feedbackRef: {current: {hapticsEnabled: boolean}};",
      "declare function playKeyboardHaptic(enabled: boolean): void;",
      source.slice(start, end)
    ].join("\n"));
    // Same strict compiler across the new startup helper. These signatures
    // are the documented Scripting Rime API, not an assumed boolean/void.
    const coordinator=fs.readFileSync(path.join(root,"keyboard/runtime/RimeRuntimeCoordinator.ts"),"utf8");
    const early=path.join(dir,"early.ts");
    fs.writeFileSync(early,[
      "declare namespace Rime { const isSetUp: boolean; const isDeploying: boolean; function listSchemas(): Promise<{id:string;name:string}[]>; }",
      "interface StartupTrace {mark(name:string):void}",
      coordinator.slice(coordinator.indexOf("type RuntimeSchemas"),coordinator.indexOf("export type RimeRuntimeRequest"))
    ].join("\n"));
    const touchSource=fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
    const binding=path.join(dir,"touch-binding.ts");
    const bindingStart=touchSource.indexOf("          const ordinary = speculativeTapCommand(definition);");
    const bindingEnd=touchSource.indexOf("          setPressedVisual(true);",bindingStart);
    assert.ok(bindingStart>=0&&bindingEnd>bindingStart);
    fs.writeFileSync(binding,[
      `import type {KeyDefinition} from ${mod("contracts/key")};`,
      `import type {TouchIntentResolution,SwipeGesture} from ${mod("keyboard/input/TouchIntentMachine")};`,
      `import {speculativeTapCommand,commandsForSpeculativeResolution,commandForTouchResolution} from ${mod("keyboard/input/keyActionResolver")};`,
      "declare const CustomKeyboard:{readonly selectedText:string|null}; declare const props:{deferCharacterTap?:boolean};",
      "declare const definition:KeyDefinition, actionsRef:{current:KeyDefinition['actions']},correctedActionsRef:{current:KeyDefinition['actions']|undefined};",
      "declare const details:{startLocation?:{x:number;y:number}}, gapLetterAtRef:{current?: (point:{x:number;y:number})=>KeyDefinition|undefined},onTouchStartRef:{current?:()=>void},popupOverrideRef:{current:string|undefined};",
      touchSource.slice(bindingStart,bindingEnd),
      "declare const resolution:TouchIntentResolution;",
      touchSource.split("\n").find(line=>line.includes("supportsSwipe: (gesture)")).replace("supportsSwipe: (gesture)", "const supportsSwipe = (gesture:SwipeGesture)"),
      "commandsForSpeculativeResolution(correctedActionsRef.current ?? actionsRef.current, resolution);",
      "commandForTouchResolution(correctedActionsRef.current ?? actionsRef.current, resolution);"
    ].join("\n"));
    const geometry=path.join(dir,"surface-layout.ts");
    const layoutStart=source.indexOf("  const surfaceLayout = keyboardLayoutForSurface(");
    const layoutEnd=source.indexOf("  const [symbolCategory",layoutStart);
    const mainStart=source.indexOf("    const initialHostTraits = projectHostTraits(CustomKeyboard.traits);");
    const mainEnd=source.indexOf('    startupTrace?.mark("ui.layoutReady");',mainStart);
    assert.ok(layoutStart>=0&&layoutEnd>layoutStart&&mainStart>=0&&mainEnd>mainStart);
    fs.writeFileSync(geometry,[
      `import {keyboardLayoutForSurface,resolveKeyboardLayout,resolveKeyboardSurfaceLayouts,type KeyboardSurfaceLayouts} from ${mod("layout/metrics")};`,
      `import {projectHostTraits} from ${mod("keyboard/runtime/HostInputTraits")};`,
      `import type {SurfaceLayerId} from ${mod("contracts/action")};`,
      `import type {ChineseLayoutId,KeyboardRuntimeSettings} from ${mod("contracts/preferences")};`,
      `import type {KeyboardSkin} from ${mod("contracts/skin")};`,
      "declare const props:{layouts:KeyboardSurfaceLayouts,initialRequestedHeight:number},effectiveLayout:ChineseLayoutId,surfaceLayer:SurfaceLayerId;",
      "declare function useRef<T>(value:T):{current:T};declare function useEffect(effect:()=>void,deps:readonly unknown[]):void;",
      "declare const CustomKeyboard:{traits:{keyboardType?:unknown;returnKeyType?:unknown},requestHeight:(height:number)=>void};",
      "declare const initialSettings:KeyboardRuntimeSettings, skin:KeyboardSkin;",
      "function renderGeometry(){ const layouts=props.layouts;"+source.slice(layoutStart,layoutEnd)+"}",
      "function initialGeometry(){"+source.slice(mainStart,mainEnd)+"}",
      "declare const customKeyboardHeight:boolean,keyboardHeight:number,customToolbarHeight:boolean,toolbarHeight:number;",
      "declare const initial:{chineseLayout:ChineseLayoutId};",
      (()=>{const page=fs.readFileSync(path.join(root,"ui/settings/KeyboardSettingsPage.tsx"),"utf8");
        return page.slice(page.indexOf("  const layoutPreview = resolveKeyboardLayout("),page.indexOf("  function persistKeyboardPatch("));})()
    ].join("\n"));
    const flags = ["--noEmit", "--strict", "--target", "es2020", "--skipLibCheck", fixture, early, binding, geometry, path.join(root,"layout/hitGeometry.ts")];
    let result = spawnSync("tsc", flags, {encoding:"utf8"});
    if (result.error?.code === "ENOENT") {
      result = spawnSync("npx", ["--yes", "--package=typescript@5.9.3", "tsc", ...flags], {encoding:"utf8", timeout:90000});
    }
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test("speculative gesture replacement remains one FIFO transaction even for async host action", async () => {
  const source = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const start=source.indexOf("  function executeKeyCommand(");
  const end=source.indexOf("\n  function pressT9Pinyin(",start);
  const { dispatchKeyboardAction }=load("keyboard/input/actionQueue.ts",["dispatchKeyboardAction"]);
  const history=[]; let finish;
  const scope=vm.createContext({ dispatchKeyboardAction,
    dispatch(command){ history.push(command.type); if(command.type==="paste") return new Promise(r=>{finish=r}) },
    feedbackRef:{current:{hapticsEnabled:false}}, playKeyboardHaptic(){} });
  vm.runInContext(stripTypeScriptTypes(source.slice(start,end),{mode:"transform"})+
    "\nglobalThis.run=executeKeyCommand",scope);
  const token={};
  scope.run({type:"character",text:"a"},{feedback:false,speculation:{token,phase:"begin"}});
  scope.run([{type:"backspace"},{type:"paste"}],{feedback:false,speculation:{token,phase:"resolve"}});
  scope.run({type:"character",text:"b"},{feedback:false});
  assert.deepEqual(history,["character","backspace","paste"]);
  finish(); for(let i=0;i<6;i++) await Promise.resolve();
  assert.deepEqual(history,["character","backspace","paste","character"]);
});

test("input diagnostic distinguishes delivered, accepted, ignored, superseded, and successful native requests", () => {
  const store=new Map(); const {createT9ProbeDiagnostics,setT9ProbeEnabled,readT9ProbeReport}=load(
    "keyboard/runtime/T9ProbeDiagnostics.ts",["createT9ProbeDiagnostics","setT9ProbeEnabled","readT9ProbeReport"],{
      Storage:{get:k=>store.get(k),set:(k,v)=>{store.set(k,v);return true}}
    });
  setT9ProbeEnabled(true); const d=createT9ProbeDiagnostics();
  for(const disposition of ["accepted","ignored","superseded"]){
    d.recordTouch({phase:"began",deliveryMs:3,nativeMs:0.1,jsMs:2,disposition});
  }
  d.recordActivity("characterCommands"); d.recordActivity("characterCommands");
  d.recordActivity("hapticRequests"); d.recordActivity("hapticRequests");
  d.recordActivity("hapticNativeReturns"); d.recordActivity("hostTextRequests");
  d.setRimeVersion("1.19.0"); d.flush(); const r=readT9ProbeReport();
  assert.equal(r.touch.beganAccepted,2); assert.equal(r.touch.beganIgnored,1); assert.equal(r.touch.beganSuperseded,1);
  assert.equal(r.activity.characterCommands,2); assert.equal(r.activity.hapticRequests,2);
  assert.equal(r.activity.hapticNativeReturns,1); assert.equal(r.activity.hostTextRequests,1);
  assert.equal(r.rimeVersion,"1.19.0"); assert.ok(r.checkpoints.count>=1);
  assert.doesNotMatch(JSON.stringify(r),/touchId|候选|inputText/);
});

test("actual KeyView callbacks and queue preserve rapid alternating, overlapping, and same-key text", () => {
  const source=fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  const logic=stripTypeScriptTypes(source.slice(source.indexOf("  function emitResolution("),
    source.indexOf("  // Callback indirection")),{mode:"transform"});
  const keyboard=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const dispatchCode=stripTypeScriptTypes(keyboard.slice(keyboard.indexOf("  function executeKeyCommand("),
    keyboard.indexOf("\n  function pressT9Pinyin(")),{mode:"transform"});
  const { dispatchKeyboardAction }=load("keyboard/input/actionQueue.ts",["dispatchKeyboardAction"]);
  const { createNativeTouchAdapter }=load("keyboard/input/NativeTouchAdapter.ts",["createNativeTouchAdapter"]);
  const { createTouchIntentMachine }=load("keyboard/input/TouchIntentMachine.ts",["createTouchIntentMachine"]);
  const { createSpaceDragController }=load("keyboard/input/SpaceDragController.ts",["createSpaceDragController"]);
  const resolver=load("keyboard/input/keyActionResolver.ts",["speculativeTapCommand","commandForTouchResolution","commandsForSpeculativeResolution"]);
  let text="", feedback=0; const rootScope=vm.createContext({dispatchKeyboardAction,
    dispatch(c){ if(c.type==="backspace")text=text.slice(0,-1); else text+=c.text; },
    feedbackRef:{current:{hapticsEnabled:true}},playKeyboardHaptic(){feedback++}});
  vm.runInContext(dispatchCode+"\nglobalThis.run=executeKeyCommand;",rootScope);
  function key(label, landing){
    const definition={semantic:{kind:"letter"},actions:{tap:{type:"character",text:label},swipeUp:{type:"rimeText",text:"1"}}};
    const scope=vm.createContext({...resolver,definition,props:{repeatBackspace:false},correctedActionsRef:{current:undefined},gapLetterAtRef:{current:landing},popupOverrideRef:{current:undefined},
      machineRef:{current:createTouchIntentMachine()},spaceDragRef:{current:createSpaceDragController()},
      backspaceRepeatRef:{current:{stop(){}}},backspaceRepeatConsumedRef:{current:false},
      actionsRef:{current:definition.actions},speculativeTapRef:{current:null},speculativeResolvedRef:{current:false},
      activeHorizontalDragRef:{current:undefined},horizontalDragRef:{current:undefined},
      onCommandRef:{current:rootScope.run},onTouchStartRef:{current:()=>feedback++},
      dragTranslation:e=>({dx:e?.translation?.width||0,dy:e?.translation?.height||0}),
      setPressedVisual(){},stopBackspaceRepeat(){},clearLongPressTimer(){},clearBackspaceRepeatStartTimer(){},scheduleBackspaceRepeatStart(){},
      shouldCancelBackspaceRepeat:()=>false});
    vm.runInContext(logic+"\nglobalThis.callbacks={began:handleTouchChanged,moved:handleTouchChanged,ended:handleTouchEnded,cancelled:cancelTouchWithoutCommit,settled:settleAcceptedTouch};",scope);
    const adapter=createNativeTouchAdapter(scope.callbacks);
    return {receive:(touchId,phase,dy=0,startLocation)=>adapter.receive({touchId,phase,startLocation,translation:{width:0,height:dy}}),dispose:adapter.dispose};
  }
  const a=key("a"), b=key("b");
  for(let i=0;i<100;i++){
    a.receive(`a${i}`,"began");b.receive(`b${i}`,"began");a.receive(`a${i}`,"cancelled");b.receive(`b${i}`,"ended");
    a.receive(`aa${i}`,"began");a.receive(`ab${i}`,"began");a.receive(`aa${i}`,"ended");a.receive(`ab${i}`,"ended");
  }
  assert.equal(text,"abaa".repeat(100));assert.equal(feedback,400);
  a.receive("swipe","began");a.receive("swipe","moved",-60);a.receive("swipe","ended",-60);
  assert.equal(text,"abaa".repeat(100)+"1");assert.equal(feedback,401);
  let looks=0; text=""; feedback=0;
  const c=key("c",point=>{looks++;return point.y<0?{semantic:{kind:"letter"},actions:{tap:{type:"character",text:"d"},swipeUp:{type:"rimeText",text:"2"}}}:undefined;});
  c.receive("land","began",0,{x:4,y:-1}); assert.equal(text,"d"); assert.equal(feedback,1);
  c.receive("land","moved",2,{x:4,y:4});c.receive("land","ended",2);
  assert.equal(looks,1);assert.equal(text,"d");assert.equal(feedback,1);
  c.receive("missing","began");c.receive("missing","ended");assert.equal(text,"dc");
  c.receive("s","began",0,{x:4,y:-1});c.receive("s","moved",-60);c.receive("s","ended",-60);
  assert.equal(text,"dc2");assert.equal(looks,2);assert.equal(feedback,3);
  c.dispose();a.dispose();b.dispose();
});

test("all candidate labels grow without changing key sizes or row selection; blue highlight is legible", () => {
  const { packCandidateRows, candidateColumnCount } = load("core/rime/CandidateView.ts", ["packCandidateRows", "candidateColumnCount"]);
  const styles = [["defaultSkin", "DEFAULT_SKIN", 20], ["wechatSkin", "WECHAT_SKIN", 20],
    ["appleClassicSkin", "APPLE_CLASSIC_SKIN", 20], ["ios26Skin", "IOS26_SKIN", 21]];
  const luminance = rgb => rgb.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const channels = color => {
    const m = /^rgba\((\d+),(\d+),(\d+),1\)$/.exec(color);
    assert.ok(m, "contrast check needs opaque foreground and background"); return m.slice(1).map(Number);
  };
  const entries = ["你", "还有", "希望今天的长句候选可以正常显示", "最后"].map((text,i) => ({ originalIndex:17+i, candidate:{text} }));
  for (const [file, name, previous] of styles) {
    const skin = load("skin/" + file + ".ts", [name], { DEFAULT_KEYBOARD_LAYOUT:{topSurfaceHeight:56} })[name];
    assert.equal(skin.typography.candidate.fontSize, previous + 2);
    assert.equal(skin.typography.keys.candidate.fontSize, previous); // key faces stay unchanged
    assert.equal(skin.layoutDefaults.topSurfaceHeight, 56);
    for (const c of [skin.light,skin.dark]) {
      const [r,g,b] = channels(c.candidateSelectedBackground);
      assert.ok(b > g && g > r);
      const fg = luminance(channels(c.candidateSelectedForeground)), bg = luminance([r,g,b]);
      assert.ok((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05) >= 4.5);
    }
    for (const width of [320,393,430]) {
      const cols = candidateColumnCount(width);
      const rows = packCandidateRows(entries,width,skin.typography.candidate.fontSize,skin.visuals.expandedCandidateItemSpacing+12);
      const cells = Array.from(rows).flatMap(r => Array.from(r.cells));
      assert.deepEqual(cells.map(c=>c.entry.originalIndex),[17,18,19,20]);
      assert.ok(Array.from(rows).every(r=>r.usedSlots<=cols)); assert.equal(cells[2].slots,cols);
    }
  }
});


test("correction asset fingerprint is generated from the shipped string and preserves the marker fast path", async () => {
  const source=fs.readFileSync(path.join(root,"core/rime/CorrectionAsset.ts"),"utf8");
  const scope=vm.createContext({});
  vm.runInContext(source.replace(/\bexport\s+(?=const\b)/g,"")+
    "\nglobalThis.asset={lua:TYPO_CORRECTOR_LUA,fingerprint:TYPO_CORRECTOR_FINGERPRINT};",scope);
  let hash=2166136261;
  for(let i=0;i<scope.asset.lua.length;i++)
    hash=Math.imul(hash^scope.asset.lua.charCodeAt(i),16777619);
  assert.equal(scope.asset.fingerprint,`${scope.asset.lua.length}:${(hash>>>0).toString(16)}`,
    "run node scripts/rime输入法/tests/generate_correction_fingerprint.cjs after changing Lua");
  const stamp={size:123,modificationDate:456};
  let stats=0;
  const marker={version:3,asset:scope.asset.fingerprint,lua:stamp,customs:{wanxiang:stamp}};
  const { prepareCorrectionRuntime }=load("core/rime/CorrectionRuntime.ts",["prepareCorrectionRuntime"],{
    Path:{join:(...parts)=>parts.join("/"),dirname:p=>p.split("/").slice(0,-1).join("/")},
    Storage:{get:()=>marker},
    FileManager:{statSync:()=>{stats++;return stamp;}},
    Rime:{userDataDir:"/rime/user",sharedDataDir:"/rime/shared",deploy:()=>assert.fail("unchanged asset must not redeploy")},
    TYPO_CORRECTOR_FINGERPRINT:scope.asset.fingerprint,
    TYPO_CORRECTOR_LUA:{get length(){assert.fail("marker fast path must not scan Lua");}}
  });
  const result=await prepareCorrectionRuntime(["wanxiang"]);
  assert.equal(result.ready,true); assert.equal(result.changed,false); assert.equal(stats,2);
  // Changing the generated marker must still invalidate the old installation.
  marker.asset="other";
  assert.equal((await prepareCorrectionRuntime(["wanxiang"])).ready,false);
});
function replayDiagnosticClock(relative="keyboard/runtime/T9ProbeDiagnostics.ts") {
  let now=1000,seq=0,reportWrites=0,controlReads=0;
  const timers=new Map(),files=new Map(),writeTimes=[];
  const shared={
    appGroupDocumentsDirectory:"/appgroup",
    readAsStringSync(p){if(p.includes("enabled"))controlReads++;if(!files.has(p))throw Error("not found");return files.get(p)},
    writeAsStringSync(p,v){if(p.includes("last")) {reportWrites++;writeTimes.push(now);} files.set(p,v)}
  };
  const opts={FileManager:shared,performance:{now:()=>now},Date:{now:()=>now},
    setTimeout:(f,delay)=>{const id=++seq;timers.set(id,{f,at:now+delay});return id;},
    clearTimeout:id=>timers.delete(id)};
  const names=["createT9ProbeDiagnostics","setT9ProbeEnabled","readT9ProbeReport","clearT9ProbeReport"];
  const app=load(relative,names,opts),ext=load(relative,names,opts);
  app.setT9ProbeEnabled(true);
  const diag=ext.createT9ProbeDiagnostics();
  function advance(time){
    const target=now+time;
    for(;;){
      const next=[...timers].filter(([,v])=>v.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next)break;
      timers.delete(next[0]);now=next[1].at;next[1].f();
    }
    now=target;
  }
  function touch(phase){
    if(phase==="began"){diag.recordActivity("characterCommands");diag.recordStage("rimeDispatch",4);}
    diag.recordTouch({phase,deliveryMs:20,nativeMs:0.1,jsMs:4,disposition:phase==="began"?"accepted":undefined});
  }
  return {app,ext,diag,advance,touch,writeTimes,stats:()=>({reportWrites,controlReads,timers:timers.size})};
}
test("active typing batches diagnostic disk writes but preserves the first sample and bounded checkpoints", () => {
  const r=replayDiagnosticClock();
  r.touch("began");
  assert.equal(r.stats().reportWrites,1,"first sample remains synchronously visible cross-process");
  assert.equal(r.app.readT9ProbeReport().touch.beganAccepted,1);
  r.advance(40);r.touch("ended");
  // 240 keys, 100ms spacing: exercise the real recorder and fake only its clock/I/O.
  for(let i=1;i<240;i++){r.advance(60);r.touch("began");r.advance(40);r.touch("ended");}
  const beforeIdle=r.stats().reportWrites;
  assert.ok(beforeIdle<=18,`too many active-typing synchronous saves: ${beforeIdle}`);
  assert.ok(beforeIdle>=12,"continuous activity must not postpone all checkpoints");
  assert.ok(r.writeTimes.slice(1).every((at,i)=>at-r.writeTimes[i]<=1600),"no unbounded checkpoint postponement");
  r.advance(500);
  const saved=r.app.readT9ProbeReport();
  assert.equal(saved.touch.beganAccepted,240);assert.equal(saved.touch.count,480);
  assert.equal(saved.activity.characterCommands,240);
  assert.equal(saved.stages.rimeDispatch.count,240);
  assert.equal(r.stats().timers,0);
  r.diag.dispose();
});
test("short pause and explicit lifecycle flushes preserve whole diagnostic snapshots",()=>{
  const r=replayDiagnosticClock();
  r.touch("began");r.advance(40);r.touch("ended");
  r.advance(60);r.touch("began");r.advance(40);r.touch("ended");
  r.advance(499);
  assert.equal(r.stats().reportWrites,1,"no periodic I/O while still typing and before the idle interval");
  r.advance(1);
  assert.equal(r.app.readT9ProbeReport().touch.beganAccepted,2);
  r.touch("began");r.diag.dispose();
  assert.equal(r.app.readT9ProbeReport().touch.beganAccepted,3);
  assert.equal(r.stats().timers,0);
});
test("a queued checkpoint cannot revive cleared or disabled diagnostics",()=>{
  const r=replayDiagnosticClock();
  r.touch("began");r.advance(40);r.touch("ended");
  r.app.clearT9ProbeReport();r.advance(3000);
  assert.equal(r.app.readT9ProbeReport(),null);
  const next=r.ext.createT9ProbeDiagnostics();
  next.recordTouch({phase:"began",deliveryMs:20,nativeMs:0.1,jsMs:4,disposition:"accepted"});
  next.recordActivity("commands");r.app.setT9ProbeEnabled(false);r.advance(3000);
  const saved=r.app.readT9ProbeReport();
  assert.equal(saved.activity.commands,undefined,"old recorder cannot save after disabled");
  next.dispose();assert.equal(r.stats().timers,0);
});

test("an idle learned suggestion never steals a host space, literal, direct text or deletion", () => {
  const {InputController} = load("core/input/InputController.ts",["InputController"]);
  for(const [command,key,value] of [[{type:"space"},"insertText"," "],[{type:"insertDirect",text:"！"},"insertText","！"],[{type:"insertLiteral",text:"。"},"insertText","。"],[{type:"backspace"},"deleteBackward",true]]){
    let cleared=0;
    const blank={context:{preedit:"",menu:{candidates:[]}},commit:null};
    const e={asciiMode:false,peek:()=>({context:{preedit:"",menu:{candidates:[{text:"天气"}]}},commit:null}),clearComposition:()=>{cleared++;return blank;}};
    const out=new InputController(e).dispatch(command,{shifted:false,capsLocked:false,lastShiftTapAt:0});
    assert.equal(cleared,1);assert.equal(out[key],value);assert.equal(out.snapshot,blank);
  }
});


test("Lite fresh sessions enable prediction once; explicit off, reorder and post survive", () => {
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{T9_SCHEMA_ID:"wanxiang_t9"});
  for(const existing of [null,"user_predict_off","user_predict_reorder","user_predict_post"]){
    const options=new Set(existing?[existing]:[]);const writes=[];
    const session={getOption:k=>options.has(k),setOption:(k,v)=>{writes.push(k);if(v)options.add(k);}};
    const e=new RimeEngine(session);e.initializeLitePrediction();e.initializeLitePrediction();
    assert.deepEqual(writes,existing?[]:["user_predict_post"]);
  }
});

test("cold Lite commit → visible post menu → tapped host insert only once; native lists and later typing win", () => {
  const {NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES}=load("core/rime/PostCommitData.ts",["NEXT_WORD_BUCKETS","NEXT_WORD_CLASSES","NEXT_WORD_FRAMES"]);
  const {postCommitEntries}=load("core/rime/PostCommitSuggestions.ts",["postCommitEntries"],{NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES});
  const {resolveKeyboardHeaderMode}=load("keyboard/toolbar/headerMode.ts",["resolveKeyboardHeaderMode"]);
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const {currentPageEntries}=load("core/rime/CandidateView.ts",["currentPageEntries"]);
  const {applyRimeHostText}=load("keyboard/input/RimeHostTextBridge.ts",["applyRimeHostText"]);
  const {InputController}=load("core/input/InputController.ts",["InputController"],{KEY_SPACE:32});
  const src=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const take=(from,to)=>src.slice(src.indexOf(from),src.indexOf(to,src.indexOf(from)));
  const body=take("  function publish(snapshot:","\n  function dispatch(")+
    take("  function selectCandidate(index:","\n  function selectT9Pinyin(")+
    take("  function candidateMenuStillMatches(","\n  function toggleCandidateExpanded()");
  const store=new CandidateViewStore(), blank={context:null,commit:null};
  const engine={asciiMode:false,allowsLitePostPrediction:true,hasComposition:()=>false,
    peek:()=>blank, selectCandidate:()=>assert.fail("offline index passed to native"),
    processKey:code=>({consumed:true,commit:null,context:{preedit:String.fromCharCode(code),menu:{candidates:[{text:"天"}]}}})};
  const edit=[], ui={};let text="",marked="";
  const scope=vm.createContext({engineRef:{current:engine},utilityRef:{current:null},selection:{chineseLayout:"qwerty"},
    lastT9ActiveRef:{current:false},markedTextActiveRef:{current:false},compositionActiveRef:{current:false},
    hostAsciiRef:{current:false},candidateExpanded:false,candidateStore:store,
    currentPageEntries,postCommitEntries,applyRimeHostText,touchDiagnosticsRef:{current:null},
    t9PinyinStore:{getSnapshot:()=>({compositionActive:false})},displayedPreeditCursor:(_p,i)=>i,
    appliedHostKindRef:{current:"normal"},hostTraitsRef:{current:{kind:"normal"}}, sync:{idle(){},noteLocalEdit(){}},
    CustomKeyboard:{get textBeforeCursor(){return text},setMarkedText(t){marked=t},unmarkText(){text+=marked;marked=""}},
    editController:{insertTextReplacingSelectAll(t){text+=t;edit.push(t)}},
    expandedDirtyRef:{current:false},setExpandedCandidates:v=>ui.expanded=v,setExpandedRevision:v=>ui.revision=v,
    setExpandedHasMore:v=>ui.more=v,dispatchKeyboardAction:fn=>fn(),playKeyboardHaptic(){},
    feedbackRef:{current:{}},resetExpandedCandidates(){},syncAsciiMode(){} });
  vm.runInContext(stripTypeScriptTypes(body+"\nglobalThis.api={publish,selectCandidate,openExpandedCandidates,dismissPostCommitSuggestions,loadMoreStripCandidates}",{mode:"transform"}),scope);
  const {publish,selectCandidate,openExpandedCandidates,dismissPostCommitSuggestions,loadMoreStripCandidates}=scope.api;
  const items=()=>Array.from(store.getSnapshot().candidates,x=>x.candidate.text);
  publish({context:null,commit:"今天天气"});
  assert.equal(text,"今天天气");
  assert.deepEqual(items(),["很","不错","比","真","太"]); // longest matching corpus head, no rehearsal
  assert.equal(resolveKeyboardHeaderMode({ready:true,error:null,candidateCount:items().length,compositionActive:false}),"candidate");
  assert.equal(openExpandedCandidates(),false,"post-commit menu is closed instead of expanded");
  const revision=store.getSnapshot().revision;
  selectCandidate(-2,revision);selectCandidate(-2,revision);
  assert.equal(text,"今天天气不错");assert.deepEqual(edit,["今天天气","不错"]);
  assert.ok(items().length>0); // next click can chain
  const ctrl=new InputController(engine);
  const space=ctrl.dispatch({type:"space"},state);
  assert.equal(space.insertText," ");publish(space.snapshot);assert.deepEqual(items(),[]);
  publish({context:null,commit:"下班"});assert.deepEqual(items(),["后","前","了"]);
  const oldPick=store.getSnapshot().revision;
  const key=ctrl.dispatch({type:"character",text:"t"},state);publish(key.snapshot);
  assert.deepEqual(items(),["天"]);selectCandidate(-1,oldPick);assert.equal(marked,"t");
  publish({commit:"明天",context:{preedit:"",menu:{candidates:[{text:"我的原生续词"}]}}});
  assert.deepEqual(items(),["我的原生续词"]);assert.equal(store.getSnapshot().candidates[0].originalIndex,0);
  publish({context:null,commit:"今天天气"});const stale=store.getSnapshot().revision;
  text="另一个输入框";selectCandidate(-1,stale);assert.equal(text,"另一个输入框");assert.deepEqual(items(),[]);
  // Same final text must not lose its cold candidates at a commit boundary.
  const compose = word => {
    publish({context:{preedit:"x",cursorPos:1,menu:{candidates:[{text:word}]}},commit:null});
    publish({context:null,commit:word});
  };
  for (const [left, right] of [["今天","天气"],["图书","馆"],["圣诞","节"],["周","末"]]) {
    text=""; compose(left+right); const together=items();
    assert.ok(together.length>0);
    text=""; compose(left); compose(right);
    assert.deepEqual(items(),together,"split "+left+" + "+right);
    assert.equal(text,left+right);
  }
  text="";compose("图书");compose("。");compose("馆");assert.deepEqual(items(),[]);
  text="";compose("图书");text="另一个输入框";compose("馆");assert.deepEqual(items(),[]);
  text="";compose("图书");compose("馆");const oldContinuation=store.getSnapshot().revision;
  text="昨天的饭馆";selectCandidate(-1,oldContinuation);assert.equal(text,"昨天的饭馆");
  text="";compose("图书");publish({commit:"馆",context:{preedit:"",menu:{candidates:[{text:"原生候选"}]}}});
  assert.deepEqual(items(),["原生候选"]);
  // One native item used to suppress every offline suggestion.
  let cleared=0;
  engine.clearComposition=()=>{cleared++;return blank};
  const panel={preedit:"",menu:{candidates:[{text:"预报"},{text:"我的原生续词"}],isLastPage:true,pageNo:0}};
  text="";publish({commit:"天气",context:panel});
  assert.deepEqual(items(),["预报","我的原生续词","好","很","怎么样"]);
  assert.equal(panel.menu.candidates.length,2);
  const mixed=store.getSnapshot();
  assert.deepEqual(Array.from(mixed.candidates,x=>x.originalIndex),[0,1,-2,-3,-4]);
  assert.equal(openExpandedCandidates(),false,"mixed post-commit menu also stays in the horizontal strip");
  selectCandidate(-2,mixed.revision);selectCandidate(-2,mixed.revision);
  assert.equal(cleared,1);assert.equal(text,"天气好");
  text="";publish({commit:"天气",context:panel});
  const staleNative=store.getSnapshot().revision;
  text="其他位置";selectCandidate(0,staleNative);assert.equal(text,"其他位置");
  text="";publish({commit:"天气",context:panel});
  const nativePick=store.getSnapshot().revision;
  engine.selectCandidate=i=>{assert.equal(i,1);return {context:null,commit:"我的原生续词"}};
  selectCandidate(1,nativePick);assert.equal(text,"天气我的原生续词");assert.equal(cleared,1);
  const later={originalIndex:2,candidate:{text:"第三页也能滚到"}};
  for(const menu of [{...panel.menu,isLastPage:false},{...panel.menu,pageNo:1}]) {
    const ctx={preedit:"",menu};
    engine.peek=()=>({context:ctx,commit:null});
    engine.collectCandidateBatch=(limit,skip)=>({items:[{...later,originalIndex:skip}],hasMore:false});
    publish({commit:"天气",context:ctx});
    assert.deepEqual(items(),["预报","我的原生续词"],"multi-page native predictions do not run eager scans");
    loadMoreStripCandidates(store.getSnapshot().revision,items().length);
    assert.deepEqual(items(),menu.isLastPage===false?["预报","我的原生续词","第三页也能滚到"]:["预报","我的原生续词"]);
  }
  // Through the real pager, cross eighteen native predictions (greater than
  // the old twelve-item UI cap) without moving the native page/highlight.
  const Pager=load("core/rime/RimeEngine.ts",["RimeEngine"],{
    KEY_PAGE_DOWN:0xff56,KEY_PAGE_UP:0xff55,KEY_UP:0xff52,KEY_DOWN:0xff54,
    KEY_ESCAPE:0xff1b,T9_SCHEMA_ID:"wanxiang_t9"}).RimeEngine;
  const pagedFixture=createPagedRimeSession(18,5,0,2);
  const pager=new Pager(pagedFixture.session);
  engine.peek=()=>pager.peek();engine.collectCandidateBatch=(limit,skip)=>pager.collectCandidateBatch(limit,skip);
  publish({commit:"天气",context:pager.peek().context});
  assert.equal(items().length,5); assert.equal(pagedFixture.counts.pageDown,0);
  loadMoreStripCandidates(store.getSnapshot().revision,5);
  assert.equal(items().length,17); loadMoreStripCandidates(store.getSnapshot().revision,17);
  assert.deepEqual(items(),Array.from({length:18},(_,i)=>"第"+i));
  assert.deepEqual(pagedFixture.state(),{page:0,highlight:2});
  assert.equal(store.getSnapshot().highlightedIndex,2);
  engine.peek=()=>blank;
  text="";publish({commit:"天气",context:panel});
  engine.clearComposition=()=>({context:panel,commit:null});
  selectCandidate(-2,store.getSnapshot().revision);assert.equal(text,"天气");
  // Actual root close callback is guarded by the candidate revision and FIFO.
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{KEY_ESCAPE:0xff1b,T9_SCHEMA_ID:"wanxiang_t9"});
  let nativePanel=panel,escapeCalls=0,nativeClears=0;
  const nativeEngine=new RimeEngine({get context(){return nativePanel},get commit(){throw Error("close must never drain a commit")},
    clearComposition(){nativeClears++;nativePanel=null},processKey(key){assert.equal(key,0xff1b);escapeCalls++;return true}});
  engine.clearComposition=()=>nativeEngine.clearComposition();
  text="";publish({commit:"天气",context:panel});
  let closeRevision=store.getSnapshot().revision;
  dismissPostCommitSuggestions(closeRevision);
  assert.equal(text,"天气");assert.equal(marked,"");
  assert.equal(nativeClears,1);assert.equal(escapeCalls,1);assert.deepEqual(items(),[]);
  assert.equal(resolveKeyboardHeaderMode({ready:true,error:null,compositionActive:false,candidateCount:items().length}),"toolbar");
  publish({context:panel,commit:null});assert.deepEqual(items(),[],"even a stale native peek stays hidden");
  selectCandidate(0,closeRevision);assert.equal(text,"天气","stale candidate tap cannot write");
  publish({context:null,commit:"天气"});assert.ok(items().length>0);
  closeRevision=store.getSnapshot().revision;
  dismissPostCommitSuggestions(closeRevision);assert.equal(nativeClears,1,"offline-only dismissal must not touch native composition");
  assert.equal(text,"天气天气");assert.deepEqual(items(),[]);
  const closing=store.getSnapshot().revision;
  text="其他输入框";publish({context:panel,commit:null});assert.equal(store.getSnapshot().revision,closing);
  // Space, direct punctuation and continued input still use their ordinary path.
  for(const [cmd,want] of [[{type:"space"}," "],[{type:"insertLiteral",text:"。"},"。"]]){
    engine.peek=()=>({context:panel,commit:null});
    const effect=ctrl.dispatch(cmd,state);assert.equal(effect.insertText,want);
    publish(effect.snapshot);assert.deepEqual(items(),[]);
  }
  engine.peek=()=>blank;
  publish(ctrl.dispatch({type:"character",text:"t"},state).snapshot);
  assert.equal(marked,"t");assert.deepEqual(items(),["天"]);
  dismissPostCommitSuggestions(store.getSnapshot().revision);assert.deepEqual(items(),["天"]);
  publish({context:null,commit:"天气"});assert.ok(items().length>0);assert.equal(marked,"");
  // A queued X pressed before a different (identical-looking) commit is harmless.
  closeRevision=store.getSnapshot().revision;
  publish({context:null,commit:"天气"});
  const before=items();dismissPostCommitSuggestions(closeRevision);assert.deepEqual(items(),before);
  // Pure native, mixed and offline menus all restore after their next commit.
  const single={preedit:"",menu:{candidates:[{text:"原生唯一"}]}};
  publish({context:single,commit:"天气"});assert.deepEqual(items(),["原生唯一"]);
  scope.selection.chineseLayout="t9";const clearBefore=nativeClears;
  dismissPostCommitSuggestions(store.getSnapshot().revision);assert.equal(nativeClears,clearBefore);assert.deepEqual(items(),["原生唯一"]);
  scope.selection.chineseLayout="qwerty";nativePanel=single;
  dismissPostCommitSuggestions(store.getSnapshot().revision);assert.equal(nativeClears,clearBefore+1);assert.deepEqual(items(),[]);
  publish({context:single,commit:"天气"});assert.deepEqual(items(),["原生唯一"]);
  for(const ending of ["hello","中。","我\n","𠀀"]) assert.deepEqual(Array.from(postCommitEntries(ending)),[]);
  engine.allowsLitePostPrediction=false;publish({context:null,commit:"今天天气"});assert.deepEqual(items(),[]);
  engine.allowsLitePostPrediction=true;scope.hostAsciiRef.current=true;
  publish({context:null,commit:"今天天气"});assert.deepEqual(items(),[]);
});

test("Lite mode is shared across setting/extension and two negative modes never enable post suggestions", () => {
  const storage=new Map();const Storage={get:(k,o)=>{assert.ok(o.shared);return storage.get(k)},
    set:(k,v,o)=>{assert.ok(o.shared);storage.set(k,v)}};
  const {readLitePredictionMode,saveLitePredictionMode}=load("settings/litePrediction.ts",
    ["readLitePredictionMode","saveLitePredictionMode"],{Storage});
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{T9_SCHEMA_ID:"wanxiang_t9"});
  assert.equal(readLitePredictionMode(),"inherit");
  for(const mode of ["off","reorder","post","inherit"]){
    const flags=new Set(["user_predict_off"]);
    const e=new RimeEngine({getOption:k=>flags.has(k),setOption:(k,v)=>v?flags.add(k):flags.delete(k)});
    assert.ok(saveLitePredictionMode(mode));e.initializeLitePrediction(readLitePredictionMode());
    assert.equal(e.allowsLitePostPrediction,mode==="post");
    assert.deepEqual(Array.from(flags),["user_predict_"+(mode==="inherit"?"off":mode)]);
  }
});

test("installing the vendor predictor after an old correction fast-path marker wires it and redeploys only once", async () => {
  const dir="/rime/shared",user="/rime/user",custom=dir+"/wanxiang_lite.custom.yaml",lua=user+"/lua/typo_corrector_v3_abcd.lua";
  const paths=new Map([[dir,""],[user,""],[user+"/lua",""],[lua,"LUA"],[dir+"/wanxiang_lite.schema.yaml","schema:\n  schema_id: wanxiang_lite\n"],[custom,'patch:\n  "engine/translators/@before 0": lua_translator@*typo_corrector_v3_abcd\n  "engine/filters/@before 0": lua_filter@*typo_corrector_v3_abcd*preferred_filter\n']]);
  const stamp={size:123,modificationDate:456};let marker={version:3,asset:"3:abcd",lua:stamp,customs:{wanxiang_lite:stamp}},deploys=0;
  const {prepareCorrectionRuntime}=load("core/rime/CorrectionRuntime.ts",["prepareCorrectionRuntime"],{
    Path:{join:(...a)=>a.join("/"),dirname:p=>p.split("/").slice(0,-1).join("/")},
    Storage:{get:()=>marker,set:(_k,v)=>{marker=v}},FileManager:{
      statSync:p=>paths.has(p)?stamp:null,existsSync:p=>paths.has(p),readAsStringSync:p=>paths.get(p),
      writeAsStringSync:(p,v)=>paths.set(p,v)},Rime:{userDataDir:user,sharedDataDir:dir,deploy:()=>{deploys++}},
    TYPO_CORRECTOR_LUA:"LUA",TYPO_CORRECTOR_FINGERPRINT:"3:abcd"});
  assert.equal((await prepareCorrectionRuntime(["wanxiang_lite"])).changed,false);
  paths.set(dir+"/lua/wanxiang/user_predict.lua","-- vendor");
  const changed=await prepareCorrectionRuntime(["wanxiang_lite"]);
  assert.equal(changed.changed,true);
  assert.equal(await changed.confirm({getProperty:key=>key==="rime_typo_translator"?"*typo_corrector_v3_abcd":key==="rime_typo_filter"?"*typo_corrector_v3_abcd*preferred_filter":"ready"}),true);
  for(const part of ["*P","*T","*F"])assert.equal(paths.get(custom).split("wanxiang.user_predict"+part).length,2);
  assert.equal(marker.litePredictorInstalled,true);assert.equal(deploys,1);
  assert.equal((await prepareCorrectionRuntime(["wanxiang_lite"])).changed,false);assert.equal(deploys,1);
});

test("initial warm enumeration overlaps mount delay and is consumed once without pre-mount Session construction",async () => {
  const src=fs.readFileSync(path.join(root,"keyboard/runtime/RimeRuntimeCoordinator.ts"),"utf8");
  const events=[]; let schemasResolve;
  const Rime={ isSetUp:true,isDeploying:false,Session:class{constructor(){events.push("session");}close(){}},
    listSchemas(){events.push("enumerate"); return new Promise(resolve=>schemasResolve=resolve);} };
  const {createInitialSchemaPrefetch,prepareKeyboardRimeRuntime}=load("keyboard/runtime/RimeRuntimeCoordinator.ts",
    ["createInitialSchemaPrefetch","prepareKeyboardRimeRuntime"],{
      Rime,RimeEngine:class{constructor(s){this.s=s} get currentSchemaId(){return "wanxiang"}close(){this.s.close()}},
      listRuntimeSupportedRimeSchemes:items=>items,resolveSchemaForChineseLayout:()=>({id:"wanxiang"}),
      prepareCorrectionRuntime:async()=>({ready:true,changed:false})
    });
  const prefetch=createInitialSchemaPrefetch();
  prefetch.start(); await Promise.resolve();assert.deepEqual(events,["enumerate"]);
  schemasResolve([{id:"wanxiang"}]);await Promise.resolve();
  assert.deepEqual(events,["enumerate"],"do not construct a synchronous native session until the UI effect adopts preparation");
  const engine=await prepareKeyboardRimeRuntime({chineseLayout:"qwerty",preferredSchemaId:"wanxiang",initialSchemaPrefetch:prefetch});
  engine.close();
  assert.deepEqual(events,["enumerate","session"]);
  const keyboard=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  assert.ok(keyboard.indexOf("CustomKeyboard.present(<KeyboardRoot")<keyboard.indexOf("initialSchemaPrefetch.start()"));
});

test("one-shot prefetch yields to synchronous mount, cold setup, deployment and read errors", async () => {
  for (const mode of ["syncMount","cold","deploy","reject","cancel","secondLayout"]) {
    let list=0, sessions=0,closed=0,cancelled=false;
    const Rime={isSetUp:mode!=="cold",isDeploying:false,
      async setup(){this.isSetUp=true},
      Session:class{constructor(){sessions++}close(){closed++}},
      async listSchemas(){
        list++;
        if(mode==="reject"&&list===1)throw Error("failed speculative read");
        return [{id:"wanxiang"}]
      }};
    const {createInitialSchemaPrefetch,prepareKeyboardRimeRuntime,RimeRuntimeCancelled}=
      load("keyboard/runtime/RimeRuntimeCoordinator.ts",["createInitialSchemaPrefetch","prepareKeyboardRimeRuntime","RimeRuntimeCancelled"],{
      Rime,RimeEngine:class{constructor(s){this.s=s}get currentSchemaId(){return "wanxiang"}close(){this.s.close()}},
      listRuntimeSupportedRimeSchemes:items=>items,resolveSchemaForChineseLayout:()=>({id:"wanxiang"}),
      prepareCorrectionRuntime:async()=>({ready:true,changed:false})
    });
    const initialSchemaPrefetch=createInitialSchemaPrefetch();
    const request={chineseLayout:"qwerty",preferredSchemaId:"wanxiang",isCancelled:()=>cancelled,initialSchemaPrefetch};
    if(mode==="syncMount"){
      const pending=prepareKeyboardRimeRuntime(request);initialSchemaPrefetch.start();(await pending).close();
      assert.equal(list,1);assert.equal(sessions,1);continue;
    }
    initialSchemaPrefetch.start();
    await new Promise(resolve=>setImmediate(resolve));
    if(mode==="deploy") Rime.isDeploying=true;
    if(mode==="cancel"){
      cancelled=true;
      await assert.rejects(prepareKeyboardRimeRuntime(request),e=>e instanceof RimeRuntimeCancelled);
      assert.equal(sessions,0);continue;
    }
    (await prepareKeyboardRimeRuntime(request)).close();
    if(mode==="secondLayout"){(await prepareKeyboardRimeRuntime(request)).close();assert.equal(sessions,2);assert.equal(list,2);assert.equal(closed,2);}
    else assert.equal(list,["deploy","reject"].includes(mode)?2:1,mode);
  }
});

test("dismissal while the first speculative enumerate is pending does not allocate a native session", async()=>{
  let resolve;let sessions=0;let cancelled=false;
  const Rime={isSetUp:true,isDeploying:false,listSchemas:()=>new Promise(r=>{resolve=r}),
    Session:class{constructor(){sessions++}}};
  const {createInitialSchemaPrefetch,prepareKeyboardRimeRuntime,RimeRuntimeCancelled}=
    load("keyboard/runtime/RimeRuntimeCoordinator.ts",["createInitialSchemaPrefetch","prepareKeyboardRimeRuntime","RimeRuntimeCancelled"],{Rime});
  const initialSchemaPrefetch=createInitialSchemaPrefetch();
  initialSchemaPrefetch.start();await Promise.resolve();
  const pending=prepareKeyboardRimeRuntime({chineseLayout:"qwerty",preferredSchemaId:"wanxiang",initialSchemaPrefetch,isCancelled:()=>cancelled});
  cancelled=true;resolve([{id:"wanxiang"}]);
  await assert.rejects(pending,e=>e instanceof RimeRuntimeCancelled);assert.equal(sessions,0);
});

test("offline lookup prefers contiguous context only when a longer corpus head is possible", () => {
  const {NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES}=load("core/rime/PostCommitData.ts",["NEXT_WORD_BUCKETS","NEXT_WORD_CLASSES","NEXT_WORD_FRAMES"]);
  const {postCommitEntries}=load("core/rime/PostCommitSuggestions.ts",["postCommitEntries"],{NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES});
  const words=(commit,read)=>Array.from(postCommitEntries(commit,read),e=>e.candidate.text);
  let hostReads=0; const mustNotRead=()=>{ hostReads++; return null; };
  for(const x of ["。","英文。","hello"])assert.deepEqual(words(x,mustNotRead),[]);
  words("我准备去图书馆",mustNotRead);
  assert.equal(hostReads,0);
  assert.deepEqual(words("图书馆"),["里","在","的","学习","有"]);
  assert.equal(words("图书馆",()=>{hostReads++;return "我想去图书馆"})[0],"学习");
  assert.equal(hostReads,1);
  for (const read of [()=>null,()=>undefined,()=>"过时的上下文",()=>{throw Error("unavailable")}])
    assert.deepEqual(words("天气",read),words("天气"));
  assert.deepEqual(words("馆",()=>"图书。馆"),[]);
  assert.deepEqual(words("馆",()=>"图书 馆"),[]);
  for(const bucket of NEXT_WORD_BUCKETS)for(const line of bucket.split("\n")){
    const head=line.split(" ")[0];
    for(let i=1;i<head.length;i++)assert.deepEqual(words(head.slice(i),()=>head),words(head),head+"/"+i);
  }
});

test("pinyin ignores Shift and double taps, including the key following a queued character",()=>{
  const {InputController}=load("core/input/InputController.ts",["InputController"]);
  let keys="",ascii=false;
  const engine={get asciiMode(){return ascii},peek:()=>({context:null,commit:null}),
    processKey:k=>{keys+=String.fromCharCode(k);return {context:{preedit:keys},commit:null,consumed:true}}};
  const c=new InputController(engine);
  let s={...state};
  for(const [n,v] of [..."wo^^yong^iphonedazi"].entries()){
    const t=v==="^"?{type:"toggleShift"}:{type:"character",text:v};
    s=c.dispatch(t,{...s,composingChinese:!!keys},1000+n*50);
    assert.equal(s.shifted,false);assert.equal(s.capsLocked,false);
    if(v==="^")assert.equal(s.lastShiftTapAt,0);
  }
  assert.equal(keys,"woyongiphonedazi");
  const shift={type:"toggleShift"};
  const next=c.dispatch(shift,{...s,composingChinese:false},1980);
  assert.equal(next.shifted,true);assert.equal(next.capsLocked,false);
  ascii=true;
  const en=c.dispatch(shift,{...state},3000);
  assert.equal(c.dispatch({type:"character",text:"j"},en).insertText,"J");
  assert.equal(c.dispatch(shift,en,3200).capsLocked,true);
  const src=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  assert.match(src,/composingChinese: compositionActiveRef\.current && !hostAsciiRef\.current/);
});

test("offline collocations are specific to the committed word, with stable split-context ranking",()=>{
  const {NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES}=load("core/rime/PostCommitData.ts",["NEXT_WORD_BUCKETS","NEXT_WORD_CLASSES","NEXT_WORD_FRAMES"]);
  const {postCommitEntries}=load("core/rime/PostCommitSuggestions.ts",["postCommitEntries"],{NEXT_WORD_BUCKETS,NEXT_WORD_CLASSES,NEXT_WORD_FRAMES});
  const words=(s,before)=>Array.from(postCommitEntries(s,()=>before),x=>x.candidate.text);
  for(const [head,word] of [["天气","预报"],["苹果","手机"],["价格","便宜"],["信用","卡"],["微信","群"]]){
    assert.equal(words(head)[0],word);
    assert.deepEqual(words(head.slice(-1),head),words(head));
  }
  for (const bucket of NEXT_WORD_BUCKETS)for (const line of bucket.split("\n")){
    if(!line)continue;
    const [head,...items]=line.split(" ");
    assert.ok(items.length>0&&items.length<=5);
    assert.equal(new Set(items).size,items.length);
    assert.ok(!items.includes("汤姆"));
  }
});

test("post-commit ranking handles new noun contexts and punctuation without remembering input",()=>{
  const data=load("core/rime/PostCommitData.ts",["NEXT_WORD_BUCKETS","NEXT_WORD_CLASSES","NEXT_WORD_FRAMES"]);
  const {postCommitEntries}=load("core/rime/PostCommitSuggestions.ts",["postCommitEntries"],data);
  const words=(part,tail)=>Array.from(postCommitEntries(part,()=>tail),e=>e.candidate.text);
  const plain=words("手机");
  assert.equal(words("手机","我把手机")[0],"放在");
  assert.deepEqual(words("手机","我把。手机"),plain);
  assert.deepEqual(words("手机","我把手机"),words("我把手机"));
  assert.equal(postCommitEntries("手机",()=>"我把手机")[0].continuationAfter,"把手机");
  assert.deepEqual(words("手机","我把书"),plain);
  assert.notDeepEqual(words("现在","你现在"),words("现在","我现在"));
  for(const [key,values] of Object.entries(data.NEXT_WORD_FRAMES)){
    const [trigger,tag]=key.split(":");
    const sample=data.NEXT_WORD_CLASSES.flatMap(bucket=>bucket.split("\n")).find(x=>x.endsWith(" "+tag)).split(" ")[0];
    const full=trigger+sample;
    assert.ok(values.length<=2);
    for(let i=1;i<full.length;i++)assert.deepEqual(words(full.slice(i),full),words(full),full);
  }
});

test("26-key function gaps favor Z/M without moving faces or changing bottom controls", () => {
  const g=load("layout/hitGeometry.ts",["horizontalHitFrame","qwertyHitFrame"]);
  for(const [row, widths, weights] of [[2,[51,34,34,34,34,34,34,34,51],[-1.25,1.25,0,0,0,0,0,1.25,-1.25]], [3,[68,40,140,40,68],[0,0,0,0,0]]]) {
    let left=0,oldLeft=0;
    widths.forEach((width,i)=>{
      const old=g.horizontalHitFrame(i,widths.length,width,5);
      const next=g.qwertyHitFrame(row,i,widths.length,width,5);
      assert.equal(next.touchWidth-old.touchWidth, weights[i]);
      assert.equal(left+next.visualOffsetX,oldLeft+old.visualOffsetX);
      assert.ok(next.visualOffsetX>=0 && next.visualOffsetX+width<=next.touchWidth);
      oldLeft+=old.touchWidth;left+=next.touchWidth;
    });
    assert.equal(left,oldLeft);
  }
});

test("26-key gap landing chooses the nearer actual letter on down; visible faces never cross", () => {
  const {resolveKeyboardMetrics}=load("layout/metrics.ts",["resolveKeyboardMetrics"]);
  const {qwertyGapNeighbor}=load("layout/hitGeometry.ts",["qwertyGapNeighbor"]);
  const rule={min:25,max:60,fraction:.15};
  for(const width of [320,390,430,768]){
    const m=resolveKeyboardMetrics(width,{keyboardBodyHeight:212,topSurfaceHeight:44},{t9LeftColumn:rule,t9RightColumn:rule,numericLeftColumn:rule,numericRightColumn:rule});
    const w=m.letterWidth,h=m.keyHeight;
    // Below Q's right corner, still in Q's rectangular hit frame but A's centre is nearer.
    let p=qwertyGapNeighbor(m,0,0,w,h+2.9);
    assert.deepEqual(p && [p.row,p.column],[1,0]);
    for(const x of [0,w/2,w]) for(const y of [0,h/2,h]) assert.equal(qwertyGapNeighbor(m,0,0,x,y),undefined);
    assert.equal(qwertyGapNeighbor(m,0,0,w/2,-1),undefined);
    assert.equal(qwertyGapNeighbor(m,2,0,0,h+2.8),undefined);
    assert.equal(qwertyGapNeighbor(m,0,0,NaN,h+2.9),undefined);
  }
});

test("paired synthetic 26-key landing replay reports corrected and newly lost targets", () => {
  const {resolveKeyboardMetrics}=load("layout/metrics.ts",["resolveKeyboardMetrics"]);
  const g=load("layout/hitGeometry.ts",["horizontalHitFrame","qwertyHitFrame","verticalHitFrame","qwertyGapNeighbor"]);
  const rules={min:25,max:60,fraction:.15};
  let seed=0x95ac2be;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)+.5)/4294967296;
  // Intents precede point generation, not chosen by the new resolver. Spread is a synthetic stress model.
  const normal=()=>Math.sqrt(-2*Math.log(rand()))*Math.cos(2*Math.PI*rand());
  const out={};
  const tally=(group,old,now,intent)=>{
    const item=out[group]??={total:0,before:0,after:0,rescued:0,lost:0};
    item.total++;item.before+=+(old===intent);item.after+=+(now===intent);
    item.rescued+=+(now===intent&&old!==intent);item.lost+=+(now!==intent&&old===intent);
  };
  for(const viewport of [320,390,430,768]) for(const height of [212,258]){
    const m=resolveKeyboardMetrics(viewport,{keyboardBodyHeight:height,topSurfaceHeight:44},{t9LeftColumn:rules,t9RightColumn:rules,numericLeftColumn:rules,numericRightColumn:rules});
    const keys=[Array.from("qwertyuiop"),Array.from("asdfghjkl"),["Shift",...Array.from("zxcvbnm"),"Backspace"],["123",",","Space","Mode","Enter"]];
    const widths=[keys[0].map(()=>m.letterWidth),keys[1].map(()=>m.secondRowLetterWidth),keys[2].map((k,i)=>i===0||i===8?m.shiftWidth:m.thirdRowLetterWidth),Object.values(m.bottom)];
    const layout=(enhanced)=>{
      let top=0;
      return keys.map((row,r)=>{
        const vf=g.verticalHitFrame(r,4,m.keyHeight,m.rowSpacing);let left=0;
        const cells=row.map((k,i)=>{
          const inset=r===1?m.secondRowInset:0;
          const f=enhanced?g.qwertyHitFrame(r,i,row.length,widths[r][i],5,inset,inset):g.horizontalHitFrame(i,row.length,widths[r][i],5,inset,inset);
          const cell={k,r,i,l:left,t:top,right:left+f.touchWidth,bottom:top+vf.touchHeight,x:left+f.visualOffsetX,y:top+vf.visualOffsetY,w:widths[r][i]};
          left+=f.touchWidth;return cell;
        });top+=vf.touchHeight;return cells;
      });
    };
    const old=layout(false),cur=layout(true),resolve=(rows,x,y,dynamic)=>{
      const row=rows.find(r=>r[0].t<=y&&r[0].bottom>y);
      const cell=row?.find(c=>c.l<=x&&c.right>x);if(!cell)return "";
      if(dynamic&&/^[a-z]$/.test(cell.k)){
        const alt=g.qwertyGapNeighbor(m,cell.r,cell.i-(cell.r===2?1:0),x-cell.x,y-cell.y);
        if(alt)return keys[alt.row][alt.column+(alt.row===2?1:0)];
      }
      return cell.k;
    };
    for(const row of old) for(const c of row)for(let n=0;n<400;n++){
      // One physical finger spread for all targets (not bigger noise for wider function keys).
      const x=c.x+c.w/2+normal()*(m.letterWidth+5)*.29;
      const y=c.y+m.keyHeight/2+normal()*(m.keyHeight+6)*.29;
      const before=resolve(old,x,y,false),after=resolve(cur,x,y,true);
      const category=/^[a-z]$/.test(c.k)?"letters":c.k==="Space"?"space":"controls";
      tally(category,before,after,c.k);tally("all",before,after,c.k);
      if(["z","m","Shift","Backspace","Space","Mode",","].includes(c.k))tally("key:"+c.k,before,after,c.k);
      if(x>=c.x&&x<c.x+c.w&&y>=c.y&&y<c.y+m.keyHeight)assert.equal(after,c.k,"visible face misrouted");
    }
  }
  console.log("QWERTY_PAIRED_SYNTHETIC",JSON.stringify(out));
  assert.equal(out.all.total,105600);
  assert.ok(out.letters.after>out.letters.before);
  assert.ok(out.controls.lost>0,"report function-key tradeoff, do not hide it");
  assert.ok(out.all.after>out.all.before);
  for(const k of [",","Mode","Space"])assert.equal(out["key:"+k].before,out["key:"+k].after,k);

});

test("QWERTY gap owns the selected letter gestures until its physical touch ends", async () => {
  const source=fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  const logic=stripTypeScriptTypes(source.slice(source.indexOf("  function clearLongPressTimer("),
    source.indexOf("  // Callback indirection")),{mode:"transform"});
  const keyboard=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const dispatchCode=stripTypeScriptTypes(keyboard.slice(keyboard.indexOf("  function executeKeyCommand("),
    keyboard.indexOf("\n  function pressT9Pinyin(")),{mode:"transform"});
  const { dispatchKeyboardAction }=load("keyboard/input/actionQueue.ts",["dispatchKeyboardAction"]);
  let now=0, token=0, text="", feedback=0;
  const commands=[], timers=new Map();
  const setTimeout=(fn,ms)=>{const id=++token;timers.set(id,{at:now+ms,fn});return id};
  const clearTimeout=id=>timers.delete(id);
  function tick(ms){
    const end=now+ms;
    while(true){
      const entry=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!entry) break;
      const [id,t]=entry;timers.delete(id);now=t.at;t.fn();
    }
    now=end;
  }
  const timerGlobals={setTimeout,clearTimeout};
  const { createNativeTouchAdapter }=load("keyboard/input/NativeTouchAdapter.ts",["createNativeTouchAdapter"],timerGlobals);
  const touch=load("keyboard/input/TouchIntentMachine.ts",["createTouchIntentMachine","LONG_PRESS_DURATION"]);
  const repeat=load("keyboard/input/BackspaceRepeatController.ts",["createBackspaceRepeatController","shouldCancelBackspaceRepeat","BACKSPACE_LONG_PRESS_DURATION","BACKSPACE_REPEAT_SAFETY_DURATION"],timerGlobals);
  const resolver=load("keyboard/input/keyActionResolver.ts",["speculativeTapCommand","commandForTouchResolution","commandsForSpeculativeResolution"]);
  const { resolvedKeyActionMap }=load("keyboard/actions/defaultKeyActions.ts",["resolvedKeyActionMap"]);
  const { backspaceActionMap }=load("keyboard/actions/specialKeyActions.ts",["backspaceActionMap"]);
  const {resolveKeyboardMetrics}=load("layout/metrics.ts",["resolveKeyboardMetrics"]);
  const {qwertyGapNeighbor}=load("layout/hitGeometry.ts",["qwertyGapNeighbor"]);
  const rule={min:25,max:60,fraction:.15};
  const m=resolveKeyboardMetrics(430,{keyboardBodyHeight:172,topSurfaceHeight:56,qwerty:true},{t9LeftColumn:rule,t9RightColumn:rule,numericLeftColumn:rule,numericRightColumn:rule});
  const letters=["qwertyuiop","asdfghjkl","zxcvbnm"];
  const support=source.match(/supportsSwipe: (.*)\n/)[1];
  const makeLetter=(k,overrides={})=>({semantic:{kind:"letter",text:k},actions:resolvedKeyActionMap({type:"character",text:k},{qwerty:{["letter-"+k]:overrides}},"qwerty","letter-"+k)});
  const rootScope=vm.createContext({dispatchKeyboardAction,dispatch(c){
      commands.push(c.type);
      if(c.type==="backspace")text=text.slice(0,-1);
      else if(c.text!=null)text+=c.text;
    },feedbackRef:{current:{hapticsEnabled:true}},playKeyboardHaptic(){feedback++}});
  vm.runInContext(dispatchCode+"\nglobalThis.run=executeKeyCommand;",rootScope);
  const ref=current=>({current});
  function create(definition,landing){
    const isBackspace=definition.actions.tap.type==="backspace";
    const scope=vm.createContext({...timerGlobals,...touch,...repeat,...resolver,definition,CustomKeyboard:{selectedText:null},props:{repeatBackspace:isBackspace},
      actionsRef:ref(definition.actions), correctedActionsRef:ref(undefined),
      gapLetterAtRef:ref(landing), popupOverrideRef:ref(undefined), machineRef:ref(null),
      spaceDragRef:ref(null),backspaceRepeatRef:ref(isBackspace ? repeat.createBackspaceRepeatController() : null),
      backspaceRepeatConsumedRef:ref(false),speculativeTapRef:ref(null),speculativeResolvedRef:ref(false),
      backspaceRepeatStartTimerRef:ref(null),longPressTimerRef:ref(null),
      activeHorizontalDragRef:ref(undefined),horizontalDragRef:ref(undefined),
      onCommandRef:ref(rootScope.run),onTouchStartRef:ref(()=>feedback++),
      dragTranslation:e=>({dx:e?.translation?.width||0,dy:e?.translation?.height||0}),
      setPressedVisual(){}});
    vm.runInContext("machineRef.current=createTouchIntentMachine({supportsSwipe:"+support+"});"+logic+
      "\nglobalThis.callbacks={began:handleTouchChanged,moved:handleTouchChanged,ended:handleTouchEnded,cancelled:cancelTouchWithoutCommit,settled:settleAcceptedTouch};",scope);
    const adapter=createNativeTouchAdapter({...scope.callbacks,settled:resolver.speculativeTapCommand(definition)?scope.callbacks.settled:undefined},
      isBackspace?repeat.BACKSPACE_LONG_PRESS_DURATION+repeat.BACKSPACE_REPEAT_SAFETY_DURATION+100:undefined);
    return {scope, send:(touchId,phase,dy=0,startLocation,dx=0)=>adapter.receive({touchId,phase,startLocation,translation:{width:dx,height:dy}}),dispose:adapter.dispose};
  }
  const gap=(fromRow,column,overrides={})=>point=>{const target=qwertyGapNeighbor(m,fromRow,column,point.x,point.y);return target?makeLetter(letters[target.row][target.column],overrides):undefined};
  const p={x:m.letterWidth,y:m.keyHeight+m.rowSpacing/2-.1};
  const q=create(makeLetter("q"),gap(0,0,{longPress:{type:"insertDirect",text:"LONG_A"},swipeLeft:{type:"insertDirect",text:"LEFT_A"}}));
  q.send("a","began",0,p);assert.equal(text,"a");assert.equal(q.scope.popupOverrideRef.current,"a");
  q.send("a","moved",-60);assert.equal(text,"、");q.send("a","ended",-60);
  q.send("down","began",0,p);q.send("down","ended",60);assert.equal(text,"、"+String.fromCharCode(96));
  // Simulate a rerender while the corrected target is held.
  q.send("long","began",0,p);q.scope.actionsRef.current=makeLetter("q").actions;
  q.scope.gapLetterAtRef.current=()=>undefined;
  tick(519);assert.equal(text,"、"+String.fromCharCode(96)+"a");tick(1);q.send("long","ended");
  assert.equal(text,"、"+String.fromCharCode(96)+"LONG_A");
  q.scope.gapLetterAtRef.current=gap(0,0,{swipeLeft:{type:"insertDirect",text:"LEFT_A"}});
  q.send("left","began",0,p);q.send("left","moved",0,undefined,-60);q.send("left","ended",0,undefined,-60);
  assert.equal(text,"、"+String.fromCharCode(96)+"LONG_ALEFT_A");
  text="";q.send("cancel","began",0,p);q.send("cancel","cancelled");assert.equal(text,"");
  q.send("normal","began");q.send("normal","ended",-60);assert.equal(text,"1");
  text="";q.scope.gapLetterAtRef.current=gap(0,0,{swipeUp:null});
  q.send("unbound","began",0,p);q.send("unbound","moved",-60);q.send("unbound","ended",-60);assert.equal(text,"");
  const pointFor=(r,c,targetRow,targetCol)=>{
    const width=[m.letterWidth,m.secondRowLetterWidth,m.thirdRowLetterWidth][r];
    const ys=targetRow<r?-m.rowSpacing/2+.01:m.keyHeight+m.rowSpacing/2-.01;
    for(let x=0;x<=width;x+=.2){const target=qwertyGapNeighbor(m,r,c,x,ys);
      if(target?.row===targetRow&&target?.column===targetCol)return {x,y:ys};}
    assert.fail("expected reachable neighboring letter");
  };
  // Reverse direction A->Q and a different adjacent target G->Y.
  const a=create(makeLetter("a"),gap(1,0));
  const aq=pointFor(1,0,0,0);
  a.send("aq","began",0,aq);a.send("aq","moved",-60);a.send("aq","ended",-60);assert.equal(text,"1");
  const g=create(makeLetter("g"),gap(1,4));
  const gy=pointFor(1,4,0,5);
  g.send("gy","began",0,gy);g.send("gy","ended",-60);assert.equal(text,"16");
  text="";q.scope.gapLetterAtRef.current=gap(0,0);
  q.send("overlapA","began",0,p);a.send("overlapQ","began",0,aq);q.send("overlapA","cancelled");a.send("overlapQ","ended");
  assert.equal(text,"aq");
  q.send("same1","began",0,p);q.send("same2","began");q.send("same1","ended",-60);q.send("same2","ended",-60);
  assert.equal(text,"aqa1");
  const t9=create({semantic:{kind:"t9"},actions:{tap:{type:"character",text:"2"},swipeUp:{type:"insertDirect",text:"2"}}});
  t9.send("digit","began");t9.send("digit","ended");assert.equal(text,"aqa12");
  const shift=create({semantic:{kind:"shift"},actions:{tap:{type:"toggleShift"}}});
  const count=commands.length;shift.send("shift","began");tick(610);shift.send("shift","ended");
  assert.equal(commands.length,count+1);assert.equal(commands.at(-1),"toggleShift");
  const bs=create({semantic:{kind:"icon"},actions:backspaceActionMap()});
  text="123456";bs.send("repeat","began");tick(519);assert.equal(text,"123456");tick(165);assert.equal(text,"123");
  bs.send("repeat","moved",9);tick(1000);bs.send("repeat","ended",9);assert.equal(text,"123");
  const before=feedback;q.send("last","began",0,p);assert.equal(text,"123a");q.send("last","ended");
  assert.equal(feedback,before+1);q.dispose();a.dispose();g.dispose();t9.dispose();shift.dispose();bs.dispose();
  // Route all 26 × 5 configurable slots from the actual saved overrides through
  // the native touch adapter, live production handlers, FIFO and final dispatch.
  const normal=load("contracts/preferences.ts",["normalizeKeyActionPreferencesValue"]);
  const pref=load("settings/keyActionPreferences.ts",["withKeyGestureOverride"]);
  const esc=load("contracts/functionCommands.ts",["resolveFunctionInstruction"]);
  const mk=load("layout/qwerty.ts",["qwertyLetter","FROZEN_QWERTY_ROWS"],{resolvedKeyActionMap});
  const t9layout=load("layout/t9.ts",["t9Digit","FROZEN_T9_ROWS"],{resolvedKeyActionMap});
  const special=load("keyboard/actions/specialKeyActions.ts",["backspaceActionMap","spaceActionMap"]);
  const build=load("keyboard/layout/KeyCatalog.ts",["createKeyboardKeyCatalog"],{...mk,...t9layout,...special,FROZEN_NUMERIC_DIGIT_ROWS:[]});
  const directions={swipeUp:[0,-65],swipeDown:[0,65],swipeLeft:[-65,0],swipeRight:[65,0],longPress:[0,0]};
  let configs={t9:{},qwerty:{}};
  for(const row of mk.FROZEN_QWERTY_ROWS)for(const letter of row)for(const direction of Object.keys(directions)){
    configs=pref.withKeyGestureOverride(configs,"qwerty","letter-"+letter,direction,{type:"insertDirect",text:letter+direction});
  }
  const make=cfg=>build.createKeyboardKeyCatalog(normal.normalizeKeyActionPreferencesValue(JSON.parse(JSON.stringify(cfg))),{label:"清",command:{type:"clearComposition"}});
  const full=make(configs);
  // QWERTY bottom comma is not speculative: up and tap each send exactly
  // one punctuation key. The real InputController handles ASCII/Rime mode.
  const comma=create(full.qwerty.comma), beforeComma=commands.length;
  text="";
  comma.send("up","began");assert.equal(text,"");
  comma.send("up","moved",-65);comma.send("up","ended",-65);assert.equal(text,".");
  comma.send("tap","began");comma.send("tap","ended");assert.equal(text,".,");
  comma.send("cancel","began");comma.send("cancel","cancelled");
  assert.deepEqual(commands.slice(beforeComma),["character","character"]);
  assert.equal(full.actionHintsByKeyId.comma?.topLeft?.text,".");
  comma.dispose();
  for(const key of full.qwertyRows.flat()){
    const sender=create(key);
    for(const [dir,[dx,dy]] of Object.entries(directions)){
      text="";sender.send("s","began");if(dir==="longPress")tick(520);
      else sender.send("s","moved",dy,undefined,dx);
      sender.send("s","ended",dy,undefined,dx);assert.equal(text,key.semantic.text+dir);
    }
    assert.equal(full.actionHintsByKeyId[key.id].topRight.text,key.semantic.text+"swipeDown");
    assert.equal(full.actionHintsByKeyId[key.id].topLeft.text,key.semantic.text+"swipeUp");
    sender.dispose();
  }
  const unbound=pref.withKeyGestureOverride(configs,"qwerty","letter-v","swipeDown",null);
  const defaults=pref.withKeyGestureOverride(unbound,"qwerty","letter-v","swipeDown",undefined);
  assert.equal(make(unbound).actionHintsByKeyId["letter-v"].topRight,undefined);
  assert.equal(make(defaults).actionHintsByKeyId["letter-v"].topRight.text,"osj");
  assert.equal(make(defaults).t9Rows.flat()[1].actions.swipeUp.text,"2");
  assert.equal(make(defaults).qwerty.backspace.actions.swipeDown.type,"restoreDeleted");

  // Host contract double: inserting the speculative letter replaces selection;
  // production edit controller and physical gesture handlers must preserve it.
  let selected="",clip="",doc="",pending;
  const host={get selectedText(){return selected},insertText(value){doc=selected?doc.replace(selected,value):doc+value;selected=""},
    deleteBackward(){doc=selected?doc.replace(selected,""):doc.slice(0,-1);selected=""}};
  const {KeyboardEditController}=load("keyboard/edit/EditController.ts",["KeyboardEditController"],{
    CustomKeyboard:host,Pasteboard:{async setString(t){clip=t},async getString(){return clip}}});
  const editor=new KeyboardEditController();
  rootScope.dispatch=c=>{
    if(c.type==="character")return host.insertText(c.text);
    if(c.type==="backspace")return host.deleteBackward();
    return pending=editor.execute(c);
  };
  for(const [letter,instruction,icon] of [["c","{copy}","doc.on.doc"],["x","{cut}","scissors"],["v","{paste}","doc.on.clipboard"]]){
    configs=pref.withKeyGestureOverride(configs,"qwerty","letter-"+letter,"swipeDown",esc.resolveFunctionInstruction(instruction));
    const map=make(configs);
    assert.equal(map.actionHintsByKeyId["letter-"+letter].topRight.systemImage,icon);
    const sender=create(map.qwertyRows.flat().find(k=>k.id==="letter-"+letter));
    sender.scope.CustomKeyboard=host;
    doc="选区!";selected="选区";clip="粘贴";pending=null;
    sender.send("clip","began");assert.equal(doc,"选区!");assert.equal(selected,"选区");
    sender.send("clip","moved",60);sender.send("clip","ended",60);await pending;await Promise.resolve();await Promise.resolve();
    assert.equal(doc,letter==="x"?"!":letter==="v"?"粘贴!":"选区!");
    assert.equal(clip,letter==="v"?"粘贴":"选区");
    sender.dispose();
  }
  assert.equal(timers.size,0);
});

test("saved clipboard bindings survive stale extension Storage and a reused keyboard", () => {
  const f=layoutStorageFixture();
  const { withKeyGestureOverride }=load("settings/keyActionPreferences.ts",["withKeyGestureOverride"]);
  const { resolvedKeyActionMap }=load("keyboard/actions/defaultKeyActions.ts",["resolvedKeyActionMap"]);
  const withBinding=(s,k,type)=>({...s,actionPreferences:withKeyGestureOverride(s.actionPreferences,"qwerty","letter-"+k,"swipeDown",{type})});
  let s={chineseLayout:"qwerty",schemes:{t9:"wanxiang_t9",qwerty:""},actionPreferences:{qwerty:{},t9:{}}};
  s=withBinding(s,"c","copy");f.writeKeyboardSettings(s);const initial=f.get();
  s=withBinding(s,"x","cut");f.writeKeyboardSettings(s);
  s=withBinding(s,"v","paste");f.writeKeyboardSettings(s);f.restore(initial);
  const snap=f.readKeyboardSettingsSnapshot();
  const bindings=Object.fromEntries(Array.from("cxv",k=>[k,resolvedKeyActionMap({type:"character",text:k},snap.settings.actionPreferences,"qwerty","letter-"+k).swipeDown.type]));
  assert.deepEqual(bindings,{c:"copy",x:"cut",v:"paste"},"new mirror must beat cached extension settings");
  const code=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const readBody=code.slice(code.indexOf("      const snapshot = readKeyboardSettingsSnapshot();"),code.indexOf("    }, () => compositionActiveRef"));
  let result;
  const scope=vm.createContext({ readKeyboardSettingsSnapshot:()=>({...snap,settings:{...snap.settings,t9CustomKeyPreferences:{label:"清",action:"{cut}",mode:"auto"},feedbackPreferences:{keyPopupEnabled:true,hapticsEnabled:true}}}),
    feedbackRef:{current:{revision:0,keyPopupEnabled:true}},catalogRevisionRef:{current:0},geometryRevisionRef:{current:snap.geometryRevision??0},
    setKeyCatalog:catalog=>{result=catalog},setKeyPopupEnabled(){},
    createKeyboardKeyCatalog:actions=>actions,resolveT9CustomKeyCommandValue:()=>({type:"cut"}) });
  vm.runInContext(stripTypeScriptTypes("(()=>{"+readBody+"})()",{mode:"transform"}),scope);
  assert.equal(result?.qwerty?.["letter-v"]?.swipeDown?.type,"paste","mounted runtime must refresh its catalog as well as its revision");
});

test("selected host text is intact until a clipboard gesture resolves, without penalizing ordinary keys", () => {
  const api=load("keyboard/input/keyActionResolver.ts",["speculativeTapCommand","commandForTouchResolution"]);
  let reads=0;
  for(const type of ["cut","copy","paste"]){
    const d={semantic:{kind:"letter"},actions:{tap:{type:"character",text:"x"},swipeDown:{type}}};
    assert.equal(api.speculativeTapCommand(d,()=>{reads++;return "选区"}),null,"must not replace the user's selection on down before "+type);
    assert.equal(api.commandForTouchResolution(d.actions,{type:"gesture",gesture:"swipeDown"}).type,type);
    assert.equal(api.speculativeTapCommand(d,()=>{reads++;return ""}).text,"x");
  }
  assert.equal(api.speculativeTapCommand({semantic:{kind:"letter"},actions:{tap:{type:"character",text:"a"}}},()=>{throw Error("no selection read for ordinary key")}).text,"a");
  assert.equal(reads,6);
});

test("changing the host selection during asynchronous cut never deletes its replacement",async()=>{
  let resolveWrite,selected="first";const deleted=[];
  const host={get selectedText(){return selected},deleteBackward(){deleted.push(selected)}};
  const {KeyboardEditController}=load("keyboard/edit/EditController.ts",["KeyboardEditController"],{
    CustomKeyboard:host,Pasteboard:{setString:()=>new Promise(r=>{resolveWrite=r})}});
  const pending=new KeyboardEditController().execute({type:"cut"});
  selected="replacement";resolveWrite();await pending;
  assert.deepEqual(deleted,[]);
});

test("instruction picker saves canonical commands and doesn't erase an existing gesture on entry",()=>{
  const source=fs.readFileSync(path.join(root,"ui/settings/KeyActionSettingsPage.tsx"),"utf8");
  const code=source.slice(source.indexOf("  function changeMode("),source.indexOf("\n  return (",source.indexOf("  function changeMode(")));
  const fn=load("contracts/functionCommands.ts",["functionInstructionForCommand","resolveFunctionInstruction"]);
  const published=load("settings/functionInstructions.ts",["FUNCTION_INSTRUCTION_GROUPS"],{
    resolveCanonicalInstruction:fn.resolveFunctionInstruction,canonicalInstructionForCommand:fn.functionInstructionForCommand});
  const options=published.FUNCTION_INSTRUCTION_GROUPS.flatMap(g=>Array.from(g.items));
  assert.equal(options.length,new Set(options.map(v=>v.instruction)).size);
  assert.match(source,/FUNCTION_INSTRUCTION_GROUPS\.flatMap[\s\S]*?tag=\{item.instruction\}/);
  let stored="previous",ok=false;
  const scope=vm.createContext({...fn,props:{layout:"qwerty",keyId:"letter-x",gestureId:"swipeDown"},
    mode:"insertDirect",text:"previous",defaultCommand:{type:"rimeText",text:"onl"},
    setMode:x=>{scope.mode=x},setText:x=>{scope.text=x},commandText:c=>c.text,
    persistGesture:(_l,_k,_g,_m,v)=>{if(ok)stored=v;return ok}});
  vm.runInContext(stripTypeScriptTypes(code+"\nglobalThis.edit={changeText,changeMode}",{mode:"transform"}),scope);
  scope.edit.changeMode("functionInstruction");assert.equal(stored,"previous");
  scope.edit.changeText("{cut}");assert.equal(stored,"previous");assert.notEqual(scope.text,"{cut}");
  ok=true;
  for(const option of options){scope.edit.changeText(option.instruction);assert.equal(stored,option.instruction);assert.equal(scope.text,option.instruction)}
  scope.edit.changeText("{unsupported}");assert.equal(stored,options.at(-1).instruction);
});

test("a legacy layout-only mirror never claims that a newer binding has already been applied",()=>{
  const f=layoutStorageFixture(),s={chineseLayout:"qwerty",schemes:{qwerty:"",t9:"wanxiang_t9"},actionPreferences:{qwerty:{},t9:{}}};
  assert.ok(f.writeKeyboardSettings(s));const old=f.get();
  const next={...s,actionPreferences:{qwerty:{"letter-x":{swipeDown:{type:"cut"}}},t9:{}}};
  assert.ok(f.writeKeyboardSettings(next));const fresh=f.get();
  const [path,raw]=[...f.disk][0];const mirror=JSON.parse(raw);
  delete mirror.actionPreferences;delete mirror.t9CustomKeyPreferences;
  f.disk.set(path,JSON.stringify(mirror));f.restore(old);
  assert.equal(f.readKeyboardSettingsSnapshot().actionRevision,old.layoutRevision);
  f.restore(fresh);
  const renewed=f.readKeyboardSettingsSnapshot();
  assert.equal(renewed.actionRevision,fresh.layoutRevision);
  assert.equal(renewed.settings.actionPreferences.qwerty["letter-x"].swipeDown.type,"cut");
});

test("26-key action hint symbols stay secondary to text without resizing nine-key or primary icons",()=>{
  const source=fs.readFileSync(path.join(root,"keyboard/components/KeyView.tsx"),"utf8");
  const assignment=source.match(/  const keyHintSymbolSize = [\s\S]*?;/)?.[0]??"";
  const expressions=["topLeft","topRight"].map(side=>{
    const anchor=`systemName={props.actionHints.${side}.systemImage}`;
    const start=source.indexOf(anchor);
    assert.ok(start>=0,anchor);
    return source.slice(start,source.indexOf("/>",start)).match(/font=\{([^}]+)\}/)?.[1];
  });
  assert.equal(expressions[0],expressions[1],"both gesture hint slots must be sized the same");
  for(const file of ["appleClassicSkin.ts","defaultSkin.ts","ios26Skin.ts","wechatSkin.ts"]){
    const skinSource=fs.readFileSync(path.join(root,"skin",file),"utf8");
    const symbolSize=Number(skinSource.match(/keyHintSymbolSize: (\d+)/)[1]);
    const textSize=Number(skinSource.match(/keyHint: \{ fontSize: (\d+)/)[1]);
    for(const [kind,expected] of [["letter",8],["t9",symbolSize],["icon",symbolSize]]){
      const value=vm.runInNewContext(assignment+"\n"+expressions[0],{skin:{visuals:{keyHintSymbolSize:symbolSize},typography:{keyHint:{fontSize:textSize}}},definition:{semantic:{kind}}});
      assert.equal(value,expected,file+" "+kind);
    }
  }
  assert.match(source,/<Image systemName=\{face.centerImage\} font=\{skin.visuals.iconSize\}/);
  assert.match(source,/font=\{face.centerFontSizeOverride \?\? typography.fontSize\}/);
});

test("closing idle predictions is revision-scoped and never persists a prediction preference",()=>{
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const store=new CandidateViewStore();
  const menu=[{originalIndex:0,candidate:{text:"原生"}},{originalIndex:-1,continuationAfter:"天气",candidate:{text:"很好"}}];
  store.publish(menu,0,false,true);
  const r=store.getSnapshot().revision;
  assert.ok(store.dismissIdleSuggestions(r));
  const closed=store.getSnapshot().revision;
  assert.ok(closed>r);
  assert.equal(store.getSnapshot().candidates.length,0);
  assert.equal(store.publish(menu,0,false),false,"passive old native prediction cannot reopen");
  assert.ok(store.publish(menu,0,false,true),"new commit may show identical predictions again");
  const newRevision=store.getSnapshot().revision;
  assert.ok(newRevision>closed);
  assert.equal(store.dismissIdleSuggestions(r),false,"stale X cannot close a newer commit");
  assert.ok(store.publish(menu,0,false,true),"same-list consecutive commits must invalidate stale X");
  assert.ok(store.getSnapshot().revision>newRevision);
  store.publish(menu,0,true);
  assert.equal(store.dismissIdleSuggestions(store.getSnapshot().revision),false,"active pinyin is not a prediction");
  store.publish(menu,0,false,true);
  assert.ok(store.dismissIdleSuggestions(store.getSnapshot().revision));
  store.publish(menu,0,true);assert.equal(store.getSnapshot().candidates.length,2);
  store.publish(menu,0,false,true);assert.equal(store.getSnapshot().candidates.length,2);
});

test("26-key idle suggestions use one horizontal strip with fixed X, not the expansion action",()=>{
  const bar=fs.readFileSync(path.join(root,"keyboard/components/CandidateBar.tsx"),"utf8");
  const decl=name=>bar.match(new RegExp("  const "+name+" = [\\s\\S]*?;"))?.[0]??"";
  const action=bar.match(/onTapGesture=\{(\(\) => [^\n]*onToggleExpanded\(\)[^\n]*)\}/)?.[1];
  assert.ok(action);
  const run=(allowPostCommitClose,compositionActive,candidateCount)=>{
    const calls=[];
    const props={allowPostCommitClose,compositionActive,expanded:false,candidates:Array.from({length:candidateCount},(_,i)=>i),revision:42,
      onToggleExpanded:()=>calls.push("expand"),onDismissSuggestions:r=>calls.push("close:"+r),onDismissKeyboard:()=>calls.push("keyboard")};
    const out=vm.runInNewContext([decl("hasCandidates"),decl("utilityMode"),decl("postCommitMode"),decl("visibleCandidates"),decl("rightButtonImage"),
      action+";", "("+action+")();", "[rightButtonImage,typeof visibleCandidates==='undefined'?12:visibleCandidates.length]"].join("\n"),{props});
    return {icon:out[0],count:out[1],action:calls[0]};
  };
  assert.deepEqual(run(true,false,18),{icon:"xmark.circle",count:18,action:"close:42"});
  assert.deepEqual(run(true,true,18),{icon:"chevron.down.circle",count:18,action:"expand"});
  assert.deepEqual(run(false,false,18),{icon:"chevron.down.circle",count:18,action:"expand"});
  assert.equal(run(true,false,0).action,"keyboard");
  const strip=bar.slice(bar.indexOf("<ScrollView\n"),bar.indexOf("</ScrollView>"));
  assert.match(strip,/axes="horizontal"/);
  assert.match(strip,/visibleCandidates\.map/);
  assert.match(strip,/buttonStyle="plain"/);
  assert.doesNotMatch(strip,/onTapGesture=/);
  assert.match(strip,/scrollDismissesKeyboard=\{postCommitMode \|\| utilityMode \? "never" : undefined\}/);
  assert.match(bar,/frame=\{\{ width: edgeButtonWidth, height: props.height \}\}[\s\S]*?onDismissSuggestions/);
  for(const skin of ["defaultSkin","ios26Skin","wechatSkin","appleClassicSkin"]){
    const data=fs.readFileSync(path.join(root,"skin/"+skin+".ts"),"utf8");
    const prop=name=>Number(data.match(new RegExp(name+": (\\d+)"))?.[1]);
    const width=390,edge=prop("toolbarEdgeButtonWidth"),inset=prop("toolbarHorizontalInset");
    assert.ok(width-2*inset-edge>0,skin);
    assert.equal(run(true,false,18).count,18);
  }
});

test("QWERTY-only spacious geometry matches the measured default while preserving explicit heights and legacy layers",()=>{
  const layoutContract=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const {resolveKeyboardLayout,resolveKeyboardMetrics,fitKeyboardLayoutToViewport}=load("layout/metrics.ts",
    ["resolveKeyboardLayout","resolveKeyboardMetrics","fitKeyboardLayoutToViewport"],{...layoutContract,QWERTY_BODY_HEIGHT_DEFAULT:240});
  const rule={min:25,max:70,fraction:.17};
  const geometry={t9LeftColumn:rule,t9RightColumn:rule,numericLeftColumn:rule,numericRightColumn:rule};
  const compact=resolveKeyboardLayout({},layoutContract.DEFAULT_KEYBOARD_LAYOUT,true);
  const standard=resolveKeyboardLayout({},layoutContract.DEFAULT_KEYBOARD_LAYOUT,false);
  assert.equal(compact.keyboardBodyHeight,240);
  assert.equal(compact.requestedHeight,308);
  const m=resolveKeyboardMetrics(440,compact,geometry),old=resolveKeyboardMetrics(440,standard,geometry);
  assert.deepEqual([m.keyHeight,m.keySpacing,m.rowSpacing,m.candidateHeight,m.letterWidth],[51,6,12,56,37.8]);
  assert.deepEqual([old.keyHeight,old.keySpacing,old.rowSpacing,old.candidateHeight,old.letterWidth],[60,5,6,56,38.7]);
  for(const h of [240,308,326,358])for(const qwerty of [false,true]){
    const saved=resolveKeyboardLayout({keyboardTotalHeightOverride:h},layoutContract.DEFAULT_KEYBOARD_LAYOUT,qwerty);
    assert.equal(saved.requestedHeight,h);
    assert.equal(saved.keyboardBodyHeight,h-68);
    assert.equal(saved.topSurfaceHeight,56);
  }
  for(const height of [180,190,200,232,258,280,308,326,400]){
    const fitted=fitKeyboardLayoutToViewport(compact,height);
    const out=resolveKeyboardMetrics(440,fitted,geometry);
    assert.ok(out.bodyHeight+out.candidateHeight+12<=height+1e-8,"viewport "+height);
    assert.ok(out.keyHeight>=26 && out.candidateHeight>=34);
    assert.equal(out.keySpacing,6);
  }
});

test("new 26-key frames tile every available row in every skin, never retarget a painted key",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const {resolveKeyboardLayout,resolveKeyboardMetrics,fitKeyboardLayoutToViewport,keyboardLayoutForSurface}=
    load("layout/metrics.ts",["resolveKeyboardLayout","resolveKeyboardMetrics","fitKeyboardLayoutToViewport","keyboardLayoutForSurface"],lc);
  const g=load("layout/hitGeometry.ts",["horizontalHitFrame","verticalHitFrame","qwertyHitFrame","qwertyGapNeighbor"]);
  const keys=[Array.from("qwertyuiop"),Array.from("asdfghjkl"),["Shift",...Array.from("zxcvbnm"),"Backspace"],["123",",","Space","Mode","Enter"]];
  let cases=0;
  const near=(x,y,msg)=>assert.ok(Math.abs(x-y)<1e-7,msg+" "+x+" vs "+y);
  for(const [file,exportName] of [["defaultSkin","DEFAULT_SKIN"],["wechatSkin","WECHAT_SKIN"],["ios26Skin","IOS26_SKIN"],["appleClassicSkin","APPLE_CLASSIC_SKIN"]]){
    const skin=load("skin/"+file+".ts",[exportName],lc)[exportName];
    const layouts={standard:resolveKeyboardLayout({},skin.layoutDefaults),qwerty:resolveKeyboardLayout({},skin.layoutDefaults,true)};
    assert.equal(keyboardLayoutForSurface(layouts,"qwerty","main"),layouts.qwerty);
    for(const [active,layer] of [["t9","main"],["qwerty","numeric"],["qwerty","symbols"],["t9","numeric"],["t9","symbols"]]){
      const result=keyboardLayoutForSurface(layouts,active,layer);
      assert.equal(result,layouts.standard);
      const standard=resolveKeyboardMetrics(440,result,skin.geometry);
      assert.deepEqual([standard.keyHeight,standard.keySpacing,standard.rowSpacing,standard.candidateHeight],[60,5,6,56]);
    }
    for(const w of [240,248,320,375,390,402,414,430,440,768,932])
      for(const viewport of [180,190,200,240,280,308,330,400])
      for(const h of [undefined,240,308,326,358]){
        const base=resolveKeyboardLayout(h===undefined?{}:{keyboardTotalHeightOverride:h},skin.layoutDefaults,true);
        const actual=fitKeyboardLayoutToViewport(base,viewport);
        const m=resolveKeyboardMetrics(w,actual,skin.geometry);
        const rows=[keys[0].map(()=>m.letterWidth),keys[1].map(()=>m.secondRowLetterWidth),
          keys[2].map((_,i)=>i===0||i===8?m.shiftWidth:m.thirdRowLetterWidth),Object.values(m.bottom)];
        let top=0;
        assert.ok(m.bodyHeight+m.candidateHeight+12<=viewport+1e-7);
        for(let r=0;r<4;r++){
          const vr=g.verticalHitFrame(r,4,m.keyHeight,m.rowSpacing);
          assert.ok(vr.visualOffsetY>=0 && vr.visualOffsetY+m.keyHeight<=vr.touchHeight+1e-7);
          let left=0,visualLeft=r===1?m.secondRowInset:0;
          for(let i=0;i<keys[r].length;i++){
            const n=keys[r].length,cap=rows[r][i],inset=r===1?m.secondRowInset:0;
            const f=g.qwertyHitFrame(r,i,n,cap,m.keySpacing,inset,inset);
            assert.ok(f.visualOffsetX>=0&&f.visualOffsetX+cap<=f.touchWidth+1e-7);
            near(left+f.visualOffsetX,visualLeft,"painted x position");
            if(/^[a-z]$/.test(keys[r][i])){
              const c=r===2?i-1:i;
              for(const x of [0,cap/2,cap])for(const y of [0,m.keyHeight/2,m.keyHeight])
                assert.equal(g.qwertyGapNeighbor(m,r,c,x,y),undefined,"painted face routing");
              if(r===0&&i===0){
                const p=g.qwertyGapNeighbor(m,0,0,cap,m.keyHeight+m.rowSpacing/2-.001);
                // Even at constrained host height, the nearest alternate
                // must stay on the adjacent letter row, not a function key.
                if(p)assert.deepEqual([p.row,p.column],[1,0]);
              }
            }
            left+=f.touchWidth;visualLeft+=cap+m.keySpacing;
          }
          near(left,m.width,"row covers entire width");
          top+=vr.touchHeight;
        }
        near(top,m.bodyHeight,"rows cover entire height");cases++;
      }
  }
  assert.equal(cases,1760);
  const source=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  assert.match(source,/const surfaceLayout = keyboardLayoutForSurface\(layouts, effectiveLayout, surfaceLayer\)/);
  assert.match(source,/fitKeyboardLayoutToViewport\(surfaceLayout, measuredHeight\)/);
  assert.match(source,/<VStack spacing=\{KEYBOARD_METRICS\.rowSpacing\}/);
  assert.match(source,/qwertyGapNeighbor\(metrics,/);
  assert.match(source,/CustomKeyboard\.requestHeight\(surfaceLayout\.requestedHeight\)/);
  assert.match(source,/\[surfaceLayout\.requestedHeight\]\);/);
});

test("legacy body and toolbar height migration preserves explicit total and is idempotent",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const sk=load("contracts/skin.ts",["DEFAULT_SKIN_ID","normalizeSkinId"]);
  const prefs=load("contracts/preferences.ts",["defaultKeyboardSettingsValue","normalizeKeyboardSettingsValue"],{...lc,...sk});
  const {resolveKeyboardLayout}=load("layout/metrics.ts",["resolveKeyboardLayout"],lc);
  const defaults=prefs.defaultKeyboardSettingsValue();
  assert.equal(defaults.layoutPreferences.keyboardTotalHeightOverride,undefined);
  for(const chineseLayout of ["qwerty","t9"]){
    for(const [raw,expected] of [[{},undefined],[{keyboardBodyHeightOverride:240},308],
      [{keyboardBodyHeightOverride:258},326],[{keyboardBodyHeightOverride:282},350],
      [{topSurfaceHeightOverride:44},chineseLayout==="qwerty"?296:314],
      [{keyboardBodyHeightOverride:240,topSurfaceHeightOverride:44},296],
      [{keyboardBodyHeightOverride:282,topSurfaceHeightOverride:64},358],
      [{keyboardBodyHeightOverride:240,keyboardTotalHeightOverride:240},240],
      [{keyboardTotalHeightOverride:239},240],[{keyboardTotalHeightOverride:900},358]]){
      let normalized=prefs.normalizeKeyboardSettingsValue(JSON.parse(JSON.stringify({...defaults,chineseLayout,layoutPreferences:raw})));
      for(let repeat=0;repeat<3;repeat++){
        assert.equal(normalized.layoutPreferences.keyboardTotalHeightOverride,expected);
        assert.equal(normalized.layoutPreferences.keyboardBodyHeightOverride,undefined);
        assert.equal(normalized.layoutPreferences.topSurfaceHeightOverride,undefined);
        const layout=resolveKeyboardLayout(normalized.layoutPreferences,lc.DEFAULT_KEYBOARD_LAYOUT,chineseLayout==="qwerty");
        assert.equal(layout.requestedHeight,expected??(chineseLayout==="qwerty"?308:326));
        assert.equal(layout.topSurfaceHeight,56);
        normalized=prefs.normalizeKeyboardSettingsValue(JSON.parse(JSON.stringify(normalized)));
      }
    }
  }
});

test("settings slider and live preview refer only to whole keyboard height",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const {resolveKeyboardLayout}=load("layout/metrics.ts",["resolveKeyboardLayout"],lc);
  const source=fs.readFileSync(path.join(root,"ui/settings/KeyboardSettingsPage.tsx"),"utf8");
  const start=source.indexOf("  const layoutPreview = resolveKeyboardLayout(");
  const end=source.indexOf("  function persistKeyboardPatch(",start);
  assert.ok(start>=0&&end>start);
  const evaluate=(chineseLayout,customKeyboardHeight,keyboardHeight)=>
    Array.from(vm.runInNewContext(source.slice(start,end)+"\n[layoutPreview.requestedHeight,layoutPreview.keyboardBodyHeight]",{
      resolveKeyboardLayout,skin:{layoutDefaults:lc.DEFAULT_KEYBOARD_LAYOUT},initial:{chineseLayout},
      customKeyboardHeight,keyboardHeight}));
  assert.deepEqual(evaluate("qwerty",false,282),[308,240],"ignore hidden slider values");
  assert.deepEqual(evaluate("qwerty",true,240),[240,172]);
  assert.deepEqual(evaluate("qwerty",true,252),[252,184]);
  assert.deepEqual(evaluate("t9",false,240),[326,258]);
  assert.match(source,/title="自定义键盘总高度"/);
  assert.match(source,/title="键盘总高度"/);
  assert.match(source,/其中按键区/);
  assert.match(source,/min=\{KEYBOARD_TOTAL_HEIGHT_MIN\}/);
  assert.match(source,/layoutPreview\.keyboardBodyHeight/);
  assert.doesNotMatch(source,/自定义工具栏高度|changeToolbarHeight|topSurfaceHeightOverride/);
  assert.match(source,/系统空间不足时会自动适配/);
});

test("240pt custom height is the whole keyboard, not the key rows",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const api=load("layout/metrics.ts",["resolveKeyboardLayout","resolveKeyboardMetrics"],{...lc,KEYBOARD_TOTAL_HEIGHT_MIN:240,KEYBOARD_TOTAL_HEIGHT_MAX:358,KEYBOARD_CHROME_HEIGHT:12,FIXED_TOP_SURFACE_HEIGHT:56});
  const whole=api.resolveKeyboardLayout({keyboardTotalHeightOverride:240},lc.DEFAULT_KEYBOARD_LAYOUT,true);
  assert.deepEqual([whole.requestedHeight,whole.keyboardBodyHeight,whole.topSurfaceHeight],[240,172,56]);
  const standard=api.resolveKeyboardLayout({keyboardTotalHeightOverride:240},lc.DEFAULT_KEYBOARD_LAYOUT,false);
  assert.equal(standard.requestedHeight,whole.requestedHeight);
});

test("whole-height preference survives stale extension Storage, reset, and a reused view",()=>{
  const f=layoutStorageFixture();
  const base={chineseLayout:"qwerty",schemes:{qwerty:"wanxiang_lite",t9:"wanxiang_t9"},
    actionPreferences:{qwerty:{},t9:{}},t9CustomKeyPreferences:{label:"清",action:"{cut}",mode:"auto"},
    feedbackPreferences:{hapticsEnabled:true,keyPopupEnabled:true},layoutPreferences:{keyboardTotalHeightOverride:308}};
  assert.ok(f.writeKeyboardSettings(base));const old=f.get();
  assert.ok(f.writeKeyboardSettings({...base,layoutPreferences:{keyboardTotalHeightOverride:240}}));const current=f.get();
  f.restore(old);const snapshot=f.readKeyboardSettingsSnapshot();
  assert.equal(snapshot.geometryRevision,current.layoutRevision);
  assert.equal(snapshot.settings.layoutPreferences.keyboardTotalHeightOverride,240);
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const {resolveKeyboardSurfaceLayouts}=load("layout/metrics.ts",["resolveKeyboardSurfaceLayouts"],lc);
  const source=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const body=source.slice(source.indexOf("      const snapshot = readKeyboardSettingsSnapshot();"),source.indexOf("    }, () => compositionActiveRef"));
  const changes=[];let live=snapshot;
  const scope=vm.createContext({readKeyboardSettingsSnapshot:()=>live,
    geometryRevisionRef:{current:old.layoutRevision},heightOverrideRef:{current:308},
    catalogRevisionRef:{current:snapshot.actionRevision},feedbackRef:{current:{revision:0,keyPopupEnabled:true}},
    skin:{layoutDefaults:lc.DEFAULT_KEYBOARD_LAYOUT},resolveKeyboardSurfaceLayouts,setLayouts:x=>changes.push(x),
    setKeyPopupEnabled(){},setKeyCatalog(){},createKeyboardKeyCatalog(){},resolveT9CustomKeyCommandValue(){}});
  const refresh=stripTypeScriptTypes("(()=>{"+body+"})()",{mode:"transform"});
  vm.runInContext(refresh,scope);assert.equal(changes.length,1);
  assert.deepEqual([changes[0].qwerty.requestedHeight,changes[0].standard.requestedHeight],[240,240]);
  vm.runInContext(refresh,scope);assert.equal(changes.length,1,"no resize on unchanged height");
  assert.ok(f.writeKeyboardSettings({...base,layoutPreferences:{}}));const reset=f.get();
  f.restore(current);live=f.readKeyboardSettingsSnapshot();
  assert.equal(live.geometryRevision,reset.layoutRevision);
  assert.equal(live.settings.layoutPreferences.keyboardTotalHeightOverride,undefined);
  vm.runInContext(refresh,scope);
  assert.deepEqual([changes.at(-1).qwerty.requestedHeight,changes.at(-1).standard.requestedHeight],[308,326]);
  const [mirrorPath,raw]=[...f.disk][0];const mirror=JSON.parse(raw);delete mirror.layoutPreferences;f.disk.set(mirrorPath,JSON.stringify(mirror));
  const legacy=f.readKeyboardSettingsSnapshot();
  assert.equal(legacy.geometryRevision,current.layoutRevision,"legacy mirror cannot mark stale geometry current");
  assert.equal(legacy.settings.layoutPreferences.keyboardTotalHeightOverride,240);
});

test("240pt whole-height viewport keeps standard layers, two-row Enter and expanded candidates within the budget",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const {resolveKeyboardSurfaceLayouts,keyboardLayoutForSurface,resolveKeyboardMetrics,fitKeyboardLayoutToViewport}=
    load("layout/metrics.ts",["resolveKeyboardSurfaceLayouts","keyboardLayoutForSurface","resolveKeyboardMetrics","fitKeyboardLayoutToViewport"],lc);
  const {verticalHitFrame}=load("layout/hitGeometry.ts",["verticalHitFrame"]);
  const {packCandidateRows}=load("core/rime/CandidateView.ts",["packCandidateRows"]);
  for(const [file,exportName] of [["defaultSkin","DEFAULT_SKIN"],["wechatSkin","WECHAT_SKIN"],["ios26Skin","IOS26_SKIN"],["appleClassicSkin","APPLE_CLASSIC_SKIN"]]){
    const skin=load("skin/"+file+".ts",[exportName],lc)[exportName];
    for(const total of [240,308,326,358])for(const viewport of [180,200,240,300,400]){
      const layouts=resolveKeyboardSurfaceLayouts({keyboardTotalHeightOverride:total},skin.layoutDefaults);
      for(const [layout,layer] of [["t9","main"],["qwerty","main"],["qwerty","numeric"],["t9","symbols"]]){
        const selected=keyboardLayoutForSurface(layouts,layout,layer);
        assert.equal(selected.requestedHeight,total);
        const fit=fitKeyboardLayoutToViewport(selected,viewport),m=resolveKeyboardMetrics(440,fit,skin.geometry);
        assert.ok(m.bodyHeight+m.candidateHeight+12<=viewport+1e-7);
        assert.ok(m.candidateHeight>=34&&m.keyHeight>=26);
        const rows=[0,1,2,3].map(r=>verticalHitFrame(r,4,m.keyHeight,m.rowSpacing));
        assert.ok(Math.abs(rows.reduce((sum,r)=>sum+r.touchHeight,0)-m.bodyHeight)<1e-7);
        assert.ok(m.t9.panelHeight<=rows[0].touchHeight+rows[1].touchHeight+rows[2].touchHeight+1e-7);
        assert.ok(m.t9.enterOverlayHeight+rows[2].visualOffsetY<=rows[2].touchHeight+rows[3].touchHeight+1e-7);
        const candidates=Array.from({length:48},(_,i)=>({candidate:{text:"候选"+i},originalIndex:i}));
        assert.equal(packCandidateRows(candidates,m.width,skin.typography.candidate.fontSize,16).flatMap(r=>r.cells).length,48);
      }
    }
  }
  const expanded=fs.readFileSync(path.join(root,"keyboard/components/ExpandedCandidatePanel.tsx"),"utf8");
  assert.match(expanded,/axes="vertical"/);
  assert.match(expanded,/height: props.height/);
});

test("saving a migrated preference writes only canonical total height, then new 240 does not add the header again",()=>{
  const lc=load("contracts/layout.ts",["DEFAULT_KEYBOARD_LAYOUT","QWERTY_BODY_HEIGHT_DEFAULT","KEYBOARD_BODY_HEIGHT_MIN","KEYBOARD_BODY_HEIGHT_MAX","TOP_SURFACE_HEIGHT_MIN","TOP_SURFACE_HEIGHT_MAX","KEYBOARD_TOTAL_HEIGHT_MIN","KEYBOARD_TOTAL_HEIGHT_MAX","FIXED_TOP_SURFACE_HEIGHT","KEYBOARD_CHROME_HEIGHT"]);
  const sk=load("contracts/skin.ts",["DEFAULT_SKIN_ID","normalizeSkinId"]);
  const prefs=load("contracts/preferences.ts",["defaultKeyboardSettingsValue","normalizeKeyboardSettingsValue","normalizeKeyboardLayoutPreferencesValue","normalizeKeyActionPreferencesValue","normalizeT9CustomKeyPreferencesValue"],{...lc,...sk});
  let saved={...prefs.defaultKeyboardSettingsValue(),chineseLayout:"qwerty",layoutRevision:100,layoutPreferences:{keyboardBodyHeightOverride:240}};
  let mirror="";
  const api=load("settings/keyboardSettings.ts",["readKeyboardSettings","writeKeyboardSettings"],{
    ...prefs,Storage:{get:()=>saved,set:(_,v)=>{saved=JSON.parse(JSON.stringify(v));return true}},
    FileManager:{appGroupDocumentsDirectory:"/shared",readAsStringSync:()=>mirror,writeAsStringSync:(_,v)=>mirror=v}});
  assert.equal(api.readKeyboardSettings().layoutPreferences.keyboardTotalHeightOverride,308);
  assert.ok(api.writeKeyboardSettings(api.readKeyboardSettings()));
  assert.deepEqual(saved.layoutPreferences,{keyboardTotalHeightOverride:308});
  assert.deepEqual(JSON.parse(mirror).layoutPreferences,{keyboardTotalHeightOverride:308});
  assert.ok(api.writeKeyboardSettings({...api.readKeyboardSettings(),layoutPreferences:{keyboardTotalHeightOverride:240}}));
  assert.deepEqual(saved.layoutPreferences,{keyboardTotalHeightOverride:240});
  assert.equal(api.readKeyboardSettings().layoutPreferences.keyboardTotalHeightOverride,240);
});

test("candidate scrolling loads the next batch only on user demand, once per count", () => {
  const { createCandidateScrollPager } = load("keyboard/runtime/CandidateScrollPager.ts", ["createCandidateScrollPager"]);
  const pager = createCandidateScrollPager(), calls=[];
  const list=(r,n,more=true)=>({revision:r,count:n,hasMore:more,request:()=>calls.push([r,n])});
  const a=list(1,6), b=list(1,18), c=list(2,6);
  pager.geometry(a,0,340,342); pager.phase(a,"animating"); pager.geometry(a,2,340,342);
  assert.deepEqual(calls,[],"initial render and programmatic focus must not fetch");
  pager.phase(a,"interacting"); pager.geometry(a,2,340,342); pager.geometry(a,1,340,342);
  assert.deepEqual(calls,[[1,6]],"six short entries fit; a swipe must still cross to page two");
  pager.geometry(b,2,340,342); assert.equal(calls.length,1,"stale pre-layout geometry cannot drain pages");
  pager.geometry(b,120,340,750); pager.geometry(b,395,340,750);
  assert.deepEqual(calls,[[1,6],[1,18]],"more pages during the same uninterrupted drag");
  pager.geometry(c,3,340,342); pager.phase(c,"idle"); pager.geometry(c,2,340,342);
  assert.equal(calls.length,2,"new composition invalidates old drag");
  pager.phase({...c,hasMore:false},"interacting"); pager.geometry({...c,hasMore:false},2,340,342);
  assert.equal(calls.length,2,"terminal page does not fetch");
  const legacy=createCandidateScrollPager(); legacy.visibleTail(a,true);
  assert.equal(calls.length,2,"lazy appearance alone cannot fetch on older hosts");
  legacy.phase(a,"interacting"); legacy.visibleTail(a,true); legacy.visibleTail(b,true);
  assert.deepEqual(calls.slice(2),[[1,6],[1,18]]);
});
test("settled short first candidate page fills without a pan; later batches still need a pan", () => {
  const scheduled = new Map(); let seq=0;
  const { createCandidateScrollPager } = load("keyboard/runtime/CandidateScrollPager.ts", ["createCandidateScrollPager"], {
    setTimeout: fn => (scheduled.set(++seq, fn), seq), clearTimeout: id => scheduled.delete(id)
  });
  const tick = () => { const pending=Array.from(scheduled.values()); scheduled.clear(); for(const fn of pending) fn(); };
  const pager=createCandidateScrollPager(), calls=[];
  const list=(revision,count,hasMore=true)=>({revision,count,hasMore,request: size => calls.push([revision,count,size])});
  const initial=list(1,6);
  pager.geometry(initial,0,340,342);
  const cleanup=pager.scheduleInitial?.(initial);
  assert.deepEqual(calls,[],"first page is immediate with no additional engine work");
  tick();
  assert.deepEqual(calls,[[1,6,6]],"one extra native page fills the strip before any gesture");
  const filled=list(1,12); pager.scheduleInitial?.(filled); tick();
  assert.equal(calls.length,1,"never load more just because the newly appended items fit");
  pager.geometry(filled,310,340,650);pager.phase(filled,"interacting");
  assert.deepEqual(calls,[[1,6,6],[1,12,undefined]],"ordinary scrolling continues to load the next batch");
  cleanup?.();
  // New composition, rapid edits and backspace are new revisions; cancel old effects.
  pager.phase(initial,"idle");
  let cancel;
  for(let rev=2;rev<82;rev++){
    cancel?.(); cancel=pager.scheduleInitial?.(list(rev,6));
  }
  assert.equal(calls.length,2);
  tick(); assert.deepEqual(calls.at(-1),[81,6,6]);
  // Long candidates already fill the viewport, so don't spend a page on them.
  const full=list(82,6);pager.geometry(full,0,330,850);pager.scheduleInitial?.(full);tick();
  assert.equal(calls.length,3);
  // User-supplied schemes may have 5, 8 or 9 entries. One page, with 12 as cap.
  for (const [revision,count,size] of [[83,5,5],[84,8,4],[85,9,3]]){
    pager.geometry(list(revision,count),0,380,382);pager.scheduleInitial?.(list(revision,count));tick();
    assert.deepEqual(calls.at(-1),[revision,count,size]);
  }
  const oldHost=list(86,6);
  pager.visibleTail(oldHost,true);pager.scheduleInitial?.(oldHost);tick();
  assert.deepEqual(calls.at(-1),[86,6,6]);
  const end=list(87,4,false);pager.scheduleInitial?.(end);tick();
  const expanded=list(88,6,false);pager.scheduleInitial?.(expanded);tick();
  const enough=list(89,10);pager.scheduleInitial?.(enough);tick();
  assert.equal(calls.length,7,"terminal, expanded or already sufficient menus must not prefetch");
  const interrupted=list(90,6);pager.geometry(interrupted,0,340,342);
  cancel=pager.scheduleInitial?.(interrupted);pager.phase(interrupted,"interacting");tick();
  assert.deepEqual(calls.at(-1),[90,6,undefined]);assert.equal(calls.length,8,"pan and prefetch must not request the same page");
  cancel?.();
});

test("real strip effect and keyboard loader prefetch one page without changing candidates' selection anchors", () => {
  const scheduled=new Map();let seq=0;
  const {createCandidateScrollPager}=load("keyboard/runtime/CandidateScrollPager.ts",["createCandidateScrollPager"], {
    setTimeout:fn=>(scheduled.set(++seq,fn),seq),clearTimeout:id=>scheduled.delete(id)
  });
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{
    KEY_PAGE_DOWN:0xff56, KEY_PAGE_UP:0xff55, KEY_UP:0xff52, KEY_DOWN:0xff54,T9_SCHEMA_ID:"wanxiang_t9"
  });
  const {currentPageEntries}=load("core/rime/CandidateView.ts",["currentPageEntries"]);
  const read=p=>fs.readFileSync(path.join(root,p),"utf8");
  const src=read("keyboard.tsx"), bar=read("keyboard/components/CandidateBar.tsx");
  const part=(s,start,end)=>s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
  const effects=part(bar,"  const list = ","  const headerMode")+
    part(bar,"  useEffect(() => {\n    // The first page is already visible.","  useEffect(() => {\n    if (candidateScrollTimerRef.current")+
    "\n globalThis.list = list;";
  const execute=stripTypeScriptTypes(effects,{mode:"transform"});
  for(const [total,compositionActive] of [[43,true],[8,true],[18,false],[4,true]]){
    const fixture=createPagedRimeSession(total,6), engine=new RimeEngine(fixture.session), store=new CandidateViewStore();
    const scope=vm.createContext({engineRef:{current:engine},utilityRef:{current:null},candidateStore:store,
      expandedDirtyRef:{current:false},candidateExpanded:false,currentPageEntries,publish:()=>assert.fail("native anchor moved")});
    vm.runInContext(stripTypeScriptTypes(part(src,"  function candidateMenuStillMatches(","  function openExpandedCandidates()"),{mode:"transform"})+
      "\n globalThis.loadMore = loadMoreStripCandidates;",scope);
    const publish=(key)=>{const ctx=fixture.session.context;
      store.publish(currentPageEntries(ctx),0,compositionActive,!compositionActive,key,!ctx.menu.isLastPage)};
    const pager=createCandidateScrollPager();let cleanup;
    const render=(overrides={})=>{
      const view=store.getSnapshot();
      cleanup?.();
      const ui=vm.createContext({props:{...view,ready:true,error:null,expanded:false,onLoadMore:scope.loadMore,...overrides},
        visibleCandidates:view.candidates,paging:{current:pager},centerWidth:340,useEffect(fn){cleanup=fn()}});
      vm.runInContext(execute,ui);pager.geometry(ui.list,0,340,342);return ui.list;
    };
    const tick=()=>{const pending=Array.from(scheduled.values());scheduled.clear();for(const fn of pending)fn()};
    publish("ni");const revision=store.getSnapshot().revision;
    const before={...fixture.counts};
    render(); assert.deepEqual(fixture.counts,before,"no paging on first render");
    assert.equal(store.getSnapshot().candidates.length,Math.min(total,6));
    tick();
    const expected=Math.min(total,12);
    assert.equal(store.getSnapshot().candidates.length,expected);
    assert.equal(store.getSnapshot().revision,revision);
    assert.equal(fixture.counts.pageDown-before.pageDown,total>6?1:0);
    assert.equal(fixture.counts.pageUp-before.pageUp,total>6?1:0);
    assert.equal(fixture.counts.context-before.context,total>6?5:0,"four collector reads plus one anchor check");
    assert.deepEqual(fixture.state(),{page:0,highlight:0});
    assert.deepEqual(Array.from(store.getSnapshot().candidates,c=>c.originalIndex),Array.from({length:expected},(_,i)=>i));
    const picked=[];fixture.session.selectCandidate=i=>(picked.push(i),true);
    engine.selectCandidate(store.getSnapshot().candidates[expected-1].originalIndex);assert.deepEqual(picked,[expected-1]);
    // The native store changes before the UI effect gets a chance to clean up.
    publish("nin");render();publish("ni");const moved={...fixture.counts};tick();
    assert.deepEqual(fixture.counts,moved,"stale timer cannot touch native state");
    render({expanded:true});tick();assert.deepEqual(fixture.counts,moved);
    render({ready:false});tick();assert.deepEqual(fixture.counts,moved);
    render();scope.expandedDirtyRef.current=true;tick();assert.deepEqual(fixture.counts,moved);
    cleanup?.();
  }
});

test("ordinary candidate store appends real absolute indices without changing tap generation or keyboard text",()=>{
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{KEY_PAGE_DOWN:0xff56,KEY_PAGE_UP:0xff55,KEY_UP:0xff52,KEY_DOWN:0xff54,T9_SCHEMA_ID:"wanxiang_t9"});
  const {currentPageEntries}=load("core/rime/CandidateView.ts",["currentPageEntries"]);
  const fixture=createPagedRimeSession(43,6,0,2), engine=new RimeEngine(fixture.session), store=new CandidateViewStore();
  const base=currentPageEntries(fixture.session.context);
  store.publish(base,2,true,false,"ni",true);
  const rev=store.getSnapshot().revision;
  assert.equal(fixture.counts.pageDown,0);
  for(const [skip,expected] of [[6,18],[18,30],[30,42],[42,43]]){
    const previous={...fixture.counts};
    const batch=engine.collectCandidateBatch(skip+12,skip);
    const keyCalls=["pageDown","pageUp","highlight"].reduce((n,k)=>n+fixture.counts[k]-previous[k],0);
    assert.ok(fixture.counts.context-previous.context<=keyCalls+2,"at most one menu snapshot per navigation plus initial and restore");
    assert.equal(store.appendPage(rev,skip,batch),true);
    assert.equal(store.getSnapshot().candidates.length,expected);
    assert.deepEqual(fixture.state(),{page:0,highlight:2});
  }
  assert.equal(store.getSnapshot().hasMore,false);
  assert.equal(store.getSnapshot().revision,rev);
  assert.deepEqual(Array.from(store.getSnapshot().candidates,c=>c.originalIndex),Array.from({length:43},(_,i)=>i));
  const selected=[]; fixture.session.selectCandidate=i=>(selected.push(i),true); engine.selectCandidate(store.getSnapshot().candidates[22].originalIndex);
  assert.deepEqual(selected,[22]);
  assert.equal(store.publish(base,2,true,false,"ni",true),false,"same native anchor does not snap strip back");
  store.publish(base,2,true,false,"nin",true);
  assert.equal(store.getSnapshot().candidates.length,6);
  assert.equal(store.appendPage(rev,6,{items:[],hasMore:false}),false,"old composition ignored even with same first page");
});

test("toolbar optical axis centers the ink, not the symbol canvas, without changing hit frames", () => {
  const rasters = new Map();
  const calls = [];
  const { toolbarGlyph, TOOLBAR_OPTICAL_DROP_PT } = load("keyboard/toolbar/glyphMetrics.ts",
    ["toolbarGlyph", "TOOLBAR_OPTICAL_DROP_PT"], {
      UIImage: { fromSFSymbol(name) {
        calls.push(name);
        const r = rasters.get(name);
        if (!r) return null;
        return { applySymbolConfiguration() {
          return { width: r.w, height: r.h, renderedIn: () => r.raster };
        } };
      }},
      UIImageSymbolConfiguration: { pointSize: n => n }
    });
  // Asymmetric and symmetric masks include transparent padding and antialiasing.
  for (const [name, width, height, rows] of [
    ["bubble", 16, 14, [[2,200],[3,255],[9,127]]],
    ["bottom-heavy", 14, 19, [[8,30],[12,190],[15,255]]],
    ["centered", 20, 12, [[2,100],[9,100]]],
    ["tall", 13, 21, [[8,100],[20,200]]]
  ]) {
    const bytes = new Uint8Array(width * height * 4);
    let mass=0, moment=0;
    for (const [y, a] of rows) { bytes[(y*width+3)*4+3] = a; mass+=a; moment+=(y+.5)*a; }
    const raster = { getPixelData: () => ({width, height, data:{toUint8Array:()=>bytes}}) };
    rasters.set(name, {w:width, h:height, raster});
    const g = toolbarGlyph(name,20);
    assert.ok(g && g.image === raster);
    const renderedInk = (moment/mass/height - .5) * g.height;
    assert.ok(Math.abs(renderedInk + g.offsetY - TOOLBAR_OPTICAL_DROP_PT) < 1e-8);
    assert.equal(toolbarGlyph(name,20),g);
    assert.equal(calls.filter(v=>v===name).length,1);
  }
  assert.equal(TOOLBAR_OPTICAL_DROP_PT, 2);
  assert.equal(toolbarGlyph("unavailable",20),null);
  assert.equal(toolbarGlyph("unavailable",20),null);
  assert.equal(calls.filter(v=>v==="unavailable").length,1);
  const sr = p => fs.readFileSync(path.join(root,p),"utf8");
  assert.doesNotMatch(sr("keyboard/toolbar/toolCatalog.ts"),/opticalOffsetY/);
  for (const p of ["keyboard/toolbar/ToolbarStrip.tsx","keyboard/components/CandidateBar.tsx"]) {
    assert.match(sr(p), /<ToolbarGlyph\b/);
    assert.match(sr(p), /contentShape="rect"/);
  }
  assert.match(sr("keyboard/components/CandidateBar.tsx"), /toolbarMode\s*\?\s*<ToolbarGlyph/);
});

test("idle glyph preparation yields between symbols, cancels for typing and reuses the cache", () => {
  const queue = new Map(), prepared=[], refresh=[];
  let id=0;
  const m=load("keyboard/toolbar/glyphMetrics.ts",
    ["prepareToolbarGlyphs","cachedToolbarGlyph"], {
      setTimeout(fn) { queue.set(++id,fn); return id; }, clearTimeout(n){queue.delete(n);},
      UIImage:{fromSFSymbol(name){prepared.push(name); return null;}},
      UIImageSymbolConfiguration:{pointSize:n=>n}
    });
  function step(){const [k,fn]=queue.entries().next().value;queue.delete(k);fn();}
  const names=["house","clipboard","text.bubble","scissors","doc.on.doc","doc.on.clipboard","selection.pin.in.out","keyboard.chevron.compact.down"];
  for (const name of names) m.cachedToolbarGlyph(name,20);
  assert.equal(prepared.length,0);
  const stop=m.prepareToolbarGlyphs(names,20,()=>refresh.push("first"));
  assert.equal(prepared.length,0);
  step(); step(); stop();
  assert.equal(queue.size,0);
  assert.deepEqual(prepared,names.slice(0,2));
  m.prepareToolbarGlyphs(names,20,()=>refresh.push("complete"));
  while (queue.size) {const n=prepared.length;step();assert.equal(prepared.length,n+1);}
  assert.deepEqual(prepared,names);
  assert.deepEqual(refresh,["complete"]);
  for(let i=0;i<30;i++) m.prepareToolbarGlyphs(names,20,()=>refresh.push("unnecessary"));
  assert.equal(queue.size,0);
  assert.deepEqual(refresh,["complete"]);
  m.prepareToolbarGlyphs(names,22,()=>refresh.push("resized"));
  while(queue.size) step();
  assert.equal(prepared.length,names.length*2);
  assert.deepEqual(refresh,["complete","resized"]);
});

test("numeric rail returns to the entry surface only after a committed symbol", () => {
  const source = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const dispatchBody = source.slice(source.indexOf("  function dispatch(command:"),source.indexOf("  function moveSpaceDrag("));
  const rail = source.slice(source.indexOf("key={`numeric-symbol-"),source.indexOf("</Text>",source.indexOf("key={`numeric-symbol-")));
  const tap = rail.match(/onTapGesture=\{\(\) => \{([\s\S]*?)\n\s*\}\}/)[1];
  const { InputController } = load("core/input/InputController.ts",["InputController"],{KEY_BACKSPACE:8,KEY_RETURN:13,KEY_SPACE:32});
  const { StartupInputBuffer, executeUnreadyInputFallback } = load("keyboard/input/UnreadyInputFallback.ts",["StartupInputBuffer","executeUnreadyInputFallback"]);
  const { FROZEN_NUMERIC_SYMBOLS: symbols, FROZEN_NUMERIC_DIGIT_ROWS }=load("layout/numeric.ts",["FROZEN_NUMERIC_SYMBOLS","FROZEN_NUMERIC_DIGIT_ROWS"]);
  const {resolvedKeyActionMap}=load("keyboard/actions/defaultKeyActions.ts",["resolvedKeyActionMap"]);
  const qwerty=load("layout/qwerty.ts",["qwertyLetter","FROZEN_QWERTY_ROWS"],{resolvedKeyActionMap});
  const t9=load("layout/t9.ts",["t9Digit","FROZEN_T9_ROWS"],{resolvedKeyActionMap});
  const special=load("keyboard/actions/specialKeyActions.ts",["backspaceActionMap","spaceActionMap"]);
  const {createKeyboardKeyCatalog}=load("keyboard/layout/KeyCatalog.ts",["createKeyboardKeyCatalog"],{...qwerty,...t9,...special,FROZEN_NUMERIC_DIGIT_ROWS});
  const catalog=createKeyboardKeyCatalog({qwerty:{},t9:{}},{label:"清",command:{type:"clearComposition"}});
  const ref=current=>({current});
  function view(initial, ascii=false, ready=true, consumed=null) {
    const history=[], startupInput=new StartupInputBuffer();
    const engine={asciiMode:ascii,peek:()=>({context:consumed?{preedit:"ni"}:null,commit:null}),processKey:()=>consumed};
    const controller=new InputController(engine);
    const ctx=vm.createContext({history,item:null,ready,controllerRef:ref(ready?controller:null),startupInput,
      numericOriginRef:ref(undefined),surfaceLayer:initial,asciiMode:ascii,engineRef:ref(engine),utilityRef:ref(null),utilityForCommand:()=>undefined,
      feedbackRef:ref({hapticsEnabled:true}),touchDiagnosticsRef:ref(null),rimeFailedRef:ref(false),
      firstInputBeforeReadyRef:ref(false),activeStartupTraceRef:ref(null),props:{},hostAsciiRef:ref(false),shiftedRef:ref(false),
      capsLockedRef:ref(false),lastShiftTapRef:ref(0),compositionActiveRef:ref(Boolean(consumed)),
      markedTextActiveRef:ref(false),candidateExpanded:false,candidateStore:{getSnapshot:()=>({candidates:[]})},
      t9PinyinStore:{getSnapshot:()=>({compositionActive:false})},sync:{idle(){}}, isHostCommand:()=>false,
      setAuxiliarySurface(){},setSymbolCategory(){},playKeyboardHaptic(){},dispatchKeyboardAction:fn=>fn(),
      setSurfaceLayer:next=>{ctx.surfaceLayer=typeof next==="function"?next(ctx.surfaceLayer):next;},
      executeUnreadyInputFallback,editController:{insertTextReplacingSelectAll:x=>history.push(x)},
      insertHostText:x=>history.push(x),publish:s=>{if(s.commit)history.push(s.commit)}});
    // Execute the actual wired onTap handler, same dispatcher and real input controller.
    vm.runInContext(stripTypeScriptTypes(dispatchBody+"\nfunction railTap(){"+tap+"\n}",{mode:"transform"}),ctx);
    return {ctx,history,press:item=>{ctx.item=item;ctx.railTap()}, enter:(key=catalog.qwerty.numbers)=>ctx.dispatch(key.actions.tap)};
  }
  for(const [layout,origin,key] of [["九键","main",catalog.t9.numeric],["26键","main",catalog.qwerty.numbers],["英文","main",catalog.qwerty.numbers],["符号","symbols",catalog.symbols.numbers]]) for(const item of symbols) {
    const k=view(origin,layout==="英文");k.enter(key);k.press(item);
    assert.deepEqual(k.history,[item.value],layout+" commits exactly once");
    assert.equal(k.ctx.surfaceLayer,origin,layout+" restores its entry surface");
  }
  const numeric=view("numeric");numeric.press(symbols[0]);assert.equal(numeric.ctx.surfaceLayer,"numeric");
  const ordinary=view("main");ordinary.enter();
  for(const key of [catalog.numericRows[0][0],catalog.numericRows[0][1],catalog.numeric.dot,catalog.numeric.equal])ordinary.ctx.dispatch(key.actions.tap);
  assert.equal(ordinary.ctx.surfaceLayer,"numeric");assert.deepEqual(ordinary.history,["1","2",".","="]);
  const unready=view("symbols",false,false);unready.enter();unready.press(symbols[0]);
  assert.deepEqual(unready.history,["+"]);assert.equal(unready.ctx.surfaceLayer,"symbols");
  const queued=view("main",false,false);queued.enter();queued.ctx.startupInput.offer({type:"character",text:"n"},false);
  queued.press(symbols[0]);assert.equal(queued.ctx.surfaceLayer,"numeric");
  queued.ctx.controllerRef.current={dispatch:(cmd)=>({snapshot:{context:null,commit:null},skipPublish:true,
    shifted:false,capsLocked:false,lastShiftTapAt:0,...(cmd.type==="insertLiteral"?{insertText:cmd.text}:{})})};
  queued.ctx.startupInput.drain(cmd=>queued.ctx.dispatch(cmd,true));
  assert.deepEqual(queued.history,["+"]);assert.equal(queued.ctx.surfaceLayer,"main");
  const composing=view("main",false,true,{consumed:true,context:{preedit:"ni+"},commit:null});
  composing.enter();composing.press(symbols[0]);assert.deepEqual(composing.history,[]);assert.equal(composing.ctx.surfaceLayer,"numeric");
  const commit=view("main",false,true,{consumed:true,context:null,commit:"你。"});
  commit.enter();commit.press(symbols[6]);assert.deepEqual(commit.history,["你。"]);assert.equal(commit.ctx.surfaceLayer,"main");
  const failed=view("main");failed.enter();failed.ctx.insertHostText=()=>{throw Error("host write rejected")};
  assert.throws(()=>failed.press(symbols[0]),/host write/);assert.equal(failed.ctx.surfaceLayer,"numeric");
});

test("isolated Wanxiang utilities never write prefixes, expressions or prompts; selecting restores the parked native input", () => {
  const {WanxiangUtilitySession}=load("keyboard/runtime/WanxiangUtilitySession.ts",["WanxiangUtilitySession"],{KEY_BACKSPACE:0xff08});
  const {utilityForCommand}=load("keyboard/actions/utilityActions.ts",["utilityForCommand"]);
  const {RimeEngine}=load("core/rime/RimeEngine.ts",["RimeEngine"],{
    KEY_PAGE_DOWN:0xff56,KEY_PAGE_UP:0xff55,KEY_DOWN:0xff54,KEY_UP:0xff52,KEY_ESCAPE:0xff1b,T9_SCHEMA_ID:"wanxiang_t9"});
  const {InputController}=load("core/input/InputController.ts",["InputController"],{KEY_BACKSPACE:0xff08,KEY_RETURN:0xff0d,KEY_SPACE:32});
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const {applyRimeHostText}=load("keyboard/input/RimeHostTextBridge.ts",["applyRimeHostText"]);
  const {currentPageEntries}=load("core/rime/CandidateView.ts",["currentPageEntries"]);
  const source=fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const take=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
  const ref=current=>({current});
  const mode=t=>({type:"rimeText",text:t});
  const literal=t=>({type:"insertLiteral",text:t,returnTo:"main"});
  const character=text=>({type:"character",text});
  const key=type=>({type});
  // These are actual native Rime 1.16.1/Wanxiang snapshots measured in the
  // isolated probe (only the dynamic dates are fixed to the recorded day).
  const candidate=(text,comment="")=>({text,comment});
  const nativeMenus={
    "`":[candidate("`"),candidate("```")],"`riyue":[candidate("冐","〔音chang,mao・基本〕"),candidate("明","〔音ming・基本〕"),candidate("昌")],
    V:[candidate("V"),candidate("v"),candidate("VA")],"V1+":[candidate("1+","解析失败")],
    "V1+2":[candidate("3"),candidate("1+2=3")],
    "V3*4":[candidate("12"),candidate("3*4=12")],"V6/2":[candidate("3"),candidate("6/2=3")],
    "V1.5+2":[candidate("3.5"),candidate("1.5+2=3.5")],
    "Vfoo":[candidate("nil"),candidate("foo=nil")],
    "Va":[candidate("VA"),candidate("van"),candidate("vat"),candidate("VAX"),candidate("var")],
    "Vg":[candidate("VGA"),candidate("V怪客"),candidate("g:十亿"),candidate("1000000000","十亿"),candidate("g = 1000000000","十亿")],
    "V2==2":[candidate("true"),candidate("2==2=true")],
    "Vbase255,16":[candidate("FF"),candidate("base(255, 16) = FF")],
    "Vsin":[candidate("sin:正弦"),candidate("错误: 参数无效")],
    R:[candidate("R"),candidate("r")],"R123.45":[candidate("一百二十三点四五","〔小写〕"),candidate("壹佰贰拾叁元肆角伍分","〔大写〕")],
    N:[candidate("N")],"N20270102":[candidate("2027年01月02日"),candidate("2027-01-02")],
    U:[candidate("U")],"U4e2d":[candidate("中","〔字符〕"),candidate("U+4E2D","〔码点〕")],
    onl:[candidate("丙午年(马)冬月廿五"),candidate("only")],
    orc:[candidate("2027年01月02日"),candidate("2027-01-02"),candidate("27年1月2日"),candidate("1月2日"),candidate("二〇二七年一月二日"),candidate("丙午年庚子月辛巳日己丑时"),candidate("ordinary")],
    osj:[candidate("01:33"),candidate("01点33分"),candidate("丑时(鸡鸣｜四更)"),candidate("哦时间")],
    nihao:[candidate("你好")]
  };
  let opened=0,closed=0,doc="明",marked="",hostEdits=[],mainCommands=[],utilityActive=false;
  class Session {
    constructor(){opened++;this.id="wanxiang_lite";this.input="";this.pending=null;this.options={};}
    get currentSchema(){return {id:this.id}}
    selectSchema(id){this.id=id;return true}
    getOption(k){return this.options[k]??false}
    setOption(k,v){this.options[k]=v}
    get context(){
      if(!this.input)return null;
      const preedit=this.input==="`"?"`〔反查：拆分|笔画〕":this.input.startsWith("V")?this.input+"〔计算器〕"
        :this.input.startsWith("`")?this.input.slice(1):this.input;
      return {preedit,cursorPos:this.input.length,commitTextPreview:nativeMenus[this.input]?.[0]?.text??this.input,
        menu:{pageNo:0,pageSize:6,highlightedIndex:0,isLastPage:true,candidates:nativeMenus[this.input]??[]}};
    }
    get commit(){const c=this.pending;this.pending=null;return c}
    processKey(k){
      if(k===0xff1b){this.clearComposition();return true}
      if(k===0xff08){this.input=this.input.slice(0,-1);return true}
      if(k===32||k===0xff0d){this.pending=this.context?.commitTextPreview??null;this.input="";return true}
      // A native translator can consume a punctuation key as an unexpected
      // internal commit. It is never an explicit result selection.
      if(k===33 && this.input.startsWith("V")){this.pending="Vraw";this.input="";return true}
      this.input+=String.fromCodePoint(k);return true;
    }
    selectCandidate(index){const c=this.context?.menu.candidates[index];if(!c)return false;this.pending=c.text;this.input="";return true}
    clearComposition(){this.input=""}
    close(){closed++}
  }
  const mainNative=new Session(),main=new RimeEngine(mainNative),store=new CandidateViewStore();
  const scope=vm.createContext({engineRef:ref(main),utilityRef:ref(null),Rime:{Session},RimeEngine,WanxiangUtilitySession,utilityForCommand,
    selection:{chineseLayout:"qwerty"},hostAsciiRef:ref(false),surfaceLayer:"main",numericOriginRef:ref(undefined),
    markedTextActiveRef:ref(false),compositionActiveRef:ref(false),candidateStore:store,shiftedRef:ref(false),capsLockedRef:ref(false),
    lastShiftTapRef:ref(0),controllerRef:ref(new InputController(main)),touchDiagnosticsRef:ref(null),rimeFailedRef:ref(false),
    startupInput:{offer:()=>false},asciiMode:false,candidateExpanded:false,feedbackRef:ref({}),
    t9PinyinStore:{getSnapshot:()=>({compositionActive:false})},sync:{noteLocalEdit(){},idle(){}},isHostCommand:c=>["copy","cut","nextKeyboard"].includes(c.type),
    executeHostCommand:c=>{mainCommands.push(c.type)},setUtilityOpen:v=>{utilityActive=v},
    setSurfaceLayer:v=>{scope.surfaceLayer=typeof v==="function"?v(scope.surfaceLayer):v},setShifted(){},setCapsLocked(){},setAuxiliarySurface(){},setSymbolCategory(){},
    clearKeyboardActionQueue(){},cancelStartupInput(){},resetExpandedCandidates(){},dispatchKeyboardAction:fn=>fn(),playKeyboardHaptic(){},
    executeUnreadyInputFallback(){return false},openAuxiliarySurface(){},applyRimeHostText,rememberRecentSymbol:h=>h,setRecentSymbols(){},
    CustomKeyboard:{get textBeforeCursor(){return doc},textAfterCursor:"",setMarkedText(t){marked=t;hostEdits.push(["mark",t])},
      unmarkText(){doc+=marked;marked="";hostEdits.push(["unmark"])},deleteBackward(){doc=doc.slice(0,-1)}},
    editController:{consumeSelectionForDeletion:()=>false,insertTextReplacingSelectAll(t){doc+=t;hostEdits.push(["insert",t])}},
    insertHostText(t){doc+=t;hostEdits.push(["insert",t])},
    publish(snapshot){
      scope.markedTextActiveRef.current=applyRimeHostText({snapshot,visiblePreedit:snapshot.context?.preedit??"",
        cursor:snapshot.context?.cursorPos??0,markedTextActive:scope.markedTextActiveRef.current,
        insertCommittedText:scope.insertHostText,host:scope.CustomKeyboard});
      scope.compositionActiveRef.current=Boolean(snapshot.context?.preedit);
      store.publish(currentPageEntries(snapshot.context),0,scope.compositionActiveRef.current,true);
    }});
  vm.runInContext(stripTypeScriptTypes(take("  function publishUtility(","  function publish(snapshot:")+
    take("  function dispatch(command:","  function moveSpaceDrag(")+
    take("  function selectCandidate(index:","  function selectT9Pinyin("),{mode:"transform"}),scope);
  const dispatch=scope.dispatch, entries=()=>Array.from(store.getSnapshot().candidates,e=>e.candidate.text);
  const pick=index=>scope.selectCandidate(index,store.getSnapshot().revision);
  const mutations=()=>hostEdits.map(x=>x[1]).filter(Boolean);
  // The actual repeating-backspace controller fires beyond the empty
  // lookup buffer. All subsequent repeats must still belong to the tool.
  dispatch(mode(String.fromCharCode(96)));
  dispatch(character("r"));
  let timerId=0;const timers=new Map();
  const {createBackspaceRepeatController}=load("keyboard/input/BackspaceRepeatController.ts",["createBackspaceRepeatController"],{
    setTimeout:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId},clearTimeout:id=>timers.delete(id)});
  const repeat=createBackspaceRepeatController();
  repeat.start(()=>dispatch(key("backspace")));
  for(let n=0;n<5;n++){const [id,t]=Array.from(timers).find(([,entry])=>entry.ms===82);timers.delete(id);t.fn();}
  repeat.stop();
  assert.equal(doc,"明");assert.equal(utilityActive,true);
  dispatch(key("clearComposition"));assert.equal(utilityActive,false);assert.equal(doc,"明");
  hostEdits=[];
  // Opening a tool does not send either its prefix or its prompt as marked
  // text, even when the main Rime session already has a pending composition.
  for(const c of "nihao")dispatch(character(c));
  assert.equal(opened,2); assert.equal(doc,"明");assert.equal(marked,"nihao");
  dispatch(mode("V")); assert.equal(opened,3);assert.equal(doc,"明");assert.equal(marked,"");assert.equal(mainNative.input,"nihao");
  assert.equal(utilityActive,true);assert.equal(scope.surfaceLayer,"numeric");assert.deepEqual(entries(),[]);
  dispatch(key("space"));dispatch(key("return"));assert.equal(doc,"明");
  dispatch(literal("1"));dispatch(literal("+"));assert.equal(scope.surfaceLayer,"numeric");assert.deepEqual(entries(),[]);
  dispatch(key("return"));assert.equal(doc,"明");
  dispatch(literal("!"));assert.equal(doc,"明");assert.equal(utilityActive,true);
  dispatch(literal("2"));assert.deepEqual(entries(),["3","1+2=3"]);
  const selectedRevision=store.getSnapshot().revision;
  pick(0);scope.selectCandidate(0,selectedRevision);
  assert.equal(doc,"明3");assert.equal(marked,"nihao");assert.equal(mainNative.input,"nihao");assert.equal(closed,2);assert.equal(scope.surfaceLayer,"main");
  dispatch(key("space"));assert.equal(doc,"明3你好");assert.equal(marked,"");
  // Reverse lookup produces a native character on tap; escape or bare
  // prefix/empty result never writes the display-only bracketed hint.
  dispatch(mode("`"));assert.deepEqual(entries(),[]);dispatch(key("space"));
  for(const char of "riyue")dispatch(character(char));
  assert.ok(entries().includes("明"));pick(1);assert.equal(doc,"明3你好明");
  dispatch(mode("`"));for(const char of "riyue")dispatch(character(char));dispatch(key("space"));assert.equal(doc,"明3你好明冐");
  for(const input of ["V","R","N","U","`","onl","orc","osj"]){
    dispatch(mode(input));const before=doc;
    const revision=store.getSnapshot().revision;
    scope.dismissPostCommitSuggestions(revision);assert.equal(doc,before);assert.equal(utilityActive,false);
    scope.dismissPostCommitSuggestions(revision);assert.equal(doc,before);
  }
  // Test explicit feature switches, calculator decimal and the native
  // calculator's result/format choices, with no rail auto-return.
  dispatch(mode("V"));for(const t of ["1",".","5","+","2"])dispatch(literal(t));
  assert.deepEqual(entries(),["3.5","1.5+2=3.5"]);assert.equal(scope.surfaceLayer,"numeric");
  dispatch(literal("="));assert.ok(doc.endsWith("3.5"));
  dispatch(mode("V"));dispatch(mode("R"));for(const t of ["1","2","3",".","4","5"])dispatch(literal(t));
  assert.ok(entries().includes("壹佰贰拾叁元肆角伍分"));pick(1);assert.ok(doc.endsWith("壹佰贰拾叁元肆角伍分"));
  dispatch(mode("N"));for(const t of "20270102")dispatch(literal(t));pick(1);assert.ok(doc.endsWith("2027-01-02"));
  dispatch(mode("U"));for(const t of "4e2d")dispatch(character(t));pick(0);assert.ok(doc.endsWith("中"));
  dispatch(mode("orc"));assert.deepEqual(entries(),["2027年01月02日","2027-01-02","27年1月2日","1月2日","二〇二七年一月二日","丙午年庚子月辛巳日己丑时"]);
  pick(4);assert.ok(doc.endsWith("二〇二七年一月二日"));
  dispatch(mode("osj"));assert.deepEqual(entries(),["01:33","01点33分","丑时(鸡鸣｜四更)"]);pick(2);assert.ok(doc.endsWith("丑时(鸡鸣｜四更)"));
  dispatch(mode("V"));for(const t of "sin")dispatch(character(t));assert.deepEqual(entries(),[]);dispatch(key("space"));
  dispatch(key("clearComposition"));assert.equal(utilityActive,false);
  dispatch(mode("V"));dispatch(character("a"));assert.deepEqual(entries(),[]);dispatch(key("return"));dispatch(key("clearComposition"));
  dispatch(mode("V"));dispatch(character("g"));assert.deepEqual(entries(),["1000000000","g = 1000000000"]);dispatch(literal("="));assert.ok(doc.endsWith("1000000000"));
  dispatch(mode("V"));for(const t of "2==2")dispatch(mode(t));assert.deepEqual(entries(),["true","2==2=true"]);dispatch(key("space"));assert.ok(doc.endsWith("true"));
  dispatch(mode("V"));for(const t of "base255,16")dispatch(character(t));assert.deepEqual(entries(),["FF","base(255, 16) = FF"]);dispatch(key("space"));assert.ok(doc.endsWith("FF"));

  // Host edit commands and ASCII mode are still their ordinary operations,
  // and a user-configured clipboard gesture was never remapped.
  dispatch(mode("V"));dispatch(key("cut"));assert.equal(mainCommands.at(-1),"cut");assert.equal(utilityActive,false);
  dispatch(mode("V"));dispatch(key("nextKeyboard"));assert.equal(mainCommands.at(-1),"nextKeyboard");assert.equal(utilityActive,false);
  assert.equal(utilityForCommand(key("cut")),undefined);
  assert.equal(utilityForCommand({type:"insertDirect",text:"V"}),undefined);
  assert.equal(utilityForCommand(character("a")),undefined);
  assert.equal(opened,closed+1,"all temporary native sessions released; main remains open");
  assert.ok(mutations().every(s=>!s.includes("〔反查")&&!s.includes("〔计算器〕")&&!s.includes("Vraw")));
});

test("utility scrolling retains its gesture and original native selection identities across filtered pages", () => {
  const {WanxiangUtilitySession}=load("keyboard/runtime/WanxiangUtilitySession.ts",["WanxiangUtilitySession"],{KEY_BACKSPACE:0xff08});
  const {utilityForCommand}=load("keyboard/actions/utilityActions.ts",["utilityForCommand"]);
  const {CandidateViewStore}=load("keyboard/runtime/CandidateViewStore.ts",["CandidateViewStore"]);
  const {createCandidateScrollPager}=load("keyboard/runtime/CandidateScrollPager.ts",["createCandidateScrollPager"]);
  let input="",calls=0;
  const entries=Array.from({length:60},(_,i)=>({candidate:{text:i%7===6?"not-a-lookup-result":String.fromCodePoint(0x4e00+i)},originalIndex:i}));
  const snap=()=>({context:{preedit:input,menu:{candidates:[entries[0].candidate]}},commit:null});
  const tool=new WanxiangUtilitySession(utilityForCommand({type:"rimeText",text:"`"}),{
    peek:snap,processKey:code=>{input+=String.fromCharCode(code);return {...snap(),consumed:true}},
    collectCandidateBatch:n=>({items:entries.slice(0,n),hasMore:n<entries.length}),
    selectCandidate:i=>({commit:entries[i].candidate.text,context:null}),close(){}});
  tool.type("riyue");const store=new CandidateViewStore();
  const first=tool.view();store.publish(first.candidates,0,true,false,first.inputKey,first.hasMore,first.label);
  const initial=store.getSnapshot(),rev=initial.revision;
  const list=()=>{const view=store.getSnapshot();return {revision:view.revision,count:view.candidates.length,hasMore:view.hasMore,request:()=>{
    calls++;const more=tool.view(true);store.extendUtilityPage(view.revision,view.candidates.length,more.candidates,more.hasMore);
  }}};
  const pager=createCandidateScrollPager();
  pager.phase(list(),"interacting");
  for(let i=0;i<4;i++){
    let current=list(),width=current.count*40;
    pager.geometry(current,width-100,100,width);
    assert.equal(store.getSnapshot().revision,rev);
  }
  assert.equal(calls,3);assert.equal(store.getSnapshot().hasMore,false);
  const all=store.getSnapshot().candidates;
  assert.deepEqual(Array.from(all,x=>x.originalIndex),entries.filter(e=>e.originalIndex%7!==6).map(e=>e.originalIndex));
  assert.equal(tool.choose(all[20]),all[20].candidate.text);
  assert.equal(store.extendUtilityPage(rev,all.length,all,false),false);
  assert.equal(store.extendUtilityPage(rev-1,initial.candidates.length,all,true),false);
});

test("a selected document range is not speculatively replaced before a private utility gesture",()=>{
  const {speculativeTapCommand,commandForTouchResolution}=load("keyboard/input/keyActionResolver.ts",
    ["speculativeTapCommand","commandForTouchResolution"]);
  const {utilityForCommand}=load("keyboard/actions/utilityActions.ts",["utilityForCommand"]);
  for(const text of [String.fromCharCode(96),"V","R","N","U","onl","orc","osj"]){
    const definition={semantic:{kind:"letter"},actions:{tap:{type:"character",text:"a"},swipeDown:{type:"rimeText",text}}};
    let document="保留原文", selected=document,reads=0;
    const speculative=speculativeTapCommand(definition,()=>{reads++;return selected});
    if(speculative)document=speculative.text;
    assert.equal(document,"保留原文");assert.equal(speculative,null);assert.equal(reads,1);
    assert.ok(utilityForCommand(commandForTouchResolution(definition.actions,{type:"gesture",gesture:"swipeDown"})));
    selected="";assert.equal(speculativeTapCommand(definition,()=>selected).text,"a");
  }
});

test("startup replays acknowledged queued commands before the single trace write", () => {
  const source = fs.readFileSync(path.join(root,"keyboard.tsx"),"utf8");
  const start=source.indexOf('        startupTrace?.mark("ui.firstPublished");');
  const end=source.indexOf('        startupTrace?.finish("ready");',start)+'        startupTrace?.finish("ready");'.length;
  assert.ok(start>=0 && end>start);
  const {StartupInputBuffer}=load("keyboard/input/UnreadyInputFallback.ts",["StartupInputBuffer"]);
  const startupInput=new StartupInputBuffer(), events=[];
  const startupTrace={mark:s=>events.push(s),finish:s=>events.push("write "+s)};
  startupInput.offer({type:"character",text:"n"},false);startupInput.offer({type:"space"},false);
  const scope={startupInput,startupTrace,dispatch:(c,replay)=>{assert.ok(replay);events.push("command "+c.type);}};
  vm.runInNewContext(source.slice(start,end),scope);
  assert.deepEqual(events,["ui.firstPublished","input.replayBegin","command character","input.firstReplayReturned","command space","input.replayDrained","write ready"]);
  events.length=0;vm.runInNewContext(source.slice(start,end),scope);assert.deepEqual(events,["ui.firstPublished","write ready"]);
});

test("startup report times the replayed input batch after host focus cancels the previous one", () => {
  const {formatStartupTraceReport}=load("ui/settings/formatStartupTraceReport.ts",["formatStartupTraceReport"]);
  const events=[["input.firstBeforeReady",5],["input.firstBeforeReady",17],["input.replayBegin",25],["input.firstReplayReturned",31],["input.replayDrained",36]];
  const rendered=formatStartupTraceReport({recordedAt:0,layout:"qwerty",outcome:"ready",marks:events.map(([phase,elapsedMs])=>({phase,elapsedMs}))});
  assert.ok(rendered.includes("首个暂存按键排队 8 ms"));assert.ok(rendered.includes("非屏幕呈现） 6 ms"));assert.ok(rendered.includes("暂存输入全部回放 11 ms"));
});
