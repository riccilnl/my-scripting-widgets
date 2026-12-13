import { fitGmailSyncBatch, gmailQuota, gmailRequestUnits, isGmailRateLimit } from "./gmail-quota"
const GMAIL_PAGE_SIZE = 24
import { Script } from "scripting"
import { stripEmailSignature } from "./models"
import type { GmailOAuthSecret, MailAccount, MailAttachment, MailMessage } from "./models"
import { unsubscribeFromHeaders, unsubscribeFromHtml } from "./unsubscribe"
import { extractVerificationCode, looksLikeVerificationMessage } from "./verification"
import { loadAccounts, loadSecret, saveAccounts, saveSecret, removeAccountMessageSnapshot } from "./store"
import { GMAIL_OAUTH_RELAY, gmailOAuthConfigured } from "./gmail-config"

export { gmailOAuthConfigured } from "./gmail-config"

type RequestInit = { method?: string; headers?: Record<string, string>; body?: string; timeout?: number; handleRedirect?: (request: any) => Promise<any> }
declare function fetch(url: string, init?: RequestInit): Promise<any>

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me"
// gmail.modify covers profile, reading, labels and trash. Request a single required scope.
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify"
const CALLBACK_ID = "gmail-cloud-mail-manager"

function relayOrigin() {
  if (!gmailOAuthConfigured()) throw new Error("Gmail 登录服务尚未部署，请先完成内部 OAuth 配置")
  return GMAIL_OAUTH_RELAY.origin.trim().replace(/\/+$/, "")
}

function oauth(relaySecret: string) {
  const origin = relayOrigin()
  const helper = new OAuth2({
    consumerKey: "relay",
    consumerSecret: relaySecret,
    authorizeUrl: `${origin}/oauth/google/authorize`,
    accessTokenUrl: `${origin}/oauth/google/token`,
    responseType: "code",
    contentType: "application/x-www-form-urlencoded",
  })
  helper.allowMissingStateCheck = false
  return helper
}

function base64URL(value: string) {
  return value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function randomToken() {
  return base64URL(Crypto.generateSymmetricKey(256).toBase64String())
}

function loadGmailSecret(accountId: string): GmailOAuthSecret | undefined {
  const raw = loadSecret(accountId)
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw)
    if (value?.version === 1 && typeof value.relaySecret === "string") return value
  } catch {}
  return undefined
}

function saveGmailSecret(accountId: string, value?: GmailOAuthSecret, account?: MailAccount) {
  saveSecret(accountId, value ? JSON.stringify(value) : "", account)
}

export function isGmailAuthorized(accountId: string) {
  const value = loadGmailSecret(accountId)
  return Boolean(value?.credential?.oauthRefreshToken || value?.credential?.oauthToken)
}

function readableAuthError(error: unknown) {
  const message = String((error as any)?.message ?? error)
  if (/cancel|canceled|cancelled|denied|access_denied/i.test(message)) return "已取消 Google 登录，未添加账号"
  if (/network|offline|internet|timed? ?out|fetch/i.test(message)) return "无法连接 Google，请检查网络后重试"
  if (/redirect_uri_mismatch/i.test(message)) return "Google 登录回调配置不正确，请更新云邮管家"
  if (/invalid_client|unauthorized_client/i.test(message)) return "Google 登录服务配置无效，请更新云邮管家"
  return `Google 登录失败：${message}`
}

const GMAIL_CONNECTION_STAGE_KEY = "cloud_mail_manager.gmail_connection_stage.v1"
export function gmailConnectionStage(): string {
  try { return String(Storage.get(GMAIL_CONNECTION_STAGE_KEY) ?? "") } catch { return "" }
}
function recordConnectionStage(stage: string) {
  try { Storage.set(GMAIL_CONNECTION_STAGE_KEY, stage) } catch {}
}

