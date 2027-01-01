// 多账号登录核心逻辑：纯函数，不依赖 Scripting 运行时，便于单测。
// 形态对齐 DuoPanel：一个服务下多个身份（pane），每个身份一份隔离登录态，
// 关闭后身份保留，再打开时恢复登录，不用重新登录。

export interface Service {
  id: string
  name: string
  url: string
  createdAt: number
}

export interface Identity {
  id: string
  serviceId: string
  label: string
  createdAt: number
  lastOpenedAt: number | null
  closedAt: number | null
  hasSession: boolean
}

export interface State {
  version: 1
  services: Service[]
  identities: Identity[]
}

export interface StoredCookie {
  name: string
  value: string
  domain: string
  path: string
  isSecure: boolean
  isHTTPOnly: boolean
  isSessionOnly: boolean
  expiresAt: number | null
}

export interface OriginStorage {
  origin: string
  local: Record<string, string>
  session: Record<string, string>
}

export interface SessionSnapshot {
  version: 1
  savedAt: number
  cookies: StoredCookie[]
  storage: OriginStorage[]
}

export function emptyState(): State {
  return { version: 1, services: [], identities: [] }
}

export function makeId(prefix: string, now: number, rand: number): string {
  return prefix + "-" + now.toString(36) + "-" + Math.floor(rand * 0xffffffff).toString(36)
}

// 规范化用户输入的网址：没写协议时补 https://，只允许 http/https。
export function normalizeServiceUrl(input: string): string {
  const raw = String(input || "").trim()
  if (!raw) throw new Error("请填写网址")
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) ? raw : "https://" + raw
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new Error("网址格式不对：" + raw)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("只支持 http/https 网址")
  }
  if (!url.hostname) throw new Error("网址缺少域名：" + raw)
  return url.href
}

export function defaultServiceName(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null
}

// 读取持久化状态：坏记录隔离丢弃，不让一条坏数据拖垮整个列表。
export function parseState(raw: unknown): State {
  if (!isRecord(raw)) return emptyState()
  const services: Service[] = []
  if (Array.isArray(raw.services)) {
    for (const s of raw.services) {
      if (!isRecord(s)) continue
      if (typeof s.id !== "string" || typeof s.name !== "string" || typeof s.url !== "string") continue
      services.push({ id: s.id, name: s.name, url: s.url, createdAt: num(s.createdAt) ?? 0 })
    }
  }
  const serviceIds = new Set(services.map(s => s.id))
  const identities: Identity[] = []
  if (Array.isArray(raw.identities)) {
    for (const i of raw.identities) {
      if (!isRecord(i)) continue
      if (typeof i.id !== "string" || typeof i.serviceId !== "string" || typeof i.label !== "string") continue
      if (!serviceIds.has(i.serviceId)) continue
      identities.push({
        id: i.id,
        serviceId: i.serviceId,
        label: i.label,
        createdAt: num(i.createdAt) ?? 0,
        lastOpenedAt: num(i.lastOpenedAt),
        closedAt: num(i.closedAt),
        hasSession: i.hasSession === true,
      })
    }
  }
  return { version: 1, services, identities }
}

export function identitiesOf(state: State, serviceId: string): Identity[] {
  return state.identities
    .filter(i => i.serviceId === serviceId)
    .sort((a, b) => a.createdAt - b.createdAt)
}

export function nextIdentityLabel(state: State, serviceId: string): string {
  const used = new Set(identitiesOf(state, serviceId).map(i => i.label))
  let n = 1
  while (used.has("账号 " + n)) n++
  return "账号 " + n
}

export function addService(state: State, name: string, urlInput: string, now: number, rand: number): Service {
  const url = normalizeServiceUrl(urlInput)
  const service: Service = {
    id: makeId("svc", now, rand),
    name: name.trim() || defaultServiceName(url),
    url,
    createdAt: now,
  }
  state.services.push(service)
  return service
}

export function addIdentity(state: State, serviceId: string, label: string, now: number, rand: number): Identity {
  if (!state.services.some(s => s.id === serviceId)) throw new Error("服务不存在")
  const identity: Identity = {
    id: makeId("idn", now, rand),
    serviceId,
    label: label.trim() || nextIdentityLabel(state, serviceId),
    createdAt: now,
    lastOpenedAt: null,
    closedAt: null,
    hasSession: false,
  }
  state.identities.push(identity)
  return identity
}

// 删除单个身份，返回被删身份（调用方据此清钥匙串里的登录态）。
export function removeIdentity(state: State, identityId: string): Identity | null {
  const index = state.identities.findIndex(i => i.id === identityId)
  if (index < 0) return null
  return state.identities.splice(index, 1)[0]
}

