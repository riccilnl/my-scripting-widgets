import { stripEmailSignature } from "./models"
import type { CloudMailRemoteAccount, CloudMailWebsiteConfig, MailAccount, MailAttachment, MailMessage } from "./models"
import { loadSecret, saveAccounts, saveSecret, loadAccounts, loadGmailInboxHistoryId, loadMessageSnapshot, loadMessageContent, isMessageContentFull, saveMessageContent } from "./store"
import { fetchGmailMessageDetail, fetchGmailMessagesPage, syncGmailInbox, markGmailMessageRead, trashGmailMessage } from "./gmail"
import { unsubscribeFromHtml } from "./unsubscribe"
import { deleteImapMessage, fetchImapMessagesPage, markImapMessageRead, reconcileImapMessages } from "./imap"
import { deleteMicrosoftMessage, fetchMicrosoftMessageDetail, fetchMicrosoftMessagesPage, markMicrosoftMessageRead, reconcileMicrosoftMessages } from "./microsoft"
import { extractVerificationCode } from "./verification"
import { loadPrivateDeployment } from "./gmail-config"
import { mailboxIdentity, requireCurrentMailbox } from "./mail-identity"
import { collectHistoryPages, HISTORY_TARGET_ROWS, HISTORY_MAX_PAGES } from "./mail-pagination"
import { threadKey } from "./mail-thread"

type RequestInit = { method?: string; headers?: Record<string, string>; body?: string; timeout?: number; handleRedirect?: (request: any) => Promise<any> }
declare function fetch(url: string, init?: RequestInit): Promise<any>

type Envelope = { code?: number; message?: string; data?: any }

const gmailNextPageTokens = new Map<string, string | undefined>()
const gmailPaginationStarted = new Set<string>()
// Historical cursors are session-local for all providers because the persisted snapshot is bounded.
const historyCursors = new Map<string, { cursor?: string; uidValidity?: string }>()
const microsoftHeads = new Map<string, string>()
const imapNewestUID = new Map<string, { validity: string; uid: string }>()
const cloudMailCatchup = new Map<string, { cursor: string; boundary: Set<string> }>()

const reconciliationOffsets = new Map<string, number>()
function reconciliationBatch(scope: string, known: MailMessage[], limit: number) {
  const ordered = [...known].sort((a, b) => a.id.localeCompare(b.id))
  const offset = (reconciliationOffsets.get(scope) || 0) % Math.max(ordered.length, 1)
  const batch = ordered.slice(offset, offset + limit)
  return { batch, commit: () => reconciliationOffsets.set(scope, offset + batch.length >= ordered.length ? 0 : offset + batch.length) }
}
// Cursor changes are committed only when the caller accepts the corresponding messages.
function updateSyncAccount(account: MailAccount, origin: string, update: (live: MailAccount) => MailAccount) {
  const live = requireCurrentMailbox(account, origin)
  saveAccounts(loadAccounts().map(item => item.id === live.id ? update(item) : item))
}
const singleMessageRequests = new Map<string, Promise<MailMessage | null>>()

function singleMessageRequestKey(account: MailAccount, messageId: string) {
  return JSON.stringify([mailboxIdentity(account, loadPrivateDeployment().origin), messageId])
}

function baseUrl(account: MailAccount) {
  const value = (account.baseUrl ?? "").trim().replace(/\/+$/, "")
  if (!value) return ""
  let url: URL
  try { url = new URL(value) } catch { throw new Error("Cloud Mail 服务地址无效") }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Cloud Mail 服务地址必须为 HTTPS，且不得包含凭据或查询参数")
  return value
}

function text(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback
}

function decodeHtmlEntities(value: string) {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity: string) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()] ?? _
    const codePoint = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
    try { return String.fromCodePoint(codePoint) } catch { return _ }
  })
}

