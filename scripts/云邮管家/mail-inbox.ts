import type { MailAccount, MailMessage } from "./models"
import { messageTimestamp } from "./mail-presentation"

export type MailGroup = { title: string; messages: MailMessage[] }
const categoryTitles = ["重要邮件", "主要邮件", "服务通知", "订阅与推广", "社交与论坛"] as const
type Category = typeof categoryTitles[number]

export function mailCategory(message: MailMessage, now = Date.now()): Category {
  const labels = message.labelIds ?? []
  const date = messageTimestamp(message.date)
  const recentCode = message.unread && Boolean(message.verificationCode) && Number.isFinite(date) && now >= date && now - date <= 30 * 60 * 1000
  if (labels.includes("STARRED") || labels.includes("IMPORTANT") || recentCode) return "重要邮件"
  if (labels.includes("CATEGORY_PROMOTIONS")) return "订阅与推广"
  if (labels.includes("CATEGORY_SOCIAL") || labels.includes("CATEGORY_FORUMS")) return "社交与论坛"
  if (labels.includes("CATEGORY_UPDATES")) return "服务通知"
  if (labels.includes("CATEGORY_PERSONAL")) return "主要邮件"
  if (message.unsubscribeOneClick || message.unsubscribeUrl) return "订阅与推广"
  return "主要邮件"
}

export function groupInbox(messages: MailMessage[], smart: boolean): MailGroup[] {
  if (!smart) {
    const groups = new Map<string, MailMessage[]>()
    const now = new Date()
    for (const message of messages) {
      const title = dateSectionTitle(message.date, now)
      const group = groups.get(title)
      if (group) group.push(message)
      else groups.set(title, [message])
    }
    return Array.from(groups, ([title, messages]) => ({ title, messages }))
  }
  const groups = new Map<Category, MailMessage[]>(categoryTitles.map(title => [title, []]))
  const now = Date.now()
  for (const message of messages) groups.get(mailCategory(message, now))!.push(message)
  return categoryTitles.map(title => ({ title, messages: groups.get(title)! })).filter(group => group.messages.length)
}

export function senderDisplayName(from: string): string {
  const value = typeof from === "string" ? from : ""
  const name = value.replace(/\s*<[^>]+>\s*$/, "").trim().replace(/^"|"$/g, "")
  return name || value.replace(/[<>]/g, "").trim() || "未知发件人"
}

export function senderInitial(from: string): string {
  const name = senderDisplayName(from)
  return Array.from(name)[0]?.toUpperCase() || "?"
}

const senderColors = [
  { background: { light: "#E2EBFF", dark: "#243D66" }, foreground: { light: "#2454A5", dark: "#BCD3FF" } },
  { background: { light: "#DDF2E9", dark: "#23493D" }, foreground: { light: "#17694D", dark: "#B4E8D0" } },
  { background: { light: "#FCE9DA", dark: "#5A3A2C" }, foreground: { light: "#975027", dark: "#FFD0AD" } },
  { background: { light: "#EEE5FB", dark: "#413457" }, foreground: { light: "#6A40A0", dark: "#DCC8FB" } },
  { background: { light: "#FCE3EA", dark: "#593040" }, foreground: { light: "#A23F63", dark: "#FFC4D7" } },
  { background: { light: "#DAEFF3", dark: "#234751" }, foreground: { light: "#17677A", dark: "#B4E7EF" } },
] as const

export function senderPalette(from: string) {
  const value = typeof from === "string" ? from : ""
  const identity = (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase()
  let hash = 0
  for (const char of identity) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0
  return senderColors[hash % senderColors.length]
}

// Compact address labels retain the local part and domain, omitting only
// the final DNS suffix. If two compact labels collide, show the full address.
export function mailboxDisplayNames(accounts: readonly Pick<MailAccount, "id" | "name" | "address">[]): Map<string, string> {
  const rows = accounts.map(account => {
    const address = (account.address || "").trim()
    const at = address.lastIndexOf("@")
    const domain = address.slice(at + 1)
    const dot = domain.lastIndexOf(".")
    const label = at > 0 && dot > 0 ? address.slice(0, at + 1) + domain.slice(0, dot) : address || (account.name || "").trim() || "邮箱"
    return { id: account.id, address, label }
  })
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.label.toLowerCase(), (counts.get(row.label.toLowerCase()) || 0) + 1)
  const used = new Set<string>(["所有邮箱"])
  return new Map(rows.map(row => {
    const base = (counts.get(row.label.toLowerCase()) || 0) > 1 ? row.address || row.label : row.label
    let label = base, suffix = 2
    while (used.has(label.toLowerCase())) label = base + " (" + suffix++ + ")"
    used.add(label.toLowerCase())
    return [row.id, label]
  }))
}

export function accountDisplayName(address: string) {
  return address.trim()
}

export function dateSectionTitle(value: string, now = new Date()) {
  const timestamp = messageTimestamp(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "更早"
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return "更早"
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1)
  const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  if (date >= day && date < tomorrow) return "今天"
  if (date >= yesterday && date < day) return "昨天"
  return (date.getFullYear() === now.getFullYear() ? "" : date.getFullYear() + "年") + (date.getMonth() + 1) + "月" + date.getDate() + "日"
}
