import { fetch } from "scripting"
import { parseSaleRows, parseCityStations, checkChallenge, parseGate, parseDelay, mergeFallbackPrices, type SaleRow, type ServiceResult } from "./services"
import { decodeSeats, seatFields, trainFeatures, saleDateTime, parseTrainSearch, parseRoute, type Seat, type TrainMatch } from "./details"
import { parseStationDirectory, resolvePlace, parseTransferPath, parseTransferPage, type Station, type TransferResult } from "./interline"

export type Train = { trainNo: string; fromCode?: string; toCode?: string; startCode: string; endCode: string; code: string; from: string; to: string; depart: string; arrive: string; duration: string; seats: Seat[]; fromNo?: string; toNo?: string; seatTypes?: string; canBuy?: boolean; saleTime?: string; saleStatus?: string; waitlist?: boolean; features?: string[] }
const BASE = "https://kyfw.12306.cn"
const HEADERS = { "Accept": "application/json,text/html,*/*", "Referer": BASE + "/otn/leftTicket/init" }
function createSession() {
  const cookies=new Map<string,Map<string,string>>()
  function cookieHeader(url:string):Record<string,string> {
    const origin=new URL(url).origin, jar=cookies.get(origin)
    return jar?.size?{Cookie:[...jar].map(([k,v])=>k+"="+v).join("; ")}:{}
  }
  function saveCookies(url:string,header:string|null|undefined) {
    if(!header)return
    const origin=new URL(url).origin, jar=cookies.get(origin)??new Map<string,string>()
    for(const entry of header.split(/,(?=\s*[^;,=]+\s*=)/)) {
      const pair=entry.split(";")[0].trim(), i=pair.indexOf("=")
      if(i<=0)continue
      const key=pair.slice(0,i), value=pair.slice(i+1)
      if(value)jar.set(key,value);else jar.delete(key)
    }
    cookies.set(origin,jar)
  }
  async function get(url:string,headers:Record<string,string>={}):Promise<string> {
    const response=await fetch(url,{timeout:15,headers:{...HEADERS,...cookieHeader(url),...headers}})
    saveCookies(url,response.headers.get("set-cookie"))
    if(!response.ok)throw Error("12306 HTTP "+response.status)
    const text=await response.text()
    if(!text.trim())throw Error("12306 返回空响应")
    return text
  }
  async function postJson(url:string,params:Record<string,string>,referer:string,origin:string):Promise<any> {
    const response=await fetch(url,{timeout:15,method:"POST",headers:{
      "Accept":"application/json","Content-Type":"application/x-www-form-urlencoded; charset=UTF-8",
      "Referer":referer,"Origin":origin,"X-Requested-With":"XMLHttpRequest",...cookieHeader(url)
    },body:Object.entries(params).map(([k,v])=>encodeURIComponent(k)+"="+encodeURIComponent(v)).join("&")})
    saveCookies(url,response.headers.get("set-cookie"))
    if(!response.ok)throw Error("12306 HTTP "+response.status)
    const text=await response.text()
    if(/^\s*</.test(text))throw Error("12306 返回验证页面，请使用官网查询")
    return JSON.parse(text)
  }
  return {get,postJson}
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
  if ((raw as any)?.status === false || !data || !Array.isArray(data.result)) throw new Error("12306 数据格式变化或被风控拦截")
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
      seats: decodeSeats(Object.fromEntries(seatFields.map(([,index,key])=>[key,f[index]])), f[39], f[54]),
      fromNo:f[16], toNo:f[17], seatTypes:f[35],
      canBuy: f[11] === "Y" ? true : f[11] === "N" || f[11] === "IS_TIME_NOT_BUY" ? false : undefined,
      saleStatus: f[1] && f[1] !== "预订" ? f[1] : undefined, saleTime: saleDateTime(f[55]),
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
  const {get}=createSession()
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
  const {get}=createSession()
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
  const {get}=createSession()
  await get(BASE+'/otn/leftTicket/init')
  const params = "train_no=" + encodeURIComponent(train.trainNo)
    + "&from_station_telecode=" + encodeURIComponent(train.startCode)
    + "&to_station_telecode=" + encodeURIComponent(train.endCode)
    + "&depart_date=" + encodeURIComponent(date)
  const text = await get(BASE + "/otn/czxx/queryByTrainNo?" + params)
  if (/^\s*</.test(text)) throw new Error("12306 返回验证页面")
  return parseRoute(JSON.parse(text))
}

