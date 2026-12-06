import type { MailMessage } from "./models"
import { loadAccounts } from "./store"

const formattedDateCache = new Map<string, string>()
const timestampCache = new Map<string, number>()

export function messageTimestamp(value: unknown): number {
  if (!value) return 0
  if (typeof value === "number") {
    return value < 1e11 ? value * 1000 : value
  }
  const str = String(value).trim()
  if (!str) return 0
  const cached = timestampCache.get(str)
  if (cached !== undefined) return cached

  // 1. 纯数字时间戳（毫秒或秒）
  if (/^\d+$/.test(str)) {
    const num = Number(str)
    const normalized = num < 1e11 ? num * 1000 : num
    timestampCache.set(str, normalized)
    if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
    return normalized
  }

  // 兼容来自通知 query 或未带时区后缀的 UTC 时间字符串（例如 2026-10-05 15:40:00）
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(str)) {
    const utcTs = Date.parse(str.replace(" ", "T") + "Z")
    if (Number.isFinite(utcTs) && utcTs > 0) {
      timestampCache.set(str, utcTs)
      if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
      return utcTs
    }
  }

  // 2. 标准解析
  let ts = Date.parse(str)
  if (Number.isFinite(ts) && ts > 0) {
    timestampCache.set(str, ts)
    if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
    return ts
  }

  // 3. 常见中文或带斜杠日期，例如 2026/09/19 15:30:00 或 2026年9月19日
  const match = str.match(/^(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/)
  if (match) {
    const [, y, m, d, h = "0", min = "0", s = "0"] = match
    ts = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s)).getTime()
    if (Number.isFinite(ts) && ts > 0) {
      timestampCache.set(str, ts)
      if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
      return ts
    }
  }

  // 4. 清除括号如 (CST) 或 RFC 2822 尾部注释重试
  const cleaned = str.replace(/\([A-Za-z0-9_+\-\s]+\)/g, "").trim()
  ts = Date.parse(cleaned)
  if (Number.isFinite(ts) && ts > 0) {
    timestampCache.set(str, ts)
    if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
    return ts
  }

  timestampCache.set(str, 0)
  if (timestampCache.size > 1000) timestampCache.delete(timestampCache.keys().next().value!)
  return 0
}

let cachedAccountOrders: Map<string, number> | undefined


function accountOrder(accountId: string): number {
  if (!cachedAccountOrders) {
    cachedAccountOrders = new Map()
    const accounts = loadAccounts()
    accounts.forEach((acc, idx) => cachedAccountOrders!.set(acc.id, idx))
  }
  return cachedAccountOrders.get(accountId) ?? 9999
}

function messageStableKey(message: MailMessage) {
  return `${message.accountId}:${message.id}`
}

export function compareMessagesDescending(a: MailMessage, b: MailMessage) {
  const timeDifference = messageTimestamp(b.date) - messageTimestamp(a.date)
  if (timeDifference !== 0) return timeDifference
  const orderDifference = accountOrder(a.accountId) - accountOrder(b.accountId)
  return orderDifference || messageStableKey(b).localeCompare(messageStableKey(a))
}

export function compareMessagesAscending(a: MailMessage, b: MailMessage) {
  const timeDifference = messageTimestamp(a.date) - messageTimestamp(b.date)
  if (timeDifference !== 0) return timeDifference
  const orderDifference = accountOrder(a.accountId) - accountOrder(b.accountId)
  return orderDifference || messageStableKey(a).localeCompare(messageStableKey(b))
}

export function formatDate(value: string) {
  const cached = formattedDateCache.get(value)
  if (cached !== undefined) return cached
  const ts = messageTimestamp(value)
  let formatted: string
  if (ts <= 0) {
    formatted = value
  } else {
    const date = new Date(ts)
    formatted = date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
  }
  formattedDateCache.set(value, formatted)
  if (formattedDateCache.size > 1000) formattedDateCache.delete(formattedDateCache.keys().next().value!)
  return formatted
}

export function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

export function formatBytes(size: number) {
  if (!Number.isFinite(size) || size <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1)
  return `${(size / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}
