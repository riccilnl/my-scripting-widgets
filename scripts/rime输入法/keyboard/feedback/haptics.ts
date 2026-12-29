/**
 * Crisp, short keyboard feedback through Scripting's native selection tick.
 * Do not use prolonged vibration, asynchronous effects or a persistent player:
 * late native playback must not be queued behind typing.
 */
const MIN_FEEDBACK_INTERVAL_MS = 48;
let lastFeedbackAt = 0;

export function playKeyboardHaptic(enabled: boolean, physicalDown = false): void {
  if (!enabled) return;
  const now = Date.now();
  if (!physicalDown && lastFeedbackAt && now - lastFeedbackAt < MIN_FEEDBACK_INTERVAL_MS) return;
  // HapticFeedback is a Scripting global; do not import it from "scripting".
  try {
    if (typeof HapticFeedback?.selection === "function") HapticFeedback.selection();
    else if (typeof HapticFeedback?.lightImpact === "function") HapticFeedback.lightImpact();
    else if (typeof HapticFeedback?.mediumImpact === "function") HapticFeedback.mediumImpact();
    else return;
    lastFeedbackAt = now;
  } catch {
    // A missing/failed native feedback must never interrupt keyboard input.
  }
}

export function disposeKeyboardHaptics(): void {
  lastFeedbackAt = 0;
}
