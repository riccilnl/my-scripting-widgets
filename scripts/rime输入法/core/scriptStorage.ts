/**
 * Script data storage across the settings page and keyboard extension.
 *
 * Neither container alone is reliable across both processes: shared
 * Storage could serve a stale snapshot to the keyboard after the settings
 * page wrote new values, and private Storage is not guaranteed to be the
 * same container in both processes. So every write goes to BOTH private
 * and shared storage, wrapped in a timestamped envelope, and every read
 * checks both and takes the newest envelope. Legacy unenveloped values
 * (pre-0.3.84 shared data) count as timestamp 0.
 */

const SHARED_OPTIONS = { shared: true } as const;
const ENVELOPE_KEY = "__rime_script_storage_v1__";

type Envelope = {
  [ENVELOPE_KEY]: true;
  t: number;
  v: unknown;
};

function storageApi(): any {
  return (globalThis as any).Storage;
}

function readRaw(storage: any, key: string, options?: unknown): unknown {
  const raw = typeof storage.get === "function"
    ? storage.get(key, options)
    : typeof storage.getString === "function"
    ? storage.getString(key, options)
    : null;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
}

function writeRaw(
  storage: any,
  key: string,
  value: unknown,
  options?: unknown
): boolean {
  if (typeof storage.set === "function") {
    return storage.set(key, value, options) !== false;
  }
  if (typeof storage.setString === "function") {
    storage.setString(key, JSON.stringify(value), options);
    return true;
  }
  return false;
}

function unwrap(raw: unknown): { t: number; v: unknown } | null {
  if (raw == null) return null;
  if (
    typeof raw === "object" &&
    (raw as Envelope)[ENVELOPE_KEY] === true &&
    typeof (raw as Envelope).t === "number"
  ) {
    return { t: (raw as Envelope).t, v: (raw as Envelope).v };
  }
  return { t: 0, v: raw };
}

export function readScriptStorage(key: string): unknown {
  const storage = storageApi();
  if (!storage) return null;
  let best: { t: number; v: unknown } | null = null;
  for (const options of [undefined, SHARED_OPTIONS] as const) {
    try {
      const candidate = unwrap(readRaw(storage, key, options));
      if (candidate && (!best || candidate.t > best.t)) best = candidate;
    } catch {}
  }
  return best ? best.v : null;
}

export function writeScriptStorage(key: string, value: unknown): boolean {
  const storage = storageApi();
  if (!storage) return false;
  const envelope: Envelope = {
    [ENVELOPE_KEY]: true,
    t: Date.now(),
    v: value
  };
  let ok = false;
  for (const options of [undefined, SHARED_OPTIONS] as const) {
    try {
      if (writeRaw(storage, key, envelope, options)) ok = true;
    } catch {}
  }
  return ok;
}