function stripHtml(value: string) {
  return decodeHtmlEntities(value
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}


function parseRecipient(raw: unknown) {
  if (typeof raw !== "string") return ""
  try {
    const list = JSON.parse(raw)
    if (Array.isArray(list)) return list.map(item => item?.address ?? item?.name ?? "").filter(Boolean).join(", ")
  } catch {}
  return raw
}

async function request(account: MailAccount, path: string, init: RequestInit = {}, authenticated = true, candidateToken?: string) {
  const token = candidateToken ?? loadSecret(account.id, account)
  if (authenticated && !token) throw new Error("请重新登录 Cloud Mail（凭据与当前服务不匹配）")
  const response = await fetch(`${baseUrl(account)}${path}`, {
    ...init, timeout: 30, handleRedirect: async () => null,
    headers: {
      Accept: "application/json",
      "Accept-Language": "zh-CN",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(authenticated && token ? { Authorization: token } : {}),
      ...(init.headers ?? {}),
    },
  })
  const rawText = await response.text()
  let payload: Envelope
  try { payload = JSON.parse(rawText) }
  catch { throw new Error(`接口未返回 JSON（HTTP ${response.status ?? "未知"}）`) }
  if (!response.ok) throw new Error(payload.message ?? `请求失败（HTTP ${response.status}）`)
  if (payload.code !== 200) {
    if (payload.code === 401 && authenticated && candidateToken === undefined && loadSecret(account.id, account) === token) saveSecret(account.id, "")
    throw new Error(payload.code === 401 ? "登录已过期，请编辑账号重新登录" : payload.message ?? `Cloud Mail 错误 ${payload.code}`)
  }
  return payload.data
}

function toOssDomain(domain: string) {
  if (!domain) return ""
  const value = domain.startsWith("http") ? domain : `https://${domain}`
  return value.endsWith("/") ? value.slice(0, -1) : value
}

function cloudMailResourceUrl(key: string, r2Domain: string) {
  if (!key) return ""
  if (key.startsWith("https://")) return key
  const domain = toOssDomain(r2Domain)
  return domain ? `${domain}/${key}` : key
}

function normalizeAttachment(raw: any, r2Domain: string): MailAttachment {
  const key = text(raw.key)
  return {
    id: String(raw.attId ?? raw.id ?? raw.key),
    filename: text(raw.filename, "附件"),
    mimeType: text(raw.mimeType, "application/octet-stream"),
    size: Number(raw.size ?? 0),
    key,
    url: cloudMailResourceUrl(key, r2Domain),
  }
}

function parseDateString(value: unknown): string {
  if (!value) return new Date().toISOString()
  if (typeof value === "number") {
    const ms = value < 1e11 ? value * 1000 : value
    return new Date(ms).toISOString()
  }
  let str = String(value).trim()
  if (/^\d+$/.test(str)) {
    const num = Number(str)
    const ms = num < 1e11 ? num * 1000 : num
    return new Date(ms).toISOString()
  }
  // Cloud Mail / 服务端数据库存储的 createTime 往往是 UTC 时间字符串（如 2026-10-05 15:40:00），无 Z 后缀
  // 若直接 Date.parse 会被 JS 误作为设备本地时间解析导致少 8 小时。识别标准无时区日期并补齐 Z
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(str)) {
    str = str.replace(" ", "T") + "Z"
  }
  const parsed = Date.parse(str)
  if (Number.isFinite(parsed) && parsed > 0) return new Date(parsed).toISOString()
  return str || new Date().toISOString()
}

function normalizeMessage(raw: any, account: MailAccount, index: number, r2Domain: string): MailMessage {
  const plainBody = text(raw.text)
  const resourceDomain = toOssDomain(r2Domain)
  const html = text(raw.content).replace(/{{domain}}/g, `${resourceDomain}/`)
  const body = plainBody || stripHtml(html)
  const subject = text(raw.subject, "（无主题）")
  const unsubscribe = unsubscribeFromHtml(html)
  return {
    id: String(raw.emailId ?? `${account.id}-${index}`),
    accountId: account.id,
    provider: "cloudmail",
    from: [text(raw.name), text(raw.sendEmail)].filter(Boolean).join(" <") + (raw.name && raw.sendEmail ? ">" : "") || "未知发件人",
    to: text(raw.toEmail) || parseRecipient(raw.recipient),
    subject,
    preview: (stripEmailSignature(body) || body).slice(0, 120),
    body: body || "此邮件只有 HTML 正文，请在 Cloud Mail 网页端查看。",
    html,
    date: parseDateString(raw.createTime ?? raw.date ?? raw.created_at),
    unread: Number(raw.unread) === 0,
    verificationCode: extractVerificationCode(subject, body, text(raw.code)),
    attachments: Array.isArray(raw.attList) ? raw.attList.map((item: any) => normalizeAttachment(item, r2Domain)) : [],
    unsubscribeUrl: unsubscribe?.url, unsubscribeOneClick: unsubscribe?.oneClick,
  }
}

