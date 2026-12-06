// Preserve the wire clock and hourly series separately from the local sync time.
// A clock alignment is evidence about a timestamp, not proof of daily bucket semantics.
export type GbdWireHours={steps?:number[];calories?:number[]}
export type GbdClockEvidence={basis:"utc-candidate"|"local-candidate"|"ambiguous"|"unmatched";offsetMinutes:number;requestAt:number;receivedAt:number}
export const ACTIVITY_REFRESH_MS=5*60*1000
export const ACTIVITY_RETRY_MS=60*1000
export function inferGbdClock(at:string,requestAt:number,receivedAt:number):GbdClockEvidence{
  const m=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(at)
  const offsetMinutes=-new Date(receivedAt).getTimezoneOffset()
  let basis:GbdClockEvidence["basis"]="unmatched"
  if(m&&Number.isFinite(requestAt)&&Number.isFinite(receivedAt)&&requestAt<=receivedAt&&receivedAt-requestAt<=60000){
    const [,y,mo,d,h,mi]=m.map(Number)
    const utc=Date.UTC(y,mo-1,d,h,mi)
    const local=new Date(y,mo-1,d,h,mi).getTime()
    // Minute precision, time spent transferring, and a small clock skew.
    const near=(t:number)=>t>=requestAt-120000&&t<=receivedAt+60000
    const u=near(utc),l=near(local)
    basis=u&&l?"ambiguous":u?"utc-candidate":l?"local-candidate":"unmatched"
  }
  return {basis,offsetMinutes,requestAt,receivedAt}
}
export function validWireHours(v:unknown):v is GbdWireHours{
  if(!v||typeof v!=="object"||Array.isArray(v))return false
  const o=v as GbdWireHours
  return Object.keys(o).every(k=>k==="steps"||k==="calories")&&[o.steps,o.calories].every(a=>a===undefined||Array.isArray(a)&&a.length<=32767&&a.every(n=>Number.isInteger(n)&&n>=0&&n<=65535))
}
export function validClockEvidence(v:unknown):v is GbdClockEvidence{
  if(!v||typeof v!=="object")return false
  const o=v as GbdClockEvidence
  return ["utc-candidate","local-candidate","ambiguous","unmatched"].includes(o.basis)&&Number.isInteger(o.offsetMinutes)&&Math.abs(o.offsetMinutes)<=1440&&Number.isFinite(o.requestAt)&&Number.isFinite(o.receivedAt)&&o.requestAt<=o.receivedAt
}
export type ActivityAttempt={generation:number;at:number}
export function shouldAutoReadActivity(now:number,generation:number,latest:{at:string;syncedAt:number}|null,today:string,attempt:ActivityAttempt|undefined){
  const age=(at:number)=>now>=at?now-at:Infinity
  if(attempt&&attempt.generation===generation&&age(attempt.at)<ACTIVITY_RETRY_MS)return false
  // A different GATT generation should not inherit a previous failed attempt.
  // A current-day snapshot already fetched recently remains usable even on reconnect.
  if(latest&&formatGbdSyncTime(latest.syncedAt).slice(0,10)===today&&age(latest.syncedAt)<ACTIVITY_REFRESH_MS)return false
  return true
}
export function formatGbdSyncTime(ms:number){
  const d=new Date(ms),pad=(n:number)=>String(n).padStart(2,"0")
  return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate())+" "+pad(d.getHours())+":"+pad(d.getMinutes())
}
