export type Provider = "cloudmail" | "gmail" | "microsoft" | "qq" | "netease163" | "netease126" | "yeah"

export type MailAccount = {
  id: string
  provider: Provider
  name: string
  address: string
  // Cloud Mail login identity is independent of the selected receiving mailbox.
  loginAddress?: string
  baseUrl?: string
  inboxPath?: string
  remoteAccountId?: number
  allReceive?: number
  r2Domain?: string
  oauthRelayUrl?: string
  gmailHistoryId?: string
  qqBeforeUID?: string
  qqPaginationEnded?: boolean
  deletedIds?: string[]
  syncState?: { cursor?: string; ended?: boolean; uidValidity?: string }
  enabled: boolean
}

export type GmailOAuthSecret = {
  version: 1
  relaySecret: string
  credential?: OAuthCredential
}

export type CloudMailRemoteAccount = {
  accountId: number
  email: string
  name: string
  status: number
  latestEmailTime?: string | null
  createTime?: string | null
  allReceive: number
  sort: number
}

export type CloudMailWebsiteConfig = {
  domainList: string[]
  addVerifyOpen: boolean
  addEmailVerify?: number
  r2Domain?: string
}

export type MailMessage = {
  id: string
  accountId: string
  provider: Provider
  from: string
  to?: string
  subject: string
  preview: string
  body: string
  date: string
  unread: boolean
  verificationCode?: string
  html?: string
  attachments?: MailAttachment[]
  hasAttachments?: boolean
  threadId?: string
  historyId?: string
  labelIds?: string[]
  unsubscribeUrl?: string
  unsubscribeOneClick?: boolean
  contentCached?: boolean
  bodyIsPreview?: boolean
  isPlaceholder?: boolean
}

// List state never needs complete MIME bodies. Keep the verified row metadata,
// including verification codes and attachment presence; hydrate only on demand.
export function compactMailMessage(message: MailMessage, contentCached = Boolean(message.contentCached)): MailMessage {
  const preview = typeof message.preview === "string" ? message.preview.slice(0, 240) : ""
  return {
    ...message,
    preview,
    body: preview || (typeof message.body === "string" ? message.body.slice(0, 240) : ""),
    html: undefined,
    attachments: undefined,
    hasAttachments: Boolean(message.hasAttachments || message.attachments?.length),
    bodyIsPreview: true,
    contentCached,
  }
}

export type MailAttachment = {
  id: string
  filename: string
  mimeType: string
  size: number
  key: string
  url?: string
}

export const providerName = (provider: Provider) =>
  provider === "cloudmail" ? "Cloud Mail" : provider === "gmail" ? "Gmail" : provider === "microsoft" ? "Microsoft 365" : provider === "qq" ? "QQ 邮箱" : provider === "netease163" ? "网易 163" : provider === "netease126" ? "网易 126" : "Yeah 邮箱"

export const providerIcon = (provider: Provider) =>
  provider === "cloudmail" ? "cloud.fill" : provider === "gmail" ? "g.circle.fill" : provider === "microsoft" ? "m.circle.fill" : provider === "qq" ? "q.circle.fill" : "envelope.fill"

export const providerColor = (provider: Provider) =>
  provider === "cloudmail" ? "systemGreen" : provider === "gmail" ? "systemRed" : provider === "microsoft" ? "systemBlue" : provider === "qq" ? "systemBlue" : "systemOrange"

export function stripEmailSignature(text: string): string {
  if (!text) return ""
  return text
    .replace(/(?:^|\n|\s*)(?:--\s*(?:\r?\n|$)|——\s*(?:\r?\n|$))?(?:发自我的\s*(?:iPhone|iPad|手机|移动设备)|从我的\s*(?:iPhone|iPad|手机)\s*发[送件]|Sent from my\s*(?:iPhone|iPad|mobile|Galaxy|Android)|Sent from Mail for Windows|发自\s*(?:网易邮箱大师|网易企业邮|QQ邮箱手机客户端)|使用\s*QQ邮箱\s*发送)[\s\S]*$/i, "")
    .trim()
}

/**
 * 智能判定邮件候选对象与目标特征（ID、主题、发件人）是否匹配
 * 特别兼顾“无主题”/“（无主题）”/空主题的等价归一化，发件人昵称/邮箱模糊比对与临时占位 ID 映射
 */

