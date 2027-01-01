import type { KeyboardMetrics } from "./metrics";

export type HorizontalHitFrame = {
  touchWidth: number;
  visualOffsetX: number;
};

export type VerticalHitFrame = {
  touchHeight: number;
  visualOffsetY: number;
};

/**
 * Partition visual spacing at the midpoint between adjacent keys so every
 * point in a row belongs to exactly one key. Optional outer insets can be
 * absorbed by the first / last key without moving the visual key itself.
 */
export function horizontalHitFrame(
  index: number,
  count: number,
  visualWidth: number,
  spacing: number,
  leadingInset = 0,
  trailingInset = 0
): HorizontalHitFrame {
  const leading = index === 0 ? leadingInset : spacing / 2;
  const trailing = index === count - 1 ? trailingInset : spacing / 2;
  return {
    touchWidth: visualWidth + leading + trailing,
    visualOffsetX: leading
  };
}

/**
 * Same midpoint partition for vertical row spacing. Using these touch frames
 * with a zero-spacing parent preserves the exact visual row positions while
 * removing dead strips between rows.
 */
export function verticalHitFrame(
  index: number,
  count: number,
  visualHeight: number,
  spacing: number
): VerticalHitFrame {
  const top = index === 0 ? 0 : spacing / 2;
  const bottom = index === count - 1 ? 0 : spacing / 2;
  return {
    touchHeight: visualHeight + top + bottom,
    visualOffsetY: top
  };
}

/** Bias only the two gaps bordering Z/M 75:25 (not 100:0). The visual key and total row width stay fixed. */
export function qwertyHitFrame(
  row: number, index: number, count: number, visualWidth: number, spacing: number,
  leadingInset = 0, trailingInset = 0
): HorizontalHitFrame {
  const frame = horizontalHitFrame(index, count, visualWidth, spacing, leadingInset, trailingInset);
  const bias = spacing / 4;
  let left = 0, right = 0;
  if (row === 2) {
    if (index === 0) right = -bias;
    if (index === 1) left = bias;
    if (index === count - 2) right = bias;
    if (index === count - 1) left = -bias;
  }
  return { touchWidth: frame.touchWidth + left + right, visualOffsetX: frame.visualOffsetX + left };
}

/** In the blank strip between staggered letter rows, compare the two closest key centres.
 * x/y use this letter's painted top-left origin; visible faces and function rows are not retargeted.
 * Units are letter/row pitches, so horizontal and vertical distances have equal weight.
 */
export function qwertyGapNeighbor(m: KeyboardMetrics, row: number, column: number, x: number, y: number):
  { row: number; column: number } | undefined {
  const h = m.keyHeight, vGap = m.rowSpacing, gap = m.keySpacing;
  if (!Number.isFinite(x) || !Number.isFinite(y) || (y >= 0 && y <= h) ||
      y < -vGap / 2 || y > h + vGap / 2) return;
  const next = y < 0 ? row - 1 : row + 1;
  if (row < 0 || row > 2 || next < 0 || next > 2) return;
  const rowWidth = (r: number) => r === 0 ? m.letterWidth : r === 1 ? m.secondRowLetterWidth : m.thirdRowLetterWidth;
  const rowStart = (r: number) => r === 0 ? 0 : r === 1 ? m.secondRowInset : m.shiftWidth + gap;
  const w = rowWidth(row), nw = rowWidth(next), n = next === 0 ? 10 : next === 1 ? 9 : 7;
  if (x < -gap / 2 || x > w + gap / 2) return;
  const relX = rowStart(row) + column * (w + gap) + x - rowStart(next);
  if (relX < -gap / 2 || relX > n * (nw + gap) - gap / 2) return;
  const col = Math.min(n - 1, Math.max(0, Math.round((relX - nw / 2) / (nw + gap))));
  const dx = (x - w / 2) / (m.letterWidth + gap), dy = (y - h / 2) / (h + vGap);
  const nx = (relX - col * (nw + gap) - nw / 2) / (m.letterWidth + gap), ny = dy - (next - row);
  if (nx * nx + ny * ny < dx * dx + dy * dy) return { row: next, column: col };
}
