import { Path } from "scripting"
import { normalizeBooxTime, sortBooksLatest } from "./cloud-sort"
import { httpStatus, isGatewayTransient, isUnauthorized, readWithCloudRecovery, recoverExactRevision } from "./cloud-recovery"

export type BooxRegion = "cn" | "us" | "eu"

export type BooxSession = {
  token: string
  uid: string
  email: string
  region: BooxRegion
}

export type SendProgress =
  | "准备文件"
  | "获取上传凭据"
  | "上传文件"
  | "生成下载地址"
  | "同步到设备"
  | "完成推送"

export type RecentSend = {
  name: string
  time: number
  ok: boolean
  detail?: string
  recoveryId?: string
}

export type BooxCloudStorageInfo = {
  totalBytes: number
  usedBytes: number | null
  freeBytes: number | null
  usageAvailable: boolean
}

export type BooxPushBook = {
  id: string
  rev: string
  name: string
  size: number
  createdAt: number
  updatedAt: number
  ext: string
  objectKey: string | null
  doc: Record<string, any>
  content: Record<string, any>
}

const REGION_HOSTS: Record<BooxRegion, string> = {
  cn: "https://send2boox.com",
  us: "https://push.boox.com",
  eu: "https://eur.boox.com",
}

const REGION_NAMES: Record<BooxRegion, string> = {
  cn: "中国服务器",
  us: "美国 / 全球服务器",
  eu: "欧洲服务器",
}

const KEY_TOKEN = "send_to_boox_token"
const KEY_UID = "send_to_boox_uid"
const KEY_EMAIL = "send_to_boox_email"
const KEY_REGION = "send_to_boox_region"
const KEY_RECENT = "send_to_boox_recent"

const MAX_FILE_BYTES = 200 * 1024 * 1024
const SHARE_EXTENSION_MAX_BYTES = 80 * 1024 * 1024
const OFFICIAL_CLOUD_TOTAL_BYTES = 10 * 1024 * 1024 * 1024

function hostFor(region: BooxRegion): string {
  return REGION_HOSTS[region]
}

export function regionName(region: BooxRegion): string {
  return REGION_NAMES[region]
}

export function loadRegion(): BooxRegion {
  const value = Storage.get<string>(KEY_REGION)
  return value === "cn" || value === "us" || value === "eu" ? value : "cn"
}

export function saveRegion(region: BooxRegion): void {
  Storage.set(KEY_REGION, region)
}

export function loadEmail(): string {
  return Storage.get<string>(KEY_EMAIL) ?? ""
}

export function saveEmail(email: string): void {
  Storage.set(KEY_EMAIL, email.trim())
}

export function loadSession(): BooxSession | null {
  const token = Keychain.get(KEY_TOKEN)
  const uid = Keychain.get(KEY_UID)
  const email = loadEmail()
  const region = loadRegion()
  if (!token || !uid || !email) return null
  return { token, uid, email, region }
}

export function saveSession(session: BooxSession): void {
  const tokenOK = Keychain.set(KEY_TOKEN, session.token, {
    accessibility: "first_unlock_this_device",
  })
  const uidOK = Keychain.set(KEY_UID, session.uid, {
    accessibility: "first_unlock_this_device",
  })
  if (!tokenOK || !uidOK) {
    throw new Error("无法把 BOOX 登录凭据写入系统 Keychain")
  }
  saveEmail(session.email)
  saveRegion(session.region)
}

export function clearSession(): void {
  Keychain.remove(KEY_TOKEN)
  Keychain.remove(KEY_UID)
}

export function loadRecentSends(): RecentSend[] {
  const value = Storage.get<RecentSend[]>(KEY_RECENT)
  return Array.isArray(value) ? value.slice(0, 10) : []
}

export function addRecentSend(item: RecentSend): void {
  const next = [item, ...loadRecentSends().filter(previous => !item.recoveryId || previous.recoveryId !== item.recoveryId)].slice(0, 10)
  Storage.set(KEY_RECENT, next)
}

function stringData(value: string): Data {
  const data = Data.fromRawString(value)
  if (!data) throw new Error("无法编码签名数据")
  return data
}

function md5Hex(data: Data): string {
  return Crypto.md5(data).toHexString().toLowerCase()
}

function hmacSHA1Base64(message: string, secret: string): string {
  return Crypto.hmacSHA1(stringData(message), stringData(secret)).toBase64String()
}

function encodeObjectKey(objectKey: string): string {
  return objectKey
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/")
}

function encodeQuery(value: string): string {
  return encodeURIComponent(value)
}

function canonicalSubresources(params: Record<string, string | null>): string {
  const keys = Object.keys(params).sort()
  if (!keys.length) return ""
  return (
    "?" +
    keys
      .map((key) => {
        const value = params[key]
        return value === null || value === "" ? key : `${key}=${value}`
      })
      .join("&")
  )
}

function canonicalOSSHeaders(headers: Record<string, string>): string {
  return Object.keys(headers)
    .filter((key) => key.toLowerCase().startsWith("x-oss-"))
    .map((key) => [key.toLowerCase(), headers[key].trim()] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => `${key}:${value}\n`)
    .join("")
}

function ossAuthorization(args: {
  method: string
  bucket: string
  objectKey: string
  contentType?: string
  date: string
  accessKeyId: string
  accessKeySecret: string
  ossHeaders: Record<string, string>
  subresources?: Record<string, string | null>
}): string {
  const resource = `/${args.bucket}/${encodeObjectKey(args.objectKey)}`
  const canonicalResource = resource + canonicalSubresources(args.subresources ?? {})
  const canonical = [
    args.method.toUpperCase(),
    "",
    args.contentType ?? "",
    args.date,
    canonicalOSSHeaders(args.ossHeaders) + canonicalResource,
  ].join("\n")
  const signature = hmacSHA1Base64(canonical, args.accessKeySecret)
  return `OSS ${args.accessKeyId}:${signature}`
}

function ossHeaders(args: {
  method: string
  bucket: string
  objectKey: string
  contentType?: string
  accessKeyId: string
  accessKeySecret: string
  securityToken: string
  subresources?: Record<string, string | null>
}): Record<string, string> {
  const date = new Date().toUTCString()
  const xHeaders = {
    "x-oss-security-token": args.securityToken,
  }
  return {
    ...(args.contentType ? { "Content-Type": args.contentType } : {}),
    Date: date,
    ...xHeaders,
    Authorization: ossAuthorization({
      method: args.method,
      bucket: args.bucket,
      objectKey: args.objectKey,
      contentType: args.contentType,
      date,
      accessKeyId: args.accessKeyId,
      accessKeySecret: args.accessKeySecret,
      ossHeaders: xHeaders,
      subresources: args.subresources,
    }),
  }
}

