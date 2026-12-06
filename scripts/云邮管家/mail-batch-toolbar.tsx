import { Button, HStack, Menu } from "scripting"
import type { MailMessage } from "./models"
import type { MailAction } from "./mail-actions"
import { mailActionAllowed } from "./mail-action-policy"

export function batchActionOptions(messages: readonly MailMessage[]) {
  const hasSelection = messages.length > 0 && messages.every(message => mailActionAllowed(message, "read"))
  const allGmail = hasSelection && messages.every(message => message.provider === "gmail")
  const anyUnread = messages.some(message => message.unread)
  const anyUnstarred = messages.some(message => !message.labelIds?.includes("STARRED"))
  return {
    read: anyUnread || !allGmail ? "read" as const : "unread" as const,
    star: anyUnstarred ? "star" as const : "unstar" as const,
    readEnabled: hasSelection && (anyUnread || allGmail),
    canRead: hasSelection && anyUnread,
    canUnread: allGmail && messages.some(message => !message.unread),
    canStar: allGmail && anyUnstarred,
    canUnstar: allGmail && messages.some(message => message.labelIds?.includes("STARRED")),
    starEnabled: allGmail,
    archiveEnabled: allGmail && messages.some(message => message.labelIds?.includes("INBOX")),
    trashEnabled: hasSelection,
    trashTitle: allGmail ? "垃圾箱" : "删除",
  }
}

export function canPerformBatchAction(messages: readonly MailMessage[], action: MailAction) {
  const options = batchActionOptions(messages)
  return action === "read" ? options.canRead : action === "unread" ? options.canUnread : action === "star" ? options.canStar : action === "unstar" ? options.canUnstar : action === "archive" ? options.archiveEnabled : options.trashEnabled
}

export function MailBatchToolbar({ messages, busy, onAction }: {
  messages: readonly MailMessage[]
  busy: boolean
  onAction: (action: MailAction) => void | Promise<void>
}) {
  const options = batchActionOptions(messages)
  const items: Array<{ action: MailAction; title: string; icon: string; enabled: boolean }> = [
    { action: options.read, title: options.read === "read" ? "标为已读" : "标为未读", icon: options.read === "read" ? "envelope.open" : "envelope.badge", enabled: options.readEnabled },
    { action: options.star, title: options.star === "star" ? "星标" : "取消星标", icon: options.star === "star" ? "star" : "star.fill", enabled: options.starEnabled },
    { action: "archive", title: "归档", icon: "archivebox", enabled: options.archiveEnabled },
    { action: "trash", title: options.trashTitle, icon: "trash", enabled: options.trashEnabled },
  ]
  // Match the detail page's native toolbar labels. A bottom toolbar has
  // system-controlled height: never place a stacked icon/text label inside it.
  return <HStack spacing={12} font="body" imageScale="medium" labelStyle="iconOnly">
    {items.map((item, index) => {
      if (index === 0 && options.canRead && options.canUnread) return <Menu key="read-status" title="已读状态" systemImage="envelope.open" disabled={busy} labelStyle="iconOnly">
        <Button title="标为已读" systemImage="envelope.open" action={() => onAction("read")} />
        <Button title="标为未读" systemImage="envelope.badge" action={() => onAction("unread")} />
      </Menu>
      if (index === 1 && options.canStar && options.canUnstar) return <Menu key="star-status" title="星标状态" systemImage="star" disabled={busy} labelStyle="iconOnly">
        <Button title="添加星标" systemImage="star" action={() => onAction("star")} />
        <Button title="取消星标" systemImage="star.slash" action={() => onAction("unstar")} />
      </Menu>
      return <Button key={index} title={item.title} systemImage={item.icon} action={() => onAction(item.action)} disabled={busy || !item.enabled} labelStyle="iconOnly" role={item.action === "trash" ? "destructive" : undefined} />
    })}
  </HStack>
}
