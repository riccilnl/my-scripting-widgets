import { GMAIL_OAUTH_RELAY, gmailOAuthConfigured } from "./gmail-config"
// 同一独占 Worker 提供固定供应商 IMAP 路由。
export const MAIL_GATEWAY = {
  get origin() { return GMAIL_OAUTH_RELAY.origin },
  get imapEnabled() { return gmailOAuthConfigured() },
}
export function imapGatewayConfigured() { return gmailOAuthConfigured() }
