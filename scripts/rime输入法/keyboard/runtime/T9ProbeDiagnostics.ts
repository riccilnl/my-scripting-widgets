/**
 * Opt-in diagnostic of input stages for both layouts and the nine-key F23 probe.
 * Stores aggregate timings; no key values, pinyin, candidate text or schema.
 * Disabled mode allocates no recorder and adds no timing calls to Rime.
 */
export const T9_PROBE_ENABLED_KEY = "rime_keyboard_f23_probe_enabled_v1";
export const T9_PROBE_LAST_KEY = "rime_keyboard_f23_probe_last_v1";
const SHARED = { shared: true } as const;
const SLOW_THRESHOLD_MS = 8;
// Small fixed histograms: bounded memory and no raw timestamps or per-key
// samples are persisted. Quantiles are the upper bound of the measured bin.
const STAGE_BOUNDS_MS = [0.25,0.5,1,2,4,8,12,16,24,32,48,64,96,128,200,500,1000,2000] as const;
export type InputStage = "beganDelivery" | "beganNative" | "beganJS" | "endedJS" |
  "beganToHostRequest" | "rimeDispatch" | "hostWrite" | "candidateUI";
export type InputStageReport = { count: number; p50UpperMs: number; p95UpperMs: number; maxMs: number };
type Histogram = { bins: number[]; count: number; maxMs: number };

export type T9ProbeTiming = {
  processMs: number;
  propertyMs: number;
  parseMs: number;
  totalMs: number;
  failed: boolean;
};
export type NativeTouchTiming = {
  phase: "began" | "ended" | "cancelled";
  deliveryMs: number;
  nativeMs: number;
  jsMs: number;
};
export type NativeTouchReport = {
  count: number;
  cancelled: number;
  deliveryMs: number;
  nativeMs: number;
  jsMs: number;
  deliveryMaxMs: number;
  nativeMaxMs: number;
  jsMaxMs: number;
  jsSlowCount: number;
};
export type T9ProbeReport = {
  version: 1;
  recordedAt: number;
  count: number;
  totalMs: number;
  processMs: number;
  propertyMs: number;
  parseMs: number;
  maxMs: number;
  slowCount: number;
  failures: number;
  touch?: NativeTouchReport;
  stages?: Partial<Record<InputStage, InputStageReport>>;
};

