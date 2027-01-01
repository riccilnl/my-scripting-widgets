import { NEXT_WORD_BUCKETS } from "./PostCommitData";
import type { CandidateEntry } from "./CandidateView";

// Corpus rows contain only Han and are sharded by their final character.
// Every suffix lookup after a commit uses the same small shard.
const shards = new Map<number, Map<string, string[]>>();
export function postCommitEntries(text: string): CandidateEntry[] {
  const ending = /[\u3400-\u9fff]{1,6}$/.exec(text.slice(-6))?.[0] ?? "";
  if (!ending || /[\r\n]$/.test(text)) return [];
  const index = ending.charCodeAt(ending.length - 1) % NEXT_WORD_BUCKETS.length;
  let shard = shards.get(index);
  if (!shard) {
    shard = new Map();
    for (const line of NEXT_WORD_BUCKETS[index].split("\n")) {
      const [word, ...followers] = line.split(" ");
      if (word && followers.length) shard.set(word, followers);
    }
    shards.set(index, shard);
  }
  for (let offset = 0; offset < ending.length; offset++) {
    const items = shard.get(ending.slice(offset));
    if (items) return items.map((word, i) => ({
      originalIndex: -(i + 1), candidate: { text: word, comment: null }, continuationAfter: ending
    }));
  }
  return [];
}
