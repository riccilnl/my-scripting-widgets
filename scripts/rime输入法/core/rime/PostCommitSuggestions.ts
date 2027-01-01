import { NEXT_WORD_BUCKETS } from "./PostCommitData";
import type { CandidateEntry } from "./CandidateView";

// Corpus rows contain only Han and are sharded by their final character.
// Every suffix lookup after a commit uses the same small shard.
type Shard = { followers: Map<string, string[]>; extendable: Set<string> };
const shards = new Map<number, Shard>();
export function postCommitEntries(text: string, beforeCursor?: () => string | null | undefined): CandidateEntry[] {
  const ending = /[\u3400-\u9fff]{1,6}$/.exec(text.slice(-6))?.[0] ?? "";
  if (!ending || /[\r\n]$/.test(text)) return [];
  const index = ending.charCodeAt(ending.length - 1) % NEXT_WORD_BUCKETS.length;
  let shard = shards.get(index);
  if (!shard) {
    shard = { followers: new Map(), extendable: new Set() };
    for (const line of NEXT_WORD_BUCKETS[index].split("\n")) {
      const [word, ...followers] = line.split(" ");
      if (!word || !followers.length) continue;
      shard.followers.set(word, followers);
      for (let i = 1; i < word.length; i++) shard.extendable.add(word.slice(i));
    }
    shards.set(index, shard);
  }
  // Read at most the final six UTF-16 units for lookup, only after a commit
  // whose suffix could match a longer corpus head. No document history is cached or written.
  // An unavailable or stale host context must not suppress the normal menu.
  let context = ending;
  if (beforeCursor && text === ending && shard.extendable.has(ending)) {
    try {
      const tail = beforeCursor()?.slice(-6);
      if (tail && tail.endsWith(ending)) context = /[\u3400-\u9fff]+$/.exec(tail)?.[0] ?? ending;
    } catch {}
  }
  for (let offset = 0; offset < context.length; offset++) {
    const head = context.slice(offset);
    const items = shard.followers.get(head);
    if (items) return items.map((word, i) => ({
      originalIndex: -(i + 1), candidate: { text: word, comment: null }, continuationAfter: head.length > ending.length ? head : ending
    }));
  }
  return [];
}