function ossEndpoint(bucket: BucketInfo, objectKey: string): string {
  const raw = (bucket.region || bucket.aliEndpoint || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "")
  if (!raw) throw new Error("BOOX OSS Endpoint 为空")

  const endpointHost = raw.includes(".") ? raw : `${raw}.aliyuncs.com`
  const host = endpointHost.startsWith(`${bucket.bucket}.`)
    ? endpointHost
    : `${bucket.bucket}.${endpointHost}`
  return `https://${host}/${encodeObjectKey(objectKey)}`
}

function httpResponseError(status: number, label: string, body: string): Error & { status: number } {
  const raw = body.trim()
  const detail = [502, 503, 504].includes(status)
    ? "BOOX 服务网关暂时不可用"
    : /^</.test(raw) ? "服务器返回了网页错误" : raw.slice(0, 300)
  const error = new Error(`${label}失败 (${status})${detail ? `：${detail}` : ""}`) as Error & { status: number }
  error.status = status
  return error
}

async function responseError(response: any, label: string): Promise<never> {
  let body = ""
  try {
    body = (await response.text()).trim()
  } catch {
    // Ignore response-body decoding errors.
  }
  throw httpResponseError(response.status, label, body)
}

async function booxJSON(
  region: BooxRegion,
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<any> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  }
  if (options.token) headers.Authorization = `Bearer ${options.token}`

  const response = await fetch(`${hostFor(region)}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    timeout: 30,
    debugLabel: `BOOX ${path}`,
  })
  if (!response.ok) await responseError(response, "BOOX 请求")
  try {
    return await response.json()
  } catch {
    throw new Error(`BOOX 接口 ${path} 返回了无法解析的数据`)
  }
}

export async function requestVerificationCode(
  email: string,
  region: BooxRegion,
): Promise<void> {
  const mobi = email.trim()
  if (!mobi) throw new Error("请输入 BOOX 账号邮箱或手机号")
  await booxJSON(region, "/api/1/users/sendMobileCode", {
    method: "POST",
    body: { mobi },
  })
  saveEmail(mobi)
  saveRegion(region)
}

export async function completeLogin(
  email: string,
  code: string,
  region: BooxRegion,
): Promise<BooxSession> {
  const mobi = email.trim()
  const verificationCode = code.trim()
  if (!mobi || !verificationCode) throw new Error("请输入账号和验证码")

  const auth = await booxJSON(region, "/api/1/users/signupByPhoneOrEmail", {
    method: "POST",
    body: { mobi, code: verificationCode },
  })
  const token = auth?.data?.token
  if (!token) throw new Error("BOOX 登录成功响应中没有 Token")

  const me = await booxJSON(region, "/api/1/users/me", { token })
  const uid = me?.data?.uid
  if (!uid) throw new Error("BOOX 账号资料中没有 UID")

  const session: BooxSession = { token, uid, email: mobi, region }
  saveSession(session)
  return session
}

function normalizeCapacityKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function parseCapacityValue(value: unknown, key: string): number | null {
  const normalizedKey = normalizeCapacityKey(key)
  const multiplier = normalizedKey.endsWith("gb")
    ? 1024 * 1024 * 1024
    : normalizedKey.endsWith("mb")
      ? 1024 * 1024
      : normalizedKey.endsWith("kb")
        ? 1024
        : 1

  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    if (multiplier !== 1) return value * multiplier
    // Undocumented BOOX capacity fields observed by clients are byte counts.
    // Reject tiny counters (OCR quotas, item counts, etc.) rather than mistaking them for storage bytes.
    return value >= 1024 * 1024 ? value : null
  }

  if (typeof value !== "string") return null
  const text = value.trim()
  if (!text) return null
  const match = text.match(/^([0-9]+(?:\.[0-9]+)?)\s*(b|bytes?|kb|kib|mb|mib|gb|gib|tb|tib)?$/i)
  if (!match) return null
  const number = Number(match[1])
  if (!Number.isFinite(number) || number < 0) return null
  const unit = (match[2] || "").toLowerCase()
  const units: Record<string, number> = {
    b: 1,
    byte: 1,
    bytes: 1,
    kb: 1024,
    kib: 1024,
    mb: 1024 * 1024,
    mib: 1024 * 1024,
    gb: 1024 * 1024 * 1024,
    gib: 1024 * 1024 * 1024,
    tb: 1024 * 1024 * 1024 * 1024,
    tib: 1024 * 1024 * 1024 * 1024,
  }
  if (unit) return number * (units[unit] ?? 1)
  if (multiplier !== 1) return number * multiplier
  return number >= 1024 * 1024 ? number : null
}

const TOTAL_SPACE_KEYS = new Set([
  "totalspace",
  "spacetotal",
  "storagetotal",
  "totalstorage",
  "storagecapacity",
  "cloudstoragecapacity",
  "cloudstoragetotal",
  "cloudspacetotal",
  "cloudquota",
  "storagequota",
  "spacequota",
  "maxspace",
  "maxstorage",
  "storagesizelimit",
])

const USED_SPACE_KEYS = new Set([
  "usedspace",
  "spaceused",
  "storageused",
  "usedstorage",
  "cloudstorageused",
  "cloudusedspace",
  "usagespace",
  "usespace",
  "occupiedspace",
  "occupiedstorage",
])

const FREE_SPACE_KEYS = new Set([
  "freespace",
  "spacefree",
  "availablespace",
  "spaceavailable",
  "remainingspace",
  "remainspace",
  "storageremaining",
  "storageavailable",
  "cloudstoragefree",
  "cloudfreespace",
])

function findCapacityMetric(root: unknown, keys: Set<string>): number | null {
  const seen = new Set<unknown>()
  const visit = (value: unknown, depth: number): number | null => {
    if (!value || typeof value !== "object" || depth > 5 || seen.has(value)) return null
    seen.add(value)
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const normalized = normalizeCapacityKey(key)
      if (keys.has(normalized)) {
        const parsed = parseCapacityValue(child, normalized)
        if (parsed !== null) return parsed
      }
    }
    for (const child of Object.values(value as Record<string, unknown>)) {
      const nested = visit(child, depth + 1)
      if (nested !== null) return nested
    }
    return null
  }
  return visit(root, 0)
}

export async function getCloudStorageInfo(): Promise<BooxCloudStorageInfo> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX")

  const me = await booxJSON(session.region, "/api/1/users/me", { token: session.token })
  let totalBytes = findCapacityMetric(me, TOTAL_SPACE_KEYS)
  let usedBytes = findCapacityMetric(me, USED_SPACE_KEYS)
  let freeBytes = findCapacityMetric(me, FREE_SPACE_KEYS)

  // Some BOOX clients expose /configUsers/one. It is only a best-effort secondary
  // source for account metadata, so never let it slow or break Settings.
  if (usedBytes === null || freeBytes === null) {
    try {
      const response = await fetch(`${hostFor(session.region)}/api/1/configUsers/one`, {
        method: "GET",
        headers: { Authorization: `Bearer ${session.token}` },
        timeout: 5,
        debugLabel: "BOOX optional cloud-space metadata",
      })
      if (response.ok) {
        const configUser = await response.json()
        totalBytes ??= findCapacityMetric(configUser, TOTAL_SPACE_KEYS)
        usedBytes ??= findCapacityMetric(configUser, USED_SPACE_KEYS)
        freeBytes ??= findCapacityMetric(configUser, FREE_SPACE_KEYS)
      }
    } catch {
      // users/me + official total remain sufficient for a safe fallback.
    }
  }

  totalBytes = totalBytes ?? OFFICIAL_CLOUD_TOTAL_BYTES
  if (usedBytes === null && freeBytes !== null && freeBytes <= totalBytes) {
    usedBytes = Math.max(0, totalBytes - freeBytes)
  }
  if (freeBytes === null && usedBytes !== null && usedBytes <= totalBytes) {
    freeBytes = Math.max(0, totalBytes - usedBytes)
  }

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    usageAvailable: usedBytes !== null && freeBytes !== null,
  }
}

// Same authenticated account check for Settings and every sending entry.
// This does not renew or replace the stored bearer token.
async function verifyAccount(session: BooxSession): Promise<string> {
  const me = await booxJSON(session.region, "/api/1/users/me", { token: session.token })
  if (me?.result_code !== 0 || !me?.data?.uid || String(me.data.uid) !== String(session.uid)) {
    throw new Error("BOOX 账号资料缺少匹配的 UID，无法确认当前登录状态")
  }
  return me.data.nickname || me.data.email || session.email
}
export async function verifySession(): Promise<string> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX")
  return verifyAccount(session)
}

type STSCredentials = {
  AccessKeyId: string
  AccessKeySecret: string
  SecurityToken: string
  Expiration?: string | number
  expiration?: string | number
}

type BucketInfo = {
  bucket: string
  region?: string
  aliEndpoint?: string
}
type SyncSession = {
  session_id: string
  cookie_name: string
}

function getMimeType(filePath: string, ext: string): string {
  try {
    const value = FileManager.mimeType(filePath)
    if (value) return value
  } catch {
    // Fall through to stable extension mappings.
  }
  const map: Record<string, string> = {
    epub: "application/epub+zip",
    pdf: "application/pdf",
    mobi: "application/x-mobipocket-ebook",
    azw3: "application/vnd.amazon.ebook",
    txt: "text/plain",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    cbz: "application/vnd.comicbook+zip",
    cbr: "application/vnd.comicbook-rar",
  }
  return map[ext] ?? "application/octet-stream"
}

function validateFile(filePath: string, shareExtension = false): {
  fileData: Data
  filename: string
  ext: string
  size: number
  mime: string
} {
  const normalizedPath = normalizeSharedFilePath(filePath)
  const filename = Path.basename(normalizedPath)
  const ext = Path.extname(filename).replace(/^\./, "").toLowerCase()
  if (!ext) throw new Error("文件没有扩展名，无法确定 BOOX 资源类型")

  // DocumentPicker already returns file paths. FileManager.statSync().type is useful
  // for an explicit directory rejection, but it is not authoritative across all
  // security-scoped providers. A readable Data object is the final proof that the
  // selected path is a file.
  let stat: { type?: string; size?: number } | null = null
  try {
    stat = FileManager.statSync(normalizedPath)
  } catch {
    stat = null
  }

  if (stat?.type === "directory") {
    throw new Error("请选择有效文件，而不是文件夹")
  }

  const statSize = stat?.size
  if (typeof statSize === "number" && Number.isFinite(statSize) && statSize > 0) {
    if (statSize > MAX_FILE_BYTES) throw new Error("BOOX 在线传输单文件不能超过 200 MB")
    if (shareExtension && statSize > SHARE_EXTENSION_MAX_BYTES) {
      throw new Error("该文件超过 80 MB。为避免 iOS 分享扩展被系统终止，请打开脚本本体后选择此文件发送")
    }
  }

  const fileData = Data.fromFile(normalizedPath)
  if (!fileData) {
    throw new Error("无法读取所选文件，请确认文件已下载到本机或当前云盘允许访问")
  }

  const size = fileData.size
  if (!Number.isFinite(size) || size <= 0) throw new Error("文件为空或无法读取")
  if (size > MAX_FILE_BYTES) throw new Error("BOOX 在线传输单文件不能超过 200 MB")
  if (shareExtension && size > SHARE_EXTENSION_MAX_BYTES) {
    throw new Error("该文件超过 80 MB。为避免 iOS 分享扩展被系统终止，请打开脚本本体后选择此文件发送")
  }

  return { fileData, filename, ext, size, mime: getMimeType(normalizedPath, ext) }
}

async function getUploadContext(session: BooxSession): Promise<{
  sts: STSCredentials
  bucket: BucketInfo
  sync: SyncSession
  stsReceivedAt: number
  successCode: number | null
}> {
  // Account verification must finish before acquiring syncToken. Do not
  // start these requests concurrently with users/me or cache the check.
  await verifyAccount(session)
  const stsReceivedAt = Date.now()
  const [stsResult, bucketsResult, syncResult] = await Promise.all([
    booxJSON(session.region, "/api/1/config/stss", { token: session.token }),
    booxJSON(session.region, "/api/1/config/buckets", { token: session.token }),
    booxJSON(session.region, "/api/1/users/syncToken", { token: session.token }),
  ])

  const sts = stsResult?.data as STSCredentials | undefined
  if (!sts?.AccessKeyId || !sts?.AccessKeySecret || !sts?.SecurityToken) {
    throw new Error("BOOX 未返回完整的 OSS 临时凭据")
  }

  const bucket = bucketsResult?.data?.["onyx-cloud"] as BucketInfo | undefined
  if (!bucket?.bucket || (!bucket?.region && !bucket?.aliEndpoint)) {
    throw new Error("BOOX 未返回完整的 onyx-cloud 存储桶信息")
  }

  const sync = syncResult?.data as SyncSession | undefined
  if (!sync?.session_id || !sync?.cookie_name) {
    throw new Error("BOOX 未返回 Sync Gateway 会话")
  }

  const codes = [stsResult, bucketsResult, syncResult].map(value => value?.result_code)
  // The authenticated CN account probe confirmed result_code=0 for all three APIs.
  if (!codes.every(code => code === 0)) {
    throw new Error("BOOX 上传凭据接口未返回已确认的业务成功状态")
  }
  return { sts, bucket, sync, stsReceivedAt, successCode: 0 }
}

async function putObject(args: {
  sts: STSCredentials
  bucket: BucketInfo
  objectKey: string
  mime: string
  fileData: Data
}): Promise<void> {
  const url = ossEndpoint(args.bucket, args.objectKey)
  const headers = ossHeaders({
    method: "PUT",
    bucket: args.bucket.bucket,
    objectKey: args.objectKey,
    contentType: args.mime,
    accessKeyId: args.sts.AccessKeyId,
    accessKeySecret: args.sts.AccessKeySecret,
    securityToken: args.sts.SecurityToken,
  })
  const response = await fetch(url, {
    method: "PUT",
    headers,
    body: args.fileData,
    timeout: 180,
    debugLabel: "BOOX OSS upload",
  })
  if (!response.ok) await responseError(response, "OSS 上传")
}

function signedDownloadURL(args: {
  sts: STSCredentials
  bucket: BucketInfo
  objectKey: string
  expiresAt?: number
}): string {
  const expires = Math.floor(Math.min(Date.now() + 10000 * 1000, args.expiresAt ?? Infinity) / 1000)
  if (expires * 1000 <= Date.now()) throw new Error("BOOX OSS 临时凭据已过期")
  const resource = `/${args.bucket.bucket}/${encodeObjectKey(args.objectKey)}`
  const subresources: Record<string, string | null> = {
    "response-content-disposition": "attachment",
    "security-token": args.sts.SecurityToken,
  }
  const canonicalResource = resource + canonicalSubresources(subresources)
  const canonical = ["GET", "", "", String(expires), canonicalResource].join("\n")
  const signature = hmacSHA1Base64(canonical, args.sts.AccessKeySecret)
  const base = ossEndpoint(args.bucket, args.objectKey)
  const query = [
    `OSSAccessKeyId=${encodeQuery(args.sts.AccessKeyId)}`,
    `Expires=${expires}`,
    `Signature=${encodeQuery(signature)}`,
    `response-content-disposition=${encodeQuery("attachment")}`,
    `security-token=${encodeQuery(args.sts.SecurityToken)}`,
  ].join("&")
  return `${base}?${query}`
}

async function syncGateway(args: {
  session: BooxSession
  sync: SyncSession
  filename: string
  size: number
  docId: string
  content: string
  revHash: string
  rev: string
  revisionIds?: string[]
}): Promise<void> {
  const nowContent = JSON.parse(args.content)
  const now = nowContent.updatedAt as number
  const response = await fetch(`${hostFor(args.session.region)}/neocloud/_bulk_docs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `${args.sync.cookie_name}=${args.sync.session_id}`,
    },
    body: JSON.stringify({
      docs: [
        {
          contentType: "digital_content",
          content: args.content,
          msgType: 2,
          dbId: `${args.session.uid}-MESSAGE`,
          user: args.session.uid,
          name: args.filename,
          size: args.size,
          uniqueId: args.docId,
          createdAt: nowContent.createdAt,
          updatedAt: now,
          _id: args.docId,
          _rev: args.rev,
          _revisions: { start: args.revisionIds?.length ?? 1, ids: args.revisionIds ?? [args.revHash] },
        },
      ],
      new_edits: false,
    }),
    timeout: 30,
    debugLabel: "BOOX Sync Gateway",
  })

  const bodyText = await response.text()
  if (!response.ok) throw httpResponseError(response.status, "BOOX 云端同步", bodyText)
  if (/^\s*</.test(bodyText)) {
    throw new Error("BOOX 云端同步返回了网页，写入结果未确认")
  }

  // new_edits:false can return an empty array. A missing acknowledgement
  // is accepted only after reading the exact original revision back.
  let payload: any
  try { payload = JSON.parse(bodyText) } catch { payload = null }
  const first = Array.isArray(payload) && payload.length === 1 ? payload[0] : null
  if (first?.error) throw new Error("BOOX 云端拒绝文档：" + String(first.error))
  if (first?.id === args.docId && first?.rev === args.rev && first?.ok === true) return
  const pending = { docId: args.docId, rev: args.rev }
  if (!await verifySendRevision(args.session, args.sync, pending)) {
    throw new Error("BOOX 云端写入结果未确认")
  }
}

