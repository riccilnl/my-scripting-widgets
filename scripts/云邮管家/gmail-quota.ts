// Gmail quota accounting uses the November 2026 published costs.
// Keep headroom for the separately running notification Worker and user actions.
const WINDOW_MS = 60_000
const BACKGROUND_LIMIT = 3600
const TOTAL_LIMIT = 4500
const STORAGE_KEY = "cloud_mail_manager.gmail_quota.v1"
type Charge = { at: number; units: number }
type State = { charges: Charge[]; blockedUntil: number; strikes: number; lastLimitAt: number }
type Ledger = Record<string, State>
export class GmailQuotaError extends Error {
  constructor(readonly retryAt: number, readonly serverLimited = false, now = Date.now()) {
    super("Gmail 请求频率已达保护上限，请 " + Math.max(1, Math.ceil((retryAt - now) / 1000)) + " 秒后再加载（无需重新授权）")
    this.name = "GmailQuotaError"
  }
}
export function gmailRequestUnits(path: string): number {
  const route = path.split("?")[0]
  const format = new URLSearchParams(path.split("?")[1] || "").get("format")
  if (route === "/profile") return 1
  if (route === "/history") return 2
  if (route === "/messages") return 5
  if (route === "/threads") return 10
  if (/^\/messages\/[^/]+\/attachments\//.test(route)) return 20
  if (/\/trash$/.test(route)) return 20
  if (/\/(modify|untrash)$/.test(route)) return 5
  if (/^\/messages\/[^/]+$/.test(route)) return format === "minimal" || format === "metadata" ? 20 : 60
  if (/^\/threads\/[^/]+$/.test(route)) return format === "minimal" || format === "metadata" ? 40 : 120
  return 120
}
export function isGmailRateLimit(status: number, payload: any): boolean {
  if (status === 429) return true
  if (status !== 403) return false
  const error = payload?.error
  const reasons = Array.isArray(error?.errors) ? error.errors.map((e: any) => String(e?.reason || "")).join(" ") : ""
  return /userRateLimitExceeded|rateLimitExceeded|RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|quota exceeded.*(per minute|total query cost)|units per minute per user/i.test([reasons, error?.status, error?.message, JSON.stringify(error?.details ?? [])].join(" "))
}
export function createGmailQuotaGuard(now = () => Date.now(), read: () => unknown = () => undefined, write: (value: Ledger) => void = () => {}) {
  let ledger: Ledger = Object.create(null)
  function refresh() {
    // The persisted ledger is shared by subsequent launches of this script.
    // Do not erase in-memory charges when persistence is unavailable.
    try {
      const persisted = read()
      if (!persisted || typeof persisted !== "object" || Array.isArray(persisted)) return
      for (const [key, value] of Object.entries(persisted as Ledger)) {
        if (!value || !Array.isArray(value.charges)) continue
        if (!ledger[key]) ledger[key] = value
        else {
          const local = ledger[key]
          // Merge distinct timestamp/cost slots conservatively without multiplying charges.
          const counts = (rows: Charge[]) => {
            const result = new Map<string, number>()
            for (const row of rows) {
              if (!Number.isFinite(row?.at) || !Number.isFinite(row?.units) || row.units <= 0) continue
              const id = row.at + ":" + row.units
              result.set(id, (result.get(id) || 0) + 1)
            }
            return result
          }
          const merged = counts(local.charges)
          for (const [id, count] of counts(value.charges)) merged.set(id, Math.max(count, merged.get(id) || 0))
          local.charges = [...merged].flatMap(([id,count]) => { const [at,units] = id.split(":").map(Number); return Array.from({length:count}, () => ({at,units})) })
          local.blockedUntil = Math.max(local.blockedUntil || 0, value.blockedUntil || 0)
          if ((value.lastLimitAt || 0) > local.lastLimitAt) { local.lastLimitAt = value.lastLimitAt; local.strikes = value.strikes }
        }
      }
    } catch {}
  }
  function state(address: string) {
    refresh()
    const key = address.trim().toLowerCase()
    const t = now()
    const value = ledger[key] ?? (ledger[key] = { charges: [], blockedUntil: 0, strikes: 0, lastLimitAt: 0 })
    value.charges = value.charges.filter(row => Number.isFinite(row.at) && Number.isFinite(row.units) && row.units > 0 && row.at > t-WINDOW_MS && row.at <= t).sort((a,b)=>a.at-b.at)
    return value
  }
  function persist() {
    try {
      const t = now()
      for (const [key,value] of Object.entries(ledger)) {
        value.charges = value.charges.filter(row => row.at > t-WINDOW_MS && row.at <= t)
        if (!value.charges.length && value.blockedUntil <= t && t-value.lastLimitAt > 300_000) delete ledger[key]
      }
      write(ledger)
    } catch {}
  }
  function check(address: string, units: number, background = false, charge = false) {
    const t = now(), value = state(address)
    if (value.blockedUntil > t) throw new GmailQuotaError(value.blockedUntil, true, t)
    const limit = background ? BACKGROUND_LIMIT : TOTAL_LIMIT
    let used = value.charges.reduce((sum,row)=>sum+row.units,0)
    if (used + units > limit) {
      let retryAt = t + WINDOW_MS
      for (const row of value.charges) {
        used -= row.units
        if (used + units <= limit) { retryAt = row.at + WINDOW_MS + 1000; break }
      }
      throw new GmailQuotaError(retryAt,false,t)
    }
    if (charge) {
      value.charges.push({at:t,units})
      persist()
    }
  }
  function limit(address: string, retryAfter?: string | null) {
    const t = now(), value = state(address)
    if (value.blockedUntil > t) return new GmailQuotaError(value.blockedUntil,true,t)
    const seconds = Number(retryAfter)
    const retry = retryAfter && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : retryAfter ? Math.max(0,Date.parse(retryAfter)-t) : 0
    value.strikes = t-value.lastLimitAt < 300_000 ? Math.min(4,value.strikes+1) : 1
    value.lastLimitAt = t
    value.blockedUntil = t + Math.max(65_000 * Math.pow(2,value.strikes-1), Number.isFinite(retry) ? retry : 0)
    persist()
    return new GmailQuotaError(value.blockedUntil,true,t)
  }
  return { check, acquire: (address: string, units: number, background = false) => check(address, units, background, true), limit }
}
export const gmailQuota = createGmailQuotaGuard(() => Date.now(), () => Storage.get(STORAGE_KEY), value => { Storage.set(STORAGE_KEY, value) })

// Fit a contiguous prefix to the available local quota. The real request
// still acquires quota individually; never bypass a server cooldown.
export function fitGmailSyncBatch<T>(items: readonly T[], cost: (item: T) => number, check: (units: number) => void): T[] {
  if (!items.length) return []
  const totals = [0]
  for (const item of items) totals.push(totals[totals.length - 1] + cost(item))
  try { check(totals[items.length]); return items.slice() }
  catch (error) {
    if (!(error instanceof GmailQuotaError) || error.serverLimited) throw error
  }
  let lo = 0, hi = items.length - 1
  while (lo < hi) {
    const middle = Math.ceil((lo + hi) / 2)
    try { check(totals[middle]); lo = middle }
    catch (error) {
      if (!(error instanceof GmailQuotaError) || error.serverLimited) throw error
      hi = middle - 1
    }
  }
  if (lo === 0) {
    // Keep the original cooldown error for the smallest useful request.
    // Even a single request might have become possible while checking.
    check(totals[1])
    return items.slice(0, 1)
  }
  return items.slice(0, lo)
}
