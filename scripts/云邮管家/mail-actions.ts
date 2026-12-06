import type { MailAccount, MailMessage } from "./models"
import { deleteMessage, markMessageRead } from "./api"
import { changeGmailTrash, fetchGmailMessageLabels, modifyGmailLabels } from "./gmail"
import { requireCurrentMailbox } from "./mail-identity"
import { loadPrivateDeployment } from "./gmail-config"
import { mailActionAllowed } from "./mail-action-policy"

export type MailAction = "read" | "unread" | "star" | "unstar" | "archive" | "trash"
export type MailChange = { message: MailMessage; removed: boolean; action: MailAction | "undo"; undo?: MailUndo }
export type MailUndo = { message: MailMessage; account: MailAccount; origin: string; action: "archive" | "trash"; expectedLabels: string[] }
export type MailActionResult = { change: MailChange; undo?: MailUndo }
const listeners = new Set<(change: MailChange) => void>()
const transactionListeners = new Set<(changes: readonly MailChange[]) => void>()
const idleListeners = new Set<() => void>()
const locks = new Set<string>()
let revision = 0
const accountRevisions = new Map<string, number>()
export const mailAccountMutationRevision = (accountId: string) => accountRevisions.get(accountId) ?? 0
function bumpAccountRevision(accountId: string) { accountRevisions.set(accountId, mailAccountMutationRevision(accountId) + 1) }
let batchDepth = 0
export const messageKey = (message: Pick<MailMessage, "accountId" | "id">) => JSON.stringify([message.accountId, message.id])
export const mailMutationRevision = () => revision
export const mailMutationBusy = () => locks.size !== 0 || batchDepth !== 0
export function subscribeMailChanges(listener: (change: MailChange) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function subscribeMailTransactions(listener: (changes: readonly MailChange[]) => void) {
  transactionListeners.add(listener)
  return () => { transactionListeners.delete(listener) }
}
export function subscribeMailIdle(listener: () => void) {
  idleListeners.add(listener)
  return () => { idleListeners.delete(listener) }
}
function publishTransaction(changes: readonly MailChange[]) {
  if (!changes.length) return
  for (const listener of transactionListeners) { try { listener(changes) } catch (error) { console.error(error) } }
  for (const change of changes) for (const listener of listeners) { try { listener(change) } catch (error) { console.error(error) } }
}
function publish(change: MailChange) { publishTransaction([change]) }
async function guarded<T>(account: MailAccount, message: MailMessage, origin: string, operation: (live: MailAccount) => Promise<T>): Promise<T> {
  if (!message.id || message.isPlaceholder || message.id.startsWith("notif-") || message.accountId !== account.id || message.provider !== account.provider) throw new Error("邮件标识或账号无效")
  const key = messageKey(message)
  if (locks.has(key)) throw new Error("该邮件正在处理")
  const live = requireCurrentMailbox(account, origin)
  locks.add(key)
  bumpAccountRevision(account.id)
  revision++
  try {
    return await operation(live)
  } finally {
    locks.delete(key)
    bumpAccountRevision(account.id)
    revision++
    if (!mailMutationBusy()) for (const listener of idleListeners) { try { listener() } catch (error) { console.error(error) } }
  }
}
function withLabels(message: MailMessage, labels: string[]): MailMessage {
  return { ...message, labelIds: labels, unread: labels.includes("UNREAD") }
}
export function executeMailAction(account: MailAccount, message: MailMessage, action: MailAction): Promise<MailActionResult> {
  return executeMailActionAtOrigin(account, message, action, loadPrivateDeployment().origin)
}
async function executeMailActionAtOrigin(account: MailAccount, message: MailMessage, action: MailAction, origin: string, emit: (change: MailChange) => void = publish): Promise<MailActionResult> {
  if (!mailActionAllowed(message, action)) return Promise.reject(new Error("当前邮件状态不支持该操作"))
  return guarded(account, message, origin, async live => {
    let updated = message, undo: MailUndo | undefined
    if (live.provider === "gmail") {
      // All Gmail mutation entrances enforce the same current folder policy.
      const before = withLabels(message, await fetchGmailMessageLabels(live, message.id))
      requireCurrentMailbox(live, origin)
      const old = before.labelIds ?? []
      if (old.includes("TRASH")) throw new Error("邮件已在垃圾箱，请刷新后重试")
      const add: string[] = [], remove: string[] = []
      if (action === "read") remove.push("UNREAD")
      if (action === "unread") add.push("UNREAD")
      if (action === "star") add.push("STARRED")
      if (action === "unstar") remove.push("STARRED")
      if (action === "archive") remove.push("INBOX")
      const labels = action === "trash" ? await changeGmailTrash(live, message.id, true) : await modifyGmailLabels(live, message.id, add, remove)
      updated = withLabels(before, labels)
      if ((action === "archive" && old.includes("INBOX")) || (action === "trash" && !old.includes("TRASH"))) {
        undo = { account: live, message: before, origin, action, expectedLabels: labels }
      }
    } else if (action === "read") {
      await markMessageRead(live, message.id)
      updated = { ...message, unread: false }
    } else if (action === "trash") {
      await deleteMessage(live, message.id)
    } else throw new Error("此邮箱暂不支持该操作")
    requireCurrentMailbox(live, origin)
    const change: MailChange = { message: updated, removed: action === "trash", action, undo }
    emit(change)
    return { change, undo }
  })
}
export async function undoMailAction(token: MailUndo): Promise<MailChange> {
  return guarded(token.account, token.message, token.origin, async live => {
    const labels = await fetchGmailMessageLabels(live, token.message.id)
    // Refuse to undo a stale token after another client already changed folder state.
    for (const label of ["INBOX", "TRASH", "SPAM"]) if (labels.includes(label) !== token.expectedLabels.includes(label)) throw new Error("邮件所在文件夹已变化，无法安全撤销")
    requireCurrentMailbox(live, token.origin)
    let result = labels
    if (token.action === "trash" && result.includes("TRASH")) {
      result = await changeGmailTrash(live, token.message.id, false)
      // Record the confirmed intermediate result so a failed second step can be retried safely.
      token.expectedLabels = result
      requireCurrentMailbox(live, token.origin)
    }
    const old = token.message.labelIds ?? []
    const add = ["INBOX", "SPAM"].filter(label => old.includes(label) && !result.includes(label))
    const remove = ["INBOX", "SPAM"].filter(label => !old.includes(label) && result.includes(label))
    if (add.length || remove.length) {
      try { result = await modifyGmailLabels(live, token.message.id, add, remove) }
      catch (error) {
        requireCurrentMailbox(live, token.origin)
        publish({ message: withLabels(token.message, result), removed: result.includes("TRASH"), action: "undo", undo: token })
        throw new Error(`撤销尚未完成，已恢复部分服务端状态：${String((error as any)?.message ?? error)}`)
      }
    }
    requireCurrentMailbox(live, token.origin)
    const change: MailChange = { message: withLabels(token.message, result), removed: false, action: "undo" }
    publish(change)
    return change
  })
}
export async function executeMailBatch(accounts: MailAccount[], messages: MailMessage[], action: MailAction, onProgress?: (completed: number, total: number) => void) {
  const unique = [...new Map(messages.map(message => [messageKey(message), message])).values()]
  const successes: MailActionResult[] = [], failures: { message: MailMessage; error: string }[] = []
  // Freeze the deployment for the entire batch, not independently for each message.
  const origin = loadPrivateDeployment().origin
  // Sequential requests avoid provider quota spikes; failures never stop later accounts.
  const accepted: MailChange[] = []
  batchDepth++
  revision++
  try {
  for (const message of unique) {
    try {
      const account = accounts.find(a => a.id === message.accountId && a.provider === message.provider)
      if (!account) throw new Error("邮箱账号不可用")
      successes.push(await executeMailActionAtOrigin(account, message, action, origin, change => accepted.push(change)))
    } catch (error) { failures.push({ message, error: String((error as any)?.message ?? error) }) }
    try { onProgress?.(successes.length + failures.length, unique.length) } catch (error) { console.error(error) }
  }
  return { successes, failures }
  } finally {
    publishTransaction(accepted)
    batchDepth--
    revision++
    if (!mailMutationBusy()) for (const listener of idleListeners) { try { listener() } catch (error) { console.error(error) } }
  }
}
