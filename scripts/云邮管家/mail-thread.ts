import type { MailMessage } from "./models"
import { compareMessagesDescending } from "./mail-presentation"
export function threadKey(message: MailMessage): string {
  return JSON.stringify([message.accountId, message.provider === "gmail" && message.threadId ? "thread" : "message", message.provider === "gmail" && message.threadId ? message.threadId : message.id])
}
export function aggregateThreads(messages: MailMessage[], alreadySorted = false): Map<string, MailMessage[]> {
  const groups = new Map<string, MailMessage[]>()
  for (const message of alreadySorted ? messages : [...messages].sort(compareMessagesDescending)) {
    const key = threadKey(message)
    const items = groups.get(key)
    if (items) items.push(message)
    else groups.set(key, [message])
  }
  return groups
}

/** Presentation metadata for the loaded members of a conversation. */
export function summarizeThread(messages: readonly MailMessage[]) {
  return {
    count: messages.length,
    unread: messages.some(item => item.unread),
    starred: messages.some(item => item.labelIds?.includes("STARRED")),
    hasAttachment: messages.some(item => item.hasAttachments || (item.attachments?.length ?? 0) > 0),
  }
}
