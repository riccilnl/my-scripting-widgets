import { fetch } from "scripting"
import { decodeSeats, seatFields, trainFeatures, saleTime, parseTrainSearch, parseRoute, type Seat, type TrainMatch } from "./details"
import { parseStationDirectory, resolvePlace, parseTransferPath, parseTransferPage, type Station, type TransferResult } from "./interline"

export type Train = { trainNo: string; fromCode?: string; toCode?: string; startCode: string; endCode: string; code: string; from: string; to: string; depart: string; arrive: string; duration: string; seats: Seat[]; canBuy?: boolean; saleTime?: string; saleStatus?: string; waitlist?: boolean; features?: string[] }
const BASE = "https://kyfw.12306.cn"
const HEADERS = { "Accept": "application/json,text/html,*/*", "Referer": BASE + "/otn/leftTicket/init" }
let sessionCookie = ""
async function get(url: string, headers: Record<string,string> = {}): Promise<string> {
  const response = await fetch(url, { headers: { ...HEADERS, ...(sessionCookie && url.startsWith(BASE) ? { Cookie: sessionCookie } : {}), ...headers } })
  if (url.startsWith(BASE)) {
    const setCookie = response.headers.get("set-cookie")
    if (setCookie) {
      const pieces = setCookie.split(/,(?=\s*[^;,=]+\s*=)/).map(x => x.split(";")[0].trim()).filter(x => /^[^=]+=[^;]+$/.test(x))
      if (pieces.length) sessionCookie = pieces.join("; ")
    }
  }
  const text = await response.text()
  if (!response.ok) throw new Error("12306 HTTP " + response.status)
  if (!text.trim()) throw new Error("12306 返回空响应")
  return text
}
export function parseStations(text: string): Record<string,string> {
  const result: Record<string,string> = {}
  const items = text.split("@")
  for (const item of items) {
    const fields = item.split("|")
    if (fields.length >= 3 && /^[A-Z]{3}$/.test(fields[2])) result[fields[1]] = fields[2]
  }
  return result
}
export function parseTicketPath(html: string): string {
  const match = html.match(/(?:var\s+)?CLeftTicketUrl\s*=\s*['"]([^'"]+)['"]/)
  if (!match) throw new Error("无法发现 12306 余票查询接口")
  const path = match[1].replace(/^\/+/, "")
  if (!/^leftTicket\/query[A-Za-z0-9]*$/.test(path)) throw new Error("12306 查询路径不符合预期")
  return path
}
export function parseTickets(raw: unknown, stations: Record<string,string>): Train[] {
  const data = raw && typeof raw === "object" ? (raw as any).data : null
  if (!data || !Array.isArray(data.result)) throw new Error("12306 数据格式变化或被风控拦截")
  const map: Record<string,string> = data.map && typeof data.map === "object" ? data.map : {}
  const reverse: Record<string,string> = {}
  Object.keys(stations).forEach(name => { reverse[stations[name]] = name })
  return data.result.map((line: unknown) => {
    if (typeof line !== "string") return null
    const f = line.split("|")
    if (f.length < 33 || !f[3]) return null
    return {
      trainNo: f[2], fromCode: f[6], toCode: f[7], startCode: f[4], endCode: f[5], code: f[3], from: map[f[6]] || reverse[f[6]] || f[6],
      to: map[f[7]] || reverse[f[7]] || f[7],
      depart: f[8], arrive: f[9], duration: f[10],
      seats: decodeSeats(Object.fromEntries(seatFields.map(([,index,key])=>[key,f[index]])), f[12], f[54]),
      canBuy: f[11] === "Y" ? true : f[11] === "N" ? false : undefined,
      saleStatus: f[1] && f[1] !== "预订" ? f[1] : undefined, saleTime: saleTime(f[55]),
      waitlist: f[37] === "1" ? true : f[37] === "0" ? false : undefined, features: trainFeatures(f[46])
    } as Train
  }).filter((t: Train | null): t is Train => !!t)
}
function validateDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date+"T00:00:00+08:00")) || new Date(date+"T12:00:00+08:00").toISOString().slice(0,10) !== date) throw new Error("日期格式应为 YYYY-MM-DD")
  const today = new Date(Date.now() + 8*3600000).toISOString().slice(0,10)
  if (date < today) throw new Error("出发日期不能早于今天")
}
let stationCache: { at: number; stations: Station[] } | null = null
export async function getStations(): Promise<Station[]> {
  if (stationCache && Date.now() - stationCache.at < 3600000) return stationCache.stations
  let urls: string[] = []
  try {
    const page = await get("https://www.12306.cn/index/")
    const match = page.match(/\/script\/core\/common\/station_name[^"'\s<>]*\.js/)
    if (match) urls.push("https://www.12306.cn/index" + match[0])
  } catch { /* Try the official fallback endpoint. */ }
  urls.push(BASE + "/otn/resources/js/framework/station_name.js")
  for (const url of urls) {
    try {
      const stations = parseStationDirectory(await get(url))
      if (stations.length > 100) {
        stationCache = { at: Date.now(), stations }; return stations
      }
    } catch { /* Try next station directory. */ }
  }
  throw new Error("12306 车站数据加载失败，请稍后重试")
}
export async function searchTickets(date: string, from: string, to: string): Promise<Train[]> {
  validateDate(date)
  const directory = await getStations()
  const origin = resolvePlace(directory, from), destination = resolvePlace(directory, to)
  const a = origin.code, b = destination.code
  if (a === b) throw new Error("出发站与到达站不能相同")
  const stations = Object.fromEntries(directory.map(s => [s.name, s.code]))
  const init = await get(BASE + "/otn/leftTicket/init")
  const path = parseTicketPath(init)
  const params = "leftTicketDTO.train_date="+encodeURIComponent(date)+"&leftTicketDTO.from_station="+a+"&leftTicketDTO.to_station="+b+"&purpose_codes=ADULT"
  const response = await get(BASE+"/otn/"+path+"?"+params)
  if (/^\s*</.test(response)) throw new Error("12306 返回验证页面，请稍后重试")
  let payload: unknown
  try { payload = JSON.parse(response) } catch { throw new Error("12306 返回非 JSON 数据") }
  return parseTickets(payload, stations).filter(t => origin.codes.includes(t.fromCode ?? "") && destination.codes.includes(t.toCode ?? ""))
}

export type Stop = { station: string; arrive: string; depart: string; stay: string; day?: string; dayOffset?: number; stationNo?: string; running?: string }
export async function trainStops(train: Train, date: string): Promise<Stop[]> {
  const params = "train_no=" + encodeURIComponent(train.trainNo)
    + "&from_station_telecode=" + encodeURIComponent(train.startCode)
    + "&to_station_telecode=" + encodeURIComponent(train.endCode)
    + "&depart_date=" + encodeURIComponent(date)
  const text = await get(BASE + "/otn/czxx/queryByTrainNo?" + params)
  if (/^\s*</.test(text)) throw new Error("12306 返回验证页面")
  return parseRoute(JSON.parse(text))
}
export type Connection = { first: Train; second: Train; waitMinutes: number }
export { combineTransfers } from "./model"

export async function searchTransfers(date: string, from: string, to: string, middle = ""): Promise<TransferResult> {
  validateDate(date)
  const directory = await getStations()
  const origin = resolvePlace(directory, from), destination = resolvePlace(directory, to)
  const via = middle.trim() ? resolvePlace(directory, middle) : undefined
  if (origin.code === destination.code || via && [origin.code, destination.code].includes(via.code)) throw new Error("出发、到达及指定中转地不能相同")
  await get(BASE + "/otn/leftTicket/init")
  const init = await get(BASE + "/otn/lcQuery/init", { "Accept-Language": "zh-CN,zh;q=0.9" })
  const path = parseTransferPath(init)
  const result: TransferResult = { journeys: [], partial: false, rejected: 0 }
  let cursor: string | null = "0"
  const visited = new Set<string>(), keys = new Set<string>()
  for (let page = 0; cursor !== null && page < 4; page++) {
    if (visited.has(cursor)) { result.partial = true; break }
    visited.add(cursor)
    const params = [
      ["train_date",date], ["from_station_telecode",origin.code], ["to_station_telecode",destination.code],
      ["middle_station",via?.code ?? ""], ["result_index",cursor], ["can_query","Y"], ["isShowWZ","Y"], ["purpose_codes","00"], ["channel","E"]
    ].map(([k,v]) => k + "=" + encodeURIComponent(v)).join("&")
    try {
      const text = await get(BASE + path + "?" + params, { Referer: BASE + "/otn/lcQuery/init" })
      const parsed = parseTransferPage(JSON.parse(text), date, origin, destination, via)
      for (const j of parsed.journeys) {
        const key = [j.first.trainNo,j.first.fromCode,j.first.toCode,j.second.trainNo,j.second.fromCode,j.second.toCode,j.secondDate].join(":")
        if (!keys.has(key)) { keys.add(key); result.journeys.push(j) }
      }
      result.rejected += parsed.rejected
      cursor = parsed.next
    } catch (e) {
      if (!result.journeys.length) throw e
      result.partial = true; break
    }
  }
  if (cursor !== null) result.partial = true
  return result
}

export async function searchTrainCode(date:string, code:string):Promise<TrainMatch[]> {
  validateDate(date)
  const keyword=code.trim().toUpperCase()
  if(!/^[A-Z]?\d{1,5}$/.test(keyword))throw Error("请输入完整车次号，例如 G1234")
  const response=await get("https://search.12306.cn/search/v1/train/search?keyword="+encodeURIComponent(keyword)+"&date="+date.replace(/-/g,""))
  return parseTrainSearch(JSON.parse(response),keyword).filter(t=>t.code.split("/").includes(keyword))
}
export async function queryFullRoute(date:string, trainNo:string):Promise<Stop[]> {
  validateDate(date)
  await get(BASE+"/otn/leftTicket/init")
  const response=await get(BASE+"/otn/queryTrainInfo/query?leftTicketDTO.train_no="+encodeURIComponent(trainNo)+"&leftTicketDTO.train_date="+encodeURIComponent(date)+"&rand_code=")
  return parseRoute(JSON.parse(response))
}
