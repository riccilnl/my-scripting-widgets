import { Script } from "scripting"
import type { MailAccount, MailMessage } from "./models"
import { MICROSOFT_OAUTH, microsoftOAuthConfigured } from "./microsoft-config"
import { loadAccounts, loadSecret, removeAccountMessageSnapshot, saveAccounts, saveSecret } from "./store"
import { extractVerificationCode, looksLikeVerificationMessage } from "./verification"

export { microsoftOAuthConfigured } from "./microsoft-config"

type RequestInit = { method?: string; headers?: Record<string, string>; body?: string; timeout?: number; handleRedirect?: (request: any) => Promise<any> }
declare function fetch(url: string, init?: RequestInit): Promise<any>

type MicrosoftSecret = { version: 1; credential: OAuthCredential }
const GRAPH = "https://graph.microsoft.com/v1.0"
const CALLBACK_ID = "microsoft-cloud-mail-manager"
const SCOPE = "openid profile email offline_access User.Read Mail.ReadWrite"

function origin() {
  if (!microsoftOAuthConfigured()) throw new Error("Microsoft 365 登录服务尚未配置")
  return MICROSOFT_OAUTH.origin.replace(/\/+$/, "")
}

function randomToken() {
  return Crypto.generateSymmetricKey(256).toBase64String().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function loadMicrosoftSecret(accountId: string): MicrosoftSecret | undefined {
  try {
    const value = JSON.parse(loadSecret(accountId))
    return value?.version === 1 && value?.credential ? value : undefined
  } catch { return undefined }
}

function saveMicrosoftSecret(accountId: string, value?: MicrosoftSecret, account?: MailAccount) {
  saveSecret(accountId, value ? JSON.stringify(value) : "", account)
}

export function isMicrosoftAuthorized(accountId: string) {
  const saved = loadMicrosoftSecret(accountId)
  return Boolean(saved?.credential?.oauthRefreshToken || saved?.credential?.oauthToken)
}

function oauth() {
  const helper = new OAuth2({
    consumerKey: MICROSOFT_OAUTH.clientSecret,
    consumerSecret: "",
    authorizeUrl: `${origin()}/oauth/microsoft/authorize`,
    accessTokenUrl: `${origin()}/oauth/microsoft/token`,
    responseType: "code",
    contentType: "application/x-www-form-urlencoded",
  })
  helper.allowMissingStateCheck = false
  return helper
}

function readableError(error: unknown) {
  const value = error as any
  const detail = value?.underlyingMessage || value?.userInfo?.message || value?.errorUserInfo?.message
  const message = String(detail || value?.message || error)
  if (/cancel|denied|access_denied/i.test(message)) return "已取消 Microsoft 365 登录，未添加账号"
  if (/AADSTS65001|consent/i.test(message)) return "此组织要求管理员批准云邮管家"
  if (/AADSTS50020|tenant/i.test(message)) return "此 Microsoft 365 账号不允许登录当前应用"
  if (/network|offline|timed? ?out|fetch/i.test(message)) return "无法连接 Microsoft 365，请检查网络后重试"
  return `Microsoft 365 登录失败：${message}`
}

export async function authorizeMicrosoft(account: MailAccount): Promise<MailAccount> {
  if (!microsoftOAuthConfigured()) throw new Error("此版本尚未开通 Microsoft 365 登录")
  const authorizationOrigin = origin()
  const authorizationSecret = MICROSOFT_OAUTH.clientSecret
  const verifier = randomToken() + randomToken()
  const verifierData = Data.fromString(verifier)
  if (!verifierData) throw new Error("无法生成 Microsoft 365 登录校验参数")
  const challenge = Crypto.sha256(verifierData).toBase64String().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
  let credential: OAuthCredential
  try {
    credential = await oauth().authorize({
      callbackURL: Script.createOAuthCallbackURLScheme(CALLBACK_ID),
      scope: SCOPE,
      state: randomToken(),
      codeVerifier: verifier,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      parameters: { prompt: "consent" },
    })
  } catch (error) { throw new Error(readableError(error)) }
  if (authorizationOrigin !== origin() || authorizationSecret !== MICROSOFT_OAUTH.clientSecret) throw new Error("授权期间网关配置已变更，请重新登录")
  if (!credential.oauthToken || !credential.oauthRefreshToken) throw new Error("Microsoft 365 未返回完整授权令牌")
  try {
    const response = await fetch(`${GRAPH}/me?$select=displayName,mail,userPrincipalName`, { timeout: 25, handleRedirect: async () => null, headers: { Accept: "application/json", Authorization: `Bearer ${credential.oauthToken}` } })
    if (!response.ok) throw new Error(`Microsoft profile 请求失败（HTTP ${response.status}）`)
    const profile = await response.json()
    const address = String(profile?.mail || profile?.userPrincipalName || "").trim().toLowerCase()
    if (!address || !address.includes("@")) throw new Error("Microsoft 365 未返回有效邮箱地址")
    if (authorizationOrigin !== origin() || authorizationSecret !== MICROSOFT_OAUTH.clientSecret) throw new Error("授权期间网关配置已变更")
    const accounts = loadAccounts()
    const current = accounts.find(item => item.id === account.id)
    const expected = (current?.address || account.address || "").trim().toLowerCase()
    if (expected && expected !== address) throw new Error("所选账号与原连接不一致，请使用添加 Microsoft 365")
    if (current && current.provider !== "microsoft") throw new Error("账号类型已变化")
    if (account.address && !current) throw new Error("原账号已被删除")
    const existing = accounts.find(item => item.provider === "microsoft" && item.address.trim().toLowerCase() === address)
    const updated: MailAccount = { ...(existing ?? current ?? account), provider: "microsoft", name: existing?.name || String(profile?.displayName || "Microsoft 365"), address, enabled: current ? current.enabled : true, syncState: undefined }
    saveMicrosoftSecret(updated.id, { version: 1, credential }, updated)
    const index = accounts.findIndex(item => item.id === updated.id)
    if (index >= 0) accounts[index] = updated
    else accounts.push(updated)
    saveAccounts(accounts)
    return updated
  } catch (error) {
    throw new Error(`Microsoft 365 已授权，但读取邮箱失败：${String((error as any)?.message ?? error)}`)
  }
}

export function disconnectMicrosoft(accountId: string) {
  saveMicrosoftSecret(accountId)
  removeAccountMessageSnapshot(accountId)
  const accounts = loadAccounts()
  const index = accounts.findIndex(item => item.id === accountId)
  if (index >= 0) {
    accounts[index] = { ...accounts[index], syncState: undefined }
    saveAccounts(accounts)
  }
}

const tokenRefreshRequests = new Map<string, Promise<string>>()

async function accessToken(account: MailAccount, force = false) {
  const live = loadAccounts().find(item => item.id === account.id)
  if (!live?.enabled || live.provider !== account.provider || live.address.trim().toLowerCase() !== account.address.trim().toLowerCase()) throw new Error("邮箱连接已变化")
  const saved = loadMicrosoftSecret(account.id)?.credential
  if (!saved) throw new Error("邮箱未授权")
  if (!force && saved.oauthToken && (!saved.oauthTokenExpiresAt || saved.oauthTokenExpiresAt > Date.now() + 60_000)) return saved.oauthToken
  const key = JSON.stringify([account.id, origin(), MICROSOFT_OAUTH.clientSecret, saved.oauthRefreshToken, saved.oauthToken])
  const existing = tokenRefreshRequests.get(key)
  if (existing) return existing
  const request = refreshAccessToken(account, force)
  tokenRefreshRequests.set(key, request)
  try { return await request }
  finally { if (tokenRefreshRequests.get(key) === request) tokenRefreshRequests.delete(key) }
}

async function refreshAccessToken(account: MailAccount, force = false) {
  const live = loadAccounts().find(item => item.id === account.id)
  if (!live?.enabled || live.provider !== "microsoft" || live.address.trim().toLowerCase() !== account.address.trim().toLowerCase()) throw new Error("邮箱连接已变化")
  const saved = loadMicrosoftSecret(account.id)
  if (!saved?.credential) throw new Error("请先连接 Microsoft 365 账号")
  const expiresAt = saved.credential.oauthTokenExpiresAt ?? 0
  if (!force && saved.credential.oauthToken && (!expiresAt || expiresAt > Date.now() + 60_000)) return saved.credential.oauthToken
  const refreshToken = saved.credential.oauthRefreshToken
  if (!refreshToken) throw new Error("Microsoft 365 授权已失效，请重新连接")
  const refreshOrigin = origin()
  const refreshRelaySecret = MICROSOFT_OAUTH.clientSecret
  const response = await fetch(`${refreshOrigin}/oauth/microsoft/token`, {
    timeout: 25, handleRedirect: async () => null,
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, scope: SCOPE, client_id: refreshRelaySecret }).toString(),
  })
  const payload = await response.json()
  if (refreshOrigin !== origin() || refreshRelaySecret !== MICROSOFT_OAUTH.clientSecret) throw new Error("刷新期间网关配置已变更")
  if (!response.ok || !payload?.access_token) {
    const message = String(payload?.error_description || payload?.error || `HTTP ${response.status}`)
    if (/invalid_grant|revoked/i.test(message) && loadMicrosoftSecret(account.id)?.credential.oauthRefreshToken === refreshToken) saveMicrosoftSecret(account.id)
    throw new Error(/invalid_grant|revoked/i.test(message) ? "Microsoft 365 授权已撤销，请重新连接" : `Microsoft 365 令牌刷新失败：${message}`)
  }
  const credential: OAuthCredential = { ...saved.credential, oauthToken: String(payload.access_token), oauthRefreshToken: String(payload.refresh_token || refreshToken), oauthTokenExpiresAt: payload.expires_in ? Date.now() + Number(payload.expires_in) * 1000 : saved.credential.oauthTokenExpiresAt }
  if (loadMicrosoftSecret(account.id)?.credential.oauthRefreshToken !== refreshToken) throw new Error("邮箱授权已变化，丢弃旧刷新结果")
  saveMicrosoftSecret(account.id, { version: 1, credential })
  return credential.oauthToken
}

