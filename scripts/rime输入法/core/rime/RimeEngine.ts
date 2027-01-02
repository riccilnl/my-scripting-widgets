import type { LitePredictionMode } from "../../settings/litePrediction";
import { t9ProbeNow, type T9ProbeTiming } from "../../keyboard/runtime/T9ProbeDiagnostics";
import { KEY_DOWN, KEY_ESCAPE, KEY_PAGE_DOWN, KEY_PAGE_UP, KEY_UP } from "./keys";
import { T9_SCHEMA_ID } from "./schema";

export type RimeSnapshot = {
  context: Rime.Context | null;
  commit: string | null;
};

export type RimeProcessResult = RimeSnapshot & {
  consumed: boolean;
};

type IndexedRimeCandidate = {
  candidate: Rime.Candidate;
  originalIndex: number;
};

const T9_BRIDGE_PROBE_KEY = 0xffd4;
const T9_BRIDGE_APPLY_SELECTION_KEY = 0xffd5;
const T9_BRIDGE_PREPARE_CANDIDATE_KEY = 0xffd6;
const T9_BRIDGE_FINALIZE_CANDIDATE_KEY = 0xffd7;
const T9_BRIDGE_UNDO_SELECTION_KEY = 0xffd8;
const T9_BRIDGE_BATCH_KEY = 0xffd9;
const T9_BRIDGE_BATCH_CAPABILITY = "t9_bridge_batch_capability";
const T9_BRIDGE_BATCH_REQUEST = "t9_bridge_batch_request";
const T9_BRIDGE_BATCH_RESULT = "t9_bridge_batch_result";
const T9_BRIDGE_READY_PROPERTY = "t9_bridge_ready";
const T9_BRIDGE_OPTIONS_PROPERTY = "t9_bridge_options";
const T9_BRIDGE_OPTIONS_FORMAT = "t9_bridge_options_format";
const T9_BRIDGE_SELECTION_REQUEST_PROPERTY = "t9_bridge_selection_request";
const T9_BRIDGE_CANDIDATE_INDEX_PROPERTY = "t9_bridge_candidate_index";
const T9_BRIDGE_TARGET_SCHEMA_ID = T9_SCHEMA_ID;

function parseBridgeOptions(value: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of String(value ?? "").split(";")) {
    const label = item.trim().toLowerCase();
    if (!/^[a-zv]+$/.test(label) || seen.has(label)) continue;
    seen.add(label);
    result.push(label);
  }
  return result;
}

type T9PinyinState = {
  options: string[];
  constraints: { selected: string[]; partial: string } | null;
};

