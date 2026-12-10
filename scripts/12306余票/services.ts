import type { Train } from "./api"
import { saleTime, type Seat } from "./details"

export type SaleRow = { name: string; code: string; time?: string }
export type ServiceResult = { status: "reported" | "unavailable"; text: string }
export function parseSaleRows(raw: any, names: SaleRow[], date: string): SaleRow[] {
  if(raw?.status!==true||!Array.isArray(raw.data))throw Error("12306 起售时间返回异常")
  const day=date.replace(/-/g,""), times=new Map<string,Set<string>>()
  for(const s of raw.data) {
    if(typeof s?.station_telecode!=="string"||typeof s.start_date!=="string"||typeof s.stop_date!=="string"||s.start_date>day||s.stop_date<=day)continue
    const time=saleTime(s.sale_time)
    if(!time)continue
    const values=times.get(s.station_telecode)??new Set<string>();values.add(time);times.set(s.station_telecode,values)
  }
  return names.map(s=>{const values=times.get(s.code);return {...s,time:values?.size===1?[...values][0]:undefined}})
}
export function parseCityStations(raw:any):SaleRow[] {
  if(raw?.status!==true||!Array.isArray(raw.data))throw Error("12306 同城车站返回异常")
  const rows:SaleRow[]=[]
  for(const x of raw.data) {
    if(typeof x!=="string")continue
    const [code,...parts]=x.split(",");const name=parts.join(",").trim()
    if(/^[A-Z]{3}$/.test(code)&&name&&!rows.some(r=>r.code===code))rows.push({code,name})
  }
  return rows
}
export function checkChallenge(raw:any):void {
  if(raw?.status!==true||!raw.data||raw.data.ifOpenNewXXCXSlide!=="N")
    throw Error("12306 要求官方验证或验证状态不可确认，请在官网完成查询")
}
export function parseGate(raw:any):ServiceResult {
  if(raw?.status!==true||!raw.data||typeof raw.data!=="object")throw Error("12306 检票口返回异常")
  const p=raw.data
  if(p.result==="Y"&&typeof p.trainPlatform==="string"&&p.trainPlatform.trim())return {status:"reported",text:p.trainPlatform.trim()}
  if(p.result==="Y"||p.result==="N")return {status:"unavailable",text:typeof p.msg==="string"&&p.msg.trim()?p.msg:"暂无检票口信息"}
  throw Error("12306 检票口状态无法确认")
}
export function parseDelay(raw:any):ServiceResult {
  if(raw?.status!==true||typeof raw.data?.flag!=="boolean")throw Error("12306 正晚点返回异常")
  const p=raw.data
  if(p.flag&&typeof p.data==="string"&&p.data.trim())return {status:"reported",text:p.data.trim()}
  if(!p.flag)return {status:"unavailable",text:typeof p.message==="string"&&p.message.trim()?p.message:"暂无正晚点信息"}
  throw Error("12306 正晚点信息无法确认")
}
const priceKeys:Record<string,string[]>={"商务座":["A9"],"特等座":["AP"],"一等座":["AM"],"二等座":["AO"],"高级软卧":["A6"],"软卧":["A4"],"硬卧":["A3"],"软座":["A2"],"硬座":["A1"],"无座":["WZ"],"优选一等座":["AD"],"二等包座":["AS"],"一等卧":["AI"],"二等卧":["AJ"],"动卧":["AF"],"高级动卧":["AA"]}
export function mergeFallbackPrices(train:Train,raw:any):Seat[] {
  if(raw?.status!==true||!raw.data||typeof raw.data!=="object"||Array.isArray(raw.data))throw Error("12306 备用票价返回异常")
  if(raw.data.train_no&&raw.data.train_no!==train.trainNo)throw Error("12306 备用票价车次不匹配")
  return train.seats.map(s=>{
    if(s.price!==undefined)return s
    for(const key of priceKeys[s.name]??[]) {
      const v=raw.data[key]
      // Only accept explicitly yuan-denominated price, not opaque or raw integer fields.
      if(typeof v!=="string"||!/^¥\s*\d+(?:\.\d{1,2})?$/.test(v.trim()))continue
      const price=Number(v.trim().slice(1).trim())
      if(price>0)return {...s,price}
    }
    return s
  })
}
export type TransferSuggestion={code:string;name:string}
export function transferSuggestions(raw:unknown):TransferSuggestion[] {
  if(!Array.isArray(raw))return []
  const out:TransferSuggestion[]=[], seen=new Set<string>()
  for(const value of raw) {
    if(typeof value!=="string")continue
    const m=/^([A-Z]{3})#(.+)$/.exec(value.trim())
    if(!m||!m[2].trim()||seen.has(m[1]))continue
    seen.add(m[1]);out.push({code:m[1],name:m[2].trim()})
  }
  return out
}