function wait(milliseconds: number) {
  return new Promise<void>(resolve => setTimeout(resolve, milliseconds))
}

async function graphJSON(account: MailAccount, pathOrURL: string, init: RequestInit = {}, retryCount = 0): Promise<any> {
  const token = await accessToken(account, retryCount > 0)
  const url = /^https:\/\//i.test(pathOrURL) ? pathOrURL : `${GRAPH}${pathOrURL}`
  const parsedURL = new URL(url)
  if (parsedURL.protocol !== "https:" || parsedURL.hostname !== "graph.microsoft.com" || parsedURL.username || parsedURL.password || (parsedURL.port && parsedURL.port !== "443") || !parsedURL.pathname.startsWith("/v1.0/")) throw new Error("Microsoft 365 分页状态无效，请刷新收件箱")
  const response = await fetch(url, { ...init, timeout: 25, handleRedirect: async () => null, headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) } })
  if (response.status === 401 && retryCount === 0) return graphJSON(account, pathOrURL, init, 1)
  if ((response.status === 429 || response.status === 503 || response.status === 504) && retryCount < 2) {
    const retryAfter = Number(response.headers?.get?.("retry-after") ?? 0)
    await wait(Math.min(Math.max(retryAfter * 1000 || 800 * (retryCount + 1), 500), 5000))
    return graphJSON(account, pathOrURL, init, retryCount + 1)
  }
  const payload = await response.json()
  if (!response.ok) {
    if (response.status === 429) throw new Error("Microsoft 365 请求过于频繁，请稍后重试")
    const graphCode = String(payload?.error?.code || "").trim()
    const graphMessage = String(payload?.error?.message || "").trim()
    const detail = [graphCode, graphMessage].filter(Boolean).join(": ")
    throw new Error(detail || `Microsoft Graph 请求失败（HTTP ${response.status}）`)
  }
  return payload
}

