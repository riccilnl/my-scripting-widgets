import type { MailMessage } from "./models"
import type { MailAction } from "./mail-actions"

export function mailActionAllowed(message: MailMessage, action: MailAction): boolean {
  if (!message.id || message.isPlaceholder || message.id.startsWith("notif-") || message.labelIds?.includes("TRASH")) return false
  return action === "read" || action === "trash" || message.provider === "gmail"
}

export function mailActionVisible(message: MailMessage, action: MailAction): boolean {
  return mailActionAllowed(message, action) && (action !== "archive" || Boolean(message.labelIds?.includes("INBOX")))
}