// 删除服务及其全部身份，返回被删身份列表。
export function removeService(state: State, serviceId: string): Identity[] {
  const removed = state.identities.filter(i => i.serviceId === serviceId)
  state.identities = state.identities.filter(i => i.serviceId !== serviceId)
  state.services = state.services.filter(s => s.id !== serviceId)
  return removed
}

export function touchOpened(state: State, identityId: string, now: number): void {
  const identity = state.identities.find(i => i.id === identityId)
  if (identity) identity.lastOpenedAt = now
}

export function touchClosed(state: State, identityId: string, now: number, hasSession: boolean): void {
  const identity = state.identities.find(i => i.id === identityId)
  if (identity) {
    identity.closedAt = now
    identity.hasSession = hasSession
  }
}

// 把 WebView 返回的 cookie 变成可 JSON 持久化的形态；已过期的直接丢弃。
export function serializeCookies(cookies: unknown, now: number): StoredCookie[] {
  if (!Array.isArray(cookies)) return []
  const out: StoredCookie[] = []
  for (const c of cookies) {
    if (!isRecord(c)) continue
    if (typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string") continue
    let expiresAt: number | null = null
    const rawExpires = c.expiresDate
    if (rawExpires instanceof Date) expiresAt = rawExpires.getTime()
    else if (typeof rawExpires === "string" || typeof rawExpires === "number") {
      const parsed = new Date(rawExpires).getTime()
      expiresAt = Number.isFinite(parsed) ? parsed : null
    }
    if (expiresAt !== null && expiresAt <= now) continue
    out.push({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: typeof c.path === "string" && c.path ? c.path : "/",
      isSecure: c.isSecure === true,
      isHTTPOnly: c.isHTTPOnly === true,
      isSessionOnly: c.isSessionOnly === true,
      expiresAt,
    })
  }
  return out
}

// 恢复时转回 setCookie 需要的形态；会话 cookie 不带过期时间。
export function cookieForRestore(cookie: StoredCookie): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    isSecure: cookie.isSecure,
    isHTTPOnly: cookie.isHTTPOnly,
    isSessionOnly: cookie.isSessionOnly || cookie.expiresAt === null,
  }
  if (cookie.expiresAt !== null && !cookie.isSessionOnly) {
    out.expiresDate = new Date(cookie.expiresAt)
  }
  return out
}

const MAX_STORAGE_BYTES = 512 * 1024

function sanitizeRecord(raw: unknown, budget: { left: number }): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") continue
    const size = key.length + value.length
    if (size > budget.left) continue
    budget.left -= size
    out[key] = value
  }
  return out
}

// 清洗页面 localStorage/sessionStorage 快照，超限的条目丢弃而不是整份失败。
export function sanitizeStorage(raw: unknown): OriginStorage[] {
  if (!Array.isArray(raw)) return []
  const budget = { left: MAX_STORAGE_BYTES }
  const out: OriginStorage[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.origin !== "string" || !item.origin) continue
    const local = sanitizeRecord(item.local, budget)
    const session = sanitizeRecord(item.session, budget)
    if (Object.keys(local).length || Object.keys(session).length) {
      out.push({ origin: item.origin, local, session })
    }
  }
  return out
}

export function parseSnapshot(raw: string | null): SessionSnapshot | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    return {
      version: 1,
      savedAt: num(parsed.savedAt) ?? 0,
      cookies: serializeCookies(
        Array.isArray(parsed.cookies)
          ? parsed.cookies.map((c: Record<string, unknown>) => ({
              ...c,
              expiresDate: typeof c.expiresAt === "number" ? new Date(c.expiresAt) : null,
            }))
          : [],
        0,
      ),
      storage: sanitizeStorage(parsed.storage),
    }
  } catch {
    return null
  }
}

export function snapshotHasSession(snapshot: SessionSnapshot | null): boolean {
  if (!snapshot) return false
  if (snapshot.cookies.length > 0) return true
  return snapshot.storage.some(
    s => Object.keys(s.local).length > 0 || Object.keys(s.session).length > 0,
  )
}

export function formatTime(ts: number | null): string {
  if (!ts) return ""
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, "0")
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
}

export function identityStatus(identity: Identity): string {
  if (!identity.hasSession) return "尚未登录，打开后登录一次即可保存"
  if (identity.closedAt) return "已保存登录态 · 关闭于 " + formatTime(identity.closedAt)
  return "已保存登录态"
}