export async function loginCloudMail(account: MailAccount, password: string, expectExisting = Boolean(account.loginAddress || account.remoteAccountId)): Promise<MailAccount> {
  if (!baseUrl(account)) throw new Error("请填写 Cloud Mail 部署地址")
  const initial = loadAccounts().find(item => item.id === account.id)
  if (expectExisting && !initial) throw new Error("邮箱连接已删除，请重新添加")
  const initialOrigin = loadPrivateDeployment().origin
  const initialScope = initial ? mailboxIdentity(initial, initialOrigin) : undefined
  const initialSecret = initial ? loadSecret(initial.id, initial) : ""
  if (initial && mailboxIdentity(account, initialOrigin) !== initialScope) throw new Error("邮箱连接已变化，请重新编辑")
  const loginAddress = (account.loginAddress ?? account.address).trim().toLowerCase()
  if (!loginAddress || !password) throw new Error("请填写登录邮箱和密码")
  const data = await request(account, "/api/login", {
    method: "POST",
    body: JSON.stringify({ email: loginAddress, password }),
  }, false)
  if (typeof data?.token !== "string" || !data.token.trim()) throw new Error("登录成功但服务端没有返回 Token")
  const token = data.token.trim()
  // Verify the candidate before replacing the stored credential.
  const [info, websiteConfig] = await Promise.all([
    request(account, "/api/my/loginUserInfo", {}, true, token),
    request(account, "/api/setting/websiteConfig", {}, true, token).catch(() => undefined),
  ])
  const verifiedAddress = text(info?.email).trim().toLowerCase()
  if (!verifiedAddress || verifiedAddress !== loginAddress) throw new Error("登录邮箱身份未确认，原连接未修改")
  const existing = loadAccounts().find(item => item.id === account.id)
  if (loadPrivateDeployment().origin !== initialOrigin ||
      Boolean(existing) !== Boolean(initial) ||
      (existing && (mailboxIdentity(existing, initialOrigin) !== initialScope ||
        existing.enabled !== initial?.enabled || existing.name !== initial?.name ||
        loadSecret(existing.id, existing) !== initialSecret))) throw new Error("登录期间邮箱连接已变化，原连接未修改")
  if (existing && (existing.provider !== "cloudmail" || baseUrl(existing) !== baseUrl(account) || (existing.loginAddress ?? existing.address).trim().toLowerCase() !== loginAddress)) throw new Error("邮箱连接已变化，请重新编辑")
  const selected = existing?.loginAddress && existing.remoteAccountId ? existing : undefined
  const updated: MailAccount = {
    ...account, ...existing,
    loginAddress: verifiedAddress,
    address: selected?.address ?? verifiedAddress,
    name: account.name.trim() || text(info?.name, "Cloud Mail"),
    remoteAccountId: selected?.remoteAccountId ?? (Number(info?.account?.accountId ?? 0) || undefined),
    allReceive: selected?.allReceive ?? Number(info?.account?.allReceive ?? 0),
    r2Domain: text(websiteConfig?.r2Domain, account.r2Domain ?? ""),
    inboxPath: "/api/email/list",
  }
  const accounts = loadAccounts()
  const next = [...accounts]
  const index = next.findIndex(item => item.id === updated.id)
  if (index >= 0) next[index] = updated
  else next.push(updated)
  try {
    saveSecret(updated.id, token, updated)
    saveAccounts(next)
    const saved = loadAccounts().find(item => item.id === updated.id)
    if (!saved || mailboxIdentity(saved, initialOrigin) !== mailboxIdentity(updated, initialOrigin) || loadSecret(updated.id, updated) !== token) throw new Error("邮箱连接保存失败")
  } catch (error) {
    try {
      saveAccounts(accounts)
      if (initial && initialSecret) saveSecret(initial.id, initialSecret, initial)
      else if (loadSecret(updated.id, updated) === token) saveSecret(updated.id, "")
    } catch { throw new Error("邮箱连接保存失败，恢复原连接失败，请检查账号设置") }
    throw error
  }
  return updated
}

function normalizeRemoteAccount(raw: any): CloudMailRemoteAccount {
  return {
    accountId: Number(raw.accountId),
    email: text(raw.email),
    name: text(raw.name),
    status: Number(raw.status ?? 0),
    latestEmailTime: raw.latestEmailTime ?? null,
    createTime: raw.createTime ?? null,
    allReceive: Number(raw.allReceive ?? 0),
    sort: Number(raw.sort ?? 0),
  }
}

export async function fetchCloudMailAccounts(account: MailAccount): Promise<CloudMailRemoteAccount[]> {
  const all: CloudMailRemoteAccount[] = []
  let accountId = 0
  let lastSort = 9999999999
  for (let page = 0; page < 20; page++) {
    const data = await request(account, `/api/account/list?accountId=${accountId}&size=30&lastSort=${lastSort}`)
    if (!Array.isArray(data)) throw new Error("Cloud Mail 账号列表格式异常")
    const batch = data.map(normalizeRemoteAccount)
    all.push(...batch)
    if (batch.length < 30) break
    const last = batch[batch.length - 1]
    accountId = last.accountId
    lastSort = last.sort
  }
  return all
}

export async function selectCloudMailMailbox(account: MailAccount, remoteId: number): Promise<MailAccount> {
  const current = () => {
    const live = loadAccounts().find(item => item.id === account.id)
    if (!live || live.provider !== "cloudmail" || baseUrl(live) !== baseUrl(account) || (live.loginAddress ?? live.address).trim().toLowerCase() !== (account.loginAddress ?? account.address).trim().toLowerCase()) throw new Error("邮箱连接已变化，请重新打开")
    return live
  }
  const before = current()
  const initialSecret = loadSecret(before.id, before)
  const initialOrigin = loadPrivateDeployment().origin
  if (!initialSecret) throw new Error("请先重新登录 Cloud Mail")
  const mailboxes = await fetchCloudMailAccounts(before)
  const target = mailboxes.find(item => item.accountId === remoteId)
  if (!target || !target.email.includes("@")) throw new Error("当前连接无法访问该邮箱")
  const live = current()
  if (mailboxIdentity(live, initialOrigin) !== mailboxIdentity(before, initialOrigin)) throw new Error("收件邮箱已变化，请重新选择")
  if (loadPrivateDeployment().origin !== initialOrigin || loadSecret(live.id, live) !== initialSecret) throw new Error("登录状态已变化，请重新选择")
  const updated = { ...live, loginAddress: live.loginAddress ?? live.address, address: target.email, remoteAccountId: target.accountId, allReceive: target.allReceive }
  if (!loadSecret(updated.id, updated)) throw new Error("凭据绑定检查失败，未切换邮箱")
  saveAccounts(loadAccounts().map(item => item.id === live.id ? updated : item))
  const confirmed = current()
  if (mailboxIdentity(confirmed, "") !== mailboxIdentity(updated, "")) throw new Error("收件邮箱保存失败")
  return confirmed
}

