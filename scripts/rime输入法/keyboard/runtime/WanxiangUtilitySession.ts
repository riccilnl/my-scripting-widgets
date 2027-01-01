import type { UtilityMode } from "../actions/utilityActions";
import type { RimeEngine, RimeSnapshot } from "../../core/rime/RimeEngine";
import { KEY_BACKSPACE } from "../../core/rime/keys";
import type { CandidateEntry } from "../../core/rime/CandidateView";

export function utilityCandidateIsResult(mode: UtilityMode, input: string, entry: CandidateEntry): boolean {
  const candidate = entry.candidate;
  const text = candidate.text;
  const comment = candidate.comment ?? "";
  if (!text || text === mode.prefix) return false;
  const argument = input.slice(mode.prefix.length);
  switch (mode.kind) {
    case "reverse":
      return !!argument && /\p{Unified_Ideograph}/u.test(text);
    case "calculator":
      // Successful calculation results are verified as native pairs below,
      // not by guessing whether a standalone dictionary word looks numeric.
      return false;
    case "number":
      return /^-?\d+(?:[.:]\d*)?$/.test(argument) && comment.startsWith("〔");
    case "date":
      return /^\d{1,}(?:-\d*)?$/.test(argument) && !/^[a-zA-Z]/.test(text);
    case "unicode":
      return !!argument && comment.startsWith("〔") && !comment.includes("错误");
    case "lunar":
      return /(?:[正冬腊〇零一二三四五六七八九十]+月[初廿卅〇零一二三四五六七八九十]+)|(?:[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥][年月日时])/.test(text);
    case "today":
      // Keep every verified official date format, including two-digit years,
      // month/day, all-Chinese numerals and stems-and-branches dates.
      return /\d{4}|[0-9〇零一二三四五六七八九十]+月[0-9〇零一二三四五六七八九十]+日|[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥][年月日时]/.test(text);
    case "clock":
      return /\d.*[:点时]\d|^[子丑寅卯辰巳午未申酉戌亥]时[（(]/.test(text);
  }
}

/**
 * Wanxiang super_calculator emits successful results as a value and a
 * formatted expression/value pair. Ordinary English candidates (Vg -> VGA)
 * can appear ahead of them. Preserve the actual pair's absolute identities
 * and accept numeric, boolean and text results alike. No JS evaluation.
 */
export function calculatorResults(argument: string, entries: CandidateEntry[]): CandidateEntry[] {
  const accepted = new Set<number>();
  const displayForm = (text: string) => text.trim().replace(/\s+/g, "");
  const raw = displayForm(argument);
  if (!raw) return [];
  const matchesExpression = (display: string) => {
    const lhs = displayForm(display);
    if (lhs === raw) return true;
    // The native legacy no-parentheses function path formats avg1,2,3
    // as avg(1, 2, 3). Its argument rendering may remove literal quotes.
    if (raw.includes("(") || raw.includes(")")) return false;
    const call = lhs.match(/^([a-zA-Z][a-zA-Z0-9_]*)\((.*)\)$/);
    return call !== null && (call[1] + call[2]) === raw.replace(/['"]/g, "");
  };
  for (const formatted of entries) {
    const equation = formatted.candidate.text;
    for (const value of entries) {
      const result = value.candidate.text;
      if (!result || result === "nil" || value === formatted ||
          /^(?:解析失败|执行错误)/.test(value.candidate.comment ?? "")) continue;
      if (!equation.endsWith(result)) continue;
      const prefix = equation.slice(0, -result.length).trimEnd();
      if (!prefix.endsWith("=") || !matchesExpression(prefix.slice(0, -1))) continue;
      accepted.add(value.originalIndex);
      accepted.add(formatted.originalIndex);
    }
  }
  return entries.filter(entry => accepted.has(entry.originalIndex));
}

type Engine = Pick<RimeEngine, "processKey" | "peek" | "collectCandidateBatch" | "selectCandidate" | "clearComposition" | "close">;

/** A private, lazily created native session. No operation here can write to
 * the application. Only choosing an actual native candidate returns a result.
 * Presentation/cancellation/dismissal need not commit the native preedit. */
export class WanxiangUtilitySession {
  private input = "";
  private snapshot: RimeSnapshot;
  private limit = 12;
  private visibleResults: CandidateEntry[] = [];

  constructor(readonly mode: UtilityMode, private readonly engine: Engine) {
    this.snapshot = engine.peek();
    if (!this.type(mode.prefix) || this.input !== mode.prefix) throw new Error("Native utility prefix unavailable");
  }

  type(text: string): boolean {
    for (const char of text) {
      // Host punctuation/emoji is not a raw native calculator/lookup key.
      // It is never passed to the host while the private tool is active.
      if (!/^[ -~]$/.test(char)) continue;
      const result = this.engine.processKey(char.codePointAt(0)!);
      // An unexpected native commit (e.g. invalid punctuation) must never be
      // delivered as utility output. The owning keyboard cancels the tool.
      if (result.commit || !result.context?.preedit) {
        // Invalid native input can complete or end the composition by itself.
        // Discard that hidden commit and restore the previous tool buffer,
        // rather than letting another queued gesture reach the document.
        const previous = this.input;
        this.engine.clearComposition();
        this.input = "";
        this.snapshot = this.engine.peek();
        for (const before of previous) {
          const replay = this.engine.processKey(before.codePointAt(0)!);
          if (!replay.consumed || replay.commit || !replay.context?.preedit) return false;
          this.input += before;
          this.snapshot = replay;
        }
        this.limit = 12;
        return previous.length > 0;
      }
      if (result.consumed) this.input += char;
      this.snapshot = result;
    }
    this.limit = 12;
    return true;
  }

  backspace(): boolean {
    if (this.input.length <= this.mode.prefix.length) return false;
    const result = this.engine.processKey(KEY_BACKSPACE);
    if (!result.consumed || result.commit || !result.context?.preedit) return false;
    this.input = Array.from(this.input).slice(0, -1).join("");
    this.snapshot = result;
    this.limit = 12;
    return true;
  }

  view(more = false) {
    if (more) this.limit += 16;
    const argument = this.input.slice(this.mode.prefix.length);
    const title = this.mode.kind === "reverse" && argument ? "反查" : this.mode.title;
    const label = argument ? title + " · " + argument : title;
    const ready = argument.length > 0 || ["lunar", "today", "clock"].includes(this.mode.kind);
    const hasMenu = ready && Boolean(this.snapshot.context?.menu?.candidates?.length);
    const batch = hasMenu ? this.engine.collectCandidateBatch(this.limit) : { items: [], hasMore: false };
    const candidates = this.mode.kind === "calculator"
      ? calculatorResults(argument, batch.items)
      : batch.items.filter(entry => utilityCandidateIsResult(this.mode, this.input, entry));
    this.visibleResults = candidates;
    return { label, candidates, hasMore: batch.hasMore && candidates.length > 0, inputKey: this.input };
  }

  choose(entry: CandidateEntry): string | null {
    if (!this.visibleResults.some(result => result.originalIndex === entry.originalIndex &&
        result.candidate.text === entry.candidate.text)) return null;
    const result = this.engine.selectCandidate(entry.originalIndex);
    // This is one complete native result, never raw preedit or a prompt.
    return result.commit === entry.candidate.text ? result.commit : null;
  }

  close(): void { try { this.engine.close(); } catch {} }
}
