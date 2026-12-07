// Shared GBD-200 protocol initialization; foreground retains its existing enrollment flow.
export interface Gbd200InitPort {
  requestFeature(request: number[], label: string, timeoutMs?: number): Promise<number[]>
  write2D(bytes: number[], label: string, awaitWrite?: boolean): Promise<void>
  sendFeatureRequest(request: number[], label: string, timeoutMs?: number): Promise<void>
  waitForResponse(label: string, match: (bytes: number[]) => boolean, timeoutMs: number, since?: number): Promise<number[]>
}

const FEATURE = {
  CURRENT_TIME: 0x09,
  ALERT_LEVEL: 0x0a,
  BLE_FEATURES: 0x10,
  SETTING_FOR_BLE: 0x11,
  SETTING_FOR_BASIC: 0x13,
  SETTING_FOR_ALM: 0x15,
  SETTING_FOR_ALM2: 0x16,
  TIMER: 0x18,
  INTERVAL_TIMER_CONFIG: 0x2a,
  INTERVAL_TIMER_NAME: 0x44,
  DST_WATCH_STATE: 0x1d,
  DST_SETTING: 0x1e,
  WORLD_CITIES: 0x1f,
  VERSION_INFORMATION: 0x20,
  APP_INFORMATION: 0x22,
  WATCH_NAME: 0x23,
  GPS_LOCATION: 0x24,
  MODULE_ID: 0x26,
  WATCH_CONDITION: 0x28,
  FEATURE_2F: 0x2f,
  CURRENT_TIME_MANAGER: 0x39,
  CONNECTION_PARAMETER_MANAGER: 0x3a,
  ADVERTISE_PARAMETER_MANAGER: 0x3b,
  BLE_PARAM: 0x3d,
  SETTING_FOR_TARGET_VALUE: 0x43,
  SETTING_FOR_USER_PROFILE: 0x45,
  SERVICE_DISCOVERY_MANAGER: 0x47,
} as const

export function currentTimePacket(): number[] {
  const d = new Date()
  const year = d.getFullYear()
  // Current Gadgetbridge module-3506 implementation: Sunday=0, Monday=1 ... Saturday=6.
  const dow = d.getDay()
  return [
    FEATURE.CURRENT_TIME,
    year & 0xff, (year >> 8) & 0xff,
    d.getMonth() + 1,
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    dow,
    0x00, // module 3506 capture / Gadgetbridge: fractions256 = 0
    0x01,
  ]
}

function doubleBigEndian(value: number): number[] {
  const buffer = new ArrayBuffer(8)
  new DataView(buffer).setFloat64(0, value, false)
  return Array.from(new Uint8Array(buffer))
}

function makeGbd200GpsChunk0(lat = 0, lon = 0): number[] {
  return [FEATURE.GPS_LOCATION, 0x00, 0x01, ...doubleBigEndian(lat), ...doubleBigEndian(lon), 0x04]
}

function makeGbd200GpsChunk1(alt = 0): number[] {
  return [FEATURE.GPS_LOCATION, 0x01, 0x01, ...doubleBigEndian(alt), 0,0,0,0,0,0,0,0,0]
}

function gbd200WatchNamePacket(): number[] {
  const name = "CASIO GBD-200\0\0\0\0\0\0"
  return [FEATURE.WATCH_NAME, ...Array.from(name).map(ch => ch.charCodeAt(0) & 0xff)]
}

function isValidGbd200AppInfo(data: number[]): boolean {
  return data.length >= 12 && data[0] === FEATURE.APP_INFORMATION && data[11] === 0x02
}

function isLegacyGbd200AppInfo(data: number[]): boolean {
  if (data.length < 12 || data[0] !== FEATURE.APP_INFORMATION) return false
  for (let i = 0; i < 10; i++) if (data[i + 1] !== i) return false
  return true
}