function stripHtml(value: string) {
  return value.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/[ \t]+/g, " ").trim()
}

function normalize(raw: any, account: MailAccount, summary = false): MailMessage {
  const html = raw?.body?.contentType === "html" ? String(raw?.body?.content || "") : ""
  const body = raw?.body?.contentType === "text" ? String(raw?.body?.content || "") : stripHtml(html) || String(raw?.bodyPreview || "")
  const from = raw?.from?.emailAddress
  const subject = String(raw?.subject || "（无主题）")
  return {
    id: String(raw.id), accountId: account.id, provider: "microsoft", from: from?.name ? `${from.name} <${from.address}>` : String(from?.address || "未知发件人"),
    to: Array.isArray(raw?.toRecipients) ? raw.toRecipients.map((item: any) => item?.emailAddress?.address).filter(Boolean).join(", ") : undefined,
    subject, preview: String(raw?.bodyPreview || body).slice(0, 120), body: body || "此邮件没有可显示的正文。", html: html || undefined,
    date: String(raw?.receivedDateTime || new Date().toISOString()), unread: !Boolean(raw?.isRead), attachments: [], hasAttachments: Boolean(raw?.hasAttachments),
    verificationCode: extractVerificationCode(subject, body), bodyIsPreview: summary,
  }
}

