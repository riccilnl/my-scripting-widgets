import { GMAIL_OAUTH_RELAY, gmailOAuthConfigured } from "./gmail-config"
export const MICROSOFT_OAUTH = {
  get origin() { return GMAIL_OAUTH_RELAY.origin },
  get clientSecret() { return GMAIL_OAUTH_RELAY.clientSecret },
  get enabled() { return gmailOAuthConfigured() },
}
export function microsoftOAuthConfigured() { return gmailOAuthConfigured() }