// The registered-device handshake is shared by foreground and background.
// Each phase begins with one feature request; follow-up writes are derived only
// from the fresh response and (where necessary) the immediately preceding read.
type EnrolledStep = {request:number[]; label:string}
export const GBD_ENROLLED_STEPS:readonly EnrolledStep[] = [
  {request:[0x22],label:"APP_INFO"},
  {request:[0x10],label:"BLE Features"},
  {request:[0x26],label:"Module ID"},
  {request:[0x28],label:"Watch Condition #1"},
  {request:[0x20],label:"Version #1"},
  {request:[0x28],label:"Watch Condition #2"},
  {request:[0x20],label:"Version #2"},
  {request:[0x28],label:"Watch Condition #3"},
  {request:[0x1d],label:"DST Watch State"},
  {request:[0x1e,0],label:"DST Setting 0"},
  {request:[0x1e,1],label:"DST Setting 1"},
  {request:[0x1f,0],label:"World City 0"},
  {request:[0x1f,1],label:"World City 1"},
  {request:[0x2f],label:"Feature 0x2F"},
  {request:[0x45],label:"User Profile"},
  // 47 confirmation is a separate phase, before these post-confirm requests.
  {request:[0x13],label:"post Basic"},
  {request:[0x20],label:"post Version"},
  // 47 01 already confirms initialization. Basic + Version are positive
  // post-confirmation liveness checks. The reference probe treats its extra
  // Watch Condition reads as optional; do not let a redundant 0x28 timeout
  // tear down an initialized link. Earlier three 0x28 reads remain required.
]
export const GBD_CONFIRM_AFTER = 14
export function normalizeGbdFrame(frame:number[]):number[]{
  return frame[0]===0xff&&frame[1]===0x81?frame.slice(2):frame
}
export function matchesGbdFrame(request:number[],frame:number[]):boolean{
  const b=normalizeGbdFrame(frame)
  return request.length>0&&b.length>=request.length&&request.every((v,i)=>b[i]===v)
}
export function enrolledGbdTransition(index:number,raw:number[],previous:number[]|null){
  const step=GBD_ENROLLED_STEPS[index]
  if(!step||!matchesGbdFrame(step.request,raw))throw Error("GBD-200 响应与当前请求不匹配")
  const frame=normalizeGbdFrame(raw)
  const minima:Record<number,number>={0x1d:9,0x1e:7,0x1f:2,0x2f:2,0x45:2}
  if(frame.length<(minima[frame[0]]??step.request.length)||frame.length>512)
    throw Error("GBD-200 响应长度异常")
  let writes:number[][]=[],saved:number[]|null=null
  switch(index){
    case 0:
      if(!isValidGbd200AppInfo(frame)&&!isLegacyGbd200AppInfo(frame))
        throw Error("APP_INFO 0x22 未识别；不覆盖绑定")
      break
    case 1:writes=[gbd200WatchNamePacket()];break
    case 8:writes=[frame];break
    case 9:case 11:saved=frame;break
    case 10:
      if(!previous||!matchesGbdFrame([0x1e,0],previous)||previous.length<7)throw Error("缺少 DST 0 回读")
      writes=[previous,frame,makeGbd200GpsChunk0(),makeGbd200GpsChunk1()];break
    case 12:
      if(!previous||!matchesGbdFrame([0x1f,0],previous)||previous.length<2)throw Error("缺少 World City 0 回读")
      writes=[previous,frame];break
    case 13:case 14:writes=[frame];break
  }
  return {writes,saved}
}
async function runEnrolledSteps(port:Gbd200InitPort,from:number,through:number){
  let saved:number[]|null=null
  for(let i=from;i<=through;i++){
    const step=GBD_ENROLLED_STEPS[i]
    const response=await port.requestFeature(step.request,"GBD-200 Init · "+step.label,6000)
    const result=enrolledGbdTransition(i,response,saved)
    for(const bytes of result.writes)await port.write2D(bytes,"GBD-200 Init · "+step.label+" echo")
    saved=result.saved
  }
}

