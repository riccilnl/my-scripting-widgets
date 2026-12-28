/**
 * Script-private Storage with one-time migration from legacy shared Storage.
 *
 * Settings and auxiliary data used to live in { shared: true } storage.
 * In practice the keyboard extension could keep reading a stale shared
 * snapshot after the settings page wrote new values (layout switches only
 * took effect after a reboot), so all script data now lives in private
 * storage, which the settings page and the keyboard entry of this script
 * both access. The first read of a key migrates any legacy shared value
 * into private storage and removes the shared copy.
 */

const LEGACY_SHARED_OPTIONS = { shared: true } as const;

const migratedKeys = new Set<string>();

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

function writeRaw(storage: any, key: string, value: unknown): boolean {
  if (typeof storage.set === "function") {
    return storage.set(key, value) !== false;
  }
  if (typeof storage.setString === "function") {
    storage.setString(key, JSON.stringify(value));
    return true;
  }
  return false;
}

function removeLegacyShared(storage: any, key: string): void {
  if (migratedKeys.has(key)) return;
  migratedKeys.add(key);
  try {
    if (typeof storage.remove === "function") {
      storage.remove(key, LEGACY_SHARED_OPTIONS);
    }
  } catch {}
}

export function readScriptStorage(key: string): unknown {
  const storage = storageApi();
  if (!storage) return null;
  try {
    const local = readRaw(storage, key);
    if (local != null) {
      removeLegacyShared(storage, key);
      return local;
    }
  } catch {
    return null;
  }
  try {
    const legacy = readRaw(storage, key, LEGACY_SHARED_OPTIONS);
    if (legacy == null) return null;
    if (writeRaw(storage, key, legacy)) {
      removeLegacyShared(storage, key);
    }
    return legacy;
  } catch {
    return null;
  }
}

export function writeScriptStorage(key: string, value: unknown): boolean {
  const storage = storageApi();
  if (!storage) return false;
  try {
    const ok = writeRaw(storage, key, value);
    if (ok) removeLegacyShared(storage, key);
    return ok;
  } catch {
    return false;
  }
}