function storage(): any { return (globalThis as any).Storage; }
function read(key: string): unknown {
  try {
    const api = storage();
    const value = typeof api?.get === "function"
      ? api.get(key, SHARED)
      : typeof api?.getString === "function"
      ? api.getString(key, SHARED) : null;
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch { return null; }
}
function write(key: string, value: unknown): boolean {
  try {
    const api = storage();
    if (typeof api?.set === "function") return api.set(key, value, SHARED) !== false;
    if (typeof api?.setString === "function") {
      api.setString(key, JSON.stringify(value), SHARED);
      return true;
    }
  } catch {}
  return false;
}
export function isT9ProbeEnabled(): boolean {
  return read(T9_PROBE_ENABLED_KEY) === true;
}
export function setT9ProbeEnabled(enabled: boolean): boolean {
  return write(T9_PROBE_ENABLED_KEY, enabled);
}
export function clearT9ProbeReport(): boolean {
  return write(T9_PROBE_LAST_KEY, null);
}
export function readT9ProbeReport(): T9ProbeReport | null {
  const value = read(T9_PROBE_LAST_KEY) as T9ProbeReport | null;
  if (!value || value.version !== 1 ||
      !["recordedAt","count","totalMs","processMs","propertyMs","parseMs",
        "maxMs","slowCount","failures"].every((name) =>
        Number.isFinite((value as any)[name]) && (value as any)[name] >= 0)) return null;
  const touch = value.touch;
  if (touch && !["count","cancelled","deliveryMs","nativeMs","jsMs",
    "deliveryMaxMs","nativeMaxMs","jsMaxMs","jsSlowCount"].every(name =>
      Number.isFinite((touch as any)[name]) && (touch as any)[name] >= 0)) {
    return { ...value, touch: undefined };
  }
  return value;
}
export function t9ProbeNow(): number {
  const perf = (globalThis as any).performance;
  return typeof perf?.now === "function" ? perf.now() : Date.now();
}
export class T9ProbeDiagnostics {
  private readonly stageHistograms: Partial<Record<InputStage, Histogram>> = {};
  private beganAt: number | null = null;

  setNativePhase(phase: "began" | null): void {
    this.beganAt = phase === "began" ? t9ProbeNow() : null;
  }
  markHostRequest(): void {
    if (this.beganAt === null) return;
    this.recordStage("beganToHostRequest", t9ProbeNow() - this.beganAt);
    this.beganAt = null;
  }
  recordStage(stage: InputStage, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    let hist = this.stageHistograms[stage];
    if (!hist) {
      hist = { bins: new Array(STAGE_BOUNDS_MS.length+1).fill(0), count: 0, maxMs: 0 };
      this.stageHistograms[stage] = hist;
    }
    let index = 0;
    while (index < STAGE_BOUNDS_MS.length && ms > STAGE_BOUNDS_MS[index]) index++;
    hist.bins[index]++;
    hist.count++;
    hist.maxMs = Math.max(hist.maxMs, ms);
  }
  private stageSummaries(): Partial<Record<InputStage, InputStageReport>> {
    const result: Partial<Record<InputStage, InputStageReport>> = {};
    for (const [stage, hist] of Object.entries(this.stageHistograms) as [InputStage, Histogram][]) {
      const quantile = (fraction: number) => {
        const wanted = Math.ceil(hist.count * fraction);
        let seen = 0;
        for (let i=0;i<hist.bins.length;i++) {
          seen += hist.bins[i];
          if (seen >= wanted) return Math.min(hist.maxMs, STAGE_BOUNDS_MS[i] ?? hist.maxMs);
        }
        return hist.maxMs;
      };
      result[stage] = { count:hist.count, p50UpperMs:quantile(0.5),
        p95UpperMs:quantile(0.95), maxMs:hist.maxMs };
    }
    return result;
  }
  private report: T9ProbeReport = {
    version: 1, recordedAt: Date.now(), count: 0, totalMs: 0,
    processMs: 0, propertyMs: 0, parseMs: 0, maxMs: 0,
    slowCount: 0, failures: 0,
    touch: { count: 0, cancelled: 0, deliveryMs: 0, nativeMs: 0, jsMs: 0,
      deliveryMaxMs: 0, nativeMaxMs: 0, jsMaxMs: 0, jsSlowCount: 0 }
  };
  record(timing: T9ProbeTiming): void {
    const total = Math.max(0, timing.totalMs);
    this.report.count++;
    this.report.totalMs += total;
    this.report.processMs += Math.max(0, timing.processMs);
    this.report.propertyMs += Math.max(0, timing.propertyMs);
    this.report.parseMs += Math.max(0, timing.parseMs);
    this.report.maxMs = Math.max(this.report.maxMs, total);
    if (total >= SLOW_THRESHOLD_MS) this.report.slowCount++;
    if (timing.failed) this.report.failures++;
    // Periodic checkpoint survives keyboard termination without a per-key write.
    if (this.report.count % 32 === 0) this.flush();
  }
  recordTouch(timing: NativeTouchTiming): void {
    const touch = this.report.touch!;
    if (timing.phase === "cancelled") {
      touch.cancelled++;
    } else {
      if (![timing.deliveryMs, timing.nativeMs, timing.jsMs].every(value =>
        Number.isFinite(value) && value >= 0)) return;
      if (timing.phase === "began") {
        this.recordStage("beganDelivery", timing.deliveryMs);
        this.recordStage("beganNative", timing.nativeMs);
        this.recordStage("beganJS", timing.jsMs);
      } else if (timing.phase === "ended") this.recordStage("endedJS", timing.jsMs);
      touch.count++;
      touch.deliveryMs += timing.deliveryMs;
      touch.nativeMs += timing.nativeMs;
      touch.jsMs += timing.jsMs;
      touch.deliveryMaxMs = Math.max(touch.deliveryMaxMs, timing.deliveryMs);
      touch.nativeMaxMs = Math.max(touch.nativeMaxMs, timing.nativeMs);
      touch.jsMaxMs = Math.max(touch.jsMaxMs, timing.jsMs);
      if (timing.jsMs >= SLOW_THRESHOLD_MS) touch.jsSlowCount++;
    }
    if ((touch.count + touch.cancelled) % 64 === 0) this.flush();
  }
  flush(): boolean {
    const touch = this.report.touch;
    if (this.report.count === 0 && !(touch && (touch.count || touch.cancelled))) return true;
    return write(T9_PROBE_LAST_KEY, { ...this.report, touch: touch ? { ...touch } : undefined, stages: this.stageSummaries() });
  }
}
export function createT9ProbeDiagnostics(): T9ProbeDiagnostics | null {
  return isT9ProbeEnabled() ? new T9ProbeDiagnostics() : null;
}
