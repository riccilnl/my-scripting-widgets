import type { MailAccount, MailMessage } from "./models"
import { GMAIL_OAUTH_RELAY } from "./gmail-config"
import { loadSecret } from "./store"

declare function fetch(url: string, init?: any): Promise<any>

const CONFIGURED_KEY = "cloud_mail_manager.background_push_configured.v2"
const PUSH_KEYCHAIN_KEY = "cloud_mail_manager.remote_push_subscription_key.v1"
const ADMIN_TOKEN_KEYCHAIN_KEY = "cloud_mail_manager.bound_push_admin_token.v1"

export type NotificationPolicy = { mode: "all" | "important" | "custom" | "off"; categories: string[] }
export type BackgroundPushStatus = {
  notificationPolicyVersion?: number
  configMutationVersion?: number
  configRevision?: string
  enabled: boolean
  accountCount: number
  accounts?: Array<{ id: string; provider: string; address?: string; active: boolean; notificationPolicy?: NotificationPolicy; lastCheckedAt?: string; nextCheckAt?: string; lastError?: string }>
}

function origin() {
  const value = GMAIL_OAUTH_RELAY.origin.trim().replace(/\/+$/, "")
  if (!/^https:\/\//i.test(value)) throw new Error("后台推送服务尚未配置")
  return value
}

function refreshToken(account: MailAccount) {
  try {
    const saved = JSON.parse(loadSecret(account.id, account))
    const value = saved?.credential?.oauthRefreshToken
    return typeof value === "string" ? value : ""
  } catch { return "" }
}

function newestId(account: MailAccount, messages: MailMessage[]) {
  return messages.find(message => message.accountId === account.id)?.id ?? ""
}

function supportedAccounts(accounts: MailAccount[], messages: MailMessage[]) {
  return accounts
    .filter(account => account.enabled && (account.provider === "gmail" || account.provider === "microsoft"))
    .map(account => ({ id: account.id, provider: account.provider, address: account.address, refreshToken: refreshToken(account), newestId: newestId(account, messages) }))
    .filter(account => account.refreshToken && account.address)
}

function adminToken() {
  try {
    const saved = JSON.parse(Keychain.get(ADMIN_TOKEN_KEYCHAIN_KEY) || "{}")
    return saved.origin === GMAIL_OAUTH_RELAY.origin && typeof saved.token === "string" ? saved.token : ""
  } catch { return "" }
}

export function loadBackgroundPushAdminToken() {
  return adminToken()
}

async function remotePushKeyFromPasteboard() {
  const value = String(await Pasteboard.getString() ?? "").trim().replace(/^Bearer\s+/i, "")
  if (value.length < 20 || value.length > 512 || /\s/.test(value)) throw new Error("剪贴板中没有有效的 Remote Push Subscription Key")
  return value
}


export function saveBackgroundPushAdminToken(value: string) {
  const token = value.trim()
  if (token && !/^[a-f0-9]{64}$/i.test(token)) throw new Error("后台推送所有者令牌必须是独立生成的 64 位十六进制密钥")
  if (token) {
    if (token === GMAIL_OAUTH_RELAY.clientSecret) throw new Error("后台推送管理员令牌必须与网关密钥不同")
    if (!Keychain.set(ADMIN_TOKEN_KEYCHAIN_KEY, JSON.stringify({ origin: origin(), token }), { accessibility: "unlocked_this_device" })) throw new Error("后台推送所有者令牌保存失败")
  } else Keychain.remove(ADMIN_TOKEN_KEYCHAIN_KEY)
}

export class PushConfigError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message) }
}

async function request(path: string, init: any = {}) {
  const token = adminToken()
  if (!token) throw new Error("请先填写后台推送所有者令牌")
  const response = await fetch(`${origin()}${path}`, {
    ...init, timeout: 30, handleRedirect: async () => null,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  })
  let payload: any = {}
  try { payload = await response.json() } catch {}
  if (!response.ok || payload?.error) throw new PushConfigError(String(payload?.error?.message ?? ("后台推送服务请求失败（HTTP " + response.status + "）")), response.status, String(payload?.error?.code ?? ""))
  return payload?.data ?? payload
}

