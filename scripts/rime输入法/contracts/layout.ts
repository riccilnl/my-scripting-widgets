export type KeyboardLayoutDefaults = {
  keyboardBodyHeight: number;
  topSurfaceHeight: number;
};

export type KeyboardLayoutPreferences = {
  keyboardTotalHeightOverride?: number;
};

// Legacy row/header bounds remain for migration and skin defaults. The
// current user preference controls the whole keyboard, including its chrome.
export const KEYBOARD_BODY_HEIGHT_MIN = 240;
export const QWERTY_BODY_HEIGHT_DEFAULT = 240;
export const KEYBOARD_BODY_HEIGHT_MAX = 282;
export const TOP_SURFACE_HEIGHT_MIN = 34;
export const TOP_SURFACE_HEIGHT_MAX = 64;
export const FIXED_TOP_SURFACE_HEIGHT = 56;
export const KEYBOARD_CHROME_HEIGHT = 12; // top gap 6 + bottom padding 6
export const KEYBOARD_TOTAL_HEIGHT_MIN = 240;
// Preserve the largest valid legacy body + toolbar + chrome setting.
export const KEYBOARD_TOTAL_HEIGHT_MAX = KEYBOARD_BODY_HEIGHT_MAX + TOP_SURFACE_HEIGHT_MAX + KEYBOARD_CHROME_HEIGHT;

// Matches the accepted 0.3.8 geometry: 4 × 60pt keys + 3 × 6pt row gaps,
// plus a 56pt shared toolbar/candidate surface.
export const DEFAULT_KEYBOARD_LAYOUT: KeyboardLayoutDefaults = {
  keyboardBodyHeight: 258,
  topSurfaceHeight: FIXED_TOP_SURFACE_HEIGHT
};
