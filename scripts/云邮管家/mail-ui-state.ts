import type { MailMessage } from "./models"
import { loadMessageContent, isMessageContentFull, saveMessageSnapshot } from "./store"

// Deliver verified full messages to an open detail view.
export type ActiveDetailSubscriber = {
  targetMessage: MailMessage
  updateMessage: (realMsg: MailMessage) => void
}
export const activeDetailSubscribers = new Set<ActiveDetailSubscriber>()

export function broadcastRealMessageToDetail(incoming: MailMessage[]) {
  if (!activeDetailSubscribers.size || !incoming.length) return
  for (const subscriber of activeDetailSubscribers) {
    const matched = incoming.find(item => !item.isPlaceholder && item.accountId === subscriber.targetMessage.accountId && item.id === subscriber.targetMessage.id)
    if (!matched) continue
    const hydrated = loadMessageContent(matched)
    if (isMessageContentFull(hydrated)) subscriber.updateMessage(hydrated)
  }
}

export function scheduleMessageSnapshot(messages: MailMessage[], historyUpdates?: Record<string, string | null>) {
  return saveMessageSnapshot(messages, historyUpdates)
}