export function hasBackgroundPushConfiguration() {
  const saved = Storage.get(CONFIGURED_KEY)
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return false
  const config = saved as { enabled?: unknown; origin?: unknown }
  const currentOrigin = GMAIL_OAUTH_RELAY.origin
  return config.enabled === true && Boolean(currentOrigin) && config.origin === currentOrigin
}

function expectedRevision(baseline: BackgroundPushStatus) {
  if (baseline.configMutationVersion !== 2 || typeof baseline.configRevision !== "string" || !baseline.configRevision) throw new Error("请先升级 Worker，当前服务不支持安全的通知配置更新")
  return baseline.configRevision
}
function sameSubscription(a: { id: string; provider: string; address?: string }, b: { id: string; provider: string; address?: string }) {
  return a.id === b.id && a.provider === b.provider && typeof a.address === "string" && typeof b.address === "string" && a.address.trim().toLowerCase() === b.address.trim().toLowerCase()
}
function confirmConfig(result: BackgroundPushStatus, baseline: BackgroundPushStatus, expected: { id: string; provider: string; address?: string }[], enabled: boolean) {
  if (result.configMutationVersion !== 2 || !result.configRevision || result.configRevision === baseline.configRevision || result.enabled !== enabled || result.accountCount !== expected.length || !Array.isArray(result.accounts) || result.accounts.length !== expected.length || expected.some(item => !result.accounts!.some(a => sameSubscription(a, item)))) throw new Error("Worker 未确认配置变更，请刷新核验")
}
function rememberConfig(result: BackgroundPushStatus) {
  if (!result.enabled) { Storage.remove(CONFIGURED_KEY); return }
  Storage.set(CONFIGURED_KEY, { enabled: true, origin: origin(), accountIds: result.accounts!.map(a => a.id), updatedAt: new Date().toISOString() })
}

// The server updates only the requested policy fields, preserving remote-only accounts.
export async function saveBackgroundNotificationPolicies(baseline: BackgroundPushStatus, policies: Record<string, NotificationPolicy>) {
  const revision = expectedRevision(baseline)
  if (!baseline.enabled || !Array.isArray(baseline.accounts) || baseline.accountCount !== baseline.accounts.length) throw new Error("无法核验现有通知配置，请刷新后重试")
  const updates = Object.entries(policies).map(([id, policy]) => ({ id, policy }))
  if (!updates.length || updates.some(item => !baseline.accounts!.some(account => account.id === item.id))) throw new Error("通知账号已变化，请刷新后重试")
  const result = await request("/v1/push/config", { method: "PATCH", body: JSON.stringify({ operation: "policies", expectedRevision: revision, policies: updates }) }) as BackgroundPushStatus
  confirmConfig(result, baseline, baseline.accounts, true)
  return result
}

async function uploadBackgroundPush(pushKey: string | undefined, accounts: MailAccount[], messages: MailMessage[], baseline: BackgroundPushStatus) {
  const revision = expectedRevision(baseline)
  const delegatedAccounts = supportedAccounts(accounts, messages)
  if (!Array.isArray(baseline.accounts) || baseline.accountCount !== baseline.accounts.length || baseline.accounts.some(item => !delegatedAccounts.some(a => sameSubscription(a, item)))) throw new Error("远端存在本机未授权的邮箱，禁止覆盖；请先核对账号")
  const data = await request("/v1/push/config", {
    method: "PUT",
    body: JSON.stringify({ ...(pushKey !== undefined ? { pushKey } : {}), expectedRevision: revision, accounts: delegatedAccounts }),
  }) as BackgroundPushStatus
  confirmConfig(data, baseline, delegatedAccounts, true)
  rememberConfig(data)
  return data
}

export async function configureBackgroundPush(accounts: MailAccount[], messages: MailMessage[], baseline: BackgroundPushStatus) {
  const pushKey = baseline.enabled ? undefined : String(Keychain.get(PUSH_KEYCHAIN_KEY) ?? "").trim()
  if (!baseline.enabled && !pushKey) throw new Error("请先绑定 Remote Push Subscription Key")
  return uploadBackgroundPush(pushKey, accounts, messages, baseline)
}

