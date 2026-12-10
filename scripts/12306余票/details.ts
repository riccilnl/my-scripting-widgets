import type { Train, Stop } from "./api"
import type { Station } from "./interline"
export type Seat = { name: string; count: string; price?: number; discount?: number }
export const seatFields: [string,number,string][] = [
  ["商务座",32,"swz"],["特等座",25,"tz"],["一等座",31,"zy"],["二等座",30,"ze"],
  ["高级软卧",21,"gr"],["软卧",23,"rw"],["硬卧",28,"yw"],["软座",24,"rz"],["硬座",29,"yz"],["无座",26,"wz"],["其他",22,"qt"]
]
const codes: Record<string,[string,string]> = {
  "9":["商务座","swz"],P:["特等座","tz"],M:["一等座","zy"],D:["优选一等座","zy"],O:["二等座","ze"],S:["二等包座","ze"],
  "6":["高级软卧","gr"],A:["高级动卧","gr"],"4":["软卧","rw"],I:["一等卧","rw"],F:["动卧","rw"],
  "3":["硬卧","yw"],J:["二等卧","yw"],"2":["软座","rz"],"1":["硬座","yz"],W:["无座","wz"],H:["其他","qt"]
}
export function decodeSeats(values: Record<string,unknown>, encoded: unknown, discount: unknown): Seat[] {
  const discounts = new Map<string,number>(), fares: Seat[] = [], covered = new Set<string>()
  const ds = typeof discount === "string" ? discount : ""
  if (ds.length % 5 === 0) for (let i=0;i<ds.length;i+=5) {
    const s=ds.slice(i,i+5)
    if (/^\d{4}$/.test(s.slice(1))) { const n=Number(s.slice(1)); if(n>0&&n<=100) discounts.set(s[0],n/10) }
  }
  const p = typeof encoded === "string" ? encoded : ""
  if(p.length%10===0) for(let i=0;i<p.length;i+=10) {
    const s=p.slice(i,i+10)
    if(!/^\d{9}$/.test(s.slice(1))) continue
    const code=Number(s.slice(6))>=3000?"W":s[0], kind=codes[code]
    if(!kind) continue
    const [name,key]=kind, count=String(values[key]??"--").trim(), price=Number(s.slice(1,6))/10
    if(!count||count==="--"||price<=0) continue
    covered.add(key)
    if(!fares.some(x=>x.name===name&&x.price===price)) fares.push({name,count,price,discount:discounts.get(code)})
  }
  for(const [name,,key] of seatFields) {
    const count=String(values[key]??"--").trim()
    if(!covered.has(key)&&count&&count!=="--") fares.push({name,count})
  }
  return fares
}
export function trainFeatures(raw: unknown): string[] {
  if(typeof raw!=="string") return []
  const f=raw.split("#"), out:string[]=[]
  if(f[0]==="5")out.push("智能动车组")
  if(f[1]==="1")out.push("复兴号")
  if(f[2]?.startsWith("Q"))out.push("静音车厢")
  return out
}
export function saleTime(raw: unknown): string|undefined {
  const value=String(raw??"")
  const s=/^\d{12}$/.test(value)?value.slice(8):value
  return /^\d{4}$/.test(s)&&Number(s.slice(0,2))<24&&Number(s.slice(2))<60?s.slice(0,2)+":"+s.slice(2):undefined
}
export function saleDateTime(raw:unknown):string|undefined {
  const value=String(raw??""), time=saleTime(value)
  if(!time)return undefined
  if(!/^\d{12}$/.test(value))return time
  const date=value.slice(0,4)+"-"+value.slice(4,6)+"-"+value.slice(6,8)
  const t=Date.parse(date+"T12:00:00Z")
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==date)return undefined
  return date+" "+time
}
export function minimumFare(train: Train): number|undefined {
  const prices=train.seats.filter(s=>s.price!==undefined&&s.name!=="无座"&&(s.count==="有"||/^\d+$/.test(s.count)&&Number(s.count)>0)).map(s=>s.price!)
  return train.canBuy===false||!prices.length?undefined:Math.min(...prices)
}
export function stationMatches(stations: Station[], input:string): Station[] {
  const q=input.trim().toLowerCase().replace(/\s+/g,"")
  if(!q)return []
  const score=(s:Station)=>{
    const n=s.name.replace(/\s+/g,""), c=s.city, p=s.pinyin??"", a=s.short??""
    if(n===q||s.code.toLowerCase()===q)return 0
    if(c===q)return 1
    if(n.startsWith(q)||p.startsWith(q)||a.startsWith(q))return 2
    if(c.startsWith(q)||n.includes(q)||p.includes(q))return 3
    return 99
  }
  return stations.map(s=>({s,r:score(s)})).filter(x=>x.r<99).sort((a,b)=>a.r-b.r||a.s.name.localeCompare(b.s.name,"zh")).map(x=>x.s)
}
export type TrainMatch={no:string;code:string;from:string;to:string}
export function parseTrainSearch(raw:any,keyword:string):TrainMatch[] {
  if(!raw||raw.status===false||!Array.isArray(raw.data))throw Error("12306 车次搜索返回异常")
  const out:TrainMatch[]=[], seen=new Set<string>()
  for(const row of raw.data) {
    if(typeof row?.train_no!=="string"||!row.train_no||typeof row.station_train_code!=="string")continue
    const code=row.station_train_code.toUpperCase()
    if(!code.split("/").includes(keyword.toUpperCase())&&!code.startsWith(keyword.toUpperCase()))continue
    if(seen.has(row.train_no))continue
    seen.add(row.train_no);out.push({no:row.train_no,code,from:String(row.from_station??""),to:String(row.to_station??"")})
  }
  return out
}
export function parseRoute(raw:any):Stop[] {
  const rows=raw?.data?.data
  if(raw?.status===false||!Array.isArray(rows))throw Error("12306 时刻表返回异常")
  return rows.filter((s:any)=>typeof s?.station_name==="string"&&s.station_name).map((s:any)=>({
    station:s.station_name,arrive:String(s.arrive_time??"--"),depart:String(s.start_time??"--"),stay:String(s.stopover_time??"--"),
    day:String(s.arrive_day_str??""),dayOffset:/^\d+$/.test(String(s.arrive_day_diff??""))?Number(s.arrive_day_diff):undefined,
    stationNo:String(s.station_no??""),running:String(s.running_time??"")
  }))
}

export function cityMatches(stations:Station[],input:string):string[] {
  const q=input.trim().toLowerCase().replace(/\s+/g,"")
  if(!q||q.endsWith("站"))return []
  const hits=stationMatches(stations,input), names=new Set<string>()
  for(const s of hits) {
    const city=s.city.trim()
    if(city&&s.name.replace(/\s+/g,"")===city.replace(/\s+/g,"")&&stations.some(t=>t.city===city&&t.code!==s.code))names.add(city)
  }
  return [...names].slice(0,5)
}
