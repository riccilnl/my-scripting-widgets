import type { MailAccount, MailMessage, Provider } from "./models"
import { providerName, compactMailMessage } from "./models"
import { extractVerificationCode } from "./verification"
import { GMAIL_OAUTH_RELAY } from "./gmail-config"

const ACCOUNTS_KEY = "cloud_mail_manager.accounts.v1"
const SECRET_PREFIX = "cloud_mail_manager.secret."
const MESSAGE_SNAPSHOT_KEY = "cloud_mail_manager.messages.v4"
const GMAIL_PAGINATION_KEY = "cloud_mail_manager.gmail_pagination.v1"
const SNAPSHOT_LIMIT = 240
const MESSAGE_CONTENT_DIRECTORY = "cloud-mail-manager-message-content-v2"
const ICLOUD_BACKUP_DIRECTORY = "CloudMailManager"
const ICLOUD_ACCOUNTS_FILE = "accounts.v1.json"

export type ICloudAccountBackupStatus = {
  available: boolean
  backupExists: boolean
  accountCount: number
  updatedAt?: string
}

type ICloudAccountBackup = {
  version: 1
  updatedAt: string
  accounts: MailAccount[]
}

function iCloudAccountsPath() {
  return `${FileManager.iCloudDocumentsDirectory}/${ICLOUD_BACKUP_DIRECTORY}/${ICLOUD_ACCOUNTS_FILE}`
}

function validBackup(value: unknown): value is ICloudAccountBackup {
  if (!value || typeof value !== "object") return false
  const backup = value as ICloudAccountBackup
  return backup.version === 1 && typeof backup.updatedAt === "string" && Array.isArray(backup.accounts) && backup.accounts.length <= 100 && backup.accounts.every(validBackupAccount)
}
function validBackupAccount(value: unknown): value is MailAccount {
  if (!value || typeof value !== "object") return false
  const a = value as MailAccount
  if (typeof a.id !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(a.id) || !["cloudmail", "gmail", "microsoft", "qq", "netease163", "netease126", "yeah"].includes(a.provider) || !a.id.startsWith(a.provider + "-")) return false
  if (typeof a.name !== "string" || a.name.length > 200 || typeof a.address !== "string" || a.address.length > 320 || typeof a.enabled !== "boolean") return false
  if (a.provider === "cloudmail") {
    try {
      const u = new URL(a.baseUrl ?? "")
      if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return false
    } catch { return false }
    if (a.loginAddress !== undefined && (typeof a.loginAddress !== "string" || !a.loginAddress.includes("@") || a.loginAddress.length > 320)) return false
    if (a.remoteAccountId !== undefined && (!Number.isSafeInteger(a.remoteAccountId) || a.remoteAccountId <= 0)) return false
  }
  return true
}
function backupAccount(a: MailAccount): MailAccount {
  return { id: a.id, provider: a.provider, name: a.name, address: a.address, enabled: a.enabled, ...(a.provider === "cloudmail" ? { baseUrl: a.baseUrl, loginAddress: a.loginAddress, inboxPath: "/api/email/list", remoteAccountId: a.remoteAccountId, allReceive: a.allReceive === 1 ? 1 : 0 } : {}) }
}

async function readICloudBackup(): Promise<ICloudAccountBackup | null> {
  if (!FileManager.isiCloudEnabled) return null
  const path = iCloudAccountsPath()
  if (!await FileManager.exists(path)) return null
  if (FileManager.isFileStoredIniCloud(path) && !FileManager.isiCloudFileDownloaded(path)) {
    const downloaded = await FileManager.downloadFileFromiCloud(path)
    if (!downloaded) throw new Error("iCloud 账号备份下载失败")
  }
  const value = JSON.parse(await FileManager.readAsString(path)) as unknown
  if (!validBackup(value)) throw new Error("iCloud 账号备份格式无效")
  return value
}