export async function prepareGbd200Protocol(session: Gbd200InitPort, initialEnrollment: boolean): Promise<number> {
  if(!initialEnrollment){
    await runEnrolledSteps(session,0,GBD_CONFIRM_AFTER)
    const signalStart=Date.now()
    await session.write2D(currentTimePacket(),"GBD-200 Init · Current Time 0x09")
    return signalStart
  }
  if (initialEnrollment) {
    await session.requestFeature([FEATURE.BLE_FEATURES], "GBD-200 Pair · BLE Features 0x10", 6000)
  }
  const rawInfo = await session.requestFeature([FEATURE.APP_INFORMATION], "GBD-200 Init · APP_INFO 0x22", 6000)
  const appInfo = rawInfo[0] === 0xff && rawInfo[1] === 0x81 ? rawInfo.slice(2) : rawInfo
  if (!isValidGbd200AppInfo(appInfo) && !isLegacyGbd200AppInfo(appInfo)) {
    // Do not overwrite unknown or truncated pairing information.
    const explicitlyBlank = appInfo.length === 12 && appInfo[0] === FEATURE.APP_INFORMATION &&
      (appInfo.slice(1).every(b => b === 0) || appInfo.slice(1).every(b => b === 0xff))
    if (!initialEnrollment || !explicitlyBlank) throw new Error("APP_INFO 0x22 未识别，保留原登记信息；不会覆盖手表绑定")
    await session.write2D([
      FEATURE.APP_INFORMATION,
      0x00,0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x02,
    ], "GBD-200 Pair · bootstrap APP_INFO 0x22")
  }

  if (initialEnrollment) {
    // Official first-pair trace: BLE settings and advertising parameters are read and echoed.
    // Preserve all existing values, including connection intervals.
    for (const [feature, name] of [[FEATURE.SETTING_FOR_BLE, "BLE Settings 0x11"], [FEATURE.ADVERTISE_PARAMETER_MANAGER, "Advertising Params 0x3B"]] as const) {
      const reply = await session.requestFeature([feature], "GBD-200 Pair · " + name, 6000)
      const frame = reply[0] === 0xff && reply[1] === 0x81 ? reply.slice(2) : reply
      if (frame.length < 2 || frame[0] !== feature) throw new Error("GBD-200 Pair · " + name + " 响应不完整，拒绝写回")
      await session.write2D(frame, "GBD-200 Pair · echo " + name)
    }
    await session.requestFeature([FEATURE.CONNECTION_PARAMETER_MANAGER], "GBD-200 Pair · Connection Params 0x3A", 6000)
  } else {
    await session.requestFeature([FEATURE.BLE_FEATURES], "GBD-200 Init · BLE Features 0x10", 6000)
    await session.write2D(gbd200WatchNamePacket(), "GBD-200 Init · identity confirm 0x23")
  }
  await session.requestFeature([FEATURE.MODULE_ID], "GBD-200 Init · Module ID 0x26", 6000)
  await session.requestFeature([FEATURE.WATCH_CONDITION], "GBD-200 Init · Watch Condition #1", 6000)
  await session.requestFeature([FEATURE.VERSION_INFORMATION], "GBD-200 Init · Version #1", 6000)
  await session.requestFeature([FEATURE.WATCH_CONDITION], "GBD-200 Init · Watch Condition #2", 6000)
  await session.requestFeature([FEATURE.VERSION_INFORMATION], "GBD-200 Init · Version #2", 6000)
  await session.requestFeature([FEATURE.WATCH_CONDITION], "GBD-200 Init · Watch Condition #3", 6000)

  const dstWatch = await session.requestFeature([FEATURE.DST_WATCH_STATE], "GBD-200 Init · DST Watch State", 6000)
  await session.write2D([...dstWatch], "GBD-200 Init · echo DST Watch State")
  const dst0 = await session.requestFeature([FEATURE.DST_SETTING, 0x00], "GBD-200 Init · DST Setting 0", 6000)
  const dst1 = await session.requestFeature([FEATURE.DST_SETTING, 0x01], "GBD-200 Init · DST Setting 1", 6000)
  await session.write2D([...dst0], "GBD-200 Init · echo DST Setting 0")
  await session.write2D([...dst1], "GBD-200 Init · echo DST Setting 1")
  await session.write2D(makeGbd200GpsChunk0(), "GBD-200 Init · GPS chunk 0")
  await session.write2D(makeGbd200GpsChunk1(), "GBD-200 Init · GPS chunk 1")

  const city0 = await session.requestFeature([FEATURE.WORLD_CITIES, 0x00], "GBD-200 Init · World City 0", 6000)
  const city1 = await session.requestFeature([FEATURE.WORLD_CITIES, 0x01], "GBD-200 Init · World City 1", 6000)
  await session.write2D([...city0], "GBD-200 Init · echo World City 0")
  await session.write2D([...city1], "GBD-200 Init · echo World City 1")

  const feat2f = await session.requestFeature([FEATURE.FEATURE_2F], "GBD-200 Init · Feature 0x2F", 6000)
  await session.write2D([...feat2f], "GBD-200 Init · echo Feature 0x2F")
  const profile = await session.requestFeature([FEATURE.SETTING_FOR_USER_PROFILE], "GBD-200 Init · User Profile 0x45", 6000)
  await session.write2D([...profile], "GBD-200 Init · echo User Profile 0x45")

  const signalStart = Date.now()
  await session.write2D(currentTimePacket(), "GBD-200 Init · Current Time 0x09")
  return signalStart
}

