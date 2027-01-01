export type CandidateEntry = {
  candidate: Rime.Candidate;
  originalIndex: number;
  // Only offline post-commit UI entries; never an index into a Rime menu.
  continuationAfter?: string;
};

// Display projection only. Never mutates or filters the Rime candidate itself.
export function firstDisplayLine(value: string): string {
  const text = String(value ?? "");
  if (!text.includes("\n") && !text.includes("\r")) return text;
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const firstLine = lines[0] ?? "";
  if (firstLine.length > 0) return firstLine;
  return lines.find((line) => line.trim().length > 0) ?? "";
}

export function currentPageEntries(context: Rime.Context | null): CandidateEntry[] {
  const menu = context?.menu;
  if (!menu) return [];
  const base = Math.max(0, menu.pageNo ?? 0) * Math.max(1, menu.pageSize ?? 1);
  return (menu.candidates ?? []).map((candidate, index) => ({
    candidate,
    originalIndex: base + index
  }));
}

export type CandidateRow = {
  key: number;
  cells: Array<{ entry: CandidateEntry; slots: number }>;
  usedSlots: number;
};

/** Preserve native candidate order; use more columns for longer labels. */
export function packCandidateRows(
  entries: readonly CandidateEntry[], width: number, fontSize: number, padding: number
): CandidateRow[] {
  const columns = candidateColumnCount(width);
  const slotWidth = Math.max(1, width / columns);
  const result: CandidateRow[] = [];
  let row: CandidateRow | null = null;
  for (const entry of entries) {
    const chars = Array.from(firstDisplayLine(entry.candidate.text));
    const measured = chars.reduce((sum, ch) => sum + (ch.charCodeAt(0) <= 127 ? 0.62 : 1), 0) * fontSize;
    const slots = Math.min(columns, Math.max(1, Math.ceil((measured + padding) / slotWidth)));
    if (!row || row.usedSlots + slots > columns) {
      row = { key: entry.originalIndex, cells: [], usedSlots: 0 };
      result.push(row);
    }
    row.cells.push({ entry, slots });
    row.usedSlots += slots;
  }
  return result;
}

export function candidateColumnCount(width: number): number {
  return Math.max(1, Math.min(4, Math.floor(width / 58)));
}
