/**
 * Opt-in diagnostic of input stages for both layouts and the nine-key F23 probe.
 * Stores aggregate timings; no key values, pinyin, candidate text or schema.
 * Disabled mode allocates no recorder and adds no timing calls to Rime.
 */
export const T9_PROBE_ENABLED_KEY = "rime_keyboard_f23_probe_enabled_v1";
export const T9_PROBE_LAST_KEY = "rime_keyboard_f23_probe_last_v1";
const SHARED = { shared: true } as const;
const SLOW_THRESHOLD_MS = 8;
// Preserve the first completed event immediately. Later writes favor a pause
// in typing; a continuously active session still advances its saved snapshot
// every 1.5s (rather than forcing synchronous I/O every 0.5s mid-burst).
const CHECKPOINT_IDLE_MS = 500;
const CHECKPOINT_MAX_DIRTY_MS = 1500;
// Small fixed histograms: bounded memory and no raw timestamps or per-key
// samples are persisted. Quantiles are the upper bound of the measured bin.
const STAGE_BOUNDS_MS = [0.25,0.5,1,2,4,8,12,16,24,32,48,64,96,128,200,500,1000,2000] as const;
export type InputStage = "beganDelivery" | "beganNative" | "beganJS" | "endedJS" |
  "beganToHostRequest" | "rimeDispatch" | "hostWrite" | "candidateUI" |
  "beganToHapticRequest" | "hapticCall" | "spaceEndedJSToHostRequest";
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
  disposition?: "accepted" | "ignored" | "superseded";
};
export type InputActivity = "commands" | "characterCommands" | "hapticRequests" |
  "hapticNativeReturns" | "hostTextRequests" | "hostPreeditRequests" | "hostDeleteRequests";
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
  beganAccepted?: number;
  beganIgnored?: number;
  beganSuperseded?: number;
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
  activity?: Partial<Record<InputActivity, number>>;
  // Previous completed synchronous checkpoint costs, not part of beganJS.
  checkpoints?: { count: number; totalMs: number; maxMs: number };
  rimeVersion?: string;
};