type UploadContext = {
  sts: STSCredentials
  bucket: BucketInfo
  sync: SyncSession
  stsReceivedAt: number
  successCode: number | null
}

type PreparedFile = ReturnType<typeof validateFile>

export type BatchSendResult = {
  path: string
  name: string
  size?: number
  ok: boolean
  detail?: string
  retryable?: boolean
  recoveryId?: string
}

// The exact original revision includes a signed OSS URL. Keep the pending
// journal in the script's private Keychain, never in shared Storage or logs.
type PendingSend = {
  objectKey: string
  docId: string
  content: string
  revHash: string
  rev: string
  revisionIds?: string[]
  createdAt: number
  expiresAt: number
  attempted: boolean
  registrationUncertain: boolean
  completed?: boolean
}
const sendingKeys = new Set<string>()
class SendNeedsReview extends Error {}
function journalKey(key: string): string {
  return "send_to_boox_pending_v1_" + md5Hex(stringData(key))
}
function readPending(key: string): PendingSend | null { return readPendingId(journalKey(key)) }
function readPendingId(id: string): PendingSend | null {
  if (!/^send_to_boox_pending_v1_[a-f0-9]{32}$/.test(id)) throw new SendNeedsReview("恢复记录标识无效")
  const raw = Keychain.get(id)
  if (!raw) return null
  try {
    const p = JSON.parse(raw)
    if (typeof p.objectKey === "string" && /^[a-f0-9]{32}$/i.test(p.docId) &&
        typeof p.content === "string" && typeof p.revHash === "string" &&
        /^[a-f0-9]{32}$/.test(p.revHash) &&
        (!p.revisionIds || (Array.isArray(p.revisionIds) && p.revisionIds.length >= 1 && p.revisionIds.length <= 64 && p.revisionIds.every((id: unknown) => typeof id === "string" && /^[a-f0-9]{32}$/.test(id)) && p.revisionIds[0] === p.revHash)) &&
        p.rev === String(p.revisionIds?.length ?? 1) + "-" + p.revHash && Number.isFinite(p.createdAt) &&
        Number.isFinite(p.expiresAt) && typeof p.attempted === "boolean" &&
        typeof p.registrationUncertain === "boolean" &&
        md5Hex(stringData(p.content)) === p.revHash) return p
  } catch { /* fail closed */ }
  throw new SendNeedsReview("本地发送恢复记录无法校验，请先核对 BOOX 云盘，勿重复发送")
}
function savePending(key: string, pending: PendingSend): void {
  if (!Keychain.set(journalKey(key), JSON.stringify(pending), {
    accessibility: "first_unlock_this_device",
  })) throw new SendNeedsReview("无法保存发送恢复记录，已停止云端写入")
}
type PendingIdentity = { key: string; name: string; size: number; ext: string; content: Record<string, any> }
export type PendingHistory = RecentSend & { detail: string; recoveryId: string; canRetry: boolean; expiresAt: number }

