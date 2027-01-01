/** No stored value means preserve the mode Rime restored for this schema. */
export type LitePredictionMode = "inherit" | "post" | "reorder" | "off";
const KEY = "rime_input_method_wanxiang_lite_prediction_v1";
const SHARED = {shared: true} as const;

export function litePredictionMode(value: unknown): LitePredictionMode {
  return value === "post" || value === "reorder" || value === "off" ? value : "inherit";
}

export function readLitePredictionMode(): LitePredictionMode {
  try { return litePredictionMode(Storage.get(KEY, SHARED)); } catch { return "inherit"; }
}

export function saveLitePredictionMode(mode: LitePredictionMode): boolean {
  try {
    Storage.set(KEY, mode, SHARED);
    return readLitePredictionMode() === mode;
  } catch { return false; }
}
