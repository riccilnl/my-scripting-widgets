// A full refresh supersedes narrower continuations. A narrow request never
// expands to other accounts. Take only when the inbox can start a new round.
export function createInboxRefreshQueue() {
  let all = false
  const accounts = new Set<string>()
  return {
    enqueue(ids?: Iterable<string>) {
      if (ids === undefined) { all = true; accounts.clear() }
      else if (!all) for (const id of ids) accounts.add(id)
    },
    get pending() { return all || accounts.size > 0 },
    take(): Set<string> | undefined {
      const result = all ? undefined : new Set(accounts)
      all = false
      accounts.clear()
      return result
    },
  }
}