function pendingIdentity(session: BooxSession, id: string, pending: PendingSend): PendingIdentity | null {
  try {
    const content = JSON.parse(pending.content)
    const name = content.name, size = content.size
    const ext = Array.isArray(content.formats) && content.formats.length === 1 ? content.formats[0] : ""
    if (typeof name !== "string" || !name || !Number.isSafeInteger(size) || size <= 0 ||
        typeof ext !== "string" || !/^[a-z0-9]{1,10}$/.test(ext) ||
        content._id !== pending.docId || content.guid !== pending.docId ||
        String(content.ownerId) !== String(session.uid) ||
        content.storage?.[ext]?.oss?.key !== pending.objectKey ||
        content.storage?.[ext]?.oss?.size !== size ||
        !pending.objectKey.startsWith(session.uid + "/push/") ||
        !/^[a-f0-9]{32}\.[a-z0-9]{1,10}$/.test(pending.objectKey.slice((session.uid + "/push/").length)) ||
        !pending.objectKey.endsWith("." + ext)) return null
    const key = JSON.stringify([session.region, session.uid, pending.objectKey, name, size])
    return journalKey(key) === id ? {key, name, size, ext, content} : null
  } catch { return null }
}

export function loadPendingHistory(): PendingHistory[] {
  const session = loadSession()
  if (!session) return []
  let ids: string[] = []
  try {
    // Some installed Scripting builds return fully scoped keys, not bare names.
    ids = [...new Set(Keychain.keys().map(key => key.match(/send_to_boox_pending_v1_[a-f0-9]{32}$/)?.[0]).filter((id): id is string => !!id))]
  } catch { return [] }
  const rows: PendingHistory[] = []
  for (const id of ids) {
    try {
      const pending = readPendingId(id)
      if (!pending) continue
      const identity = pendingIdentity(session, id, pending)
      if (!identity) continue
      const detail = pending.completed ? "已确认发送成功" :
        pending.registrationUncertain ? "推送登记结果未确认，请在云盘及阅读器核对" :
        Date.now() >= pending.expiresAt ? "文件已上传 · 重试时检查云端记录并更新签名" :
          "文件已上传 · 等待同步，可直接重试"
      rows.push({ name: identity.name, time: pending.createdAt, ok: !!pending.completed, detail,
        recoveryId: id, canRetry: !pending.completed && !pending.registrationUncertain, expiresAt: pending.expiresAt })
    } catch { /* corrupted or unrelated journals are never used for writes */ }
  }
  return rows.sort((a,b) => b.time-a.time)
}