export async function fetchCloudMailWebsiteConfig(account: MailAccount): Promise<CloudMailWebsiteConfig> {
  const data = await request(account, "/api/setting/websiteConfig")
  return {
    domainList: Array.isArray(data?.domainList) ? data.domainList.map(String) : [],
    addVerifyOpen: Boolean(data?.addVerifyOpen),
    addEmailVerify: Number(data?.addEmailVerify ?? 0),
    r2Domain: text(data?.r2Domain),
  }
}

export async function createCloudMailAccount(account: MailAccount, email: string) {
  const data = await request(account, "/api/account/add", { method: "POST", body: JSON.stringify({ email: email.trim(), token: "" }) })
  return normalizeRemoteAccount(data)
}

export async function renameCloudMailAccount(account: MailAccount, remoteAccountId: number, name: string) {
  await request(account, "/api/account/setName", { method: "PUT", body: JSON.stringify({ accountId: remoteAccountId, name: name.trim() }) })
}

export async function setCloudMailAllReceive(account: MailAccount, remoteAccountId: number) {
  await request(account, "/api/account/setAllReceive", { method: "PUT", body: JSON.stringify({ accountId: remoteAccountId }) })
}

export async function pinCloudMailAccount(account: MailAccount, remoteAccountId: number) {
  await request(account, "/api/account/setAsTop", { method: "PUT", body: JSON.stringify({ accountId: remoteAccountId }) })
}

export async function deleteCloudMailAccount(account: MailAccount, remoteAccountId: number) {
  const origin = loadPrivateDeployment().origin
  const current = () => {
    const live = loadAccounts().find(item => item.id === account.id)
    if (!live || mailboxIdentity(live, origin) !== mailboxIdentity(account, origin) || loadPrivateDeployment().origin !== origin) throw new Error("邮箱连接已变化，请重新打开")
    return live
  }
  const before = current()
  const target = (await fetchCloudMailAccounts(before)).find(item => item.accountId === remoteAccountId)
  const live = current()
  if (!target || remoteAccountId === live.remoteAccountId || target.email.trim().toLowerCase() === (live.loginAddress ?? live.address).trim().toLowerCase()) throw new Error("不能删除登录主邮箱或当前收件邮箱")
  await request(live, `/api/account/delete?accountId=${remoteAccountId}`, { method: "DELETE" })
}

