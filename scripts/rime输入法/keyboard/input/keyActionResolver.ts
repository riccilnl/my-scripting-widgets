import type { KeyActionMap, KeyboardCommand, KeyGesture } from "../../contracts/action";
import type { TouchIntentResolution } from "./TouchIntentMachine";
import { utilityForCommand } from "../actions/utilityActions";

export function commandForKeyGesture(
  actions: KeyActionMap,
  gesture: KeyGesture
): KeyboardCommand | null {
  return actions[gesture] ?? null;
}

export function commandForTouchResolution(
  actions: KeyActionMap,
  resolution: TouchIntentResolution
): KeyboardCommand | null {
  if (resolution.type !== "gesture") return null;
  return commandForKeyGesture(actions, resolution.gesture);
}

/**
 * Press-down speculative input: letter/T9 keys emit their tap character on
 * touch-down (like native keyboards) instead of waiting for touch-up, which
 * removes the 60-120ms touch-duration lag from every keystroke. If the touch
 * then resolves as a swipe/long-press/cancel, the speculative character is
 * undone with one backspace before the gesture command runs, but only while
 * it still owns the latest editable action. The queue seals older accepted
 * presses when a newer input is dispatched, without backspacing newer text.
 */
const hasSelectionSensitiveBinding = new WeakMap<KeyActionMap, boolean>();

export function speculativeTapCommand(definition: {
  semantic: { kind: string };
  actions: KeyActionMap;
}, readSelection?: () => string | null | undefined): KeyboardCommand | null {
  if (definition.semantic.kind !== "letter" && definition.semantic.kind !== "t9") return null;
  const tap = definition.actions.tap;
  if (tap.type !== "character" || tap.text.length !== 1) return null;
  if (readSelection) {
    let bound = hasSelectionSensitiveBinding.get(definition.actions);
    if (bound === undefined) {
      bound = Object.values(definition.actions).some(action =>
        action && (action.type === "cut" || action.type === "copy" || action.type === "paste" || Boolean(utilityForCommand(action))));
      hasSelectionSensitiveBinding.set(definition.actions, bound);
    }
    if (bound) {
      // A speculative letter replaces the host selection, and a later
      // backspace cannot restore it. Clipboard actions and private utilities
      // need the original document selection; ordinary input doesn't read it.
      try { if (readSelection()) return null; } catch { return null; }
    }
  }
  return tap;
}

export function commandsForSpeculativeResolution(
  actions: KeyActionMap,
  resolution: TouchIntentResolution
): KeyboardCommand[] {
  if (resolution.type === "gesture" && resolution.gesture === "tap") return [];
  const gestureCommand = commandForTouchResolution(actions, resolution);
  return gestureCommand
    ? [{ type: "backspace" }, gestureCommand]
    : [{ type: "backspace" }];
}
