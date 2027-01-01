import { NEXT_WORD_BUCKETS, NEXT_WORD_CLASSES, NEXT_WORD_FRAMES } from "./PostCommitData";
import type { CandidateEntry } from "./CandidateView";

// Index only word boundaries in an accessed shard. Leave the candidate lists
// packed in the static string and split just the one row that matched.
type Shard = { rows: string; offsets: Map<string, number>; extendable: Set<string>; classes: Map<string, string> };
const shards: Shard[] = [];

function lookupShard(index: number): Shard {
  if (shards[index]) return shards[index];
  const rows = NEXT_WORD_BUCKETS[index];
  const shard: Shard = { rows, offsets: new Map(), extendable: new Set(), classes: new Map() };
  for (let pos = 0; pos < rows.length;) {
    const separator = rows.indexOf(" ", pos);
    if (separator < 0) break;
    const word = rows.slice(pos, separator);
    shard.offsets.set(word, separator + 1);
    for (let i = 1; i < word.length; i++) shard.extendable.add(word.slice(i));
    const end = rows.indexOf("\n", separator);
    if (end < 0) break;
    pos = end + 1;
  }
  for (const line of NEXT_WORD_CLASSES[index].split("\n")) {
    const [word, tag] = line.split(" ");
    if (!word || !tag) continue;
    shard.classes.set(word, tag);
    for (let i = 0; i < word.length; i++) shard.extendable.add(word.slice(i));
  }
  shards[index] = shard;
  return shard;
}

export function postCommitEntries(text: string, beforeCursor?: () => string | null | undefined): CandidateEntry[] {
  const ending = /[\u3400-\u9fff]{1,6}$/.exec(text.slice(-6))?.[0] ?? "";
  if (!ending || /[\r\n]$/.test(text)) return [];
  const shard = lookupShard(ending.charCodeAt(ending.length - 1) % NEXT_WORD_BUCKETS.length);
  let context = ending;
  // A two-character trigger may be split between commits. No document text is cached.
  if (beforeCursor && text === ending && ending.length < 6 &&
      (shard.extendable.has(ending) || shard.classes.has(ending.slice(1)))) {
    try {
      const tail = beforeCursor()?.slice(-6);
      if (tail && tail.endsWith(ending)) context = /[\u3400-\u9fff]+$/.exec(tail)?.[0] ?? ending;
    } catch {}
  }

  let items: readonly string[] = [];
  let headLength = 0;
  for (let offset = 0; offset < context.length; offset++) {
    const head = context.slice(offset);
    const hit = shard.offsets.get(head);
    if (hit) {
      const end = shard.rows.indexOf("\n", hit);
      items = shard.rows.slice(hit, end < 0 ? undefined : end).split(" ");
      headLength = head.length;
      break;
    }
  }
  // Prefer a known multi-word suffix over a more general grammatical frame.
  for (let size = Math.min(4, context.length); size >= Math.max(1, headLength); size--) {
    const tag = shard.classes.get(context.slice(-size));
    if (!tag) continue;
    for (let n = Math.min(2, context.length - size); n > 0; n--) {
      const trigger = context.slice(-size - n, -size);
      const extra = NEXT_WORD_FRAMES[trigger + ":" + tag];
      if (!extra) continue;
      // Preserve the lexical leader unless the frame supplies a specific phrase.
      const keep = items.length && extra[0].length === 1 ? 1 : 0;
      items = Array.from(new Set([...items.slice(0, keep), ...extra, ...items])).slice(0, 5);
      headLength = size + n;
      break;
    }
    break;
  }
  const continuationAfter = context.slice(-Math.max(ending.length, headLength));
  return items.map((word, i) => ({
    originalIndex: -(i + 1), candidate: { text: word, comment: null }, continuationAfter
  }));
}