export async function searchTransfers(date: string, from: string, to: string, middle = ""): Promise<TransferResult> {
  const {get}=createSession()
  validateDate(date)
  const directory = await getStations()
  const origin = resolvePlace(directory, from), destination = resolvePlace(directory, to)
  const via = middle.trim() ? resolvePlace(directory, middle) : undefined
  if (origin.code === destination.code || via && [origin.code, destination.code].includes(via.code)) throw new Error("出发、到达及指定中转地不能相同")
  await get(BASE + "/otn/leftTicket/init")
  const init = await get(BASE + "/otn/lcQuery/init", { "Accept-Language": "zh-CN,zh;q=0.9" })
  const path = parseTransferPath(init)
  const result: TransferResult = { journeys: [], partial: false, rejected: 0, suggestedStations: [] }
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
      result.suggestedStations = [...new Map([...result.suggestedStations,...parsed.suggestedStations].map(s=>[s.code,s])).values()]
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
  const {get}=createSession()
  validateDate(date)
  const keyword=code.trim().toUpperCase()
  if(!/^[A-Z]?\d{1,5}$/.test(keyword))throw Error("请输入完整车次号，例如 G1234")
  const response=await get("https://search.12306.cn/search/v1/train/search?keyword="+encodeURIComponent(keyword)+"&date="+date.replace(/-/g,""))
  return parseTrainSearch(JSON.parse(response),keyword).filter(t=>t.code.split("/").includes(keyword))
}
export async function queryFullRoute(date:string, trainNo:string):Promise<Stop[]> {
  const {get}=createSession()
  validateDate(date)
  await get(BASE+"/otn/leftTicket/init")
  const response=await get(BASE+"/otn/queryTrainInfo/query?leftTicketDTO.train_no="+encodeURIComponent(trainNo)+"&leftTicketDTO.train_date="+encodeURIComponent(date)+"&rand_code=")
  return parseRoute(JSON.parse(response))
}

const WEBSITE = "https://www.12306.cn/index/"
const WEB_API = WEBSITE+"otn/"
let saleCache:{at:number;raw:any}|null=null
export async function queryStationSale(date:string,input:string):Promise<SaleRow[]> {
  const {postJson}=createSession()
  validateDate(date)
  const directory=await getStations(),place=resolvePlace(directory,input)
  let names:SaleRow[]
  if(place.codes.length===1)names=[{code:place.code,name:directory.find(x=>x.code===place.code)?.name??place.name}]
  else names=parseCityStations(await postJson(WEB_API+"index12306/queryScSname",{station_telecode:place.code},WEBSITE,"https://www.12306.cn"))
  if(!saleCache||Date.now()-saleCache.at>3600000) {
    const raw=await postJson(WEB_API+"index12306/queryAllCacheSaleTime",{},WEBSITE,"https://www.12306.cn")
    if(raw?.status!==true||!Array.isArray(raw.data))throw Error("12306 起售时间返回异常")
    saleCache={at:Date.now(),raw}
  }
  return parseSaleRows(saleCache.raw,names,date)
}
function validCode(code:string):string {
  const v=code.trim().toUpperCase()
  if(!/^[A-Z]?\d{1,5}$/.test(v))throw Error("请输入完整车次号，例如 G1234")
  return v
}
async function exactStation(input:string):Promise<Station> {
  const stations=await getStations(),name=input.trim().replace(/站$/,"").replace(/\s+/g,"")
  const found=stations.find(s=>s.code===name.toUpperCase()||s.name.replace(/\s+/g,"")===name)
  if(!found)throw Error("请输入具体乘车站，不是城市名称")
  return found
}
export async function queryGate(date:string,code:string,input:string):Promise<ServiceResult> {
  const {get,postJson}=createSession()
  validateDate(date)
  const station=await exactStation(input), train=validCode(code), ref=WEBSITE+"view/infos/ticket_check.html"
  await get(ref)
  checkChallenge(await postJson(WEB_API+"slide/checkSlide",{},ref,"https://www.12306.cn"))
  return parseGate(await postJson(WEB_API+"index12306/queryTicketCheck",{trainDate:date,station_train_code:train,from_station_telecode:station.code},ref,"https://www.12306.cn"))
}
export async function queryDelay(code:string,input:string,departure:boolean):Promise<ServiceResult> {
  const {get,postJson}=createSession()
  const station=await exactStation(input), train=validCode(code), ref=BASE+"/otn/zwdch/init"
  await get(ref)
  checkChallenge(await postJson(BASE+"/otn/slide/checkSlide",{},ref,BASE))
  return parseDelay(await postJson(BASE+"/otn/zwdch/query",{cxlx:departure?"1":"0",cz:station.name,cc:train,czEn:encodeURIComponent(station.name).replace(/%/g,"-"),randCode:""},ref,BASE))
}
export async function queryFallbackFare(train:Train,date:string):Promise<Seat[]> {
  const {get}=createSession()
  validateDate(date)
  if(!train.fromNo||!train.toNo||!train.seatTypes)throw Error("该车次未返回完整票价查询参数")
  await get(BASE+"/otn/leftTicket/init")
  const params={train_no:train.trainNo,from_station_no:train.fromNo,to_station_no:train.toNo,seat_types:train.seatTypes,train_date:date}
  const text=await get(BASE+"/otn/leftTicket/queryTicketPrice?"+Object.entries(params).map(([k,v])=>encodeURIComponent(k)+"="+encodeURIComponent(v)).join("&"))
  return mergeFallbackPrices(train,JSON.parse(text))
}
