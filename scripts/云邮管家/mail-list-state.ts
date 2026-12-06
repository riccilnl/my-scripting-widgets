import type { MailMessage } from "./models"
import { compareMessagesAscending, compareMessagesDescending } from "./mail-presentation"
import type { MailChange, MailUndo } from "./mail-actions"
import { messageKey } from "./mail-actions"

// Preserve references on equivalent provider responses (object key order is
// not semantic). Do not discard metadata or full-body updates.
export function equalValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equalValue(v, b[i]))
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  const keys = new Set([...Object.keys(x), ...Object.keys(y)])
  return [...keys].every(key => equalValue(x[key], y[key]))
}
export function preserveMailRows(previous: MailMessage[], next: MailMessage[]): MailMessage[] {
  const byKey = new Map(previous.map(message => [messageKey(message), message]))
  const stable = next.map(message => {
    const old = byKey.get(messageKey(message))
    return old && equalValue(old, message) ? old : message
  })
  return stable.length === previous.length && stable.every((message, i) => message === previous[i]) ? previous : stable
}
export function applyInboxTransaction(previous: MailMessage[], changes: readonly MailChange[]): MailMessage[] {
  const rows = new Map(previous.map(message => [messageKey(message), message]))
  for (const change of changes) {
    const message = change.message, key = messageKey(message), old = rows.get(key)
    const inbox = message.provider !== "gmail" || Boolean(message.labelIds?.includes("INBOX") && !message.labelIds.includes("TRASH"))
    if (change.removed || !inbox) rows.delete(key)
    else if (old || change.action === "undo") rows.set(key, { ...(old ?? message), unread: message.unread, labelIds: message.labelIds })
  }
  return preserveMailRows(previous, [...rows.values()].sort(compareMessagesDescending))
}
export function applyUndoTransaction(previous: MailUndo[], changes: readonly MailChange[]) {
  let next = previous
  for (const change of changes) {
    if (change.undo) next = [...next.filter(item => messageKey(item.message) !== messageKey(change.message)), change.undo].slice(-100)
    else if (change.action === "undo") next = next.filter(item => messageKey(item.message) !== messageKey(change.message))
  }
  return next
}

// A complete conversation includes archived mail, but not mail in Trash.
export function applyThreadTransaction(previous: MailMessage[], changes: readonly MailChange[], accountId: string, threadId: string): MailMessage[] {
  const rows = new Map(previous.map(message => [messageKey(message), message]))
  for (const change of changes) {
    const message = change.message, key = messageKey(message), old = rows.get(key)
    if (message.accountId !== accountId || message.threadId !== threadId || message.provider !== "gmail") continue
    if (change.removed || message.labelIds?.includes("TRASH")) rows.delete(key)
    else if (old || change.action === "undo") rows.set(key, { ...(old ?? message), unread: message.unread, labelIds: message.labelIds })
  }
  return preserveMailRows(previous, [...rows.values()].sort(compareMessagesAscending))
}