export async function fetchOlderAccountMessages(account: MailAccount, oldest?: MailMessage, known: MailMessage[] = [], collapseThreads = false): Promise<{ messages: MailMessage[]; hasMore: boolean; commit?: () => void }> {
  if (!account.enabled) return { messages: [], hasMore: false }
  const origin = loadPrivateDeployment().origin
  const scope = mailboxIdentity(account, origin)
  const rowKey = collapseThreads ? threadKey : undefined
  if (account.provider === "gmail") {
    const token = gmailNextPageTokens.get(scope)
    if (gmailPaginationStarted.has(scope) && !token) return { messages: [], hasMore: false }
    const result = await collectHistoryPages(account.id, known, token, async (cursor, knownIds) => {
      requireCurrentMailbox(account, origin)
      const page = await fetchGmailMessagesPage(account, cursor, knownIds)
      return { messages: page.messages, nextCursor: page.nextPageToken }
    }, rowKey, HISTORY_TARGET_ROWS, 1, 12)
    return { messages: result.messages, hasMore: result.hasMore, commit: () => {
      requireCurrentMailbox(account, origin)
      gmailPaginationStarted.add(scope)
      gmailNextPageTokens.set(scope, result.nextCursor)
    } }
  }
  const session = historyCursors.get(scope)
  if (session && !session.cursor) return { messages: [], hasMore: false }
  if (account.provider === "microsoft") {
    const result = await collectHistoryPages(account.id, known, session?.cursor, async cursor => {
      requireCurrentMailbox(account, origin)
      const page = await fetchMicrosoftMessagesPage(account, cursor)
      return { messages: page.messages, nextCursor: page.nextCursor }
    }, undefined, HISTORY_TARGET_ROWS, HISTORY_MAX_PAGES, 12)
    return { messages: result.messages, hasMore: result.hasMore, commit: () => {
      updateSyncAccount(account, origin, live => ({ ...live, syncState: { cursor: result.nextCursor, ended: !result.hasMore } }))
      historyCursors.set(scope, { cursor: result.nextCursor })
    } }
  }
  if (["qq", "netease163", "netease126", "yeah"].includes(account.provider)) {
    const identities = known.filter(message => message.accountId === account.id).map(message => /^(\d+):(\d+)$/.exec(message.id)).filter((item): item is RegExpExecArray => item !== null)
    const identity = oldest?.id.split(":")
    let uidValidity = session?.uidValidity || (identity?.length === 2 ? identity[0] : identities[0]?.[1])
    const initialUID = session?.cursor
    if (initialUID === "1") return { messages: [], hasMore: false }
    const result = await collectHistoryPages(account.id, known, initialUID, async cursor => {
      const live = requireCurrentMailbox(account, origin)
      const page = await fetchImapMessagesPage(account, { beforeUID: cursor, expectedUIDValidity: uidValidity })
      if (uidValidity && page.uidValidity && uidValidity !== page.uidValidity) throw new Error("邮箱历史标识已变化，请刷新收件箱")
      uidValidity = page.uidValidity || uidValidity
      if (page.hasMore && !page.nextBeforeUID) throw new Error("邮箱历史分页游标缺失")
      return { messages: page.messages.filter(m => !(live.deletedIds ?? []).includes(m.id)), nextCursor: page.hasMore && page.nextBeforeUID !== "1" ? page.nextBeforeUID : undefined }
    }, undefined, HISTORY_TARGET_ROWS, HISTORY_MAX_PAGES, 2)
    return { messages: result.messages, hasMore: result.hasMore, commit: () => {
      updateSyncAccount(account, origin, live => ({ ...live, qqBeforeUID: result.nextCursor, qqPaginationEnded: !result.hasMore, syncState: { cursor: result.nextCursor, ended: !result.hasMore, uidValidity } }))
      historyCursors.set(scope, { cursor: result.nextCursor, uidValidity })
    } }
  }
  if (account.provider !== "cloudmail") throw new Error("此邮箱暂不支持历史分页")
  if (!baseUrl(account) || !loadSecret(account.id) || !account.remoteAccountId) throw new Error("请先完成 Cloud Mail 登录")
  // Keep the existing Cloud Mail server page size; aggregate complete pages client-side.
  const result = await collectHistoryPages(account.id, known, session?.cursor || "9999999999", async cursor => {
    requireCurrentMailbox(account, origin)
    const params = new URLSearchParams({
      accountId: String(account.remoteAccountId), allReceive: String(account.allReceive ?? 0),
      emailId: cursor || "9999999999", timeSort: "0", size: "10", type: "0",
    })
    const data = await request(account, "/api/email/list?" + params.toString())
    const list = Array.isArray(data) ? data : data?.list
    if (!Array.isArray(list)) throw new Error("Cloud Mail 邮件列表格式异常")
    const messages = list.map((item: any, index: number) => normalizeMessage(item, account, index, account.r2Domain ?? ""))
    return { messages, nextCursor: messages.length >= 10 ? messages[messages.length - 1].id : undefined }
  })
  return { messages: result.messages, hasMore: result.hasMore, commit: () => {
    requireCurrentMailbox(account, origin)
    historyCursors.set(scope, { cursor: result.nextCursor })
  } }
}