export async function authorizeGmail(account: MailAccount): Promise<MailAccount> {
  recordConnectionStage("正在检查私有网关配置")
  if (!gmailOAuthConfigured()) throw new Error("此版本尚未开通 Google 登录，请更新云邮管家")
  const relaySecret = GMAIL_OAUTH_RELAY.clientSecret
  const authorizationOrigin = relayOrigin()
  let credential: OAuthCredential
  try {
    recordConnectionStage("已启动 Google 授权，正在等待回调")
    credential = await oauth(relaySecret).authorize({
      callbackURL: Script.createOAuthCallbackURLScheme(CALLBACK_ID),
      scope: GMAIL_SCOPE,
      state: randomToken(),
      parameters: { access_type: "offline", include_granted_scopes: "true", prompt: "select_account consent" },
    })
  } catch (error) {
    recordConnectionStage("Google 授权未完成：未获得有效回调或令牌")
    throw new Error(readableAuthError(error))
  }
  recordConnectionStage("已收到 Google 回调，正在检查令牌")
  if (authorizationOrigin !== relayOrigin() || relaySecret !== GMAIL_OAUTH_RELAY.clientSecret) throw new Error("授权期间网关配置已变更，请重新登录")
  if (!credential.oauthToken) throw new Error("Google 未返回访问令牌")
  if (!credential.oauthRefreshToken) throw new Error("Google 未返回刷新令牌，请撤销应用授权后重试")
  recordConnectionStage("正在通过 Gmail API 验证邮箱身份")
  // Verify the returned identity with the new token before replacing ANY saved credential.
  try {
    const response = await fetch(`${GMAIL_API}/profile`, {
      timeout: 25, handleRedirect: async () => null,
      headers: { Accept: "application/json", Authorization: `Bearer ${credential.oauthToken}` },
    })
    recordConnectionStage(`Gmail API HTTP ${response.status}`)
    const raw = await response.text()
    let profile: any
    try { profile = JSON.parse(raw) } catch { throw new Error(`Gmail API 返回非 JSON（HTTP ${response.status}）`) }
    if (!response.ok) {
      const reasons = [...(Array.isArray(profile?.error?.details) ? profile.error.details : []), ...(Array.isArray(profile?.error?.errors) ? profile.error.errors : [])].map((item: any) => String(item?.reason ?? ""))
      const reason = reasons.find((value: string) => /^[A-Za-z_]{1,80}$/.test(value)) || ""
      recordConnectionStage(`Gmail API HTTP ${response.status}${reason ? " / " + reason : ""}`)
      if (reasons.some((value: string) => /SERVICE_DISABLED|accessNotConfigured/i.test(value))) throw new Error("当前 OAuth 所属 Google Cloud 项目未启用 Gmail API，请先启用")
      if (reasons.some((value: string) => /ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions/i.test(value))) throw new Error("Gmail 授权范围不足，请勾选邮件访问权限")
      throw new Error(`Gmail API HTTP ${response.status}${reason ? " / " + reason : ""}`)
    }
    const address = String(profile?.emailAddress ?? "").trim().toLowerCase()
    if (!address || !address.includes("@")) throw new Error("Google 未返回有效 Gmail 地址")
    if (authorizationOrigin !== relayOrigin() || relaySecret !== GMAIL_OAUTH_RELAY.clientSecret) throw new Error("授权期间网关配置已变更")
    const accounts = loadAccounts()
    const current = accounts.find(item => item.id === account.id)
    const expected = (current?.address || account.address || "").trim().toLowerCase()
    if (expected && expected !== address) throw new Error("所选 Google 账号与原连接不一致，请返回并使用添加 Gmail")
    if (current && current.provider !== "gmail") throw new Error("账号类型已变更，请重新添加")
    if (account.address && !current) throw new Error("原账号已被删除，请重新添加")
    const existing = accounts.find(item => item.provider === "gmail" && item.address.trim().toLowerCase() === address)
    const updated: MailAccount = {
      ...(existing ?? current ?? account),
      provider: "gmail",
      name: existing?.name || account.name || "Gmail",
      address,
      gmailHistoryId: String(profile?.historyId ?? "") || undefined,
      enabled: current ? current.enabled : true,
    }
    recordConnectionStage("邮箱身份已验证，正在保存账号")
    saveGmailSecret(updated.id, { version: 1, relaySecret: "", credential }, updated)
    const index = accounts.findIndex(item => item.id === updated.id)
    if (index >= 0) accounts[index] = updated
    else accounts.push(updated)
    saveAccounts(accounts)
    if (!loadAccounts().some(item => item.id === updated.id && item.address === updated.address) || !isGmailAuthorized(updated.id)) throw new Error("账号或授权凭据保存后未能读回")
    recordConnectionStage("Gmail 账号及授权已保存")
    return updated
  } catch (error) {
    recordConnectionStage("连接失败：" + gmailConnectionStage())
    throw new Error(`Google 已授权，但读取 Gmail 账号失败：${String((error as any)?.message ?? error)}`)
  }
}

export function disconnectGmail(accountId: string) {
  saveGmailSecret(accountId)
  removeAccountMessageSnapshot(accountId)
}

const tokenRefreshRequests = new Map<string, Promise<string>>()

