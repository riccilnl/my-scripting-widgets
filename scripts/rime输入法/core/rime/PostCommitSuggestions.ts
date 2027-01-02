import { NEXT_WORD_BUCKETS, NEXT_WORD_CLASSES, NEXT_WORD_FRAMES } from "./PostCommitData";
import type { CandidateEntry } from "./CandidateView";

// Store offsets into the immutable corpus instead of retaining each key
// and class as a separate string. Zero marks an empty slot. Keep at least
// half the slots empty and verify every collision against the actual key.
type Table = { rows: string; slots: Uint16Array | Uint32Array };
type Shard = { words: Table; classes: Table; extendable: string };
const shards: Shard[] = [];

function hash(s: string, start: number, end: number): number {
  let value = 0;
  for (let i = start; i < end; i++) value = (value * 31 + s.charCodeAt(i)) | 0;
  return value ^ (value >>> 8);
}

function indexRows(rows: string, extendable: string[], skip: 0 | 1): Table {
  let count = 1;
  for (let i = rows.indexOf("\n"); i >= 0; i = rows.indexOf("\n", i + 1)) count++;
  let size = 2;
  while (size < count * 2) size *= 2;
  const slots = rows.length < 65536 ? new Uint16Array(size) : new Uint32Array(size);
  for (let pos = 0; pos < rows.length;) {
    const separator = rows.indexOf(" ", pos);
    if (separator < 0) break;
    let slot = hash(rows, pos, separator) & (size - 1);
    while (slots[slot]) slot = (slot + 1) & (size - 1);
    slots[slot] = pos + 1;
    if (separator > pos + skip) extendable.push(rows.slice(pos + skip, separator));
    const end = rows.indexOf("\n", separator);
    if (end < 0) break;
    pos = end + 1;
  }
  return { rows, slots };
}

function lookup({ rows, slots }: Table, text: string, start: number): string {
  const mask = slots.length - 1;
  const length = text.length - start;
  for (let i = hash(text, start, text.length) & mask; slots[i]; i = (i + 1) & mask) {
    const pos = slots[i] - 1;
    if (rows.charCodeAt(pos + length) !== 32) continue;
    let j = 0;
    while (j < length && rows.charCodeAt(pos + j) === text.charCodeAt(start + j)) j++;
    if (j !== length) continue;
    const value = pos + length + 1;
    const end = rows.indexOf("\n", value);
    return rows.slice(value, end < 0 ? undefined : end);
  }
  return "";
}

function lookupShard(index: number): Shard {
  if (shards[index]) return shards[index];
  // Lexical triggers allow proper suffixes, classes also allow the full word.
  // Space terminates each key, so a search cannot span two different rows.
  const extendable: string[] = [];
  return shards[index] = {
    words: indexRows(NEXT_WORD_BUCKETS[index], extendable, 1),
    classes: indexRows(NEXT_WORD_CLASSES[index], extendable, 0),
    extendable: extendable.join(" ") + " "
  };
}

export function postCommitEntries(text: string, beforeCursor?: () => string | null | undefined): CandidateEntry[] {
  let start = text.length;
  while (start > 0 && text.length - start < 6) {
    const unit = text.charCodeAt(start - 1);
    if (unit < 0x3400 || unit > 0x9fff) break;
    start--;
  }
  if (start === text.length) return [];
  const ending = text.slice(start);
  const shard = lookupShard(ending.charCodeAt(ending.length - 1) % NEXT_WORD_BUCKETS.length);
  let context = ending;
  // A two-character trigger may be split between commits. No document text is cached.
  if (beforeCursor && text === ending && ending.length < 6 &&
      (shard.extendable.includes(ending + " ") || lookup(shard.classes, ending, 1))) {
    try {
      const tail = beforeCursor()?.slice(-6);
      if (tail && tail.endsWith(ending)) context = /[\u3400-\u9fff]+$/.exec(tail)?.[0] ?? ending;
    } catch {}
  }

  let row = "";
  let headLength = 0;
  for (let offset = 0; offset < context.length; offset++) {
    const hit = lookup(shard.words, context, offset);
    if (hit) {
      row = hit;
      headLength = context.length - offset;
      break;
    }
  }
  let framed: string[] | undefined;
  // Prefer a known multi-word suffix over a more general grammatical frame.
  for (let size = Math.min(4, context.length); size >= Math.max(1, headLength); size--) {
    const tag = lookup(shard.classes, context, context.length - size);
    if (!tag) continue;
    for (let n = Math.min(2, context.length - size); n > 0; n--) {
      const trigger = context.slice(-size - n, -size);
      const extra = NEXT_WORD_FRAMES[trigger + ":" + tag];
      if (!extra) continue;
      // Preserve the lexical leader unless the frame supplies a specific phrase.
      const words = row ? row.split(" ") : [];
      const keep = words.length && extra[0].length === 1 ? 1 : 0;
      framed = Array.from(new Set([...words.slice(0, keep), ...extra, ...words])).slice(0, 5);
      headLength = size + n;
      break;
    }
    break;
  }
  if (!row && !framed) return [];
  const continuationAfter = context.slice(-Math.max(ending.length, headLength));
  const result: CandidateEntry[] = [];
  function append(word: string) {
    result.push({ originalIndex: -(result.length + 1), candidate: { text: word, comment: null }, continuationAfter });
  }
  if (framed) {
    for (const word of framed) append(word);
    return result;
  }
  // The common lexical path can emit directly from the packed row.
  let pos = 0;
  while (pos < row.length) {
    const end = row.indexOf(" ", pos);
    const word = end < 0 ? row.slice(pos) : row.slice(pos, end);
    append(word);
    if (end < 0) break;
    pos = end + 1;
  }
  return result;
}