export async function fetchAccountMessages(account: MailAccount, latestEmailId?: string, known: MailMessage[] = []): Promise<{ messages: MailMessage[]; resetAccount: boolean; removedIds?: string[]; historyId?: string; hasMore?: boolean; needsRefresh?: boolean; reconciliationError?: string; commit?: () => void }> {
  if (!account.enabled) return { messages: [], resetAccount: false }
  const origin = loadPrivateDeployment().origin
  const scope = mailboxIdentity(account, origin)
  if (account.provider === "gmail") {
    const previousHistory = loadGmailInboxHistoryId(account.id)
    const result = await syncGmailInbox(account, previousHistory, known)
    const rebase = result.rebasePagination ?? result.resetAccount
    const historyId = result.historyId && (result.historyId !== previousHistory || result.messages.length || result.removedIds.length) ? result.historyId : undefined
    return { ...result, historyId, hasMore: rebase ? Boolean(result.nextPageToken) : !gmailPaginationStarted.has(scope) || Boolean(gmailNextPageTokens.get(scope)), commit: () => {
      requireCurrentMailbox(account, origin)
      result.commit?.()
      if (rebase) {
        gmailPaginationStarted.add(scope)
        // The baseline head was accepted before committing this cursor.
        gmailNextPageTokens.set(scope, result.nextPageToken)
      }
    } }
  }
  if (account.provider === "microsoft") {
    const knownIds = new Set(known.filter(message => message.accountId === account.id).map(message => message.id))
    const first = await fetchMicrosoftMessagesPage(account, undefined, knownIds)
    const head = JSON.stringify([first.messages.map(message => message.id), Boolean(first.nextCursor)])
    const rebase = !known.length || !historyCursors.has(scope) || microsoftHeads.get(scope) !== head
    const messages = [...first.messages]
    let nextCursor = first.nextCursor
    // A changed head invalidates the old offset-based history position. Bridge
    // new mail back to a known row, or publish the unfinished bridge as history.
    const seen = new Set<string>()
    for (let count = 1; rebase && knownIds.size && nextCursor && count < HISTORY_MAX_PAGES && !messages.some(message => knownIds.has(message.id)); count++) {
      if (seen.has(nextCursor)) throw new Error("Microsoft 邮件分页游标重复")
      seen.add(nextCursor)
      requireCurrentMailbox(account, origin)
      const page = await fetchMicrosoftMessagesPage(account, nextCursor, knownIds)
      messages.push(...page.messages)
      nextCursor = page.nextCursor
      if (nextCursor && seen.has(nextCursor)) throw new Error("Microsoft 邮件分页游标重复")
    }
    const complete = rebase && !nextCursor
    const fetchedIds = new Set(messages.map(message => message.id))
    const reconciliation = reconciliationBatch(scope, known.filter(message => message.accountId === account.id && !fetchedIds.has(message.id)), 20)
    let reconciliationError: string | undefined
    let checked: { messages: MailMessage[]; removedIds: string[] } = { messages: [], removedIds: [] }
    if (!complete && reconciliation.batch.length && typeof reconcileMicrosoftMessages === "function") {
      try { checked = await reconcileMicrosoftMessages(account, reconciliation.batch) }
      catch (error) { reconciliationError = String((error as any)?.message ?? error) }
    }
    return { messages: [...new Map([...messages, ...checked.messages].map(message => [message.id, message])).values()], removedIds: checked.removedIds, reconciliationError, resetAccount: complete, hasMore: rebase ? Boolean(nextCursor) : Boolean(historyCursors.get(scope)?.cursor), commit: () => {
      requireCurrentMailbox(account, origin)
      if (!reconciliationError) reconciliation.commit()
      if (rebase) {
        updateSyncAccount(account, origin, live => ({ ...live, syncState: { cursor: nextCursor, ended: !nextCursor } }))
        historyCursors.set(scope, { cursor: nextCursor })
        microsoftHeads.set(scope, head)
      }
    } }
  }
  if (["qq", "netease163", "netease126", "yeah"].includes(account.provider)) {
    const identities = known.filter(message => message.accountId === account.id).map(message => /^(\d+):(\d+)$/.exec(message.id)).filter((item): item is RegExpExecArray => item !== null)
    const latestIdentity = identities.reduce<RegExpExecArray | undefined>((latest, item) => !latest || Number(item[2]) > Number(latest[2]) ? item : latest, undefined) || /^(\d+):(\d+)$/.exec(latestEmailId || "") || undefined
    const expected = latestIdentity?.[1] || account.syncState?.uidValidity
    const previousNewest = imapNewestUID.get(scope)
    const since = previousNewest && previousNewest.validity === expected && Number(previousNewest.uid) > Number(latestIdentity?.[2] || 0) ? previousNewest.uid : latestIdentity?.[2]
    let page = await fetchImapMessagesPage(account, since ? { sinceUID: since, expectedUIDValidity: expected } : undefined)
    const live = requireCurrentMailbox(account, origin)
    const mailboxChanged = Boolean(expected && page.uidValidity && expected !== page.uidValidity)
    if (page.messages.some(message => message.accountId !== account.id || !message.id.startsWith(page.uidValidity + ":"))) throw new Error("IMAP 邮件标识异常")
    const messages = [...page.messages]
    let continuation = page.hasMore
    let nextSince = page.nextSinceUID
    // Protocol-v2 since pagination is ascending and therefore contiguous.
    if (!mailboxChanged && page.queryMode === "since") {
      if (page.messages.some(message => Number(message.id.split(":")[1]) <= Number(since || 0))) throw new Error("IMAP 增量 UID 无效")
      for (let count = 1; continuation && count < HISTORY_MAX_PAGES; count++) {
        if (!nextSince || Number(nextSince) <= Number(since || 0)) throw new Error("IMAP 增量分页游标无效")
        const previous = nextSince
        requireCurrentMailbox(account, origin)
        page = await fetchImapMessagesPage(account, { sinceUID: previous, expectedUIDValidity: expected })
        if (page.queryMode !== "since" || page.uidValidity !== expected || page.messages.some(message => message.accountId !== account.id || !message.id.startsWith(expected + ":") || Number(message.id.split(":")[1]) <= Number(previous))) throw new Error("邮箱增量标识已变化，请刷新")
        if (page.nextSinceUID && Number(page.nextSinceUID) <= Number(previous)) throw new Error("IMAP 增量分页游标重复")
        messages.push(...page.messages)
        continuation = page.hasMore
        nextSince = page.nextSinceUID
      }
      if (continuation && !nextSince) throw new Error("IMAP 增量分页游标缺失")
    }
    // Legacy Worker ignored sinceUID. Rebase history to the fresh head if there
    // is no overlap, so the missing range can still be traversed after refresh.
    const knownIds = new Set(known.map(message => message.id))
    const legacyGap = Boolean(since && !page.queryMode && !mailboxChanged && page.hasMore && !messages.some(message => knownIds.has(message.id)))
    const rebase = mailboxChanged || (!known.length && page.queryMode !== "since") || legacyGap
    const newestUID = messages.reduce((max, message) => Math.max(max, Number(message.id.split(":")[1]) || 0), mailboxChanged ? 0 : Number(since || 0))
    const historicalCursor = rebase ? (page.hasMore && page.nextBeforeUID !== "1" ? page.nextBeforeUID : undefined) : historyCursors.get(scope)?.cursor
    const incomingIds = new Set(messages.map(message => message.id))
    const reconciliation = reconciliationBatch(scope, known.filter(message => message.accountId === account.id && message.id.startsWith(page.uidValidity + ":") && !incomingIds.has(message.id)), 100)
    let reconciliationError: string | undefined
    let checked: { messages: MailMessage[]; removedIds: string[] } = { messages: [], removedIds: [] }
    if (!mailboxChanged && !continuation && reconciliation.batch.length && typeof reconcileImapMessages === "function") {
      try { checked = await reconcileImapMessages(account, reconciliation.batch) }
      catch (error) { reconciliationError = String((error as any)?.message ?? error) }
    }
    return { messages: [...messages, ...checked.messages].filter(m => !(live.deletedIds ?? []).includes(m.id)), removedIds: checked.removedIds, reconciliationError, resetAccount: mailboxChanged, hasMore: rebase ? Boolean(historicalCursor) : historyCursors.has(scope) ? Boolean(historicalCursor) : true, needsRefresh: page.queryMode === "since" && continuation, commit: () => {
      const current = requireCurrentMailbox(account, origin)
      if (!continuation && !reconciliationError) reconciliation.commit()
      if (rebase) {
        updateSyncAccount(account, origin, a => ({ ...a, qqBeforeUID: historicalCursor, qqPaginationEnded: !historicalCursor, syncState: { cursor: historicalCursor, ended: !historicalCursor, uidValidity: page.uidValidity } }))
        historyCursors.set(scope, { cursor: historicalCursor, uidValidity: page.uidValidity })
      } else if (!current.syncState?.uidValidity && page.uidValidity) {
        updateSyncAccount(account, origin, a => ({ ...a, syncState: { ...a.syncState, uidValidity: page.uidValidity } }))
      }
      if (page.uidValidity && newestUID > 0) imapNewestUID.set(scope, { validity: page.uidValidity, uid: String(newestUID) })
      else if (mailboxChanged) imapNewestUID.delete(scope)
    } }
  }
  if (account.provider !== "cloudmail") throw new Error("此邮箱暂不支持同步")
  if (!baseUrl(account)) throw new Error("请先填写 Cloud Mail 服务地址")
  if (!loadSecret(account.id)) throw new Error("请编辑账号并登录 Cloud Mail")
  if (!account.remoteAccountId) throw new Error("账号缺少服务端 ID，请重新登录")

  const accountId = account.remoteAccountId
  const allReceive = account.allReceive ?? 0

  let r2Domain = account.r2Domain ?? ""
  if (account.r2Domain === undefined) {
    const websiteConfig = await fetchCloudMailWebsiteConfig(account).catch(() => undefined)
    if (websiteConfig) {
      requireCurrentMailbox(account, origin)
      r2Domain = websiteConfig.r2Domain ?? ""
      saveAccounts(loadAccounts().map(item => item.id === account.id ? { ...item, r2Domain } : item))
    }
  }
  function parsePage(data: any) {
    const list = Array.isArray(data) ? data : data?.list
    if (!Array.isArray(list) || list.some(item => !/^\d+$/.test(String(item?.emailId ?? "")) || !Number.isSafeInteger(Number(item.emailId)))) throw new Error("Cloud Mail 邮件列表标识异常")
    return list.map((item: any, index: number) => normalizeMessage(item, account, index, r2Domain)) as MailMessage[]
  }
  const pending = cloudMailCatchup.get(scope)
  let latest: MailMessage[] = []
  if (latestEmailId && !pending) {
    const params = new URLSearchParams({ accountId: String(accountId), allReceive: String(allReceive), emailId: latestEmailId, size: "10" })
    const data = await request(account, "/api/email/latest?" + params.toString()).catch(() => undefined)
    if (data !== undefined && data !== null) {
      latest = parsePage(data)
      if (latest.length < 10) return { messages: latest, resetAccount: false }
    }
  }
  // A full latest page does not establish that all arrivals were returned.
  // Walk the established inbox-list cursor from the head back to the previous
  // known boundary. Do not advance past an unaccepted page.
  const boundary = pending?.boundary ?? new Set(known.filter(m => m.accountId === account.id).map(m => m.id))
  let cursor = pending?.cursor ?? "9999999999"
  const collected = new Map<string, MailMessage>(latest.map(message => [message.id, message]))
  let remaining = false
  for (let i = 0; i < HISTORY_MAX_PAGES; i++) {
    requireCurrentMailbox(account, origin)
    const params = new URLSearchParams({ accountId: String(accountId), allReceive: String(allReceive), emailId: cursor, timeSort: "0", size: "10", type: "0" })
    const page = parsePage(await request(account, "/api/email/list?" + params.toString()))
    for (const message of page) collected.set(message.id, message)
    remaining = page.length >= 10 && boundary.size > 0 && !page.some(message => boundary.has(message.id))
    if (!remaining) break
    const next = page[page.length - 1].id
    if (Number(next) >= Number(cursor)) throw new Error("Cloud Mail 增量分页游标重复")
    cursor = next
  }
  return { messages: [...collected.values()], resetAccount: false, hasMore: true, needsRefresh: remaining, commit: () => {
    requireCurrentMailbox(account, origin)
    if (remaining) cloudMailCatchup.set(scope, { cursor, boundary })
    else cloudMailCatchup.delete(scope)
    historyCursors.delete(scope)
  } }
}

