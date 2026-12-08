import {
  Button,
  DatePicker,
  HStack,
  Image,
  List,
  Navigation,
  NavigationLink,
  NavigationStack,
  Picker,
  ProgressView,
  Script,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  useEffect,
  useRef,
  useState,
  VStack,
} from "scripting"
import {decodeH5600,transferH5600,validateH5600History,mergeH5600History,type H5600History,type H5600Health,type H5600Port,type H5600Day} from "./h5600-lifelog"
import {DWH_SETTING_GROUPS,healthSettingGroup,decodeDwhSetting,patchDwhSetting,sameDwhSetting,type HealthSettingId,type SettingDraft} from "./h5600-settings"
import {initializeGbd200Protocol,currentTimePacket} from "./gbd200-init"
import {GBD_SERVICE,GBD_RX,taskId,parseTaskId,type WriteMode} from "./gbd200-background"
import {probeTaskId,parseProbeTaskId} from "./gbd200-probe"
import {GbdNativeLink,GbdPeripheralNotFound,gbdGattRecoveryDelay} from "./gbd200-native-link"
import {inferGbdClock,validWireHours,validClockEvidence,shouldAutoReadActivity,formatGbdSyncTime,ACTIVITY_RETRY_MS,type ActivityAttempt,type GbdWireHours,type GbdClockEvidence} from "./gbd200-activity"
import {stopNativeAndVerify,enableNativeAndVerify,acquireForegroundAfterPause,acquireNativeAfterRelease,canKeepNativeTask} from "./gbd200-ownership"

/**
 * CASIO WATCHES for Scripting 0.18.9
 *
 * Clean-session rebuild. v0.9.x is used only as a protocol reference; its connection loop,
 * global busy lock, duplicated session facts and re-entrant protocol queue are not inherited.
 *
 * Supported scope:
 * - GBD-200 / module 3506
 * - DW-H5600 / module 3516
 */

const APP_NAME = "CASIO WATCHES"
const APP_VERSION = "0.18.9"
const SHARED_STORAGE = { shared: true } as const
const REGISTRY_KEY = "casio.watches.registryV4"
const REGISTRY_V3_KEY = "casio.watches.registryV3"
const LEGACY_PREFIX = "casio.watches"

const CASIO = {
  WATCH_FEATURES_SERVICE: "26eb000d-b012-49a8-b1f8-394fb2032b0f",
  READ_REQUEST_2C: "26eb002c-b012-49a8-b1f8-394fb2032b0f",
  ALL_FEATURES_2D: "26eb002d-b012-49a8-b1f8-394fb2032b0f",
  DATA_REQUEST_SP_23: "26eb0023-b012-49a8-b1f8-394fb2032b0f",
  CONVOY_24: "26eb0024-b012-49a8-b1f8-394fb2032b0f",
  NOTIFICATION_30: "26eb0030-b012-49a8-b1f8-394fb2032b0f",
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

type WatchModule = "3506" | "3516"
type ProtocolDriverId = "gbd200" | "dwh5600"
type ProtocolKnowledge = "published" | "partial" | "unknown"
type FeatureImplementation = "implemented" | "notImplemented"
type RealWatchVerification = "passed" | "pending"
type WatchFeatureId =
  | "timeSync"
  | "timeFormat"
  | "autoLight"
  | "operationVibration"
  | "operationSound"
  | "wearSide"
  | "alarms"
  | "smartAlarm"
  | "stepsCalories"
  | "goals"
  | "userProfile"
  | "trainingLog"
  | "trainingSettings"
  | "worldTime"
  | "intervalTimer"
  | "phoneFinder"
  | "systemNotifications"
  | "appNotifications"
  | "heartRate"
  | "bloodOxygen"
  | "sleep"
  | "recovery"
  | "watchFace"
  | "phoneGps"
  | "wristSensor"
  | "powerSaving"
  | "lightDuration"
  | "hourlyChime"

type WatchFeatureFact = {
  id: WatchFeatureId
  label: string
  protocol: ProtocolKnowledge
  implementation: FeatureImplementation
  realWatch: RealWatchVerification
  evidence: string
  note?: string
}

type TargetWatch = {
  module: WatchModule
  family: string
  modelToken: string
  advertisedName: RegExp
  protocolDriver: ProtocolDriverId
  features: Readonly<Partial<Record<WatchFeatureId, WatchFeatureFact>>>
}

function featureFact(
  id: WatchFeatureId,
  label: string,
  protocol: ProtocolKnowledge,
  implementation: FeatureImplementation,
  evidence: string,
  note?: string,
): WatchFeatureFact {
  return { id, label, protocol, implementation, realWatch: "pending", evidence, note }
}

const MODULE_TARGETS: Record<WatchModule, TargetWatch> = {
  "3506": {
    module: "3506",
    family: "GBD-200",
    modelToken: "GBD-200",
    advertisedName: /^CASIO.*GBD-200/i,
    protocolDriver: "gbd200",
    features: {
      timeSync: featureFact("timeSync", "时间同步 / 自动对时", "published", "implemented", "Gadgetbridge module-3506 + CASIO"),
      timeFormat: featureFact("timeFormat", "12/24 小时制", "published", "implemented", "Gadgetbridge + CASIO"),
      autoLight: featureFact("autoLight", "Auto Light", "published", "implemented", "Gadgetbridge + CASIO"),
      operationVibration: featureFact("operationVibration", "操作振动", "published", "implemented", "Gadgetbridge + CASIO"),
      operationSound: featureFact("operationSound", "操作音", "published", "implemented", "Gadgetbridge + CASIO"),
      wearSide: featureFact("wearSide", "佩戴手", "published", "implemented", "Gadgetbridge + CASIO"),
      alarms: featureFact("alarms", "4 组普通闹钟", "published", "implemented", "Gadgetbridge module-3506"),
      stepsCalories: featureFact("stepsCalories", "步数 / 卡路里", "published", "implemented", "Gadgetbridge module-3506"),
      goals: featureFact("goals", "步数 / 距离 / 活动时间目标", "published", "implemented", "公开探测程序 TARGET_VAL 双阶段交换", "三项回读、两项仅发送；实机待验收"),
      userProfile: featureFact("userProfile", "用户资料", "published", "notImplemented", "Gadgetbridge + CASIO"),
      trainingLog: featureFact("trainingLog", "训练记录", "published", "implemented", "公开 GBD-200 CONVOY 探测程序；摘要与分圈，实机待验收"),
      trainingSettings: featureFact("trainingSettings", "训练设置", "partial", "notImplemented", "CASIO official"),
      worldTime: featureFact("worldTime", "世界时间", "published", "implemented", "复用既有 DST / WORLD_CITY 编码", "固定时区编辑，待实机验收"),
      intervalTimer: featureFact("intervalTimer", "间歇计时器", "published", "implemented", "原厂 HCI 抓包 0x44/0x2A；实机待验收"),
      phoneFinder: featureFact("phoneFinder", "查找手机", "published", "implemented", "GBD-200 HCI 0x0A；Scripting Speech", "脚本运行且连接时可用；实际响铃待验收"),
      systemNotifications: featureFact("systemNotifications", "iPhone 系统通知", "published", "implemented", "Apple ANCS + CASIO"),
      appNotifications: featureFact("appNotifications", "应用级消息推送", "published", "implemented", "Gadgetbridge"),
    },
  },
  "3516": {
    module: "3516",
    family: "DW-H5600",
    modelToken: "DW-H5600",
    advertisedName: /^CASIO.*DW-H5600/i,
    protocolDriver: "dwh5600",
    features: {
      timeSync: featureFact("timeSync", "时间同步 / 自动对时", "published", "implemented", "gshock_api StandardProtocol"),
      timeFormat: featureFact("timeFormat", "12/24 小时制", "published", "implemented", "GShockAPI 1.7.6 · DW-H5600 extended settings"),
      autoLight: featureFact("autoLight", "Auto Light", "published", "implemented", "GShockAPI 1.7.6 · DW-H5600 extended settings"),
      lightDuration: featureFact("lightDuration", "照明持续时间", "published", "implemented", "GShockAPI WatchInfo + gshock_api current settings codec"),
      operationVibration: featureFact("operationVibration", "操作振动", "published", "implemented", "GShockAPI 1.7.6 · byte 12 vibration bit"),
      operationSound: featureFact("operationSound", "操作音", "published", "implemented", "GShockAPI 1.7.6 · byte 12 sound bit"),
      powerSaving: featureFact("powerSaving", "省电模式", "published", "implemented", "GShockAPI 1.7.6 · extended settings"),
      hourlyChime: featureFact("hourlyChime", "整点报时", "published", "implemented", "GShockAPI 1.7.6 · DW-H5600 settings chime bit"),
      alarms: featureFact("alarms", "4 组普通闹钟", "published", "implemented", "GShockAPI 1.7.6 + SmartSync alarmCount=4"),
      smartAlarm: featureFact("smartAlarm", "智能闹钟", "published", "implemented", "GShockAPI WatchHealthCodecs 0x50", "读写及回读；实机待验收"),
      stepsCalories: featureFact("stepsCalories", "步数 / 消耗", "published", "implemented", "GShockAPI H5600 LifeLog 0x2E", "旧版步数距离快照仍保留；实机待验收"),
      trainingLog: featureFact("trainingLog", "活动 / 训练记录", "published", "notImplemented", "GShockAPI H5600WorkoutTransfer", "已取得上游实现；暂不发送已下载标记"),
      trainingSettings: featureFact("trainingSettings", "训练背景 / 身体指标", "published", "implemented", "GShockAPI WatchHealthCodecs 0x4F", "仅已确认编码的字段；实机待验收"),
      userProfile: featureFact("userProfile", "个人资料（公制）", "published", "implemented", "GShockAPI WatchHealthCodecs 0x45", "仅明确可识别的公制编码；实机待验收"),
      worldTime: featureFact("worldTime", "世界时间", "partial", "notImplemented", "CASIO official"),
      intervalTimer: featureFact("intervalTimer", "倒计时器", "published", "implemented", "GShockAPI 1.7.6 TimerIO · StandardProtocol size 7"),
      phoneFinder: featureFact("phoneFinder", "Phone Finder", "partial", "notImplemented", "CASIO official"),
      systemNotifications: featureFact("systemNotifications", "iPhone 系统通知", "published", "implemented", "Apple ANCS + CASIO"),
      appNotifications: featureFact("appNotifications", "应用级消息推送", "published", "implemented", "gshock_api · DW-H5600 real-watch tested"),
      heartRate: featureFact("heartRate", "心率 / 测量模式", "published", "implemented", "GShockAPI H5600HealthDecoder 0x52/0x65/0x63；WatchHealthCodecs 0x41", "公开抓包回放；实机待验收"),
      bloodOxygen: featureFact("bloodOxygen", "血氧", "published", "implemented", "GShockAPI H5600BodyDecoder 0x59", "时间按手表原始标签；实机待验收"),
      sleep: featureFact("sleep", "睡眠 / 睡眠计划", "published", "implemented", "GShockAPI H5600SleepDecoder 0x53/0x5A；WatchHealthCodecs 0x4F", "实机待验收"),
      recovery: featureFact("recovery", "Nightly Recharge / 恢复状态", "published", "implemented", "读取手表 0x5A 原始睡眠评分及恢复等级", "不在手机重算 Polar 算法；实机待验收"),
      watchFace: featureFact("watchFace", "Watch Face 自定义", "unknown", "notImplemented", "CASIO official"),
      phoneGps: featureFact("phoneGps", "手机 GPS 辅助", "unknown", "notImplemented", "CASIO official"),
      wristSensor: featureFact("wristSensor", "腕部传感器设置", "unknown", "notImplemented", "CASIO official"),
      goals: featureFact("goals", "每日步数目标", "published", "implemented", "GShockAPI WatchHealthCodecs 0x43 LE24", "100–200000 步；实机待验收"),
    },
  },
}

function normalizeUuid(uuid: string | null | undefined): string {
  return String(uuid ?? "").toLowerCase()
}

function byteHex(n: number): string {
  return (n & 0xff).toString(16).padStart(2, "0")
}

function bytesToHex(bytes: number[]): string {
  return bytes.map(byteHex).join(" ")
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function hasProperty(char: any, property: string): boolean {
  return Array.isArray(char?.properties) && char.properties.includes(property)
}

function advertName(p: any, adv: any): string {
  return String(adv?.localName ?? p?.name ?? "").trim()
}

function targetMatchesPeripheral(target: TargetWatch, p: any, adv?: any): boolean {
  const name = advertName(p, adv)
  return target.advertisedName.test(name) || name.toUpperCase().includes(target.modelToken.toUpperCase())
}

function samePeripheralId(p: any, id: string | null): boolean {
  return !!p && !!id && String(p.id ?? "").toUpperCase() === id.toUpperCase()
}

function featureImplemented(target: TargetWatch | null | undefined, id: WatchFeatureId): boolean {
  return target?.features[id]?.implementation === "implemented"
}

function anyFeatureImplemented(target: TargetWatch | null | undefined, ids: WatchFeatureId[]): boolean {
  return ids.some(id => featureImplemented(target, id))
}

function featureCoverageText(target: TargetWatch): string {
  const facts = Object.values(target.features).filter(Boolean) as WatchFeatureFact[]
  return facts.map(f => {
    const protocol = f.protocol === "published" ? "协议有公开依据" : f.protocol === "partial" ? "协议部分已知" : "协议未知"
    const implementation = f.implementation === "implemented" ? "脚本已实现" : "脚本未实现"
    return `• ${f.label} · ${protocol} · ${implementation}${f.note ? ` · ${f.note}` : ""}`
  }).join("\n")
}

function logLine(message: string) {
  const d = new Date()
  const stamp = d.toLocaleTimeString("zh-CN", { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0")
  console.log(`[${stamp}] ${message}`)
}

function logError(message: string, error?: any) {
  logLine(`ERROR ${message}${error == null ? "" : `: ${String(error)}`}`)
}

type RegistryWatch = {
  peripheralId: string | null
  name: string | null
  phoneNotifications: boolean
  gbd200Enrolled: boolean
  lastTimeSyncAt: number | null
  timezoneSignature: string | null
}

type WatchRegistryDataV3 = {
  version: 3
  activeModule: WatchModule | null
  watches: Partial<Record<WatchModule, RegistryWatch>>
}

type WatchRegistryData = {
  version: 4
  watches: Partial<Record<WatchModule, RegistryWatch>>
}

const EMPTY_WATCH = (): RegistryWatch => ({
  peripheralId: null,
  name: null,
  phoneNotifications: false,
  gbd200Enrolled: false,
  lastTimeSyncAt: null,
  timezoneSignature: null,
})

function normalizeRegistryWatches(value: unknown): Partial<Record<WatchModule, RegistryWatch>> {
  const watches: Partial<Record<WatchModule, RegistryWatch>> = {}
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    logLine("Registry: 设备登记结构异常")
    return watches
  }
  for (const module of ["3506", "3516"] as const) {
    const entry = (value as Record<string, unknown>)[module]
    if (entry == null) continue
    if (typeof entry !== "object" || Array.isArray(entry)) {
      logLine("Registry: 忽略无效的型号登记 " + module)
      continue
    }
    const raw = entry as Record<string, unknown>
    const id = typeof raw.peripheralId === "string" ? raw.peripheralId.trim() : ""
    const name = typeof raw.name === "string" ? raw.name : null
    const last = raw.lastTimeSyncAt
    watches[module] = {
      peripheralId: id || null,
      name,
      phoneNotifications: raw.phoneNotifications === true,
      gbd200Enrolled: raw.gbd200Enrolled === true,
      lastTimeSyncAt: typeof last === "number" && Number.isFinite(last) && last >= 0 ? last : null,
      timezoneSignature: typeof raw.timezoneSignature === "string" ? raw.timezoneSignature : null,
    }
  }
  return watches
}

class WatchRegistry {
  private data: WatchRegistryData

  constructor() {
    this.data = this.loadAndMigrate()
  }

  snapshot(): WatchRegistryData {
    return JSON.parse(JSON.stringify(this.data)) as WatchRegistryData
  }

  getWatch(module: WatchModule): RegistryWatch {
    return { ...EMPTY_WATCH(), ...(this.data.watches[module] ?? {}) }
  }

  registeredModules(): WatchModule[] {
    return (["3506", "3516"] as const).filter(module => Boolean(this.getWatch(module).peripheralId))
  }

  isRegistered(module: WatchModule): boolean {
    return Boolean(this.getWatch(module).peripheralId)
  }

  private persist(next: WatchRegistryData) {
    let ok = false
    try { ok = Storage.set(REGISTRY_KEY, next, SHARED_STORAGE) } catch (_) { ok = false }
    if (!ok) throw new Error("保存 Watch Registry 失败")
    this.data = next
  }

  patchWatch(module: WatchModule, patch: Partial<RegistryWatch>) {
    const current = this.getWatch(module)
    this.persist({
      version: 4,
      watches: { ...this.data.watches, [module]: { ...current, ...patch } },
    })
  }

  bind(module: WatchModule, peripheralId: string, name: string | null) {
    const id = peripheralId.trim()
    if (!id) throw new Error("Peripheral UUID 为空，拒绝登记")
    const existing = this.getWatch(module).peripheralId
    if (existing && existing.toUpperCase() !== id.toUpperCase()) throw new Error("已登记设备身份不一致，拒绝覆盖")
    this.patchWatch(module, { peripheralId: id, name })
  }

  remove(module: WatchModule) {
    const watches = { ...this.data.watches }
    delete watches[module]
    this.persist({ version: 4, watches })
    this.clearLegacyModule(module)
  }

  private loadAndMigrate(): WatchRegistryData {
    try {
      const existing = Storage.get<WatchRegistryData>(REGISTRY_KEY, SHARED_STORAGE)
      // Do not fall back to stale V3 data for an existing V4 registry.
      if (existing?.version === 4) return { version: 4, watches: normalizeRegistryWatches(existing.watches) }
    } catch (_) {}

    try {
      const v3 = Storage.get<WatchRegistryDataV3>(REGISTRY_V3_KEY, SHARED_STORAGE)
      if (v3?.version === 3) {
        const migrated: WatchRegistryData = { version: 4, watches: normalizeRegistryWatches(v3.watches) }
        const ok = Storage.set(REGISTRY_KEY, migrated, SHARED_STORAGE)
        if (!ok) throw new Error("Storage.set returned false")
        return migrated
      }
    } catch (e) {
      logError("Registry v3 → v4 迁移失败", e)
    }

    const watches: Partial<Record<WatchModule, RegistryWatch>> = {}
    for (const module of ["3506", "3516"] as const) {
      const base = EMPTY_WATCH()
      let peripheralId = ""
      let name: string | null = null
      try { peripheralId = String(Storage.get<string>(`${LEGACY_PREFIX}.peripheralId.${module}`, SHARED_STORAGE) ?? "").trim() } catch (_) {}
      try {
        const meta = Storage.get<any>(`${LEGACY_PREFIX}.knownPeripheral.${module}`, SHARED_STORAGE)
        if (!peripheralId) peripheralId = String(meta?.id ?? "").trim()
        name = typeof meta?.name === "string" ? meta.name : null
      } catch (_) {}
      let phoneNotifications = false
      try { phoneNotifications = Storage.get<boolean>(`${LEGACY_PREFIX}.phoneNotificationsANCS.${module}`, SHARED_STORAGE) === true } catch (_) {}
      let gbd200Enrolled = false
      if (module === "3506") {
        try { gbd200Enrolled = Storage.get<boolean>(`${LEGACY_PREFIX}.gadgetbridgeRegisteredV1.${module}`, SHARED_STORAGE) === true } catch (_) {}
        if (!gbd200Enrolled) {
          try { gbd200Enrolled = Storage.get<boolean>(`${LEGACY_PREFIX}.protocolEnrollmentV1.${module}`, SHARED_STORAGE) === true } catch (_) {}
        }
      }
      let lastTimeSyncAt: number | null = null
      let timezoneSignature: string | null = null
      try {
        const old = Storage.get<any>(`${LEGACY_PREFIX}.autoTime.${module}`, SHARED_STORAGE)
        if (typeof old?.lastSuccessfulAt === "number") lastTimeSyncAt = old.lastSuccessfulAt
        if (typeof old?.timezoneSignature === "string") timezoneSignature = old.timezoneSignature
      } catch (_) {}
      if (peripheralId || phoneNotifications || gbd200Enrolled || lastTimeSyncAt != null) {
        watches[module] = { ...base, peripheralId: peripheralId || null, name, phoneNotifications, gbd200Enrolled, lastTimeSyncAt, timezoneSignature }
      }
    }

    const migrated: WatchRegistryData = { version: 4, watches }
    try {
      const ok = Storage.set(REGISTRY_KEY, migrated, SHARED_STORAGE)
      if (!ok) throw new Error("Storage.set returned false")
    } catch (e) {
      logError("Registry v4 初始迁移保存失败", e)
    }
    return migrated
  }

  private clearLegacyModule(module: WatchModule) {
    const keys = [
      `${LEGACY_PREFIX}.knownPeripheral.${module}`,
      `${LEGACY_PREFIX}.peripheralId.${module}`,
      `${LEGACY_PREFIX}.watchRegisteredV2.${module}`,
      `${LEGACY_PREFIX}.protocolEnrollmentV1.${module}`,
      `${LEGACY_PREFIX}.gadgetbridgeRegisteredV1.${module}`,
      `${LEGACY_PREFIX}.phoneNotificationsANCS.${module}`,
      `${LEGACY_PREFIX}.autoTime.${module}`,
    ]
    for (const key of keys) {
      try { Storage.remove(key, SHARED_STORAGE) } catch (_) {}
    }
    try { Storage.remove(`casio.knownPeripheral.${module}`) } catch (_) {}
    try { Storage.remove(`casio.peripheralId.${module}`) } catch (_) {}
  }
}
const registry = new WatchRegistry()

type SessionPhase =
  | "IDLE"
  | "WAITING_FOR_SCAN"
  | "STALE_BINDING"
  | "CONNECTING"
  | "DISCOVERING"
  | "IDENTIFYING"
  | "INITIALIZING"
  | "READY"
  | "FAILED"

type SessionIdentity = {
  watchName: string
  versionHex: string
  moduleHex: string
}

type SessionView = {
  revision: number
  module: WatchModule | null
  phase: SessionPhase
  status: string
  connected: boolean
  transportReady: boolean
  protocolReady: boolean
  deviceName: string
  peripheralId: string | null
  rssi: number | null
  ancsAuthorized: boolean | null
  stalePeripheralId: string | null
  identity: SessionIdentity
}

type PendingFeatureRequest = {
  request: number[]
  label: string
  resolve: (bytes: number[]) => void
  reject: (error: any) => void
  timer: any
}

type ResponseWaiter = {
  label: string
  match: (bytes: number[]) => boolean
  resolve: (bytes: number[]) => void
  reject: (error: any) => void
  timer: any
}

type ProtocolInitResult = { protocolReady: boolean; status: string }
type WatchNotificationInput = { app: string; title: string; text: string }
type WatchNotificationResult = { id: number | null }

type WatchProtocolDriver = {
  id: ProtocolDriverId
  initialize: (session: WatchSessionController, target: TargetWatch) => Promise<ProtocolInitResult>
  syncTime?: (session: WatchSessionController, reason: string) => Promise<void>
  sendNotification?: (session: WatchSessionController, input: WatchNotificationInput) => Promise<WatchNotificationResult>
  deleteNotification?: (session: WatchSessionController, id: number) => Promise<void>
}

function normalizeFeatureResponse(response: number[]): number[] {
  return response.length >= 2 && response[0] === 0xff && response[1] === 0x81 ? response.slice(2) : response
}
function featureRequestMatches(request: number[], response: number[]): boolean {
  const bytes = normalizeFeatureResponse(response)
  if (!request.length || bytes.length < request.length) return false
  return request.every((value,i) => (value & 0xff) === (bytes[i] & 0xff))
}

class ProtocolExecutor {
  private tail: Promise<void> = Promise.resolve()
  private epoch = 0

  reset(error = new Error("protocol executor reset")) {
    this.epoch += 1
    // Existing operations are rejected through transport waiters; new operations use the new epoch.
    logLine(`ProtocolExecutor reset · ${String(error)}`)
  }

  drain(): Promise<void> { return this.tail }

  run<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const epoch = this.epoch
    const launch = async () => {
      if (epoch !== this.epoch) throw new Error(`Protocol operation cancelled before start: ${name}`)
      logLine(`PROTOCOL START · ${name}`)
      try {
        const value = await operation()
        if (epoch !== this.epoch) throw new Error(`Protocol operation cancelled: ${name}`)
        return value
      } finally {
        logLine(`PROTOCOL END · ${name}`)
      }
    }
    const run = this.tail.then(launch, launch)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }
}

// Discovery owns the central scanner until its native cleanup has finished.
let discoveryIdle: Promise<void> = Promise.resolve()

class BleDeadlineError extends Error {
  constructor(label: string, ms: number) {
    super(label + "超时（" + Math.round(ms / 1000) + " 秒）")
    this.name = "BleDeadlineError"
  }
}
async function bleDeadline<T>(operation: Promise<T>, label: string, ms: number): Promise<T> {
  let timer: any
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BleDeadlineError(label, ms)), ms)
    })])
  } finally { if (timer != null) clearTimeout(timer) }
}
// Persist only the exact peripheral this script attempted to connect to.
// A journal entry is evidence of our previous attempt, not proof of a live link.
const LINK_JOURNAL_KEY = "casio.watches.linkJournalV1"
const LINK_OUTCOME_PREFIX = "casio.watches.lastConnection."
const LINK_RUN_ID = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
let linkAttemptSequence = 0
type LinkJournalEntry = { id: string; run: string; attempt: string; phase: "connecting" | "connected" | "retained"; at: number }
function linkJournalKey(id: string): string { return id.trim().toUpperCase() }
function readLinkJournal(): Record<string, LinkJournalEntry> {
  const result: Record<string, LinkJournalEntry> = Object.create(null)
  try {
    const saved = Storage.get<Record<string, unknown>>(LINK_JOURNAL_KEY, SHARED_STORAGE)
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return result
    for (const value of Object.values(saved)) {
      if (!value || typeof value !== "object") continue
      const entry = value as Partial<LinkJournalEntry>
      if (typeof entry.id !== "string" || !entry.id.trim() || typeof entry.run !== "string" ||
          typeof entry.attempt !== "string" || typeof entry.at !== "number" || !Number.isFinite(entry.at) ||
          (entry.phase !== "connecting" && entry.phase !== "connected" && entry.phase !== "retained")) continue
      result[linkJournalKey(entry.id)] = entry as LinkJournalEntry
    }
  } catch (e) { logError("读取连接恢复记录", e) }
  return result
}
function saveLinkJournal(entries: Record<string, LinkJournalEntry>) {
  try {
    if (!Storage.set(LINK_JOURNAL_KEY, entries, SHARED_STORAGE)) throw new Error("保存失败")
  } catch (e) { logError("保存连接恢复记录", e) }
}
function findLinkJournal(p: any): LinkJournalEntry | null {
  const id = typeof p?.id === "string" ? p.id : ""
  return id ? readLinkJournal()[linkJournalKey(id)] ?? null : null
}
function beginLinkJournal(p: any): LinkJournalEntry {
  const id = String(p.id ?? "").trim()
  if (!id) throw new Error("连接设备 UUID 为空")
  const entry: LinkJournalEntry = {
    id, run: LINK_RUN_ID, attempt: LINK_RUN_ID + "-" + String(++linkAttemptSequence),
    phase: "connecting", at: Date.now(),
  }
  const entries = readLinkJournal()
  entries[linkJournalKey(id)] = entry
  saveLinkJournal(entries)
  return entry
}
function updateLinkJournal(entry: LinkJournalEntry, phase: "connected" | "retained" | "released") {
  const entries = readLinkJournal()
  const key = linkJournalKey(entry.id)
  if (entries[key]?.attempt !== entry.attempt) return
  if (phase === "released") delete entries[key]
  else entries[key] = { ...entry, phase, at: Date.now() }
  saveLinkJournal(entries)
}

type LastConnectionOutcome = { phase: "READY" | "FAILED"; status: string; at: number }
function saveConnectionOutcome(module: WatchModule, phase: "READY" | "FAILED", status: string) {
  try { Storage.set(LINK_OUTCOME_PREFIX + module, { phase, status, at: Date.now() }, SHARED_STORAGE) }
  catch (e) { logError("保存连接诊断", e) }
}
function readConnectionOutcome(module: WatchModule): LastConnectionOutcome | null {
  try {
    const v = Storage.get<LastConnectionOutcome>(LINK_OUTCOME_PREFIX + module, SHARED_STORAGE)
    if (v && (v.phase === "READY" || v.phase === "FAILED") && typeof v.status === "string" &&
        typeof v.at === "number" && Number.isFinite(v.at)) return v
  } catch (e) { logError("读取连接诊断", e) }
  return null
}

// A command's Promise and its observed native state are separate facts.
type NativeCommand = { done: boolean; ok: boolean; error: unknown }
function nativeCommand(action: () => Promise<void>): NativeCommand {
  const record: NativeCommand = { done: false, ok: false, error: null }
  try {
    void Promise.resolve(action()).then(
      () => { record.done = true; record.ok = true },
      error => { record.done = true; record.error = error },
    )
  } catch (error) { record.done = true; record.error = error }
  return record
}

type ScanLease = { started: Promise<void>; stop: () => Promise<void> }
type ScanOwner = {
  accepting: boolean
  invoked: boolean
  startDone: boolean
  seenActive: boolean
  started: Promise<void>
  stopCommand: NativeCommand | null
  stopCoversStart: boolean
  activeBeforeStop: boolean
  stopping: Promise<void> | null
}
class ScannerCoordinator {
  private owner: ScanOwner | null = null
  private probe: Promise<boolean> | null = null

  private async state(): Promise<boolean | null> {
    if (!this.probe) {
      const request = Promise.resolve().then(() => BluetoothCentralManager.isScanning)
      this.probe = request
      const clear = () => { if (this.probe === request) this.probe = null }
      void request.then(clear, clear)
    }
    try { return await bleDeadline(this.probe, "读取扫描状态", 500) }
    catch (_) { return null }
  }

  async recover() {
    const owner = this.owner
    if (!owner) return
    if (owner.accepting) throw new Error("另一个页面正在扫描，请先结束扫描")
    await this.stop(owner)
  }

  acquire(callback: (p: any, adv: any, rssi: number) => void): ScanLease {
    if (this.owner) throw new Error("上一扫描尚未释放")
    const owner: ScanOwner = {
      accepting: true, invoked: false, startDone: false, seenActive: false,
      started: Promise.resolve(), stopCommand: null, stopCoversStart: false,
      activeBeforeStop: false, stopping: null,
    }
    this.owner = owner
    let observed!: () => void
    const observedStart = new Promise<void>(resolve => { observed = resolve })
    const nativeStart = Promise.resolve().then(async () => {
      if (!owner.accepting) return
      owner.invoked = true
      try {
        await BluetoothCentralManager.startScan((p, adv, rssi) => {
          if (this.owner !== owner) return
          owner.seenActive = true
          observed()
          if (owner.accepting) callback(p, adv, rssi)
        }, { allowDuplicates: true })
      } finally { owner.startDone = true }
    })
    owner.started = Promise.race([nativeStart, observedStart])
    void owner.started.catch(() => {})
    return { started: owner.started, stop: () => this.stop(owner) }
  }

  private stop(owner: ScanOwner): Promise<void> {
    owner.accepting = false
    if (this.owner !== owner) return Promise.resolve()
    if (owner.stopping) return owner.stopping
    const attempt = (async () => {
      if (!owner.invoked) { this.owner = null; return }
      const deadline = Date.now() + 4000
      let lastState: boolean | null = null
      let issuedThisAttempt = false
      while (this.owner === owner && Date.now() < deadline) {
        lastState = await this.state()
        if (lastState === true) owner.seenActive = true
        const startKnown = owner.startDone || owner.seenActive
        const command = owner.stopCommand
        // A completed stop covering an executed start, or an observed active-to-inactive
        // transition after that stop, is sufficient; a mere false before start is not.
        if (lastState === false && startKnown && (
          (!command && owner.startDone) ||
          (command && owner.stopCoversStart && (command.done || owner.activeBeforeStop))
        )) {
          if (this.owner === owner) this.owner = null
          return
        }
        // Issue stop even if start never settles. Do not duplicate an unresolved mutation.
        const needsCoveredStop = !!command && command.done && !owner.stopCoversStart && startKnown
        if (!command || needsCoveredStop || (!issuedThisAttempt && command.done && (!command.ok || lastState === true))) {
          issuedThisAttempt = true
          owner.stopCoversStart = startKnown
          owner.activeBeforeStop = lastState === true
          owner.stopCommand = nativeCommand(() => BluetoothCentralManager.stopScan())
        }
        await wait(100)
      }
      throw new Error("扫描停止未确认：" +
        (owner.stopCommand?.done === false ? "原生停止请求未返回" :
         !owner.startDone && !owner.seenActive ? "原生启动结果未知" : "扫描状态=" + String(lastState)) +
        "；可重试检查，若系统持续无响应需结束 Scripting App")
    })()
    owner.stopping = attempt
    const clear = () => { if (owner.stopping === attempt) owner.stopping = null }
    void attempt.then(clear, clear)
    return attempt
  }
}
const scanner = new ScannerCoordinator()
function acquireScan(callback: (p: any, adv: any, rssi: number) => void): ScanLease {
  return scanner.acquire(callback)
}

type NativeConnectAttempt = { peripheral: any; settled: boolean; completion: Promise<void> }
type RetiredLink = {
  peripheral: any; pending: NativeConnectAttempt | null
  journal: LinkJournalEntry | null; requireCancel: boolean
  cleanup: Promise<void> | null; command: NativeCommand | null
  acknowledged: boolean; previous: any; observer: (error: any, reconnecting: boolean) => void
}
class LinkCleanup {
  private retired = new Map<any, RetiredLink>()
  retire(p: any, pending: NativeConnectAttempt | null, journal: LinkJournalEntry | null = null, requireCancel = false) {
    if (!p || this.retired.has(p)) return
    const record: RetiredLink = {
      peripheral: p, pending, journal, requireCancel, cleanup: null, command: null, acknowledged: false,
      previous: p.onDisconnected, observer: () => {},
    }
    record.observer = (error: any, reconnecting: boolean) => {
      if (this.retired.get(p) !== record) return
      // Retain explicit local cancellation confirmation across attempts.
      if (record.command && !reconnecting && error == null) record.acknowledged = true
      try { record.previous?.(error, reconnecting) } catch (e) { logError("断开回调", e) }
    }
    this.retired.set(p, record)
    p.onDisconnected = record.observer
  }
  private finish(record: RetiredLink) {
    const p = record.peripheral
    if (this.retired.get(p) !== record) return
    this.retired.delete(p)
    if (p.onDisconnected === record.observer) p.onDisconnected = record.previous ?? null
    if (record.journal) updateLinkJournal(record.journal, "released")
  }
  private release(record: RetiredLink): Promise<void> {
    const p = record.peripheral
    if (this.retired.get(p) !== record) return Promise.resolve()
    if (record.cleanup) return record.cleanup
    const attempt = (async () => {
      const deadline = Date.now() + 4000
      let issuedThisAttempt = false
      while (this.retired.get(p) === record && Date.now() < deadline) {
        const command = record.command
        const connectSettled = !record.pending || record.pending.settled
        // A documented intentional disconnect event is authoritative for local cancellation.
        // Do not require the bridge's disconnect Promise to return after that event.
        const cancellationConfirmed = record.acknowledged || (!!command && command.done && command.ok)
        // Some Scripting runtimes do not expose the documented boolean property.
        // In that case successful native cancellation or its callback is the local boundary.
        const observedState = p.isConnected
        const locallyReleased = observedState === false
          ? (record.requireCancel ? cancellationConfirmed : (cancellationConfirmed || (connectSettled && (!command || command.done))))
          : (typeof observedState !== "boolean" && cancellationConfirmed)
        if (locallyReleased) {
          this.finish(record)
          return
        }
        if (!command || (!issuedThisAttempt && command.done)) {
          issuedThisAttempt = true
          // The callback can be synchronous: record the command before calling native.
          const marker: NativeCommand = { done: false, ok: false, error: null }
          record.command = marker
          const request = nativeCommand(() => BluetoothCentralManager.disconnect(p))
          // Mirror completion without depending on the disconnect Promise for event processing.
          // nativeCommand owns its record, so preserve the already installed observer flag.
          record.command = request
        }
        await wait(80)
      }
      const state = p.isConnected
      const command = record.command
      throw new Error("本地连接取消未确认" +
        "（状态=" + String(state) + "/" + typeof state +
        "，断开请求=" + (!command ? "未提交" : !command.done ? "未返回" : command.ok ? "已返回" : "失败：" + String(command.error)) +
        "，回调=" + (record.acknowledged ? "已确认" : "未确认") + "）" +
        "；可重试检查，若系统持续无响应需结束 Scripting App")
    })()
    record.cleanup = attempt
    const clear = () => { if (record.cleanup === attempt) record.cleanup = null }
    void attempt.then(clear, clear)
    return attempt
  }
  async recover() {
    for (const record of [...this.retired.values()]) await this.release(record)
  }
}

class WatchSessionController {
  private view: SessionView = {
    revision: 0,
    module: null,
    phase: "IDLE",
    status: "未连接",
    connected: false,
    transportReady: false,
    protocolReady: false,
    deviceName: "",
    peripheralId: null,
    rssi: null,
    ancsAuthorized: null,
    stalePeripheralId: null,
    identity: { watchName: "--", versionHex: "--", moduleHex: "--" },
  }
  private listeners = new Set<(view: SessionView) => void>()
  private token = 0
  private linkEpoch = 0
  // Native confirmation survives an application-protocol epoch abort.
  // Neither cached GATT objects nor the ANCS permission alone prove a link.
  private nativeConfirmed = false
  private nativeReconnectPending = false
  private linkAlive = false
  private transportAborts = new Set<(error: any) => void>()
  private cleanup = new LinkCleanup()
  private nativeConnect: NativeConnectAttempt | null = null
  private persistentGbd:{peripheral:any;link:GbdNativeLink}|null=null
  private currentLinkJournal: LinkJournalEntry | null = null
  private linkFailure: string | null = null
  private deferredWrite: Promise<void> | null = null
  private dwhWriteEpoch=-1
  private dwhWriteTail:Promise<void>=Promise.resolve()
  private dwhSetupCompleteEpoch=-1
  private dwhSetupActiveEpoch=-1
  private closing = false
  private recoveryTask: Promise<void> | null = null
  private scanLease: ScanLease | null = null
  private pendingLaunchTimer: any = null
  private task: Promise<void> | null = null
  private pendingTarget: TargetWatch | null = null
  private pendingAncsRequest = false
  private discovered = new Map<WatchModule, { peripheral: any; adv: any; at: number }>()
  private peripheral: any = null
  private scanRunning = false
  private disconnectSignal: { resolve: () => void; promise: Promise<void> } | null = null
  private characteristics = new Map<string, any>()
  private subscriptions = new Set<string>()
  private pendingFeatureRequests: PendingFeatureRequest[] = []
  private responseWaiters: ResponseWaiter[] = []
  private customNotifyHandlers = new Map<string, Set<(bytes: number[]) => void>>()
  private last2DResponses: { at: number; bytes: number[] }[] = []
  private executor = new ProtocolExecutor()
  private timeRequestHandler: ((target: TargetWatch) => void) | null = null
  private readyHandler: ((target: TargetWatch) => void) | null = null

  getLinkGeneration(): number { return this.linkEpoch }
  hasDwhSetupComplete(){return this.view.module==="3516"&&this.linkAlive&&this.dwhSetupCompleteEpoch===this.linkEpoch}
  beginDwhSetup(){if(this.view.module!=="3516"||!this.linkAlive)throw Error("DW-H5600 未连接");this.dwhSetupActiveEpoch=this.linkEpoch}
  endDwhSetup(epoch:number){if(this.dwhSetupActiveEpoch===epoch)this.dwhSetupActiveEpoch=-1}
  abortActivityTransfer(generation: number, error: unknown) {
    this.abortLink(error, generation, this.peripheral)
  }

  getState(): SessionView {
    return { ...this.view, identity: { ...this.view.identity } }
  }

  observe(listener: (view: SessionView) => void): () => void {
    this.listeners.add(listener)
    listener(this.getState())
    return () => { this.listeners.delete(listener) }
  }

  onTimeRequest(handler: (target: TargetWatch) => void) {
    this.timeRequestHandler = handler
  }

  onReady(handler: (target: TargetWatch) => void) {
    this.readyHandler = handler
  }

  currentTarget(): TargetWatch | null {
    return this.view.module ? MODULE_TARGETS[this.view.module] : null
  }

  isTransportReady(): boolean {
    return this.linkAlive && this.view.connected && this.view.transportReady && !!this.peripheral
  }

  isProtocolReady(): boolean {
    return this.isTransportReady() && this.view.protocolReady
  }

  canStartDiscovery(): boolean {
    return !this.closing && this.view.module == null && this.task == null && !this.scanRunning && this.peripheral == null
  }

  private async recoverResources(timeoutMs = 12000) {
    if (!this.recoveryTask) {
      const deadline = Date.now() + timeoutMs
      const within = <T,>(work: () => Promise<T>, label: string): Promise<T> => {
        const remaining = deadline - Date.now()
        if (remaining <= 0) return Promise.reject(new BleDeadlineError(label, timeoutMs))
        return bleDeadline(work(), label, remaining)
      }
      const task = (async () => {
        await within(() => discoveryIdle, "设备发现结束")
        await within(() => this.stopScan(), "当前扫描释放")
        await within(() => scanner.recover(), "旧扫描恢复")
        await within(() => this.cleanup.recover(), "旧连接恢复")
        await within(() => this.executor.drain(), "旧协议任务退出")
      })()
      this.recoveryTask = task
      const finish = () => { if (this.recoveryTask === task) this.recoveryTask = null }
      void task.then(finish, finish)
    }
    await bleDeadline(this.recoveryTask, "蓝牙资源恢复", timeoutMs)
  }

  async waitForDiscoveryReady(timeoutMs = 12000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.task && Date.now() < deadline) {
      if (this.view.module != null) throw new Error("请先断开当前手表")
      await wait(80)
    }
    if (this.closing || this.view.module != null || this.task || this.peripheral) throw new Error("旧蓝牙会话尚未结束")
    await this.recoverResources(Math.max(1, deadline - Date.now()))
    if (!this.canStartDiscovery()) throw new Error("蓝牙会话已变化")
  }

  getPeripheral(): any | null {
    return this.peripheral
  }

  private publish(patch: Partial<SessionView>) {
    this.view = {
      ...this.view,
      ...patch,
      revision: this.view.revision + 1,
      identity: patch.identity ? { ...patch.identity } : this.view.identity,
    }
    if (this.view.module && (patch.phase === "READY" || patch.phase === "FAILED")) {
      saveConnectionOutcome(this.view.module, patch.phase, this.view.status)
    }
    for (const listener of this.listeners) {
      try { listener(this.getState()) } catch (_) {}
    }
  }

  private isCurrent(token: number, p?: any): boolean {
    if (token !== this.token) return false
    if (p != null && p !== this.peripheral) return false
    return true
  }

  private assertLink(epoch: number, p: any) {
    if (!this.linkAlive || epoch !== this.linkEpoch || !p || p !== this.peripheral) throw new Error("BLE link cancelled")
  }

  private nativeAncs(p: any): boolean | null {
    try { const v=p?.ancsAuthorized; return typeof v==="boolean" ? v : null }
    catch (_) { return null }
  }

  private confirmNative(p: any) {
    if (!p || p !== this.peripheral || this.closing) return
    this.nativeConfirmed = true
    this.nativeReconnectPending = false
    if(!this.persistentGbd&&this.nativeConnect?.peripheral===p&&this.nativeConnect.settled)this.nativeConnect=null
    if (this.currentLinkJournal) updateLinkJournal(this.currentLinkJournal, "connected")
    this.publish({connected:true})
    this.refreshAncsAuthorization()
  }

  private clearNativeEvidence() {
    this.nativeConfirmed = false
    this.nativeReconnectPending = false
  }

  private canRetainAncs(p: any = this.peripheral): boolean {
    return !!p && p===this.peripheral && this.nativeConfirmed &&
      this.view.connected && this.nativeAncs(p)===true
  }

  // A vendor error invalidates all protocol work, not the native ANCS owner.
  private suspendVendor(error: any, p: any) {
    if (!this.canRetainAncs(p)) return false
    if(!this.linkAlive&&this.view.phase==="FAILED"&&!this.view.transportReady)return true
    this.linkFailure = String(error)
    this.linkAlive = false
    this.linkEpoch += 1
    this.rejectPending(error)
    this.executor.reset(error)
    this.characteristics.clear()
    this.subscriptions.clear()
    this.customNotifyHandlers.clear()
    this.last2DResponses=[]
    this.deferredWrite=null
    this.publish({phase:"FAILED",connected:true,transportReady:false,protocolReady:false,
      ancsAuthorized:true,status:"ANCS 已授权；卡西欧协议已暂停："+String(error)})
    // The native disconnect signal must remain pending until an actual native
    // loss or explicit user cancellation, including when a READY request times out.
    return true
  }

  private abortLink(error: any, epoch: number, p: any) {
    if (!this.linkAlive || epoch !== this.linkEpoch || p !== this.peripheral) return
    if (this.suspendVendor(error,p)) return
    this.linkFailure = String(error)
    this.linkAlive = false
    this.linkEpoch += 1
    this.rejectPending(error)
    this.executor.reset(error)
    this.publish({ connected: false, transportReady: false, protocolReady: false, ancsAuthorized: null, status: String(error) })
    this.disconnectSignal?.resolve()
  }

  private async nativeIO<T>(operation: () => Promise<T>, label: string, ms = 8000): Promise<T> {
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    let unregister: () => void = () => {}
    const cancelled = new Promise<never>((_, reject) => { unregister = this.onTransportAbort(reject) })
    try {
      const work = Promise.resolve().then(() => {
        this.assertLink(epoch, p)
        return operation()
      })
      const value = await bleDeadline(Promise.race([work, cancelled]), label, ms)
      this.assertLink(epoch, p)
      return value
    } catch (e) {
      const reason = new Error(label + "：" + String(e))
      if (e instanceof BleDeadlineError) this.abortLink(reason, epoch, p)
      throw reason
    } finally { unregister() }
  }

  private retireLink(p: any) {
    if (!p) return
    const pending = this.nativeConnect?.peripheral === p ? this.nativeConnect : null
    const journal = this.currentLinkJournal
    this.currentLinkJournal = null
    const owner=this.persistentGbd?.peripheral===p?this.persistentGbd:null
    if(owner){owner.link.cancel();this.persistentGbd=null}
    // A disconnected peripheral can still have a pending native auto-reconnect.
    this.cleanup.retire(p,pending,journal,!!owner||this.nativeConfirmed||this.nativeReconnectPending||!!pending||p.isConnected===true)
    if (pending) this.nativeConnect = null
  }

  private async stopScan() {
    const lease = this.scanLease
    if (!lease) return
    await bleDeadline(lease.stop(), "停止蓝牙扫描", 6000)
    if (this.scanLease === lease) { this.scanLease = null; this.scanRunning = false }
  }

  rememberDiscovered(target: TargetWatch, peripheral: any, adv: any) {
    if (targetMatchesPeripheral(target, peripheral, adv) && samePeripheralId(peripheral, registry.getWatch(target.module).peripheralId)) {
      this.discovered.set(target.module, { peripheral, adv, at: Date.now() })
    }
  }

  connectTarget(target: TargetWatch, requestAncs = registry.getWatch(target.module).phoneNotifications) {
    if (this.closing) return
    if(target.module==="3506"&&this.currentTarget()?.module==="3506"&&this.task&&this.view.phase!=="FAILED"&&this.view.phase!=="STALE_BINDING")return
    this.pendingTarget = target
    this.pendingAncsRequest = requestAncs === true
    this.invalidateCurrent(`切换到 ${target.family}`)
    if(target.module==="3506"){
      try{Storage.set("casio.watches.gbdNativeProgress",{phase:"locating",detail:"查询已登记外设",at:Date.now(),generation:0},SHARED_STORAGE)}catch(e){logError("连接诊断",e)}
    }
    this.publish({
      module: target.module,
      phase: "WAITING_FOR_SCAN",
      status: `准备连接 ${target.family}…`,
      connected: false,
      transportReady: false,
      protocolReady: false,
      deviceName: target.family,
      peripheralId: null,
      rssi: null,
      ancsAuthorized: null,
      stalePeripheralId: null,
      identity: { watchName: "--", versionHex: "--", moduleHex: "--" },
    })
    this.launchPendingWhenSafe()
  }

  disconnect(reason = "用户断开连接") {
    const wasGbd=this.currentTarget()?.module==="3506"
    this.pendingTarget = null
    this.invalidateCurrent(reason)
    if(wasGbd){try{Storage.set("casio.watches.gbdNativeProgress",{phase:"cancelRequested",detail:reason,at:Date.now()},SHARED_STORAGE)}catch(e){logError("连接诊断",e)}}
    this.publish({
      module: null,
      phase: "IDLE",
      status: "未连接",
      connected: false,
      transportReady: false,
      protocolReady: false,
      deviceName: "",
      peripheralId: null,
      rssi: null,
      ancsAuthorized: null,
      stalePeripheralId: null,
      identity: { watchName: "--", versionHex: "--", moduleHex: "--" },
    })
  }

  removeTarget(module: WatchModule) {
    this.discovered.delete(module)
    if (this.view.module !== module && this.pendingTarget?.module !== module) return
    this.pendingTarget = null
    this.invalidateCurrent(`已移除 ${MODULE_TARGETS[module].family}`)
    this.publish({
      module: null,
      phase: "IDLE",
      status: `已移除 ${MODULE_TARGETS[module].family}`,
      connected: false,
      transportReady: false,
      protocolReady: false,
      deviceName: "",
      peripheralId: null,
      rssi: null,
      ancsAuthorized: null,
      stalePeripheralId: null,
      identity: { watchName: "--", versionHex: "--", moduleHex: "--" },
    })
  }

  reconnect(reason: string) {
    const target = this.currentTarget()
    if (!target || this.closing) return
    logLine(reason)
    this.connectTarget(target)
  }

  resumeConnection(): boolean {
    const target = this.currentTarget()
    if (!target || this.closing) return false
    if (this.isTransportReady() && this.peripheral?.isConnected === false) {
      if (this.canRetainAncs()) {
        logLine("SDK 连接状态未同步；保留已授权连接，本次不自动同步")
        return false
      }
      this.abortLink(new Error("恢复界面时检测到蓝牙已断开"), this.linkEpoch, this.peripheral)
      return false
    }
    if (this.view.phase === "FAILED") {
      if(this.canRetainAncs())return false
      this.connectTarget(target); return false
    }
    return this.isTransportReady() && this.view.phase === "READY"
  }

  shutdown(reason: string) {
    this.closing = true
    this.pendingTarget = null
    this.invalidateCurrent(reason)
  }

  async shutdownAndWait(reason: string): Promise<boolean> {
    this.shutdown(reason)
    try {
      await bleDeadline((async () => {
        if (this.task) await this.task
        await this.recoverResources(16000)
      })(), "关闭蓝牙会话", 18000)
      return true
    } catch (e) { logError("shutdown 未确认", e); return false }
  }

  async detachAncsOnExit(reason: string): Promise<{retained:true;drained:boolean;journalRecorded:boolean}|null> {
    if (!this.canRetainAncs()) return null
    this.closing=true
    this.pendingTarget=null
    // Like Hey3S, stop JS work without cancelling the system notification link.
    const peripheral=this.peripheral,journal=this.currentLinkJournal
    this.invalidateCurrent(reason,true)
    const saved=findLinkJournal(peripheral)
    const journalRecorded=!!journal&&saved?.attempt===journal.attempt&&saved.phase==="retained"
    try {
      await bleDeadline((async()=>{
        if(this.task)await this.task
        await this.recoverResources(16000)
      })(),"退出脚本协议清理",18000)
      return {retained:true,drained:true,journalRecorded}
    } catch(e) { logError("ANCS 保留退出清理未确认",e);return {retained:true,drained:false,journalRecorded} }
  }

  private invalidateCurrent(reason: string, retainNative = false) {
    this.token += 1
    if (this.pendingLaunchTimer != null) { clearTimeout(this.pendingLaunchTimer); this.pendingLaunchTimer = null }
    const oldPeripheral = this.peripheral
    this.linkAlive = false
    this.linkEpoch += 1
    this.executor.reset(new Error(reason))
    this.rejectPending(new Error(reason))
    void this.stopScan().catch(e => logError("停止扫描", e))
    if(retainNative&&oldPeripheral){
      const owner=this.persistentGbd
      if(owner?.peripheral===oldPeripheral){owner.link.cancel();this.persistentGbd=null}
      if(this.currentLinkJournal)updateLinkJournal(this.currentLinkJournal,"retained")
      this.currentLinkJournal=null
      this.nativeConnect=null
      // Only remove this controller's lifecycle callbacks; in-flight discovery
      // barriers restore themselves after the epoch/signal is cancelled.
      for(const key of ["onConnected","onConnectFailed","onDisconnected"]){
        try{oldPeripheral[key]=null}catch(e){logError("释放 JS 回调",e)}
      }
    }else this.retireLink(oldPeripheral)
    this.clearNativeEvidence()
    this.peripheral = null
    this.deferredWrite = null
    this.linkFailure = null
    this.characteristics.clear()
    this.subscriptions.clear()
    this.customNotifyHandlers.clear()
    this.last2DResponses = []
    this.disconnectSignal?.resolve()
    this.disconnectSignal = null
    void bleDeadline(this.cleanup.recover(), "释放旧连接", 8000).catch(e => logError("旧连接待恢复", e))
    this.publish({
      connected: false,
      transportReady: false,
      protocolReady: false,
      rssi: null,
      ancsAuthorized: null,
      status: reason,
    })
  }

  private launchPendingWhenSafe() {
    if (this.closing) return
    if (this.task) {
      if (this.pendingLaunchTimer != null) clearTimeout(this.pendingLaunchTimer)
      const token = this.token
      this.pendingLaunchTimer = setTimeout(() => {
        if (token !== this.token || !this.pendingTarget || !this.task) return
        this.pendingTarget = null
        this.publish({ phase: "FAILED", status: "旧会话仍未结束，请重试；不会并发创建连接" })
      }, 12000)
      return
    }
    if (this.pendingLaunchTimer != null) { clearTimeout(this.pendingLaunchTimer); this.pendingLaunchTimer = null }
    const target = this.pendingTarget
    if (!target) return
    const requestAncs = this.pendingAncsRequest
    this.pendingTarget = null
    this.pendingAncsRequest = false
    const token = ++this.token
    this.publish({
      module: target.module,
      phase: "WAITING_FOR_SCAN",
      status: `等待 ${target.family} 广播…`,
      connected: false,
      transportReady: false,
      protocolReady: false,
      deviceName: target.family,
      peripheralId: null,
      stalePeripheralId: null,
      identity: { watchName: "--", versionHex: "--", moduleHex: "--" },
    })
    let wrapped: Promise<void>
    wrapped = this.runLoop(token, target, requestAncs).finally(() => {
      if (this.task === wrapped) this.task = null
      if (!this.closing && this.pendingTarget) this.launchPendingWhenSafe()
    })
    this.task = wrapped
  }

  private async runLoop(token: number, target: TargetWatch, requestAncs = false) {
    let scanOnly = false
    let gattRecoveryAttempts=0
    let previousFailure: string | null = null
    while (this.isCurrent(token)) {
      let direct = false, nativeConnected = false, nativeEndedAfterReady=false, connectionStage = "清理旧会话"
      let ancsAttempt = false
      const persistent=target.module==="3506"&&registry.getWatch("3506").gbd200Enrolled
      try {
        this.publish({ status: "正在确认旧蓝牙会话已释放…" })
        await this.recoverResources()
        if (!this.isCurrent(token)) return
        connectionStage = "查找设备"
        const located = await this.locatePeripheral(token, target, scanOnly)
        direct = located.direct
        scanOnly = false
        if (!this.isCurrent(token)) return
        const p = located.peripheral
        // Only an explicit connection attempt can recover the exact recorded peripheral.
        // Never disconnect other watches or stop an unidentified global scan on startup.
        const previousLink = findLinkJournal(p)
        let retainedVerified=false
        if(previousLink?.phase==="retained"&&p.isConnected!==true){
          // A retained journal is only an intent, not a live link. Attempt one
          // bounded read-only check before cancelling a possibly live ANCS owner.
          try {
            const observed=await this.discoverServicesBarrier(p,[],5000)
            retainedVerified=Array.isArray(observed)&&observed.length>0
          }catch(e){logError("保留连接只读核验",e)}
          if(!this.isCurrent(token))return
        }
        if (previousLink && previousLink.run !== LINK_RUN_ID &&
            !((previousLink.phase === "connected"||previousLink.phase==="retained")&&
              (p.isConnected === true||retainedVerified))) {
          connectionStage = "恢复上次脚本连接"
          this.publish({ status: "正在清理此手表上次未确认释放的连接…" })
          this.cleanup.retire(p, null, previousLink, true)
          await bleDeadline(this.cleanup.recover(), "上次连接取消确认", 6000)
          if (!this.isCurrent(token)) return
        }
        // Hey3S v0.7.115 uses ANCS at normal connect time. Keep the saved opt-in,
        // but permit one ordinary BLE fallback after a failed request is released.
        ancsAttempt = requestAncs && registry.getWatch(target.module).phoneNotifications
        if(persistent){
          await this.runGbdPersistent(token,target,p,located.adv,ancsAttempt,stage=>{connectionStage=stage},()=>{nativeConnected=true},()=>{nativeEndedAfterReady=true},()=>{gattRecoveryAttempts=0},retainedVerified)
          return
        }
        const epoch = ++this.linkEpoch
        this.linkFailure = null
        const signal = this.makeDisconnectSignal()
        connectionStage = "建立 BLE 连接"
        await this.connectOnce(token, target, p, located.adv, epoch, ancsAttempt,retainedVerified)
        nativeConnected = this.nativeConfirmed
        if (!this.isCurrent(token)) return
        this.assertLink(epoch, p)
        try{
          await this.initializeConnectedLink(token,target,p,epoch,stage=>{connectionStage=stage})
        }catch(e){
          if(!this.isCurrent(token,p)||/型号不匹配/.test(String(e))||!this.suspendVendor(e,p))throw e
          logLine("保留已授权连接；应用协议失败，不自动重放")
        }

        await signal.promise
        if (!this.isCurrent(token)) return
        previousFailure = this.linkFailure ?? "蓝牙连接断开"
        await this.resetTransport(new Error(previousFailure))
        if (!this.isCurrent(token)) return
        this.publish({
          phase: "WAITING_FOR_SCAN",
          status: `${previousFailure}；正在恢复 ${target.family}…`,
          connected: false,
          transportReady: false,
          protocolReady: false,
          rssi: null,
          ancsAuthorized: null,
        })
        await wait(300)
      } catch (e) {
        if (!this.isCurrent(token)) return
        logError("session cycle", e)
        if(persistent&&e instanceof GbdPeripheralNotFound){
          // No native peripheral handle yet. Bounded scan, then quiet retry of the UUID lookup.
          this.publish({phase:"WAITING_FOR_SCAN",status:String(e)+"；10 秒后重新查询已登记设备"})
          for(let i=0;i<50&&this.isCurrent(token);i++)await wait(200)
          scanOnly=false
          continue
        }
        nativeConnected = nativeConnected || this.nativeConfirmed
        let cleanupFailure: any = null
        try { await this.resetTransport(e) } catch (cleanupError) { cleanupFailure = cleanupError; logError("连接清理", cleanupError) }
        if (!this.isCurrent(token)) return
        if(ancsAttempt&&!nativeConnected&&!cleanupFailure){
          requestAncs = false
          previousFailure = String(e)
          logLine("ANCS 授权连接未建立；原生请求已释放，恢复普通 BLE 连接")
          this.publish({phase:"CONNECTING",status:"ANCS 授权连接未建立；恢复普通蓝牙连接…"})
          scanOnly=false
          continue
        }
        const gattDelay=persistent&&!cleanupFailure?gbdGattRecoveryDelay(connectionStage,e,gattRecoveryAttempts):null
        if(gattDelay!==null){
          gattRecoveryAttempts++
          previousFailure=String(e)
          this.publish({phase:"CONNECTING",status:"GATT 发现暂时超时；旧连接已释放，"+gattDelay/1000+" 秒后重新连接（"+gattRecoveryAttempts+"/3）"})
          const until=Date.now()+gattDelay
          while(this.isCurrent(token)&&Date.now()<until)await wait(200)
          scanOnly=false
          continue
        }
        if(persistent&&!cleanupFailure&&nativeEndedAfterReady){
          previousFailure=String(e)
          this.publish({phase:"CONNECTING",status:"系统已结束自动重连；将重新提交原生连接请求"})
          for(let i=0;i<15&&this.isCurrent(token);i++)await wait(200)
          scanOnly=false
          continue
        }
        // A known GBD handle that actually failed can fall back to discovery,
        // but ordinary native waiting never enters this catch path.
        if(persistent&&!cleanupFailure&&direct&&!nativeConnected&&connectionStage==="等待原生 BLE 连接"){
          scanOnly=true
          previousFailure=String(e)
          this.publish({phase:"WAITING_FOR_SCAN",status:"原生连接明确失败；尝试重新发现已登记设备…"})
          continue
        }
        this.publish({
          phase:"FAILED",
          status:`${connectionStage}失败：${String(e)}${previousFailure?"；此前："+previousFailure:""}${cleanupFailure?"；旧会话未确认释放："+String(cleanupFailure):""}`,
          connected:false,transportReady:false,protocolReady:false,
        })
        if(cleanupFailure||connectionStage==="清理旧会话"||persistent)return
        if (direct && !nativeConnected) {
          scanOnly = true
          previousFailure = String(e)
          this.publish({ phase: "WAITING_FOR_SCAN", status: "已知设备直连失败，尝试扫描原设备…" })
          continue
        }
        // Preserve the failure reason; a failed recovery needs an explicit retry.
        return
      }
    }
  }

  private async initializeConnectedLink(token:number,target:TargetWatch,p:any,epoch:number,setStage:(stage:string)=>void){
    setStage("发现 GATT")
    await bleDeadline(this.discoverGatt(token), "GATT 初始化", 25000)
    if (!this.isCurrent(token,p)) throw Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)

    this.publish({ phase: "IDENTIFYING", status: `正在确认 ${target.family} 身份…` })
    setStage("读取手表身份")
    const identity = await bleDeadline(this.runProtocol("identity", async () => this.readIdentityDirect()), "身份确认", 30000)
    if (!this.isCurrent(token,p)) throw Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)
    if (!identity.watchName.toUpperCase().includes(target.modelToken.toUpperCase())) {
      throw new Error(`型号不匹配：期望 ${target.family}，手表返回 ${identity.watchName}`)
    }
    registry.bind(target.module, String(this.peripheral?.id ?? ""), identity.watchName)
    this.publish({ identity, deviceName: identity.watchName.replace(/^CASIO\s+/i, "") || target.family })

    this.publish({ phase: "INITIALIZING", status: `正在初始化 ${target.family} 协议…` })
    const driver = protocolDriverFor(target)
    setStage("协议初始化")
    const init = await bleDeadline(this.runProtocol(`${target.family} initialize`, () => driver.initialize(this, target)), "协议初始化", 120000)
    if (!this.isCurrent(token,p)) throw Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)

    // RSSI is optional and must not delay READY.
    const rssi: number | null = null
    if (!this.isCurrent(token,p)) throw Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)
    this.publish({
      phase: "READY",
      status: init.status,
      connected: true,
      transportReady: true,
      protocolReady: init.protocolReady,
      peripheralId: String(this.peripheral?.id ?? "") || null,
      rssi,
      stalePeripheralId: null,
    })
    this.refreshAncsAuthorization(target.module)
    try { this.readyHandler?.(target) } catch (_) {}
    void this.refreshRssi()
  }

  private async runGbdPersistent(token:number,target:TargetWatch,p:any,adv:any,requiresANCS:boolean,setStage:(stage:string)=>void,markConnected:()=>void,markNativeEnded:()=>void,markReady:()=>void,retainedVerified=false){
    if(!this.isCurrent(token)||!samePeripheralId(p,registry.getWatch(target.module).peripheralId))throw Error("登记身份已变化")
    const link=new GbdNativeLink()
    this.peripheral=p
    this.persistentGbd={peripheral:p,link}
    this.clearNativeEvidence()
    this.linkAlive=false
    let invoked=false,hadConfirmed=false
    const active=()=>this.isCurrent(token,p)&&this.persistentGbd?.link===link
    const record=(phase:string,detail:string)=>{
      if(!active())return
      logLine("GBD native · "+phase+" · "+detail)
      try{Storage.set("casio.watches.gbdNativeProgress",{phase,detail:detail.slice(0,300),at:Date.now(),generation:link.snapshot().generation},SHARED_STORAGE)}catch(e){logError("连接诊断",e)}
    }
    const pending:NativeConnectAttempt={peripheral:p,settled:false,completion:Promise.resolve()}
    this.nativeConnect=pending
    const lost=(error:any)=>{
      // An actual native loss, unlike an application timeout, clears native evidence.
      this.clearNativeEvidence()
      this.linkFailure=String(error)
      this.linkAlive=false
      this.linkEpoch+=1
      this.executor.reset(error)
      this.rejectPending(error)
      this.characteristics.clear()
      this.subscriptions.clear()
      this.customNotifyHandlers.clear()
      this.last2DResponses=[]
      this.deferredWrite=null
      this.disconnectSignal?.resolve()
      this.publish({phase:"CONNECTING",connected:false,transportReady:false,protocolReady:false,rssi:null,ancsAuthorized:null,status:link.snapshot().phase==="reconnecting"?"蓝牙已断开；系统正在自动重连…":"蓝牙连接已结束"})
    }
    p.onConnected=()=>{
      if(!invoked||!active())return
      if(link.connected()){
        pending.settled=true
        hadConfirmed=true
        markConnected()
        this.confirmNative(p)
        record("connected","onConnected")
      }
    }
    p.onConnectFailed=(error:any)=>{
      if(!invoked||!active()||(link.snapshot().phase==="connected"&&this.view.phase==="READY"))return
      pending.settled=true
      link.failed(error??Error("原生 BLE 连接失败"))
      record("failed","onConnectFailed: "+String(error))
      if(this.linkAlive||this.nativeConfirmed)lost(error??Error("BLE 连接失败"))
    }
    p.onDisconnected=(error:any,isReconnecting:boolean)=>{
      if(!invoked||!active())return
      if(!link.disconnected(isReconnecting===true,error))return
      if(isReconnecting!==true)pending.settled=true
      record(link.snapshot().phase,"onDisconnected; isReconnecting="+String(isReconnecting)+"; "+String(error??""))
      lost(error??Error("BLE disconnected"))
    }
    this.publish({phase:"CONNECTING",status:requiresANCS?"正在建立支持 ANCS 的连接（15 秒未建立将检查并恢复普通连接）…":"已登记设备；等待 iOS 建立连接（不会因等待超时取消）…",deviceName:advertName(p,adv)||target.family,peripheralId:String(p.id??"")||null,connected:false,transportReady:false,protocolReady:false})
    setStage("建立原生 BLE 连接")
    pending.completion=Promise.resolve().then(()=>{
      if(!active())throw Error("SESSION_CANCELLED")
      this.currentLinkJournal=beginLinkJournal(p)
      invoked=true
      if(p.isConnected===true||retainedVerified){
        pending.settled=true
        record("adopted","复用已连接的登记设备；不重复 connect")
        link.connected()
        hadConfirmed=true
        markConnected()
        this.confirmNative(p)
        return
      }
      record("waiting","原生连接请求已提交；autoReconnect=true；requiresANCS="+String(requiresANCS)+"；notifyOnConnection="+String(requiresANCS)+"；notifyOnDisconnection="+String(requiresANCS))
      return BluetoothCentralManager.connect(p,{requiresANCS,enableAutoReconnect:true,notifyOnConnection:requiresANCS,notifyOnDisconnection:requiresANCS})
    }).then(()=>{
      if(!active())return
      record("promiseResolved","初次 connect Promise 已返回；isConnected="+String(p.isConnected))
      if(link.snapshot().phase==="waiting" && p.isConnected===false)
        record("gattVerification","connect() 已返回但 SDK isConnected=false；使用下一步只读 GATT 发现核验")
      if(link.initialPromiseResolved(p.isConnected,true)){
        pending.settled=true
        if(link.snapshot().phase==="connected"){hadConfirmed=true;markConnected();this.confirmNative(p)}
      }
    },error=>{
      pending.settled=true
      if(!active())return
      if(link.snapshot().phase==="waiting"||link.snapshot().phase==="verifying"){
        link.failed(error)
        if(this.linkAlive||this.nativeConfirmed)lost(error)
        record("failed","初次 connect Promise rejected: "+String(error))
      }
    })
    let seen=0
    while(active()){
      setStage(seen?"等待原生自动重连":"等待原生 BLE 连接")
      let generation:number
      try{generation=requiresANCS&&seen===0 ? await bleDeadline(link.waitCandidate(seen),"ANCS 授权连接",15000) : await link.waitCandidate(seen)}
      catch(e){
        if(!active())return
        // A real terminal native loss after confirmed BLE/ANCS permits a
        // fresh request, including an ANCS-only connection without vendor READY.
        if(hadConfirmed&&link.snapshot().phase==="failed")markNativeEnded()
        throw e
      }
      seen=generation
      await bleDeadline(this.executor.drain(),"旧协议任务退出",12000)
      if(!active())return
      if(!link.isActiveGeneration(generation))continue
      if(link.isConnectedGeneration(generation)){hadConfirmed=true;markConnected();if(!this.nativeConfirmed)this.confirmNative(p)}
      const epoch=++this.linkEpoch
      this.linkAlive=true
      this.linkFailure=null
      const signal=this.makeDisconnectSignal()
      this.publish({phase:"DISCOVERING",connected:this.nativeConfirmed,transportReady:false,protocolReady:false,status:"原生请求已接受；只读 GATT 核验…"})
      this.refreshAncsAuthorization(target.module)
      record("initializing","native generation "+generation)
      try{
        await this.initializeConnectedLink(token,target,p,epoch,setStage)
        if(!active())return
        this.assertLink(epoch,p)
        if(!this.nativeConfirmed||!link.isConnectedGeneration(generation))throw Error("原生连接尚未核验")
        markConnected()
        hadConfirmed=true
        markReady()
        record("ready","GATT 与 CASIO 协议已初始化")
        await signal.promise
      }catch(e){
        if(!active())return
        // The GATT error and the native disconnect callback may be delivered
        // separately. Give the native owner a bounded opportunity to report loss.
        if(link.isConnectedGeneration(generation)&&/connection has timed out unexpectedly/i.test(String(e))){
          const until=Date.now()+1500
          while(active()&&link.isConnectedGeneration(generation)&&Date.now()<until)await wait(100)
        }
        if(!active())return
        if(link.isActiveGeneration(generation)){
          if(this.nativeConfirmed){hadConfirmed=true;markConnected()}
          if(!/型号不匹配/.test(String(e))&&this.suspendVendor(e,p)){
            record("ancsOnly","保留已授权连接；应用协议失败，不自动重放")
            await signal.promise
          }else throw e
        }
      }
      if(!active())return
      if(link.isActiveGeneration(generation))throw Error(this.linkFailure??"应用协议传输异常")
      // Actual native loss: re-enter waitConnected without a second connect().
    }
  }

  private makeDisconnectSignal() {
    let resolve!: () => void
    const promise = new Promise<void>(r => { resolve = r })
    this.disconnectSignal = { resolve, promise }
    return this.disconnectSignal
  }

  private async locatePeripheral(token: number, target: TargetWatch, scanOnly: boolean): Promise<{ peripheral: any; adv: any; direct: boolean }> {
    const rememberedId = registry.getWatch(target.module).peripheralId
    if (!rememberedId) throw new Error("手表尚未登记")
    const lookupIssues: string[] = []
    const candidate = this.discovered.get(target.module)
    this.discovered.delete(target.module)
    if (!scanOnly && candidate && Date.now() - candidate.at < 60000 && samePeripheralId(candidate.peripheral, rememberedId)) {
      logLine("复用添加页已发现的手表")
      return { peripheral: candidate.peripheral, adv: candidate.adv, direct: true }
    }
    if (!scanOnly && rememberedId) {
      this.publish({ phase: "WAITING_FOR_SCAN", status: "正在从 iOS 恢复已登记手表…" })
      const lookup = async (connected: boolean) => {
        let timer: any
        try {
          const operation = connected
            ? BluetoothCentralManager.retrieveConnectedPeripherals([CASIO.WATCH_FEATURES_SERVICE])
            : BluetoothCentralManager.retrievePeripherals([rememberedId])
          const devices = await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("已知设备查询超时")), 4000) })])
          if(!Array.isArray(devices))throw Error("iOS 外设查询返回格式异常")
          const match = devices.find(p => samePeripheralId(p, rememberedId)) ?? null
          const detail=(connected?"系统现有连接":"登记 UUID 查询")+"：返回 "+devices.length+"，精确匹配 "+(match?1:0)
          logLine(detail)
          if (!match) lookupIssues.push(detail)
          return match
        } catch (e) {
          const label = connected ? "查询系统连接" : "查询登记 UUID"
          lookupIssues.push(label + "：" + String(e))
          logError(label, e)
          return null
        }
        finally { if (timer != null) clearTimeout(timer) }
      }
      const connected = await lookup(true)
      if (!this.isCurrent(token)) throw new Error("SESSION_CANCELLED")
      const known = connected ?? await lookup(false)
      if (!this.isCurrent(token)) throw new Error("SESSION_CANCELLED")
      if (known) {
        logLine(connected ? "从系统现有连接恢复登记设备" : "按保存的 UUID 恢复登记设备")
        return { peripheral: known, adv: null, direct: true }
      }
      logLine("iOS 未返回已登记设备，回退到扫描：" + lookupIssues.join("；"))
    }
    let hit: { peripheral: any; adv: any } | null = null
    let staleShown = false
    const scanStats = { callbacks: 0, exactUUID: 0, namedModel: 0, serviceMatch: 0, nonConnectableTarget: 0, differentUUID: 0 }
    let lastTargetConnectable: boolean | null = null
    const scanEvidence = () => "扫描回调=" + scanStats.callbacks +
      "；登记UUID=" + scanStats.exactUUID + "；型号=" + scanStats.namedModel +
      "；Casio服务=" + scanStats.serviceMatch + "；不同UUID=" + scanStats.differentUUID +
      "；目标不可连接=" + scanStats.nonConnectableTarget + "；最近目标广播可连接=" + String(lastTargetConnectable)
    await this.stopScan()
    if (!this.isCurrent(token)) throw new Error("SESSION_CANCELLED")
    this.publish({ phase: "WAITING_FOR_SCAN", status: `${lookupIssues.length ? "已知设备未找到；" : ""}等待 ${target.family} 广播…`, stalePeripheralId: null })

    const lease = acquireScan((p: any, adv: any) => {
      if (!this.isCurrent(token) || hit) return
      scanStats.callbacks += 1
      const exact = samePeripheralId(p, rememberedId)
      const modelMatch = targetMatchesPeripheral(target, p, adv)
      const services = Array.isArray(adv?.serviceUUIDs) ? adv.serviceUUIDs : []
      const serviceMatch = services.some((uuid: unknown) => typeof uuid === "string" && normalizeUuid(uuid) === normalizeUuid(CASIO.WATCH_FEATURES_SERVICE))
      if (exact) scanStats.exactUUID += 1
      if (modelMatch) scanStats.namedModel += 1
      if (serviceMatch) scanStats.serviceMatch += 1
      if (!exact && !modelMatch && !serviceMatch) return
      lastTargetConnectable = typeof adv?.isConnectable === "boolean" ? adv.isConnectable : null
      if (!exact && (modelMatch || serviceMatch)) scanStats.differentUUID += 1
      if (adv?.isConnectable === false) {
        scanStats.nonConnectableTarget += 1
        return
      }
      if (!modelMatch && !exact) return
      if (rememberedId && !exact) {
        if (modelMatch && !staleShown) {
          staleShown = true
          this.publish({
            phase: "STALE_BINDING",
            status: `检测到 ${target.family}，但 iOS 设备身份已变化。请移除此手表后重新添加。`,
            stalePeripheralId: String(p?.id ?? "") || null,
          })
        }
        return
      }
      hit = { peripheral: p, adv }
    })
    this.scanLease = lease
    this.scanRunning = true

    try {
      await bleDeadline(lease.started, "启动蓝牙扫描", 6000)
      const deadline = Date.now() + 45000
      let lastProgress = 0
      while (!hit) {
        if (!this.isCurrent(token)) throw new Error("SESSION_CANCELLED")
        if (Date.now() >= deadline) {
          const message = staleShown ? "发现同型号但设备身份不同，请检查登记" :
            scanStats.nonConnectableTarget ? "收到目标广播，但系统标记为不可连接" :
            scanStats.callbacks === 0 ? "扫描期间未收到任何外设回调" : "未收到可匹配已登记手表的广播"
          const detail=message+"；"+scanEvidence()+(lookupIssues.length?"；"+lookupIssues.join("；"):"")
          if(target.module==="3506"&&registry.getWatch("3506").gbd200Enrolled&&!staleShown)throw new GbdPeripheralNotFound(detail)
          throw new Error(detail)
        }
        if (!staleShown && Date.now() - lastProgress >= 1000) {
          lastProgress = Date.now()
          this.publish({ status: "等待手表普通唤醒 · 剩余 " + Math.max(1, Math.ceil((deadline - Date.now()) / 1000)) + " 秒；扫描回调 " + scanStats.callbacks + "，登记UUID " + scanStats.exactUUID })
        }
        await wait(160)
      }
    } finally {
      logLine("BLE discovery · " + scanEvidence())
      await this.stopScan()
    }
    return { ...(hit as { peripheral: any; adv: any }), direct: false }
  }

  private async connectOnce(token: number, target: TargetWatch, p: any, adv: any, epoch: number, requireAncs: boolean, retainedVerified=false) {
    if (!this.isCurrent(token)) throw new Error("SESSION_CANCELLED")
    this.peripheral = p
    this.clearNativeEvidence()
    this.linkAlive = true
    this.publish({
      phase: "CONNECTING",
      status: `正在连接 ${target.family}…`,
      deviceName: advertName(p, adv) || target.family,
      peripheralId: String(p?.id ?? "") || null,
    })

    let invoked = false
    const startedAt = Date.now()
    const trace: string[] = []
    const note = (event: string) => {
      const state = p.isConnected
      trace.push(`${Date.now() - startedAt}ms ${event} state=${String(state)} (${typeof state})`)
      logLine("BLE connect · " + trace[trace.length - 1])
    }
    let connectedEvent = false
    let commandReturned = false
    let terminal = false
    p.onConnected = () => {
      if (!invoked || !this.isCurrent(token, p) || epoch !== this.linkEpoch) return
      connectedEvent = true
      this.confirmNative(p)
      note("onConnected")
    }
    let failConnect!: (error: any) => void
    const failed = new Promise<never>((_, reject) => { failConnect = reject })
    void failed.catch(() => {})
    const nativeLost=(error:any,isReconnecting:boolean)=>{
      if(!invoked||!this.isCurrent(token,p))return
      this.clearNativeEvidence()
      this.nativeReconnectPending=isReconnecting===true
      if(this.nativeConnect?.peripheral===p){this.nativeConnect.settled=true;this.nativeConnect=null}
      this.linkAlive=false
      this.linkEpoch+=1
      terminal=true
      const reason=error??Error("BLE disconnected")
      this.linkFailure=String(reason)
      this.rejectPending(reason)
      this.executor.reset(reason)
      this.disconnectSignal?.resolve()
      this.publish({connected:false,transportReady:false,protocolReady:false,ancsAuthorized:null,status:"BLE 已断开"})
      note("native loss: "+String(error)+"；reconnecting="+String(isReconnecting))
    }
    p.onConnectFailed = (error: any) => {
      if(!invoked||!this.isCurrent(token,p)||(this.nativeConfirmed&&this.view.phase==="READY"))return
      const reason=error??Error("BLE 连接失败")
      note("onConnectFailed: "+String(reason))
      failConnect(reason)
      nativeLost(reason,false)
    }
    p.onDisconnected = (error: any, isReconnecting: boolean) => nativeLost(error,isReconnecting)

    const signal = this.disconnectSignal
    const operation = Promise.resolve().then(() => {
      this.assertLink(epoch, p)
      this.currentLinkJournal = beginLinkJournal(p)
      invoked = true
      if(p.isConnected===true||retainedVerified){this.confirmNative(p);note("adopting already connected peripheral");return}
      note("connect invoked; requiresANCS="+String(requireAncs))
      return BluetoothCentralManager.connect(p, {
        requiresANCS: requireAncs,
        enableAutoReconnect: false,
        notifyOnConnection: requireAncs,
        notifyOnDisconnection: requireAncs,
      })
    })
    const pending: NativeConnectAttempt = { peripheral: p, settled: false, completion: Promise.resolve() }
    pending.completion = operation.then(() => {
      commandReturned = true
      if (this.isCurrent(token, p) && epoch === this.linkEpoch) {if(p.isConnected===true)this.confirmNative(p);note("connect Promise resolved")}
      // Promise resolution alone is not proof that the link is connected or cancelled.
    }, error => {
      pending.settled = true
      terminal = true
      if (this.isCurrent(token, p) && epoch === this.linkEpoch) note("connect Promise rejected: " + String(error))
      failConnect(error)
    })
    this.nativeConnect = pending
    const confirmation = async () => {
      const deadline = Date.now() + 20000
      while (Date.now() < deadline && !terminal) {
        this.assertLink(epoch, p)
        const state = p.isConnected
        // connect() resolves on successful connection according to the native API.
        // Missing status is not a negative status; GATT discovery must still succeed.
        if (invoked && (commandReturned || connectedEvent)) {
          note(state === true ? "connection confirmed" : "native connection accepted; verifying via GATT")
          pending.settled = true
          return
        }
        await wait(80)
      }
      note("confirmation ended")
      throw new Error("蓝牙连接未确认（20 秒内未达到已连接状态）")
    }
    try {
      await Promise.race([
        confirmation(),
        failed,
        ...(signal ? [signal.promise.then(() => { throw new Error("连接已取消或外设断开") })] : []),
      ])
      this.assertLink(epoch, p)
    } catch (e) {
      if (this.isCurrent(token, p)) {
        throw new Error(String(e) + "；" + trace.join("；"))
      }
      throw e
    } finally { terminal = true }
    if (this.nativeConnect === pending && this.nativeConfirmed) this.nativeConnect = null
    if (!this.isCurrent(token, p)) throw new Error("SESSION_CANCELLED")
    this.publish({ connected: this.nativeConfirmed, status: `原生连接已接受；只读核验 ${target.family} GATT…` })
    this.refreshAncsAuthorization(target.module)
  }

  private discoverySignature(items:any):string {
    return Array.isArray(items)?JSON.stringify(items.map(x=>normalizeUuid(String(x?.uuid??""))).sort()):"[]"
  }
  private discoverServicesBarrier(p: any, serviceUUIDs: string[], timeoutMs = 7000): Promise<any[]> {
    return new Promise<any[]>((resolve, reject) => {
      let settled = false
      let timer: any = null
      const previous = p.onDiscoverServices
      const before=this.discoverySignature(p.services)
      let issued=false,returned=false,callbackResult:any[]|null=null
      const finish = (error: any, services: any[] | null | undefined) => {
        if (settled) return
        settled = true
        if (timer != null) clearTimeout(timer)
        if (p.onDiscoverServices === handler) p.onDiscoverServices = previous ?? null
        if (error) reject(error); else resolve(Array.isArray(services)?services:[])
      }
      const handler = (error: any, services: any[] | null) => {
        if (settled||!issued) return
        if(error){finish(error,null);return}
        if(Array.isArray(services)){
          callbackResult=services
          if(returned||(this.nativeConfirmed&&this.peripheral===p&&p.isConnected===true))finish(null,services)
        }
      }
      p.onDiscoverServices = handler
      timer = setTimeout(() => finish(new Error("发现服务超时"), null), timeoutMs)
      void this.disconnectSignal?.promise.then(() => finish(new Error("发现服务已取消"), null))
      try {
        issued=true
        Promise.resolve(serviceUUIDs.length?p.discoverServices(serviceUUIDs):p.discoverServices()).then(() => {
          returned=true
          if(callbackResult!==null){finish(null,callbackResult);return}
          const current = Array.isArray(p.services)?p.services:[]
          const wanted = new Set(serviceUUIDs.map(normalizeUuid))
          const matches=current.length>0&&(!wanted.size||current.some((s:any)=>wanted.has(normalizeUuid(s.uuid))))
          const confirmed=this.nativeConfirmed&&this.peripheral===p&&p.isConnected===true
          if(matches&&(confirmed||this.discoverySignature(current)!==before))finish(null,current)
        }).catch((e: any) => finish(e, null))
      } catch (e) { finish(e, null) }
    })
  }

  private discoverCharacteristicsBarrier(p: any, service: any, uuids: string[], timeoutMs = 7000): Promise<any[]> {
    return new Promise<any[]>((resolve, reject) => {
      let settled = false
      let timer: any = null
      const previous = p.onDiscoverCharacteristics
      const before=this.discoverySignature(service.characteristics)
      let issued=false,returned=false,callbackResult:any[]|null=null
      const finish = (error: any, chars: any[] | null | undefined) => {
        if (settled) return
        settled = true
        if (timer != null) clearTimeout(timer)
        if (p.onDiscoverCharacteristics === handler) p.onDiscoverCharacteristics = previous ?? null
        if (error) reject(error); else resolve(Array.isArray(chars)?chars:[])
      }
      const handler = (error: any, chars: any[] | null) => {
        if (settled||!issued) return
        if(error){finish(error,null);return}
        if(Array.isArray(chars)){
          callbackResult=chars
          if(returned||(this.nativeConfirmed&&this.peripheral===p&&p.isConnected===true))finish(null,chars)
        }
      }
      p.onDiscoverCharacteristics = handler
      timer = setTimeout(() => finish(new Error("发现特征超时"), null), timeoutMs)
      void this.disconnectSignal?.promise.then(() => finish(new Error("发现特征已取消"), null))
      try {
        issued=true
        Promise.resolve(p.discoverCharacteristics(service, uuids)).then(() => {
          returned=true
          if(callbackResult!==null){finish(null,callbackResult);return}
          const current = service.characteristics ?? []
          const have2C = current.some((c: any) => normalizeUuid(c.uuid) === normalizeUuid(CASIO.READ_REQUEST_2C))
          const have2D = current.some((c: any) => normalizeUuid(c.uuid) === normalizeUuid(CASIO.ALL_FEATURES_2D))
          const confirmed=this.nativeConfirmed&&this.peripheral===p&&p.isConnected===true
          if(have2C&&have2D&&(confirmed||this.discoverySignature(current)!==before))finish(null,current)
        }).catch((e: any) => finish(e, null))
      } catch (e) { finish(e, null) }
    })
  }

  private async discoverGatt(token: number) {
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    this.publish({ phase: "DISCOVERING", status: "正在发现 Casio GATT…" })
    this.characteristics.clear()
    this.subscriptions.clear()
    this.last2DResponses = []
    const services = await this.discoverServicesBarrier(p, [CASIO.WATCH_FEATURES_SERVICE])
    if (!this.isCurrent(token, p)) throw new Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)
    if(services.length>0){
      const owner=this.persistentGbd
      if(owner?.peripheral===p&&!owner.link.confirmGatt(owner.link.snapshot().generation))throw Error("原生连接已结束")
      this.confirmNative(p)
    }
    const service = services.find((s: any) => normalizeUuid(s.uuid) === normalizeUuid(CASIO.WATCH_FEATURES_SERVICE))
    if (!service) throw new Error("缺少 WATCH_FEATURES_SERVICE")
    if(!this.nativeConfirmed)throw Error("未取得本次 GATT 连接证据")
    const required = [CASIO.READ_REQUEST_2C, CASIO.ALL_FEATURES_2D, CASIO.DATA_REQUEST_SP_23, CASIO.CONVOY_24, CASIO.NOTIFICATION_30]
    const chars = await this.discoverCharacteristicsBarrier(p, service, required)
    if (!this.isCurrent(token, p)) throw new Error("SESSION_CANCELLED")
    this.assertLink(epoch, p)
    for (const char of chars) this.characteristics.set(normalizeUuid(char.uuid), char)
    if (!this.getCharacteristic(CASIO.READ_REQUEST_2C) || !this.getCharacteristic(CASIO.ALL_FEATURES_2D)) {
      throw new Error("GATT 不完整：缺少 Casio 2C/2D")
    }
    await this.subscribe(CASIO.ALL_FEATURES_2D)
    this.assertLink(epoch, p)
    this.publish({ transportReady: true, status: "BLE / 2C2D transport READY" })
  }

  private async resetTransport(error: any) {
    const p = this.peripheral
    this.linkAlive = false
    this.linkEpoch += 1
    this.executor.reset(error)
    this.rejectPending(error)
    this.characteristics.clear()
    this.subscriptions.clear()
    this.customNotifyHandlers.clear()
    this.last2DResponses = []
    this.peripheral = null
    this.disconnectSignal?.resolve()
    this.disconnectSignal = null
    this.publish({ connected: false, transportReady: false, protocolReady: false, ancsAuthorized: null })
    this.retireLink(p)
    this.clearNativeEvidence()
    this.deferredWrite = null
    await bleDeadline(this.cleanup.recover(), "释放本地连接", 8000)
  }

  onTransportAbort(handler: (error: any) => void): () => void {
    this.transportAborts.add(handler)
    return () => { this.transportAborts.delete(handler) }
  }

  private rejectPending(error: any) {
    const handlers = [...this.transportAborts]
    this.transportAborts.clear()
    for (const abort of handlers) { try { abort(error) } catch (e) { logError("transport abort", e) } }
    while (this.pendingFeatureRequests.length) {
      const item = this.pendingFeatureRequests.shift()!
      if (item.timer != null) clearTimeout(item.timer)
      item.reject(error)
    }
    while (this.responseWaiters.length) {
      const item = this.responseWaiters.shift()!
      if (item.timer != null) clearTimeout(item.timer)
      item.reject(error)
    }
  }

  getCharacteristic(uuid: string): any | null {
    return this.characteristics.get(normalizeUuid(uuid)) ?? null
  }

  private makeNotifyHandler(uuid: string, epoch: number, p: any) {
    return (error: any, value: any) => {
      if (!this.linkAlive || epoch !== this.linkEpoch || p !== this.peripheral) return
      if (error) {
        const reason = new Error("NOTIFY " + uuid + "：" + String(error))
        logError("通知失败", reason)
        this.abortLink(reason, epoch, p)
        return
      }
      if (!value) return
      const bytes = value.toIntArray()
      logLine(`RX ${uuid} · ${bytes.length} bytes`)
      if (uuid === normalizeUuid(CASIO.ALL_FEATURES_2D)) {
        this.last2DResponses.push({ at: Date.now(), bytes })
        if (this.last2DResponses.length > 120) this.last2DResponses.shift()
        this.dispatch2D(bytes)
      }
      const handlers = this.customNotifyHandlers.get(uuid)
      if (handlers) {
        for (const handler of handlers) {
          try { handler(bytes) } catch (e) { logError(`notify handler ${uuid}`, e) }
        }
      }
    }
  }

  async subscribe(uuid: string, handler?: (bytes: number[]) => void) {
    const normalized = normalizeUuid(uuid)
    const char = this.getCharacteristic(normalized)
    if (!char) throw new Error(`找不到特征 ${normalized}`)
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    if (!hasProperty(char, "notify") && !hasProperty(char, "indicate")) throw new Error(`${normalized} 不支持 notify/indicate`)
    if (handler) {
      let handlers = this.customNotifyHandlers.get(normalized)
      if (!handlers) { handlers = new Set(); this.customNotifyHandlers.set(normalized, handlers) }
      handlers.add(handler)
    }
    if (this.subscriptions.has(normalized)) return
    try {
      this.assertLink(epoch, p)
      await this.nativeIO(() => p.subscribe(char, this.makeNotifyHandler(normalized, epoch, p)), "订阅特征")
      this.assertLink(epoch, p)
      this.subscriptions.add(normalized)
    } catch (e) {
      if (handler && epoch === this.linkEpoch && p === this.peripheral) this.customNotifyHandlers.get(normalized)?.delete(handler)
      throw e
    }
  }

  async unsubscribe(uuid: string, handler?: (bytes: number[]) => void) {
    const normalized = normalizeUuid(uuid)
    if (handler) this.customNotifyHandlers.get(normalized)?.delete(handler)
    const handlers = this.customNotifyHandlers.get(normalized)
    if (handlers && handlers.size > 0) return
    this.customNotifyHandlers.delete(normalized)
    if (!this.subscriptions.has(normalized)) return
    const char = this.getCharacteristic(normalized)
    const p = this.peripheral, epoch = this.linkEpoch
    if (char && p && this.linkAlive) {
      try { await this.nativeIO(() => p.unsubscribe(char), "取消订阅") } catch (e) { logError("BLE unsubscribe", e) }
    }
    if (epoch === this.linkEpoch && p === this.peripheral) this.subscriptions.delete(normalized)
  }

  private dispatch2D(bytes: number[]) {
    for (let i = 0; i < this.pendingFeatureRequests.length; i++) {
      const pending = this.pendingFeatureRequests[i]
      if (!featureRequestMatches(pending.request, bytes)) continue
      this.pendingFeatureRequests.splice(i, 1)
      if (pending.timer != null) clearTimeout(pending.timer)
      pending.resolve(normalizeFeatureResponse(bytes))
      break
    }
    for (let i = this.responseWaiters.length - 1; i >= 0; i--) {
      const waiter = this.responseWaiters[i]
      if (!waiter.match(bytes)) continue
      this.responseWaiters.splice(i, 1)
      if (waiter.timer != null) clearTimeout(waiter.timer)
      waiter.resolve(bytes)
    }
    const event = normalizeFeatureResponse(bytes)
    if(this.view.module==="3516"&&event.length>=2&&this.linkAlive){
      const p=this.peripheral,epoch=this.linkEpoch
      if(event[0]===0x47&&event[1]===1)this.dwhSetupCompleteEpoch=epoch
      const ack=event[0]===0x49&&event[1]===0?[0x49,1]:
        event[0]===0x47&&event[1]===2&&this.dwhSetupActiveEpoch===epoch?[0,1]:null
      if(ack){
        const char=this.getCharacteristic(CASIO.ALL_FEATURES_2D)
        if(char){
          const mode=hasProperty(char,"write")?"withResponse":"withoutResponse"
          void this.writeNative(()=>p.writeValue(char,Data.fromIntArray(ack),mode),"DW-H5600 connection ACK",8000)
            .catch(e=>{this.abortLink(e,epoch,p);logError("DW-H5600 connection ACK",e)})
        }
      }
    }
    if (event.length === 2 && event[0] === FEATURE.ALERT_LEVEL && event[1] === 0x02 && this.currentTarget()?.module === "3506" && this.view.phase === "READY" && this.isProtocolReady()) {
      void handleGbdPhoneFinder(this).catch(e => logError("查找手机", e))
    }
    if (bytes[0] === FEATURE.CURRENT_TIME_MANAGER && bytes[1] === 0x00 && this.dwhSetupActiveEpoch!==this.linkEpoch) {
      const target = this.currentTarget()
      if (target && this.isTransportReady()) {
        try { this.timeRequestHandler?.(target) } catch (_) {}
      }
    }
  }

  runProtocol<T>(name: string, operation: () => Promise<T>): Promise<T> {
    if (!this.isTransportReady()) return Promise.reject(new Error("BLE transport 尚未 READY"))
    const p = this.peripheral, epoch = this.linkEpoch
    return this.executor.run(name, async () => {
      this.assertLink(epoch, p)
      const result = await operation()
      this.assertLink(epoch, p)
      if (this.deferredWrite) await this.deferredWrite
      this.assertLink(epoch, p)
      return result
    })
  }

  // Only module 3516 needs asynchronous connection-check ACKs. Serialize its
  // native writes without holding the protocol response wait or changing GBD-200.
  private writeNative<T>(op:()=>Promise<T>,label:string,ms=8000):Promise<T>{
    if(this.view.module!=="3516")return this.nativeIO(op,label,ms)
    const p=this.peripheral,epoch=this.linkEpoch
    if(this.dwhWriteEpoch!==epoch){this.dwhWriteEpoch=epoch;this.dwhWriteTail=Promise.resolve()}
    const run=async()=>{this.assertLink(epoch,p);return this.nativeIO(op,label,ms)}
    const result=this.dwhWriteTail.then(run,run)
    this.dwhWriteTail=result.then(()=>undefined,()=>undefined)
    return result
  }

  // Send a request whose completion is a different unsolicited protocol event.
  // In particular, first-pair WATCH_CONDITION can finish with 47 01, not a 28 reply.
  async sendFeatureRequest(request: number[], label: string, timeoutMs = 8000): Promise<void> {
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    const char = this.getCharacteristic(CASIO.READ_REQUEST_2C)
    if (!char) throw new Error("找不到 Casio 2C")
    if (this.deferredWrite) await this.deferredWrite
    await this.subscribe(CASIO.ALL_FEATURES_2D)
    this.assertLink(epoch, p)
    const canWOR = hasProperty(char, "writeWithoutResponse")
    const canWR = hasProperty(char, "write")
    if (!canWOR && !canWR) throw new Error("Casio 2C 不可写")
    await this.writeNative(() => p.writeValue(char, Data.fromIntArray(request), canWOR ? "withoutResponse" : "withResponse"), label, timeoutMs)
    this.assertLink(epoch, p)
  }

  async requestFeature(request: number[], label: string, timeoutMs = 5000): Promise<number[]> {
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    const requestChar = this.getCharacteristic(CASIO.READ_REQUEST_2C)
    if (!requestChar) throw new Error("找不到 Casio 2C")
    if (this.deferredWrite) await this.deferredWrite
    await this.subscribe(CASIO.ALL_FEATURES_2D)
    this.assertLink(epoch, p)
    const canWR = hasProperty(requestChar, "write")
    const canWOR = hasProperty(requestChar, "writeWithoutResponse")
    if (!canWR && !canWOR) throw new Error("Casio 2C 不可写")
    const writeType = canWR ? "withResponse" : "withoutResponse"
    const sentAt=Date.now()
    let pending!: PendingFeatureRequest
    const response = new Promise<number[]>((resolve, reject) => {
      pending = { request: [...request], label, resolve, reject, timer: null }
      pending.timer = setTimeout(() => {
        const idx = this.pendingFeatureRequests.indexOf(pending)
        if (idx >= 0) this.pendingFeatureRequests.splice(idx, 1)
        const observed=label.includes("GBD-200")?this.last2DResponses.filter(item=>item.at>=sentAt).slice(-16).map(item=>normalizeFeatureResponse(item.bytes).slice(0,2).map(b=>b.toString(16).padStart(2,"0")).join(" ")):[]
        reject(new Error(`${label} timeout${label.includes("GBD-200")?"；等待期间 RX 特征头："+(observed.join(", ")||"无"):""}`))
      }, timeoutMs)
      this.pendingFeatureRequests.push(pending)
    })
    logLine(`TX 2C ${label} · ${bytesToHex(request)}`)
    // Attach the response rejection handler immediately, including during the native write.
    try {
      const [, bytes] = await Promise.all([
        this.writeNative(() => p.writeValue(requestChar, Data.fromIntArray(request), writeType), label + " 写入", timeoutMs),
        response,
      ])
      this.assertLink(epoch, p)
      return bytes
    } catch (e) {
      // Late replies cannot be correlated to a later request of the same feature.
      this.abortLink(e, epoch, p)
      throw e
    } finally {
      const idx = this.pendingFeatureRequests.indexOf(pending)
      if (idx >= 0) this.pendingFeatureRequests.splice(idx, 1)
      if (pending.timer != null) clearTimeout(pending.timer)
    }
  }

  waitForResponse(label: string, match: (bytes: number[]) => boolean, timeoutMs: number, since = 0): Promise<number[]> {
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    for (let i = this.last2DResponses.length - 1; i >= 0; i--) {
      const item = this.last2DResponses[i]
      if (item.at < since) break
      if (match(item.bytes)) return Promise.resolve(item.bytes)
    }
    return new Promise<number[]>((resolve, reject) => {
      const waiter: ResponseWaiter = { label, match, resolve, reject, timer: null }
      waiter.timer = setTimeout(() => {
        const idx = this.responseWaiters.indexOf(waiter)
        if (idx >= 0) this.responseWaiters.splice(idx, 1)
        const observed=label.includes("GBD-200")?this.last2DResponses.filter(item=>item.at>=since).slice(-16).map(item=>normalizeFeatureResponse(item.bytes).slice(0,2).map(b=>b.toString(16).padStart(2,"0")).join(" ")):[]
        const error = new Error(`${label} timeout${label.includes("GBD-200")?"；等待期间 RX 特征头："+(observed.join(", ")||"无"):""}`)
        this.abortLink(error, epoch, p)
        reject(error)
      }, timeoutMs)
      this.responseWaiters.push(waiter)
    })
  }

  async write2D(bytes: number[], label: string, awaitWrite = true) {
    const char = this.getCharacteristic(CASIO.ALL_FEATURES_2D)
    if (!char) throw new Error("找不到 Casio 2D")
    const canWR = hasProperty(char, "write")
    const canWOR = hasProperty(char, "writeWithoutResponse")
    if (!canWR && !canWOR) throw new Error("Casio 2D 不可写")
    const type = canWR ? "withResponse" : "withoutResponse"
    logLine(`TX 2D ${label} · ${bytes.length} bytes`)
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    if (this.deferredWrite) await this.deferredWrite
    this.assertLink(epoch, p)
    const op = this.writeNative<void>(() => p.writeValue(char, Data.fromIntArray(bytes), type), label)
    if (awaitWrite) { await op; this.assertLink(epoch, p) }
    else {
      const tracked = op.catch(e => { this.abortLink(e, epoch, p); throw e })
      this.deferredWrite = tracked
      void tracked.then(() => { if (this.deferredWrite === tracked) this.deferredWrite = null }, e => logError(`non-blocking ${label}`, e))
    }
  }

  async writeCharacteristic(uuid: string, bytes: number[], label: string) {
    const char = this.getCharacteristic(uuid)
    if (!char) throw new Error(`找不到特征 ${normalizeUuid(uuid)}`)
    const canWR = hasProperty(char, "write")
    const canWOR = hasProperty(char, "writeWithoutResponse")
    if (!canWR && !canWOR) throw new Error(`${normalizeUuid(uuid)} 不可写`)
    const type = canWR ? "withResponse" : "withoutResponse"
    logLine(`TX ${normalizeUuid(uuid)} ${label} · ${bytes.length} bytes`)
    const p = this.peripheral, epoch = this.linkEpoch
    this.assertLink(epoch, p)
    if (this.deferredWrite) await this.deferredWrite
    this.assertLink(epoch, p)
    await this.writeNative(() => p.writeValue(char, Data.fromIntArray(bytes), type), label)
    this.assertLink(epoch, p)
  }

  async refreshRssi(): Promise<number | null> {
    if (!this.peripheral || !this.view.connected || !this.linkAlive) return null
    try {
      const p = this.peripheral, epoch = this.linkEpoch
      const rssi: number = await bleDeadline(Promise.resolve(p.readRSSI()) as Promise<number>, "RSSI 读取", 2500)
      this.assertLink(epoch, p)
      this.publish({ rssi })
      return rssi
    } catch (_) { return null }
  }

  // ANCS is a native authorization property, not a GATT/RSSI request.
  refreshAncsAuthorization(module?: WatchModule): boolean | null {
    if (module != null && this.view.module !== module) return null
    if (!this.peripheral || !this.nativeConfirmed || !this.view.connected) return null
    const authorized=this.nativeAncs(this.peripheral)
    if (authorized !== this.view.ancsAuthorized) {
      if(!this.linkAlive&&this.view.phase==="FAILED"){
        const status=authorized===true?"ANCS 已授权":authorized===false?"ANCS 未授权":"ANCS 授权未知"
        this.publish({ancsAuthorized:authorized,status:status+"；卡西欧协议已暂停："+(this.linkFailure??"")})
      }else this.publish({ancsAuthorized:authorized})
    }
    return authorized
  }

  private async readIdentityDirect(): Promise<SessionIdentity> {
    const version = await this.requestFeature([FEATURE.VERSION_INFORMATION], "Version 0x20")
    const name = await this.requestFeature([FEATURE.WATCH_NAME], "Watch Name 0x23")
    const module = await this.requestFeature([FEATURE.MODULE_ID], "Module ID 0x26")
    return {
      watchName: decodeFeatureText(name, FEATURE.WATCH_NAME),
      versionHex: featureHex(version, FEATURE.VERSION_INFORMATION),
      moduleHex: featureHex(module, FEATURE.MODULE_ID),
    }
  }
}

function featurePayloadOffset(bytes: number[], feature: number): number {
  if (bytes[0] === feature) return 1
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0x81 && bytes[2] === feature) return 3
  return 0
}

function decodeFeatureText(bytes: number[], feature: number): string {
  const start = featurePayloadOffset(bytes, feature)
  const payload = bytes.slice(start)
  const zero = payload.indexOf(0)
  const trimmed = zero >= 0 ? payload.slice(0, zero) : payload
  return trimmed.filter(b => b >= 0x20 && b <= 0x7e).map(b => String.fromCharCode(b)).join("") || "--"
}

function featureHex(bytes: number[], feature: number): string {
  const start = featurePayloadOffset(bytes, feature)
  return bytesToHex(bytes.slice(start)) || "--"
}

const session = new WatchSessionController()
type CasioTimeZoneEntry = { city: string; zone: string; rule: number }

type ResolvedCasioTimeZone = {
  sourceZone: string
  casioZone: string
  city: string
  standardOffsetQuarterHours: number
  dstOffsetQuarterHours: number
  dstRule: number
  inDst: boolean
  signature: string
}

// Ported from gshock_api CasioTimeZoneHelper.TIME_ZONE_TABLE. The Driver uses
// this only to encode DW-H5600's StandardProtocol time transaction.
const CASIO_TIME_ZONES: ReadonlyArray<CasioTimeZoneEntry> = [
  { city: "BAKER ISLAND", zone: "UTC-12", rule: 0x00 },
  { city: "MARQUESAS ISLANDS", zone: "Pacific/Marquesas", rule: 0xDA },
  { city: "POGO POGO", zone: "Pacific/Pago_Pago", rule: 0x00 },
  { city: "HONOLULU", zone: "Pacific/Honolulu", rule: 0x00 },
  { city: "ANCHORAGE", zone: "America/Anchorage", rule: 0x01 },
  { city: "LOS ANGELES", zone: "America/Los_Angeles", rule: 0x01 },
  { city: "DENVER", zone: "America/Denver", rule: 0x01 },
  { city: "CHICAGO", zone: "America/Chicago", rule: 0x01 },
  { city: "NEW YORK", zone: "America/New_York", rule: 0x01 },
  { city: "HALIFAX", zone: "America/Halifax", rule: 0x01 },
  { city: "ST.JOHN'S", zone: "America/St_Johns", rule: 0x01 },
  { city: "RIO DE JANEIRO", zone: "America/Sao_Paulo", rule: 0x00 },
  { city: "F.DE NORONHA", zone: "America/Noronha", rule: 0x00 },
  { city: "PRAIA", zone: "Atlantic/Cape_Verde", rule: 0x00 },
  { city: "UTC", zone: "UTC", rule: 0x00 },
  { city: "LONDON", zone: "Europe/London", rule: 0x02 },
  { city: "PARIS", zone: "Europe/Paris", rule: 0x02 },
  { city: "ATHENS", zone: "Europe/Athens", rule: 0x02 },
  { city: "JEDDAH", zone: "Asia/Riyadh", rule: 0x00 },
  { city: "JERUSALEM", zone: "Asia/Jerusalem", rule: 0x2A },
  { city: "TEHRAN", zone: "Asia/Tehran", rule: 0x2B },
  { city: "DUBAI", zone: "Asia/Dubai", rule: 0x00 },
  { city: "KABUL", zone: "Asia/Kabul", rule: 0x00 },
  { city: "KARACHI", zone: "Asia/Karachi", rule: 0x00 },
  { city: "DELHI", zone: "Asia/Kolkata", rule: 0x00 },
  { city: "KATHMANDU", zone: "Asia/Kathmandu", rule: 0x00 },
  { city: "DHAKA", zone: "Asia/Dhaka", rule: 0x00 },
  { city: "YANGON", zone: "Asia/Yangon", rule: 0x00 },
  { city: "BANGKOK", zone: "Asia/Bangkok", rule: 0x00 },
  { city: "HONG KONG", zone: "Asia/Hong_Kong", rule: 0x00 },
  { city: "PYONGYANG", zone: "Asia/Pyongyang", rule: 0x00 },
  { city: "EUCLA", zone: "Australia/Eucla", rule: 0x00 },
  { city: "TOKYO", zone: "Asia/Tokyo", rule: 0x00 },
  { city: "ADELAIDE", zone: "Australia/Adelaide", rule: 0x04 },
  { city: "SYDNEY", zone: "Australia/Sydney", rule: 0x04 },
  { city: "LORD HOWE ISLAND", zone: "Australia/Lord_Howe", rule: 0x12 },
  { city: "NOUMEA", zone: "Pacific/Noumea", rule: 0x00 },
  { city: "WELLINGTON", zone: "Pacific/Auckland", rule: 0x05 },
  { city: "CHATHAM ISLANDS", zone: "Pacific/Chatham", rule: 0x17 },
  { city: "NUKUALOFA", zone: "Pacific/Tongatapu", rule: 0x00 },
  { city: "KIRITIMATI", zone: "Pacific/Kiritimati", rule: 0x00 },
  { city: "CASABLANCA", zone: "Africa/Casablanca", rule: 0x0F },
  { city: "BEIRUT", zone: "Asia/Beirut", rule: 0x0C },
  { city: "NORFOLK ISLAND", zone: "Pacific/Norfolk", rule: 0x04 },
  { city: "EASTER ISLAND", zone: "Pacific/Easter", rule: 0x1C },
  { city: "HAVANA", zone: "America/Havana", rule: 0x15 },
  { city: "SANTIAGO", zone: "America/Santiago", rule: 0x1B },
  { city: "ASUNCION", zone: "America/Asuncion", rule: 0x09 },
  { city: "PONTA DELGADA", zone: "Atlantic/Azores", rule: 0x02 },
]

const CASIO_TIME_ZONE_ALIASES: Readonly<Record<string, string>> = {
  "Asia/Singapore": "Asia/Hong_Kong",
  "Asia/Shanghai": "Asia/Hong_Kong",
  "Asia/Macau": "Asia/Hong_Kong",
  "Asia/Taipei": "Asia/Hong_Kong",
  "Asia/Ho_Chi_Minh": "Asia/Bangkok",
  "Europe/Berlin": "Europe/Paris",
  "Europe/Madrid": "Europe/Paris",
  "Europe/Rome": "Europe/Paris",
  "America/Toronto": "America/New_York",
}

function resolvedLocalTimeZoneName(): string {
  try {
    const intl = (globalThis as any).Intl
    const zone = intl?.DateTimeFormat?.().resolvedOptions?.().timeZone
    if (typeof zone === "string" && zone.trim()) return zone.trim()
  } catch (_) {}
  return "LOCAL"
}

function localOffsetMinutes(date: Date): number {
  return -date.getTimezoneOffset()
}

function offsetMinutesForZone(zone: string, date: Date): number | null {
  try {
    const intl = (globalThis as any).Intl
    if (!intl?.DateTimeFormat) return null
    const base = new Date(Math.floor(date.getTime() / 1000) * 1000)
    const fmt = new intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: false, hourCycle: "h23",
    })
    const parts = fmt.formatToParts(base)
    const values: Record<string, number> = {}
    for (const part of parts) {
      if (part.type === "literal") continue
      const n = Number(part.value)
      if (Number.isFinite(n)) values[part.type] = n
    }
    if (!["year", "month", "day", "hour", "minute", "second"].every(k => Number.isFinite(values[k]))) return null
    const asUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second)
    return Math.round((asUtc - base.getTime()) / 60000)
  } catch (_) {
    return null
  }
}

function equivalentCasioTimeZone(sourceZone: string, now: Date): CasioTimeZoneEntry | null {
  const alias = CASIO_TIME_ZONE_ALIASES[sourceZone]
  const exactZone = alias ?? sourceZone
  const exact = CASIO_TIME_ZONES.find(entry => entry.zone === exactZone)
  if (exact) return exact

  const future = new Date(now.getTime() + 182 * 24 * 60 * 60 * 1000)
  const localNow = localOffsetMinutes(now)
  const localFuture = localOffsetMinutes(future)
  for (const entry of CASIO_TIME_ZONES) {
    const a = offsetMinutesForZone(entry.zone, now)
    const b = offsetMinutesForZone(entry.zone, future)
    if (a === localNow && b === localFuture) return entry
  }
  return null
}

function resolveCasioTimeZone(now = new Date()): ResolvedCasioTimeZone {
  const sourceZone = resolvedLocalTimeZoneName()
  const entry = equivalentCasioTimeZone(sourceZone, now)
  const year = now.getFullYear()
  const jan = new Date(year, 0, 15, 12, 0, 0)
  const jul = new Date(year, 6, 15, 12, 0, 0)
  const janQuarter = Math.round(localOffsetMinutes(jan) / 15)
  const julQuarter = Math.round(localOffsetMinutes(jul) / 15)
  const currentQuarter = Math.round(localOffsetMinutes(now) / 15)
  const standardOffsetQuarterHours = Math.min(janQuarter, julQuarter)
  const dstOffsetQuarterHours = Math.abs(janQuarter - julQuarter)
  const inDst = dstOffsetQuarterHours > 0 && currentQuarter !== standardOffsetQuarterHours
  const dstRule = dstOffsetQuarterHours > 0 ? (entry?.rule ?? 0x00) : 0x00
  const casioZone = entry?.zone ?? sourceZone
  const city = casioZone.split("/").pop()?.split(":").pop()?.toUpperCase() || "UTC"
  const signature = `${sourceZone}|${currentQuarter}|${standardOffsetQuarterHours}|${dstOffsetQuarterHours}|${dstRule}|${inDst ? 1 : 0}`
  return { sourceZone, casioZone, city, standardOffsetQuarterHours, dstOffsetQuarterHours, dstRule, inDst, signature }
}



function dwh5600CurrentTimePacket(): number[] {
  const d = new Date()
  const year = d.getFullYear()
  // GShockAPI TimeEncoderPure uses Python datetime.weekday(): Monday=0 ... Sunday=6.
  const weekday = (d.getDay() + 6) % 7
  return [
    FEATURE.CURRENT_TIME,
    year & 0xff, (year >> 8) & 0xff,
    d.getMonth() + 1,
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    weekday,
    Math.floor((d.getMilliseconds() / 1000) * 256) & 0xff,
    0x01,
  ]
}

function encodeDwh5600WorldCity(cityNumber: number, zone: ResolvedCasioTimeZone): number[] {
  const bytes = new Array(19).fill(0) as number[]
  bytes[0] = FEATURE.WORLD_CITIES
  bytes[1] = cityNumber & 0xff
  const ascii = zone.city
  for (let i = 0; i < ascii.length && i + 2 < bytes.length; i++) {
    const c = ascii.charCodeAt(i)
    bytes[i + 2] = c >= 0x20 && c <= 0x7e ? c : 0x3f
  }
  return bytes
}

type Gbd200WireZone = {
  numberA: number
  numberB: number
  offset: number
  dstOffset: number
  dstRules: number
  dstSetting: number
  name: string
}

function localTimeZoneShortLabel(zoneName: string): string {
  try {
    const intl = (globalThis as any).Intl
    const parts = new intl.DateTimeFormat(undefined, { timeZone: zoneName === "LOCAL" ? undefined : zoneName, timeZoneName: "short" }).formatToParts(new Date())
    const label = String(parts.find((part: any) => part.type === "timeZoneName")?.value ?? "").toUpperCase()
    const ascii = label.replace(/[^A-Z0-9+_.:-]/g, "")
    if (ascii) return ascii.slice(0, 18)
  } catch (_) {}
  const fallback = zoneName.split("/").pop()?.toUpperCase().replace(/[^A-Z0-9+_.:-]/g, "") || "LOCAL"
  return fallback.slice(0, 18)
}

function gbd200HomeZone(zone: ResolvedCasioTimeZone): Gbd200WireZone {
  const hasDst = zone.dstOffsetQuarterHours !== 0
  const dstSetting = hasDst
    ? ((zone.inDst ? 0x01 : 0x00) | (zone.dstRule !== 0 ? 0x02 : 0x00))
    : 0x02 // Gadgetbridge CasioTimeZone.fromZoneId(): no transition => DST AUTO bit.
  return {
    numberA: 0,
    numberB: 0,
    offset: zone.standardOffsetQuarterHours & 0xff,
    dstOffset: zone.dstOffsetQuarterHours & 0xff,
    dstRules: zone.dstRule & 0xff,
    dstSetting,
    name: localTimeZoneShortLabel(zone.sourceZone),
  }
}

function decodeGbd200WorldZone(dstWatch: number[], dstSetting: number[], worldCity: number[], slot: number): Gbd200WireZone {
  if (dstWatch.length < 9) throw new Error(`GBD-200 DST Watch State response too short: ${dstWatch.length}`)
  if (dstSetting.length < 7 || dstSetting[1] !== slot) throw new Error(`GBD-200 DST Setting slot ${slot} invalid`)
  if (worldCity.length < 2 || worldCity[1] !== slot) throw new Error(`GBD-200 World City slot ${slot} invalid`)

  let dstState = 0
  let numberA = dstSetting[2] & 0xff
  let numberB = dstSetting[3] & 0xff
  if (dstWatch[1] === slot) {
    dstState = dstWatch[3] & 0xff
    numberA = dstWatch[5] & 0xff
    numberB = dstWatch[6] & 0xff
  } else if (dstWatch[2] === slot) {
    dstState = dstWatch[4] & 0xff
    numberA = dstWatch[7] & 0xff
    numberB = dstWatch[8] & 0xff
  }
  let name = ""
  for (let i = 2; i < worldCity.length; i++) {
    const b = worldCity[i] & 0xff
    if (b === 0) break
    if (b >= 0x20 && b <= 0x7e) name += String.fromCharCode(b)
  }
  return {
    numberA,
    numberB,
    offset: dstSetting[4] & 0xff,
    dstOffset: dstSetting[5] & 0xff,
    dstRules: dstSetting[6] & 0xff,
    dstSetting: dstState,
    name: name || "WORLD",
  }
}

function gbd200DstWatchStateFrame(home: Gbd200WireZone, world: Gbd200WireZone): number[] {
  return [
    FEATURE.DST_WATCH_STATE, 0x00, 0x01,
    home.dstSetting & 0xff, world.dstSetting & 0xff,
    home.numberA & 0xff, home.numberB & 0xff,
    world.numberA & 0xff, world.numberB & 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ]
}

function gbd200DstSettingFrame(slot: number, zone: Gbd200WireZone): number[] {
  return [FEATURE.DST_SETTING, slot & 0xff, zone.numberA & 0xff, zone.numberB & 0xff, zone.offset & 0xff, zone.dstOffset & 0xff, zone.dstRules & 0xff]
}

function gbd200WorldCityFrame(slot: number, zone: Gbd200WireZone): number[] {
  const out = new Array(20).fill(0) as number[]
  out[0] = FEATURE.WORLD_CITIES
  out[1] = slot & 0xff
  for (let i = 0; i < zone.name.length && i < 18; i++) {
    const c = zone.name.charCodeAt(i)
    out[i + 2] = c >= 0x20 && c <= 0x7e ? c : 0x3f
  }
  return out
}


type AutoTimeReason = "manual" | "connection-ready" | "watch-request" | "app-resume" | "periodic-check"
const AUTO_TIME_INTERVAL_MS = 24 * 60 * 60 * 1000
const AUTO_TIME_POLL_MS = 30 * 60 * 1000
let autoTimePollTimer: any = null
let autoTimeRunning = false

async function initializeGbd200(session: WatchSessionController, target: TargetWatch): Promise<ProtocolInitResult> {
  await initializeGbd200Protocol(session, !registry.getWatch(target.module).gbd200Enrolled)
  registry.patchWatch(target.module, { gbd200Enrolled: true })
  return { protocolReady: true, status: "GBD-200 应用协议 READY" }
}

async function syncGbd200HomeClock(session: WatchSessionController) {
  const dstWatch = await session.requestFeature([FEATURE.DST_WATCH_STATE, 0x00], "GBD-200 Time · DST Watch 1D 00")
  await session.requestFeature([FEATURE.DST_SETTING, 0x00], "GBD-200 Time · DST Setting 0")
  const worldDst = await session.requestFeature([FEATURE.DST_SETTING, 0x01], "GBD-200 Time · DST Setting 1")
  await session.requestFeature([FEATURE.WORLD_CITIES, 0x00], "GBD-200 Time · World City 0")
  const worldCity = await session.requestFeature([FEATURE.WORLD_CITIES, 0x01], "GBD-200 Time · World City 1")
  const home = gbd200HomeZone(resolveCasioTimeZone())
  const world = decodeGbd200WorldZone(dstWatch, worldDst, worldCity, 1)
  await session.write2D([0x21,0x00,0x01], "GBD-200 clock session open")
  await session.write2D(gbd200DstWatchStateFrame(home, world), "GBD-200 clock DST watch")
  await session.write2D(gbd200DstSettingFrame(0, home), "GBD-200 clock home DST")
  await session.write2D(gbd200DstSettingFrame(1, world), "GBD-200 clock world DST")
  await session.write2D(gbd200WorldCityFrame(0, home), "GBD-200 clock home city")
  await session.write2D(gbd200WorldCityFrame(1, world), "GBD-200 clock world city")
  await session.write2D([0x21,0x01,0x01], "GBD-200 clock session close A")
  await session.write2D([0x21,0x00,0x04], "GBD-200 clock session close B")
  await session.write2D([0x21,0x01,0x04], "GBD-200 clock session close C")
}

async function syncGbd200CurrentTime(session: WatchSessionController, reason: string) {
  if (!session.isProtocolReady()) throw new Error("GBD-200 应用协议尚未 READY")
  await session.write2D(currentTimePacket(), `GBD-200 Current Time · ${reason}`)
  await syncGbd200HomeClock(session)
}

async function syncDwh5600CurrentTime(session: WatchSessionController, reason: string) {
  const zone = resolveCasioTimeZone()
  logLine(`DW-H5600 TIME · ${reason} · ${zone.sourceZone} -> ${zone.casioZone}`)
  const dstState = await session.requestFeature([FEATURE.DST_WATCH_STATE, 0x00], "DW-H5600 DST Watch State")
  if (dstState.length <= 3) throw new Error("DW-H5600 DST Watch State 响应过短")
  const patchedDstState = [...dstState]
  patchedDstState[3] = (zone.inDst ? 0x01 : 0x00) | (zone.dstRule !== 0 ? 0x02 : 0x00)
  await session.write2D(patchedDstState, "DW-H5600 DST Watch State write")
  for (let city = 0; city < 2; city++) {
    const raw = await session.requestFeature([FEATURE.DST_SETTING, city], `DW-H5600 DST Setting ${city}`)
    if (raw.length <= 6) throw new Error(`DW-H5600 DST Setting ${city} 响应过短`)
    const patched = [...raw]
    if (city === 0) {
      patched[4] = zone.standardOffsetQuarterHours & 0xff
      patched[5] = zone.dstOffsetQuarterHours & 0xff
      patched[6] = zone.dstRule & 0xff
    }
    await session.write2D(patched, `DW-H5600 DST Setting write ${city}`)
  }
  for (let city = 0; city < 2; city++) {
    const raw = await session.requestFeature([FEATURE.WORLD_CITIES, city], `DW-H5600 World City ${city}`)
    await session.write2D(city === 0 ? encodeDwh5600WorldCity(city, zone) : raw, `DW-H5600 World City write ${city}`)
  }
  await session.write2D(dwh5600CurrentTimePacket(), `DW-H5600 Current Time · ${reason}`)
}

function utf8Bytes(text: string): number[] {
  const encoded = unescape(encodeURIComponent(text))
  const out: number[] = []
  for (let i = 0; i < encoded.length; i++) out.push(encoded.charCodeAt(i) & 0xff)
  return out
}

function truncateUtf8(text: string, maxBytes: number): number[] {
  const out: number[] = []
  for (const ch of text) {
    const bytes = utf8Bytes(ch)
    if (out.length + bytes.length > maxBytes) break
    out.push(...bytes)
  }
  return out
}

function notificationTimestamp15(d = new Date()): number[] {
  const pad = (n: number) => String(n).padStart(2, "0")
  return Array.from(`${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`).map(c => c.charCodeAt(0))
}

function appendCasioString(packet: number[], bytes: number[]) {
  packet.push(bytes.length & 0xff, (bytes.length >> 8) & 0xff, ...bytes)
}

function buildGbd200NotificationPacket(args: { id: number; category?: number; sender?: string; title?: string; subtitle?: string; message?: string; delete?: boolean; alert?: boolean }): number[] {
  const id = args.id >>> 0
  const arr: number[] = [
    id & 0xff, (id >>> 8) & 0xff, (id >>> 16) & 0xff, (id >>> 24) & 0xff,
    args.delete ? 0x02 : 0x00,
    args.alert === false ? 0x00 : 0x01,
    args.category ?? 0x00,
    ...notificationTimestamp15(),
  ]
  appendCasioString(arr, truncateUtf8(args.sender ?? "", 32))
  appendCasioString(arr, truncateUtf8(args.title ?? "", 32))
  appendCasioString(arr, truncateUtf8(args.subtitle ?? "", 64))
  appendCasioString(arr, truncateUtf8(args.message ?? "", 250))
  return arr.map(b => (~b) & 0xff)
}

function appendDwhLengthPrefixedBytes(packet: number[], bytes: number[]) {
  if (bytes.length > 255) throw new Error("DW-H5600 通知字段超过 255 bytes")
  packet.push(bytes.length & 0xff, 0x00, ...bytes)
}

type Dwh5600NotificationType = 0 | 1 | 2 | 3 | 4 | 5 | 6

function buildDwh5600NotificationPacket(args: { type?: Dwh5600NotificationType; app: string; title: string; shortText?: string; text: string; date?: Date }): number[] {
  const shortBytes = truncateUtf8(args.shortText ?? "", 40)
  const maxText = Math.max(0, 206 - shortBytes.length)
  const textBytes = truncateUtf8(args.text, Math.min(193, maxText))
  const clear: number[] = [0,0,0,0,0,1, args.type ?? 0, ...notificationTimestamp15(args.date ?? new Date())]
  appendDwhLengthPrefixedBytes(clear, truncateUtf8(args.app, 255))
  appendDwhLengthPrefixedBytes(clear, truncateUtf8(args.title, 255))
  appendDwhLengthPrefixedBytes(clear, shortBytes)
  appendDwhLengthPrefixedBytes(clear, textBytes)
  return clear.map(b => (b ^ 0xff) & 0xff)
}

let lastSentNotificationId: number | null = null
let notificationSequence = 0
function nextNotificationId(): number {
  notificationSequence = Math.max(notificationSequence + 1, Math.floor(Date.now() / 1000))
  return notificationSequence >>> 0
}

const WATCH_PROTOCOL_DRIVERS: Record<ProtocolDriverId, WatchProtocolDriver> = {
  gbd200: {
    id: "gbd200",
    initialize: initializeGbd200,
    syncTime: syncGbd200CurrentTime,
    sendNotification: async (s, input) => {
      const id = nextNotificationId()
      const packet = buildGbd200NotificationPacket({ id, sender: input.app, title: input.title, message: input.text, alert: true })
      await s.writeCharacteristic(CASIO.NOTIFICATION_30, packet, `GBD-200 notification id=${id}`)
      lastSentNotificationId = id
      return { id }
    },
    deleteNotification: async (s, id) => {
      const packet = buildGbd200NotificationPacket({ id, delete: true, alert: true })
      await s.writeCharacteristic(CASIO.NOTIFICATION_30, packet, `GBD-200 delete notification id=${id}`)
      if (lastSentNotificationId === id) lastSentNotificationId = null
    },
  },
  dwh5600: {
    id: "dwh5600",
    initialize: async () => ({ protocolReady: false, status: "DW-H5600 transport READY；已实现功能按 Driver 独立可用" }),
    syncTime: syncDwh5600CurrentTime,
    sendNotification: async (s, input) => {
      const packet = buildDwh5600NotificationPacket({ app: input.app, title: input.title, text: input.text })
      await s.writeCharacteristic(CASIO.NOTIFICATION_30, packet, "DW-H5600 app notification")
      return { id: null }
    },
  },
}

function protocolDriverFor(target: TargetWatch): WatchProtocolDriver {
  return WATCH_PROTOCOL_DRIVERS[target.protocolDriver]
}

type GbdAlarm = { enabled: boolean; snooze: boolean; hour: number; minute: number }
type GbdBasicSettings = { time24h: boolean; autoLight: boolean; keyVibration: boolean; operatingSounds: boolean }
type GbdHourlySample = { hour: number; steps: number | null; calories: number | null }
type GbdActivitySummary = { steps: number; calories: number; at: string; historicSamples: number; hourly: GbdHourlySample[]; warnings: string[]; wireHours?:GbdWireHours; clockEvidence?:GbdClockEvidence }

function parseAlarms(a15: number[], a16: number[]): GbdAlarm[] {
  const out: GbdAlarm[] = []
  for (let i = 0; i < 4; i++) {
    const data = i === 0 ? a15 : a16
    const idx = i === 0 ? 1 : 1 + 4 * (i - 1)
    if (data.length < idx + 4) throw new Error(`闹钟 ${i + 1} 响应长度不足`)
    const hour = data[idx+2] & 0xff, minute = data[idx+3] & 0xff
    if (hour > 23 || minute > 59) throw new Error(`GBD-200 闹钟 ${i + 1} 时间无效`)
    out.push({ enabled: (data[idx] & 0x40) !== 0, snooze: (data[idx] & 0x10) !== 0, hour, minute })
  }
  return out
}

async function readGbd200Alarms(s: WatchSessionController): Promise<GbdAlarm[]> {
  const a15 = await s.requestFeature([FEATURE.SETTING_FOR_ALM], "Read alarms 0x15")
  const a16 = await s.requestFeature([FEATURE.SETTING_FOR_ALM2], "Read alarms 0x16")
  return parseAlarms(a15, a16)
}

function patchGbdAlarmFrames(a15: number[], a16: number[], alarms: GbdAlarm[]): [number[], number[]] {
  if (alarms.length !== 4 || a15[0] !== FEATURE.SETTING_FOR_ALM || a16[0] !== FEATURE.SETTING_FOR_ALM2)
    throw new Error("GBD-200 闹钟帧无效")
  const existing = parseAlarms(a15,a16)
  const data1 = [...a15], data2 = [...a16]
  alarms.forEach((alarm, i) => {
    if (!Number.isInteger(alarm.hour) || alarm.hour < 0 || alarm.hour > 23 ||
        !Number.isInteger(alarm.minute) || alarm.minute < 0 || alarm.minute > 59)
      throw new Error("闹钟时间无效")
    const frame = i === 0 ? data1 : data2
    const offset = i === 0 ? 1 : 1 + (i - 1) * 4
    if (alarm.enabled !== existing[i].enabled || alarm.snooze !== existing[i].snooze) {
      frame[offset] = (frame[offset] & ~0x50) | (alarm.enabled ? 0x40 : 0) | (alarm.snooze ? 0x10 : 0)
    }
    frame[offset + 2] = alarm.hour
    frame[offset + 3] = alarm.minute
  })
  return [data1,data2]
}
async function writeGbd200Alarms(s: WatchSessionController, alarms: GbdAlarm[]) {
  const a15 = await s.requestFeature([FEATURE.SETTING_FOR_ALM], "Read original alarms 0x15")
  const a16 = await s.requestFeature([FEATURE.SETTING_FOR_ALM2], "Read original alarms 0x16")
  const [data1,data2] = patchGbdAlarmFrames(a15,a16,alarms)
  if (data1.some((b,i) => b !== a15[i])) await s.write2D(data1, "Set alarms 0x15")
  if (data2.some((b,i) => b !== a16[i])) await s.write2D(data2, "Set alarms 0x16")
}

function parseBasicSettings(bytes: number[]): GbdBasicSettings {
  if (bytes.length < 11 || bytes[0] !== FEATURE.SETTING_FOR_BASIC) throw new Error("0x13 Basic Settings 响应无效")
  return { time24h:(bytes[1]&1)!==0, autoLight:(bytes[1]&4)===0, keyVibration:(bytes[10]&0xff)===1, operatingSounds:(bytes[1]&2)===0 }
}

async function readGbd200Settings(s: WatchSessionController): Promise<{ basic:GbdBasicSettings; wrist:"left"|"right" }> {
  const basicRaw = await s.requestFeature([FEATURE.SETTING_FOR_BASIC], "Read Basic 0x13")
  const profile = await s.requestFeature([FEATURE.SETTING_FOR_USER_PROFILE], "Read Profile 0x45")
  if (profile.length < 2) throw new Error("0x45 User Profile 响应过短")
  return { basic:parseBasicSettings(basicRaw), wrist:(profile[1]&2)!==0 ? "right" : "left" }
}

async function writeGbd200Settings(s: WatchSessionController, settings:GbdBasicSettings, wrist:"left"|"right") {
  const basic = await s.requestFeature([FEATURE.SETTING_FOR_BASIC], "Sync Settings · GET 0x13")
  parseBasicSettings(basic)
  const b = [...basic]
  if(settings.time24h)b[1]|=1;else b[1]&=~1
  if(settings.autoLight)b[1]&=~4;else b[1]|=4
  if(settings.operatingSounds)b[1]&=~2;else b[1]|=2
  b[10]=settings.keyVibration?1:0
  await s.write2D(b,"Sync Settings · SET 0x13")
  const profile = await s.requestFeature([FEATURE.SETTING_FOR_USER_PROFILE], "Sync Settings · GET 0x45")
  if(profile.length<2)throw new Error("0x45 User Profile 响应过短")
  const p=[...profile]; if(wrist==="right")p[1]|=2;else p[1]&=~2
  await s.write2D(p,"Sync Settings · SET 0x45")
}

function validActivityDate(year: number, month: number, day: number, hour: number, minute: number, second = 0): boolean {
  if (month < 1 || month > 12 || day < 1 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
}

// Source: dakk/casio-gshock-bt-proto PROTOCOL.md and probe_casio.py cmd_steps.
// Keep only same-day bins: the probe anchors the last value at the reported hour.
function decodeGbdHourly(data:number[],hour:number):{hourly:GbdHourlySample[];warnings:string[];wireHours?:GbdWireHours}{
  const byHour=new Map<number,GbdHourlySample>(),warnings:string[]=[],wireHours:GbdWireHours={}
  if(data[17]!==0)return {hourly:[],warnings}
  let i=18;const seen=new Set<number>()
  while(i<data.length){
    if(i+3>data.length){warnings.push("分时数据块头不完整");return {hourly:[],warnings}}
    const dtype=data[i],length=data[i+1]|(data[i+2]<<8);i+=3
    if(i+length>data.length){warnings.push("分时数据块长度异常");return {hourly:[],warnings}}
    if(dtype===4||dtype===5){
      if(length%2!==0||seen.has(dtype)){warnings.push("分时数据块格式或类型重复");return {hourly:[],warnings}}
      seen.add(dtype)
      const count=length/2
      const rawCounts=Array.from({length:count},(_,j)=>data[i+2*j]|(data[i+2*j+1]<<8))
      if(dtype===4)wireHours.steps=rawCounts;else wireHours.calories=rawCounts
      for(let j=0;j<count;j++){
        const h=hour-count+j+1
        if(h<0||h>23)continue
        const raw=data[i+2*j]|(data[i+2*j+1]<<8)
        const value=raw===0xfffe?0:raw===0xffff?null:raw
        const row=byHour.get(h)??{hour:h,steps:null,calories:null}
        if(dtype===4)row.steps=value;else row.calories=value
        byHour.set(h,row)
      }
      if(count>hour+1&&!warnings.includes("跨日分时数据已原样保留，日期待确认"))warnings.push("跨日分时数据已原样保留，日期待确认")
    }
    i+=length
  }
  return {hourly:[...byHour.values()].sort((a,b)=>a.hour-b.hour),warnings,wireHours}
}
function parseActivityConvoy(rawBytes:number[]):GbdActivitySummary{
  const data=rawBytes.map(b=>(~b)&0xff)
  if(data.length<18)throw new Error("Convoy 数据过短: "+data.length)
  const year=2000+data[2],month=data[3],day=data[4],hour=data[5],minute=data[6]
  if(!validActivityDate(year,month,day,hour,minute))throw new Error("GBD-200 活动数据日期无效")
  let steps=(data[7]|(data[8]<<8)|(data[9]<<16)|(data[10]<<24))>>>0;if(steps===0xfffffffe)steps=0
  let calories=data[11]|(data[12]<<8);if(calories===0xfffe)calories=0
  const extension=decodeGbdHourly(data,hour)
  return {steps,calories,historicSamples:Math.max(extension.wireHours?.steps?.length??0,extension.wireHours?.calories?.length??0),hourly:extension.hourly,wireHours:extension.wireHours,warnings:extension.warnings,at:year+"-"+String(month).padStart(2,"0")+"-"+String(day).padStart(2,"0")+" "+String(hour).padStart(2,"0")+":"+String(minute).padStart(2,"0")}
}

// 0x11 activity transaction: require the DATA_REQ length announcement and the
// entire CONVOY payload before ACK. Never acknowledge a partial transfer.
class GbdActivityTransfer {
  private length: number | null = null
  private buffer: number[] = []
  private complete = false
  announce(bytes: number[]): GbdActivitySummary | null {
    if (this.complete || bytes[0] !== 0x00 || bytes[1] !== 0x11) return null
    if (bytes.length < 4) throw new Error("GBD-200 活动长度声明不完整")
    const size = (bytes[2] & 0xff) | ((bytes[3] & 0xff) << 8)
    if (size < 18 || size > 65535 || (this.length !== null && this.length !== size))
      throw new Error("GBD-200 活动长度声明异常：" + size)
    this.length = size
    return this.finish()
  }
  append(bytes: number[]): GbdActivitySummary | null {
    if (this.complete) return null
    if (this.buffer.length + bytes.length > 65535) throw new Error("GBD-200 活动数据超出缓冲上限")
    this.buffer = this.buffer.concat(bytes.map(b => b & 0xff))
    return this.finish()
  }
  progress() { return this.buffer.length + "/" + (this.length ?? "?") + "B" }
  private finish(): GbdActivitySummary | null {
    if (this.length === null || this.buffer.length < this.length) return null
    if (this.buffer.length !== this.length) throw new Error("GBD-200 活动数据长度不一致")
    const result = parseActivityConvoy(this.buffer)
    this.complete = true
    return result
  }
}
async function fetchGbd200Activity(s: WatchSessionController): Promise<GbdActivitySummary> {
  const generation = s.getLinkGeneration()
  const transfer = new GbdActivityTransfer()
  let timer: any = null, started = false, settled = false
  let resolve!: (value: GbdActivitySummary) => void
  let reject!: (error: any) => void
  const result = new Promise<GbdActivitySummary>((ok, fail) => { resolve = ok; reject = fail })
  void result.catch(() => {})
  const fail = (e: unknown) => { if (!settled) { settled = true; reject(e) } }
  const accept = (fn: () => GbdActivitySummary | null) => {
    if (!started || settled) return
    try { const value = fn(); if (value) { settled = true; resolve(value) } } catch(e) { fail(e) }
  }
  const onDrsp = (bytes: number[]) => accept(() => transfer.announce(bytes))
  const onConvoy = (bytes: number[]) => accept(() => transfer.append(bytes))
  const unregister = s.onTransportAbort(fail)
  try {
    await s.subscribe(CASIO.DATA_REQUEST_SP_23, onDrsp)
    await s.subscribe(CASIO.CONVOY_24, onConvoy)
    started = true
    timer = setTimeout(() => fail(new Error("活动数据读取超时：" + transfer.progress())), 20000)
    const requestAt=Date.now()
    const [, summary] = await Promise.all([
      s.writeCharacteristic(CASIO.DATA_REQUEST_SP_23, [0x00,0x11,0,0,0], "Activity request"),
      result,
    ])
    if (timer != null) { clearTimeout(timer); timer = null }
    const receivedAt=Date.now()
    await s.writeCharacteristic(CASIO.DATA_REQUEST_SP_23, [0x04,0x11,0,0,0], "Activity transfer ACK")
    return {...summary,clockEvidence:inferGbdClock(summary.at,requestAt,receivedAt)}
  } catch (e) {
    if (started) s.abortActivityTransfer(generation, e)
    throw e
  } finally {
    unregister()
    started = false
    if (timer != null) clearTimeout(timer)
    if (generation === s.getLinkGeneration()) {
      await s.unsubscribe(CASIO.CONVOY_24, onConvoy)
      await s.unsubscribe(CASIO.DATA_REQUEST_SP_23, onDrsp)
    }
  }
}

// GBD-200 sport CONVOY protocol, adapted from the public probe implementation.
// No delete/erase commands; only transfer requests, echo, ACK and session close.
type GbdLap={distanceKm:number;elapsedSeconds:number;durationSeconds:number;paceSeconds:number;calories:number;cadence:number}
type GbdRun={start:string;end:string;distanceKm:number;durationSeconds:number;paceSeconds:number;calories:number;cadence:number;segmentCount:number;laps:GbdLap[];metaAddress:number}
const SPORT_BASE=0x46a0
function sportRequest(feature:number,offset=0,param=0){return [0,feature,0,offset&255,(offset>>>8)&255,0,0,param,0,0]}
function sportAck(feature:number){return [4,feature,0,0,0,0,0,0,0,0]}
function sportClose(){return [3,0x1c,0,0,0,0,0,0,0,0]}
function sportEcho(bytes:number[]){return Array.from({length:10},(_,i)=>bytes[i]??0)}
function sportSlots(payload:number[]){
  if(payload.length<18)throw new Error("训练槽位表不完整")
  const slots:number[]=[]
  for(let i=0;i<13;i++)for(let bit=0;bit<8;bit++)if(!(payload[5+i]&(1<<bit)))slots.push(i*8+bit)
  return slots
}
function sportTimestamp(p:number[],i:number){
  const year=decodeBcdByte(p[i+1])*100+decodeBcdByte(p[i]),month=decodeBcdByte(p[i+2]),day=decodeBcdByte(p[i+3]),hour=decodeBcdByte(p[i+4]),minute=decodeBcdByte(p[i+5]),second=decodeBcdByte(p[i+6])
  if(year<2000||year>2099||!validActivityDate(year,month,day,hour,minute,second))throw new Error("训练时间无效")
  const pad=(n:number)=>String(n).padStart(2,"0")
  return year+"-"+pad(month)+"-"+pad(day)+" "+pad(hour)+":"+pad(minute)+":"+pad(second)
}
function sportFloat(p:number[],offset:number){
  const bytes=Uint8Array.from(p.slice(offset,offset+4))
  if(bytes.length!==4)throw new Error("训练浮点数据不完整")
  const value=new DataView(bytes.buffer).getFloat32(0,true)
  if(!Number.isFinite(value)||value<0||value>10000)throw new Error("训练距离异常")
  return value
}
function sportTime(minutes:number,seconds:number){if(!Number.isInteger(minutes)||seconds<0||seconds>59)throw new Error("训练时长无效");return minutes*60+seconds}
function parseSportSummary(p:number[]):GbdRun|null{
  if(p.length<183)throw new Error("训练摘要不完整")
  const time=p.slice(147,161)
  // Flash pre-erase slots are not real workouts. Do not discard malformed real records.
  if(time.every(b=>b===0)||time.every(b=>b===255))return null
  const start=sportTimestamp(p,147),end=sportTimestamp(p,154)
  if(end<start)throw new Error("训练结束时间早于开始时间")
  const segmentCount=p[142],metaAddress=p[166]|(p[167]<<8)
  if(segmentCount>140)throw new Error("训练分圈数量异常")
  return {start,end,distanceKm:sportFloat(p,169),durationSeconds:sportTime(p[174],p[175]),paceSeconds:sportTime(p[176],p[177]),calories:p[178],cadence:p[182],segmentCount,metaAddress,laps:[]}
}
function parseSportLaps(p:number[],count:number):GbdLap[]{
  if(count<0||count>140||p.length<15+19*count)throw new Error("分圈数据不完整")
  return Array.from({length:count},(_,i)=>{
    const o=15+i*19
    if(p[o+18]!==254&&p[o+18]!==255)throw new Error("分圈结束标志异常")
    return {distanceKm:sportFloat(p,o),elapsedSeconds:sportTime(p[o+5],p[o+6]),durationSeconds:sportTime(p[o+8],p[o+9]),paceSeconds:sportTime(p[o+10],p[o+11]),calories:p[o+12],cadence:p[o+16]}
  })
}
class SportInbox{
  private queue:{channel:number;bytes:number[]}[]=[]
  private waiter:{channel:number;match:(b:number[])=>boolean;resolve:(b:number[])=>void;reject:(e:unknown)=>void;timer:any}|null=null
  private failed:unknown=null
  private buffer:number[]|null=null
  push(channel:number,bytes:number[]){
    if(this.failed)return
    if(channel===24&&bytes[0]===5&&this.buffer!==null){
      if(bytes.length<3||this.buffer.length+bytes.length-3>65535){this.fail(new Error("训练 CONVOY 数据越界"));return}
      for(let i=3;i<bytes.length;i++)this.buffer.push(bytes[i]^255)
      return
    }
    if(channel===24&&bytes[0]===5)return
    const w=this.waiter
    if(w&&w.channel===channel&&w.match(bytes)){clearTimeout(w.timer);this.waiter=null;w.resolve([...bytes]);return}
    if(this.queue.length>=128){this.fail(new Error("训练控制消息队列已满"));return}
    this.queue.push({channel,bytes:[...bytes]})
  }
  fail(e:unknown){if(this.failed)return;this.failed=e;const w=this.waiter;if(w){clearTimeout(w.timer);this.waiter=null;w.reject(e)}}
  clear(channel:number){this.queue=this.queue.filter(item=>item.channel!==channel)}
  begin(){if(this.failed)throw this.failed;this.clear(23);this.buffer=[]}
  end(){if(this.failed)throw this.failed;const data=this.buffer;this.buffer=null;if(!data||!data.length)throw new Error("训练数据块为空");return data}
  read(channel:number,match:(b:number[])=>boolean,ms:number,label:string):Promise<number[]>{
    if(this.failed)return Promise.reject(this.failed)
    if(this.waiter)return Promise.reject(new Error("训练控制等待器冲突"))
    const i=this.queue.findIndex(item=>item.channel===channel&&match(item.bytes))
    if(i>=0)return Promise.resolve(this.queue.splice(i,1)[0].bytes)
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.waiter=null;reject(new Error(label+"超时"))},ms)
      this.waiter={channel,match,resolve,reject,timer}
    })
  }
}
async function fetchGbdRuns(s:WatchSessionController,progress:(message:string)=>void,cancelled:()=>boolean,onRun:(run:GbdRun)=>void):Promise<{slots:number;count:number}>{
  const generation=s.getLinkGeneration(),box=new SportInbox()
  const check=()=>{if(cancelled())throw new Error("用户停止训练同步");if(generation!==s.getLinkGeneration()||!s.isProtocolReady())throw new Error("训练连接已变化")}
  const send=async(channel:number,bytes:number[],label:string)=>{check();await s.writeCharacteristic(channel===23?CASIO.DATA_REQUEST_SP_23:CASIO.CONVOY_24,bytes,label)}
  const read=(channel:number,match:(b:number[])=>boolean,ms:number,label:string)=>box.read(channel,match,ms,label)
  const drsp=(b:number[])=>box.push(23,b),convoy=(b:number[])=>box.push(24,b)
  const unregister=s.onTransportAbort(e=>box.fail(e))
  let opened=false,error:unknown=null
  try{
    check();progress("活动预热");await fetchGbd200Activity(s);check()
    await s.subscribe(CASIO.DATA_REQUEST_SP_23,drsp)
    await s.subscribe(CASIO.CONVOY_24,convoy)
    progress("载入手表训练索引")
    opened=true
    await send(23,sportRequest(0x1c),"训练会话初始化")
    await send(24,[0,0,0],"CONVOY ping")
    const ping=await read(24,b=>b[0]===0,6000,"CONVOY ping")
    if(ping.length<2||ping[1]!==0){if(ping[1]===1)await send(24,[3,0],"CONVOY busy cancel");throw new Error("手表训练存储忙，请返回主表盘后重试")}
    await read(23,b=>b[0]===0&&b[1]===0x1c,12000,"训练闪存就绪")
    await send(24,[4,0,0,0,0,0,0,0,0,0],"训练连接参数查询")
    await read(24,b=>b[0]===4,10000,"训练连接参数")
    await send(24,[4,1,24,0,24,0,0,0,220,5],"训练传输参数")
    await read(24,b=>b[0]===4,6000,"训练传输确认")
    await send(24,[6,...Array(13).fill(0)],"训练版本查询")
    const version=await read(24,b=>b[0]===6,6000,"训练版本")
    await send(24,version,"训练版本回显");await wait(300)
    async function block(feature:number,address:number,done:number){
      check();box.begin()
      await send(23,sportRequest(feature,address,1),"训练数据请求 "+byteHex(feature))
      const signal=await read(23,b=>b[0]===done||(feature===0x20&&b[0]===9),10000,"训练块结束 "+byteHex(feature))
      check()
      const payload=box.end()
      await send(23,sportEcho(signal),"训练结束回显")
      await send(23,sportAck(feature),"训练块 ACK")
      await wait(200);return payload
    }
    const slots=sportSlots(await block(0x1d,SPORT_BASE,9))
    let count=0
    for(let i=0;i<slots.length;i++){
      check();progress("读取训练 "+(i+1)+"/"+slots.length)
      const run=parseSportSummary(await block(0x1e,SPORT_BASE+0x41+slots[i],9))
      if(!run)continue
      if(run.segmentCount>0&&run.metaAddress!==0&&run.metaAddress!==0xffff)run.laps=parseSportLaps(await block(0x20,run.metaAddress,7),run.segmentCount)
      check();onRun(run);count++
    }
    return {slots:slots.length,count}
  }catch(e){error=e;throw e}
  finally{
    unregister()
    if(generation===s.getLinkGeneration()){
      let cleanup:unknown=null
      if(opened){try{await s.writeCharacteristic(CASIO.DATA_REQUEST_SP_23,sportClose(),"关闭训练会话")}catch(e){cleanup=e}}
      try{await s.unsubscribe(CASIO.CONVOY_24,convoy);await s.unsubscribe(CASIO.DATA_REQUEST_SP_23,drsp)}catch(e){cleanup=cleanup??e}
      if(cleanup){s.abortActivityTransfer(generation,cleanup);if(!error)throw cleanup}
    }
  }
}

type DwhAlarm = { enabled: boolean; hour: number; minute: number; preservedFlags: number }
type DwhSettings = {
  time24h: boolean
  autoLight: boolean
  longLight: boolean
  powerSaving: boolean
  buttonTone: boolean
  keyVibration: boolean
  hourlyChime: boolean
  raw: number[]
}
type DwhStepSummary = { steps: number | null; distanceMeters: number | null; at: string; payloadBytes: number; warnings: string[] }

function parseDwhAlarmEntry(data: number[], index: number, label: string): DwhAlarm {
  if (data.length < index + 4) throw new Error(`${label} 响应长度不足`)
  const flags = data[index] & 0xff
  const hour = data[index + 2] & 0xff
  const minute = data[index + 3] & 0xff
  if (hour > 23 || minute > 59) throw new Error(`${label} 时间无效 ${hour}:${minute}`)
  return { enabled: (flags & 0x40) !== 0, hour, minute, preservedFlags: flags & 0x80 }
}

async function readDwh5600Alarms(s: WatchSessionController): Promise<DwhAlarm[]> {
  const a15 = await s.requestFeature([FEATURE.SETTING_FOR_ALM], "DW-H5600 alarms 0x15")
  const a16 = await s.requestFeature([FEATURE.SETTING_FOR_ALM2], "DW-H5600 alarms 0x16")
  return [
    parseDwhAlarmEntry(a15, 1, "闹钟 1"),
    parseDwhAlarmEntry(a16, 1, "闹钟 2"),
    parseDwhAlarmEntry(a16, 5, "闹钟 3"),
    parseDwhAlarmEntry(a16, 9, "闹钟 4"),
  ]
}

async function writeDwh5600Alarms(s: WatchSessionController, alarms: DwhAlarm[]) {
  if (alarms.length !== 4) throw new Error("DW-H5600 需要 4 个普通闹钟槽")
  const row = (alarm: DwhAlarm) => {
    if (alarm.hour < 0 || alarm.hour > 23 || alarm.minute < 0 || alarm.minute > 59) throw new Error("闹钟时间超出范围")
    return [(alarm.enabled ? 0x40 : 0) | (alarm.preservedFlags & 0x80), 0x40, alarm.hour & 0xff, alarm.minute & 0xff]
  }
  await s.write2D([FEATURE.SETTING_FOR_ALM, ...row(alarms[0])], "DW-H5600 set alarm 1")
  await s.write2D([FEATURE.SETTING_FOR_ALM2, ...row(alarms[1]), ...row(alarms[2]), ...row(alarms[3])], "DW-H5600 set alarms 2-4")
}

function parseDwh5600Settings(bytes: number[]): DwhSettings {
  if (bytes.length < 17 || bytes[0] !== FEATURE.SETTING_FOR_BASIC) throw new Error("DW-H5600 0x13 Extended Settings 响应无效")
  return {
    time24h: (bytes[1] & 0x01) !== 0,
    autoLight: (bytes[1] & 0x04) === 0,
    longLight: (bytes[2] & 0x01) !== 0,
    powerSaving: (bytes[1] & 0x10) === 0,
    buttonTone: (bytes[12] & 0x04) !== 0,
    keyVibration: (bytes[12] & 0x08) !== 0,
    hourlyChime: (bytes[12] & 0x20) !== 0,
    raw: [...bytes],
  }
}

async function readDwh5600Settings(s: WatchSessionController): Promise<DwhSettings> {
  return parseDwh5600Settings(await s.requestFeature([FEATURE.SETTING_FOR_BASIC], "DW-H5600 settings 0x13"))
}

async function writeDwh5600Settings(s: WatchSessionController, settings: DwhSettings) {
  const current = parseDwh5600Settings(await s.requestFeature([FEATURE.SETTING_FOR_BASIC], "DW-H5600 settings refresh 0x13"))
  const out = [...current.raw]
  if (settings.time24h) out[1] |= 0x01; else out[1] &= ~0x01
  if (settings.autoLight) out[1] &= ~0x04; else out[1] |= 0x04
  if (settings.powerSaving) out[1] &= ~0x10; else out[1] |= 0x10
  if (settings.buttonTone) { out[1] &= ~0x02; out[12] |= 0x04 } else { out[1] |= 0x02; out[12] &= ~0x04 }
  if (settings.keyVibration) out[12] |= 0x08; else out[12] &= ~0x08
  if (settings.hourlyChime) out[12] |= 0x20; else out[12] &= ~0x20
  if (settings.longLight) out[2] |= 0x01; else out[2] &= ~0x01
  await s.write2D(out, "DW-H5600 settings SET 0x13")
}

async function readDwh5600Timer(s: WatchSessionController): Promise<number> {
  const bytes = await s.requestFeature([FEATURE.TIMER], "DW-H5600 timer 0x18")
  if (bytes.length < 4 || bytes[0] !== FEATURE.TIMER) throw new Error("DW-H5600 Timer 响应无效")
  const hours = bytes[1] & 0xff, minutes = bytes[2] & 0xff, seconds = bytes[3] & 0xff
  if (hours > 23 || minutes > 59 || seconds > 59) throw new Error("DW-H5600 Timer 数据超出范围")
  return hours * 3600 + minutes * 60 + seconds
}

async function writeDwh5600Timer(s: WatchSessionController, totalSeconds: number) {
  if (!Number.isInteger(totalSeconds) || totalSeconds < 0 || totalSeconds > 86399) throw new Error("倒计时必须在 0–23:59:59")
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  await s.write2D([FEATURE.TIMER, hours, minutes, seconds, 0, 0, 0], "DW-H5600 timer SET 0x18")
}

function readU32LE(bytes: number[], offset: number): number | null {
  if (offset + 4 > bytes.length) return null
  return ((bytes[offset] & 0xff) | ((bytes[offset + 1] & 0xff) << 8) | ((bytes[offset + 2] & 0xff) << 16) | ((bytes[offset + 3] & 0xff) << 24)) >>> 0
}

function decodeBcdByte(value: number): number {
  const v = value & 0xff, hi = v >> 4, lo = v & 0x0f
  if (hi > 9 || lo > 9) throw new Error(`无效 BCD ${byteHex(v)}`)
  return hi * 10 + lo
}

function parseDwh5600StepPayload(payload: number[]): DwhStepSummary {
  if (payload.length < 382) throw new Error(`DW-H5600 步数数据过短: ${payload.length}B`)
  const warnings: string[] = []
  let at = "--"
  try {
    const year = 2000 + decodeBcdByte(payload[0]), month = decodeBcdByte(payload[1]), day = decodeBcdByte(payload[2])
    const hour = decodeBcdByte(payload[3]), minute = decodeBcdByte(payload[4]), second = decodeBcdByte(payload[5])
    if (!validActivityDate(year, month, day, hour, minute, second)) throw new Error("DW-H5600 活动数据日期无效")
    at = `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")} ${String(hour).padStart(2,"0")}:${String(minute).padStart(2,"0")}:${String(second).padStart(2,"0")}`
  } catch (e) { warnings.push(String(e)) }
  const rawSteps = readU32LE(payload, 374)
  const rawDistance = readU32LE(payload, 378)
  const steps = rawSteps == null || rawSteps === 0xfffffffe ? null : rawSteps
  const distanceMeters = rawDistance == null || rawDistance === 0xfffffffe ? null : rawDistance
  return { steps, distanceMeters, at, payloadBytes: payload.length, warnings }
}

async function fetchDwh5600Steps(s: WatchSessionController): Promise<DwhStepSummary> {
  let expectedLength = 400
  let accumulator: number[] = []
  let timer: any = null
  let started = false
  let settled = false
  let resolve!: (value: DwhStepSummary) => void
  let reject!: (error: any) => void
  const result = new Promise<DwhStepSummary>((ok, fail) => { resolve = ok; reject = fail })
  void result.catch(() => {})
  const fail = (error: any) => {
    if (settled) return
    settled = true
    reject(error)
  }
  const finish = () => {
    if (settled || accumulator.length < expectedLength) return
    try {
      const summary = parseDwh5600StepPayload(accumulator.slice(0, expectedLength))
      settled = true
      resolve(summary)
    } catch (e) { fail(e) }
  }
  const onDrsp = (bytes: number[]) => {
    if (!started || settled || bytes.length < 5 || (bytes[1] & 0xff) !== 0x11) return
    if ((bytes[0] & 0xff) !== 0x00) return
    const announced = (bytes[2] & 0xff) | ((bytes[3] & 0xff) << 8) | ((bytes[4] & 0xff) << 16)
    if (announced !== 0) {
      if (announced < 382 || announced >= 65536) { fail(new Error("DW-H5600 步数数据长度异常: " + announced)); return }
      expectedLength = announced
    }
    finish()
  }
  const onConvoy = (bytes: number[]) => {
    if (!started || settled) return
    if (accumulator.length + bytes.length >= 65536) { fail(new Error("DW-H5600 步数数据超出缓冲上限")); return }
    accumulator = accumulator.concat(bytes.map(b => b & 0xff))
    finish()
  }
  const unregister = s.onTransportAbort(fail)
  try {
    await s.subscribe(CASIO.DATA_REQUEST_SP_23, onDrsp)
    await s.subscribe(CASIO.CONVOY_24, onConvoy)
    started = true
    timer = setTimeout(() => fail(new Error("DW-H5600 步数读取超时 (" + accumulator.length + "/" + expectedLength + "B)")), 15000)
    const [, summary] = await Promise.all([
      s.writeCharacteristic(CASIO.DATA_REQUEST_SP_23, [0x00, 0x11, 0, 0, 0], "DW-H5600 steps START"),
      result,
    ])
    return summary
  } finally {
    unregister()
    settled = true
    if (timer != null) clearTimeout(timer)
    try {
      if (started && s.isTransportReady()) await s.writeCharacteristic(CASIO.DATA_REQUEST_SP_23, [0x04, 0x11, 0, 0, 0], "DW-H5600 steps END")
    } finally {
      await s.unsubscribe(CASIO.DATA_REQUEST_SP_23, onDrsp)
      await s.unsubscribe(CASIO.CONVOY_24, onConvoy)
    }
  }
}

// DW-H5600 connection-kind setup. Ported from the public ConnectionSetup state
// machine; only used when the user requests the new health read.
async function ensureDwhHealthSetup(s:WatchSessionController){
  if(s.hasDwhSetupComplete())return
  const generation=s.getLinkGeneration()
  s.beginDwhSetup()
  const requireFrame=(frame:number[],tag:number,min:number)=>{if(frame[0]!==tag||frame.length<min)throw Error("DW-H5600 设置响应异常 0x"+byteHex(tag));return frame}
  try{
    const kindFrame=requireFrame(await s.requestFeature([0x10],"DW-H5600 连接类型"),0x10,9),kind=kindFrame[8]
    const self=kind===13||kind===14
    if(!self){
      const ble=[...requireFrame(await s.requestFeature([0x11],"DW-H5600 BLE 设置"),0x11,6)]
      ble[5]&=~4;await s.write2D(ble,"DW-H5600 BLE setup echo")
      if(kind===9||kind===10){
        await s.write2D(requireFrame(await s.requestFeature([0x3b],"DW-H5600 广播参数"),0x3b,2),"DW-H5600 3B echo")
        const conn=[...requireFrame(await s.requestFeature([0x3a],"DW-H5600 连接参数"),0x3a,10)]
        conn[8]=0xdc;conn[9]=5;await s.write2D(conn,"DW-H5600 3A echo")
      }
    }
    const name=requireFrame(await s.requestFeature([0x23],"DW-H5600 名称"),0x23,2)
    if(!decodeFeatureText(name,0x23).toUpperCase().includes("DW-H5600"))throw Error("DW-H5600 名称不匹配")
    await s.write2D(name,"DW-H5600 name echo")
    if(self){
      await s.requestFeature([0x26],"DW-H5600 module")
      await s.requestFeature([0x28],"DW-H5600 condition 1")
      await s.requestFeature([0x20],"DW-H5600 version")
      const condition=requireFrame(await s.requestFeature([0x28],"DW-H5600 condition 2"),0x28,9)
      let event=requireFrame(await s.requestFeature([0x39],"DW-H5600 time manager"),0x39,2)[1]
      if(event===0){
        const allow=(condition[8]&4)===0,startedAt=Date.now()
        await s.write2D([0x39,allow?3:5],"DW-H5600 time manager response")
        if(allow){
          const next=normalizeFeatureResponse(await s.waitForResponse("DW-H5600 time manager continuation",b=>{const v=normalizeFeatureResponse(b);return v[0]===0x39&&[2,4,5].includes(v[1])},15000,startedAt))
          event=next[1]
        }else event=5
      }
      if(event===2){await syncDwh5600CurrentTime(s,"health-setup");await s.requestFeature([0x28],"DW-H5600 condition after time")}
      else if(event===4)await s.write2D([0x39,4],"DW-H5600 time manager unchanged")
      else if(event!==5)throw Error("未知 DW-H5600 对时管理状态 "+event)
    }else{
      await s.requestFeature([0x28],"DW-H5600 condition")
      await syncDwh5600CurrentTime(s,"health-setup")
    }
    if(!s.hasDwhSetupComplete())await s.waitForResponse("DW-H5600 初始化完成 47 01",b=>{const v=normalizeFeatureResponse(b);return v[0]===0x47&&v[1]===1},20000)
    if(generation!==s.getLinkGeneration()||!s.hasDwhSetupComplete())throw Error("DW-H5600 未确认初始化")
  }catch(e){s.abortActivityTransfer(generation,e);throw e}finally{s.endDwhSetup(generation)}
}
async function fetchDwhHealth(s:WatchSessionController,progress:(m:string)=>void,cancelled:()=>boolean):Promise<H5600Health>{
 const generation=s.getLinkGeneration()
 const current=()=>generation===s.getLinkGeneration()&&s.currentTarget()?.module==="3516"&&s.isTransportReady()
 if(!current())throw Error("DW-H5600 未连接")
 if(cancelled())throw Error("用户取消健康同步")
 progress("准备手表协议")
 await ensureDwhHealthSetup(s)
 if(cancelled()||!current()||!s.hasDwhSetupComplete())throw Error("连接变化或取消")
 const goal=await s.requestFeature([0x43],"DW-H5600 step goal")
 const condition=await s.requestFeature([0x28],"DW-H5600 LifeLog condition")
 if(condition.length<10)throw Error("手表状态帧不完整")
 // Upstream downloads and marks pending workouts before LifeLog. Do not
 // acknowledge a workout that this client has not durably stored.
 if(condition[7]===1||condition[7]===2)throw Error("手表有待下载训练；DW-H5600 训练同步尚未移植，暂不开始 LifeLog")
 const uuid=(ch:23|24)=>ch===23?CASIO.DATA_REQUEST_SP_23:CASIO.CONVOY_24
 const port:H5600Port={
  subscribe:(ch,fn)=>s.subscribe(uuid(ch),fn),
  unsubscribe:(ch,fn)=>s.unsubscribe(uuid(ch),fn),
  write:(ch,b)=>s.writeCharacteristic(uuid(ch),b,"DW-H5600 LifeLog"),
  onAbort:fn=>s.onTransportAbort(fn),
  valid:current,
  invalidate:e=>s.abortActivityTransfer(generation,e)
 }
 const capture=await transferH5600(port,progress,cancelled)
 if(!current()||cancelled())throw Error("连接变化或取消")
 let stepGoal:number|null=null;try{stepGoal=Number(decodeDwhSetting("goal",goal).steps)}catch{}
 return decodeH5600(capture,stepGoal)
}

function autoTimeStatusText(target: TargetWatch): string {
  const w = registry.getWatch(target.module)
  if (!w.lastTimeSyncAt) return "尚无成功对时记录"
  return `上次成功：${new Date(w.lastTimeSyncAt).toLocaleString("zh-CN", { hour12: false })}`
}

async function syncTime(target: TargetWatch, reason: AutoTimeReason) {
  const driver = protocolDriverFor(target)
  if (!driver.syncTime) throw new Error(`${target.family} 尚未实现时间同步`)
  if (session.currentTarget()?.module !== target.module || session.getState().phase !== "READY") throw new Error("当前手表未就绪")
  if (target.module === "3506" && !session.isProtocolReady()) throw new Error("GBD-200 协议尚未 READY")
  const generation = session.getLinkGeneration(), id = registry.getWatch(target.module).peripheralId
  if (!id) throw new Error("手表尚未登记")
  await session.runProtocol(`${target.family} time sync`, () => driver.syncTime!(session, reason))
  if (generation !== session.getLinkGeneration() || session.currentTarget()?.module !== target.module || registry.getWatch(target.module).peripheralId !== id) throw new Error("连接已变化，取消保存对时记录")
  const zone = resolveCasioTimeZone()
  registry.patchWatch(target.module, { lastTimeSyncAt: Date.now(), timezoneSignature: zone.signature })
}

async function maybeAutoTimeSync(target: TargetWatch, reason: AutoTimeReason, force = false) {
  if (autoTimeRunning || !session.isTransportReady() || !featureImplemented(target, "timeSync")) return false
  if (target.module === "3506" && !session.isProtocolReady()) return false
  const w = registry.getWatch(target.module), zone = resolveCasioTimeZone(), now = Date.now()
  const dueAge = !w.lastTimeSyncAt || now - w.lastTimeSyncAt >= AUTO_TIME_INTERVAL_MS
  const dueZone = !w.timezoneSignature || w.timezoneSignature !== zone.signature
  if (!force && !dueAge && !dueZone && reason !== "watch-request") return false
  autoTimeRunning = true
  try { await syncTime(target, reason); return true } finally { autoTimeRunning = false }
}

function stopAutoTimeScheduler() {
  if (autoTimePollTimer != null) clearTimeout(autoTimePollTimer)
  autoTimePollTimer = null
}

function scheduleAutoTime() {
  if (autoTimePollTimer != null || !session.currentTarget()) return
  autoTimePollTimer = setTimeout(() => {
    autoTimePollTimer = null
    const t = session.currentTarget()
    if (!t) return
    if (session.isTransportReady() && session.getState().phase==="READY") void syncReadyWatch(t,"periodic-check").catch(e=>logError("周期同步",e))
    scheduleAutoTime()
  }, session.currentTarget()?.module==="3506"?ACTIVITY_RETRY_MS:AUTO_TIME_POLL_MS)
}

session.onTimeRequest(target => {
  void maybeAutoTimeSync(target, "watch-request", true).catch(e => logError("watch time request", e))
})
session.onReady(target => {
  scheduleAutoTime()
  void prepareGbdBackgroundOnReady(target).catch(e=>logError("准备原生后台",e))
  void syncReadyWatch(target, "connection-ready")
})

function useSessionView(): SessionView {
  const [view, setView] = useState<SessionView>(session.getState())
  useEffect(() => session.observe(setView), [])
  return view
}

type DiscoveredWatch = {
  module: WatchModule
  peripheralId: string
  name: string
  rssi: number | null
  peripheral: any
  adv: any
}

function supportedTargetForAdvertisement(peripheral: any, advertisement: any): TargetWatch | null {
  for (const module of ["3506", "3516"] as const) {
    const target = MODULE_TARGETS[module]
    if (targetMatchesPeripheral(target, peripheral, advertisement)) return target
  }
  return null
}

function AddWatchView({ onAdded }: { onAdded: (module: WatchModule) => void }) {
  const view = useSessionView()
  const [devices, setDevices] = useState<DiscoveredWatch[]>([])
  const [enabled, setEnabled] = useState(view.module == null)
  const [scanning, setScanning] = useState(view.module == null)
  const [scanCycle, setScanCycle] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const stopRef = useRef<() => Promise<void>>(async () => {})
  const savingRef = useRef(false)

  useEffect(() => {
    if (!enabled) return
    let alive = true, accepting = true
    let lease: ScanLease | null = null
    let release: (() => void) | null = null
    let timer: any = null
    let closeTask: Promise<void> | null = null
    const found: DiscoveredWatch[] = []
    setDevices([])
    setError(null)
    setScanning(true)

    const startup = (async () => {
      await bleDeadline(discoveryIdle, "上一设备发现结束", 12000)
      await session.waitForDiscoveryReady()
      if (!alive || !accepting) return
      if (!session.canStartDiscovery()) throw new Error("蓝牙会话已变化，请重新扫描")
      discoveryIdle = new Promise<void>(resolve => { release = resolve })
      lease = acquireScan((p: any, adv: any, signal: number) => {
        if (!alive || !accepting || adv?.isConnectable === false) return
        const target = supportedTargetForAdvertisement(p, adv)
        if (!target) return
        const id = String(p?.id ?? "").trim()
        if (!id) return
        const name = advertName(p, adv) || target.family
        const rssi = typeof signal === "number" && Number.isFinite(signal) ? signal : null
        const next: DiscoveredWatch = { module: target.module, peripheralId: id, name, rssi, peripheral: p, adv }
        const index = found.findIndex(item => item.peripheralId.toUpperCase() === id.toUpperCase())
        if (index >= 0) found[index] = next
        else found.push(next)
        setDevices([...found])
      })
      await bleDeadline(lease.started, "启动设备扫描", 6000)
    })()

    function close(): Promise<void> {
      if (closeTask) return closeTask
      accepting = false
      if (timer != null) clearTimeout(timer)
      closeTask = (async () => {
        try {
          try { await startup } catch (_) {}
          if (lease) await bleDeadline(lease.stop(), "停止设备扫描", 6000)
        } finally {
          release?.()
          if (alive) setScanning(false)
        }
      })()
      const attempt = closeTask
      // Keep the lease itself; retry its cleanup rather than a rejected wrapper.
      void attempt.catch(() => { if (closeTask === attempt) closeTask = null })
      return attempt
    }
    stopRef.current = close
    void startup.then(() => {
      if (!alive || !accepting) { void close().catch(e => logError("停止设备扫描", e)); return }
      timer = setTimeout(() => { void close().catch(e => { if (alive) setError(String(e)) }) }, 10000)
    }).catch(e => {
      if (alive) setError(String(e))
      void close().catch(cleanupError => { logError("停止设备扫描", cleanupError); if (alive) setError(String(e) + "；" + String(cleanupError)) })
    })
    return () => {
      alive = false
      void close().catch(e => logError("停止设备扫描", e))
    }
  }, [enabled, scanCycle])

  function startDiscovery() {
    if (savingRef.current || scanning) return
    setError(null)
    if (session.currentTarget()) {
      stopAutoTimeScheduler()
      session.disconnect("断开当前手表，准备添加设备")
      void releaseKeepAlive()
    }
    setEnabled(true)
    setScanCycle(scanCycle + 1)
  }

  async function addDevice(device: DiscoveredWatch) {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      await stopRef.current()
      const registered = registry.getWatch(device.module).peripheralId
      if (registered && !samePeripheralId(device.peripheral, registered)) throw new Error("该型号已有登记，请先移除原设备")
      if (!registered) registry.bind(device.module, device.peripheralId, device.name)
      session.rememberDiscovered(MODULE_TARGETS[device.module], device.peripheral, device.adv)
      onAdded(device.module)
    } catch (e) {
      setError(String(e))
      savingRef.current = false
      setSaving(false)
    }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="添加手表" navigationBarTitleDisplayMode="inline">
    <Section>
      <VStack alignment="center" spacing={12} frame={{maxWidth:"infinity"}} padding={{top:18,bottom:18,leading:8,trailing:8}}>
        <Image systemName="antenna.radiowaves.left.and.right" font="largeTitle" foregroundStyle="secondaryLabel" />
        <Text font="title2" fontWeight="semibold">{!enabled ? "添加另一块手表" : scanning ? "正在搜索手表" : devices.length ? "选择手表" : "未发现设备"}</Text>
        <Text font="subheadline" multilineTextAlignment="center" foregroundStyle="secondaryLabel">{!enabled ? "扫描前需要断开当前手表，不会删除登记。" : "请将手表切换到蓝牙连接模式。"}</Text>
        {scanning || saving ? <ProgressView progressViewStyle="circular" /> : null}
      </VStack>
      {!scanning ? <Button title={session.currentTarget() ? "断开当前连接并扫描" : enabled ? "重新扫描" : "开始扫描"} systemImage="arrow.clockwise" disabled={saving} action={startDiscovery} /> : null}
      {error ? <Text foregroundStyle="systemRed">{error}</Text> : null}
    </Section>
    {devices.length > 0 ? <Section header={<Text>附近的手表</Text>}>
      {devices.map(device => {
        const target = MODULE_TARGETS[device.module]
        const registered = registry.getWatch(device.module).peripheralId
        const same = registered != null && registered.toUpperCase() === device.peripheralId.toUpperCase()
        return <HStack key={device.peripheralId} spacing={12}>
          <Image systemName="watch.analog" foregroundStyle="secondaryLabel" />
          <VStack alignment="leading" spacing={4}>
            <Text font="headline">{target.family}</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">{device.rssi == null ? device.name : device.name + " · " + device.rssi + " dBm"}</Text>
            {registered && !same ? <Text font="caption" foregroundStyle="secondaryLabel">已有同型号设备，请先删除旧登记。</Text> : null}
          </VStack>
          <Spacer />
          <Button title={same ? "连接" : registered ? "已登记" : "添加"} buttonStyle="bordered" disabled={(!!registered && !same) || saving} action={() => { void addDevice(device) }} />
        </HStack>
      })}
    </Section> : null}
    <Section><Text font="caption" foregroundStyle="secondaryLabel">支持 GBD-200 和 DW-H5600，每个型号暂支持登记一块。选择设备后直接连接，无需再次扫描。</Text></Section>
  </List>
}


function TimeSyncView({ target }: { target: TargetWatch }) {
  const view = useSessionView()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const usable = view.module === target.module && view.phase === "READY" && view.transportReady && (target.module !== "3506" || view.protocolReady)
  const zone = resolveCasioTimeZone()

  async function runSync() {
    if (busy || !usable) return
    setBusy(true); setError(null)
    try {
      await syncTime(target, "manual")
      setRevision(revision + 1)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="时间同步" navigationBarTitleDisplayMode="inline">
    <Section>
      <VStack alignment="leading" spacing={8}>
        <HStack><Image systemName="clock" foregroundStyle="secondaryLabel" /><Text font="headline">自动对时</Text><Spacer /><ConnectionStatus module={target.module} view={view} /></HStack>
        <Text font="title2">{registry.getWatch(target.module).lastTimeSyncAt ? "已有同步记录" : "尚未同步"}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">{autoTimeStatusText(target)}</Text>
      </VStack>
      <Button title={busy ? "正在同步…" : "立即同步"} systemImage="clock.arrow.circlepath" buttonStyle="borderedProminent" disabled={!usable || busy} action={() => { void runSync() }} />
      {busy ? <ProgressView progressViewStyle="circular" /> : null}
      {!usable ? <Text font="caption" foregroundStyle="secondaryLabel">等待手表连接就绪。</Text> : null}
      {error ? <Text foregroundStyle="systemRed">{error}</Text> : null}
    </Section>
    <Section header={<Text>时区</Text>} footer={<Text>连接恢复、24 小时到期、时区或 DST 变化及手表主动请求时自动对时。</Text>}>
      <HStack><Text>手机时区</Text><Spacer /><Text foregroundStyle="secondaryLabel">{zone.sourceZone}</Text></HStack>
      <HStack><Text>手表时区</Text><Spacer /><Text foregroundStyle="secondaryLabel">{zone.casioZone}</Text></HStack>
    </Section>
  </List>
}

function assertSavedFields<T extends object>(expected: T, actual: T, keys: ReadonlyArray<keyof T>, label: string) {
  const mismatched = keys.filter(key => expected[key] !== actual[key])
  if (mismatched.length) throw new Error(label + " 读回不一致：" + mismatched.map(String).join("、"))
}
function assertSavedAlarms<T extends object>(expected: T[], actual: T[], keys: ReadonlyArray<keyof T>) {
  if (expected.length !== actual.length) throw new Error("闹钟数量读回不一致")
  expected.forEach((row, index) => assertSavedFields(row, actual[index], keys, "闹钟 " + (index + 1)))
}

function EditorStatus({ module, view, busy, dirty, stale, usable, error, loaded }: { module: WatchModule; view: SessionView; busy: boolean; dirty: boolean; stale: boolean; usable: boolean; error: string | null; loaded: boolean }) {
  const status = busy ? "正在与手表通信…" : stale ? "连接已变化，需要重新读取" : !usable ? "等待手表连接" : error ? "操作未完成" : !loaded ? "尚未读取" : dirty ? "有未同步的修改" : "与读取值一致"
  const color = error && !busy ? "systemRed" : stale || dirty ? "systemOrange" : "secondaryLabel"
  return <VStack alignment="leading" spacing={6}>
    <HStack spacing={8}>
      <Text font="headline">{MODULE_TARGETS[module].family}</Text>
      <Spacer />
      <ConnectionStatus module={module} view={view} />
    </HStack>
    <HStack spacing={6}>
      {busy ? <ProgressView progressViewStyle="circular" /> : <Image systemName={error ? "exclamationmark.circle" : stale || dirty ? "exclamationmark.circle" : loaded && usable ? "checkmark.circle" : "arrow.clockwise"} foregroundStyle={color} />}
      <Text font="caption" foregroundStyle={color}>{status}</Text>
    </HStack>
    {error ? <Text font="caption" foregroundStyle="systemRed">{error}</Text> : null}
  </VStack>
}
function EditorActions({ dirty, stale, busy, usable, loaded, onSave, onLoad }: { dirty: boolean; stale: boolean; busy: boolean; usable: boolean; loaded: boolean; onSave: () => void; onLoad: () => void }) {
  return <>
    {loaded && dirty ? <Button title="同步修改到手表" systemImage="arrow.up.circle" buttonStyle="borderedProminent" disabled={busy || !usable || stale} action={onSave} /> : null}
    <Button title={loaded ? "重新读取手表" : "读取手表"} systemImage="arrow.clockwise" buttonStyle={loaded?"bordered":"borderedProminent"} disabled={busy || !usable} action={onLoad} />
  </>
}
function formatClockParts(hours: number, minutes: number, seconds?: number): string {
  const two = (value: number) => String(value).padStart(2, "0")
  return two(hours) + ":" + two(minutes) + (seconds == null ? "" : ":" + two(seconds))
}
function GbdSettingsView() {
  const view = useSessionView()
  const [original, setOriginal] = useState<GbdBasicSettings | null>(null)
  const [draft, setDraft] = useState<GbdBasicSettings | null>(null)
  const [originalWrist, setOriginalWrist] = useState<"left" | "right" | null>(null)
  const [wrist, setWrist] = useState<"left" | "right" | null>(null)
  const [loadedGeneration, setLoadedGeneration] = useState<number | null>(null)
  const stale = loadedGeneration != null && loadedGeneration !== session.getLinkGeneration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usable = view.module === "3506" && view.protocolReady

  async function load() {
    if (!usable || busy) return
    const generation = session.getLinkGeneration()
    setBusy(true); setError(null)
    try {
      const result = await session.runProtocol("read settings", () => readGbd200Settings(session))
      setOriginal(result.basic); setDraft({ ...result.basic })
      setOriginalWrist(result.wrist); setWrist(result.wrist)
      setLoadedGeneration(generation)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  useEffect(() => { if (usable && !draft) void load() }, [usable])

  const dirty = !!original && !!draft && !!originalWrist && !!wrist && (JSON.stringify(original) !== JSON.stringify(draft) || originalWrist !== wrist)

  async function save() {
    if (loadedGeneration !== session.getLinkGeneration()) { setError("连接已变化，请重新读取手表数据"); return }
    if (!draft || !wrist || !dirty || busy || !usable) return
    setBusy(true); setError(null)
    try {
      const expected = { ...draft }, expectedWrist = wrist
      const refreshed = await session.runProtocol("write and verify settings", async () => {
        await writeGbd200Settings(session, expected, expectedWrist)
        return readGbd200Settings(session)
      })
      setOriginal(refreshed.basic); setOriginalWrist(refreshed.wrist)
      assertSavedFields(expected, refreshed.basic, ["time24h", "autoLight", "keyVibration", "operatingSounds"], "GBD-200 设置")
      if (expectedWrist !== refreshed.wrist) throw new Error("GBD-200 佩戴手读回不一致")
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="手表设置" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3506" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft && !!wrist} /></Section>
    {!draft || !wrist
      ? <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft && !!wrist} onSave={() => { void save() }} onLoad={() => { void load() }} /></Section>
      : <>
        <Section header={<Text>时间</Text>}>
          <Picker title="时间格式" pickerStyle="navigationLink" value={draft.time24h ? 1 : 0} onChanged={(value: number) => { if (!busy && usable && !stale) setDraft({ ...draft, time24h: value === 1 }) }}>
            <Text tag={1}>24 小时</Text>
            <Text tag={0}>12 小时</Text>
          </Picker>
        </Section>
        <Section header={<Text>照明</Text>}>
          <Toggle title="自动照明" value={draft.autoLight} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, autoLight: value }) }} />
        </Section>
        <Section header={<Text>操作</Text>}>
          <Toggle title="操作振动" value={draft.keyVibration} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, keyVibration: value }) }} />
          <Toggle title="操作音" value={draft.operatingSounds} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, operatingSounds: value }) }} />
        </Section>
        <Section header={<Text>佩戴</Text>}>
          <Picker title="佩戴手" pickerStyle="navigationLink" value={wrist === "left" ? 0 : 1} onChanged={(value: number) => { if (!busy && usable && !stale) setWrist(value === 0 ? "left" : "right") }}>
            <Text tag={0}>左手</Text>
            <Text tag={1}>右手</Text>
          </Picker>
        </Section>
        <Section>
          <EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft && !!wrist} onSave={() => { void save() }} onLoad={() => { void load() }} />
        </Section>
      </>}
  </List>
}

function alarmTimeValue(alarm: GbdAlarm): number {
  const now = new Date()
  now.setHours(alarm.hour, alarm.minute, 0, 0)
  return now.getTime()
}

function GbdAlarmsView() {
  const view = useSessionView()
  const [original, setOriginal] = useState<GbdAlarm[] | null>(null)
  const [draft, setDraft] = useState<GbdAlarm[] | null>(null)
  const [loadedGeneration, setLoadedGeneration] = useState<number | null>(null)
  const stale = loadedGeneration != null && loadedGeneration !== session.getLinkGeneration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usable = view.module === "3506" && view.protocolReady

  async function load() {
    if (!usable || busy) return
    const generation = session.getLinkGeneration()
    setBusy(true); setError(null)
    try {
      const result = await session.runProtocol("read alarms", () => readGbd200Alarms(session))
      setOriginal(result.map(a => ({ ...a }))); setDraft(result.map(a => ({ ...a })))
      setLoadedGeneration(generation)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  useEffect(() => { if (usable && !draft) void load() }, [usable])

  const dirty = !!original && !!draft && JSON.stringify(original) !== JSON.stringify(draft)

  function patchAlarm(index: number, patch: Partial<GbdAlarm>) {
    if (!draft || busy || !usable || stale) return
    const next = draft.map(a => ({ ...a }))
    next[index] = { ...next[index], ...patch }
    setDraft(next)
  }

  async function save() {
    if (loadedGeneration !== session.getLinkGeneration()) { setError("连接已变化，请重新读取手表数据"); return }
    if (!draft || !dirty || busy || !usable) return
    setBusy(true); setError(null)
    try {
      const expected = draft.map(a => ({ ...a }))
      const refreshed = await session.runProtocol("write and verify alarms", async () => {
        await writeGbd200Alarms(session, expected)
        return readGbd200Alarms(session)
      })
      setOriginal(refreshed.map(a => ({ ...a })))
      assertSavedAlarms(expected, refreshed, ["enabled", "snooze", "hour", "minute"])
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="闹钟" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3506" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft} /></Section>
    {!draft
      ? <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} /></Section>
      : <>
        <Section><HStack><Image systemName="alarm" foregroundStyle="secondaryLabel" /><Text font="headline">普通闹钟</Text><Spacer /><Text font="subheadline" foregroundStyle="secondaryLabel">{draft.filter(a => a.enabled).length} / {draft.length} 已启用</Text></HStack></Section>
        {draft.map((alarm, index) => <Section key={String(index)} header={<Text>闹钟 {index + 1}</Text>}>
          <Toggle title={formatClockParts(alarm.hour, alarm.minute)} value={alarm.enabled} onChanged={(value: boolean) => patchAlarm(index, value ? { enabled: true } : { enabled: false, snooze: false })} />
          {alarm.enabled ? <DatePicker
            title="时间"
            value={alarmTimeValue(alarm)}
            onChanged={(value: number) => {
              const date = new Date(value)
              patchAlarm(index, { hour: date.getHours(), minute: date.getMinutes() })
            }}
            displayedComponents={["hourAndMinute"]}
            datePickerStyle="compact"
          /> : null}
          {alarm.enabled ? <Toggle title="贪睡提醒" value={alarm.snooze} onChanged={(value: boolean) => patchAlarm(index, { snooze: value })} /> : null}
        </Section>)}
        <Section>
          <EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} />
        </Section>
      </>}
  </List>
}


function dwhAlarmTimeValue(alarm: DwhAlarm): number {
  const now = new Date()
  now.setHours(alarm.hour, alarm.minute, 0, 0)
  return now.getTime()
}

function DwhSettingsView() {
  const view = useSessionView()
  const [original, setOriginal] = useState<DwhSettings | null>(null)
  const [draft, setDraft] = useState<DwhSettings | null>(null)
  const [loadedGeneration, setLoadedGeneration] = useState<number | null>(null)
  const stale = loadedGeneration != null && loadedGeneration !== session.getLinkGeneration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usable = view.module === "3516" && view.transportReady && view.phase === "READY"

  async function load() {
    if (!usable || busy) return
    const generation = session.getLinkGeneration()
    setBusy(true); setError(null)
    try {
      const result = await session.runProtocol("DW-H5600 read settings", () => readDwh5600Settings(session))
      setOriginal(result); setDraft({ ...result, raw: [...result.raw] })
      setLoadedGeneration(generation)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  useEffect(() => { if (usable && !draft) void load() }, [usable])

  const settingsDirty = !!original && !!draft && (
    original.time24h !== draft.time24h || original.autoLight !== draft.autoLight || original.longLight !== draft.longLight ||
    original.powerSaving !== draft.powerSaving || original.buttonTone !== draft.buttonTone || original.keyVibration !== draft.keyVibration ||
    original.hourlyChime !== draft.hourlyChime
  )
  const dirty = settingsDirty

  async function save() {
    if (loadedGeneration !== session.getLinkGeneration()) { setError("连接已变化，请重新读取手表数据"); return }
    if (!draft || !dirty || busy || !usable) return
    setBusy(true); setError(null)
    try {
      const expected = { ...draft, raw: [...draft.raw] }
      const refreshed = await session.runProtocol("DW-H5600 write and verify settings", async () => {
        await writeDwh5600Settings(session, expected)
        return readDwh5600Settings(session)
      })
      setOriginal(refreshed)
      assertSavedFields(expected, refreshed, ["time24h", "autoLight", "longLight", "powerSaving", "buttonTone", "keyVibration", "hourlyChime"], "DW-H5600 设置")
      setDraft({ ...refreshed, raw: [...refreshed.raw] })
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="手表设置" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3516" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft} /></Section>
    {!draft
      ? <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} /></Section>
      : <>
        <Section header={<Text>时间</Text>}>
          <Picker title="时间格式" pickerStyle="navigationLink" value={draft.time24h ? 1 : 0} onChanged={(value: number) => { if (!busy && usable && !stale) setDraft({ ...draft, time24h: value === 1 }) }}>
            <Text tag={1}>24 小时</Text><Text tag={0}>12 小时</Text>
          </Picker>
        </Section>
        <Section header={<Text>照明</Text>}>
          <Toggle title="自动照明" value={draft.autoLight} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, autoLight: value }) }} />
          <Picker title="照明持续时间" pickerStyle="navigationLink" value={draft.longLight ? 1 : 0} onChanged={(value: number) => { if (!busy && usable && !stale) setDraft({ ...draft, longLight: value === 1 }) }}>
            <Text tag={0}>1.5 秒</Text><Text tag={1}>5 秒</Text>
          </Picker>
        </Section>
        <Section header={<Text>操作</Text>}>
          <Toggle title="操作音" value={draft.buttonTone} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, buttonTone: value }) }} />
          <Toggle title="操作振动" value={draft.keyVibration} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, keyVibration: value }) }} />
          <Toggle title="整点报时" value={draft.hourlyChime} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, hourlyChime: value }) }} />
        </Section>
        <Section header={<Text>系统</Text>}>
          <Toggle title="省电模式" value={draft.powerSaving} onChanged={(value: boolean) => { if (!busy && usable && !stale) setDraft({ ...draft, powerSaving: value }) }} />
        </Section>
        <Section>
          <EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} />
        </Section>
      </>}
  </List>
}

function DwhAlarmsView() {
  const view = useSessionView()
  const [original, setOriginal] = useState<DwhAlarm[] | null>(null)
  const [draft, setDraft] = useState<DwhAlarm[] | null>(null)
  const [loadedGeneration, setLoadedGeneration] = useState<number | null>(null)
  const stale = loadedGeneration != null && loadedGeneration !== session.getLinkGeneration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usable = view.module === "3516" && view.transportReady && view.phase === "READY"

  async function load() {
    if (!usable || busy) return
    const generation = session.getLinkGeneration()
    setBusy(true); setError(null)
    try {
      const result = await session.runProtocol("DW-H5600 read alarms", () => readDwh5600Alarms(session))
      setOriginal(result.map(a => ({ ...a }))); setDraft(result.map(a => ({ ...a })))
      setLoadedGeneration(generation)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  useEffect(() => { if (usable && !draft) void load() }, [usable])
  const dirty = !!original && !!draft && JSON.stringify(original) !== JSON.stringify(draft)
  function patch(index: number, value: Partial<DwhAlarm>) {
    if (!draft || busy || !usable || stale) return
    const next = draft.map(a => ({ ...a })); next[index] = { ...next[index], ...value }; setDraft(next)
  }
  async function save() {
    if (loadedGeneration !== session.getLinkGeneration()) { setError("连接已变化，请重新读取手表数据"); return }
    if (!draft || !dirty || busy || !usable) return
    setBusy(true); setError(null)
    try {
      const expected = draft.map(a => ({ ...a }))
      const refreshed = await session.runProtocol("DW-H5600 write and verify alarms", async () => {
        await writeDwh5600Alarms(session, expected)
        return readDwh5600Alarms(session)
      })
      setOriginal(refreshed.map(a => ({ ...a })))
      assertSavedAlarms(expected, refreshed, ["enabled", "hour", "minute"])
      setDraft(refreshed.map(a => ({ ...a })))
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="闹钟" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3516" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft} /></Section>
    {!draft
      ? <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} /></Section>
      : <>
        <Section><HStack><Image systemName="alarm" foregroundStyle="secondaryLabel" /><Text font="headline">普通闹钟</Text><Spacer /><Text font="subheadline" foregroundStyle="secondaryLabel">{draft.filter(a => a.enabled).length} / {draft.length} 已启用</Text></HStack></Section>
        {draft.map((alarm, index) => <Section key={String(index)} header={<Text>闹钟 {index + 1}</Text>}>
          <Toggle title={formatClockParts(alarm.hour, alarm.minute)} value={alarm.enabled} onChanged={(value: boolean) => patch(index, { enabled: value })} />
          {alarm.enabled ? <DatePicker title="时间" value={dwhAlarmTimeValue(alarm)} onChanged={(value: number) => { const d = new Date(value); patch(index, { hour: d.getHours(), minute: d.getMinutes() }) }} displayedComponents={["hourAndMinute"]} datePickerStyle="compact" /> : null}
        </Section>)}
        <Section footer={<Text>DW-H5600 的整点报时是全局设置，不属于单个闹钟；请在“手表设置”里修改。</Text>}>
          <EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={() => { void save() }} onLoad={() => { void load() }} />
        </Section>
      </>}
  </List>
}

// GBD-200 module 3506. Protocol source: dakk/casio-gshock-bt-proto,
// PROTOCOL.md, Interval Timer; binary repeat, BCD seconds before minutes.
type GbdIntervalStep = { name: string; seconds: number }
type GbdIntervalTimer = { repeat: number; steps: GbdIntervalStep[] }
type GbdIntervalFrames = { config: number[]; names: number[][] }
function normalizeGbdTimerName(name: string): string {
  return name.toUpperCase().replace(/ /g, "_")
}
function validGbdTimerName(name: string): boolean {
  return name.length <= 14 && /^[A-Z0-9/+_!?&-]*$/.test(name)
}
function validateGbdIntervalTimer(timer: GbdIntervalTimer) {
  if (!Number.isInteger(timer.repeat) || timer.repeat < 1 || timer.repeat > 20 || timer.steps.length !== 5)
    throw new Error("循环次数须为 1–20，且必须有五个步骤")
  for (const step of timer.steps) {
    if (!validGbdTimerName(step.name)) throw new Error("名称限 14 个字符：A–Z、0–9、/ + - _ ! ? &")
    if (!Number.isInteger(step.seconds) || step.seconds < 0 || step.seconds > 3600)
      throw new Error("每个步骤时长须为 0–3600 秒")
  }
}
function decodeGbdIntervalTimer(frames: GbdIntervalFrames): GbdIntervalTimer {
  const config = normalizeFeatureResponse(frames.config)
  if (config.length !== 17 || config[0] !== FEATURE.INTERVAL_TIMER_CONFIG || frames.names.length !== 5)
    throw new Error("间歇计时器配置帧无效")
  const steps = frames.names.map((raw,i) => {
    const name = normalizeFeatureResponse(raw), offset = 2 + 3*i
    if (name.length !== 20 || name[0] !== FEATURE.INTERVAL_TIMER_NAME || name[1] !== i+1)
      throw new Error("步骤 " + (i+1) + " 名称响应无效")
    const bytes = name.slice(2)
    const end = bytes.indexOf(0)
    if (end >= 0 && bytes.slice(end).some(b => b !== 0)) throw new Error("名称填充字段异常")
    const label = String.fromCharCode(...(end < 0 ? bytes : bytes.slice(0,end)))
    const seconds = decodeBcdByte(config[offset]), minutes = decodeBcdByte(config[offset+1])
    if (seconds > 59 || minutes > 60 || (minutes === 60 && seconds !== 0)) throw new Error("步骤时长无效")
    return {name:label,seconds:minutes*60+seconds}
  })
  const value = {repeat:config[1],steps}
  validateGbdIntervalTimer(value)
  return value
}
function encodeGbdIntervalTimer(value: GbdIntervalTimer, baseline: GbdIntervalFrames): GbdIntervalFrames {
  validateGbdIntervalTimer(value)
  decodeGbdIntervalTimer(baseline)
  const config = [...normalizeFeatureResponse(baseline.config)]
  const bcd = (v:number) => ((Math.floor(v/10)<<4)|(v%10))
  config[1] = value.repeat
  const names = value.steps.map((step,i) => {
    config[2+i*3] = bcd(step.seconds%60)
    config[3+i*3] = bcd(Math.floor(step.seconds/60))
    // Preserve reserved byte in each config triplet, even if it is nonzero.
    return [FEATURE.INTERVAL_TIMER_NAME,i+1,...Array.from({length:18},(_,j)=>j<step.name.length?step.name.charCodeAt(j):0)]
  })
  return {config,names}
}
function sameGbdIntervalTimer(a: GbdIntervalTimer,b: GbdIntervalTimer) {
  return a.repeat===b.repeat && a.steps.length===b.steps.length &&
    a.steps.every((step,i)=>step.name===b.steps[i].name&&step.seconds===b.steps[i].seconds)
}
async function readGbdIntervalFrames(s: WatchSessionController): Promise<GbdIntervalFrames> {
  const config = await s.requestFeature([FEATURE.INTERVAL_TIMER_CONFIG],"间歇计时器 0x2A")
  const names: number[][] = []
  for (let slot=1;slot<=5;slot++) names.push(await s.requestFeature([FEATURE.INTERVAL_TIMER_NAME,slot],"间歇计时器步骤 "+slot+" 0x44"))
  const frames = {config,names}
  decodeGbdIntervalTimer(frames)
  return frames
}
async function readGbdIntervalTimer(s: WatchSessionController): Promise<GbdIntervalTimer> {
  return decodeGbdIntervalTimer(await readGbdIntervalFrames(s))
}
async function writeGbdIntervalTimer(s: WatchSessionController, expected: GbdIntervalTimer, original: GbdIntervalTimer): Promise<GbdIntervalTimer> {
  validateGbdIntervalTimer(expected)
  if (!expected.steps.some(step=>step.seconds>0)) throw new Error("至少设置一个非零时长步骤")
  const baseline = await readGbdIntervalFrames(s)
  if (!sameGbdIntervalTimer(decodeGbdIntervalTimer(baseline),original))
    throw new Error("手表上的计时器已变化，请重新读取后编辑")
  const frames = encodeGbdIntervalTimer(expected,baseline)
  let writeStarted = false
  try {
    // The official transaction sends all five names in order, then the config.
    writeStarted = true
    for (let i=0;i<5;i++) await s.write2D(frames.names[i],"写入间歇计时器步骤 "+(i+1))
    await s.write2D(frames.config,"写入间歇计时器 0x2A")
    const actual = await readGbdIntervalTimer(s)
    if (!sameGbdIntervalTimer(actual,expected)) throw new Error("计时器读回不一致")
    return actual
  } catch(e) {
    if (writeStarted) throw new Error("计时器写入未确认，手表可能已部分修改；请重新读取。"+String(e))
    throw e
  }
}
type GbdWorldClock = {home:Gbd200WireZone;world:Gbd200WireZone}
type GbdWorldFrames = {state:number[];homeDst:number[];worldDst:number[];homeName:number[];worldName:number[]}
const GBD_FIXED_CITIES = [
  {name:"UTC",q:0},{name:"DUBAI",q:16},{name:"DELHI",q:22},{name:"KATHMANDU",q:23},
  {name:"BANGKOK",q:28},{name:"HONG KONG",q:32},{name:"SINGAPORE",q:32},{name:"TOKYO",q:36},
  {name:"HONOLULU",q:-40},{name:"RIYADH",q:12},{name:"KARACHI",q:20}
] as const
async function readGbdWorldFrames(s:WatchSessionController):Promise<GbdWorldFrames>{
  const state=await s.requestFeature([FEATURE.DST_WATCH_STATE,0],"读取世界时间状态")
  const homeDst=await s.requestFeature([FEATURE.DST_SETTING,0],"读取本地时区")
  const worldDst=await s.requestFeature([FEATURE.DST_SETTING,1],"读取世界时区")
  const homeName=await s.requestFeature([FEATURE.WORLD_CITIES,0],"读取本地城市")
  const worldName=await s.requestFeature([FEATURE.WORLD_CITIES,1],"读取世界城市")
  return {state,homeDst,worldDst,homeName,worldName}
}
function decodeGbdWorldFrames(f:GbdWorldFrames):GbdWorldClock{
  if(f.state[0]!==FEATURE.DST_WATCH_STATE||f.homeDst[0]!==FEATURE.DST_SETTING||f.worldDst[0]!==FEATURE.DST_SETTING||f.homeName[0]!==FEATURE.WORLD_CITIES||f.worldName[0]!==FEATURE.WORLD_CITIES||f.state[1]!==0||f.state[2]!==1)throw new Error("时区数据槽位异常")
  return {home:decodeGbd200WorldZone(f.state,f.homeDst,f.homeName,0),world:decodeGbd200WorldZone(f.state,f.worldDst,f.worldName,1)}
}
async function readGbdWorldClock(s:WatchSessionController):Promise<GbdWorldClock>{return decodeGbdWorldFrames(await readGbdWorldFrames(s))}
function gbdClockOffsetLabel(value:Gbd200WireZone):string{
  const signed=(b:number)=>b>127?b-256:b
  const q=signed(value.offset)+((value.dstSetting&1)?signed(value.dstOffset):0)
  const mins=Math.abs(q*15)
  return "UTC"+(q<0?"−":"+")+String(Math.floor(mins/60)).padStart(2,"0")+":"+String(mins%60).padStart(2,"0")
}
function patchGbdFixedWorld(f:GbdWorldFrames,city:string):GbdWorldFrames{
  decodeGbdWorldFrames(f)
  const selected=GBD_FIXED_CITIES.find(c=>c.name===city)
  if(!selected)throw new Error("仅支持已定义的固定时区城市")
  if(f.state.length!==15||f.worldDst.length!==7||f.worldName.length!==20)throw new Error("时区帧长度不符合已知格式，拒绝写入")
  const state=[...f.state],worldDst=[...f.worldDst]
  // Same wire encoding as the existing clock transaction; keep home and unknown bytes.
  state[4]=(state[4]&~3)|2;state[7]=0;state[8]=0
  worldDst[2]=0;worldDst[3]=0;worldDst[4]=selected.q&255;worldDst[5]=0;worldDst[6]=0
  const zone:Gbd200WireZone={numberA:0,numberB:0,offset:selected.q&255,dstOffset:0,dstRules:0,dstSetting:2,name:city}
  return {...f,state,worldDst,worldName:gbd200WorldCityFrame(1,zone)}
}
async function writeGbdFixedWorld(s:WatchSessionController,city:string,original:GbdWorldClock):Promise<GbdWorldClock>{
  const baseline=await readGbdWorldFrames(s),before=decodeGbdWorldFrames(baseline)
  if(JSON.stringify(before)!==JSON.stringify(original))throw new Error("手表时区已变化，请重新读取")
  const desired=patchGbdFixedWorld(baseline,city)
  const expected=decodeGbdWorldFrames(desired)
  const generation=s.getLinkGeneration()
  let started=false
  try{
    started=true
    await s.write2D([0x21,0,1],"世界时间编辑开始")
    await s.write2D(desired.state,"写入世界时间状态")
    await s.write2D(desired.worldDst,"写入世界时区")
    await s.write2D(desired.worldName,"写入世界城市")
    await s.write2D([0x21,1,1],"世界时间编辑结束 A")
    await s.write2D([0x21,0,4],"世界时间编辑结束 B")
    await s.write2D([0x21,1,4],"世界时间编辑结束 C")
    const actual=await readGbdWorldClock(s)
    if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error("世界时间或本地时区读回不一致")
    return actual
  }catch(e){if(started){s.abortActivityTransfer(generation,e);throw new Error("世界时间写入未确认，请重新读取；"+String(e))}throw e}
}

function DwhTimerView() {
  const view = useSessionView()
  const [original, setOriginal] = useState<number | null>(null)
  const [draft, setDraft] = useState<number | null>(null)
  const [loadedGeneration, setLoadedGeneration] = useState<number | null>(null)
  const stale = loadedGeneration != null && loadedGeneration !== session.getLinkGeneration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usable = view.module === "3516" && view.transportReady && view.phase === "READY"
  async function load() {
    if (!usable || busy) return
    const generation = session.getLinkGeneration()
    setBusy(true); setError(null)
    try { const value = await session.runProtocol("DW-H5600 read timer", () => readDwh5600Timer(session)); setOriginal(value); setDraft(value); setLoadedGeneration(generation) }
    catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  useEffect(() => { if (usable && draft == null) void load() }, [usable])
  const total = draft ?? 0, hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), seconds = total % 60
  const setParts = (h: number, m: number, sec: number) => { if (draft != null && original != null && usable && !busy && !stale) setDraft(h * 3600 + m * 60 + sec) }
  async function save() {
    if (loadedGeneration !== session.getLinkGeneration()) { setError("连接已变化，请重新读取手表数据"); return }
    if (draft == null || draft === original || busy || !usable) return
    setBusy(true); setError(null)
    try {
      const expected = draft
      const value = await session.runProtocol("DW-H5600 write and verify timer", async () => {
        await writeDwh5600Timer(session, expected)
        return readDwh5600Timer(session)
      })
      setOriginal(value)
      if (expected !== value) throw new Error("倒计时读回不一致：期望 " + expected + " 秒，实际 " + value + " 秒")
      setDraft(value)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="倒计时器" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3516" view={view} busy={busy} dirty={draft != null && draft !== original} stale={stale} usable={usable} error={error} loaded={draft != null} /></Section>
    <Section>
      <VStack alignment="center" spacing={8}>
        <Image systemName="timer" foregroundStyle="secondaryLabel" />
        <Text font="largeTitle" fontWeight="semibold">{draft == null ? "—:—:—" : formatClockParts(hours, minutes, seconds)}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">倒计时时长</Text>
      </VStack>
    </Section>
    {draft != null ? <Section header={<Text>调整时长</Text>}>
      <Picker title="小时" pickerStyle="navigationLink" value={hours} onChanged={(value: number) => setParts(value, minutes, seconds)}>{Array.from({ length: 24 }, (_, i) => <Text key={String(i)} tag={i}>{i} 小时</Text>)}</Picker>
      <Picker title="分钟" pickerStyle="navigationLink" value={minutes} onChanged={(value: number) => setParts(hours, value, seconds)}>{Array.from({ length: 60 }, (_, i) => <Text key={String(i)} tag={i}>{i} 分</Text>)}</Picker>
      <Picker title="秒" pickerStyle="navigationLink" value={seconds} onChanged={(value: number) => setParts(hours, minutes, value)}>{Array.from({ length: 60 }, (_, i) => <Text key={String(i)} tag={i}>{i} 秒</Text>)}</Picker>
    </Section> : null}
    <Section>
      <EditorActions dirty={draft != null && draft !== original} stale={stale} busy={busy} usable={usable} loaded={draft != null} onSave={() => { void save() }} onLoad={() => { void load() }} />
    </Section>
  </List>
}

function GbdIntervalTimerView() {
  const view = useSessionView()
  const [original,setOriginal] = useState<GbdIntervalTimer|null>(null)
  const [draft,setDraft] = useState<GbdIntervalTimer|null>(null)
  const [generation,setGeneration] = useState<number|null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState<string|null>(null)
  const [mustReload,setMustReload] = useState(false)
  const working = useRef(false)
  const usable = view.module==="3506" && view.phase==="READY" && view.transportReady && view.protocolReady
  const stale = generation!==null && (generation!==session.getLinkGeneration() || mustReload)
  const dirty = !!original && !!draft && !sameGbdIntervalTimer(original,draft)
  const editable = usable && !busy && !stale
  const copy = (v:GbdIntervalTimer):GbdIntervalTimer=>({repeat:v.repeat,steps:v.steps.map(step=>({...step}))})
  async function load() {
    if (!usable || working.current) return
    const epoch=session.getLinkGeneration()
    working.current=true;setBusy(true);setError(null)
    try {
      const value=await session.runProtocol("read GBD interval timer",()=>readGbdIntervalTimer(session))
      if(epoch!==session.getLinkGeneration()) throw new Error("连接已变化")
      setOriginal(value);setDraft(copy(value));setGeneration(epoch);setMustReload(false)
    } catch(e){setError(String(e))} finally {working.current=false;setBusy(false)}
  }
  useEffect(()=>{if(usable&&!draft)void load()},[usable])
  function patchStep(index:number,patch:Partial<GbdIntervalStep>) {
    if (!editable || working.current) return
    setDraft(current=>current?{...current,steps:current.steps.map((step,i)=>i===index?{...step,...patch}:step)}:null)
  }
  async function save() {
    if(!usable||!original||!draft||!dirty||stale||working.current)return
    if(generation!==session.getLinkGeneration()){setMustReload(true);return}
    working.current=true;setBusy(true);setError(null)
    const expected=copy(draft)
    try {
      validateGbdIntervalTimer(expected)
      if(!expected.steps.some(step=>step.seconds>0))throw new Error("至少设置一个非零时长步骤")
    }catch(e){setError(String(e));working.current=false;setBusy(false);return}
    try {
      const actual=await session.runProtocol("write and verify GBD interval timer",()=>writeGbdIntervalTimer(session,expected,original))
      if(generation!==session.getLinkGeneration())throw new Error("连接已变化，请重新读取")
      setOriginal(actual);setDraft(copy(actual));setMustReload(false)
    }catch(e){setMustReload(true);setError(String(e))}finally{working.current=false;setBusy(false)}
  }
  const sum=draft?.steps.reduce((n,step)=>n+step.seconds,0)??0
  const format=(seconds:number)=>String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0")
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="间歇计时器" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3506" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft}/></Section>
    {draft?<><Section>
      <VStack alignment="leading" spacing={8}>
        <Text font="caption" foregroundStyle="secondaryLabel">每轮训练时长</Text>
        <Text font="largeTitle" fontWeight="semibold">{format(sum)}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">共 {draft.repeat} 轮 · {format(sum*draft.repeat)} · {draft.steps.filter(step=>step.seconds>0).length} 个有效步骤</Text>
      </VStack>
      <Picker title="循环次数" value={draft.repeat} pickerStyle="navigationLink" disabled={!editable}
        onChanged={(value:number)=>{if(editable&&!working.current)setDraft(current=>current?{...current,repeat:value}:null)}}>
        {Array.from({length:20},(_,i)=><Text key={String(i)} tag={i+1}>{i+1} 次</Text>)}
      </Picker>
    </Section>
    {draft.steps.map((step,i)=><Section key={String(i)} header={<HStack><Text>步骤 {i+1}</Text><Spacer/><Text foregroundStyle="secondaryLabel">{step.seconds?format(step.seconds):"跳过"}</Text></HStack>}>
      <TextField title="名称（最多14字符）" value={step.name} disabled={!editable}
        onChanged={(value:string)=>patchStep(i,{name:normalizeGbdTimerName(value)})}/>
      {!validGbdTimerName(step.name)?<Text font="caption" foregroundStyle="systemRed">名称只能使用大写英文字母、数字及 / + - _ ! ? &amp;</Text>:null}
      <Picker title="分钟" pickerStyle="navigationLink" value={Math.floor(step.seconds/60)} disabled={!editable}
        onChanged={(value:number)=>patchStep(i,{seconds:value*60+(value===60?0:step.seconds%60)})}>
        {Array.from({length:61},(_,m)=><Text key={String(m)} tag={m}>{m} 分</Text>)}
      </Picker>
      <Picker title="秒" pickerStyle="navigationLink" value={step.seconds%60} disabled={!editable||step.seconds===3600}
        onChanged={(value:number)=>patchStep(i,{seconds:Math.floor(step.seconds/60)*60+value})}>
        {Array.from({length:60},(_,sec)=><Text key={String(sec)} tag={sec}>{sec} 秒</Text>)}
      </Picker>
      {step.seconds>0?<Button title="跳过此步骤" buttonStyle="borderless" disabled={!editable} action={()=>patchStep(i,{seconds:0})}/>:null}
    </Section>)}
    </>:null}
    <Section footer={<Text>00:00 表示跳过。保存前重新读取原设置，写入后逐项验证。</Text>}>
      <EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!draft} onSave={()=>{void save()}} onLoad={()=>{void load()}}/>
    </Section>
  </List>
}
// HCI: watch sends 0A 02, phone acknowledges 0A 01.
// Bounded local speech, never changes system volume, routing, or silent-mode policy.
let finderLastAt = 0
let finderGeneration = -1
let finderRunning = false
let finderStatus = "尚未收到手表请求"
const finderListeners = new Set<()=>void>()
function emitFinder(){ for(const listener of finderListeners){try{listener()}catch(_){}} }
function setFinderStatus(status:string){finderStatus=status;emitFinder()}
function finderReady(s:WatchSessionController, generation:number) {
  const v=s.getState()
  return s.getLinkGeneration()===generation && v.module==="3506" && v.phase==="READY" && v.transportReady && v.protocolReady
}
async function playFinderSound() {
  const api=(globalThis as any).Speech
  if(typeof api?.speak!=="function")throw new Error("当前 Scripting 无语音播放接口")
  if(api.isSpeaking===true)throw new Error("手机正在播放语音")
  await api.speak("手机在这里。手机在这里。", {voiceLanguage:"zh-CN",volume:1})
}
async function handleGbdPhoneFinder(s:WatchSessionController) {
  const generation=s.getLinkGeneration(),now=Date.now()
  if(!finderReady(s,generation))return
  if(finderRunning || (finderGeneration===generation && now>=finderLastAt && now-finderLastAt<5000))return
  finderRunning=true;finderGeneration=generation;finderLastAt=now
  try {
    setFinderStatus("收到手表查找请求")
    await s.runProtocol("GBD-200 phone finder ACK",async()=>{
      if(!finderReady(s,generation))throw new Error("连接已变化")
      await s.write2D([FEATURE.ALERT_LEVEL,0x01],"Phone Finder ACK")
    })
    if(!finderReady(s,generation))return
    await playFinderSound()
    setFinderStatus("已应答并请求播放声音")
  }catch(e){setFinderStatus("查找手机未完成："+String(e));throw e}
  finally{finderRunning=false;emitFinder()}
}
function PhoneFinderView(){
  const view=useSessionView(),[,refresh]=useState(0),[testing,setTesting]=useState(false)
  useEffect(()=>{let n=0;const listener=()=>refresh(++n);finderListeners.add(listener);return()=>{finderListeners.delete(listener)}},[])
  const ready=view.module==="3506"&&view.phase==="READY"&&view.protocolReady&&view.transportReady
  async function test(){if(testing||finderRunning)return;setTesting(true);try{await playFinderSound();setFinderStatus("本机测试已请求播放声音")}catch(e){setFinderStatus(String(e))}finally{setTesting(false)}}
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="查找手机" navigationBarTitleDisplayMode="inline">
    <Section><VStack alignment="leading" spacing={8}><Image systemName="iphone.radiowaves.left.and.right" font="largeTitle"/><Text font="headline">{ready?"等待手表查找请求":"请连接手表"}</Text><Text font="caption" foregroundStyle="secondaryLabel">{finderStatus}</Text></VStack>
    <Button title="测试手机提示音" systemImage="speaker.wave.2" disabled={testing||finderRunning} action={()=>{void test()}}/></Section>
    <Section footer={<Text>需要脚本运行并保持蓝牙连接。声音受 iOS 音量、音频路由及后台执行限制，未绕过静音模式。</Text>}><Text>在 GBD-200 上执行查找手机。</Text></Section>
  </List>
}

function GbdWorldClockView(){
  const view=useSessionView()
  const [clock,setClock]=useState<GbdWorldClock|null>(null)
  const [choice,setChoice]=useState("")
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<string|null>(null)
  const [generation,setGeneration]=useState<number|null>(null)
  const [reload,setReload]=useState(false)
  const working=useRef(false)
  const usable=view.module==="3506"&&view.phase==="READY"&&view.protocolReady&&view.transportReady
  const stale=generation!==null&&(generation!==session.getLinkGeneration()||reload)
  const dirty=!!clock&&!!choice&&choice!==clock.world.name
  async function load(){
    if(!usable||working.current)return
    working.current=true;setBusy(true);setError(null)
    const epoch=session.getLinkGeneration()
    try{
      const value=await session.runProtocol("read world clock",()=>readGbdWorldClock(session))
      if(epoch!==session.getLinkGeneration())throw new Error("连接已变化")
      setClock(value);setChoice("");setGeneration(epoch);setReload(false)
    }catch(e){setError(String(e))}finally{working.current=false;setBusy(false)}
  }
  async function save(){
    if(!clock||!dirty||!usable||stale||working.current||generation!==session.getLinkGeneration())return
    working.current=true;setBusy(true);setError(null)
    try{
      const value=await session.runProtocol("write verified world clock",()=>writeGbdFixedWorld(session,choice,clock))
      if(generation!==session.getLinkGeneration())throw new Error("连接已变化")
      setClock(value);setChoice("");setReload(false)
    }catch(e){setReload(true);setError(String(e))}finally{working.current=false;setBusy(false)}
  }
  useEffect(()=>{if(usable&&!clock)void load()},[usable])
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="世界时间" navigationBarTitleDisplayMode="inline">
    <Section><EditorStatus module="3506" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!clock}/></Section>
    {clock?[{title:"本地时间",zone:clock.home},{title:"世界时间",zone:clock.world}].map(item=>
      <Section key={item.title} header={<Text>{item.title}</Text>}><VStack alignment="leading" spacing={6}>
          <Text font="title2" fontWeight="semibold">{item.zone.name}</Text>
          <Text font="headline">{gbdClockOffsetLabel(item.zone)}</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">{(item.zone.dstSetting&2)?"夏令时自动":(item.zone.dstSetting&1)?"夏令时开启":"夏令时关闭"}</Text>
      </VStack></Section>):null}
    {clock?<Section footer={<Text>仅开放固定 UTC 偏移的城市；不修改本地时间。夏令时城市编辑待验证。</Text>}>
      <Picker title="选择世界城市" pickerStyle="navigationLink" value={choice} disabled={!usable||busy||stale} onChanged={(v:string)=>setChoice(v)}>
        <Text tag="">保留当前城市</Text>{GBD_FIXED_CITIES.map(c=><Text key={c.name} tag={c.name}>{c.name}</Text>)}
      </Picker>
    </Section>:null}
    <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable} loaded={!!clock} onSave={()=>{void save()}} onLoad={()=>{void load()}}/></Section>
  </List>
}

function ActivityMetric({ title, value, unit, icon }: { title: string; value: number | null | undefined; unit: string; icon: string }) {
  return <VStack alignment="leading" spacing={8} frame={{maxWidth:"infinity"}} padding={12} background="systemGray6" clipShape={{type:"rect",cornerRadius:14}}>
    <HStack spacing={6}><Image systemName={icon} foregroundStyle="secondaryLabel" /><Text font="caption" foregroundStyle="secondaryLabel">{title}</Text><Spacer/></HStack>
    <HStack alignment="firstTextBaseline" spacing={4}><Text font="title" fontWeight="semibold" lineLimit={1}>{value == null ? "—" : value.toLocaleString("zh-CN")}</Text><Text font="caption" foregroundStyle="secondaryLabel">{unit}</Text><Spacer/></HStack>
  </VStack>
}
function ActivityReadingStatus({ at, busy, usable, error }: { at?: string; busy: boolean; usable: boolean; error: string | null }) {
  return <VStack alignment="leading" spacing={5}>
    {busy ? <HStack spacing={8}><ProgressView progressViewStyle="circular" /><Text font="caption">正在读取手表数据…</Text></HStack> :
      <Text font="caption" foregroundStyle="secondaryLabel">{at ? "最近同步：" + at : "尚未读取活动数据"}</Text>}
    {!usable ? <Text font="caption" foregroundStyle="secondaryLabel">手表未就绪，连接后可重新读取。</Text> : null}
    {error ? <Text foregroundStyle="systemRed">{error}</Text> : null}
  </VStack>
}
// Local daily snapshots, not an invented full history. One latest observation per date and device.
type DailyActivity = { at: string; syncedAt: number; steps: number | null; calories: number | null; distanceMeters: number | null; warnings: string[]; hourly?:GbdHourlySample[]; wireHours?:GbdWireHours; clockEvidence?:GbdClockEvidence }
type ActivityArchive = { version: 1; peripheralId: string; days: DailyActivity[] }
const ACTIVITY_CACHE_PREFIX = "casio.watches.activityV1."
function activityCacheKey(module: WatchModule, id: string) { return ACTIVITY_CACHE_PREFIX + module + "." + id.toUpperCase() }
const activityListeners = new Set<() => void>()
let activityJob: { module: WatchModule; id: string; generation: number; promise: Promise<void> } | null = null
let activityError: { module: WatchModule; id: string; message: string } | null = null
function recordActivitySync(module:WatchModule,id:string,phase:string,generation:number,detail?:string){
  if(registry.getWatch(module).peripheralId!==id)return
  try{Storage.set(activityCacheKey(module,id)+".status",{phase,generation,at:Date.now(),detail:detail?.slice(0,300)??null},SHARED_STORAGE)}catch(e){logError("活动同步诊断",e)}
}
function emitActivity() { for (const listener of activityListeners) { try { listener() } catch (_) {} } }
function isActivityTime(at: unknown): at is string {
  if (typeof at !== "string") return false
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(at)
  return !!m && Number(m[1]) >= 2000 && Number(m[1]) <= 2099 && validActivityDate(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0))
}
function localDateKey(now = new Date()): string {
  return String(now.getFullYear()) + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0")
}
function validActivityNumber(n: unknown): n is number | null {
  return n === null || (typeof n === "number" && Number.isFinite(n) && n >= 0)
}
function validDailyActivity(v: unknown): v is DailyActivity {
  if (!v || typeof v !== "object") return false
  const r = v as DailyActivity
  return isActivityTime(r.at) && typeof r.syncedAt === "number" && Number.isFinite(r.syncedAt) &&
    validActivityNumber(r.steps) && validActivityNumber(r.calories) && validActivityNumber(r.distanceMeters) &&
    (r.steps !== null || r.calories !== null || r.distanceMeters !== null) &&
    Array.isArray(r.warnings) && r.warnings.every(w => typeof w === "string") &&
    (r.wireHours===undefined||validWireHours(r.wireHours)) && (r.clockEvidence===undefined||validClockEvidence(r.clockEvidence)) &&
    (r.hourly===undefined || (Array.isArray(r.hourly)&&r.hourly.length<=24&&new Set(r.hourly.map(h=>h?.hour)).size===r.hourly.length&&r.hourly.every(h=>!!h&&Number.isInteger(h.hour)&&h.hour>=0&&h.hour<=23&&validActivityNumber(h.steps)&&validActivityNumber(h.calories))))
}
function mergeActivityDays(existing: DailyActivity[], incoming: DailyActivity): DailyActivity[] {
  if (!validDailyActivity(incoming)) throw new Error("手表活动数据时间或数值无效，未写入历史")
  const byDate = new Map<string, DailyActivity>()
  for (const entry of [...existing.filter(validDailyActivity), incoming]) {
    const day = entry.at.slice(0, 10), previous = byDate.get(day)
    if (!previous || entry.at > previous.at || (entry.at === previous.at && entry.syncedAt >= previous.syncedAt)) {
      const bins=new Map<number,GbdHourlySample>((previous?.hourly??[]).map(h=>[h.hour,h]))
      for(const h of entry.hourly??[]){const old=bins.get(h.hour);bins.set(h.hour,{hour:h.hour,steps:h.steps??old?.steps??null,calories:h.calories??old?.calories??null})}
      byDate.set(day,bins.size?{...entry,hourly:[...bins.values()].sort((a,b)=>a.hour-b.hour)}:entry)
    }
  }
  return [...byDate.values()].sort((a,b) => b.at.localeCompare(a.at)).slice(0, 90)
}
// A missing archive is empty; corrupted or unreadable data is NOT empty.
function readActivityArchive(module: WatchModule): DailyActivity[] {
  const id = registry.getWatch(module).peripheralId
  if (!id) return []
  const stored = Storage.get<ActivityArchive>(activityCacheKey(module, id), SHARED_STORAGE)
  if (stored == null) return []
  if (stored.version !== 1 || typeof stored.peripheralId !== "string" ||
      stored.peripheralId.toUpperCase() !== id.toUpperCase() || !Array.isArray(stored.days) ||
      !stored.days.every(validDailyActivity)) throw new Error("活动历史格式异常，已保护原记录，禁止覆盖")
  if (!stored.days.length) return []
  return mergeActivityDays(stored.days.slice(1), stored.days[0])
}
function viewActivityArchive(module: WatchModule): { days: DailyActivity[]; error: string | null } {
  try { return {days: readActivityArchive(module), error: null} }
  catch(e) { return {days: [], error: "活动历史读取失败：" + String(e)} }
}
function saveActivitySnapshot(module: WatchModule, id: string, snapshot: DailyActivity) {
  if (registry.getWatch(module).peripheralId !== id) throw new Error("设备登记已变化，取消保存")
  const days = mergeActivityDays(readActivityArchive(module), snapshot)
  if (!Storage.set(activityCacheKey(module, id), { version: 1, peripheralId: id, days }, SHARED_STORAGE)) throw new Error("活动缓存保存失败")
}
function syncActivitySnapshot(module: WatchModule): Promise<void> {
  const id = registry.getWatch(module).peripheralId
  const v = session.getState(), generation = session.getLinkGeneration()
  if (!id || v.module !== module || v.phase !== "READY" || !v.transportReady || (module === "3506" && !v.protocolReady))
    return Promise.reject(new Error("请先连接并初始化手表"))
  if (sportJob || dwhHealthJob) return Promise.reject(new Error("其他健康或训练记录同步中"))
  if (activityJob) {
    if (activityJob.module === module && activityJob.id === id && activityJob.generation === generation) return activityJob.promise
    return Promise.reject(new Error("其他设备正在同步"))
  }
  activityError = null
  recordActivitySync(module,id,"running",generation)
  const work = Promise.resolve().then(async () => {
    readActivityArchive(module) // Verify local history before starting BLE I/O.
    if (session.getLinkGeneration() !== generation || session.currentTarget()?.module !== module) throw new Error("连接已变化，取消同步")
    let snapshot: DailyActivity
    if (module === "3506") {
      const a = await session.runProtocol("GBD-200 activity snapshot", () => fetchGbd200Activity(session))
      snapshot = { at: a.at, syncedAt: Date.now(), steps: a.steps, calories: a.calories, distanceMeters: null, warnings: a.warnings, hourly: a.hourly, wireHours:a.wireHours,clockEvidence:a.clockEvidence }
    } else {
      const a = await session.runProtocol("DW-H5600 activity snapshot", () => fetchDwh5600Steps(session))
      snapshot = { at: a.at, syncedAt: Date.now(), steps: a.steps, calories: null, distanceMeters: a.distanceMeters, warnings: a.warnings }
    }
    if (session.getLinkGeneration() !== generation || session.currentTarget()?.module !== module) throw new Error("连接已变化，取消保存")
    saveActivitySnapshot(module, id, snapshot)
    recordActivitySync(module,id,"success",generation)
  }).catch(e => {
    if (registry.getWatch(module).peripheralId === id && session.getLinkGeneration()===generation) activityError = { module, id, message: String(e) }
    recordActivitySync(module,id,"failed",generation,String(e))
    throw e
  })
  const job = { module, id, generation, promise: work }
  activityJob = job; emitActivity()
  const finish = () => { if (activityJob === job) activityJob = null; emitActivity() }
  void work.then(finish, finish)
  return work
}
const autoActivityAttempts = new Map<string, ActivityAttempt>()
async function syncReadyWatch(target: TargetWatch, reason: AutoTimeReason) {
  const generation = session.getLinkGeneration(), id = registry.getWatch(target.module).peripheralId
  if(!id||session.currentTarget()?.module!==target.module||session.getState().phase!=="READY"||sportJob||activityJob||dwhHealthJob)return
  try { await maybeAutoTimeSync(target, reason) } catch(e) { logError("自动对时", e) }
  // The full module-3516 LifeLog is a long, explicit transfer until real-watch acceptance.
  if(target.module==="3516")return
  // Let the post-init state transition settle before activity I/O.
  if (reason === "connection-ready" && target.module === "3506") await wait(4000)
  if (!id || session.getLinkGeneration() !== generation || session.currentTarget()?.module !== target.module ||
      session.getState().phase !== "READY" || activityJob || sportJob) return
  const key = activityCacheKey(target.module,id), now = Date.now()
  try {
    const latest = readActivityArchive(target.module).reduce<DailyActivity|null>((best,d)=>!best||d.syncedAt>best.syncedAt?d:best,null)
    if(!shouldAutoReadActivity(now,generation,latest??null,localDateKey(),autoActivityAttempts.get(key)))return
    autoActivityAttempts.set(key,{generation,at:now})
    await syncActivitySnapshot(target.module)
  } catch(e) {
    if (registry.getWatch(target.module).peripheralId === id) {
      activityError = {module:target.module,id,message:String(e)}
      emitActivity()
    }
    logError("自动活动同步",e)
  }
}
function useActivityRevision() {
  const [, setRevision] = useState(0)
  useEffect(() => {
    let revision = 0
    const listener = () => setRevision(++revision)
    activityListeners.add(listener)
    listener()
    return () => { activityListeners.delete(listener) }
  }, [])
}
function requestActivity(module: WatchModule) {
  const id = registry.getWatch(module).peripheralId
  const generation = session.getLinkGeneration()
  void syncActivitySnapshot(module).catch(e => {
    if (id && registry.getWatch(module).peripheralId === id && session.getLinkGeneration() === generation) {
      activityError = { module, id, message: String(e) }; emitActivity()
    }
  })
}
// App-only goal. No undocumented TARGET_VAL writes.
function localStepGoalKey(module:WatchModule,id:string){return "casio.watches.localStepGoalV1."+module+"."+id.toUpperCase()}
function parseLocalStepGoal(value:unknown):number|null{
  return typeof value==="number"&&Number.isInteger(value)&&value>=100&&value<=100000?value:null
}
function readLocalStepGoal(module:WatchModule):number|null{
  const id=registry.getWatch(module).peripheralId
  if(!id)return null
  try{return parseLocalStepGoal(Storage.get(localStepGoalKey(module,id),SHARED_STORAGE))}catch(e){logError("本地步数目标",e);return null}
}
function saveLocalStepGoal(module:WatchModule,id:string,goal:number){
  if(registry.getWatch(module).peripheralId!==id)throw new Error("设备已变化")
  if(parseLocalStepGoal(goal)===null)throw new Error("请输入 100–100000 的整数步数")
  if(!Storage.set(localStepGoalKey(module,id),goal,SHARED_STORAGE))throw new Error("保存本地目标失败")
  emitActivity()
}
// TARGET_VAL: public probe_casio.py _target_val_exchange; explicit complete
// configuration required because two fields cannot be read back from the watch.
type GbdGoals={steps:number;kcal:number;monthDistance100m:number;monthMinutes:number;dayDistance5m:number}
type GbdReadableGoals=Pick<GbdGoals,"steps"|"monthDistance100m"|"monthMinutes">
const GBD_GOAL_FIELDS=[
  {key:"steps",title:"每日步数（步）",scale:1},
  {key:"kcal",title:"每日消耗（kcal）",scale:1},
  {key:"dayDistance5m",title:"每日距离（km）",scale:200},
  {key:"monthDistance100m",title:"每月距离（km）",scale:10},
  {key:"monthMinutes",title:"每月运动时长（分钟）",scale:1}
] as const
function decodeGbdGoals(raw:number[]):GbdReadableGoals{
  const b=normalizeFeatureResponse(raw)
  if(b.length!==15||b[0]!==FEATURE.SETTING_FOR_TARGET_VALUE||b.some(v=>!Number.isInteger(v)||v<0||v>255))throw new Error("运动目标帧格式异常")
  const u=(i:number)=>b[i]|(b[i+1]<<8)
  return {steps:u(1),monthDistance100m:u(6),monthMinutes:u(9)}
}
function validateGbdGoals(g:GbdGoals){
  for(const f of GBD_GOAL_FIELDS){const v=g[f.key];if(!Number.isInteger(v)||v<1||v>65535)throw new Error(f.title+" 超出协议范围或精度")}
}
function parseGbdGoalsDraft(d:Record<keyof GbdGoals,string>):GbdGoals{
  const g={} as GbdGoals
  for(const f of GBD_GOAL_FIELDS){
    const raw=d[f.key].trim()
    if(!/^\d+(?:\.\d+)?$/.test(raw))throw new Error("请填写 "+f.title)
    const v=Number(raw)*f.scale,rounded=Math.round(v)
    if(!Number.isFinite(v)||Math.abs(v-rounded)>1e-7)throw new Error(f.title+" 不符合步进精度")
    g[f.key]=rounded
  }
  validateGbdGoals(g);return g
}
function patchGbdGoalFrame(raw:number[],g:GbdGoals,cycle:1|2):number[]{
  decodeGbdGoals(raw);validateGbdGoals(g)
  const b=[...normalizeFeatureResponse(raw)]
  const put=(i:number,v:number)=>{b[i]=v&255;b[i+1]=(v>>>8)&255}
  put(1,g.steps);put(6,g.monthDistance100m);put(9,g.monthMinutes)
  // Match the public probe: kcal in cycle 1, daily distance in cycle 2.
  if(cycle===1)put(4,g.kcal);else put(11,g.dayDistance5m)
  return b
}
function sameReadableGoals(a:GbdReadableGoals,b:GbdReadableGoals){
  return a.steps===b.steps&&a.monthDistance100m===b.monthDistance100m&&a.monthMinutes===b.monthMinutes
}
async function writeGbdGoals(s:WatchSessionController,g:GbdGoals):Promise<GbdReadableGoals>{
  validateGbdGoals(g)
  const generation=s.getLinkGeneration()
  let started=false
  try{
    started=true
    const first=await s.requestFeature([FEATURE.SETTING_FOR_TARGET_VALUE],"运动目标第一阶段")
    await s.write2D(patchGbdGoalFrame(first,g,1),"写入运动目标第一阶段")
    const second=await s.requestFeature([FEATURE.SETTING_FOR_TARGET_VALUE],"运动目标第二阶段")
    await s.write2D(patchGbdGoalFrame(second,g,2),"写入运动目标第二阶段")
    // Verify on a new exchange; echo only after the readable values agree.
    const check1=await s.requestFeature([FEATURE.SETTING_FOR_TARGET_VALUE],"运动目标读回 1")
    const firstReadback=decodeGbdGoals(check1)
    // First-stage steps are not the final daily step target in the capture.
    if(firstReadback.monthDistance100m!==g.monthDistance100m||firstReadback.monthMinutes!==g.monthMinutes)throw new Error("月目标读回不一致")
    await s.write2D(patchGbdGoalFrame(check1,g,1),"完成验证阶段 1")
    const check2=await s.requestFeature([FEATURE.SETTING_FOR_TARGET_VALUE],"运动目标读回 2")
    const actual=decodeGbdGoals(check2)
    if(!sameReadableGoals(actual,g))throw new Error("第二阶段读回不一致")
    await s.write2D(patchGbdGoalFrame(check2,g,2),"完成验证阶段 2")
    return actual
  }catch(e){if(started)s.abortActivityTransfer(generation,e);throw new Error("目标设置未确认，手表可能已部分修改："+String(e))}
}
type GbdGoalReceipt={version:1;id:string;goals:GbdGoals;at:number}
function goalReceiptKey(id:string){return "casio.watches.gbdGoalsV1."+id.toUpperCase()}
function readGoalReceipt(id:string):GbdGoalReceipt|null{
  const receipt=Storage.get<GbdGoalReceipt>(goalReceiptKey(id),SHARED_STORAGE)
  if(receipt==null)return null
  if(receipt.version!==1||receipt.id!==id||!Number.isFinite(receipt.at))throw new Error("目标记录格式异常")
  validateGbdGoals(receipt.goals);return receipt
}
function saveGoalReceipt(id:string,g:GbdGoals){
  if(registry.getWatch("3506").peripheralId!==id)throw new Error("设备已变化，禁止保存")
  if(!Storage.set(goalReceiptKey(id),{version:1,id,goals:g,at:Date.now()},SHARED_STORAGE))throw new Error("手表读回已应答一致，但本机记录保存失败")
}
function GbdGoalsView(){
  const view=useSessionView(),id=registry.getWatch("3506").peripheralId
  const [boundId]=useState(id)
  const [draft,setDraft]=useState<Record<keyof GbdGoals,string>>({steps:"",kcal:"",monthDistance100m:"",monthMinutes:"",dayDistance5m:""})
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[status,setStatus]=useState("")
  const [receipt,setReceipt]=useState<GbdGoalReceipt|null>(null)
  const working=useRef(false)
  useEffect(()=>{try{if(boundId){const r=readGoalReceipt(boundId);setReceipt(r);if(r){const d={} as Record<keyof GbdGoals,string>;for(const f of GBD_GOAL_FIELDS)d[f.key]=String(r.goals[f.key]/f.scale);setDraft(d)}}}catch(e){setError(String(e))}},[])
  const ready=!!boundId&&id===boundId&&view.module==="3506"&&view.phase==="READY"&&view.transportReady&&view.protocolReady
  async function save(){
    if(!ready||working.current||!boundId||activityJob||sportJob)return
    let g:GbdGoals
    try{g=parseGbdGoalsDraft(draft);readGoalReceipt(boundId)}catch(e){setError(String(e));return}
    const generation=session.getLinkGeneration()
    working.current=true;setBusy(true);setError(null);setStatus("")
    try{
      await session.runProtocol("GBD-200 goals",()=>writeGbdGoals(session,g))
      if(generation!==session.getLinkGeneration()||registry.getWatch("3506").peripheralId!==boundId)throw new Error("连接或设备已变化")
      saveGoalReceipt(boundId,g);setReceipt(readGoalReceipt(boundId));setStatus("第二阶段三项目标应答一致；每日消耗及距离仅发送，重连后持久化尚待实机验证")
    }catch(e){setError(String(e))}finally{working.current=false;setBusy(false)}
  }
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="手表运动目标" navigationBarTitleDisplayMode="inline">
    <Section><Text font="caption" foregroundStyle="secondaryLabel">{receipt?"上次设置记录："+new Date(receipt.at).toLocaleString("zh-CN"):"尚无本机写入记录"}</Text><Text font="caption" foregroundStyle="secondaryLabel">这里不是本地步数目标。首次需明确填写全部五项；不会用零值覆盖不可读字段。</Text></Section>
    <Section header={<Text>目标设置</Text>}>
      {GBD_GOAL_FIELDS.map(f=><TextField key={f.key} title={f.title} value={draft[f.key]} disabled={busy||id!==boundId} onChanged={(value:string)=>{setDraft(d=>({...d,[f.key]:value}));setStatus("");setError(null)}}/>)}
    </Section>
    <Section footer={<Text>每日距离以 0.005 km、每月距离以 0.1 km 为步进。每日消耗和每日距离只支持发送；月目标检查首阶段，全部可读目标检查第二阶段。应答一致不代表重连后持久化已验收。</Text>}>
      <Button title={busy?"正在设置并核验":"写入全部目标"} systemImage="arrow.up.circle" buttonStyle="borderedProminent" disabled={!ready||busy||!!activityJob||!!sportJob} action={()=>{void save()}}/>
      {status?<Text font="caption" foregroundStyle="secondaryLabel">{status}</Text>:null}
      {error?<Text font="caption" foregroundStyle="systemRed">{error}</Text>:null}
    </Section>
  </List>
}

function LocalStepGoalView({module}:{module:WatchModule}){
  const id=registry.getWatch(module).peripheralId
  const [boundId]=useState(id)
  const [draft,setDraft]=useState(String(readLocalStepGoal(module)??""))
  const [status,setStatus]=useState("")
  function save(){try{if(!boundId||boundId!==id||!/^[0-9]+$/.test(draft))throw new Error("设备已变化或步数无效");saveLocalStepGoal(module,boundId,Number(draft));setStatus("已保存到本机")}catch(e){setStatus(String(e))}}
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="本地步数目标" navigationBarTitleDisplayMode="inline">
    <Section footer={<Text>此目标仅用于手机端活动进度，不会修改手表内置目标。</Text>}>
      <TextField title="每日步数" value={draft} onChanged={(value:string)=>{setDraft(value);setStatus("")}}/>
      <Button title="保存" systemImage="checkmark.circle" buttonStyle="borderedProminent" disabled={!boundId||boundId!==id||!draft} action={save}/>
      {status?<Text font="caption" foregroundStyle="secondaryLabel">{status}</Text>:null}
    </Section>
  </List>
}

// Durable training archive keyed by the registered physical device, not a reused flash slot.
type SportArchive={version:1;id:string;runs:GbdRun[]}
let sportJob:{id:string;generation:number;cancel:boolean;status:string;promise:Promise<void>}|null=null
let sportStatus:{id:string;message:string;error:boolean}|null=null
function sportCacheKey(id:string){return "casio.watches.trainingV1."+id.toUpperCase()}
function validSportRun(run:unknown):run is GbdRun{
  if(!run||typeof run!=="object")return false
  const r=run as GbdRun
  const valid=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)&&n>=0
  const metrics=(v:any)=>!!v&&[v.distanceKm,v.durationSeconds,v.paceSeconds,v.calories,v.cadence].every(valid)
  return isActivityTime(r.start)&&isActivityTime(r.end)&&r.end>=r.start&&metrics(r)&&Number.isInteger(r.segmentCount)&&r.segmentCount>=0&&r.segmentCount<=140&&Number.isInteger(r.metaAddress)&&r.metaAddress>=0&&r.metaAddress<=65535&&Array.isArray(r.laps)&&r.laps.length<=r.segmentCount&&r.laps.every(l=>metrics(l)&&valid(l.elapsedSeconds))
}
function readSportArchive(id:string):GbdRun[]{
  const data=Storage.get<SportArchive>(sportCacheKey(id),SHARED_STORAGE)
  if(data==null)return []
  if(data.version!==1||data.id?.toUpperCase()!==id.toUpperCase()||!Array.isArray(data.runs)||!data.runs.every(validSportRun))throw new Error("训练历史损坏，禁止覆盖")
  return [...data.runs].sort((a,b)=>b.start.localeCompare(a.start))
}
function mergeSportRun(existing:GbdRun[],run:GbdRun):GbdRun[]{
  if(!validSportRun(run))throw new Error("训练记录无效")
  const index=existing.findIndex(r=>r.start===run.start&&r.end===run.end)
  const result=[...existing]
  if(index>=0){
    if(existing[index].laps.length>run.laps.length)result[index]={...run,laps:existing[index].laps}
    else result[index]=run
  }else result.push(run)
  return result.sort((a,b)=>b.start.localeCompare(a.start))
}
function saveSportRun(id:string,run:GbdRun){
  if(registry.getWatch("3506").peripheralId!==id)throw new Error("设备已变化")
  const runs=mergeSportRun(readSportArchive(id),run)
  if(!Storage.set(sportCacheKey(id),{version:1,id,runs},SHARED_STORAGE))throw new Error("训练记录保存失败")
}
function requestSportSync(){
  const id=registry.getWatch("3506").peripheralId,generation=session.getLinkGeneration(),v=session.getState()
  if(!id||sportJob||activityJob||dwhHealthJob||v.module!=="3506"||v.phase!=="READY"||!v.protocolReady||!v.transportReady)return
  const job={id,generation,cancel:false,status:"准备读取训练",promise:Promise.resolve()}
  sportStatus=null;sportJob=job;emitActivity()
  const work=Promise.resolve().then(async()=>{
    readSportArchive(id)
    if(session.getLinkGeneration()!==generation||registry.getWatch("3506").peripheralId!==id)throw new Error("设备已变化")
    const result=await session.runProtocol("GBD-200 training history",()=>fetchGbdRuns(session,message=>{job.status=message;emitActivity()},()=>job.cancel,run=>{
      if(session.getLinkGeneration()!==generation)throw new Error("旧连接训练数据")
      saveSportRun(id,run);emitActivity()
    }))
    sportStatus={id,message:"同步完成：读取 "+result.count+" 条训练，扫描 "+result.slots+" 个槽位",error:false}
  }).catch(e=>{sportStatus={id,message:"同步未完成："+String(e)+"；已成功导入的记录仍保留",error:true}})
  job.promise=work
  void work.finally(()=>{if(sportJob===job)sportJob=null;emitActivity()})
}
function GbdHourlyHistoryView(){
  useActivityRevision()
  const archive=viewActivityArchive("3506"),days=archive.days
  const [selected,setSelected]=useState("")
  const day=days.find(d=>d.at.slice(0,10)===selected)??days[0]
  const bins=day?.hourly??[]
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="分时活动" navigationBarTitleDisplayMode="inline">
    {archive.error?<Section><Text foregroundStyle="systemRed">{archive.error}</Text></Section>:days.length?<><Section>
      <Picker title="日期" pickerStyle="navigationLink" value={day?.at.slice(0,10)??""} onChanged={(value:string)=>setSelected(value)}>
        {days.map(d=><Text key={d.at.slice(0,10)} tag={d.at.slice(0,10)}>{d.at.slice(0,10)}</Text>)}
      </Picker>
      <Text font="caption" foregroundStyle="secondaryLabel">以下按报文小时字段显示；时区和跨日归属待核实。完整原始分时序列保留在缓存，缺失数据不补零。</Text>
    </Section><Section header={<Text>小时记录</Text>}>
      {bins.length?bins.map(b=><HStack key={String(b.hour)}><Text>{String(b.hour).padStart(2,"0")}:00</Text><Spacer/><VStack alignment="trailing" spacing={3}><Text>{b.steps==null?"—":b.steps+" 步"}</Text><Text font="caption" foregroundStyle="secondaryLabel">{b.calories==null?"—":b.calories+" kcal"}</Text></VStack></HStack>):<Text foregroundStyle="secondaryLabel">该日期尚无可解析的分时数据</Text>}
    </Section></>:<Section><Text>尚未同步活动数据</Text></Section>}
  </List>
}
function RunDetailView({run}:{run:GbdRun}){
  const duration=(n:number)=>formatClockParts(Math.floor(n/3600),Math.floor(n/60)%60,n%60)
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="训练详情" navigationBarTitleDisplayMode="inline">
    <Section><VStack alignment="leading" spacing={8}><Text font="caption" foregroundStyle="secondaryLabel">{run.start}</Text><Text font="largeTitle" fontWeight="semibold">{run.distanceKm.toFixed(2)} km</Text><Text>时长 {duration(run.durationSeconds)}</Text><Text>配速 {Math.floor(run.paceSeconds/60)}:{String(run.paceSeconds%60).padStart(2,"0")} /km</Text><Text>{run.calories} kcal · {run.cadence} 步/分钟</Text></VStack></Section>
    <Section header={<Text>分圈 · {run.laps.length}/{run.segmentCount}</Text>}>
      {run.laps.length?run.laps.map((lap,i)=><VStack key={String(i)} alignment="leading" spacing={4}><Text font="headline">第 {i+1} 圈 · {lap.distanceKm.toFixed(2)} km</Text><Text font="caption">用时 {duration(lap.durationSeconds)} · 累计 {duration(lap.elapsedSeconds)}</Text><Text font="caption" foregroundStyle="secondaryLabel">配速 {Math.floor(lap.paceSeconds/60)}:{String(lap.paceSeconds%60).padStart(2,"0")} /km · {lap.calories} kcal · {lap.cadence} spm</Text></VStack>):<Text foregroundStyle="secondaryLabel">没有已同步的分圈记录</Text>}
    </Section>
  </List>
}
function GbdTrainingPanel({view}:{view:SessionView}){
  useActivityRevision()
  const id=registry.getWatch("3506").peripheralId
  let runs:GbdRun[]=[],error:string|null=null
  try{if(id)runs=readSportArchive(id)}catch(e){error=String(e)}
  const ready=view.module==="3506"&&view.phase==="READY"&&view.protocolReady&&view.transportReady
  const job=sportJob?.id===id?sportJob:null,status=sportStatus?.id===id?sportStatus:null
  return <>
    <Section header={<Text>训练同步</Text>}>
      {job?<><HStack><ProgressView progressViewStyle="circular"/><Text>{job.status}</Text></HStack><Button title="停止同步" disabled={job.cancel} action={()=>{job.cancel=true;job.status="正在结束当前传输";emitActivity()}}/></>:<Button title="同步训练记录" systemImage="arrow.clockwise" buttonStyle="bordered" disabled={!ready||!!activityJob||!!sportJob||!!error} action={requestSportSync}/>}
      {status?<Text font="caption" foregroundStyle={status.error?"systemRed":"secondaryLabel"}>{status.message}</Text>:null}
      {!ready?<Text font="caption" foregroundStyle="secondaryLabel">连接后同步；已保存记录可以离线查看。</Text>:null}
      {error?<Text foregroundStyle="systemRed">{error}</Text>:null}
      <Text font="caption" foregroundStyle="secondaryLabel">读取手表训练摘要及分圈；不删除手表记录。首次同步可能较长，暂不自动启动。</Text>
    </Section>
    <Section header={<Text>已保存训练 · {runs.length}</Text>}>
      {runs.length?runs.map(run=><NavigationLink key={run.start+"|"+run.end} destination={<RunDetailView run={run}/>}><VStack alignment="leading" spacing={4}><HStack><Image systemName="figure.run"/><Text font="headline">{run.distanceKm.toFixed(2)} km</Text><Spacer/><Text font="caption">{Math.floor(run.durationSeconds/60)} 分 {run.durationSeconds%60} 秒</Text></HStack><Text font="caption" foregroundStyle="secondaryLabel">{run.start} · {run.calories} kcal</Text></VStack></NavigationLink>):<Text foregroundStyle="secondaryLabel">尚无已导入训练</Text>}
    </Section>
  </>
}

type DwhHealthJob={id:string;generation:number;cancel:boolean;status:string}
let dwhHealthJob:DwhHealthJob|null=null
let dwhHealthStatus:{id:string;message:string;error:boolean}|null=null
function dwhHistoryKey(id:string){return "casio.watches.dwhLifeLogV1."+id.toUpperCase()}
function readDwhHistory(id:string):H5600History|null{
 const value=Storage.get(dwhHistoryKey(id),SHARED_STORAGE)
 return value==null?null:validateH5600History(value,id)
}
function viewDwhHistory(){
 const id=registry.getWatch("3516").peripheralId
 try{return {data:id?readDwhHistory(id):null,error:null}}
 catch(e){return {data:null,error:String(e)}}
}
function requestDwhHealth(){
 const id=registry.getWatch("3516").peripheralId,v=session.getState(),generation=session.getLinkGeneration()
 if(!id||dwhHealthJob||activityJob||sportJob||v.module!=="3516"||v.phase!=="READY"||!v.transportReady)return
 const job:DwhHealthJob={id,generation,cancel:false,status:"准备同步"};dwhHealthJob=job;dwhHealthStatus=null;emitActivity()
 let lastUpdate=0
 void Promise.resolve().then(async()=>{
   const old=readDwhHistory(id)
   const check=()=>{if(registry.getWatch("3516").peripheralId!==id||session.getLinkGeneration()!==generation||job.cancel)throw Error("连接、设备已变化或同步取消")}
   check()
   const health=await session.runProtocol("DW-H5600 LifeLog",()=>fetchDwhHealth(session,message=>{job.status=message;const now=Date.now();if(now-lastUpdate>=500){lastUpdate=now;emitActivity()}},()=>job.cancel))
   check()
   const next=mergeH5600History(old,id,health)
   if(!Storage.set(dwhHistoryKey(id),next,SHARED_STORAGE))throw Error("健康历史保存失败，原记录未主动删除")
   dwhHealthStatus={id,message:"LifeLog 同步完成 · "+health.closedDays.length+" 天历史 · "+health.heartRate.length+" 条心率样本",error:false}
 }).catch(e=>{dwhHealthStatus={id,message:"同步未完成："+String(e),error:true}}).finally(()=>{if(dwhHealthJob===job)dwhHealthJob=null;emitActivity()})
}
const healthMetric=(v:number|null|undefined,suffix="")=>v==null?"—":String(Math.round(v*10)/10)+suffix
async function transactDwhSetting(id:HealthSettingId,baseline:SettingDraft|null,draft:SettingDraft|null,expectedGeneration:number):Promise<SettingDraft>{
 const check=()=>{if(session.currentTarget()?.module!=="3516"||!session.isTransportReady()||session.getLinkGeneration()!==expectedGeneration)throw Error("DW-H5600 连接已变化，请重新读取")}
 check()
 await ensureDwhHealthSetup(session)
 check()
 const group=healthSettingGroup(id)
 const raw=await session.requestFeature([group.code],"DW-H5600 读取 "+group.title)
 const current=decodeDwhSetting(id,raw)
 check()
 if(!baseline||!draft)return current
 if(!sameDwhSetting(id,current,baseline))throw Error("手表设置已变化，请重新读取后编辑")
 const patched=patchDwhSetting(id,raw,draft)
 if(sameDwhSetting(id,current,draft))return current
 await session.write2D(patched,"DW-H5600 保存 "+group.title)
 check()
 const actual=decodeDwhSetting(id,await session.requestFeature([group.code],"DW-H5600 验证 "+group.title))
 check()
 if(!sameDwhSetting(id,actual,draft))throw Error("手表设置回读不一致；可能已部分修改，请重新读取")
 return actual
}
function DwhHealthSettingEditor({id}:{id:HealthSettingId}){
 const view=useSessionView(),group=healthSettingGroup(id)
 const [baseline,setBaseline]=useState<SettingDraft|null>(null),[draft,setDraft]=useState<SettingDraft|null>(null)
 const [generation,setGeneration]=useState<number|null>(null),[busy,setBusy]=useState(false)
 const [error,setError]=useState<string|null>(null),[status,setStatus]=useState("")
 const lock=useRef(false)
 const usable=view.module==="3516"&&view.phase==="READY"&&view.transportReady
 const stale=generation!==null&&generation!==session.getLinkGeneration()
 const dirty=!!baseline&&!!draft&&!sameDwhSetting(id,baseline,draft)
 const editable=usable&&!busy&&!stale
 async function operate(save:boolean){
  if(lock.current||!usable||activityJob||sportJob||dwhHealthJob)return
  const gen=session.getLinkGeneration()
  if(save&&(!baseline||!draft||!dirty||generation!==gen))return
  lock.current=true;setBusy(true);setError(null);setStatus("")
  try{
   const result=await session.runProtocol("DW-H5600 "+group.title,()=>transactDwhSetting(id,save?baseline:null,save?draft:null,gen))
   setBaseline(result);setDraft({...result});setGeneration(gen);setStatus(save?"已读取手表应答，设置一致":"已读取手表设置")
  }catch(e){setError(String(e));if(save)setGeneration(null);if(save){setBaseline(null);setDraft(null)}}
  finally{lock.current=false;setBusy(false)}
 }
 return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle={group.title} navigationBarTitleDisplayMode="inline">
  <Section><EditorStatus module="3516" view={view} busy={busy} dirty={dirty} stale={stale} usable={usable} error={error} loaded={!!draft}/>
    {status?<Text font="caption" foregroundStyle="secondaryLabel">{status}</Text>:null}
    <Text font="caption" foregroundStyle="secondaryLabel">仅限 DW-H5600。读取前可能执行连接协议准备及对时；保存前重新读取，写后回读。实机待验收。</Text></Section>
  {draft?<Section>{group.fields.map(f=>{
   const locked=!editable||(id==="body"&&["max","rest","vo"].includes(f.key)&&draft[f.key+"Mode"]==="0")||(id==="alarm"&&f.key==="snooze"&&draft.enabled==="0")
   return f.options?<Picker key={f.key} title={f.label} pickerStyle="navigationLink" value={Number(draft[f.key])} disabled={locked} onChanged={(n:number)=>{if(!locked)setDraft(d=>d?{...d,[f.key]:String(n),...(id==="alarm"&&f.key==="enabled"&&n===0?{snooze:"0"}:{})}:d)}}>{f.options.map((s,i)=><Text key={String(i)} tag={i}>{s}</Text>)}</Picker>:<TextField key={f.key} title={f.label} value={draft[f.key]} disabled={locked} onChanged={(value:string)=>{if(!locked)setDraft(d=>d?{...d,[f.key]:value}:d)}}/>
  })}</Section>:null}
  {id==="profile"?<Section><Text font="caption" foregroundStyle="secondaryLabel">仅支持可明确识别的公制编码；个人资料只用于当前手表事务，不额外保存。</Text></Section>:null}
  <Section><EditorActions dirty={dirty} stale={stale} busy={busy} usable={usable&&!activityJob&&!sportJob&&!dwhHealthJob} loaded={!!draft} onSave={()=>{void operate(true)}} onLoad={()=>{void operate(false)}}/></Section>
 </List>
}
function DwhHealthSettingsView(){
 return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="健康与个人资料" navigationBarTitleDisplayMode="inline">
  <Section>{DWH_SETTING_GROUPS.map(g=><NavigationLink key={g.id} destination={<DwhHealthSettingEditor id={g.id}/>}><FeatureLabel icon="gearshape" title={g.title}/></NavigationLink>)}</Section>
  <Section><Text font="caption" foregroundStyle="secondaryLabel">各设置独立读取及回读验证，不修改其它字段。未接入的固件能力会显示错误。</Text></Section>
 </List>
}

function DwhHealthSummary({view}:{view:SessionView}){
 useActivityRevision()
 const {data,error}=viewDwhHistory(),id=registry.getWatch("3516").peripheralId
 const day=data?.days.find(d=>d.date===localDateKey())
 const latestHr=data?.heartRate.filter(h=>localDateKey(new Date(h.at))===localDateKey()).slice(-1)[0]
 const job=dwhHealthJob?.id===id?dwhHealthJob:null,status=dwhHealthStatus?.id===id?dwhHealthStatus:null
 const ready=view.module==="3516"&&view.phase==="READY"&&view.transportReady
 return <VStack alignment="leading" spacing={14}>
   <HStack spacing={10}><ActivityMetric title="今日步数" value={day?.steps} unit="步" icon="figure.walk"/><ActivityMetric title="今日消耗" value={day?.kcal} unit="kcal" icon="flame"/></HStack>
   <HStack spacing={10}><ActivityMetric title="最近心率" value={latestHr?.bpm} unit="bpm" icon="heart"/><ActivityMetric title="静息心率" value={day?.restingBpm} unit="bpm" icon="heart.text.square"/></HStack>
   <Text font="caption" foregroundStyle="secondaryLabel">{data?"最近 LifeLog："+new Date(data.latestAt).toLocaleString("zh-CN"):"尚无 LifeLog 记录"}</Text>
   {job?<><HStack><ProgressView progressViewStyle="circular"/><Text font="subheadline">{job.status}</Text></HStack><Button title="停止同步" disabled={job.cancel} action={()=>{job.cancel=true;emitActivity()}}/></>:<Button title="同步手表健康记录" systemImage="arrow.clockwise" buttonStyle="bordered" disabled={!ready||!!activityJob||!!sportJob||!!dwhHealthJob||!!error} action={requestDwhHealth}/>}
   {status?<Text font="caption" foregroundStyle={status.error?"systemRed":"secondaryLabel"}>{status.message}</Text>:null}
   {error?<Text foregroundStyle="systemRed">{error}</Text>:null}
   <Text font="caption" foregroundStyle="secondaryLabel">手动同步包含协议准备及对时；仅在本次连接收到 47 01 后开始。待传输训练会阻断读取。新增协议实机待验收。</Text>
 </VStack>
}
function DwhDayDetail({date}:{date:string}){
 useActivityRevision()
 const {data,error}=viewDwhHistory(),day=data?.days.find(d=>d.date===date),night=data?.nights.find(n=>n.date===date)
 const hr=data?.heartRate.filter(h=>localDateKey(new Date(h.at))===date)??[]
 const o2=data?.oxygen.filter(o=>o.at.slice(0,10)===date)??[]
 const slots=data?.slots.filter(s=>localDateKey(new Date(s.at))===date)??[]
 const recent=hr.slice(-30).reverse(),stageName={awake:"清醒",rem:"快速眼动",light:"浅睡",deep:"深睡"}
 const row=(label:string,value:string)=><HStack><Text>{label}</Text><Spacer/><Text foregroundStyle="secondaryLabel">{value}</Text></HStack>
 return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle={date} navigationBarTitleDisplayMode="inline">
  {error?<Section><Text foregroundStyle="systemRed">{error}</Text></Section>:null}
  <Section header={<Text>日活动</Text>}>{row("步数",healthMetric(day?.steps," 步"))}{row("消耗",healthMetric(day?.kcal," kcal"))}{row("运动时长",healthMetric(day?.activeSeconds==null?null:day.activeSeconds/60," 分钟"))}{row("手表目标",healthMetric(day?.stepGoal," 步"))}{row("5分钟数据点",String(slots.length))}</Section>
  <Section header={<Text>心率</Text>}>{row("最高",healthMetric(day?.maxBpm," bpm"))}{row("最低",healthMetric(day?.minBpm," bpm"))}{row("静息",healthMetric(day?.restingBpm," bpm"))}{row("已记录样本",String(hr.length))}
    {recent.map(h=><HStack key={String(h.at)}><Text font="caption">{new Date(h.at).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})}</Text><Spacer/><Text>{h.bpm} bpm</Text><Text font="caption" foregroundStyle="secondaryLabel">{h.reliability==null?"":h.reliability+"%"}</Text></HStack>)}
    {hr.length>30?<Text font="caption" foregroundStyle="secondaryLabel">显示最近30条；其余样本保留在本机。</Text>:null}
  </Section>
  <Section header={<Text>睡眠及恢复</Text>}>{night?<>{row("睡眠评分",healthMetric(night.score))}{row("恢复等级",healthMetric(night.recharge," / 6"))}{row("入睡",night.startUtc==null?"—":new Date(night.startUtc).toLocaleString("zh-CN"))}{row("醒来",night.endUtc==null?"—":new Date(night.endUtc).toLocaleString("zh-CN"))}{row("睡眠时长",healthMetric(night.totalMinutes," 分钟"))}{row("深睡",healthMetric(night.deepMinutes," 分钟"))}{row("浅睡",healthMetric(night.lightMinutes," 分钟"))}{row("REM",healthMetric(night.remMinutes," 分钟"))}{row("清醒",healthMetric(night.awakeMinutes," 分钟"))}{row("夜间心率",healthMetric(night.nightBpm," bpm"))}{row("HRV",healthMetric(night.hrv," ms"))}{row("呼吸率",healthMetric(night.breathingRate," 次/分"))}
    {night.stages.map((st,i)=><HStack key={String(st.at)+":"+i}><Text font="caption">{new Date(st.at).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})}</Text><Spacer/><Text>{stageName[st.stage]}</Text></HStack>)}
  </>:<Text foregroundStyle="secondaryLabel">无该夜手表记录</Text>}</Section>
  <Section header={<Text>血氧 · 手表原始时间</Text>}>{o2.length?o2.map(o=><HStack key={o.at}><Text font="caption">{o.at}</Text><Spacer/><Text>{o.percent}%</Text></HStack>):<Text foregroundStyle="secondaryLabel">无该日血氧记录</Text>}</Section>
 </List>
}
function DwhHealthHistory(){
 useActivityRevision()
 const {data,error}=viewDwhHistory()
 const dates=new Set(data?.days.map(d=>d.date)??[])
 for(const n of data?.nights??[])dates.add(n.date)
 for(const h of data?.heartRate??[])dates.add(localDateKey(new Date(h.at)))
 for(const o of data?.oxygen??[])dates.add(o.at.slice(0,10))
 const sorted=[...dates].sort().reverse()
 return <VStack alignment="leading" spacing={12}>
  <Text font="caption" foregroundStyle="secondaryLabel">最近90日 LifeLog 已读取记录；无数据不补零。</Text>
  {error?<Text foregroundStyle="systemRed">{error}</Text>:sorted.length?sorted.map(date=><NavigationLink key={date} destination={<DwhDayDetail date={date}/>}>
    <HStack><Text>{date}</Text><Spacer/><Text foregroundStyle="secondaryLabel">{healthMetric(data?.days.find(d=>d.date===date)?.steps," 步")}</Text></HStack>
  </NavigationLink>):<Text foregroundStyle="secondaryLabel">尚无 LifeLog 历史</Text>}
  <NavigationLink destination={<DwhLegacySnapshotView/>}><FeatureLabel icon="archivebox" title="旧版活动快照" detail="保留原记录"/></NavigationLink>
  {data?.warnings.map((w,i)=><Text key={String(i)} font="caption" foregroundStyle="secondaryLabel">{w}</Text>)}
 </VStack>
}
function DwhLegacySnapshotView(){
 useActivityRevision()
 const a=viewActivityArchive("3516")
 return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="旧版活动快照" navigationBarTitleDisplayMode="inline">
  <Section footer={<Text>旧版 0x11 读取方法已由新 LifeLog 取代；原有记录不删除。</Text>}>{a.error?<Text foregroundStyle="systemRed">{a.error}</Text>:a.days.length?a.days.map(d=><HStack key={d.at}><Text font="caption">{d.at}</Text><Spacer/><Text>{healthMetric(d.steps," 步")}</Text><Text>{healthMetric(d.distanceMeters," 米")}</Text></HStack>):<Text foregroundStyle="secondaryLabel">无旧版记录</Text>}</Section>
 </List>
}

function ActivitySummaryPanel({ module, view }: { module: WatchModule; view: SessionView }) {
  useActivityRevision()
  if(module==="3516")return <DwhHealthSummary view={view}/>
  const archive = viewActivityArchive(module), days = archive.days, latest = days[0]
  const today = days.find(d => d.at.slice(0,10) === localDateKey())
  const goal = readLocalStepGoal(module)
  const id = registry.getWatch(module).peripheralId
  const busy = activityJob?.module === module
  const ready = view.module === module && view.phase === "READY" && view.transportReady && (module !== "3506" || view.protocolReady)
  const error = archive.error ?? (activityError?.module === module && activityError.id === id ? activityError.message : null)
  return <VStack alignment="leading" spacing={14}>
    <HStack spacing={12}>
      <ActivityMetric title="今日步数" value={today?.steps} unit="步" icon="figure.walk" />
      <ActivityMetric title={module === "3506" ? "今日消耗" : "今日距离"} value={module === "3506" ? today?.calories : today?.distanceMeters} unit={module === "3506" ? "kcal" : "米"} icon={module === "3506" ? "flame" : "location"} />
    </HStack>
    {goal!==null?<VStack alignment="leading" spacing={4}><Text font="caption" foregroundStyle="secondaryLabel">本地步数目标 · {goal.toLocaleString("zh-CN")} 步</Text>{today?.steps!=null?<><ProgressView value={Math.max(0,Math.min(today.steps,goal))} total={goal} progressViewStyle="linear"/><Text font="caption" foregroundStyle="secondaryLabel">{Math.round(today.steps/goal*100)}% 已完成</Text></>:<Text font="caption" foregroundStyle="secondaryLabel">今日尚无数据</Text>}</VStack>:null}
    <ActivityReadingStatus at={latest?formatGbdSyncTime(latest.syncedAt):undefined} busy={busy} usable={ready} error={error} />
    {latest?<Text font="caption" foregroundStyle="secondaryLabel">手表报文时间：{latest.at}（{latest.clockEvidence?.basis==="utc-candidate"?"接近 UTC，尚未确认":latest.clockEvidence?.basis==="local-candidate"?"接近本地时间": "时间基准待核实"}）</Text>:null}
    {latest && !today ? <Text font="caption" foregroundStyle="secondaryLabel">上次数据不是今日数据，已保留在历史中。</Text> : null}
    {latest?.warnings.map((warning,i) => <Text key={String(i)} font="caption" foregroundStyle="systemOrange">{warning}</Text>)}
    <Button title={busy ? "正在同步" : "同步活动数据"} systemImage="arrow.clockwise" disabled={!!activityJob || !!sportJob || !ready || !!archive.error} buttonStyle="bordered" action={() => requestActivity(module)} />
  </VStack>
}
function ActivityHistoryPanel({ module }: { module: WatchModule }) {
  useActivityRevision()
  if(module==="3516")return <DwhHealthHistory/>
  const archive = viewActivityArchive(module), days = archive.days
  return <VStack alignment="leading" spacing={12}>
    <Text font="caption" foregroundStyle="secondaryLabel">每日最近一次成功同步的快照 · 最多 90 天 · 未同步的日期不补零</Text>
    {archive.error ? <Text foregroundStyle="systemRed">{archive.error}</Text> : days.length === 0 ? <Text foregroundStyle="secondaryLabel">尚无已保存的活动记录</Text> : days.map(d =>
      <HStack key={d.at.slice(0,10)} spacing={8}>
        <VStack alignment="leading" spacing={3}>
          <Text font="subheadline">{d.at.slice(0,10)}</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">报文 {d.at.slice(11)} · 同步 {formatGbdSyncTime(d.syncedAt).slice(11)}</Text>
        </VStack>
        <Spacer />
        <VStack alignment="trailing" spacing={3}>
          <Text fontWeight="semibold">{d.steps == null ? "—" : d.steps.toLocaleString("zh-CN")} 步</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">{module === "3506" ? (d.calories == null ? "—" : d.calories + " kcal") : (d.distanceMeters == null ? "—" : d.distanceMeters + " 米")}</Text>
        </VStack>
      </HStack>)}
  </VStack>
}
function CachedActivityView({ module }: { module: WatchModule }) {
  const view = useSessionView()
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="活动数据" navigationBarTitleDisplayMode="inline">
    <Section header={<Text>今日活动</Text>}><ActivitySummaryPanel module={module} view={view} /></Section>
    <Section header={<Text>已同步历史</Text>}><ActivityHistoryPanel module={module} /></Section>
  </List>
}
function DwhActivityView() { return <CachedActivityView module="3516" /> }
function ActivityView() { return <CachedActivityView module="3506" /> }


function NotificationsView({ target }: { target: TargetWatch }) {
  const view = useSessionView()
  const [systemEnabled, setSystemEnabled] = useState(registry.getWatch(target.module).phoneNotifications)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notificationId, setNotificationId] = useState<number | null>(null)
  const connected = view.module === target.module && view.transportReady && view.phase === "READY" && (target.module !== "3506" || view.protocolReady)

  const nativeConnected = view.module === target.module && view.connected
  const authorization = nativeConnected ? view.ancsAuthorized : null
  const [changing, setChanging] = useState(false)
  const changingRef = useRef(false)

  async function changeSystemNotifications(value: boolean) {
    if (changingRef.current || busy) return
    changingRef.current = true
    setChanging(true); setError(null)
    try {
      registry.patchWatch(target.module, { phoneNotifications: value })
      setSystemEnabled(value)
      if (value) await reconnectForAncs(target, true)
      // Revoking iOS authorization is a system setting; do not tear down a working link.
    } catch (e) { setError(String(e)) }
    finally { changingRef.current = false; setChanging(false) }
  }

  async function requestAuthorization() {
    if (changingRef.current || busy || !systemEnabled) return
    changingRef.current = true
    setChanging(true); setError(null)
    try { await reconnectForAncs(target, true) }
    catch (e) { setError(String(e)) }
    finally { changingRef.current = false; setChanging(false) }
  }

  async function sendTest() {
    if (busy || changingRef.current || !connected) return
    setBusy(true); setError(null)
    try {
      const driver = protocolDriverFor(target)
      if (!driver.sendNotification) throw new Error("当前型号未实现应用通知")
      const result = await session.runProtocol("send notification", () => driver.sendNotification!(session, { app: "Scripting", title: `${target.family} 测试`, text: "来自 CASIO WATCHES 的应用级消息" }))
      setNotificationId(result.id)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  async function deleteTest() {
    const driver = protocolDriverFor(target)
    const id = notificationId ?? lastSentNotificationId
    if (!driver.deleteNotification || id == null || busy || changingRef.current || !connected) return
    setBusy(true); setError(null)
    try {
      await session.runProtocol("delete notification", () => driver.deleteNotification!(session, id))
      setNotificationId(null)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="通知" navigationBarTitleDisplayMode="inline">
    <Section>
      <VStack alignment="leading" spacing={8}>
        <HStack><Image systemName="bell" foregroundStyle="secondaryLabel" /><Text font="headline">iPhone 通知</Text><Spacer /><ConnectionStatus module={target.module} view={view} /></HStack>
        <Text font="title2">{authorization === true ? "系统已授权" : !systemEnabled ? "未请求授权" : nativeConnected ? "系统未确认授权" : "等待连接"}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">{authorization === true ? "iOS 已授权手表接收 ANCS；实际送达须用系统通知验证。" : authorization === false ? "iOS 尚未授权此手表。" : "尚未取得当前连接的授权状态。"}</Text>
      </VStack>
      <Toggle title="申请系统通知授权" value={systemEnabled} onChanged={value => { void changeSystemNotifications(value) }} />
      {changing ? <HStack><ProgressView progressViewStyle="circular" /><Text>正在切换连接配置…</Text></HStack> : null}
      {systemEnabled && authorization !== true ? <Button title="重新连接并申请授权" systemImage="bell.badge" disabled={changing || busy} action={() => { void requestAuthorization() }} /> : null}
      {error ? <Text foregroundStyle="systemRed">{error}</Text> : null}
    </Section>
    <Section header={<Text>系统权限</Text>}>
      <Text font="caption" foregroundStyle="secondaryLabel">开启后正常连接会请求 ANCS；已授权的连接不会重复建立。手表直接订阅 iOS 通知，脚本不转发系统消息。</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">允许 iOS 的系统通知共享提示，或在设置 → 蓝牙 → 手表详情中开启「共享系统通知」（如该选项可用）。关闭脚本的授权请求不会撤销 iOS 已授予的权限；关闭共享须在系统设置操作。</Text>
      {target.module === "3506" ? <Text font="caption" foregroundStyle="secondaryLabel">ANCS 模式暂停独立后台 BLE 任务。退出脚本保留已授权连接，但系统通知是否持续送达仍需实机验证。</Text> : null}
    </Section>
    {featureImplemented(target, "appNotifications") ? <Section header={<Text>应用通知测试</Text>}>
      <Button title="发送测试消息" systemImage="paperplane" buttonStyle="bordered" disabled={!connected || busy || changing} action={() => { void sendTest() }} />
      {protocolDriverFor(target).deleteNotification ? <Button title="删除上次测试消息" systemImage="trash" disabled={!connected || busy || changing || (notificationId == null && lastSentNotificationId == null)} action={() => { void deleteTest() }} /> : null}
      {busy ? <HStack><ProgressView progressViewStyle="circular" /><Text>正在处理…</Text></HStack> : null}
    </Section> : null}
  </List>
}

function DeviceInfoView({ target }: { target: TargetWatch }) {
  const view = useSessionView()
  const watch = registry.getWatch(target.module)
  const current = view.module === target.module
  const previousLink = watch.peripheralId ? readLinkJournal()[linkJournalKey(watch.peripheralId)] : null
  const lastOutcome = readConnectionOutcome(target.module)
  let lastShutdown: { released: boolean; at: number } | null = null
  try { const stored = Storage.get<{ released: boolean; at: number }>("casio.watches.lastShutdown", SHARED_STORAGE); if (typeof stored?.released === "boolean" && typeof stored.at === "number" && Number.isFinite(stored.at)) lastShutdown = stored } catch (_) {}
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="设备信息" navigationBarTitleDisplayMode="inline">
    <Section>
      <HStack spacing={12}><Image systemName="watch.analog" foregroundStyle="secondaryLabel" /><VStack alignment="leading" spacing={4}><Text font="title2">{target.family}</Text><ConnectionStatus module={target.module} view={view} /></VStack><Spacer /></HStack>
    </Section>
    <Section header={<Text>基本信息</Text>}>
      <HStack><Text>机芯型号</Text><Spacer /><Text foregroundStyle="secondaryLabel">{target.module}</Text></HStack>
      <HStack><Text>登记名称</Text><Spacer /><Text foregroundStyle="secondaryLabel">{watch.name ?? "--"}</Text></HStack>
      <HStack><Text>连接阶段</Text><Spacer /><Text foregroundStyle="secondaryLabel">{current ? view.phase : "未连接"}</Text></HStack>
    </Section>
    <Section header={<Text>连接诊断</Text>}>
      <Text font="subheadline" foregroundStyle={current && view.phase === "FAILED" ? "systemRed" : "secondaryLabel"}>{current ? view.status : "当前未连接此设备"}</Text>
      <HStack><Text>上次脚本退出</Text><Spacer /><Text foregroundStyle={lastShutdown?.released === false ? "systemOrange" : "secondaryLabel"}>{lastShutdown ? (lastShutdown.released ? "已确认释放" : "释放未确认") : "无记录"}</Text></HStack>
      {lastShutdown ? <Text font="caption" foregroundStyle="secondaryLabel">{new Date(lastShutdown.at).toLocaleString("zh-CN", { hour12: false })}</Text> : null}
      {previousLink && previousLink.run !== LINK_RUN_ID ? <Text font="caption" foregroundStyle="systemOrange">发现此手表上次未确认释放的连接记录；再次连接时将仅恢复该设备。</Text> : null}
      {lastOutcome ? <VStack alignment="leading" spacing={4}>
        <Text font="subheadline" foregroundStyle={lastOutcome.phase === "FAILED" ? "systemRed" : "secondaryLabel"}>{lastOutcome.phase === "FAILED" ? "最近连接失败" : "最近连接成功"}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">{lastOutcome.status}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">{new Date(lastOutcome.at).toLocaleString("zh-CN", { hour12: false })}</Text>
      </VStack> : null}
      <HStack><Text>设备标识</Text><Spacer /><Text font="caption" foregroundStyle="secondaryLabel">{watch.peripheralId ?? "--"}</Text></HStack>
      <HStack><Text>信号强度</Text><Spacer /><Text foregroundStyle="secondaryLabel">{current && view.rssi != null ? String(view.rssi) : "--"}</Text></HStack>
      <HStack><Text>ANCS</Text><Spacer /><Text foregroundStyle="secondaryLabel">{current && view.ancsAuthorized != null ? (view.ancsAuthorized ? "已授权" : "未授权") : "--"}</Text></HStack>
      <HStack><Text>手表名称</Text><Spacer /><Text foregroundStyle="secondaryLabel">{current ? view.identity.watchName : "--"}</Text></HStack>
      <HStack><Text>协议型号</Text><Spacer /><Text foregroundStyle="secondaryLabel">{current ? view.identity.moduleHex : "--"}</Text></HStack>
    </Section>
    <Section header={<Text>功能与协议</Text>}><NavigationLink destination={<List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="功能覆盖" navigationBarTitleDisplayMode="inline"><Section><Text font="subheadline">{featureCoverageText(target)}</Text></Section></List>}><FeatureLabel icon="list.bullet" title="功能覆盖详情" /></NavigationLink></Section>
  </List>
}

function connectionPresentation(module: WatchModule, view: SessionView) {
  if (view.module !== module || view.phase === "IDLE") return { title: "未连接", color: "secondaryLabel", icon: "circle" } as const
  switch (view.phase) {
    case "READY": return view.transportReady ? { title: "已连接", color: "systemGreen", icon: "checkmark.circle.fill" } as const : { title: "连接已中断", color: "systemOrange", icon: "exclamationmark.circle" } as const
    case "STALE_BINDING": return { title: "需要重新登记", color: "systemOrange", icon: "exclamationmark.circle" } as const
    case "FAILED": return view.connected && view.ancsAuthorized===true ? { title: "通知连接已授权", color: "systemOrange", icon: "bell.badge" } as const : { title: "连接失败", color: "systemRed", icon: "exclamationmark.circle" } as const
    case "WAITING_FOR_SCAN": return { title: "等待手表广播", color: "secondaryLabel", icon: "antenna.radiowaves.left.and.right" } as const
    case "CONNECTING": return { title: "正在连接", color: "secondaryLabel", icon: "antenna.radiowaves.left.and.right" } as const
    case "DISCOVERING": return { title: "发现服务", color: "secondaryLabel", icon: "antenna.radiowaves.left.and.right" } as const
    case "IDENTIFYING": return { title: "确认设备", color: "secondaryLabel", icon: "antenna.radiowaves.left.and.right" } as const
    default: return { title: "初始化协议", color: "secondaryLabel", icon: "antenna.radiowaves.left.and.right" } as const
  }
}
function ConnectionStatus({ module, view }: { module: WatchModule; view: SessionView }) {
  const status = connectionPresentation(module, view)
  return <HStack spacing={5}>
    <Image systemName={status.icon} foregroundStyle={status.color} />
    <Text font="caption" foregroundStyle={status.color}>{status.title}</Text>
  </HStack>
}
function FeatureLabel({ icon, title, detail }: { icon: string; title: string; detail?: string }) {
  return <HStack spacing={12}>
    <Image systemName={icon} font="title3" foregroundStyle="secondaryLabel" frame={{width:32,height:32}} />
    <VStack alignment="leading" spacing={4}>
      <Text>{title}</Text>
      {detail ? <Text font="caption" foregroundStyle="secondaryLabel">{detail}</Text> : null}
    </VStack>
    <Spacer/>
  </HStack>
}
function WatchDetailView({ module, onRemove, removalError }: { module: WatchModule; onRemove: () => Promise<boolean>; removalError: string | null }) {
  const [disconnectError,setDisconnectError]=useState("")
  const view = useSessionView()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const target = MODULE_TARGETS[module]
  const current = view.module === module
  const connected = current && view.transportReady && view.phase === "READY"
  const protocolUsable = target.module === "3506" ? connected && view.protocolReady : connected

  function disconnect() {
    setDisconnectError("")
    void disconnectClient("用户断开连接").catch(e=>setDisconnectError("断开未完成："+String(e)))
  }

  function reconnect() {
    try{rememberPreferredWatch(module)}catch(e){logError("首选手表",e)}
    void connectForeground(target).catch(e=>setDisconnectError(String(e)))
  }

  const watch = registry.getWatch(module)
  const waiting = current && !connected && view.phase !== "FAILED" && view.phase !== "STALE_BINDING" && view.phase !== "IDLE"
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle={target.family} navigationBarTitleDisplayMode="inline">
    <Section>
      <VStack alignment="leading" spacing={12}>
        <HStack spacing={14}>
          <Image systemName="watch.analog" font="largeTitle" foregroundStyle="secondaryLabel" />
          <VStack alignment="leading" spacing={4}>
            <Text font="title2" fontWeight="semibold">{target.family}</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">CASIO · Module {target.module}</Text>
          </VStack>
          <Spacer />
          <ConnectionStatus module={module} view={view} />
        </HStack>
        {connected ? <>
          <HStack>
            <VStack alignment="leading" spacing={4}>
              <Text font="caption" foregroundStyle="secondaryLabel">上次对时</Text>
              <Text font="subheadline">{watch.lastTimeSyncAt ? new Date(watch.lastTimeSyncAt).toLocaleString("zh-CN", { hour12: false }) : "尚未同步"}</Text>
            </VStack>
            <Spacer />
            <VStack alignment="trailing" spacing={4}>
              <Text font="caption" foregroundStyle="secondaryLabel">信号强度</Text>
              <Text font="subheadline">{view.rssi == null ? "—" : view.rssi + " dBm"}</Text>
            </VStack>
          </HStack>
        </> : current ? <HStack spacing={8}>
          {waiting ? <ProgressView progressViewStyle="circular" /> : null}
          <Text font="caption" foregroundStyle={view.phase === "FAILED" ? "systemRed" : "secondaryLabel"}>{view.status}</Text>
        </HStack> : <Text font="caption" foregroundStyle="secondaryLabel">连接手表后可读取数据和修改设置。</Text>}
      </VStack>
      {!connected && !current ? <Button title="连接手表" systemImage="antenna.radiowaves.left.and.right" buttonStyle="bordered" action={reconnect} /> : null}
      {!connected && current && view.phase === "FAILED" ? <Button title="重新连接" systemImage="arrow.clockwise" buttonStyle="bordered" action={reconnect} /> : null}
      {!connected && current ? <Button title={view.phase === "FAILED" ? "结束连接" : "停止连接"} action={disconnect} /> : null}
    </Section>
    {!protocolUsable ? <Section><Text font="caption" foregroundStyle="secondaryLabel">以下功能已实现，连接手表后可读取或同步数据。</Text></Section> : null}
    <>
      <Section header={<Text>活动</Text>}>
        {module === "3506" && featureImplemented(target, "stepsCalories") ? <NavigationLink destination={<ActivityView />}><FeatureLabel icon="figure.walk" title="活动数据" detail="步数与卡路里" /></NavigationLink> : null}
        {module === "3516" && featureImplemented(target, "stepsCalories") ? <NavigationLink destination={<DwhActivityView />}><FeatureLabel icon="heart.text.square" title="健康数据" detail="LifeLog、心率与睡眠" /></NavigationLink> : null}
      </Section>
      {module==="3506"?<Section header={<Text>运动设置</Text>}><NavigationLink destination={<GbdGoalsView/>}><FeatureLabel icon="target" title="手表运动目标" detail="五项目标"/></NavigationLink></Section>:<Section header={<Text>健康设置</Text>}><NavigationLink destination={<DwhHealthSettingsView/>}><FeatureLabel icon="heart.text.square" title="健康与个人资料" detail="目标、心率、睡眠、智能闹钟"/></NavigationLink></Section>}
      <Section header={<Text>时间与设置</Text>}>
        {featureImplemented(target, "timeSync") ? <NavigationLink destination={<TimeSyncView target={target} />}><FeatureLabel icon="clock.arrow.circlepath" title="时间同步" /></NavigationLink> : null}
        {module === "3506" && anyFeatureImplemented(target, ["timeFormat", "autoLight", "operationVibration", "operationSound", "wearSide"]) ? <NavigationLink destination={<GbdSettingsView />}><FeatureLabel icon="gearshape" title="手表设置" /></NavigationLink> : null}
        {module === "3516" && anyFeatureImplemented(target, ["timeFormat", "autoLight", "lightDuration", "operationVibration", "operationSound", "powerSaving", "hourlyChime"]) ? <NavigationLink destination={<DwhSettingsView />}><FeatureLabel icon="gearshape" title="手表设置" /></NavigationLink> : null}
        {module === "3506" && featureImplemented(target, "alarms") ? <NavigationLink destination={<GbdAlarmsView />}><FeatureLabel icon="alarm" title="闹钟" /></NavigationLink> : null}
        {module === "3516" && featureImplemented(target, "alarms") ? <NavigationLink destination={<DwhAlarmsView />}><FeatureLabel icon="alarm" title="闹钟" /></NavigationLink> : null}
        {module === "3516" && featureImplemented(target, "intervalTimer") ? <NavigationLink destination={<DwhTimerView />}><FeatureLabel icon="timer" title="倒计时器" /></NavigationLink> : null}
        {module === "3506" ? <><NavigationLink destination={<GbdIntervalTimerView />}><FeatureLabel icon="timer" title="间歇计时器" /></NavigationLink><NavigationLink destination={<GbdWorldClockView />}><FeatureLabel icon="globe" title="世界时间" detail="固定时区城市设置" /></NavigationLink></> : null}
      </Section>
      {module==="3506"?<Section header={<Text>查找</Text>}><NavigationLink destination={<PhoneFinderView/>}><FeatureLabel icon="iphone.radiowaves.left.and.right" title="查找手机"/></NavigationLink></Section>:null}
      <Section header={<Text>通知</Text>}>
        {featureImplemented(target, "systemNotifications") ? <NavigationLink destination={<NotificationsView target={target} />}><FeatureLabel icon="bell" title="通知设置" detail={current && view.connected && view.ancsAuthorized === true ? "系统已授权" : watch.phoneNotifications ? "等待授权确认" : "未请求授权"} /></NavigationLink> : null}
      </Section>
    </>
    {!protocolUsable && connected && module === "3506" ? <Section><Text foregroundStyle="systemOrange">蓝牙已连接，应用协议尚未就绪。</Text></Section> : null}
    <Section header={<Text>设备管理</Text>}>
      <NavigationLink destination={<DeviceInfoView target={target} />}><FeatureLabel icon="info.circle" title="设备信息与诊断" /></NavigationLink>
      {connected ? <Button title="断开连接" action={disconnect} /> : null}
      <Button title="删除手表" systemImage="trash" role="destructive" action={() => setConfirmRemove(true)} />
    </Section>
    {disconnectError||removalError?<Section><Text foregroundStyle="systemRed">{disconnectError||removalError}</Text></Section>:null}
    {confirmRemove ? <Section>
      <Text font="headline">删除 {target.family}？</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">将断开该手表并移除本脚本中的设备登记，不会恢复手表出厂设置，也不会移除 iOS 系统配对。</Text>
      <Button title="确认删除" role="destructive" action={() => { void onRemove() }} />
      <Button title="取消" action={() => setConfirmRemove(false)} />
    </Section> : null}
  </List>
}

function WatchRow({ module, view, onConnect, onEnter, onCancel, onDelete, allowDelete = true }: {
  module: WatchModule
  view: SessionView
  onConnect: () => void
  onEnter: () => void
  onCancel: () => void
  onDelete: () => Promise<boolean>
  allowDelete?: boolean
}) {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const target = MODULE_TARGETS[module]
  const active = view.module === module
  const ready = active && view.phase === "READY" && view.transportReady
  const connecting = active && !ready && view.phase !== "IDLE"
  const waiting = connecting && view.phase !== "FAILED" && view.phase !== "STALE_BINDING"
  return <VStack alignment="leading" spacing={12} padding={{top:6,bottom:6,leading:0,trailing:0}}
    trailingSwipeActions={allowDelete ? {
      allowsFullSwipe: false,
      actions: [<Button title="删除" role="destructive" action={() => setConfirmRemove(true)} />],
    } : undefined}
  >
    <HStack spacing={12}>
      <Image systemName="watch.analog" font="title" foregroundStyle="label" frame={{width:46,height:46}} background="systemGray6" clipShape={{type:"rect",cornerRadius:12}}/>
      <VStack alignment="leading" spacing={5}>
        <Text font="title3" fontWeight="semibold">{target.family}</Text>
        <ConnectionStatus module={module} view={view} />
      </VStack>
      <Spacer />
      {ready ? <Button title="管理" buttonStyle="bordered" action={onEnter} /> : active && view.phase === "FAILED"
        ? <Button title="重试" buttonStyle="bordered" action={onConnect} /> : connecting
        ? <Button title="取消" buttonStyle="bordered" action={onCancel} />
        : <Button title="连接" buttonStyle="bordered" action={onConnect} />}
    </HStack>
    {connecting ? <HStack spacing={8}>
      {waiting ? <ProgressView progressViewStyle="circular" /> : null}
      <Text font="caption" foregroundStyle={view.phase === "FAILED" ? "systemRed" : view.phase === "STALE_BINDING" ? "systemOrange" : "secondaryLabel"}>{view.status}</Text>
      <Spacer/>
    </HStack> : null}
    {!ready ? <Button title="设备详情" systemImage="info.circle" buttonStyle="borderless" action={onEnter} /> : null}
    {allowDelete && confirmRemove ? <VStack alignment="leading" spacing={10}>
      <Text font="headline">确认删除 {target.family}？</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">仅移除脚本登记；已连接时将先断开。</Text>
      <HStack spacing={12}>
        <Button title="取消" buttonStyle="bordered" action={() => setConfirmRemove(false)} />
        <Spacer />
        <Button title="确认删除" role="destructive" buttonStyle="bordered" action={() => { void onDelete() }} />
      </HStack>
    </VStack> : null}
  </VStack>
}

type ClientTab = "home" | "health" | "training" | "devices"
const CLIENT_TABS: {id: ClientTab; title: string; icon: string; selected: string}[] = [
  { id: "home", title: "首页", icon: "house", selected: "house.fill" },
  { id: "health", title: "健康", icon: "heart", selected: "heart.fill" },
  { id: "training", title: "训练", icon: "figure.run", selected: "figure.run" },
  { id: "devices", title: "设备", icon: "watch.analog", selected: "watch.analog" },
]
function FloatingClientTabs({ tab, onChange }: { tab: ClientTab; onChange: (tab: ClientTab) => void }) {
  return <HStack spacing={4} padding={6} background="regularMaterial" clipShape="capsule"
    frame={{ maxWidth: 360 }} >
    {CLIENT_TABS.map(item => <Button key={item.id} buttonStyle="plain" action={() => onChange(item.id)}>
      <VStack alignment="center" spacing={4}
        frame={{ minWidth: 48, maxWidth: "infinity", minHeight: 50 }}
        background={tab === item.id ? "systemGray5" : "clear"} clipShape="capsule">
        <Image systemName={tab === item.id ? item.selected : item.icon} font="title3" foregroundStyle={tab === item.id ? "label" : "secondaryLabel"} />
        <Text font="caption" fontWeight={tab === item.id ? "semibold" : "regular"} foregroundStyle={tab === item.id ? "label" : "secondaryLabel"}>{item.title}</Text>
      </VStack>
    </Button>)}
  </HStack>
}
// Foreground connection policy is separate from native BLE ownership.
// Bind preference to the exact registration, never to a model name alone.
type ClientConnectionPreference={enabled:boolean;preferred:{module:WatchModule;id:string}|null}
const CLIENT_CONNECTION_KEY="casio.watches.clientConnectionV1"
function normalizeConnectionPreference(value:unknown):ClientConnectionPreference {
  if(value==null)return {enabled:true,preferred:null}
  if(typeof value!=="object"||typeof (value as any).enabled!=="boolean")return {enabled:false,preferred:null}
  const p=(value as any).preferred
  return {enabled:(value as any).enabled,preferred:p&&(p.module==="3506"||p.module==="3516")&&typeof p.id==="string"&&p.id.trim()?{module:p.module,id:p.id}:null}
}
function loadConnectionPreference():ClientConnectionPreference{
  try{return normalizeConnectionPreference(Storage.get(CLIENT_CONNECTION_KEY,SHARED_STORAGE))}
  catch(e){logError("读取连接偏好",e);return {enabled:false,preferred:null}}
}
function storeConnectionPreference(value:ClientConnectionPreference){
  if(!Storage.set(CLIENT_CONNECTION_KEY,value,SHARED_STORAGE))throw new Error("保存连接偏好失败")
}
function chooseStartupModule(pref:ClientConnectionPreference,modules:WatchModule[],getWatch:(m:WatchModule)=>RegistryWatch):WatchModule|null{
  if(!pref.enabled)return null
  const eligible=modules.filter(m=>{const w=getWatch(m);return !!w.peripheralId&&(m!=="3506"||w.gbd200Enrolled)})
  if(pref.preferred){
    const p=pref.preferred
    if(eligible.includes(p.module)&&getWatch(p.module).peripheralId?.toUpperCase()===p.id.toUpperCase())return p.module
    // An invalid or removed preference cannot silently select another watch.
    return null
  }
  return modules.length===1&&eligible.length===1?eligible[0]:null
}
function rememberPreferredWatch(module:WatchModule):ClientConnectionPreference{
  const p=loadConnectionPreference(),id=registry.getWatch(module).peripheralId
  if(!id)throw new Error("手表尚未登记")
  const next={...p,preferred:{module,id}}
  storeConnectionPreference(next);return next
}
let startupConnectionAttempted=false
async function startClientConnectionOnce():Promise<WatchModule|null>{
  if(startupConnectionAttempted)return null
  startupConnectionAttempted=true
  const m=chooseStartupModule(loadConnectionPreference(),registry.registeredModules(),m=>registry.getWatch(m))
  if(!m||session.getState().phase!=="IDLE"||session.currentTarget())return null
  await connectForeground(MODULE_TARGETS[m])
  return m
}
// Native task intent is separate from its current enablement. Foreground and
// native ownership transitions share this queue, including user actions.
const NATIVE_INTENT_KEY="casio.watches.nativeBackgroundIntentV2"
const NATIVE_HANDOFF_KEY="casio.watches.nativeHandoffV2"
const NATIVE_STOP_KEY="casio.watches.nativeStopPendingV2"
const NATIVE_AUTO_KEY="casio.watches.nativeAutoV3"
const NATIVE_CONFIG_KEY="casio.watches.nativeVerifiedConfigV3"
type NativeVerifiedConfig={id:string;name:string;version:string}
function nativeAutoAllowed(){return Storage.get(NATIVE_AUTO_KEY,SHARED_STORAGE)!==false}
function setNativeAutoAllowed(value:boolean){if(!Storage.set(NATIVE_AUTO_KEY,value,SHARED_STORAGE))throw Error("保存后台恢复偏好失败")}
function readVerifiedNativeConfig():NativeVerifiedConfig|null{
  const c=Storage.get<NativeVerifiedConfig>(NATIVE_CONFIG_KEY,SHARED_STORAGE)
  const w=registry.getWatch("3506")
  return c&&parseTaskId(c.id)&&w.gbd200Enrolled&&sameRegisteredId(parseTaskId(c.id)?.id,w.peripheralId)&&c.name===w.name&&typeof c.version==="string"?c:null
}
let nativePrepareAttempted=new Set<string>()
let nativeTaskTail:Promise<void>=Promise.resolve()
function serializeNativeTask<T>(op:()=>Promise<T>):Promise<T>{
  const next=nativeTaskTail.then(op)
  nativeTaskTail=next.then(()=>{},()=>{})
  return next
}
function nativeBackgroundAPI(){
  const api=(globalThis as any).BluetoothBackground
  return typeof api?.list==="function"&&typeof api?.register==="function"&&typeof api?.setEnabled==="function"&&typeof api?.unregister==="function"?api:null
}
function nativeIntent():string|null{
  const v=Storage.get(NATIVE_INTENT_KEY,SHARED_STORAGE)
  return typeof v==="string"&&(parseTaskId(v)||parseProbeTaskId(v))?v:null
}
function setNativeIntent(id:string|null){
  if(!Storage.set(NATIVE_INTENT_KEY,id??"",SHARED_STORAGE))throw Error("保存后台连接意图失败")
}
function recordNativeHandoff(phase:string,detail:string){
  try{Storage.set(NATIVE_HANDOFF_KEY,{phase,detail:detail.slice(0,250),at:Date.now()},SHARED_STORAGE)}catch(e){logError("保存后台交接状态",e)}
}
async function listGbdNativeTasks():Promise<any[]>{
  const api=nativeBackgroundAPI()
  if(!api){if(nativeIntent()||Storage.get(NATIVE_STOP_KEY,SHARED_STORAGE)===true)throw Error("已登记后台任务但原生 API 不可用");return []}
  const tasks=await api.list()
  if(!Array.isArray(tasks))throw Error("原生后台任务列表格式不受支持")
  return tasks.map((t:any)=>{if(typeof t?.id!=="string")throw Error("原生任务缺少 id");return t}).filter((t:any)=>parseTaskId(t.id)||parseProbeTaskId(t.id))
}
function backgroundMode(uuid:string):WriteMode{
  const ch=session.getCharacteristic(uuid)
  if(ch&&hasProperty(ch,"write"))return "withResponse"
  if(ch&&hasProperty(ch,"writeWithoutResponse"))return "withoutResponse"
  throw Error("当前 GATT 写入属性尚未验证")
}
function sameRegisteredId(a:unknown,b:unknown){
  return typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase()
}
async function pauseNativeLocked(remove=false){
  const api=nativeBackgroundAPI()
  await stopNativeAndVerify(listGbdNativeTasks,id=>remove?api.unregister(id):api.setEnabled(id,false),remove)
  if(!Storage.set(NATIVE_STOP_KEY,false,SHARED_STORAGE))throw Error("未能保存停止确认")
}
async function disableNativeLocked(remove=false){
  if(!nativeBackgroundAPI()&&!nativeIntent()&&Storage.get(NATIVE_STOP_KEY,SHARED_STORAGE)!==true)return
  if(!Storage.set(NATIVE_STOP_KEY,true,SHARED_STORAGE))throw Error("未能保存停止请求")
  setNativeIntent(null)
  await pauseNativeLocked(remove)
}
function gbdAncsMode():boolean {
  const view=session.getState()
  const watch=registry.getWatch("3506")
  if(watch.phoneNotifications)return true
  if(view.module!=="3506"||!view.connected){
    // Retention is an ownership precaution, not proof of present authorization.
    // Avoid re-arming an independent task before the retained handle is inspected.
    return !!watch.peripheralId&&readLinkJournal()[linkJournalKey(watch.peripheralId)]?.phase==="retained"
  }
  try{return session.getPeripheral()?.ancsAuthorized===true}catch(_){return view.ancsAuthorized===true}
}
let gbdAncsPauseId:string|null=null
function reconcileAuthorizedGbdOwner(){
  const view=session.getState()
  if(view.module!=="3506"||!view.connected||view.ancsAuthorized!==true||!view.peripheralId){
    gbdAncsPauseId=null
    return
  }
  const id=view.peripheralId
  if(gbdAncsPauseId===id||clientClosing)return
  gbdAncsPauseId=id
  void serializeNativeTask(async()=>{
    const current=session.getState()
    if(clientClosing||current.module!=="3506"||!current.connected||
       current.ancsAuthorized!==true||!sameRegisteredId(current.peripheralId,id))return
    if((await listGbdNativeTasks()).some(t=>t.enabled!==false)){
      await pauseNativeLocked()
      recordNativeHandoff("ancsOwner","已授权通知；独立原生后台任务暂停，原有配置保留")
    }
  }).catch(e=>{recordNativeHandoff("ancsOwnerPauseFailed",String(e));logError("ANCS 后台所有权暂停失败",e)})
}
function requireGbdBackgroundMode(){
  if(gbdAncsMode())throw Error("ANCS 通知模式下不启用独立后台 BLE 任务；如需切换，请先关闭通知请求及系统共享")
}
async function enableNativeLocked(){
  requireGbdBackgroundMode()
  const id=nativeIntent()
  if(!id)return false
  if(Storage.get(NATIVE_STOP_KEY,SHARED_STORAGE)===true)throw Error("此前停止请求未确认")
  const watch=registry.getWatch("3506")
  if(!watch.gbd200Enrolled||!sameRegisteredId((parseTaskId(id)??parseProbeTaskId(id))?.id,watch.peripheralId))throw Error("后台任务与当前登记不一致")
  const api=nativeBackgroundAPI()
  if(!api)throw Error("原生后台 API 不可用")
  await enableNativeAndVerify(id,listGbdNativeTasks,id=>api.setEnabled(id,true))
  recordNativeHandoff("nativeEnabled",parseProbeTaskId(id)?"只读连接探针已启用；未执行应用协议":"原生任务已启用；应用协议状态须在原生事件日志核验")
  return true
}
async function releaseForegroundLocked(reason:string){
  stopAutoTimeScheduler()
  if(session.currentTarget())session.disconnect(reason)
  await session.waitForDiscoveryReady(18000)
  await releaseKeepAlive()
}
async function armGbdNativeLocked(config:NativeVerifiedConfig){
  requireGbdBackgroundMode()
  const api=nativeBackgroundAPI(),watch=registry.getWatch("3506")
  if(!api||!watch.gbd200Enrolled||!watch.peripheralId||!sameRegisteredId(parseTaskId(config.id)?.id,watch.peripheralId)||watch.name!==config.name)
    throw Error("后台登记身份或能力不匹配")
  const capabilities=await api.getCapabilities()
  if(capabilities?.supported!==true||capabilities.authorization!=="allowed")throw Error("原生后台蓝牙尚未获得授权")
  let tasks=await listGbdNativeTasks()
  const marker=readVerifiedNativeConfig()
  // Never enable a second task or keep a task that has reported a different device.
  if(tasks.some(t=>t.id!==config.id&&t.enabled!==false)||tasks.some(t=>t.id===config.id&&t.peripheralId!=null&&!sameRegisteredId(t.peripheralId,watch.peripheralId))){
    await pauseNativeLocked()
    tasks=await listGbdNativeTasks()
  }
  if(marker?.id!==config.id||marker.version!==APP_VERSION||!canKeepNativeTask(tasks,config.id,watch.peripheralId)){
    await api.register({id:config.id,target:{serviceUUIDs:[GBD_SERVICE],localName:config.name},subscriptions:[GBD_RX]})
  }
  const registered=(await listGbdNativeTasks()).find(t=>t.id===config.id)
  if(!registered||registered.peripheralId!=null&&!sameRegisteredId(registered.peripheralId,watch.peripheralId))throw Error("后台任务身份未确认")
  setNativeIntent(config.id)
  await enableNativeLocked()
  const current=await listGbdNativeTasks()
  if(!canKeepNativeTask(current,config.id,watch.peripheralId))throw Error("后台任务启用回读未确认")
  if(!Storage.set(NATIVE_CONFIG_KEY,{...config,version:APP_VERSION},SHARED_STORAGE))throw Error("保存已验证后台配置失败")
  recordNativeHandoff("nativeArmed","原生任务已启用；同一设备使用时由 Scripting 自动让出")
  return current.find(t=>t.id===config.id)
}
async function prepareGbdBackgroundOnReady(target:TargetWatch){
  if(target.module!=="3506"||clientClosing||!nativeAutoAllowed()||gbdAncsMode())return
  await serializeNativeTask(async()=>{
    const watch=registry.getWatch("3506"),v=session.getState()
    if(clientClosing||!nativeAutoAllowed()||gbdAncsMode()||v.module!=="3506"||!session.isProtocolReady()||!watch.peripheralId||!sameRegisteredId(v.peripheralId,watch.peripheralId)||!watch.gbd200Enrolled||!watch.name||!MODULE_TARGETS["3506"].advertisedName.test(watch.name))return
    if(nativePrepareAttempted.has(watch.peripheralId))return
    nativePrepareAttempted.add(watch.peripheralId)
    try{
      const id=taskId(watch.peripheralId,backgroundMode(CASIO.READ_REQUEST_2C),backgroundMode(CASIO.ALL_FEATURES_2D))
      await armGbdNativeLocked({id,name:watch.name,version:APP_VERSION})
    }catch(e){
      // Registration failure cannot tear down a functioning foreground link.
      recordNativeHandoff("prepareFailed",String(e))
      logError("后台自动准备未完成",e)
    }
  })
}
// ANCS connection options are fixed when the native request is submitted.
// Ordinary connectTarget deliberately ignores duplicate GBD requests. An
// explicit change must retire the old owner before submitting a fresh request.
function reconnectForAncs(target: TargetWatch, requestAncs: boolean) {
  return serializeNativeTask(async () => {
    if (clientClosing) throw Error("脚本正在退出")
    const watch = registry.getWatch(target.module)
    if (!watch.peripheralId) throw Error("设备已移除")
    // Like Hey3S, retain a confirmed authorized link even if OEM protocol is not READY.
    if(requestAncs && session.currentTarget()?.module===target.module &&
       session.refreshAncsAuthorization(target.module)===true){
      // Do not release the foreground owner; pause any independent GBD task.
      await pauseNativeLocked()
      return
    }
    await pauseNativeLocked()
    await releaseForegroundLocked("系统通知配置变化，释放旧连接")
    if (clientClosing || !sameRegisteredId(registry.getWatch(target.module).peripheralId, watch.peripheralId))
      throw Error("登记或脚本状态已变化")
    if (target.module === "3506") nativePrepareAttempted.delete(watch.peripheralId)
    recordNativeHandoff("foreground", "系统通知配置变化；重新提交前台 BLE 请求")
    session.connectTarget(target, requestAncs)
  })
}
function connectForeground(target:TargetWatch,valid:()=>boolean=()=>true){
  return serializeNativeTask(async()=>{
    if(clientClosing||!valid())return
    const w=registry.getWatch(target.module)
    if(!w.peripheralId)throw Error("登记设备已移除")
    let kept=false
    if(target.module==="3506"&&nativeAutoAllowed()&&!gbdAncsMode()){
      const saved=readVerifiedNativeConfig()
      if(saved){
        try{
          await armGbdNativeLocked(saved)
          kept=true
        }catch(e){recordNativeHandoff("restoreFailed",String(e));logError("恢复后台登记",e)}
      }
    }
    // The platform documents yielding for the same device, not for another
    // model or unverified task. Preserve only a positively read-back task.
    if(!kept){
      if(parseProbeTaskId(nativeIntent()))await disableNativeLocked(false)
      else await pauseNativeLocked()
    }
    if(clientClosing||!valid()||!sameRegisteredId(registry.getWatch(target.module).peripheralId,w.peripheralId))return
    recordNativeHandoff(kept?"foregroundWithNative":"foreground",kept?"保留原生后台任务；前台仅使用登记设备，依赖系统让出":"未保留后台任务；正常前台连接")
    session.connectTarget(target)
  })
}
function registerGbdProbe(){
  return serializeNativeTask(async()=>{
    if(clientClosing)throw Error("脚本正在退出")
    requireGbdBackgroundMode()
    const api=nativeBackgroundAPI()
    if(!api)throw Error("当前版本不支持原生后台任务")
    const watch=registry.getWatch("3506")
    if(!watch.gbd200Enrolled||!watch.peripheralId||!watch.name||!MODULE_TARGETS["3506"].advertisedName.test(watch.name))
      throw Error("未找到可验证的 GBD-200 登记")
    const id=probeTaskId(watch.peripheralId)
    const existing=await listGbdNativeTasks()
    if(existing.some(t=>t.id!==id))throw Error("存在其他后台任务，请先明确停用并移除")
    requireGbdBackgroundMode()
    await releaseForegroundLocked("释放前台，启动只读连接探针")
    if(clientClosing||!sameRegisteredId(registry.getWatch("3506").peripheralId,watch.peripheralId))throw Error("登记或脚本状态已变化")
    try{
      // No guessed TX/RX write mode. This task connects/subscribes only.
      await api.register({id,target:{serviceUUIDs:[GBD_SERVICE],localName:watch.name},subscriptions:[GBD_RX]})
      const task=(await listGbdNativeTasks()).find(t=>t.id===id)
      if(!task)throw Error("原生探针未能回读")
      setNativeIntent(id)
      await enableNativeLocked()
      return (await listGbdNativeTasks()).find(t=>t.id===id)
    }catch(e){
      recordNativeHandoff("failed",String(e))
      try{await disableNativeLocked(true)}catch(cleanup){recordNativeHandoff("failed","探针注册失败且清理未确认："+String(cleanup))}
      throw e
    }
  })
}
function registerGbdNativeTask(){
  return serializeNativeTask(async()=>{
    if(clientClosing)throw Error("脚本正在退出")
    requireGbdBackgroundMode()
    const watch=registry.getWatch("3506"),view=session.getState()
    if(!watch.gbd200Enrolled||!watch.peripheralId||!watch.name||!MODULE_TARGETS["3506"].advertisedName.test(watch.name))
      throw Error("请先完成 GBD-200 正常登记")
    if(view.module!=="3506"||!session.isProtocolReady()||!sameRegisteredId(view.peripheralId,watch.peripheralId))
      throw Error("请先连接已登记的 GBD-200，待应用协议就绪")
    const id=taskId(watch.peripheralId,backgroundMode(CASIO.READ_REQUEST_2C),backgroundMode(CASIO.ALL_FEATURES_2D))
    try{
      const task=await armGbdNativeLocked({id,name:watch.name,version:APP_VERSION})
      setNativeAutoAllowed(true)
      return task
    }catch(e){recordNativeHandoff("prepareFailed",String(e));throw e}
  })
}
function stopGbdNativeTasks(remove:boolean){
  return serializeNativeTask(async()=>{
    setNativeAutoAllowed(false)
    await disableNativeLocked(remove)
    recordNativeHandoff("disabled","用户停用后台连接及自动登记")
  })
}
function handoffRegisteredNative(){
  return serializeNativeTask(async()=>{
    try{
      requireGbdBackgroundMode()
      if(!nativeIntent())throw Error("未启用后台连接")
      return await acquireNativeAfterRelease(()=>releaseForegroundLocked("交给已登记的原生后台任务"),()=>!clientClosing,enableNativeLocked)
    }catch(e){recordNativeHandoff("failed",String(e));throw e}
  })
}
async function disconnectClient(reason:string){
  return serializeNativeTask(async()=>{
    const module=session.currentTarget()?.module
    // Explicit GBD disconnect stops both owners; do not allow auto-enable on exit.
    if(module==="3506"||!module){
      await disableNativeLocked()
    }
    await releaseForegroundLocked(reason)
    recordNativeHandoff("disconnected","用户已断开")
  })
}
function ConnectionCapabilityView(){
  const view=useSessionView()
  const [status,setStatus]=useState("尚未检查")
  const [tasks,setTasks]=useState<any[]>([])
  const [desired,setDesired]=useState(false)
  const [handoff,setHandoff]=useState<any>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const checking=useRef(false)
  async function refresh(){
    const api=nativeBackgroundAPI()
    if(!api){setStatus("当前版本没有原生后台蓝牙任务 API");setTasks([]);return}
    const capability=await api.getCapabilities()
    setStatus("原生后台："+String(capability?.supported??"未知")+"；恢复："+String(capability?.restoration??"未知")+"；授权："+String(capability?.authorization??"未知"))
    setTasks(await listGbdNativeTasks())
    setDesired(!!nativeIntent())
    setHandoff(Storage.get(NATIVE_HANDOFF_KEY,SHARED_STORAGE)??null)
  }
  async function perform(action?:()=>Promise<unknown>){
    if(checking.current)return
    checking.current=true;setBusy(true);setError("")
    try{if(action)await action();await refresh()}
    catch(e){setError(String(e));try{await refresh()}catch(_){}}
    finally{checking.current=false;setBusy(false)}
  }
  useEffect(()=>{void perform()},[])
  const ancsMode=gbdAncsMode()
  const eligible=view.module==="3506"&&view.phase==="READY"&&view.protocolReady&&!ancsMode
  return <List listStyle="insetGroup" listSectionSpacing={20} navigationTitle="后台蓝牙" navigationBarTitleDisplayMode="inline">
    <Section><Text font="headline">原生能力与授权</Text><Text font="caption" foregroundStyle="secondaryLabel">{status}</Text>
      <Button title="刷新状态" buttonStyle="bordered" disabled={busy} action={()=>{void perform()}}/>
    </Section>
    <Section header={<Text>GBD-200 原生后台恢复</Text>}>
      <Text font="caption" foregroundStyle="secondaryLabel">普通连接就绪后自动准备原生后台恢复。ANCS 模式暂停独立后台任务，保留原有配置。只读诊断用于单独排查。</Text>
      {tasks.length===0?<Text foregroundStyle="secondaryLabel">未注册</Text>:tasks.map(t=><VStack key={String(t.id)} alignment="leading" spacing={4}>
        <Text>{parseProbeTaskId(t.id)?"连接诊断 · ":"完整协议 · "}{t.enabled===true?"已启用":t.enabled===false?"已停用":"启用状态未知"}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">{t.state==="waiting"?"等待设备":t.state==="connected"?"链路已连接":t.state==="ready"?"订阅就绪":t.state==="disabled"?"已停用":typeof t.state==="string"?t.state:"状态未确认"} · 原生订阅 {t.ready===true?"就绪":"未就绪"}</Text>
        {t.lastError?<Text font="caption" foregroundStyle="secondaryLabel">{String(t.lastError).slice(0,240)}</Text>:null}
      </VStack>)}
      <Text font="caption" foregroundStyle="secondaryLabel">后台连接意图：{desired?(ancsMode?"已暂停（ANCS）":"开启"):"关闭"}；{handoff?.detail??"尚未交接"}</Text>
      <Button title="启用后台自动恢复" buttonStyle="bordered" disabled={busy||!eligible} action={()=>{void perform(registerGbdNativeTask)}}/>
      {desired&&tasks.some(t=>parseProbeTaskId(t.id))?<Text font="caption" foregroundStyle="secondaryLabel">正常连接会结束临时诊断并进入完整前台协议。</Text>:null}
      <Button title="停用后台自动恢复" disabled={busy} action={()=>{void perform(()=>stopGbdNativeTasks(false))}}/>
    </Section>
    <Section header={<Text>高级诊断</Text>}>
      <Button title="启动原生连接诊断" disabled={busy||ancsMode||!registry.getWatch("3506").gbd200Enrolled} action={()=>{void perform(registerGbdProbe)}}/>
      {desired?<Button title="释放前台并恢复后台任务" disabled={busy||ancsMode} action={()=>{void perform(handoffRegisteredNative)}}/>:null}
      <Button title="移除后台任务" role="destructive" disabled={busy||tasks.length===0} action={()=>{void perform(()=>stopGbdNativeTasks(true))}}/>
      <Text font="caption" foregroundStyle="secondaryLabel">原生任务已启用不代表协议 READY；后台检查点未提供前台读取接口，请核验原生任务事件日志。协议失败后需新原生会话或前台重连。iOS 不保证唤醒；DW-H5600 尚未接入。</Text>
      {error?<Text foregroundStyle="systemRed">{error}</Text>:null}
    </Section>
  </List>
}
function App() {
  const view = useSessionView()
  const [registryRevision, setRegistryRevision] = useState(0)
  const [connectionPreference,setConnectionPreference]=useState(loadConnectionPreference())
  const [selectedModule, setSelectedModule] = useState<WatchModule | null>(null)
  const [focusedModule, setFocusedModule] = useState<WatchModule | null>(null)
  const [tab, setTab] = useState<ClientTab>("home")
  const [adding, setAdding] = useState(false)
  const [registryError, setRegistryError] = useState<string | null>(null)
  const modules = registry.registeredModules()
  const module = focusedModule && modules.includes(focusedModule) ? focusedModule :
    view.module && modules.includes(view.module) ? view.module : modules[0] ?? null
  const target = module ? MODULE_TARGETS[module] : null
  useEffect(()=>{
    void startClientConnectionOnce().then(m=>{if(m)setFocusedModule(m)}).catch(e=>setRegistryError(String(e)))
  },[])
  function changeAutoConnect(enabled:boolean){
    try{
      const next={...loadConnectionPreference(),enabled}
      storeConnectionPreference(next);setConnectionPreference(next);setRegistryError(null)
    }catch(e){setRegistryError(String(e))}
  }
  function setPreferredModule(value:string){
    try{
      const current=loadConnectionPreference()
      let next:ClientConnectionPreference
      if(value==="")next={...current,preferred:null}
      else if(value==="3506"||value==="3516"){
        const id=registry.getWatch(value).peripheralId
        if(!id)throw new Error("设备已移除")
        next={...current,preferred:{module:value,id}}
      }else throw new Error("无效设备")
      storeConnectionPreference(next);setConnectionPreference(next);setRegistryError(null)
    }catch(e){setRegistryError(String(e))}
  }
  function refreshRegistry() {
    setRegistryRevision(value => value + 1)
    setRegistryError(null)
  }
  function connect(module: WatchModule) {
    setRegistryError(null)
    setFocusedModule(module)
    try{setConnectionPreference(rememberPreferredWatch(module))}catch(e){setRegistryError(String(e))}
    void connectForeground(MODULE_TARGETS[module]).catch(e=>setRegistryError(String(e)))
  }
  function cancelConnect() {
    void disconnectClient("用户取消连接").catch(e=>setRegistryError(String(e)))
  }
  function enter(module: WatchModule) {
    setFocusedModule(module)
    setSelectedModule(module)
  }
  function openAdd() {
    setRegistryError(null)
    setSelectedModule(null)
    void serializeNativeTask(async()=>{await pauseNativeLocked();setAdding(true)}).catch(e=>setRegistryError(String(e)))
  }
  async function remove(module: WatchModule): Promise<boolean> {
    try {
      await serializeNativeTask(async()=>{
        if(module==="3506")await disableNativeLocked(true)
        if (session.currentTarget()?.module === module) {
          stopAutoTimeScheduler()
          session.removeTarget(module)
          await session.waitForDiscoveryReady(18000)
          await releaseKeepAlive()
        }
        registry.remove(module)
      })
      // Do not auto-select a replacement after removing the preferred physical device.
      // The next explicit connection or selector choice will replace this stale preference.
      setConnectionPreference(loadConnectionPreference())
      // Preserve historical snapshots; the archive is inaccessible unless the same device is registered again.
      if (selectedModule === module) setSelectedModule(null)
      if (focusedModule === module) setFocusedModule(null)
      refreshRegistry()
      return true
    } catch (e) { setRegistryError(String(e)); return false }
  }
  const title = CLIENT_TABS.find(t => t.id === tab)!.title
  return <NavigationStack>
    <List listStyle="insetGroup" listSectionSpacing={20}
      navigationTitle={title}
      safeAreaInset={{ bottom: { alignment: "center", spacing: 6, content:
        <VStack padding={{ leading: 26, trailing: 26, top: 6, bottom: 10 }}>
          <FloatingClientTabs tab={tab} onChange={setTab} />
        </VStack>
      } }}
      navigationDestination={{
        isPresented: adding || selectedModule != null,
        onChanged: (value: boolean) => { if (!value) { setAdding(false); setSelectedModule(null); setConnectionPreference(loadConnectionPreference()) } },
        content: adding
          ? <AddWatchView onAdded={(module) => { refreshRegistry(); setAdding(false); setTab("devices"); connect(module) }} />
          : selectedModule != null
          ? <WatchDetailView module={selectedModule} removalError={registryError} onRemove={() => remove(selectedModule)} />
          : <Text>未选择手表</Text>,
      }}
    >
      {tab !== "devices" && modules.length > 1 ? <Section>
        <Picker title="当前手表" value={String(module ?? modules[0] ?? "")} onChanged={(value: string) => { if ((value === "3506" || value === "3516") && modules.includes(value)) setFocusedModule(value) }}>
          {modules.map(m => <Text key={m} tag={m}>{MODULE_TARGETS[m].family}</Text>)}
        </Picker>
      </Section> : null}
      {tab === "devices" ? <>
        <Section header={<Text>我的手表 · {modules.length}</Text>}>
          {modules.length === 0 ? <Text foregroundStyle="secondaryLabel">尚未添加手表</Text> : null}
          {modules.map(m => <WatchRow key={m} module={m} view={view} onConnect={() => connect(m)}
            onEnter={() => enter(m)} onCancel={cancelConnect} onDelete={() => remove(m)} />)}
          <Button title="添加手表" systemImage="plus.circle" buttonStyle="borderless" action={openAdd} />
        </Section>
        <Section header={<Text>连接与同步</Text>}>
          <Toggle title="打开脚本时自动连接" value={connectionPreference.enabled} onChanged={changeAutoConnect}/>
          {modules.length>0?<Picker title="首选手表" pickerStyle="navigationLink"
            value={connectionPreference.preferred&&modules.includes(connectionPreference.preferred.module)&&registry.getWatch(connectionPreference.preferred.module).peripheralId?.toUpperCase()===connectionPreference.preferred.id.toUpperCase()?connectionPreference.preferred.module:""}
            onChanged={(value:string)=>setPreferredModule(value)}>
            <Text tag="">单台已登记手表</Text>
            {modules.map(m=><Text key={m} tag={m}>{MODULE_TARGETS[m].family}</Text>)}
          </Picker>:null}
          {connectionPreference.preferred&&!modules.some(m=>m===connectionPreference.preferred!.module&&registry.getWatch(m).peripheralId?.toUpperCase()===connectionPreference.preferred!.id.toUpperCase())?<Text font="caption" foregroundStyle="systemOrange">原首选设备已移除或变更。重新选择首选手表，或者手动连接一次。</Text>:null}
          <Text font="caption" foregroundStyle="secondaryLabel">打开时按首选设备自动连接。GBD-200 连接后自动同步活动；DW-H5600 健康与训练记录需手动同步。</Text>
          <NavigationLink destination={<ConnectionCapabilityView/>}><FeatureLabel icon="antenna.radiowaves.left.and.right" title="后台连接恢复"/></NavigationLink>
        </Section>
        <Section><Text font="caption" foregroundStyle="secondaryLabel">CASIO WATCHES · v{APP_VERSION}</Text></Section>
      </> : !target || !module ? <Section>
        <VStack alignment="center" spacing={10} frame={{maxWidth:"infinity"}}>
          <Image systemName="watch.analog" font="largeTitle" foregroundStyle="secondaryLabel" />
          <Text font="headline">尚未添加手表</Text>
          <Text font="subheadline" multilineTextAlignment="center" foregroundStyle="secondaryLabel">添加 GBD-200 或 DW-H5600，开始同步手表数据。</Text>
          <Button title="添加手表" systemImage="plus.circle" buttonStyle="borderedProminent" action={openAdd} />
        </VStack>
      </Section> : tab === "home" ? <>
        <Section header={<Text>我的手表</Text>}>
          <WatchRow module={module} view={view} onConnect={() => connect(module)} onEnter={() => enter(module)}
            onCancel={cancelConnect} onDelete={() => remove(module)} allowDelete={false} />
          <Text font="caption" foregroundStyle="secondaryLabel">{autoTimeStatusText(target)}</Text>
        </Section>
        <Section header={<Text>今日活动</Text>}><ActivitySummaryPanel module={module} view={view} /></Section>
        <Section header={<Text>快捷操作</Text>}>
          <NavigationLink destination={<TimeSyncView target={target} />}><FeatureLabel icon="clock.arrow.circlepath" title="时间同步" /></NavigationLink>
          <NavigationLink destination={module === "3506" ? <GbdAlarmsView /> : <DwhAlarmsView />}><FeatureLabel icon="alarm" title="闹钟" /></NavigationLink>
          <NavigationLink destination={module === "3506" ? <GbdSettingsView /> : <DwhSettingsView />}><FeatureLabel icon="gearshape" title="手表设置" /></NavigationLink>
        </Section>
      </> : tab === "health" ? <>
        <Section header={<Text>今日活动 · {target.family}</Text>}><ActivitySummaryPanel module={module} view={view} /></Section>
        <Section header={<Text>活动与目标</Text>}>
          {module==="3506"?<NavigationLink destination={<GbdGoalsView/>}><FeatureLabel icon="target" title="手表运动目标" detail="手表端设置"/></NavigationLink>:null}
          <NavigationLink destination={<LocalStepGoalView key={module+":"+registry.getWatch(module).peripheralId} module={module}/>}><FeatureLabel icon="target" title="本地步数目标" detail="仅手机端统计"/></NavigationLink>
          {module==="3506"?<NavigationLink destination={<GbdHourlyHistoryView/>}><FeatureLabel icon="chart.bar" title="分时活动" detail="查看已同步小时记录"/></NavigationLink>:null}
        </Section>
        <Section header={<Text>已同步历史</Text>}><ActivityHistoryPanel module={module} /></Section>
        {module === "3516" ? <Section header={<Text>其他健康数据</Text>}>
          <NavigationLink destination={<DwhHealthSettingsView/>}><FeatureLabel icon="gearshape" title="健康与个人资料"/></NavigationLink>
          <Text font="caption" foregroundStyle="secondaryLabel">手表原生健康数据已接入 LifeLog。训练下载和完整实机验收仍待完成。</Text>
        </Section> : null}
      </> : <>
        {module==="3506"?<GbdTrainingPanel view={view}/>:<Section header={<Text>训练记录 · {target.family}</Text>}><Text foregroundStyle="secondaryLabel">DW-H5600 训练协议尚未接入。</Text></Section>}
        <Section header={<Text>训练工具</Text>}>
          {module === "3516" ? <NavigationLink destination={<DwhTimerView />}><FeatureLabel icon="timer" title="倒计时器" /></NavigationLink> :
            <NavigationLink destination={<GbdIntervalTimerView />}><FeatureLabel icon="timer" title="间歇计时器" detail="5 个步骤及循环次数" /></NavigationLink>}
          <NavigationLink destination={<CachedActivityView module={module} />}><FeatureLabel icon="figure.walk" title="活动记录" detail="已同步的每日快照" /></NavigationLink>
        </Section>
      </>}
      {registryError ? <Section><Text foregroundStyle="systemRed">{registryError}</Text></Section> : null}
    </List>
  </NavigationStack>
}


let backgroundKeepAlive = false
let keepAliveDesired = false
let keepAliveTransition: Promise<void> = Promise.resolve()
function reconcileKeepAlive(desired: boolean): Promise<void> {
  keepAliveDesired = desired
  keepAliveTransition = keepAliveTransition.then(async () => {
    const k = (globalThis as any).BackgroundKeeper
    if (!k?.keepAlive || !k?.stopKeepAlive) return
    try {
      if (keepAliveDesired && !backgroundKeepAlive) backgroundKeepAlive = Boolean(await k.keepAlive())
      if (!keepAliveDesired && backgroundKeepAlive) {
        await k.stopKeepAlive()
        backgroundKeepAlive = false
      }
    } catch(e) { logError("后台保活切换", e) }
  })
  return keepAliveTransition
}
function ensureKeepAlive() { return reconcileKeepAlive(true) }
function releaseKeepAlive() { return reconcileKeepAlive(false) }

let lifecycleGeneration=0
let clientClosing=false
async function handoffOnMinimize(){
  const generation=++lifecycleGeneration
  await serializeNativeTask(async()=>{
    if(clientClosing||generation!==lifecycleGeneration)return
    // Minimize is not an explicit disconnect. Preserve both the current
    // foreground native request and any armed yielding background task.
    if(session.currentTarget()?.module==="3506"||session.isTransportReady())await ensureKeepAlive()
  })
}
async function resumeClient(details:any){
  const generation=++lifecycleGeneration
  await serializeNativeTask(async()=>{
    if(clientClosing||generation!==lifecycleGeneration)return
    await releaseKeepAlive()
    const target=session.currentTarget()
    if(!target)return
    const ready=details?.resumeFromMinimized?session.resumeConnection():session.isTransportReady()&&session.getPeripheral()?.isConnected!==false
    if(ready){session.refreshAncsAuthorization(target.module);void syncReadyWatch(target,"app-resume")}
  })
}
async function run(){
  console.clear();logLine(`${APP_NAME} v${APP_VERSION} native Bluetooth recovery`)
  if(Script.queryParameters?.casio_activity_selftest==="1"){
    const tests:string[]=[],failures:string[]=[]
    const test=(name:string,fn:()=>void)=>{try{fn();tests.push(name)}catch(e){failures.push(name+": "+String(e))}}
    const check=(v:boolean,m:string)=>{if(!v)throw Error(m)}
    const wire=[0,0,26,12,6,9,46,0xab,0x07,0,0,56,0,0,0,0,0,0]
    const values=Array.from({length:36},(_,i)=>i===0?65535:i===1?65534:i)
    wire.push(4,72,0,...values.flatMap(n=>[n&255,n>>>8]),5,4,0,10,0,20,0)
    wire[0]=wire.length&255;wire[1]=wire.length>>>8
    const summary=parseActivityConvoy(wire.map(n=>n^255))
    test("production convoy decoder preserves daily totals",()=>check(summary.steps===1963&&summary.calories===56&&summary.at==="2026-12-06 09:46","totals"))
    test("production decoder retains multi-day wire counts without false dates",()=>check(summary.wireHours?.steps?.length===36&&summary.wireHours.steps[0]===65535&&summary.wireHours.steps[1]===65534&&summary.hourly.length===10&&summary.historicSamples===36,"raw history"))
    const old:DailyActivity={at:summary.at,syncedAt:Date.now()-5000,steps:1900,calories:55,distanceMeters:null,warnings:[]}
    const next:DailyActivity={...old,syncedAt:Date.now(),steps:summary.steps,calories:summary.calories,wireHours:summary.wireHours,hourly:summary.hourly,warnings:summary.warnings}
    test("legacy cache remains readable and new evidence merges without migrating date",()=>check(validDailyActivity(old)&&validDailyActivity(next)&&mergeActivityDays([old],next)[0].wireHours?.steps?.length===36,"archive"))
    test("older raw timestamp cannot overwrite a more recent observation",()=>check(mergeActivityDays([next],{...old,at:"2026-12-06 09:45",syncedAt:Date.now()+1000})[0].steps===1963,"archive ordering"))
    Script.exit({passed:tests.length,failed:failures.length,tests,failures})
    return
  }
  if(Script.queryParameters?.casio_background_selftest==="1"){
    try{const {runGbdBackgroundTests}=await import("./gbd200-background-tests");Script.exit(await runGbdBackgroundTests())}catch(e){Script.exit({fatal:String(e)})}
    return
  }
  if(Script.queryParameters?.casio_background_resume==="1"){
    try{await handoffRegisteredNative();const t=(await listGbdNativeTasks()).find(t=>t.id===nativeIntent());Script.exit({enabled:t?.enabled??null,state:t?.state??null,lastError:t?.lastError??null})}catch(e){Script.exit({error:String(e)})}
    return
  }
  if(Script.queryParameters?.casio_background_probe==="1"){
    try{const task=await registerGbdProbe();Script.exit({version:APP_VERSION,registered:true,enabled:task?.enabled??null,state:task?.state??null,taskFields:Object.keys(task??{})})}catch(e){Script.exit({version:APP_VERSION,registered:false,error:String(e)})}
    return
  }
  if(Script.queryParameters?.casio_activity_status==="1"){
    try{
      const archive=viewActivityArchive("3506"), today=localDateKey(), latest=archive.days[0]??null
      const current=archive.days.find(d=>d.at.slice(0,10)===today)??null
      const activityId=registry.getWatch("3506").peripheralId
      const syncState=activityId?Storage.get(activityCacheKey("3506",activityId)+".status",SHARED_STORAGE)??null:null
      Script.exit({version:APP_VERSION,today,days:archive.days.length,current:current?{at:current.at,steps:current.steps,calories:current.calories,syncedAt:current.syncedAt,warnings:current.warnings,hours:current.hourly?.length??0,wireHours:current.wireHours?{steps:current.wireHours.steps?.length??0,calories:current.wireHours.calories?.length??0}:null,clockEvidence:current.clockEvidence??null}:null,latestDate:latest?.at??null,archiveError:archive.error,syncState,localClock:new Date().toString(),timezoneOffsetMinutes:new Date().getTimezoneOffset(),lastConnection:readConnectionOutcome("3506"),nativeProgress:Storage.get("casio.watches.gbdNativeProgress",SHARED_STORAGE)??null,now:Date.now()})
    }catch(e){Script.exit({error:String(e)})}
    return
  }
  if(Script.queryParameters?.casio_background_status==="1"){
    try{
      const api=nativeBackgroundAPI()
      const capabilities=api?await api.getCapabilities():null
      const tasks=await listGbdNativeTasks()
      Script.exit({version:APP_VERSION,supported:!!api,capabilities,tasks:tasks.map(t=>({mode:parseProbeTaskId(t.id)?"probe":"protocol",enabled:t.enabled??null,state:t.state??null,fields:Object.keys(t),ready:t.ready??null,revision:t.revision??null,lastEventAt:t.lastEventAt??null,lastError:t.lastError??null,identityMatches:t.peripheralId==null?null:sameRegisteredId(t.peripheralId,registry.getWatch("3506").peripheralId)})),enrolled:registry.getWatch("3506").gbd200Enrolled,intent:!!nativeIntent(),handoff:Storage.get(NATIVE_HANDOFF_KEY,SHARED_STORAGE)??null,lastConnection:readConnectionOutcome("3506"),nativeProgress:Storage.get("casio.watches.gbdNativeProgress",SHARED_STORAGE)??null,requiresANCS:registry.getWatch("3506").phoneNotifications,nativeAuto:nativeAutoAllowed(),verifiedConfig:!!readVerifiedNativeConfig(),lastShutdown:Storage.get("casio.watches.lastShutdown",SHARED_STORAGE)??null})
    }catch(e){Script.exit({version:APP_VERSION,error:String(e)})}
    return
  }
  try{
    if(Script.supportsMinimization?.())Script.enableMinimize(true)
    Script.onMinimize?.(()=>{void handoffOnMinimize().catch(e=>logError("后台交接",e))})
    Script.onResume?.(details=>{void resumeClient(details).catch(e=>logError("恢复前台",e))})
  }catch(e){logError("lifecycle",e)}
  const ancsPoll=setInterval(()=>{session.refreshAncsAuthorization();reconcileAuthorizedGbdOwner()},2500)
  try{await Navigation.present({element:<App/>})}
  finally{
    clearInterval(ancsPoll)
    clientClosing=true
    ++lifecycleGeneration
    await serializeNativeTask(async()=>{
      stopAutoTimeScheduler()
      let ownerPaused=true
      const current=session.getState()
      if(current.module==="3506"&&current.connected&&session.refreshAncsAuthorization("3506")===true){
        try {
          if((await listGbdNativeTasks()).some(t=>t.enabled!==false))await pauseNativeLocked()
        }catch(e){ownerPaused=false;recordNativeHandoff("ancsOwnerPauseFailed",String(e));logError("退出时后台任务暂停未确认",e)}
      }
      const retained=await session.detachAncsOnExit("UI closed · retain ANCS")
      if(retained){
        try{Storage.set("casio.watches.lastShutdown",{released:false,retained:true,drained:retained.drained,journalRecorded:retained.journalRecorded,ownerPaused,at:Date.now()},SHARED_STORAGE)}catch(e){logError("保存退出诊断",e)}
        await releaseKeepAlive()
        recordNativeHandoff("ancsRetained",retained.drained&&retained.journalRecorded&&ownerPaused?"脚本退出；未主动取消已授权原生连接，实际通知送达仍需验证":"脚本退出；未主动取消已授权连接，但 JS 清理、恢复记录或后台任务暂停未确认")
        return
      }
      const released=await session.shutdownAndWait("UI closed")
      try{Storage.set("casio.watches.lastShutdown",{released,at:Date.now()},SHARED_STORAGE)}catch(e){logError("保存退出诊断",e)}
      await releaseKeepAlive()
      // Enabling requires the foreground; never attempt it in finally.
      // Already enabled native registrations survive index.tsx exit.
      if(!released){recordNativeHandoff("failed","退出时前台 BLE 释放未确认；原生任务状态需核验");return}
      try{
        const tasks=await listGbdNativeTasks(),id=nativeIntent()
        const watch=registry.getWatch("3506")
        const kept=!!id&&!!watch.peripheralId&&canKeepNativeTask(tasks,id,watch.peripheralId)
        recordNativeHandoff(kept?"nativeArmedAfterExit":"foregroundReleased",kept?"前台退出；原生任务仍启用，实际连接须核验":"前台退出；未确认有启用的后台任务")
      }catch(e){recordNativeHandoff("failed",String(e))}
    }).catch(e=>{recordNativeHandoff("failed",String(e));logError("退出交接失败",e)})
    Script.exit()
  }
}
run()
