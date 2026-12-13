import assert from "node:assert/strict"
import test from "node:test"
import { createInboxRefreshQueue } from "../mail-sync-queue.ts"
test("continuations stay scoped and deduplicate", () => {
  const q = createInboxRefreshQueue()
  assert.equal(q.pending, false)
  q.enqueue(["a"]); q.enqueue(["a", "b"])
  assert.equal(q.pending, true)
  assert.deepEqual([...q.take()], ["a", "b"])
  assert.equal(q.pending, false)
})
test("full refresh supersedes narrow work in either order", () => {
  const q = createInboxRefreshQueue()
  q.enqueue(["a"]); q.enqueue(); q.enqueue(["b"])
  assert.equal(q.take(), undefined)
  assert.equal(q.pending, false)
  q.enqueue(); q.enqueue(["c"])
  assert.equal(q.take(), undefined)
})
test("requests received in a new round are not consumed by an old selection", () => {
  const q = createInboxRefreshQueue()
  q.enqueue(["a"]); const first = q.take()
  q.enqueue(["b"])
  assert.deepEqual([...first], ["a"])
  assert.deepEqual([...q.take()], ["b"])
})
