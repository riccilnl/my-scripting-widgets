import type { Train, Connection } from "./api"

export function todayChina(now = Date.now()): string {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10)
}
export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10)
}
export function dateLabel(date: string, today = todayChina()): string {
  const weekday = "日一二三四五六"[new Date(date + "T12:00:00Z").getUTCDay()]
  const relative = date === today ? "今天" : date === shiftDate(today, 1) ? "明天" : "周" + weekday
  return date.slice(5).replace("-", "月") + "日 · " + relative
}
// DatePicker displays device-local dates. Preserve the selected civil date, not its UTC instant.
export function pickerDate(date: string, hour = 12): number {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(y, m - 1, d, hour).getTime()
}
export function pickerDay(timestamp: number): string {
  const d = new Date(timestamp)
  return [String(d.getFullYear()).padStart(4, "0"), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-")
}
export function seatStatus(count: string): "available" | "waitlist" | "unavailable" | "unknown" {
  const value = count.trim()
  if (value === "有" || (/^\d+$/.test(value) && Number(value) > 0)) return "available"
  if (value === "候补") return "waitlist"
  if (value === "无" || value === "0") return "unavailable"
  return "unknown"
}
export function hasSeat(train: Train): boolean {
  return train.canBuy !== false && train.seats.some(s => seatStatus(s.count) === "available")
}
export function matches(train: Train, type: string): boolean {
  const code = train.code.toUpperCase()
  return type === "全部" || type === "高铁动车" && /^[GCD]/.test(code) || type === "高铁" && /^G/.test(code) ||
    type === "动车" && /^D/.test(code) || type === "城际" && /^C/.test(code) ||
    type === "普速" && !/^[GCD]/.test(code)
}
function clock(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value)
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : NaN
}
function duration(value: string): number {
  const m = /^(\d+):(\d{2})$/.exec(value)
  return m && +m[2] < 60 ? +m[1] * 60 + +m[2] : NaN
}
export function arrivalDay(t: Train): number | null {
  const departure = clock(t.depart), arrival = clock(t.arrive), length = duration(t.duration)
  if (![departure, arrival, length].every(Number.isFinite) || (departure + length) % 1440 !== arrival) return null
  return Math.floor((departure + length) / 1440)
}
export function combineTransfers(first: Train[], second: Train[], minWait = 30, maxWait = 360): Connection[] {
  const result: Connection[] = []
  for (const a of first) {
    if (arrivalDay(a) !== 0) continue
    for (const b of second) {
      if (a.to !== b.from || a.trainNo === b.trainNo || arrivalDay(b) !== 0) continue
      const wait = clock(b.depart) - clock(a.arrive)
      if (Number.isFinite(wait) && wait >= minWait && wait <= maxWait) result.push({ first: a, second: b, waitMinutes: wait })
    }
  }
  return result.sort((a, b) => a.waitMinutes - b.waitMinutes).slice(0, 100)
}