function signatureDeadlines(context: UploadContext): { urlExpiry: number; recoveryExpiry: number } {
  const raw = context.sts.Expiration ?? context.sts.expiration
  const numeric = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) : NaN
  const expiry = Number.isFinite(numeric) ? (numeric < 100000000000 ? numeric * 1000 : numeric)
    : typeof raw === "string" && raw.trim() ? Date.parse(raw) : NaN
  const urlExpiry = Math.min(Date.now() + 10000 * 1000,
    Number.isFinite(expiry) ? expiry - 60000 : Infinity)
  // An unknown STS expiry is not evidence of validity. Preserve the original
  // initial URL lifetime, but limit replay to a short conservative window.
  const recoveryExpiry = Math.floor(Math.min(urlExpiry,
    Number.isFinite(expiry) ? Infinity : context.stsReceivedAt + 300000) / 1000) * 1000
  return { urlExpiry, recoveryExpiry }
}
function assertRegistration(payload: any, successCode: number | null): void {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.error || payload.success === false ||
      successCode === null || payload.result_code !== successCode) {
    throw new SendNeedsReview("BOOX 未返回可确认的推送登记成功状态")
  }
}

async function refreshSendSession(session: BooxSession, context: UploadContext): Promise<void> {
  await verifyAccount(session)
  context.sync = await getSyncSession(session)
}

// Verify the exact original revision, not the current winning revision, which
// may have changed on the reader. An unexpected response is not proof of absence.
async function verifySendRevision(session: BooxSession, sync: SyncSession, pending: Pick<PendingSend, "docId" | "rev">): Promise<boolean> {
  try {
    const doc = await syncGatewayJSON(session, sync,
      "/" + encodeURIComponent(pending.docId) + "?rev=" + encodeURIComponent(pending.rev))
    if (doc?._id === pending.docId && doc?._rev === pending.rev && !doc._deleted) return true
    throw new Error("BOOX 未返回匹配的原始文档版本，停止重试")
  } catch (error) {
    if (httpStatus(error) === 404 && (error as { missingDocument?: boolean }).missingDocument === true) return false
    throw error
  }
}

function sendSyncError(error: unknown): Error {
  if (isUnauthorized(error)) return new Error("文件已上传；BOOX 同步授权失败，请在设置中检查登录状态")
  if (isGatewayTransient(error)) {
    return new Error("文件已上传；BOOX 云端同步网关暂时不可用 (" + httpStatus(error) + ")。已保留原发送记录；请稍后重试，无需重新登录或重新下载")
  }
  return new Error("文件已上传；云端同步尚未确认：" + friendlyError(error))
}

async function completePendingSync(
  session: BooxSession, context: UploadContext, pending: PendingSend,
  filename: string, size: number, key: string,
): Promise<void> {
  const write = () => {
    if (Date.now() >= pending.expiresAt) {
      throw new SendNeedsReview("已上传文件的下载凭据可能过期，请核对 BOOX 云盘；不会使用过期签名重新写入")
    }
    return syncGateway({
      session, sync: context.sync, filename, size,
      docId: pending.docId, content: pending.content,
      revHash: pending.revHash, rev: pending.rev, revisionIds: pending.revisionIds,
    })
  }
  try {
    const previouslyAttempted = pending.attempted
    if (!previouslyAttempted) {
      pending.attempted = true
      savePending(key, pending)
    }
    await recoverExactRevision({
      previouslyAttempted,
      refresh: () => refreshSendSession(session, context),
      verify: () => verifySendRevision(session, context.sync, pending),
      write,
      wait: milliseconds => new Promise<void>(resolve => setTimeout(resolve, milliseconds)),
    })
  } catch (error) {
    if (error instanceof SendNeedsReview) throw error
    throw sendSyncError(error)
  }
}