async function accessToken(account: MailAccount, forceRefresh = false) {
  const live = loadAccounts().find(item => item.id === account.id)
  if (!live?.enabled || live.provider !== account.provider || live.address.trim().toLowerCase() !== account.address.trim().toLowerCase()) throw new Error("邮箱连接已变化")
  const saved = loadGmailSecret(account.id)?.credential
  if (!saved) throw new Error("邮箱未授权")
  if (!forceRefresh && saved.oauthToken && (!saved.oauthTokenExpiresAt || saved.oauthTokenExpiresAt > Date.now() + 60_000)) return saved.oauthToken
  const key = JSON.stringify([account.id, relayOrigin(), GMAIL_OAUTH_RELAY.clientSecret, saved.oauthRefreshToken, saved.oauthToken])
  const existing = tokenRefreshRequests.get(key)
  if (existing) return existing
  const request = refreshAccessToken(account, forceRefresh)
  tokenRefreshRequests.set(key, request)
  try { return await request }
  finally { if (tokenRefreshRequests.get(key) === request) tokenRefreshRequests.delete(key) }
}

async function refreshAccessToken(account: MailAccount, forceRefresh = false) {
  const live = loadAccounts().find(item => item.id === account.id)
  if (!live?.enabled || live.provider !== "gmail" || live.address.trim().toLowerCase() !== account.address.trim().toLowerCase()) throw new Error("邮箱连接已变化")
  const saved = loadGmailSecret(account.id)
  if (!saved?.credential) throw new Error("请先连接 Google 账号")
  const expiresAt = saved.credential.oauthTokenExpiresAt ?? 0
  if (!forceRefresh && saved.credential.oauthToken && (!expiresAt || expiresAt > Date.now() + 60_000)) return saved.credential.oauthToken
  if (!saved.credential.oauthRefreshToken) throw new Error("Google 授权已失效，请重新连接")
  const refreshOrigin = relayOrigin()
  const refreshRelaySecret = GMAIL_OAUTH_RELAY.clientSecret
  try {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: saved.credential.oauthRefreshToken,
      client_id: "relay",
      client_secret: refreshRelaySecret,
    })
    const response = await fetch(`${refreshOrigin}/oauth/google/token`, {
      timeout: 25, handleRedirect: async () => null,
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    })
    const raw = await response.text()
    if (refreshOrigin !== relayOrigin() || refreshRelaySecret !== GMAIL_OAUTH_RELAY.clientSecret) throw new Error("刷新期间网关配置已变更")
    let renewed: any
    try { renewed = raw ? JSON.parse(raw) : {} } catch { renewed = { error_description: raw } }
    if (!response.ok || !renewed?.access_token) {
      throw new Error(renewed?.error_description || renewed?.error || `HTTP ${response.status}`)
    }
    const credential: OAuthCredential = {
      ...saved.credential,
      oauthToken: String(renewed.access_token),
      oauthRefreshToken: String(renewed.refresh_token || saved.credential.oauthRefreshToken),
      oauthTokenExpiresAt: renewed.expires_in ? Date.now() + Number(renewed.expires_in) * 1000 : saved.credential.oauthTokenExpiresAt,
    }
    const current = loadGmailSecret(account.id)
    if (!current?.credential || current.credential.oauthRefreshToken !== saved.credential.oauthRefreshToken) throw new Error("邮箱授权已变化，丢弃旧刷新结果")
    saveGmailSecret(account.id, { ...saved, credential })
    return credential.oauthToken
  } catch (error) {
    const message = String((error as any)?.message ?? error)
    if (/invalid_grant|revoked/i.test(message) && loadGmailSecret(account.id)?.credential?.oauthRefreshToken === saved.credential.oauthRefreshToken) saveGmailSecret(account.id)
    throw new Error(/invalid_grant|revoked/i.test(message) ? "Google 授权已撤销，请重新连接" : `Google 令牌刷新失败：${message}`)
  }
}

class GmailHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function gmailJSON(account: MailAccount, path: string, init: RequestInit = {}, retried = false, background = false): Promise<any> {
  const token = await accessToken(account, retried)
  gmailQuota.acquire(account.address, gmailRequestUnits(path), background)
  const response = await fetch(`${GMAIL_API}${path}`, {
    ...init, timeout: 25, handleRedirect: async () => null,
    headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
  })
  if (response.status === 401 && !retried) return gmailJSON(account, path, init, true, background)
  const raw = await response.text()
  let payload: any
  try { payload = raw ? JSON.parse(raw) : {} } catch { if (response.status === 429) throw gmailQuota.limit(account.address, response.headers?.get?.("retry-after")); throw new GmailHttpError(response.status, `Gmail API 返回异常（HTTP ${response.status}）`) }
  if (isGmailRateLimit(response.status, payload)) throw gmailQuota.limit(account.address, response.headers?.get?.("retry-after"))
  if (!response.ok) throw new GmailHttpError(response.status, `Gmail API HTTP ${response.status}：${String(payload?.error?.message ?? "请求失败")}`)
  return payload
}