function requireRealMessageId(account: MailAccount, messageId: string) {
  if (!messageId || messageId.startsWith("notif-")) throw new Error("邮件标识无效，请刷新收件箱")
  if (["qq", "netease163", "netease126", "yeah"].includes(account.provider) && !/^\d+:\d+$/.test(messageId)) throw new Error("邮件缓存已过期，请刷新收件箱")
  if (account.provider === "cloudmail" && (!/^\d+$/.test(messageId) || !Number.isSafeInteger(Number(messageId)))) throw new Error("Cloud Mail 邮件标识无效")
}

export async function markMessageRead(account: MailAccount, messageId: string) {
  requireRealMessageId(account, messageId)
  switch (account.provider) {
    case "gmail": return markGmailMessageRead(account, messageId)
    case "microsoft": return markMicrosoftMessageRead(account, messageId)
    case "qq": case "netease163": case "netease126": case "yeah":
      return markImapMessageRead(account, messageId)
    case "cloudmail":
      await request(account, "/api/email/read", { method: "PUT", body: JSON.stringify({ emailIds: [Number(messageId)] }) })
      return
  }
}

export async function deleteMessage(account: MailAccount, messageId: string) {
  requireRealMessageId(account, messageId)
  switch (account.provider) {
    case "gmail": return trashGmailMessage(account, messageId)
    case "microsoft": return deleteMicrosoftMessage(account, messageId)
    case "cloudmail":
      await request(account, `/api/email/delete?emailIds=${encodeURIComponent(messageId)}`, { method: "DELETE" })
      return
    case "qq": case "netease163": case "netease126": case "yeah":
      await deleteImapMessage(account, messageId)
      // Only confirmed IMAP deletions enter the local exclusion list.
      const accounts = loadAccounts()
      const index = accounts.findIndex(item => item.id === account.id && item.provider === account.provider && item.address === account.address)
      if (index >= 0) {
        const deletedIds = accounts[index].deletedIds ?? []
        if (!deletedIds.includes(messageId)) {
          accounts[index] = { ...accounts[index], deletedIds: [...deletedIds, messageId].slice(-2000) }
          saveAccounts(accounts)
        }
      }
  }
}