function decodeT9PinyinState(raw: string): T9PinyinState {
  // An older Lua bridge still publishes its original semicolon list.
  if (!raw.includes("|")) return { options: parseBridgeOptions(raw), constraints: null };
  const fields = raw.split("|");
  if (fields[0] !== "v1" || fields.length < 3) return { options: [], constraints: null };
  const options = parseBridgeOptions(fields[1]);
  // Never treat a truncated selection as confirmed. The old properties are
  // still available without issuing a second F23 or draining a commit.
  if (fields.length !== 5 || fields[4] !== "end" ||
      !/^(?:[a-z]+(?:'[a-z]+)*)?$/.test(fields[2]) || !/^[a-z]*$/.test(fields[3])) {
    return { options, constraints: null };
  }
  return { options, constraints: {
    selected: fields[2] ? fields[2].split("'") : [], partial: fields[3]
  } };
}

function decodeBatchRows(raw: string, start: number, limit: number): IndexedRimeCandidate[] {
  if (!raw) return [];
  const rows = raw.split(",");
  if (rows.length > limit) throw new Error("candidate batch overflow");
  const decode = (hex: string) => {
    if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error("invalid candidate encoding");
    return decodeURIComponent(hex.replace(/../g, value => "%" + value));
  };
  return rows.map((row, offset) => {
    const fields = row.split(":");
    if (fields.length !== 3 || fields[0] !== String(start + offset)) {
      throw new Error("invalid candidate index");
    }
    return { originalIndex: start + offset,
      candidate: { text: decode(fields[1]), comment: decode(fields[2]) || null } };
  });
}

export class RimeEngine {
  private t9ProbeObserver: ((timing: T9ProbeTiming) => void) | null = null;
  // Publish reads the schema identity several times per key. Cache it between
  // mutations; every engine entry point that can change the schema (ordinary
  // keys, selection, commit, clear, mode/schema switches) invalidates it.
  // The private bridge keys (probe/batch/prepare/finalize) cannot switch
  // schemas, so the cache survives a whole publish transaction.
  private t9SchemaCache: boolean | null = null;
  // ascii_mode belongs to this native session. A key, selection, schema or
  // option mutation may change it; invalidate before every such call.
  // Ordinary consecutive English keys and the next key after a Chinese
  // publish can otherwise reuse the already observed value.
  private asciiModeCache: boolean | null = null;
  // The deployed bridge revision cannot change inside a live session. Only
  // a verified "v1" is cached: a negative read may just mean no probe has
  // run yet in this session, and must not poison later checks.
  private t9BatchCapabilityCache: boolean | null = null;

  private invalidateSchemaCache(): void {
    this.t9SchemaCache = null;
    this.asciiModeCache = null;
  }

  setT9ProbeObserver(observer: ((timing: T9ProbeTiming) => void) | null): void {
    this.t9ProbeObserver = observer;
  }

  constructor(readonly session: Rime.Session) {}

  private mutateKey(keyCode: number, modifiers?: number) {
    this.asciiModeCache = null;
    return this.session.processKey(keyCode, modifiers);
  }

  /**
   * Passive state observation. Never reads session.commit because that property
   * drains Rime's pending commit. State checks must be side-effect free.
   */
  peek(): RimeSnapshot {
    return {
      context: this.session.context,
      commit: null
    };
  }

  /**
   * Capture the result of a Rime mutation. This is the only path that may drain
   * session.commit, so each commit has one explicit owner.
   */
  private captureMutation(): RimeSnapshot {
    return {
      context: this.session.context,
      commit: this.session.commit ?? null
    };
  }

  hasComposition(): boolean {
    return Boolean(this.session.context?.preedit ?? "");
  }

  processKey(keyCode: number, modifiers?: number): RimeProcessResult {
    const consumed = Boolean(this.mutateKey(keyCode, modifiers));
    this.invalidateSchemaCache();
    return {
      ...this.captureMutation(),
      consumed
    };
  }

  private prepareT9CandidateSelection(absoluteIndex: number): void {
    if (!this.isT9BridgeTargetSchema()) return;
    try {
      this.session.setProperty(
        T9_BRIDGE_CANDIDATE_INDEX_PROPERTY,
        String(Math.max(0, Math.floor(absoluteIndex)))
      );
      this.mutateKey(T9_BRIDGE_PREPARE_CANDIDATE_KEY);
    } catch {}
  }

  private finalizeT9CandidateSelection(): void {
    if (!this.isT9BridgeTargetSchema()) return;
    try {
      this.mutateKey(T9_BRIDGE_FINALIZE_CANDIDATE_KEY);
    } catch {}
  }

  selectCandidate(index: number): RimeSnapshot {
    this.prepareT9CandidateSelection(index);
    this.asciiModeCache = null;
    const changed = Boolean(this.session.selectCandidate(index));
    if (changed) this.finalizeT9CandidateSelection();
    this.invalidateSchemaCache();
    return this.captureMutation();
  }

  selectCandidateOnCurrentPage(index: number): RimeSnapshot {
    const menu = this.session.context?.menu;
    const pageNo = Math.max(0, menu?.pageNo ?? 0);
    const pageSize = Math.max(1, menu?.pageSize ?? 1);
    this.prepareT9CandidateSelection(pageNo * pageSize + index);
    this.asciiModeCache = null;
    const changed = Boolean(this.session.selectCandidateOnCurrentPage(index));
    if (changed) this.finalizeT9CandidateSelection();
    this.invalidateSchemaCache();
    return this.captureMutation();
  }

  moveHighlightedCandidate(steps: number): {
    snapshot: RimeSnapshot;
    movedSteps: number;
  } {
    const requested = Math.trunc(steps);
    let snapshot = this.peek();
    if (!requested || !snapshot.context?.preedit) return { snapshot, movedSteps: 0 };

    const direction = requested < 0 ? -1 : 1;
    const count = Math.min(8, Math.abs(requested));
    const key = direction < 0 ? KEY_UP : KEY_DOWN;
    let movedSteps = 0;

    for (let index = 0; index < count; index += 1) {
      const before = snapshot.context?.menu;
      const beforePage = before?.pageNo ?? 0;
      const beforeIndex = before?.highlightedIndex ?? 0;
      const consumed = this.mutateKey(key);
      snapshot = this.peek();
      const after = snapshot.context?.menu;
      if (!consumed || !after) break;
      if ((after.pageNo ?? 0) === beforePage && (after.highlightedIndex ?? 0) === beforeIndex) break;
      movedSteps += direction;
    }

    this.invalidateSchemaCache();
    return { snapshot, movedSteps };
  }

  /**
   * Optional T9 bridge fast path. Check its index alignment against the entire
   * native current page before trusting any returned absolute indices.
   * Unknown/older bridges and malformed responses use normal Rime paging.
   */
  private collectT9CandidateBatch(limit: number, skip: number): {
    items: IndexedRimeCandidate[]; hasMore: boolean;
  } | null {
    if (!this.isT9BridgeTargetSchema() || this.asciiMode) return null;
    const menu = this.session.context?.menu;
    if (!menu || !menu.candidates.length) return null;
    const base = Math.max(0, menu.pageNo ?? 0) * Math.max(1, menu.pageSize ?? 1);
    const start = base + Math.max(0, Math.floor(skip));
    const count = Math.floor(limit) - Math.max(0, Math.floor(skip));
    if (count < 1 || count > 64 || start + count > 2048 || menu.candidates.length > 64) return null;
    try {
      if (this.t9BatchCapabilityCache !== true) {
        if (this.session.getProperty(T9_BRIDGE_BATCH_CAPABILITY) !== "v1") return null;
        this.t9BatchCapabilityCache = true;
      }
      this.session.setProperty(T9_BRIDGE_BATCH_RESULT, "");
      this.session.setProperty(T9_BRIDGE_BATCH_REQUEST, [base, menu.candidates.length, start, count].join(","));
      if (!this.mutateKey(T9_BRIDGE_BATCH_KEY)) return null;
      const fields = String(this.session.getProperty(T9_BRIDGE_BATCH_RESULT) ?? "").split("|");
      if (fields.length !== 4 || fields[0] !== "v1" || !/^[01]$/.test(fields[3])) return null;
      const anchor = decodeBatchRows(fields[1], base, menu.candidates.length);
      if (anchor.length !== menu.candidates.length ||
          anchor.some((entry, i) => entry.candidate.text !== menu.candidates[i].text ||
            (entry.candidate.comment ?? "") !== (menu.candidates[i].comment ?? ""))) return null;
      const items = decodeBatchRows(fields[2], start, count);
      const after = this.session.context?.menu;
      if (!after || after.pageNo !== menu.pageNo || after.pageSize !== menu.pageSize ||
          after.highlightedIndex !== menu.highlightedIndex ||
          after.candidates.length !== menu.candidates.length ||
          after.candidates.some((item, i) => item.text !== menu.candidates[i].text ||
            (item.comment ?? "") !== (menu.candidates[i].comment ?? ""))) return null;
      if (fields[3] === "1" && items.length !== count) return null;
      if (skip === 0 && !items.length) return null;
      return { items, hasMore: fields[3] === "1" };
    } catch { return null; }
    finally {
      // No candidate text is retained in the Lua property after a query.
      try {
        this.session.setProperty(T9_BRIDGE_BATCH_REQUEST, "");
        this.session.setProperty(T9_BRIDGE_BATCH_RESULT, "");
      } catch {}
    }
  }

  /**
   * The public Session API has no seek. Non-T9 or unsupported bridges fall
   * back to native page traversal with a bounded restoration guard.
   */
  collectCandidateBatch(limit = 96, skip = 0): {
    items: IndexedRimeCandidate[];
    hasMore: boolean;
  } {
    const direct = this.collectT9CandidateBatch(limit, skip);
    if (direct) return direct;
    const initial = this.session.context?.menu;
    if (!initial || limit <= 0) {
      return { items: [], hasMore: false };
    }

    const originalPage = Math.max(0, initial.pageNo ?? 0);
    const originalHighlight = Math.max(0, initial.highlightedIndex ?? 0);
    const items: IndexedRimeCandidate[] = [];
    let hasMore = false;
    let guard = 0;
    let scanned = 0;
    const skipCount = Math.max(0, Math.floor(skip));

    let menu: typeof initial | undefined | null = initial;
    try {
      while (menu && scanned < limit && guard < 256) {
        const pageSize = Math.max(1, menu.pageSize ?? 1);
        const pageCandidates = menu.candidates ?? [];
        const base = Math.max(0, menu.pageNo ?? 0) * pageSize;
        const take = Math.min(pageCandidates.length, Math.ceil(limit - scanned));
        // Skip the already-published prefix by range, not candidate by candidate.
        for (let index = Math.max(0, skipCount - scanned); index < take; index++) {
          items.push({ candidate: pageCandidates[index], originalIndex: base + index });
        }
        scanned += take;
        hasMore = take < pageCandidates.length || !menu.isLastPage;
        if (scanned >= limit || menu.isLastPage) break;
        const pageBefore = menu.pageNo ?? 0;
        menu = undefined; // Re-read for restoration if the bridge throws after moving.
        const moved = this.mutateKey(KEY_PAGE_DOWN);
        // A context read crosses the native bridge and materializes the menu.
        // Reuse it through the next iteration; never reuse it across a mutation.
        menu = this.session.context?.menu;
        if (!moved || !menu || (menu.pageNo ?? 0) <= pageBefore) break;
        guard++;
      }
      if (scanned < limit) hasMore = !(menu?.isLastPage ?? true);
    } finally {
      // No mutation between scanning the last page and restoring it.
      if (!menu) menu = this.session.context?.menu;
      let restoreGuard = 0;
      while (menu && (menu.pageNo ?? 0) > originalPage && restoreGuard < 256) {
        if (!this.mutateKey(KEY_PAGE_UP)) break;
        menu = this.session.context?.menu;
        restoreGuard += 1;
      }
      while (menu && (menu.pageNo ?? 0) < originalPage && restoreGuard < 512) {
        if (!this.mutateKey(KEY_PAGE_DOWN)) break;
        menu = this.session.context?.menu;
        restoreGuard += 1;
      }
      let highlightGuard = 0;
      while (menu && (menu.pageNo ?? 0) === originalPage &&
             (menu.highlightedIndex ?? 0) !== originalHighlight && highlightGuard < 32) {
        const key = (menu.highlightedIndex ?? 0) < originalHighlight ? KEY_DOWN : KEY_UP;
        if (!this.mutateKey(key)) break;
        menu = this.session.context?.menu;
        highlightGuard += 1;
      }
      this.invalidateSchemaCache();
    }

    return {
      items,
      hasMore
    };
  }

  selectSchema(id: string): boolean {
    this.asciiModeCache = null;
    if (this.session.currentSchema?.id === id) {
      this.t9SchemaCache = id === T9_BRIDGE_TARGET_SCHEMA_ID;
      return true;
    }
    this.session.clearComposition();
    const changed = Boolean(this.session.selectSchema(id));
    if (changed) this.isLitePredictionSession = false;
    this.invalidateSchemaCache();
    this.t9BatchCapabilityCache = null;
    return changed;
  }

  get currentSchemaId(): string | null {
    return this.session.currentSchema?.id ?? null;
  }

  isT9BridgeTargetSchema(): boolean {
    if (this.t9SchemaCache === null) {
      this.t9SchemaCache = this.session.currentSchema?.id === T9_BRIDGE_TARGET_SCHEMA_ID;
    }
    return this.t9SchemaCache;
  }

  private isLitePredictionSession = false;

  get allowsLitePostPrediction(): boolean {
    return this.isLitePredictionSession && !this.asciiMode && this.session.getOption("user_predict_post") &&
      !this.session.getOption("user_predict_off") && !this.session.getOption("user_predict_reorder");
  }

  initializeLitePrediction(mode: LitePredictionMode = "inherit"): void {
    this.isLitePredictionSession = true;
    if (mode !== "inherit") {
      const selected = "user_predict_" + mode;
      for (const key of ["user_predict_post", "user_predict_reorder", "user_predict_off"]) {
        if (key !== selected && this.session.getOption(key)) this.session.setOption(key, false);
      }
      if (!this.session.getOption(selected)) this.session.setOption(selected, true);
      return;
    }
    // A new librime 1.16 session can report all three flags false even
    // when a switches/options group exists. Initialize only an undecided
    // session; never override a saved off/reorder/post choice.
    if (this.session.getOption("user_predict_off") ||
        this.session.getOption("user_predict_reorder") ||
        this.session.getOption("user_predict_post")) return;
    this.session.setOption("user_predict_post", true);
  }

  enforceWanxiangT9RuntimeContract(): void {
    if (!this.isT9BridgeTargetSchema()) return;
    this.asciiModeCache = null;
    // Scripting T9 owns these session-only display/source options. Keep both
    // option groups explicit so persisted scheme defaults cannot create a
    // second runtime controller for bridge comments or visible preedit.
    this.session.setOption("comment_off", false);
    this.session.setOption("tone_hint", false);
    this.session.setOption("toneless_hint", true);
    this.session.setOption("raw_input", false);
    this.session.setOption("tone_display", false);
    this.session.setOption("full_pinyin", true);
  }

  probeT9Bridge(): boolean {
    if (!this.isT9BridgeTargetSchema()) return false;
    try {
      this.session.setProperty(T9_BRIDGE_READY_PROPERTY, "");
      this.session.setProperty(T9_BRIDGE_BATCH_CAPABILITY, "");
      // Optional. Legacy bridges ignore this request, and their responses
      // are recognized by content even if a schema has already been probed.
      try { this.session.setProperty(T9_BRIDGE_OPTIONS_FORMAT, "v1"); } catch {}
      const consumed = Boolean(this.mutateKey(T9_BRIDGE_PROBE_KEY));
      const ready = this.session.getProperty(T9_BRIDGE_READY_PROPERTY) === "1";
      this.session.setProperty(T9_BRIDGE_READY_PROPERTY, "");
      // Verify the capability the bridge actually published instead of
      // assuming it: an older bridge can answer ready without F27/F28, and
      // install verification relies on this distinction.
      if (consumed && ready &&
          this.session.getProperty(T9_BRIDGE_BATCH_CAPABILITY) === "v1") {
        this.t9BatchCapabilityCache = true;
      }
      return consumed && ready;
    } catch {
      return false;
    }
  }

  queryT9PinyinOptions(): string[] {
    return this.queryT9PinyinState()?.options ?? [];
  }

  queryT9PinyinState(): T9PinyinState | null {
    if (!this.isT9BridgeTargetSchema()) return null;
    const observer = this.t9ProbeObserver;
    const started = observer ? t9ProbeNow() : 0;
    let processed = started;
    let read = started;
    let result: T9PinyinState | null = null;
    try {
      const consumed = this.mutateKey(T9_BRIDGE_PROBE_KEY);
      if (observer) read = processed = t9ProbeNow();
      if (!consumed) return null;
      const raw = String(this.session.getProperty(T9_BRIDGE_OPTIONS_PROPERTY) ?? "");
      if (observer) read = t9ProbeNow();
      result = decodeT9PinyinState(raw);
      return result;
    } catch {
      return null;
    } finally {
      if (observer) {
        const parsed = t9ProbeNow();
        try {
          observer({
            processMs: processed - started,
            propertyMs: read - processed,
            parseMs: parsed - read,
            totalMs: parsed - started,
            failed: result === null
          });
        } catch {}
      }
    }
  }

  readT9Constraints(): { selected: string[]; partial: string } {
    if (!this.isT9BridgeTargetSchema()) return { selected: [], partial: "" };
    try {
      const selected = String(this.session.getProperty("t9_bridge_selected") ?? "")
        .split("'").filter(item => /^[a-zv]+$/.test(item));
      const rawPartial = String(this.session.getProperty("t9_bridge_partial_prefix") ?? "");
      return { selected, partial: /^[a-zv]+$/.test(rawPartial) ? rawPartial : "" };
    } catch { return { selected: [], partial: "" }; }
  }

  supportsT9ConstraintUndo(): boolean {
    // F28 capability v1 is the first deployed bridge revision that guarantees F27.
    if (!this.isT9BridgeTargetSchema()) return false;
    if (this.t9BatchCapabilityCache === true) return true;
    try {
      if (this.session.getProperty(T9_BRIDGE_BATCH_CAPABILITY) !== "v1") return false;
    } catch { return false; }
    this.t9BatchCapabilityCache = true;
    return true;
  }

  undoT9Selection(): RimeProcessResult {
    if (!this.supportsT9ConstraintUndo()) return { ...this.peek(), consumed: false };
    return this.processKey(T9_BRIDGE_UNDO_SELECTION_KEY);
  }

  selectT9Pinyin(label: string): RimeProcessResult {
    if (!this.isT9BridgeTargetSchema()) return { ...this.peek(), consumed: false };
    const normalized = label.trim().toLowerCase();
    if (!/^[a-zv]+$/.test(normalized)) return { ...this.peek(), consumed: false };
    this.session.setProperty(T9_BRIDGE_SELECTION_REQUEST_PROPERTY, normalized);
    return this.processKey(T9_BRIDGE_APPLY_SELECTION_KEY);
  }

  commitComposition(): RimeProcessResult {
    // The native API owns the composition commit. Never synthesize it from digits.
    if (typeof this.session.commitComposition !== "function") {
      return { ...this.peek(), consumed: false };
    }
    this.asciiModeCache = null;
    const consumed = Boolean(this.session.commitComposition());
    this.invalidateSchemaCache();
    return { ...this.captureMutation(), consumed };
  }

  clearComposition(): RimeSnapshot {
    this.asciiModeCache = null;
    try {
      this.session.clearComposition();
      this.mutateKey(KEY_ESCAPE);
    } catch {}
    this.invalidateSchemaCache();
    return this.peek();
  }

  toggleAsciiMode(): RimeSnapshot {
    const current = Boolean(this.session.getOption("ascii_mode"));
    this.asciiModeCache = null;
    this.session.setOption("ascii_mode", !current);
    this.invalidateSchemaCache();
    return this.peek();
  }

  get asciiMode(): boolean {
    if (this.asciiModeCache === null) this.asciiModeCache = Boolean(this.session.getOption("ascii_mode"));
    return this.asciiModeCache;
  }

  close() {
    this.session.close();
  }
}