async function sendPreparedFileWithContext(
  prepared: PreparedFile,
  session: BooxSession,
  context: UploadContext,
  options: {
    onProgress?: (progress: SendProgress) => void
  } = {},
): Promise<{ name: string; size: number }> {
  const { fileData, filename, ext, size, mime } = prepared
  const fileHash = md5Hex(fileData)
  const objectKey = `${session.uid}/push/${fileHash}.${ext}`
  const key = JSON.stringify([session.region, session.uid, objectKey, filename, size])
  if (sendingKeys.has(key)) throw new Error("此文件正在发送，请勿重复操作")
  sendingKeys.add(key)
  try {
    let pending = readPending(key)
    if (pending?.completed) {
      // If journal removal failed after a confirmed success, fail safe against duplicate writes.
      throw new SendNeedsReview("此前已确认发送成功，请在 BOOX 云盘核对")
    }
    if (pending?.registrationUncertain) {
      throw new SendNeedsReview("文件已同步，推送登记结果未确认。请在 BOOX 云盘及阅读器核对；不会重复登记或上传")
    }
    if (!pending) {
      if (signatureDeadlines(context).urlExpiry <= Date.now()) {
        throw new Error("BOOX OSS 临时凭据已过期")
      }
      options.onProgress?.("上传文件")
      await putObject({
        sts: context.sts, bucket: context.bucket, objectKey, mime, fileData,
      })
      options.onProgress?.("生成下载地址")
      const { urlExpiry, recoveryExpiry: expiresAt } = signatureDeadlines(context)
      const signedUrl = signedDownloadURL({
        sts: context.sts, bucket: context.bucket, objectKey, expiresAt: urlExpiry,
      })
      const now = Date.now()
      const docId = UUID.string().replace(/-/g, "")
      const content = JSON.stringify({
        _id: docId,
        createdAt: now,
        distributeChannel: "onyx",
        formats: [ext],
        guid: docId,
        name: filename,
        ownerId: session.uid,
        size,
        md5: "",
        storage: {
          [ext]: {
            oss: {
              displayName: filename,
              expires: 0,
              key: objectKey,
              provider: "oss",
              size,
              url: signedUrl,
            },
          },
        },
        title: filename,
        updatedAt: now,
      })
      const revHash = md5Hex(stringData(content))
      const rev = `1-${revHash}`

      pending = { objectKey, docId, content, revHash, rev, createdAt: now, expiresAt,
        attempted: false, registrationUncertain: false }
      savePending(key, pending)
    }

    if (Date.now() >= pending.expiresAt) {
      pending = await renewPendingSignature(session, context, pending, key, {name:filename,size,ext})
    }
    return await finishPendingSend(session, context, pending, key, filename, size, ext, options.onProgress)
  } finally {
    sendingKeys.delete(key)
  }
}

async function finishPendingSend(session: BooxSession, context: UploadContext, pending: PendingSend,
  key: string, filename: string, size: number, ext: string, onProgress?: (step: SendProgress) => void,
): Promise<{name:string;size:number}> {
  onProgress?.("同步到设备")
  await completePendingSync(session, context, pending, filename, size, key)
  if (Date.now() >= pending.expiresAt) {
    throw new SendNeedsReview("文件已同步，但下载凭据可能过期；请在云盘重新推送")
  }

  // saveAndPush has no verified idempotency contract. Do not blindly replay it
  // after a lost response, even though the Sync Gateway document is confirmed.
  pending.registrationUncertain = true
  savePending(key, pending)
  try {
    const receipt = await booxJSON(session.region, "/api/1/push/saveAndPush", {
      method: "POST",
      token: session.token,
      body: {
        data: {
          bucket: "onyx-cloud",
          name: filename,
          parent: null,
          resourceDisplayName: filename,
          resourceKey: pending.objectKey,
          resourceType: ext,
          title: filename,
        },
        cbMsg: { id: pending.docId, rev: pending.rev },
      },
    })
    assertRegistration(receipt, context.successCode)
  } catch (error) {
    throw new SendNeedsReview("文件已同步；推送登记结果未确认：" + friendlyError(error) +
      "。请在 BOOX 云盘及阅读器核对，勿重复发送")
  }
  // Remote success remains authoritative even if local cleanup fails.
  try {
    pending.completed = true
    savePending(key, pending)
    Keychain.remove(journalKey(key))
  } catch { /* never resend automatically */ }
  onProgress?.("完成推送")
  return { name: filename, size }
}

// Renew only on an explicit retry of this exact uploaded object. The current
// document must be the recorded revision or explicitly absent (not deleted).
// A new child revision preserves document identity and ancestry; its full body
// and history are persisted BEFORE any cloud write.
async function renewPendingSignature(session: BooxSession, context: UploadContext, pending: PendingSend,
  key: string, identity: {name:string;size:number;ext:string}
): Promise<PendingSend> {
  await refreshSendSession(session, context)
  try {
    const current = await syncGatewayJSON(session, context.sync, "/" + encodeURIComponent(pending.docId))
    const ids = pending.revisionIds ?? [pending.revHash]
    const known = ids.some((hash,index) => current?._rev === (ids.length-index)+"-"+hash)
    if (current?._id !== pending.docId || !known || current?._deleted ||
        parsePushContent(current).storage?.[identity.ext]?.oss?.key !== pending.objectKey) {
      throw new SendNeedsReview("云端记录已变化，请在云盘核对，不自动覆盖")
    }
  } catch (error) {
    if (!(httpStatus(error) === 404 && (error as { missingDocument?: boolean; missingReason?: string }).missingDocument === true &&
        (error as { missingReason?: string }).missingReason === "missing")) throw error
  }
  const response = await fetch(ossEndpoint(context.bucket, pending.objectKey), {
    method: "HEAD", headers: ossHeaders({
      method:"HEAD", bucket:context.bucket.bucket, objectKey:pending.objectKey,
      accessKeyId:context.sts.AccessKeyId, accessKeySecret:context.sts.AccessKeySecret, securityToken:context.sts.SecurityToken,
    }), timeout: 20, debugLabel: "BOOX verify uploaded object",
  })
  if (!response.ok) await responseError(response, "已上传文件核对")
  const announced = response.headers.get("content-length")
  if (announced !== null && Number(announced) !== identity.size) throw new SendNeedsReview("云端文件大小与原记录不一致，请重新选择原文件")
  const content = JSON.parse(pending.content)
  const deadlines = signatureDeadlines(context)
  if (deadlines.recoveryExpiry <= Date.now()) throw new Error("新下载凭据已过期，请稍后重试")
  const ids = pending.revisionIds ?? [pending.revHash]
  if (ids.length >= 64) throw new SendNeedsReview("恢复次数过多，请在云盘核对")
  content.storage[identity.ext].oss.url = signedDownloadURL({sts:context.sts,bucket:context.bucket,objectKey:pending.objectKey,expiresAt:deadlines.urlExpiry})
  content.updatedAt = Date.now()
  const serialized = JSON.stringify(content), revHash = md5Hex(stringData(serialized))
  const revisionIds = [revHash,...ids]
  const renewed: PendingSend = {...pending, content:serialized, revHash, revisionIds,
    rev:revisionIds.length+"-"+revHash, expiresAt:deadlines.recoveryExpiry, attempted:false}
  savePending(key, renewed)
  return renewed
}

