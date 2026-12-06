import { Button, HStack, Image, Spacer, Text, VStack } from "scripting"
import type { MailMessage } from "./models"
import type { MailAction } from "./mail-actions"
import { mailActionAllowed, mailActionVisible } from "./mail-action-policy"
import { senderDisplayName, senderInitial, senderPalette, accountDisplayName } from "./mail-inbox"
import { messageTimestamp } from "./mail-presentation"

export const mailRowInsets = { top: 0, bottom: 0, leading: 12, trailing: 16 }

export function formatInboxDate(value: string, now = new Date()): string {
  const timestamp = messageTimestamp(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ""
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ""
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1)
  const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  if (date >= day && date < tomorrow) return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0")
  if (date >= yesterday && date < day) return "昨天"
  return (date.getFullYear() === now.getFullYear() ? "" : date.getFullYear() + "/") + (date.getMonth() + 1) + "/" + date.getDate()
}

export function MailRow({ message, accountName, threadCount = 1, threadUnread = false, threadStarred = false, threadHasAttachment = false, selecting = false }: { message: MailMessage; accountName?: string; threadCount?: number; threadUnread?: boolean; threadStarred?: boolean; threadHasAttachment?: boolean; selecting?: boolean }) {
  const unread = message.unread || threadUnread
  const avatar = senderPalette(message.from)
  const preview = (typeof message.preview === "string" ? message.preview : "").replace(/\s+/g, " ").trim()
  const hasAttachment = threadHasAttachment || message.hasAttachments || (message.attachments?.length ?? 0) > 0
  return <HStack alignment="top" spacing={10} padding={{ vertical: 10 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {selecting ? <Image systemName="circle.fill" font={7} foregroundStyle={unread ? "systemBlue" : "clear"} frame={{ width: 7, height: 7 }} padding={{ top: 7 }} /> : <HStack spacing={5} frame={{ width: 49 }} padding={{ top: 3 }}>
      <Image systemName="circle.fill" font={7} foregroundStyle={unread ? "systemBlue" : "clear"} frame={{ width: 7, height: 7 }} />
      <Text font="headline" fontWeight="semibold" foregroundStyle={avatar.foreground}
        frame={{ width: 37, height: 37 }} background={avatar.background} clipShape="circle">{senderInitial(message.from)}</Text>
    </HStack>}
    <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={6}>
        <Text font="headline" fontWeight={unread ? "semibold" : "regular"} foregroundStyle="label" lineLimit={1} layoutPriority={1}>{senderDisplayName(message.from)}</Text>
        <Spacer minLength={4} />
        {threadStarred || message.labelIds?.includes("STARRED") ? <Image systemName="star.fill" font="caption2" foregroundStyle="systemOrange" /> : null}
        <Text font="caption" foregroundStyle={unread ? "systemBlue" : "secondaryLabel"} lineLimit={1} layoutPriority={2}>{formatInboxDate(message.date)}</Text>
      </HStack>
      <HStack spacing={5}>
        <Text font="subheadline" fontWeight={unread ? "semibold" : "regular"} foregroundStyle="label" lineLimit={1} layoutPriority={1}>{typeof message.subject === "string" && message.subject.trim() ? message.subject : "无主题"}</Text>
        <Spacer minLength={2} />
        {hasAttachment ? <Image systemName="paperclip" font="caption2" foregroundStyle="secondaryLabel" /> : null}
        {threadCount > 1 ? <Text font="caption2" fontWeight="medium" foregroundStyle="secondaryLabel" padding={{ horizontal: 6, vertical: 2 }} background="tertiarySystemFill" clipShape="capsule">{threadCount}</Text> : null}
      </HStack>
      <HStack spacing={6}>
        <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={1} layoutPriority={1}>{preview || "（无摘要）"}</Text>
        {accountName ? <><Spacer minLength={2} /><Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1} frame={{ maxWidth: 104, alignment: "trailing" }}>{accountDisplayName(accountName)}</Text></> : null}
      </HStack>
    </VStack>
  </HStack>
}

// A conversation row represents multiple loaded messages. Never silently
// apply a destructive single-message action to its representative or thread.
export function inboxSwipeActions(message: MailMessage, selecting: boolean, threadCount: number, handlers: {
  action: (message: MailMessage, action: MailAction) => void | Promise<void>
  open: (message: MailMessage) => void | Promise<void>
  select: (message: MailMessage) => void
}) {
  if (selecting || !mailActionAllowed(message, "read")) return { leadingSwipeActions: undefined, trailingSwipeActions: undefined }
  if (threadCount > 1) return {
    leadingSwipeActions: { allowsFullSwipe: false, actions: [
      <Button title="查看会话" systemImage="rectangle.stack" tint="systemBlue" action={() => handlers.open(message)} />
    ] },
    trailingSwipeActions: { allowsFullSwipe: false, actions: [
      <Button title="选择会话邮件" systemImage="checkmark.circle" tint="systemBlue" action={() => handlers.select(message)} />
    ] },
  }
  const gmail = mailActionAllowed(message, "star"), starred = message.labelIds?.includes("STARRED")
  return {
    leadingSwipeActions: gmail ? { allowsFullSwipe: false, actions: [
      <Button title={message.unread ? "已读" : "未读"} systemImage={message.unread ? "envelope.open" : "envelope.badge"} tint="systemBlue" action={() => handlers.action(message, message.unread ? "read" : "unread")} />,
      <Button title={starred ? "取消星标" : "星标"} systemImage={starred ? "star.slash" : "star"} tint="systemOrange" action={() => handlers.action(message, starred ? "unstar" : "star")} />
    ] } : undefined,
    trailingSwipeActions: { allowsFullSwipe: false, actions: gmail ? [
      ...(mailActionVisible(message, "archive") ? [<Button title="归档" systemImage="archivebox" tint="systemBlue" action={() => handlers.action(message, "archive")} />] : []),
      <Button title="垃圾箱" systemImage="trash" tint="systemRed" action={() => handlers.action(message, "trash")} />
    ] : [<Button title="删除" systemImage="trash" tint="systemRed" action={() => handlers.action(message, "trash")} />] },
  }
}