export async function finishGbd200Protocol(session: Gbd200InitPort, initialEnrollment: boolean, signal: number[], signalStart: number, allowInteractivePairing = true): Promise<void> {
  signal = normalizeGbdFrame(signal)
  if (signal[0] !== FEATURE.SERVICE_DISCOVERY_MANAGER || (signal[1] !== 1 && signal[1] !== 2)) throw new Error("无效的 GBD-200 连接确认")
  if (signal[1] === 0x02) {
    if (!allowInteractivePairing) throw new Error("手表要求交互式绑定确认，请在前台连接；后台不重写绑定")
    // Captured official pairing sequence: WATCH_CONDITION request, then 47 01.
    // iOS handles link authentication. Never treat an unrelated 3D packet as a bond.
    await session.sendFeatureRequest([FEATURE.WATCH_CONDITION], "GBD-200 Pair · 47 02 / Watch Condition 0x28")
    await session.waitForResponse("GBD-200 Pair · 等待手表确认 47 01",
      bytes => matchesGbdFrame([FEATURE.SERVICE_DISCOVERY_MANAGER, 0x01], bytes), 20000, signalStart)
    await session.requestFeature([FEATURE.BLE_PARAM, 0x30], "GBD-200 Pair · BLE Param 3D 30", 6000)
  }

  if(!initialEnrollment&&signal[1]===1){
    await runEnrolledSteps(session,GBD_CONFIRM_AFTER+1,GBD_ENROLLED_STEPS.length-1)
    return
  }
  await session.requestFeature([FEATURE.SETTING_FOR_BASIC], "GBD-200 Init · post Basic", 6000)
  await session.requestFeature([FEATURE.VERSION_INFORMATION], "GBD-200 Init · post Version", 6000)
  if (initialEnrollment || signal[1] === 0x02) {
    await session.requestFeature([FEATURE.SETTING_FOR_USER_PROFILE], "GBD-200 Pair · post User Profile", 6000)
  } else {
    await session.requestFeature([FEATURE.WATCH_CONDITION], "GBD-200 Init · post Watch Condition", 6000)
  }
}

export async function initializeGbd200Protocol(session: Gbd200InitPort, initialEnrollment: boolean, allowInteractivePairing = true): Promise<void> {
  const signalStart = await prepareGbd200Protocol(session, initialEnrollment)
  const signal = await session.waitForResponse(
    "GBD-200 Init · 47 01/02",
    bytes => matchesGbdFrame([FEATURE.SERVICE_DISCOVERY_MANAGER, 0x01], bytes) || matchesGbdFrame([FEATURE.SERVICE_DISCOVERY_MANAGER, 0x02], bytes),
    20000,
    signalStart,
  )
  await finishGbd200Protocol(session, initialEnrollment, signal, signalStart, allowInteractivePairing)
}