export async function retryPendingSend(id: string, onProgress?: (step: SendProgress) => void): Promise<{name:string;size:number}> {
  const session = loadSession()
  if (!session) throw new Error("请先登录原 BOOX 账号")
  const initial = readPendingId(id)
  if (!initial) throw new SendNeedsReview("恢复记录已不存在，请在云盘核对")
  const identity = pendingIdentity(session,id,initial)
  if (!identity) throw new SendNeedsReview("该记录不属于当前账号或地区")
  const {key,name,size,ext}=identity
  if (sendingKeys.has(key)) throw new Error("此文件正在发送，请勿重复操作")
  sendingKeys.add(key)
  try {
    let pending = readPendingId(id)
    if (!pending || pending.completed || pending.registrationUncertain || !pendingIdentity(session,id,pending)) {
      throw new SendNeedsReview("恢复记录已变化或登记结果未确认，请核对云盘")
    }
    onProgress?.("获取上传凭据")
    const context = await getUploadContext(session)
    if (Date.now() >= pending.expiresAt) {
      onProgress?.("生成下载地址")
      try { pending = await renewPendingSignature(session,context,pending,key,identity) }
      catch (error) { if (isGatewayTransient(error)) throw sendSyncError(error); throw error }
    }
    return await finishPendingSend(session,context,pending,key,name,size,ext,onProgress)
  } finally { sendingKeys.delete(key) }
}

export async function sendFileToBoox(
  filePath: string,
  options: {
    shareExtension?: boolean
    onProgress?: (progress: SendProgress) => void
  } = {},
): Promise<{ name: string; size: number }> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX。请先打开“发送到 BOOX”脚本完成登录")

  options.onProgress?.("准备文件")
  const prepared = validateFile(filePath, options.shareExtension ?? false)
  options.onProgress?.("获取上传凭据")
  const context = await getUploadContext(session)
  return sendPreparedFileWithContext(prepared, session, context, options)
}

export async function sendFilesToBoox(
  filePaths: string[],
  options: {
    shareExtension?: boolean
    onProgress?: (event: {
      index: number
      total: number
      path: string
      name: string
      step: SendProgress
    }) => void
  } = {},
): Promise<BatchSendResult[]> {
  if (!filePaths.length) return []

  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX。请先打开“发送到 BOOX”脚本完成登录")

  const normalized = filePaths.map(normalizeSharedFilePath)
  const names = normalized.map((path) => Path.basename(path) || "未知文件")
  const results = new Array<BatchSendResult>(normalized.length)
  let firstPrepared: PreparedFile | null = null
  let firstPreparedIndex = -1

  // 先找到第一个可读文件。这样如果用户选到的全是无效文件，
  // 不会为了报错而先请求 BOOX 的 STS/bucket/syncToken。
  for (let i = 0; i < normalized.length; i++) {
    const path = normalized[i]
    const name = names[i]
    options.onProgress?.({ index: i, total: normalized.length, path, name, step: "准备文件" })
    try {
      firstPrepared = validateFile(path, options.shareExtension ?? false)
      firstPreparedIndex = i
      break
    } catch (error) {
      results[i] = {
        path,
        name,
        ok: false,
        detail: friendlyError(error),
      }
    }
  }

  if (!firstPrepared || firstPreparedIndex < 0) return results

  options.onProgress?.({
    index: firstPreparedIndex,
    total: normalized.length,
    path: normalized[firstPreparedIndex],
    name: firstPrepared.filename,
    step: "获取上传凭据",
  })

  // STS、bucket 与 Sync Gateway 会话对同一批次复用。
  // 这避免多文件时每个文件都重复执行三次 BOOX 凭据请求。
  const context = await getUploadContext(session)

  for (let i = firstPreparedIndex; i < normalized.length; i++) {
    const path = normalized[i]
    const fallbackName = names[i]
    let recoveryId: string | undefined
    try {
      let prepared: PreparedFile
      if (i === firstPreparedIndex) {
        prepared = firstPrepared
      } else {
        options.onProgress?.({
          index: i,
          total: normalized.length,
          path,
          name: fallbackName,
          step: "准备文件",
        })
        prepared = validateFile(path, options.shareExtension ?? false)
      }

      recoveryId = journalKey(JSON.stringify([session.region,session.uid,session.uid + "/push/" + md5Hex(prepared.fileData) + "." + prepared.ext,prepared.filename,prepared.size]))
      const result = await sendPreparedFileWithContext(prepared, session, context, {
        onProgress: (step) =>
          options.onProgress?.({
            index: i,
            total: normalized.length,
            path,
            name: prepared.filename,
            step,
          }),
      })
      results[i] = {
        path,
        name: result.name,
        size: result.size,
        ok: true,
        recoveryId,
      }
    } catch (error) {
      results[i] = {
        path,
        name: fallbackName,
        ok: false,
        detail: friendlyError(error),
        retryable: !(error instanceof SendNeedsReview),
        recoveryId,
      }
    }
  }

  return results
}

