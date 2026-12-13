import assert from "node:assert/strict"
import test from "node:test"
globalThis.Storage = { get: () => undefined, set: () => true }
const { fitGmailSyncBatch, GmailQuotaError } = await import("../gmail-quota.ts")
const batch = [20, 60, 20, 60]
const localCheck = limit => units => { if (units > limit) throw new GmailQuotaError(Date.now() + 1000) }
test("uses the whole batch when quota permits", () => assert.deepEqual(fitGmailSyncBatch(batch, x => x, localCheck(160)), batch))
test("fits the largest contiguous prefix", () => {
  assert.deepEqual(fitGmailSyncBatch(batch, x => x, localCheck(100)), [20, 60, 20])
  assert.deepEqual(fitGmailSyncBatch(batch, x => x, localCheck(79)), [20])
})
test("cannot fit a single request and respects server cooldown", () => {
  assert.throws(() => fitGmailSyncBatch(batch, x => x, localCheck(19)), GmailQuotaError)
  let calls = 0
  assert.throws(() => fitGmailSyncBatch(batch, x => x, () => { calls++; throw new GmailQuotaError(Date.now() + 1000, true) }), GmailQuotaError)
  assert.equal(calls, 1)
})
test("empty history needs no quota check", () => assert.deepEqual(fitGmailSyncBatch([], x => x, () => assert.fail()), []))