export async function getICloudAccountBackupStatus(): Promise<ICloudAccountBackupStatus> {
  if (!FileManager.isiCloudEnabled) return { available: false, backupExists: false, accountCount: 0 }
  const backup = await readICloudBackup()
  return {
    available: true,
    backupExists: Boolean(backup),
    accountCount: backup?.accounts.length ?? 0,
    updatedAt: backup?.updatedAt,
  }
}

export async function syncAccountsToICloud(accounts = loadAccounts()): Promise<ICloudAccountBackupStatus> {
  if (!FileManager.isiCloudEnabled) throw new Error("iCloud Drive 未启用或未授权 Scripting 使用")
  const directory = `${FileManager.iCloudDocumentsDirectory}/${ICLOUD_BACKUP_DIRECTORY}`
  await FileManager.createDirectory(directory, true)
  const backup: ICloudAccountBackup = {
    version: 1,
    updatedAt: new Date().toISOString(),
    accounts: accounts.filter(validBackupAccount).map(backupAccount),
  }
  await FileManager.writeAsString(iCloudAccountsPath(), JSON.stringify(backup))
  return { available: true, backupExists: true, accountCount: backup.accounts.length, updatedAt: backup.updatedAt }
}

export async function restoreAccountsFromICloud(onlyWhenLocalEmpty = false): Promise<MailAccount[]> {
  const local = loadAccounts()
  if (onlyWhenLocalEmpty && local.length) return local
  const backup = await readICloudBackup()
  const current = loadAccounts()
  if (!backup?.accounts.length || (onlyWhenLocalEmpty && current.length)) return current
  const merged = [...current]
  for (const a of backup.accounts) {
    const sameId = merged.some(item => item.id === a.id)
    const sameMailbox = merged.some(item => item.provider === a.provider && item.address.trim().toLowerCase() === a.address.trim().toLowerCase() && (item.baseUrl || "") === (a.baseUrl || ""))
    if (!sameId && !sameMailbox) merged.push(backupAccount(a))
  }
  saveAccounts(merged)
  const confirmed = loadAccounts()
  if (merged.some(item => !confirmed.some(saved => saved.id === item.id))) throw new Error("iCloud 账号配置恢复未能保存")
  return confirmed
}