export function normalizeSharedFilePath(value: string): string {
  if (!/^file:\/\//i.test(value)) return value
  let raw = value.replace(/^file:\/\/(?:localhost)?/i, "")
  if (!raw.startsWith("/")) raw = `/${raw}`
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function friendlyError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

async function getSyncSession(session: BooxSession): Promise<SyncSession> {
  const result = await booxJSON(session.region, "/api/1/users/syncToken", {
    token: session.token,
  })
  const sync = result?.data as SyncSession | undefined
  if (result?.result_code !== 0 || !sync?.session_id || !sync?.cookie_name) {
    throw new Error("BOOX 未返回有效的 Sync Gateway 会话")
  }
  return sync
}

async function syncGatewayJSON(
  session: BooxSession,
  sync: SyncSession,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<any> {
  const response = await fetch(`${hostFor(session.region)}/neocloud${path}`, {
    method: options.method ?? "GET",
    headers: {
      Accept: "application/json",
      Cookie: `${sync.cookie_name}=${sync.session_id}`,
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    timeout: 30,
    debugLabel: "BOOX Sync Gateway",
  })

  const text = await response.text()
  if (!response.ok) {
    const error = httpResponseError(response.status, "BOOX 云端请求", text) as Error & { missingDocument?: boolean; missingReason?: string }
    if (response.status === 404) {
      try {
        const payload = JSON.parse(text)
        error.missingDocument = payload?.error === "not_found" &&
          (payload?.reason === "missing" || payload?.reason === "missing_rev")
        error.missingReason = error.missingDocument ? payload.reason : undefined
      } catch { /* HTML 404 is not evidence that the document is absent */ }
    }
    throw error
  }
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error("BOOX Sync Gateway 返回了无法解析的数据")
  }
}

function parsePushContent(doc: Record<string, any>): Record<string, any> {
  if (!doc || typeof doc !== "object") return {}
  if (doc.content && typeof doc.content === "object") return doc.content
  if (typeof doc.content !== "string") return {}
  try {
    const value = JSON.parse(doc.content)
    return value && typeof value === "object" ? value : {}
  } catch {
    return {}
  }
}

function pushBookFromDoc(doc: Record<string, any>): BooxPushBook | null {
  if (!doc?._id || !doc?._rev || doc?.contentType !== "digital_content") return null
  const content = parsePushContent(doc)
  const name = String(content.name || content.title || doc.name || "").trim()
  if (!name) return null

  const format = Array.isArray(content.formats) ? content.formats[0] : null
  const ext = String(format || Path.extname(name).replace(/^\./, "")).toLowerCase()
  const storage = ext ? content?.storage?.[ext]?.oss : null
  const sizeValue = Number(content.size ?? doc.size ?? storage?.size ?? 0)
  const createdValue = normalizeBooxTime(content.createdAt ?? doc.createdAt ?? 0)
  const updatedValue = normalizeBooxTime(content.updatedAt ?? doc.updatedAt ?? createdValue ?? 0)

  return {
    id: String(doc._id),
    rev: String(doc._rev),
    name,
    size: Number.isFinite(sizeValue) && sizeValue >= 0 ? sizeValue : 0,
    createdAt: Number.isFinite(createdValue) && createdValue > 0 ? createdValue : 0,
    updatedAt: Number.isFinite(updatedValue) && updatedValue > 0 ? updatedValue : 0,
    ext,
    objectKey: typeof storage?.key === "string" && storage.key ? storage.key : null,
    doc,
    content,
  }
}

/** One page of the versioned Sync Gateway changes feed; all writes retain _rev metadata. */
/** A single complete _changes read, preserving the proven 0.1.13 ordering
 * contract: collect, sort, then publish once. 504 recovery is unchanged.
 */
export async function listPushBooks(onRecovery?: () => void): Promise<BooxPushBook[]> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX")
  const channel = encodeURIComponent(session.uid + "-MESSAGE")
  const path = "/_changes?filter=sync_gateway/bychannel&channels=" + channel +
    "&include_docs=true&active_only=true&limit=10000&style=main_only"

  return readWithCloudRecovery(
    async () => {
      const sync = await getSyncSession(session)
      const payload = await syncGatewayJSON(session, sync, path)
      if (!Array.isArray(payload?.results)) {
        throw new Error("BOOX 未返回有效的云盘变更列表")
      }
      const byId = new Map<string, BooxPushBook>()
      for (const row of payload.results) {
        if (!row?.doc || row.deleted || row.removed) continue
        const book = pushBookFromDoc(row.doc)
        if (book) byId.set(book.id, book)
      }
      return sortBooksLatest([...byId.values()])
    },
    async () => {
      const me = await booxJSON(session.region, "/api/1/users/me", { token: session.token })
      if (!me?.data?.uid || String(me.data.uid) !== String(session.uid)) {
        throw new Error("BOOX 账号资料不匹配，无法确认登录状态")
      }
    },
    onRecovery,
  )
}

export async function deletePushBook(item: BooxPushBook): Promise<void> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX")
  if (!item.id || !item.rev) throw new Error("该云端记录缺少文档版本，无法删除")

  const sync = await getSyncSession(session)
  await syncGatewayJSON(
    session,
    sync,
    `/${encodeURIComponent(item.id)}?rev=${encodeURIComponent(item.rev)}`,
    { method: "DELETE" },
  )
  await booxJSON(session.region, "/api/1/push/message/batchDelete", {
    method: "POST",
    token: session.token,
    body: { ids: [item.id] },
  })
}

async function bumpPushDocument(
  session: BooxSession,
  sync: SyncSession,
  item: BooxPushBook,
  content: Record<string, any>,
): Promise<{ rev: string; doc: Record<string, any>; content: Record<string, any> }> {
  const now = Date.now()
  const nextContent = { ...content, updatedAt: now }
  const nextDoc: Record<string, any> = {
    ...item.doc,
    _id: item.id,
    _rev: item.rev,
    content: JSON.stringify(nextContent),
    check: false,
    updatedAt: now,
  }
  delete nextDoc._revisions

  const result = await syncGatewayJSON(session, sync, "/_bulk_docs", {
    method: "POST",
    body: { docs: [nextDoc] },
  })
  const first = Array.isArray(result) ? result[0] : null
  if (first?.error) {
    throw new Error(`BOOX 拒绝重新推送：${first.reason || first.error}`)
  }
  const rev = String(first?.rev || "")
  if (!rev) throw new Error("BOOX 重新推送后没有返回新的文档版本")
  nextDoc._rev = rev
  return { rev, doc: nextDoc, content: nextContent }
}

export async function repushPushBook(item: BooxPushBook): Promise<BooxPushBook> {
  const session = loadSession()
  if (!session) throw new Error("尚未登录 BOOX")
  if (!item.objectKey) throw new Error("该电子书没有 OSS 文件地址，无法重新推送")
  if (!item.ext) throw new Error("该电子书缺少文件类型，无法重新推送")

  const context = await getUploadContext(session)
  const content = JSON.parse(JSON.stringify(item.content || {})) as Record<string, any>
  const storage = content?.storage?.[item.ext]?.oss
  if (!storage || typeof storage !== "object") {
    throw new Error("该电子书的云端存储信息不完整，无法重新推送")
  }

  storage.url = signedDownloadURL({
    sts: context.sts,
    bucket: context.bucket,
    objectKey: item.objectKey,
  })
  storage.expires = 0

  const bumped = await bumpPushDocument(session, context.sync, item, content)

  // 实际送达由 Sync Gateway 新 revision 触发。saveAndPush 只是服务端登记，
  // 当前网页流程中即使它失败，也不应把已经完成的重新推送判为失败。
  try {
    await booxJSON(session.region, "/api/1/push/saveAndPush", {
      method: "POST",
      token: session.token,
      body: {
        data: {
          bucket: "onyx-cloud",
          name: item.name,
          parent: null,
          resourceDisplayName: item.name,
          resourceKey: item.objectKey,
          resourceType: item.ext,
          title: item.name,
        },
        cbMsg: { id: item.id, rev: bumped.rev },
      },
    })
  } catch {
    // Delivery already happened by revision bump; keep this best-effort.
  }

  return {
    ...item,
    rev: bumped.rev,
    updatedAt: Number(bumped.content.updatedAt) || Date.now(),
    doc: bumped.doc,
    content: bumped.content,
  }
}

