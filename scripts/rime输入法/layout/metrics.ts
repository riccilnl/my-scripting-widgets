import {
  DEFAULT_KEYBOARD_LAYOUT,
  QWERTY_BODY_HEIGHT_DEFAULT,
  FIXED_TOP_SURFACE_HEIGHT,
  KEYBOARD_CHROME_HEIGHT,
  KEYBOARD_TOTAL_HEIGHT_MIN,
  KEYBOARD_TOTAL_HEIGHT_MAX,
  KEYBOARD_BODY_HEIGHT_MAX,
  KEYBOARD_BODY_HEIGHT_MIN,
  TOP_SURFACE_HEIGHT_MIN,
  type KeyboardLayoutDefaults,
  type KeyboardLayoutPreferences
} from "../contracts/layout";
import type { SkinColumnRule, SkinGeometry } from "../contracts/skin";
import type { SurfaceLayerId } from "../contracts/action";
import type { ChineseLayoutId } from "../contracts/preferences";

export const KEYBOARD_METRICS = {
  sidePadding: 4,
  keySpacing: 5,
  rowSpacing: 6,
  bottomPadding: 6
} as const;

// Only the QWERTY main surface has the more open spacing. Keep the
// header/body gap at KEYBOARD_METRICS.rowSpacing for all surfaces.
const QWERTY_KEY_SPACING = 6;
const QWERTY_ROW_SPACING = 12;
const MIN_KEY_HEIGHT = 26;

export type ResolvedKeyboardLayout = {
  keyboardBodyHeight: number;
  topSurfaceHeight: number;
  requestedHeight: number;
  qwerty?: true;
};

export type KeyboardSurfaceLayouts = {
  qwerty: ResolvedKeyboardLayout;
  standard: ResolvedKeyboardLayout;
};

export function keyboardLayoutForSurface(layouts: KeyboardSurfaceLayouts,
  effectiveLayout: ChineseLayoutId, layer: SurfaceLayerId): ResolvedKeyboardLayout {
  return layer === "main" && effectiveLayout === "qwerty" ? layouts.qwerty : layouts.standard;
}