export function loadAccounts(): MailAccount[] {
  try {
    const value = Storage.get(ACCOUNTS_KEY)
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

export function saveAccounts(accounts: MailAccount[]) {
  if (Storage.set(ACCOUNTS_KEY, accounts) === false) throw new Error("账号配置保存失败")
}

// Credentials are bound to the service and provider they were issued for.
// Legacy unbound secrets are never forwarded to a new deployment.
const BOUND_SECRET_PREFIX = "cloud_mail_manager.bound_secret.v1."
function secretScope(accountId: string, account?: MailAccount) {
  const target = account ?? loadAccounts().find(item => item.id === accountId)
  const provider = target?.provider ?? accountId.split("-")[0]
  if (provider === "cloudmail") {
    try {
      const url = new URL(target?.baseUrl ?? "")
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return ""
      return JSON.stringify([provider, url.href.replace(/\/+$/, ""), (target?.loginAddress ?? target?.address ?? "").trim().toLowerCase()])
    } catch { return "" }
  }
  if (!["gmail", "microsoft", "qq", "netease163", "netease126", "yeah"].includes(provider) || !GMAIL_OAUTH_RELAY.origin) return ""
  return JSON.stringify([provider, GMAIL_OAUTH_RELAY.origin, (target?.address ?? "").trim().toLowerCase()])
}
export function saveSecret(accountId: string, secret: string, account?: MailAccount) {
  if (!secret.trim()) {
    Keychain.remove(BOUND_SECRET_PREFIX + accountId)
    Keychain.remove(SECRET_PREFIX + accountId)
    return
  }
  const scope = secretScope(accountId, account)
  if (!scope) throw new Error("凭据所属服务未配置，拒绝保存")
  if (!Keychain.set(BOUND_SECRET_PREFIX + accountId, JSON.stringify({ scope, secret: secret.trim() }), { accessibility: "first_unlock_this_device" })) throw new Error("邮箱凭据保存失败")
  Keychain.remove(SECRET_PREFIX + accountId)
}

export function loadSecret(accountId: string, account?: MailAccount) {
  try {
    const scope = secretScope(accountId, account)
    if (!scope) return ""
    const saved = JSON.parse(Keychain.get(BOUND_SECRET_PREFIX + accountId) || "{}")
    return saved.scope === scope && typeof saved.secret === "string" ? saved.secret : ""
  } catch { return "" }
}

// Local cache is scoped to the configured account identity, bounded and expires.
const CACHE_INDEX_KEY = "cloud_mail_manager.content_index.v2"
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const CACHE_MAX_FILES = 200
const CACHE_MAX_BYTES = 20 * 1024 * 1024
const CACHE_MAX_ITEM = 2 * 1024 * 1024
type CacheEntry = { accountId: string; savedAt: number; size: number }
function messageContentDirectory() {
  return `${FileManager.appGroupDocumentsDirectory}/${MESSAGE_CONTENT_DIRECTORY}`
}
function cacheScope(accountId: string, account = loadAccounts().find(item => item.id === accountId)) {
  if (!account || !loadSecret(accountId, account)) return ""
  const scope = secretScope(accountId, account)
  return scope ? JSON.stringify([scope, account.id, account.address.trim().toLowerCase(), ...(account.provider === "cloudmail" ? [account.remoteAccountId ?? null, account.allReceive ?? 0] : [])]) : ""
}
function cacheScopes() {
  return new Map(loadAccounts().map(account => [account.id, cacheScope(account.id, account)]))
}
const contentKeyCache = new Map<string, string>()
function messageContentKey(accountId: string, messageId: string, scope = cacheScope(accountId)) {
  if (!scope) return ""
  const identity = JSON.stringify([scope, messageId])
  const cached = contentKeyCache.get(identity)
  if (cached) return cached
  const data = Data.fromString(identity)
  const key = data ? Crypto.sha256(data).toBase64String().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "") : ""
  if (key) {
    contentKeyCache.set(identity, key)
    if (contentKeyCache.size > 1200) contentKeyCache.delete(contentKeyCache.keys().next().value!)
  }
  return key
}
function messageContentPath(key: string) {
  return `${messageContentDirectory()}/${key}.json`
}
function cacheIndex(): Record<string, CacheEntry> {
  try {
    const raw = Storage.get(CACHE_INDEX_KEY)
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
    const index: Record<string, CacheEntry> = {}
    for (const [key, value] of Object.entries(raw)) {
      const entry = value as CacheEntry
      if (/^[A-Za-z0-9_-]{43}$/.test(key) && typeof entry?.accountId === "string" && Number.isFinite(entry.savedAt) && Number.isFinite(entry.size) && entry.size > 0) index[key] = entry
    }
    return index
  } catch { return {} }
}
function removeCacheFile(index: Record<string, CacheEntry>, key: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return
  try {
    const path = messageContentPath(key)
    if (FileManager.existsSync(path)) FileManager.removeSync(path)
    delete index[key]
  } catch { /* retry on next cleanup */ }
}
function pruneCache(index = cacheIndex(), accountId?: string, requireIndexWrite = false) {
  const now = Date.now()
  for (const [key, entry] of Object.entries(index)) {
    if (entry.accountId === accountId || entry.savedAt > now || now - entry.savedAt >= CACHE_TTL_MS || !FileManager.existsSync(messageContentPath(key))) removeCacheFile(index, key)
  }
  const entries = Object.entries(index).sort((a, b) => b[1].savedAt - a[1].savedAt)
  let bytes = 0
  entries.forEach(([key, entry], i) => {
    bytes += entry.size
    if (i >= CACHE_MAX_FILES || bytes > CACHE_MAX_BYTES) removeCacheFile(index, key)
  })
  const persisted = Storage.set(CACHE_INDEX_KEY, index)
  if (requireIndexWrite && !persisted) throw new Error("正文缓存索引保存失败")
  return index
}
let legacyCacheCleaned = false
function cleanupLegacyCache() {
  // Only the old namespace of this script; never touch mailbox contents on a server.
  if (legacyCacheCleaned) return
  try { Storage.remove("cloud_mail_manager.messages.v3") } catch {}
  try {
    const legacy = `${FileManager.appGroupDocumentsDirectory}/cloud-mail-manager-message-content-v1`
    if (FileManager.existsSync(legacy)) FileManager.removeSync(legacy)
    legacyCacheCleaned = !FileManager.existsSync(legacy)
  } catch { /* retry on next load; runtime may refuse nonempty directory */ }
}
type InboxCheckpoint = { scope: string; historyId: string }
type SnapshotHistory = Record<string, InboxCheckpoint>
function readSnapshot(): { messages: unknown[]; history: SnapshotHistory } {
  const value = Storage.get(MESSAGE_SNAPSHOT_KEY)
  if (Array.isArray(value)) return { messages: value, history: {} }
  if (!value || typeof value !== "object") return { messages: [], history: {} }
  const envelope = value as { messages?: unknown; history?: unknown }
  const history: SnapshotHistory = {}
  if (envelope.history && typeof envelope.history === "object" && !Array.isArray(envelope.history)) {
    for (const [id, raw] of Object.entries(envelope.history)) {
      if (!raw || typeof raw !== "object") continue
      const item = raw as Partial<InboxCheckpoint>
      if (typeof item.scope === "string" && typeof item.historyId === "string" && /^\d+$/.test(item.historyId)) history[id] = { scope: item.scope, historyId: item.historyId }
    }
  }
  return { messages: Array.isArray(envelope.messages) ? envelope.messages : [], history }
}

export function loadGmailInboxHistoryId(accountId: string): string | undefined {
  try {
    const entry = readSnapshot().history[accountId]
    return entry && entry.scope === cacheScope(accountId) ? entry.historyId : undefined
  } catch { return undefined }
}

let cachePrunedOnLoad = false
export function loadMessageSnapshot(): MailMessage[] {
  try {
    cleanupLegacyCache()
    const index = cachePrunedOnLoad ? cacheIndex() : pruneCache()
    cachePrunedOnLoad = true
    const value = readSnapshot().messages
    const result: MailMessage[] = []
    const scopes = cacheScopes()
    for (const raw of value) {
      if (!raw || typeof raw !== "object") continue
      const message = raw as MailMessage & { cacheScope?: string }
      if (!message.accountId || !message.id || message.isPlaceholder || !message.cacheScope || message.cacheScope !== scopes.get(message.accountId)) continue
      const key = messageContentKey(message.accountId, message.id, message.cacheScope)
      const entry = index[key]
      const { cacheScope: _scope, ...snapshot } = message
      result.push({ ...snapshot, contentCached: Boolean(entry), bodyIsPreview: true, verificationCode: extractVerificationCode(snapshot.subject, snapshot.body) })
    }
    return result
  } catch { return [] }
}
export function isMessageContentFull(message?: MailMessage | null): boolean {
  if (!message || message.isPlaceholder || message.bodyIsPreview) return false
  if (typeof message.html === "string" && message.html.trim().length > 0) return true
  return typeof message.body === "string" && message.body.trim().length > 0 && !message.body.includes("正在加载邮件完整内容")
}
export function loadMessageContent(message: MailMessage): MailMessage {
  if (!message || isMessageContentFull(message)) return message
  try {
    const key = messageContentKey(message.accountId, message.id)
    const entry = cacheIndex()[key]
    if (!entry || Date.now() - entry.savedAt >= CACHE_TTL_MS || entry.savedAt > Date.now()) return { ...message, contentCached: false }
    const raw = FileManager.readAsStringSync(messageContentPath(key))
    const value = JSON.parse(raw) as Partial<MailMessage>
    const body = value.body ?? message.body
    const html = value.html ?? message.html
    const attachments = value.attachments ?? message.attachments
    const verificationCode = extractVerificationCode(message.subject, body)
    return { ...message, body, html, attachments, contentCached: true, bodyIsPreview: false, verificationCode, isPlaceholder: false }
  } catch { return { ...message, contentCached: false } }
}
export function saveMessageContents(messages: MailMessage[]): Set<string> {
  const saved = new Set<string>()
  const full = messages.filter(isMessageContentFull)
  if (!full.length) return saved
  try {
    const scopes = cacheScopes()
    const index = cacheIndex()
    const written = new Map<string, string>()
    FileManager.createDirectorySync(messageContentDirectory(), true)
    for (const message of full) {
      const scope = scopes.get(message.accountId)
      if (!scope) continue
      const key = messageContentKey(message.accountId, message.id, scope)
      if (!key) continue
      const raw = JSON.stringify({ body: message.body, html: message.html, attachments: message.attachments })
      const size = raw.length * 3
      if (size > CACHE_MAX_ITEM) continue
      try {
        FileManager.writeAsStringSync(messageContentPath(key), raw)
        index[key] = { accountId: message.accountId, savedAt: Date.now(), size }
        written.set(key, JSON.stringify([message.accountId, message.id]))
      } catch { /* Keep the previous cache index on failed write. */ }
    }
    pruneCache(index, undefined, true)
    for (const [key, identity] of written) if (index[key]) saved.add(identity)
  } catch {}
  return saved
}

export function saveMessageContent(message: MailMessage) {
  return saveMessageContents([message]).has(JSON.stringify([message.accountId, message.id]))
}

export function removeAccountMessageSnapshot(accountId: string) {
  try { pruneCache(cacheIndex(), accountId) } catch {}
  saveMessageSnapshot(loadMessageSnapshot().filter(message => message.accountId !== accountId), { [accountId]: null })
  try {
    const pagination = Storage.get(GMAIL_PAGINATION_KEY)
    if (pagination && typeof pagination === "object" && !Array.isArray(pagination)) {
      const entries = { ...pagination } as Record<string, unknown>
      delete entries[accountId]
      Storage.set(GMAIL_PAGINATION_KEY, entries)
    }
  } catch {}
}

export function saveMessageSnapshot(messages: MailMessage[], historyUpdates: Record<string, string | null> = {}) {
  try {
    // Content writes/load perform cleanup; avoid a second full filesystem scan on each list snapshot.
    const index = cacheIndex()
    const scopes = cacheScopes()
    const snapshot = messages.filter(message => !message.isPlaceholder && scopes.get(message.accountId)).slice(0, SNAPSHOT_LIMIT).map(message => {
      const scope = scopes.get(message.accountId)!
      const key = messageContentKey(message.accountId, message.id, scope)
      const contentCached = Boolean(index[key])
      return {
        ...compactMailMessage(message, contentCached),
        cacheScope: scope,
        verificationCode: undefined,
      }
    })
    const history: SnapshotHistory = {}
    for (const [id, entry] of Object.entries(readSnapshot().history)) {
      if (entry.scope === scopes.get(id)) history[id] = entry
    }
    for (const [id, historyId] of Object.entries(historyUpdates)) {
      const scope = scopes.get(id)
      if (scope && historyId && /^\d+$/.test(historyId)) history[id] = { scope, historyId }
      else delete history[id]
    }
    // Store the cursor and the associated snapshot in the same write. A crash can replay history, never skip it.
    if (!Storage.set(MESSAGE_SNAPSHOT_KEY, { messages: snapshot, history })) {
      console.warn("邮件快照保存失败")
      return false
    }
    return true
  } catch { console.warn("邮件快照保存失败"); return false }
}

export function removeAccount(account: MailAccount) {
  removeAccountMessageSnapshot(account.id)
  saveAccounts(loadAccounts().filter(item => item.id !== account.id))
  saveSecret(account.id, "")
}

export function makeAccount(provider: Provider): MailAccount {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return {
    id: `${provider}-${suffix}`,
    provider,
    name: providerName(provider),
    address: "",
    baseUrl: "",
    inboxPath: "/api/email/list",
    allReceive: 0,
    enabled: true,
  }
}