function decodeBase64URL(value: string) {
  if (!value) return ""
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  const source = value.replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/]/g, "")
  // Native decoding avoids building a JS number array and a 3x percent-escaped string for ordinary UTF-8 MIME parts.
  try {
    const padded = source + "=".repeat((4 - source.length % 4) % 4)
    const decoded = Data.fromBase64String(padded)?.toRawString("utf-8")
    if (typeof decoded === "string" && decoded.length) return decoded
  } catch { /* Preserve legacy fallback for malformed or unsupported encodings. */ }
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const character of source) {
    const index = alphabet.indexOf(character)
    if (index < 0) continue
    buffer = (buffer << 6) | index
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  let encoded = ""
  for (const byte of bytes) encoded += `%${byte.toString(16).padStart(2, "0")}`
  try { return decodeURIComponent(encoded) }
  catch { return bytes.map(byte => String.fromCharCode(byte)).join("") }
}

function header(payload: any, name: string) {
  const item = Array.isArray(payload?.headers) ? payload.headers.find((entry: any) => String(entry?.name).toLowerCase() === name.toLowerCase()) : undefined
  return String(item?.value ?? "")
}

type GmailParts = {
  html: string[]
  plain: string[]
  attachments: MailAttachment[]
  bodyAttachments: Array<{ id: string; mimeType: "text/html" | "text/plain" }>
}

function collectParts(part: any, result: GmailParts) {
  const mimeType = String(part?.mimeType ?? "").toLowerCase()
  const filename = String(part?.filename ?? "")
  const attachmentId = String(part?.body?.attachmentId ?? "")
  const explicitAttachment = /^attachment(?:;|$)/i.test(header(part, "Content-Disposition"))
  if (attachmentId && !filename && !explicitAttachment && (mimeType === "text/html" || mimeType === "text/plain")) {
    result.bodyAttachments.push({ id: attachmentId, mimeType })
  } else if (filename || attachmentId || explicitAttachment) {
    result.attachments.push({ id: attachmentId || `part:${String(part?.partId ?? "")}`, filename: filename || "附件", mimeType: mimeType || "application/octet-stream", size: Number(part?.body?.size ?? 0), key: attachmentId })
  } else if (part?.body?.data && (mimeType === "text/html" || mimeType === "text/plain")) {
    const content = decodeBase64URL(String(part.body.data))
    if (mimeType === "text/html") result.html.push(content)
    else if (mimeType === "text/plain") result.plain.push(content)
  }
  for (const child of Array.isArray(part?.parts) ? part.parts : []) collectParts(child, result)
}

function decodeHtmlEntities(value: string) {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()] ?? match
    const point = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
    try { return String.fromCodePoint(point) } catch { return match }
  })
}

