import assert from "node:assert/strict"
import {
  addIdentity, addService, cookieForRestore, emptyState, identitiesOf,
  identityStatus, nextIdentityLabel, normalizeServiceUrl, parseSnapshot,
  parseState, removeIdentity, removeService, sanitizeStorage,
  serializeCookies, snapshotHasSession, touchClosed,
} from "../core.ts"

let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log("ok - " + name)
}

check("网址规范化补 https 且拒绝非 http", () => {
  assert.equal(normalizeServiceUrl("example.com"), "https://example.com/")
  assert.equal(normalizeServiceUrl(" http://a.b/c "), "http://a.b/c")
  assert.throws(() => normalizeServiceUrl("ftp://a.b"))
  assert.throws(() => normalizeServiceUrl(""))
})

check("服务与身份增删互不影响", () => {
  const state = emptyState()
  const svc = addService(state, "", "chat.example.com", 1000, 0.1)
  assert.equal(svc.name, "chat.example.com")
  const a = addIdentity(state, svc.id, "", 1001, 0.2)
  const b = addIdentity(state, svc.id, "小号", 1002, 0.3)
  assert.equal(a.label, "账号 1")
  assert.equal(nextIdentityLabel(state, svc.id), "账号 2")
  assert.equal(identitiesOf(state, svc.id).length, 2)
  touchClosed(state, a.id, 2000, true)
  assert.match(identityStatus(a), /已保存登录态/)
  assert.match(identityStatus(b), /尚未登录/)
  assert.equal(removeIdentity(state, a.id).id, a.id)
  assert.equal(identitiesOf(state, svc.id).length, 1)
  const removed = removeService(state, svc.id)
  assert.equal(removed.length, 1)
  assert.equal(state.services.length, 0)
})

check("坏状态记录被隔离丢弃", () => {
  const state = parseState({
    services: [{ id: "s1", name: "A", url: "https://a.b/", createdAt: 1 }, { bad: true }],
    identities: [
      { id: "i1", serviceId: "s1", label: "账号 1", createdAt: 2, hasSession: true },
      { id: "i2", serviceId: "missing", label: "孤儿", createdAt: 3 },
    ],
  })
  assert.equal(state.services.length, 1)
  assert.equal(state.identities.length, 1)
  assert.equal(state.identities[0].hasSession, true)
})

check("cookie 序列化丢弃过期并可恢复", () => {
  const now = 1_700_000_000_000
  const cookies = serializeCookies([
    { name: "sid", value: "x", domain: ".example.com", path: "/", isSecure: true, isHTTPOnly: true, isSessionOnly: false, expiresDate: new Date(now + 86400000) },
    { name: "old", value: "y", domain: "example.com", path: "/", expiresDate: new Date(now - 1000) },
    { name: "tmp", value: "z", domain: "example.com", isSessionOnly: true, expiresDate: null },
    { bad: true },
  ], now)
  assert.deepEqual(cookies.map(c => c.name), ["sid", "tmp"])
  const restored = cookieForRestore(cookies[0])
  assert.equal(restored.isSessionOnly, false)
  assert.ok(restored.expiresDate instanceof Date)
  assert.equal(cookieForRestore(cookies[1]).isSessionOnly, true)
})

check("页面存储清洗与快照往返", () => {
  const storage = sanitizeStorage([
    { origin: "https://example.com", local: { token: "abc", n: 3 }, session: {} },
    { origin: "", local: { x: "y" } },
  ])
  assert.equal(storage.length, 1)
  assert.deepEqual(storage[0].local, { token: "abc" })
  const snapshot = parseSnapshot(JSON.stringify({
    version: 1, savedAt: 5,
    cookies: [{ name: "sid", value: "x", domain: "example.com", path: "/", isSecure: true, isHTTPOnly: true, isSessionOnly: false, expiresAt: 9999999999999 }],
    storage,
  }))
  assert.equal(snapshotHasSession(snapshot), true)
  assert.equal(snapshot.cookies[0].expiresAt, 9999999999999)
  assert.equal(parseSnapshot("not json"), null)
  assert.equal(snapshotHasSession(null), false)
})

console.log("CORE_TEST_PASS " + passed)