// Share only requests for the same account and provider message ID.
export async function fetchSingleMessage(account: MailAccount, messageId: string, forceRefresh = false): Promise<MailMessage | null> {
  if (!account.enabled || !messageId || messageId.startsWith("notif-")) return null
  const origin = loadPrivateDeployment().origin
  account = requireCurrentMailbox(account, origin)
  if (!forceRefresh) {
    const cached = cachedMessage(account.id, messageId)
    if (cached) return cached
  }
  const key = singleMessageRequestKey(account, messageId)
  const existing = singleMessageRequests.get(key)
  if (existing) return existing
  const request = fetchSingleMessageFromProvider(account, messageId).then(message => {
    if (!message || message.accountId !== account.id || message.id !== messageId || !isMessageContentFull(message)) return null
    requireCurrentMailbox(account, origin)
    saveMessageContent(message)
    return message
  })
  singleMessageRequests.set(key, request)
  try { return await request }
  finally { if (singleMessageRequests.get(key) === request) singleMessageRequests.delete(key) }
}

function cachedMessage(accountId: string, messageId: string): MailMessage | null {
  const message = loadMessageSnapshot().find(item => !item.isPlaceholder && item.accountId === accountId && item.id === messageId)
  if (!message) return null
  const hydrated = loadMessageContent(message)
  return isMessageContentFull(hydrated) ? hydrated : null
}

async function fetchSingleMessageFromProvider(account: MailAccount, messageId: string): Promise<MailMessage | null> {
  switch (account.provider) {
    case "gmail": return fetchGmailMessageDetail(account, messageId)
    case "microsoft": return fetchMicrosoftMessageDetail(account, messageId)
    case "cloudmail": {
      const find = async (cursor: string, size: string) => {
        const params = new URLSearchParams({
          accountId: String(account.remoteAccountId),
          allReceive: String(account.allReceive ?? 0),
          emailId: cursor, timeSort: "0", size, type: "0",
        })
        const data = await request(account, `/api/email/list?${params.toString()}`)
        const list = Array.isArray(data) ? data : data?.list
        const raw = Array.isArray(list) ? list.find((item: any) => String(item.emailId ?? item.id ?? "") === messageId) : undefined
        return raw ? normalizeMessage(raw, account, 0, account.r2Domain ?? "") : null
      }
      const recent = await find("9999999999", "5")
      if (recent) return recent
      const numericId = Number(messageId)
      return /^\d+$/.test(messageId) && Number.isSafeInteger(numericId + 10) ? find(String(numericId + 10), "20") : null
    }
    case "qq":
    case "netease163":
    case "netease126":
    case "yeah": {
      const match = /^(\d+):(\d+)$/.exec(messageId)
      if (!match) return null
      const page = await fetchImapMessagesPage(account, { expectedUIDValidity: match[1], searchUID: match[2] })
      return page.messages.find(item => item.accountId === account.id && item.id === messageId) ?? null
    }
  }
}