function stripHtml(value: string) {
  return decodeHtmlEntities(value.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim()
}

function verificationCode(subject: string, body: string) {
  return extractVerificationCode(subject, body)
}

async function normalizeGmailMessage(raw: any, account: MailAccount, background = false): Promise<MailMessage> {
  const parts: GmailParts = { html: [], plain: [], attachments: [], bodyAttachments: [] }
  collectParts(raw?.payload ?? {}, parts)
  await Promise.all(parts.bodyAttachments.map(async part => {
    const payload = await gmailJSON(account, `/messages/${encodeURIComponent(String(raw.id))}/attachments/${encodeURIComponent(part.id)}`, {}, false, background)
    const content = decodeBase64URL(String(payload?.data ?? ""))
    if (part.mimeType === "text/html") parts.html.push(content)
    else parts.plain.push(content)
  }))
  // multipart/alternative can contain several representations; rendering every HTML part
  // together duplicates the message and can mix unrelated MIME sections.
  const htmlCandidates = parts.html.map(item => item.trim()).filter(Boolean)
  const html = htmlCandidates.length ? htmlCandidates[htmlCandidates.length - 1] : ""
  const plain = parts.plain.map(item => item.trim()).filter(Boolean).join("\n\n")
  const body = plain || stripHtml(html) || String(raw?.snippet ?? "")
  const subject = header(raw?.payload, "Subject") || "（无主题）"
  const internalDate = Number(raw?.internalDate ?? 0)
  const unsubscribe = unsubscribeFromHeaders(
    header(raw?.payload, "List-Unsubscribe"),
    header(raw?.payload, "List-Unsubscribe-Post"),
  ) ?? unsubscribeFromHtml(html)
  return {
    id: String(raw.id), accountId: account.id, provider: "gmail", threadId: String(raw.threadId ?? ""), historyId: String(raw.historyId ?? ""),
    labelIds: Array.isArray(raw.labelIds) ? raw.labelIds.map(String) : [], from: header(raw?.payload, "From") || "未知发件人", to: header(raw?.payload, "To"),
    subject, preview: (stripEmailSignature(body) || body).slice(0, 120), body: body || "此邮件没有可显示的正文。", html: html || undefined,
    date: internalDate ? new Date(internalDate).toISOString() : new Date().toISOString(), unread: Array.isArray(raw.labelIds) && raw.labelIds.includes("UNREAD"),
    verificationCode: verificationCode(subject, body), attachments: parts.attachments,
    unsubscribeUrl: unsubscribe?.url, unsubscribeOneClick: unsubscribe?.oneClick,
  }
}

// Gmail partial response: request the MIME tree metadata but omit all body.data.
const summaryPartFields = (depth: number): string => "partId,mimeType,filename,body(attachmentId,size),headers(name,value)" + (depth ? ",parts(" + summaryPartFields(depth - 1) + ")" : "")
const GMAIL_SUMMARY_FIELDS = "id,threadId,historyId,labelIds,snippet,internalDate,payload(" + summaryPartFields(6) + ")"

function incompleteMimeTree(part: any, depth = 0): boolean {
  if (!part) return false
  const children = Array.isArray(part.parts) ? part.parts : []
  return (depth >= 6 && /^multipart\//i.test(String(part.mimeType ?? ""))) || children.some((child: any) => incompleteMimeTree(child, depth + 1))
}

function normalizeGmailSummary(raw: any, account: MailAccount): MailMessage {
  const parts: GmailParts = { html: [], plain: [], attachments: [], bodyAttachments: [] }
  collectParts(raw.payload ?? {}, parts)
  const subject = header(raw.payload, "Subject") || "（无主题）"
  const preview = decodeHtmlEntities(String(raw.snippet ?? "")).slice(0, 240)
  const internalDate = Number(raw.internalDate)
  const date = new Date(internalDate)
  const labels = labelIds(raw)
  const unsubscribe = unsubscribeFromHeaders(header(raw.payload, "List-Unsubscribe"), header(raw.payload, "List-Unsubscribe-Post"))
  return {
    id: String(raw.id), accountId: account.id, provider: "gmail", threadId: String(raw.threadId ?? ""), historyId: String(raw.historyId ?? ""),
    labelIds: labels, from: header(raw.payload, "From") || "未知发件人", to: header(raw.payload, "To"),
    subject, preview, body: preview, bodyIsPreview: true, hasAttachments: parts.attachments.length > 0,
    date: Number.isFinite(date.getTime()) && internalDate > 0 ? date.toISOString() : new Date().toISOString(), unread: labels.includes("UNREAD"),
    verificationCode: verificationCode(subject, preview), unsubscribeUrl: unsubscribe?.url, unsubscribeOneClick: unsubscribe?.oneClick,
  }
}

async function fetchGmailSummary(account: MailAccount, id: string, verifyNewUnread = false): Promise<MailMessage> {
  const path = "/messages/" + encodeURIComponent(id)
  // Preserve the pre-existing full-body recognition on incremental arrivals
  // without doubling the request count. History and search remain lightweight.
  if (verifyNewUnread) return fetchGmailMessageDetail(account, id, true)
  let raw: any
  try { raw = await gmailJSON(account, path + "?format=full&fields=" + encodeURIComponent(GMAIL_SUMMARY_FIELDS), {}, false, true) }
  catch (error) {
    // Older or incompatible Gmail endpoints can reject a nested field selection.
    if (error instanceof GmailHttpError && error.status === 400) return fetchGmailMessageDetail(account, id, true)
    throw error
  }
  if (String(raw?.id ?? "") !== id) throw new Error("Gmail 邮件标识不一致")
  const summary = normalizeGmailSummary(raw, account)
  // New unread messages retain full-body code recognition; ordinary history/search
  // uses the snippet, with a fallback for suspected codes and deep MIME trees.
  const age = Date.now() - Number(raw.internalDate)
  if (!raw.payload || incompleteMimeTree(raw.payload) || looksLikeVerificationMessage(summary.subject, summary.preview) || (summary.unread && age >= 0 && age <= 10 * 60 * 1000)) {
    return fetchGmailMessageDetail(account, id, true)
  }
  return summary
}

type GmailListPage = { messages: MailMessage[]; nextPageToken?: string }
export type GmailInboxSync = GmailListPage & { historyId: string; removedIds: string[]; resetAccount: boolean; needsRefresh?: boolean; commit?: () => void; rebasePagination?: boolean }

async function mapLimited<T, R>(items: T[], operation: (item: T) => Promise<R>): Promise<R[]> {
  const result: R[] = new Array(items.length)
  let next = 0
  let stopped = false
  const workers = await Promise.allSettled(Array.from({ length: Math.min(3, items.length) }, async () => {
    while (!stopped && next < items.length) {
      const index = next++
      try { result[index] = await operation(items[index]) }
      catch (error) { stopped = true; throw error }
    }
  }))
  const failed = workers.find(worker => worker.status === "rejected")
  if (failed?.status === "rejected") throw failed.reason
  return result
}

function labelIds(raw: any): string[] {
  if (raw?.labelIds === undefined) return []
  if (!Array.isArray(raw.labelIds)) throw new Error("Gmail 邮件标签响应无效")
  return raw.labelIds.map(String)
}

async function currentInboxMessage(account: MailAccount, id: string, known?: MailMessage, verifyNewUnread = false): Promise<MailMessage | null> {
  try {
    if (!known) {
      const message = await fetchGmailSummary(account, id, verifyNewUnread)
      const labels = message.labelIds ?? []
      return labels.includes("INBOX") && !labels.includes("TRASH") && !labels.includes("SPAM") ? message : null
    }
    const raw = await gmailJSON(account, "/messages/" + encodeURIComponent(id) + "?format=minimal&fields=id,labelIds,historyId", {}, false, true)
    if (String(raw?.id ?? "") !== id) throw new Error("Gmail 邮件标识不一致")
    const labels = labelIds(raw)
    if (!labels.includes("INBOX") || labels.includes("TRASH") || labels.includes("SPAM")) return null
    return { ...known, labelIds: labels, unread: labels.includes("UNREAD"), historyId: String(raw.historyId ?? known.historyId ?? "") }
  } catch (error) {
    if (error instanceof GmailHttpError && error.status === 404) return null
    throw error
  }
}

async function listGmailIds(account: MailAccount, params: URLSearchParams): Promise<{ ids: string[]; nextPageToken?: string }> {
  const listing = await gmailJSON(account, `/messages?${params.toString()}`, {}, false, true)
  if (listing?.messages !== undefined && !Array.isArray(listing.messages)) throw new Error("Gmail 邮件列表格式异常")
  const ids: string[] = Array.isArray(listing?.messages) ? listing.messages.map((item: any) => String(item?.id ?? "")).filter(Boolean) : []
  return { ids: [...new Set(ids)], nextPageToken: typeof listing?.nextPageToken === "string" ? listing.nextPageToken : undefined }
}

export async function fetchGmailMessagesPage(account: MailAccount, pageToken?: string, knownIds: ReadonlySet<string> = new Set()): Promise<GmailListPage> {
  const params = new URLSearchParams({ maxResults: String(GMAIL_PAGE_SIZE), labelIds: "INBOX" })
  if (pageToken) params.set("pageToken", pageToken)
  let page: { ids: string[]; nextPageToken?: string }
  try { page = await listGmailIds(account, params) }
  catch (error) {
    if (!pageToken || !(error instanceof GmailHttpError) || error.status !== 400) throw error
    params.delete("pageToken")
    page = await listGmailIds(account, params)
  }
  const unseen = page.ids.filter(id => !knownIds.has(id))
  gmailQuota.check(account.address, unseen.length * 60, true)
  const messages = await mapLimited(unseen, id => currentInboxMessage(account, id))
  return { messages: messages.filter((m): m is MailMessage => m !== null), nextPageToken: page.nextPageToken }
}

type GmailPending = { start: string; checkpoint: string; ids: string[]; baseline: boolean; cursor?: string; offset: number }
const pendingInbox = new Map<string, GmailPending>()
function pendingKey(account: MailAccount) {
  return JSON.stringify([account.id, account.address.trim().toLowerCase(), relayOrigin()])
}
// History IDs are opaque decimal strings. Never derive a sync checkpoint from a
// paginated message, search result or OAuth profile used during account setup.
export async function syncGmailInbox(account: MailAccount, historyId: string | undefined, known: MailMessage[]): Promise<GmailInboxSync> {
  const knownById = new Map(known.filter(m => m.accountId === account.id && m.provider === "gmail" && !m.isPlaceholder).map(m => [m.id, m]))
  const key = pendingKey(account)
  const start = historyId || ""
  let work = pendingInbox.get(key)
  if (work?.start !== start) work = undefined
  async function baseline(): Promise<GmailPending> {
    const profile = await gmailJSON(account, "/profile", {}, false, true)
    if (String(profile?.emailAddress ?? "").trim().toLowerCase() !== account.address.trim().toLowerCase()) throw new Error("Gmail 邮箱身份不一致")
    const checkpoint = String(profile?.historyId ?? "")
    if (!/^\d+$/.test(checkpoint)) throw new Error("Gmail 同步游标无效")
    const page = await listGmailIds(account, new URLSearchParams({ labelIds: "INBOX", maxResults: String(GMAIL_PAGE_SIZE) }))
    // Reconcile already loaded rows as well as the new head. Never throw away
    // loaded history merely because the server's history checkpoint expired.
    return { start, checkpoint, ids: [...new Set([...page.ids, ...knownById.keys()])], baseline: true, cursor: page.nextPageToken, offset: 0 }
  }
  if (!work) {
    if (!/^\d+$/.test(start)) work = await baseline()
    else {
      const ids = new Set<string>()
      let token: string | undefined
      let checkpoint = start
      const seenTokens = new Set<string>()
      for (let pageIndex = 0; ; pageIndex++) {
        const params = new URLSearchParams({ startHistoryId: start, maxResults: "100" })
        if (token) params.set("pageToken", token)
        let page: any
        try { page = await gmailJSON(account, "/history?" + params.toString(), {}, false, true) }
        catch (error) { if (error instanceof GmailHttpError && error.status === 404) { work = await baseline(); break } throw error }
        if (page?.history !== undefined && !Array.isArray(page.history)) throw new Error("Gmail 历史记录格式异常")
        for (const event of page.history ?? []) {
          for (const field of ["messagesAdded", "messagesDeleted", "labelsAdded", "labelsRemoved"]) {
            for (const entry of Array.isArray(event?.[field]) ? event[field] : []) {
              const id = String(entry?.message?.id ?? "")
              if (id) ids.add(id)
            }
          }
        }
        checkpoint = String(page?.historyId ?? "")
        if (!/^\d+$/.test(checkpoint)) throw new Error("Gmail 历史游标无效")
        token = typeof page?.nextPageToken === "string" ? page.nextPageToken : undefined
        if (!token) { work = { start, checkpoint, ids: [...ids], baseline: false, offset: 0 }; break }
        if (seenTokens.has(token)) throw new Error("Gmail 历史分页重复")
        seenTokens.add(token)
        // Very large histories use the same bounded reconciliation, not a list reset.
        if (pageIndex >= 19 || ids.size > 2000) { work = await baseline(); break }
      }
    }
  }
  if (!work) throw new Error("Gmail 同步工作未建立")
  const currentWork = work
  const changed = fitGmailSyncBatch(work.ids.slice(work.offset, work.offset + 24), id => knownById.has(id) ? 20 : 60, units => gmailQuota.check(account.address, units, true))
  const current = await mapLimited(changed, id => currentInboxMessage(account, id, knownById.get(id), !currentWork.baseline))
  const offset = work.offset + changed.length
  const finished = offset >= work.ids.length
  return {
    messages: current.filter((m): m is MailMessage => m !== null),
    removedIds: changed.filter((_, i) => current[i] === null),
    historyId: finished ? work.checkpoint : start,
    resetAccount: false, needsRefresh: !finished,
    rebasePagination: finished && work.baseline,
    nextPageToken: work.cursor,
    commit: () => {
      if (finished) pendingInbox.delete(key)
      else pendingInbox.set(key, { ...currentWork, offset })
    },
  }
}

export async function searchGmailMessages(account: MailAccount, query: string, pageToken?: string): Promise<GmailListPage> {
  const params = new URLSearchParams({ q: query, maxResults: String(GMAIL_PAGE_SIZE) })
  if (pageToken) params.set("pageToken", pageToken)
  const page = await listGmailIds(account, params)
  gmailQuota.check(account.address, page.ids.length * 60, true)
  const results = await mapLimited(page.ids, async id => {
    try { return await fetchGmailSummary(account, id) }
    catch (error) { if (error instanceof GmailHttpError && error.status === 404) return null; throw error }
  })
  return { messages: results.filter((m): m is MailMessage => m !== null), nextPageToken: page.nextPageToken }
}

export async function modifyGmailLabels(account: MailAccount, messageId: string, addLabelIds: string[], removeLabelIds: string[]) {
  if (!messageId || messageId.startsWith("notif-")) throw new Error("Gmail 邮件标识无效")
  const raw = await gmailJSON(account, `/messages/${encodeURIComponent(messageId)}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds, removeLabelIds }) })
  if (String(raw?.id ?? "") !== messageId || !Array.isArray(raw?.labelIds)) throw new Error("Gmail 操作结果标识不一致")
  const labels = labelIds(raw)
  if (addLabelIds.some(id => !labels.includes(id)) || removeLabelIds.some(id => labels.includes(id))) throw new Error("Gmail 标签状态未确认")
  return labels
}

export async function fetchGmailMessageLabels(account: MailAccount, messageId: string): Promise<string[]> {
  const raw = await gmailJSON(account, "/messages/" + encodeURIComponent(messageId) + "?format=minimal&fields=id,labelIds")
  if (String(raw?.id ?? "") !== messageId || !Array.isArray(raw?.labelIds)) throw new Error("Gmail 邮件标签响应无效")
  return labelIds(raw)
}

export async function fetchGmailMessageDetail(account: MailAccount, messageId: string, background = false): Promise<MailMessage> {
  const detail = await gmailJSON(account, `/messages/${encodeURIComponent(messageId)}?format=full`, {}, false, background)
  if (String(detail?.id ?? "") !== messageId) throw new Error("Gmail 邮件标识不一致")
  return normalizeGmailMessage(detail, account, background)
}

export async function markGmailMessageRead(account: MailAccount, messageId: string) {
  return modifyGmailLabels(account, messageId, [], ["UNREAD"])
}

export async function trashGmailMessage(account: MailAccount, messageId: string) {
  return changeGmailTrash(account, messageId, true)
}

export async function changeGmailTrash(account: MailAccount, messageId: string, trash: boolean): Promise<string[]> {
  if (!messageId || messageId.startsWith("notif-")) throw new Error("Gmail 邮件标识无效")
  const raw = await gmailJSON(account, `/messages/${encodeURIComponent(messageId)}/${trash ? "trash" : "untrash"}`, { method: "POST", body: "{}" })
  if (String(raw?.id ?? "") !== messageId || !Array.isArray(raw?.labelIds)) throw new Error("Gmail 垃圾箱操作结果无效")
  const labels = labelIds(raw)
  if (labels.includes("TRASH") !== trash) throw new Error("Gmail 垃圾箱状态未确认")
  return labels
}

export async function fetchGmailThread(account: MailAccount, threadId: string): Promise<MailMessage[]> {
  if (!threadId) throw new Error("Gmail 会话标识无效")
  const raw = await gmailJSON(account, `/threads/${encodeURIComponent(threadId)}?format=full`)
  if (String(raw?.id ?? "") !== threadId || !Array.isArray(raw?.messages)) throw new Error("Gmail 会话结果无效")
  const messages = await mapLimited(raw.messages as any[], async item => {
    if (!item?.id || String(item.threadId) !== threadId) throw new Error("Gmail 会话邮件标识不一致")
    return normalizeGmailMessage(item, account)
  })
  return messages
}

export async function downloadGmailAttachment(account: MailAccount, messageId: string, attachment: MailAttachment): Promise<Data> {
  const maxBytes = 25 * 1024 * 1024
  if (attachment.size > maxBytes) throw new Error("附件超过 25 MB，请使用 Gmail 网页下载")
  let body: any
  if (attachment.key) {
    body = await gmailJSON(account, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.key)}`)
  } else {
    const raw = await gmailJSON(account, `/messages/${encodeURIComponent(messageId)}?format=full`)
    if (String(raw?.id ?? "") !== messageId) throw new Error("Gmail 邮件标识不一致")
    const find = (part: any): any => {
      if (`part:${String(part?.partId ?? "")}` === attachment.id && String(part?.filename ?? "") === attachment.filename) return part.body
      for (const child of Array.isArray(part?.parts) ? part.parts : []) { const value = find(child); if (value) return value }
      return undefined
    }
    body = find(raw.payload)
  }
  if (!body || typeof body.data !== "string" || body.data.length > Math.ceil(maxBytes / 3) * 4 + 4 || !/^[A-Za-z0-9_=-]*$/.test(body.data)) throw new Error("附件内容无效或过大")
  const base64 = body.data.replace(/-/g, "+").replace(/_/g, "/")
  const data = Data.fromBase64String(base64 + "=".repeat((4 - base64.length % 4) % 4))
  if (!data || data.size > maxBytes || (attachment.size > 0 && data.size !== attachment.size)) throw new Error("附件长度校验失败")
  return data
}
