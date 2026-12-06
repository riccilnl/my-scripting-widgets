import type { MailAccount } from "./models"
import { loadAccounts } from "./store"
import { loadPrivateDeployment } from "./gmail-config"
export function mailboxIdentity(account: MailAccount, origin: string): string {
  return JSON.stringify([account.id, account.provider, account.address.trim().toLowerCase(), account.baseUrl ?? "", account.inboxPath ?? "", account.remoteAccountId ?? null, account.provider === "cloudmail" ? (account.allReceive ?? 0) : null, account.oauthRelayUrl ?? "", origin, ...(account.provider === "cloudmail" && account.loginAddress && account.loginAddress.trim().toLowerCase() !== account.address.trim().toLowerCase() ? [account.loginAddress.trim().toLowerCase()] : [])])
}
export function requireCurrentMailbox(account: MailAccount, origin: string): MailAccount {
  const live = loadAccounts().find(a => a.id === account.id)
  if (!live?.enabled || mailboxIdentity(live, loadPrivateDeployment().origin) !== mailboxIdentity(account, origin)) throw new Error("邮箱配置已变化，请刷新后重试")
  return live
}
