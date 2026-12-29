/**
 * Scripting 3.2.2 native onTouchGesture bridge for iOS 18+.
 * Function/gesture keys keep a single owner. An already-emitted letter can
 * settle as a tap when another finger presses the same key or its end is lost.
 * Neither takeover nor timeout emits a second character.
 */
import type { ScriptingNativeTouchEvent } from "./ScriptingNativeTouchTypes";

export type NativeKeyTouchEvent = ScriptingNativeTouchEvent;
export type NativeTouchDisposition = "accepted" | "ignored" | "superseded";

export const NATIVE_TOUCH_SAFETY_MS = 1800;

export function createNativeTouchAdapter(callbacks: {
  began: (event: NativeKeyTouchEvent) => void;
  moved: (event: NativeKeyTouchEvent) => void;
  ended: (event: NativeKeyTouchEvent) => void;
  cancelled: () => void;
  settled?: () => void;
}, releaseAfterMs = NATIVE_TOUCH_SAFETY_MS) {
  let activeTouchId: string | null = null;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function stopTimer() {
    if (safetyTimer !== null) clearTimeout(safetyTimer);
    safetyTimer = null;
  }

  function release(settle: boolean) {
    if (activeTouchId === null) return;
    activeTouchId = null;
    stopTimer();
    if (settle && callbacks.settled) callbacks.settled();
    else callbacks.cancelled();
  }

  function receive(event: NativeKeyTouchEvent): NativeTouchDisposition | undefined {
    if (disposed || !event || !event.touchId) return "ignored";
    if (event.phase === "began") {
      const replaced = activeTouchId !== null;
      if (replaced) {
        if (activeTouchId === event.touchId || !callbacks.settled) return "ignored";
        // The previous letter was accepted on down. Retire its touch state
        // without deleting it, so a fast overlapping second press isn't lost.
        release(true);
      }
      activeTouchId = event.touchId;
      const owner = event.touchId;
      safetyTimer = setTimeout(() => { if (activeTouchId === owner) release(true); }, releaseAfterMs);
      try {
        callbacks.began(event);
      } catch (error) {
        release(false);
        throw error;
      }
      return replaced ? "superseded" : "accepted";
    }
    // Another finger never releases or commits the primary one.
    if (activeTouchId !== event.touchId) return;
    if (event.phase === "moved") {
      callbacks.moved(event);
      return;
    }
    if (event.phase === "cancelled") {
      release(false);
      return;
    }
    if (event.phase === "ended") {
      activeTouchId = null;
      stopTimer();
      callbacks.ended(event);
    }
  }

  function dispose() {
    disposed = true;
    activeTouchId = null;
    stopTimer();
  }

  return { receive, dispose };
}
