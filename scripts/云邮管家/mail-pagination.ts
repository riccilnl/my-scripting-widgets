import type { MailMessage } from "./models"

export const HISTORY_PAGE_SIZE = 40
export const HISTORY_TARGET_ROWS = 24
export const HISTORY_MAX_PAGES = 3

type HistoryPage = { messages: MailMessage[]; nextCursor?: string }

// Count genuinely new rows, not just the number of provider message IDs.
// Consume complete provider pages so advancing a cursor cannot skip undelivered mail.
export async function collectHistoryPages(
  accountId: string,
  known: readonly MailMessage[],
  initialCursor: string | undefined,
  read: (cursor: string | undefined, knownIds: ReadonlySet<string>) => Promise<HistoryPage>,
  rowKey: (message: MailMessage) => string = message => message.id,
  targetRows = HISTORY_TARGET_ROWS,
  maxPages = HISTORY_MAX_PAGES,
  maxEmptyPages = 0,
) {
  const scoped = known.filter(message => message.accountId === accountId)
  const seenIds = new Set(scoped.map(message => message.id))
  const seenRows = new Set(scoped.map(rowKey))
  const seenCursors = new Set<string>()
  const messages: MailMessage[] = []
  let cursor = initialCursor
  let addedRows = 0
  let pages = 0
  let productivePages = 0
  let emptyPages = 0
  for (; productivePages < maxPages && pages < maxPages + maxEmptyPages;) {
    if (cursor) {
      if (seenCursors.has(cursor)) throw new Error("邮件历史分页游标重复")
      seenCursors.add(cursor)
    }
    const page = await read(cursor, seenIds)
    pages++
    const before = messages.length
    for (const message of page.messages) {
      if (message.accountId !== accountId || !message.id || message.isPlaceholder || message.id.startsWith("notif-")) throw new Error("邮件分页返回无效的邮箱或标识")
      if (seenIds.has(message.id)) continue
      seenIds.add(message.id)
      messages.push(message)
      const key = rowKey(message)
      if (!seenRows.has(key)) { seenRows.add(key); addedRows++ }
    }
    if (messages.length > before) productivePages++
    else if (++emptyPages > maxEmptyPages) productivePages++
    cursor = page.nextCursor
    if (cursor && seenCursors.has(cursor)) throw new Error("邮件历史分页游标重复")
    if (!cursor || addedRows >= targetRows) break
  }
  return { messages, nextCursor: cursor, hasMore: Boolean(cursor), addedRows, pages }
}

// Aggregate near-simultaneous completions without holding fast accounts behind
// slower network requests. Delivery is synchronous so the caller can atomically
// accept each batch's snapshot and then commit the matching cursors.
export async function deliverPagesAsReady<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  deliver: (batch: R[]) => void,
  onError: (item: T, error: unknown) => void,
  delayMs = 24,
): Promise<void> {
  const ready: R[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let failed = false
  let failure: unknown
  function flush() {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    const batch = ready.splice(0)
    if (!batch.length || failed) return
    try { deliver(batch) }
    catch (error) { failed = true; failure = error }
  }
  try {
    await Promise.allSettled(items.map(async item => {
      try {
        const result = await read(item)
        if (failed) return
        ready.push(result)
        if (timer === undefined) timer = setTimeout(flush, delayMs)
      } catch (error) { onError(item, error) }
    }))
    flush()
    if (failed) throw failure
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// Revalidate the previously loaded Gmail search depth before replacing rows.
// A failed or invalidated page must not publish a partial replacement.
export async function collectSearchRange<T extends { id: string }>(depth: number, initialCursor: string | undefined, fetchPage: (cursor?: string) => Promise<{ messages: T[]; nextPageToken?: string }>, valid: (message: T) => boolean, current: () => boolean) {
  const received = new Map<string, T>(), seen = new Set<string>()
  let cursor = initialCursor, pages = 0
  if (cursor) seen.add(cursor)
  for (let i = 0; i < Math.max(1, depth); i++) {
    const page = await fetchPage(cursor)
    if (!current()) return undefined
    if (page.nextPageToken && seen.has(page.nextPageToken)) throw new Error("搜索分页游标重复")
    if (!page.messages.every(valid)) throw new Error("搜索结果标识异常")
    for (const message of page.messages) received.set(message.id, message)
    pages++
    cursor = page.nextPageToken || undefined
    if (!cursor) break
    seen.add(cursor)
  }
  return { messages: [...received.values()], cursor, pages }
}
