import type { Train } from "./api"
import { shiftDate } from "./model"
import { transferSuggestions, type TransferSuggestion } from "./services"
import { decodeSeats, seatFields, trainFeatures } from "./details"

export type Station = { name: string; code: string; city: string; pinyin?: string; short?: string }
export type Place = { code: string; name: string; codes: string[] }
export type Journey = {
  first: Train; second: Train; waitMinutes: number; totalMinutes: number;
  firstDate: string; secondDate: string; arrivalDate: string;
  transferKind: "sameStation" | "differentStation" | "sameTrain"
}
export type TransferPage = { journeys: Journey[]; next: string | null; rejected: number; suggestedStations:TransferSuggestion[] }
export type TransferResult = { journeys: Journey[]; partial: boolean; rejected: number; suggestedStations:TransferSuggestion[] }
export function parseStationDirectory(text: string): Station[] {
  return text.split("@").flatMap(item => {
    const f = item.split("|")
    if (!/^[A-Z]{3}$/.test(f[2] ?? "") || !f[1]) return []
    return [{ name: f[1].trim(), code: f[2], city: (f[7] ?? "").trim(), pinyin: (f[3] ?? "").trim(), short: (f[4] ?? "").trim() }]
  })
}
export function resolvePlace(stations: Station[], input: string): Place {
  const raw = input.trim().replace(/\s+/g, "")
  const byCode = stations.find(s => s.code === raw.toUpperCase())
  if (byCode) return { code: byCode.code, name: byCode.name, codes: [byCode.code] }
  const explicitStation = raw.endsWith("站")
  const name = raw.replace(/站$/, "")
  const exactMatches = stations.filter(s => s.name.replace(/\s+/g, "") === name)
  if (exactMatches.length > 1) throw new Error("车站名称存在重名，请使用车站代码："+exactMatches.map(s=>s.name+" "+s.code).join("、"))
  const exact = exactMatches[0]
  const city = stations.filter(s => s.city.replace(/\s+/g, "") === name)
  if (!explicitStation && city.length && exact) return { code: exact.code, name, codes: [...new Set([exact.code, ...city.map(s => s.code)])] }
  if (exact) return { code: exact.code, name, codes: [exact.code] }
  if (city.length) throw new Error("该城市没有同名查询站，请输入具体车站（如 " + city.slice(0, 3).map(s => s.name).join("、") + "）")
  throw new Error("未找到车站或城市：" + input)
}
export function parseTransferPath(html: string): string {
  const m = /\blc_search_url\s*=\s*['"]([^'"]+)['"]/.exec(html)
  if (!m || !/^\/lcquery\/query[A-Za-z0-9]*$/.test(m[1])) throw new Error("无法发现 12306 中转查询接口")
  return m[1]
}
export function durationMinutes(s: string): number {
  const m = /^(\d+):(\d{2})$/.exec(s)
  return m && +m[2] < 60 ? +m[1] * 60 + +m[2] : NaN
}
function clock(s: string): number {
  const v = durationMinutes(s)
  return v >= 0 && v < 1440 ? v : NaN
}
export function durationLabel(n: number): string {
  return Math.floor(n / 60) + "小时" + String(n % 60).padStart(2, "0") + "分"
}
function dateValue(v: unknown): string {
  const s = String(v ?? "")
  return /^\d{8}$/.test(s) ? s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6) : s
}
function leg(raw: any): Train | null {
  if (!raw || typeof raw !== "object") return null
  const required = ["train_no","station_train_code","from_station_name","to_station_name","from_station_telecode","to_station_telecode","start_time","arrive_time","lishi"]
  if (required.some(k => typeof raw[k] !== "string" || !raw[k])) return null
  const seats = decodeSeats(Object.fromEntries(seatFields.map(([, ,key])=>[key,raw[key+"_num"]])), raw.yp_info_new || raw.yp_info, raw.seat_discount_info)
  return { trainNo: raw.train_no, startCode: raw.start_station_telecode || raw.from_station_telecode,
    endCode: raw.end_station_telecode || raw.to_station_telecode, fromCode: raw.from_station_telecode, toCode: raw.to_station_telecode,
    code: raw.station_train_code, from: raw.from_station_name, to: raw.to_station_name,
    depart: raw.start_time, arrive: raw.arrive_time, duration: raw.lishi, seats, fromNo:raw.from_station_no, toNo:raw.to_station_no, seatTypes:raw.seat_types, features: trainFeatures(raw.dw_flag), canBuy: raw.canWebBuy === "N" ? false : raw.canWebBuy === "Y" ? true : undefined }
}
export function parseJourney(raw: any, date: string, from: Place, to: Place, via?: Place): Journey | null {
  if (!raw || !Array.isArray(raw.fullList) || raw.fullList.length !== 2) return null
  const first = leg(raw.fullList[0]), second = leg(raw.fullList[1])
  if (!first || !second || !from.codes.includes(first.fromCode ?? "") || !to.codes.includes(second.toCode ?? "")) return null
  if (via && (!via.codes.includes(first.toCode ?? "") || !via.codes.includes(second.fromCode ?? ""))) return null
  const start = clock(first.depart), firstLength = durationMinutes(first.duration), secondLength = durationMinutes(second.duration)
  const wait = Number(raw.wait_time_minutes), total = Number(raw.all_lishi_minutes)
  if (raw.wait_time_minutes == null || raw.all_lishi_minutes == null || ![start, firstLength, secondLength, wait, total].every(Number.isFinite) || !Number.isInteger(wait) || wait < 0 || firstLength <= 0 || secondLength <= 0 || total !== firstLength + wait + secondLength) return null
  const firstArrival = start + firstLength, secondDeparture = firstArrival + wait, end = secondDeparture + secondLength
  if (firstArrival % 1440 !== clock(first.arrive) || secondDeparture % 1440 !== clock(second.depart) || end % 1440 !== clock(second.arrive)) return null
  const secondDate = shiftDate(date, Math.floor(secondDeparture / 1440)), arrivalDate = shiftDate(date, Math.floor(end / 1440))
  if (dateValue(raw.train_date) !== date || dateValue(raw.middle_date) !== secondDate || dateValue(raw.arrive_date) !== arrivalDate) return null
  return { first, second, waitMinutes: wait, totalMinutes: total, firstDate: date, secondDate, arrivalDate,
    transferKind: raw.same_train === "Y" && first.trainNo === second.trainNo ? "sameTrain" : first.toCode === second.fromCode ? "sameStation" : "differentStation" }
}
export function parseTransferPage(raw: any, date: string, from: Place, to: Place, via?: Place): TransferPage {
  if (!raw || raw.status === false || !raw.data || typeof raw.data !== "object" || !Array.isArray(raw.data.middleList))
    throw new Error(typeof raw?.errorMsg === "string" && raw.errorMsg ? raw.errorMsg : "12306 中转接口返回异常")
  const journeys: Journey[] = []
  let rejected = 0
  for (const item of raw.data.middleList) {
    const j = parseJourney(item, date, from, to, via)
    if (j) journeys.push(j); else rejected++
  }
  if (raw.data.can_query !== "Y" && raw.data.can_query !== "N") throw new Error("12306 中转分页状态异常")
  const next = raw.data.can_query === "Y" ? String(raw.data.result_index ?? "") : null
  if (next !== null && !/^\d+$/.test(next)) throw new Error("12306 中转分页游标异常")
  return { journeys, next, rejected, suggestedStations:transferSuggestions(raw.data.middleStationList) }
}
export type Sort = "总历时" | "出发最早" | "到达最早"
export function sortJourneys(journeys: Journey[], sort: Sort): Journey[] {
  return [...journeys].sort((a,b) => sort === "总历时" ? a.totalMinutes - b.totalMinutes
    : sort === "出发最早" ? clock(a.first.depart) - clock(b.first.depart)
    : (a.arrivalDate + a.second.arrive).localeCompare(b.arrivalDate + b.second.arrive))
}