function storage(): any { return (globalThis as any).Storage; }
function filePath(key: string): string | null {
  const root = (globalThis as any).FileManager?.appGroupDocumentsDirectory;
  return root ? root + "/" + key + ".json" : null;
}
function read(key: string): unknown {
  // Just like the existing layout/feedback mirror, use a synchronous shared
  // file across the containing app and a cached keyboard extension. Fall
  // back to the legacy Storage key for existing installations.
  try {
    const path = filePath(key);
    if (path) return JSON.parse((globalThis as any).FileManager.readAsStringSync(path, "utf-8"));
  } catch {}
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
    const path = filePath(key);
    if (path) {
      (globalThis as any).FileManager.writeAsStringSync(path, JSON.stringify(value));
      return true;
    }
  } catch {}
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
type ProbeControl = { enabled: boolean; revision: number };
function readControl(): ProbeControl {
  const value = read(T9_PROBE_ENABLED_KEY) as any;
  // Migrate the previous boolean (without invalidating a saved report).
  if (value === true) return { enabled: true, revision: 0 };
  if (value && typeof value.enabled === "boolean" && Number.isSafeInteger(value.revision)) return value;
  return { enabled: false, revision: 0 };
}
function writeControl(enabled: boolean): boolean {
  return write(T9_PROBE_ENABLED_KEY, { enabled, revision: Math.max(Date.now(), readControl().revision + 1) });
}
export function isT9ProbeEnabled(): boolean { return readControl().enabled; }
export function setT9ProbeEnabled(enabled: boolean): boolean { return writeControl(enabled); }
export function clearT9ProbeReport(): boolean {
  // An old recorder must not revive a report after the user clears it.
  if (!writeControl(readControl().enabled)) return false;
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
  private readonly activity: Partial<Record<InputActivity, number>> = {};
  private readonly checkpointCosts = { count: 0, totalMs: 0, maxMs: 0 };
  private rimeVersion: string | undefined;
  private beganAt: number | null = null;
  private spaceEndedAt: number | null = null;
  private spaceCommand = false;
  private readonly revision = readControl().revision;
  private stopped = false;
  private dirty = false;
  private saved = false;
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtySince: number | null = null;
  private lastActivityAt = 0;

  isCurrent(): boolean {
    const control = readControl();
    return !this.stopped && control.enabled && control.revision === this.revision;
  }
  private scheduleCheckpoint(): void {
    if (this.stopped) return;
    this.dirty = true;
    const now = t9ProbeNow();
    this.lastActivityAt = now;
    if (this.dirtySince === null) this.dirtySince = now;
    if (this.checkpointTimer === null) this.armCheckpoint(now);
  }
  private checkpointDelay(now: number): number {
    if (!this.saved || this.dirtySince === null) return 0;
    return Math.max(0, Math.min(
      this.lastActivityAt + CHECKPOINT_IDLE_MS,
      this.dirtySince + CHECKPOINT_MAX_DIRTY_MS
    ) - now);
  }
  private armCheckpoint(now: number): void {
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      const time = t9ProbeNow();
      // More input may have arrived while the timer was pending. Reuse one
      // timer and defer without reading/writing shared files until appropriate.
      if (this.checkpointDelay(time) > 0) this.armCheckpoint(time);
      else this.flush();
    }, Math.ceil(this.checkpointDelay(now)));
  }
  dispose(): void {
    this.flush();
    this.stopped = true;
    if (this.checkpointTimer !== null) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = null;
  }
  markHapticRequest(): void {
    if (this.beganAt !== null) this.recordStage("beganToHapticRequest", t9ProbeNow() - this.beganAt);
  }

  setNativePhase(phase: "began" | "spaceEnded" | null): void {
    this.beganAt = phase === "began" ? t9ProbeNow() : null;
    this.spaceEndedAt = phase === "spaceEnded" ? t9ProbeNow() : null;
    this.spaceCommand = false;
  }
  markSpaceCommand(): void { this.spaceCommand = this.spaceEndedAt !== null; }
  markHostRequest(): void {
    if (this.spaceCommand && this.spaceEndedAt !== null) {
      this.recordStage("spaceEndedJSToHostRequest", t9ProbeNow() - this.spaceEndedAt);
      this.spaceCommand = false;
    }
    if (this.beganAt === null) return;
    this.recordStage("beganToHostRequest", t9ProbeNow() - this.beganAt);
    this.beganAt = null;
  }
  setRimeVersion(version: unknown): void {
    if (typeof version === "string" && /^\d+\.\d+\.\d+([+-][A-Za-z0-9.-]{1,32})?$/.test(version)) {
      this.rimeVersion = version;
    }
  }
  recordActivity(activity: InputActivity): void {
    if (this.stopped) return;
    this.activity[activity] = (this.activity[activity] ?? 0) + 1;
    this.scheduleCheckpoint();
  }
  recordStage(stage: InputStage, ms: number): void {
    if (this.stopped || !Number.isFinite(ms) || ms < 0) return;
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
    this.scheduleCheckpoint();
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
      deliveryMaxMs: 0, nativeMaxMs: 0, jsMaxMs: 0, jsSlowCount: 0,
      beganAccepted: 0, beganIgnored: 0, beganSuperseded: 0 }
  };
  record(timing: T9ProbeTiming): void {
    if (this.stopped) return;
    const total = Math.max(0, timing.totalMs);
    this.report.count++;
    this.report.totalMs += total;
    this.report.processMs += Math.max(0, timing.processMs);
    this.report.propertyMs += Math.max(0, timing.propertyMs);
    this.report.parseMs += Math.max(0, timing.parseMs);
    this.report.maxMs = Math.max(this.report.maxMs, total);
    if (total >= SLOW_THRESHOLD_MS) this.report.slowCount++;
    if (timing.failed) this.report.failures++;
    this.scheduleCheckpoint();
  }
  recordTouch(timing: NativeTouchTiming): void {
    if (this.stopped) return;
    const touch = this.report.touch!;
    if (timing.phase === "cancelled") {
      touch.cancelled++;
    } else {
      // A host version may omit one of the native uptime timestamps. Keep
      // valid JS/host stage samples rather than discarding the entire key.
      if (timing.phase === "began") {
        if (timing.disposition === "ignored") touch.beganIgnored = (touch.beganIgnored ?? 0) + 1;
        else if (timing.disposition === "accepted" || timing.disposition === "superseded") {
          touch.beganAccepted = (touch.beganAccepted ?? 0) + 1;
          if (timing.disposition === "superseded") touch.beganSuperseded = (touch.beganSuperseded ?? 0) + 1;
        }
        this.recordStage("beganDelivery", timing.deliveryMs);
        this.recordStage("beganNative", timing.nativeMs);
        this.recordStage("beganJS", timing.jsMs);
      } else if (timing.phase === "ended") this.recordStage("endedJS", timing.jsMs);
      if ([timing.deliveryMs, timing.nativeMs, timing.jsMs].every(value =>
        Number.isFinite(value) && value >= 0)) {
        touch.count++;
        touch.deliveryMs += timing.deliveryMs;
        touch.nativeMs += timing.nativeMs;
        touch.jsMs += timing.jsMs;
        touch.deliveryMaxMs = Math.max(touch.deliveryMaxMs, timing.deliveryMs);
        touch.nativeMaxMs = Math.max(touch.nativeMaxMs, timing.nativeMs);
        touch.jsMaxMs = Math.max(touch.jsMaxMs, timing.jsMs);
        if (timing.jsMs >= SLOW_THRESHOLD_MS) touch.jsSlowCount++;
      }
    }
    this.scheduleCheckpoint();
    // Save the first completed sample even if iOS removes the extension
    // immediately afterwards. This runs after the measured input callback,
    // only while diagnostics are explicitly enabled.
    if (!this.saved) this.flush();
  }
  flush(): boolean {
    if (this.checkpointTimer !== null) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = null;
    if (this.stopped || !this.dirty) return true;
    const started = t9ProbeNow();
    if (!this.isCurrent()) {
      this.stopped = true;
      return true;
    }
    const touch = this.report.touch;
    const ok = write(T9_PROBE_LAST_KEY, { ...this.report, touch: touch ? { ...touch } : undefined,
      stages: this.stageSummaries(), activity: { ...this.activity }, checkpoints: { ...this.checkpointCosts },
      rimeVersion: this.rimeVersion });
    if (ok) {
      const ms = Math.max(0, t9ProbeNow() - started);
      this.checkpointCosts.count++;
      this.checkpointCosts.totalMs += ms;
      this.checkpointCosts.maxMs = Math.max(this.checkpointCosts.maxMs, ms);
      this.saved = true; this.dirty = false; this.dirtySince = null;
    } else {
      // Preserve the dirty snapshot for the next input or explicit flush,
      // without retrying every key against a failed synchronous write.
      this.dirtySince = t9ProbeNow();
    }
    return ok;
  }
}
export function createT9ProbeDiagnostics(): T9ProbeDiagnostics | null {
  return isT9ProbeEnabled() ? new T9ProbeDiagnostics() : null;
}
