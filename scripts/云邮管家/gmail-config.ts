// 单所有者部署：服务地址和独立密钥由用户在本机配置，不随脚本分发。
const DEPLOYMENT_KEY = "cloud_mail_manager.private_deployment.v1"
type PrivateDeployment = { origin: string; clientSecret: string }
export function loadPrivateDeployment(): PrivateDeployment {
  try {
    const saved = JSON.parse(Keychain.get(DEPLOYMENT_KEY) || "{}")
    return { origin: typeof saved.origin === "string" ? saved.origin : "", clientSecret: typeof saved.clientSecret === "string" ? saved.clientSecret : "" }
  } catch { return { origin: "", clientSecret: "" } }
}
export function savePrivateDeployment(origin: string, clientSecret: string) {
  const url = new URL(origin.trim())
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("请填写独占 Worker 的 HTTPS 根地址")
  const secret = clientSecret.trim()
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error("请输入独立生成的 64 位十六进制 RELAY_CLIENT_SECRET")
  if (!Keychain.set(DEPLOYMENT_KEY, JSON.stringify({ origin: url.origin, clientSecret: secret }), { accessibility: "first_unlock_this_device" })) throw new Error("私有部署配置保存失败")
}
export const GMAIL_OAUTH_RELAY = {
  get origin() { return loadPrivateDeployment().origin },
  get clientSecret() { return loadPrivateDeployment().clientSecret },
}
export function gmailOAuthConfigured() {
  const config = loadPrivateDeployment()
  return /^https:\/\//i.test(config.origin) && /^[a-f0-9]{64}$/i.test(config.clientSecret)
}