export async function importAndConfigureBackgroundPush(accounts: MailAccount[], messages: MailMessage[], baseline: BackgroundPushStatus) {
  const revision = expectedRevision(baseline)
  const pushKey = await remotePushKeyFromPasteboard()
  // Verify the candidate key without replacing live configuration or rolling back stale account state.
  const verification = await testBackgroundPush(pushKey)
  if (verification.deliveredTo < 1) throw new Error("Worker 未找到可用的 Remote Push 设备")
  let data: BackgroundPushStatus
  if (baseline.enabled) {
    if (!Array.isArray(baseline.accounts) || baseline.accountCount !== baseline.accounts.length) throw new Error("无法核验现有通知配置")
    data = await request("/v1/push/config", { method: "PATCH", body: JSON.stringify({ operation: "push-key", expectedRevision: revision, pushKey }) }) as BackgroundPushStatus
    confirmConfig(data, baseline, baseline.accounts, true)
    rememberConfig(data)
  } else data = await uploadBackgroundPush(pushKey, accounts, messages, baseline)
  const saved = Keychain.set(PUSH_KEYCHAIN_KEY, pushKey, { accessibility: "unlocked_this_device" })
  if (!saved) throw new Error("Worker 已同步，但 Remote Push Key 保存到本机失败，请重新导入")
  return { ...data, verification }
}

export async function loadBackgroundPushStatus(): Promise<BackgroundPushStatus> {
  if (!adminToken()) return { enabled: false, accountCount: 0 }
  return request("/v1/push/config", { method: "GET" })
}

export async function testBackgroundPush(pushKey?: string) {
  return request("/v1/push/test", { method: "POST", body: JSON.stringify(pushKey === undefined ? {} : { pushKey }) }) as Promise<{ deliveredTo: number; nonce: string }>
}

export async function clearBackgroundPush(baseline: BackgroundPushStatus) {
  const result = await request("/v1/push/config", { method: "DELETE", body: JSON.stringify({ expectedRevision: expectedRevision(baseline) }) }) as BackgroundPushStatus
  confirmConfig(result, baseline, [], false)
  rememberConfig(result)
  return result
}

// Server-side detach never uploads or replaces other devices' credentials.
export async function detachBackgroundPushAccount(accountId: string) {
  if (!adminToken()) {
    if (hasBackgroundPushConfiguration()) throw new Error("请先恢复后台推送管理员令牌，再解除邮箱连接")
    return
  }
  const remote = await loadBackgroundPushStatus()
  if (!remote.enabled) return
  if (!Array.isArray(remote.accounts) || remote.accountCount !== remote.accounts.length) throw new Error("无法核验远端推送账号，请先关闭后台推送")
  if (!remote.accounts.some(account => account.id === accountId)) return
  const remaining = remote.accounts.filter(account => account.id !== accountId)
  const result = await request("/v1/push/config", { method: "PATCH", body: JSON.stringify({ operation: "detach", accountId, expectedRevision: expectedRevision(remote) }) }) as BackgroundPushStatus
  confirmConfig(result, remote, remaining, remaining.length > 0)
  rememberConfig(result)
}

// Explicit reauthorization renews only the existing matching subscription.
export async function renewBackgroundPushCredential(account: MailAccount) {
  if (!adminToken()) {
    if (hasBackgroundPushConfiguration()) throw new Error("请恢复后台推送所有者令牌并重新同步订阅")
    return
  }
  const remote = await loadBackgroundPushStatus()
  if (!remote.enabled) return
  if (!Array.isArray(remote.accounts) || remote.accountCount !== remote.accounts.length) throw new Error("无法核验远端通知账号")
  const existing = remote.accounts.find(item => item.id === account.id)
  if (!existing) return
  if (!sameSubscription(existing, account)) throw new Error("远端通知账号身份不一致")
  const token = refreshToken(account)
  if (!token) throw new Error("新授权未提供刷新令牌")
  const result = await request("/v1/push/config", { method: "PATCH", body: JSON.stringify({ operation: "credential", expectedRevision: expectedRevision(remote), account: { id: account.id, provider: account.provider, address: account.address, refreshToken: token } }) }) as BackgroundPushStatus
  confirmConfig(result, remote, remote.accounts, true)
  rememberConfig(result)
}