export type KeyboardMetrics = {
  width: number;
  sidePadding: number;
  keySpacing: number;
  rowSpacing: number;
  keyHeight: number;
  candidateHeight: number;
  letterWidth: number;
  secondRowInset: number;
  secondRowLetterWidth: number;
  shiftWidth: number;
  thirdRowLetterWidth: number;
  bottom: {
    numbers: number;
    comma: number;
    space: number;
    mode: number;
    enter: number;
  };
  t9: {
    leftWidth: number;
    rightWidth: number;
    centerWidth: number;
    keyWidth: number;
    panelHeight: number;
    bottomNumbersWidth: number;
    bottomCommaWidth: number;
    bottomSpaceWidth: number;
    bottomModeWidth: number;
    enterOverlayHeight: number;
  };
  numeric: {
    leftWidth: number;
    rightWidth: number;
    centerWidth: number;
    keyWidth: number;
  };
  bodyHeight: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function resolveColumnWidth(width: number, rule: SkinColumnRule): number {
  const min = Math.max(0, finiteOr(rule.min, 0));
  const max = Math.max(min, finiteOr(rule.max, width));
  const fraction = clamp(finiteOr(rule.fraction, 0), 0, 1);
  return clamp(width * fraction, min, max);
}

export function resolveKeyboardLayout(
  preferences: KeyboardLayoutPreferences,
  skinDefaults: KeyboardLayoutDefaults,
  qwerty = false
): ResolvedKeyboardLayout {
  const defaultBodyHeight = clamp(
    qwerty ? QWERTY_BODY_HEIGHT_DEFAULT : finiteOr(skinDefaults.keyboardBodyHeight, DEFAULT_KEYBOARD_LAYOUT.keyboardBodyHeight),
    KEYBOARD_BODY_HEIGHT_MIN,
    KEYBOARD_BODY_HEIGHT_MAX
  );
  const requestedHeight = clamp(
    finiteOr(preferences.keyboardTotalHeightOverride, defaultBodyHeight + FIXED_TOP_SURFACE_HEIGHT + KEYBOARD_CHROME_HEIGHT),
    KEYBOARD_TOTAL_HEIGHT_MIN,
    KEYBOARD_TOTAL_HEIGHT_MAX
  );
  return {
    ...(qwerty ? { qwerty: true as const } : {}),
    keyboardBodyHeight: requestedHeight - FIXED_TOP_SURFACE_HEIGHT - KEYBOARD_CHROME_HEIGHT,
    topSurfaceHeight: FIXED_TOP_SURFACE_HEIGHT,
    requestedHeight
  };
}

export function resolveKeyboardSurfaceLayouts(
  preferences: KeyboardLayoutPreferences,
  skinDefaults: KeyboardLayoutDefaults
): KeyboardSurfaceLayouts {
  return { standard: resolveKeyboardLayout(preferences, skinDefaults),
    qwerty: resolveKeyboardLayout(preferences, skinDefaults, true) };
}

/**
 * The keyboard extension owns its actual viewport, not the requested height.
 * Shrink its key rows if iOS gives less space so the candidate strip stays
 * at the visible top instead of being centered above the clipped area.
 */
export function fitKeyboardLayoutToViewport(
  layout: ResolvedKeyboardLayout,
  measuredHeight: number
): ResolvedKeyboardLayout {
  if (!Number.isFinite(measuredHeight) || measuredHeight < 180 ||
      measuredHeight >= layout.requestedHeight) return layout;
  const budget = Math.floor(measuredHeight);
  const fixedGap = KEYBOARD_METRICS.rowSpacing + KEYBOARD_METRICS.bottomPadding;
  const topSurfaceHeight = Math.min(layout.topSurfaceHeight,
    Math.max(TOP_SURFACE_HEIGHT_MIN, budget - 150 - fixedGap));
  const keyboardBodyHeight = Math.max(124, budget - topSurfaceHeight - fixedGap);
  return {
    ...layout,
    keyboardBodyHeight,
    topSurfaceHeight,
    requestedHeight: keyboardBodyHeight + topSurfaceHeight + fixedGap
  };
}

export function resolveKeyboardMetrics(
  availableWidth: number,
  layout: ResolvedKeyboardLayout,
  geometry: SkinGeometry
): KeyboardMetrics {
  const sidePadding = KEYBOARD_METRICS.sidePadding;
  const width = Math.max(240, availableWidth - sidePadding * 2);
  // Short/narrow host viewports must still fit their physical key frames.
  // On ordinary phone widths/heights these limits leave 6pt / 12pt intact.
  const keySpacing = layout.qwerty
    ? Math.min(QWERTY_KEY_SPACING, (width - 200) / 9)
    : KEYBOARD_METRICS.keySpacing;
  const rowSpacing = layout.qwerty
    ? Math.min(QWERTY_ROW_SPACING, Math.max(0, (layout.keyboardBodyHeight - MIN_KEY_HEIGHT * 4) / 3))
    : KEYBOARD_METRICS.rowSpacing;

  const keyHeight = clamp(
    (layout.keyboardBodyHeight - rowSpacing * 3) / 4,
    MIN_KEY_HEIGHT,
    68
  );
  const candidateHeight = layout.topSurfaceHeight;

  const letterWidth = (width - keySpacing * 9) / 10;
  const secondRowInset = Math.max(
    0,
    (width - letterWidth * 9 - keySpacing * 8) / 2
  );
  const secondRowLetterWidth = Math.max(
    20,
    (width - secondRowInset * 2 - keySpacing * 8) / 9
  );
  const baseShiftWidth = Math.max(
    letterWidth * 1.45,
    (width - letterWidth * 7 - keySpacing * 8) / 2
  );
  const shiftWidth = clamp(baseShiftWidth, letterWidth * 1.08, width * 0.22);
  const thirdRowLetterWidth = Math.max(
    20,
    (width - shiftWidth * 2 - keySpacing * 8) / 7
  );

  const actionWidth = clamp(width * 0.19, 52, 82);
  const baseNumbers = actionWidth;
  const baseComma = clamp(width * 0.105, 32, 40);
  const baseMode = baseComma;
  const baseEnter = actionWidth;
  const minSpace = Math.max(58, width * 0.24);
  const requestedFixed = baseNumbers + baseComma + baseMode + baseEnter + keySpacing * 4;
  const overflow = Math.max(0, requestedFixed + minSpace - width);
  const shrinkable = Math.max(1, baseNumbers + baseComma + baseMode + baseEnter);
  const shrink = Math.max(0.72, 1 - overflow / shrinkable);
  const numbers = baseNumbers * shrink;
  const comma = baseComma * shrink;
  const mode = baseMode * shrink;
  const enter = baseEnter * shrink;
  const space = Math.max(
    minSpace,
    width - numbers - comma - mode - enter - keySpacing * 4
  );

  const t9LeftWidth = resolveColumnWidth(width, geometry.t9LeftColumn);
  const t9RightWidth = resolveColumnWidth(width, geometry.t9RightColumn);
  const t9CenterWidth = width - t9LeftWidth - t9RightWidth - keySpacing * 2;
  const t9KeyWidth = (t9CenterWidth - keySpacing * 2) / 3;
  const t9PanelHeight = keyHeight * 3 + rowSpacing * 2;
  const t9BottomNumbersWidth = t9LeftWidth;
  const t9BottomCommaWidth = comma + 6;
  const t9BottomModeWidth = mode + 6;
  const t9BottomSpaceWidth = Math.max(
    44,
    width - t9BottomNumbersWidth - t9BottomCommaWidth -
      t9BottomModeWidth - t9RightWidth - keySpacing * 4
  );
  const t9EnterOverlayHeight = keyHeight * 2 + rowSpacing;

  const numericLeftWidth = resolveColumnWidth(width, geometry.numericLeftColumn);
  const numericRightWidth = resolveColumnWidth(width, geometry.numericRightColumn);
  const numericCenterWidth = width - numericLeftWidth - numericRightWidth - keySpacing * 2;
  const numericKeyWidth = (numericCenterWidth - keySpacing * 2) / 3;

  return {
    width,
    sidePadding,
    keySpacing,
    rowSpacing,
    keyHeight,
    candidateHeight,
    letterWidth,
    secondRowInset,
    secondRowLetterWidth,
    shiftWidth,
    thirdRowLetterWidth,
    bottom: { numbers, comma, space, mode, enter },
    t9: {
      leftWidth: t9LeftWidth,
      rightWidth: t9RightWidth,
      centerWidth: t9CenterWidth,
      keyWidth: t9KeyWidth,
      panelHeight: t9PanelHeight,
      bottomNumbersWidth: t9BottomNumbersWidth,
      bottomCommaWidth: t9BottomCommaWidth,
      bottomSpaceWidth: t9BottomSpaceWidth,
      bottomModeWidth: t9BottomModeWidth,
      enterOverlayHeight: t9EnterOverlayHeight
    },
    numeric: {
      leftWidth: numericLeftWidth,
      rightWidth: numericRightWidth,
      centerWidth: numericCenterWidth,
      keyWidth: numericKeyWidth
    },
    bodyHeight: keyHeight * 4 + rowSpacing * 3
  };
}

/**
 * Cache only the latest geometry calculation inside one keyboard lifetime.
 * Layout and skin geometry are immutable in current settings projection,
 * but identity checks ensure a future settings refresh cannot reuse stale sizes.
 * Rotation/width changes recalculate; no global cache survives unmount.
 */
export function createKeyboardMetricsResolver() {
  let previous: {
    width: number;
    layout: ResolvedKeyboardLayout;
    geometry: SkinGeometry;
    metrics: KeyboardMetrics;
  } | null = null;

  return (width: number, layout: ResolvedKeyboardLayout, geometry: SkinGeometry): KeyboardMetrics => {
    if (previous && previous.width === width &&
        previous.layout === layout && previous.geometry === geometry) {
      return previous.metrics;
    }
    const metrics = resolveKeyboardMetrics(width, layout, geometry);
    previous = { width, layout, geometry, metrics };
    return metrics;
  };
}
