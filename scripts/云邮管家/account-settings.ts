import type { MailAccount } from "./models"
import { providerName } from "./models"
import { loadAccounts, saveAccounts } from "./store"
import { mailboxIdentity } from "./mail-identity"
import { loadPrivateDeployment } from "./gmail-config"
import { detachBackgroundPushAccount } from "./background-push"

// A connection can have multiple native editor routes alive at once.
// Share the lifecycle lock by account ID, not by component instance.
const accountOperations = new Set<string>()
export function accountOperationBusy(accountId: string) { return accountOperations.has(accountId) }
export async function withAccountOperation<T>(accountId: string, operation: () => Promise<T>): Promise<T> {
  if (accountOperationBusy(accountId)) throw new Error("此邮箱连接正在处理，请稍后重试")
  accountOperations.add(accountId)
  try { return await operation() }
  finally { accountOperations.delete(accountId) }
}

export function accountSettingsChanged(account: MailAccount, name: string, enabled: boolean) {
  return (name.trim() || providerName(account.provider)) !== account.name || enabled !== account.enabled
}

// Unlike mail operations, editing is also permitted on disabled accounts.
export function requireEditableAccount(initial: MailAccount, origin: string): MailAccount {
  const current = loadAccounts().find(account => account.id === initial.id)
  if (!current || mailboxIdentity(current, loadPrivateDeployment().origin) !== mailboxIdentity(initial, origin)) throw new Error("邮箱连接已变化，请返回后重新编辑")
  return current
}

export async function saveExistingAccountSettings(initial: MailAccount, origin: string, name: string, enabled: boolean) {
  const normalized = name.trim() || providerName(initial.provider)
  const check = () => {
    const live = requireEditableAccount(initial, origin)
    if ((live.name !== initial.name && live.name !== normalized) || (live.enabled !== initial.enabled && live.enabled !== enabled)) throw new Error("账号设置已变化，请返回后重新编辑")
    return live
  }
  let live = check()
  if (live.name === normalized && live.enabled === enabled) return live
  if (live.enabled && !enabled) {
    await detachBackgroundPushAccount(live.id)
    live = check()
  }
  const accounts = [...loadAccounts()]
  const index = accounts.findIndex(account => account.id === live.id)
  if (index < 0) throw new Error("原账号已删除")
  accounts[index] = { ...live, name: normalized, enabled }
  saveAccounts(accounts)
  const confirmed = requireEditableAccount(initial, origin)
  if (confirmed.name !== normalized || confirmed.enabled !== enabled) throw new Error("账号设置保存失败")
  return confirmed
}