export async function fetchMicrosoftMessagesPage(account: MailAccount, cursor?: string, knownForRefresh?: ReadonlySet<string>): Promise<{ messages: MailMessage[]; nextCursor?: string }> {
  const path = cursor || "/me/mailFolders/inbox/messages?$top=40&$orderby=receivedDateTime%20desc&$select=id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,hasAttachments"
  const payload = await graphJSON(account, path, { headers: { Prefer: 'outlook.body-content-type="html"' } })
  if (!Array.isArray(payload?.value)) throw new Error("Microsoft 邮件列表格式异常")
  const messages: MailMessage[] = payload.value.map((item: any) => {
    if (typeof item?.id !== "string" || !item.id) throw new Error("Microsoft 邮件标识无效")
    return normalize(item, account, true)
  })
  const candidates = messages.filter(message => looksLikeVerificationMessage(message.subject, message.body) || Boolean(knownForRefresh?.size && message.unread && !knownForRefresh.has(message.id)))
  // Preserve full-body recognition for new unread messages; history candidates
  // are verified against their full body. Bound concurrent detail requests.
  for (let i = 0; i < candidates.length; i += 4) {
    const group = candidates.slice(i, i + 4)
    const details = await Promise.all(group.map(message => fetchMicrosoftMessageDetail(account, message.id)))
    details.forEach((detail, j) => { const index = messages.findIndex(message => message.id === group[j].id); if (index >= 0) messages[index] = detail })
  }
  return { messages, nextCursor: typeof payload?.["@odata.nextLink"] === "string" ? payload["@odata.nextLink"] : undefined }
}

// Verify loaded older messages without downloading bodies. Graph batches at
// most 20 requests; validate every subresponse before accepting any deletion.
export async function reconcileMicrosoftMessages(account: MailAccount, known: MailMessage[]) {
  if (!known.length) return { messages: [] as MailMessage[], removedIds: [] as string[] }
  if (known.length > 20) throw new Error("Microsoft 校验批次过大")
  const folder = await graphJSON(account, "/me/mailFolders/inbox?$select=id")
  if (typeof folder?.id !== "string" || !folder.id) throw new Error("Microsoft 收件箱标识无效")
  const payload = await graphJSON(account, "/$batch", { method: "POST", body: JSON.stringify({ requests: known.map((message, index) => ({
    id: String(index), method: "GET", url: "/me/messages/" + encodeURIComponent(message.id) + "?$select=id,parentFolderId,isRead",
  })) }) })
  if (!Array.isArray(payload?.responses) || payload.responses.length !== known.length) throw new Error("Microsoft 状态校验响应不完整")
  const messages: MailMessage[] = [], removedIds: string[] = []
  for (let i = 0; i < known.length; i++) {
    const matches = payload.responses.filter((item: any) => item?.id === String(i))
    if (matches.length !== 1) throw new Error("Microsoft 状态校验标识无效")
    const item = matches[0], message = known[i]
    if (item.status === 404) { removedIds.push(message.id); continue }
    if (item.status !== 200 || item.body?.id !== message.id || typeof item.body?.parentFolderId !== "string" || typeof item.body?.isRead !== "boolean") throw new Error("Microsoft 状态校验失败（HTTP " + item.status + "）")
    if (item.body.parentFolderId !== folder.id) removedIds.push(message.id)
    else if (message.unread === item.body.isRead) messages.push({ ...message, unread: !item.body.isRead })
  }
  return { messages, removedIds }
}

export async function fetchMicrosoftMessageDetail(account: MailAccount, messageId: string): Promise<MailMessage> {
  const path = `/me/messages/${encodeURIComponent(messageId)}?$select=id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,body,hasAttachments`
  const payload = await graphJSON(account, path, { headers: { Prefer: 'outlook.body-content-type="html"' } })
  if (String(payload?.id ?? "") !== messageId) throw new Error("Microsoft 邮件标识不一致")
  return normalize(payload, account)
}

export async function markMicrosoftMessageRead(account: MailAccount, messageId: string) {
  await graphJSON(account, `/me/messages/${encodeURIComponent(messageId)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) })
}

export async function deleteMicrosoftMessage(account: MailAccount, messageId: string) {
  await graphJSON(account, `/me/messages/${encodeURIComponent(messageId)}/move`, { method: "POST", body: JSON.stringify({ destinationId: "deleteditems" }) })
}
