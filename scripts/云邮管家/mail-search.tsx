import { Button, HStack, Image, List, Menu, Navigation, NavigationStack, Section, Spacer, Text, useEffect, useMemo, useRef, useState } from "scripting"
import type { MailAccount, MailMessage } from "./models"
import { compactMailMessage } from "./models"
import { searchGmailMessages, isGmailAuthorized } from "./gmail"
import { loadPrivateDeployment } from "./gmail-config"
import { requireCurrentMailbox } from "./mail-identity"
import { compareMessagesDescending } from "./mail-presentation"
import { collectSearchRange } from "./mail-pagination"
import { mailActionAllowed } from "./mail-action-policy"
import { MailRow, inboxSwipeActions, mailRowInsets } from "./mail-row"
import { applyUndoTransaction, preserveMailRows } from "./mail-list-state"
import { MailBatchToolbar, canPerformBatchAction } from "./mail-batch-toolbar"
import { showMailStatusDetails, useMailStatusOverlay } from "./mail-status-bar"
import { MessageDetail } from "./message-detail"
import { executeMailAction, executeMailBatch, mailMutationBusy, mailAccountMutationRevision, subscribeMailTransactions, subscribeMailIdle, messageKey, type MailAction, type MailUndo, undoMailAction } from "./mail-actions"

export function GmailSearchView({ query, accounts }: { query: string; accounts: MailAccount[] }) {
  const dismiss = Navigation.useDismiss()
  const [results, setResults] = useState<MailMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState("")
  const [actionError, setActionError] = useState("")
  const [actionNotice, setActionNotice] = useState<{ text: string } | null>(null)
  const [hasMore, setHasMore] = useState(true)
  const mounted = useRef(true)
  const busy = useRef(false)
  const opening = useRef(false)
  const cursors = useRef<Record<string, string | null | undefined>>({})
  const origin = useRef(loadPrivateDeployment().origin)
  const dirty = useRef(true)
  const [undoItems, setUndoItems] = useState<MailUndo[]>([])
  const [selection, setSelection] = useState<string[] | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState("")
  const [batchResult, setBatchResult] = useState<{ text: string; error: boolean } | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const actionLock = useRef(false)
  const acceptedDepth = useRef<Record<string, number>>({})
  const invalidAccounts = useRef(new Set(accounts.map(account => account.id)))
  const accountEpochs = useRef(new Map<string, number>())
  const searchErrors = useRef(new Map<string, string>())
  const [unverifiedIds, setUnverifiedIds] = useState<string[]>([])
  const verificationPending = unverifiedIds.length > 0
  function publishVerification() { setUnverifiedIds([...invalidAccounts.current].sort()) }
  const batchLock = useRef(false)
  const undoLock = useRef(false)

  const currentAccount = (account: MailAccount) => {
    try { return requireCurrentMailbox(account, origin.current).provider === "gmail" && isGmailAuthorized(account.id) }
    catch { return false }
  }

  async function loadPage(mode: "auto" | "more" = "auto") {
    if (!mounted.current || busy.current) return
    if (mailMutationBusy() || batchLock.current) { dirty.current = true; setLoading(true); return }
    busy.current = true
    setLoading(true)
    dirty.current = false
    publishVerification()
    const reconciling = invalidAccounts.current.size > 0
    const active = accounts.filter(a => (reconciling && mode !== "more" ? invalidAccounts.current.has(a.id) : !invalidAccounts.current.has(a.id) && cursors.current[a.id] !== null) && currentAccount(a))
    for (const account of accounts) if (!currentAccount(account)) searchErrors.current.set(account.id, account.name + "：邮箱连接不可用")
    try {
      await Promise.allSettled(active.map(async account => {
        try {
          const replay = invalidAccounts.current.has(account.id)
          const revision = mailAccountMutationRevision(account.id)
          const epoch = accountEpochs.current.get(account.id) ?? 0
          const requestCurrent = () => mounted.current && revision === mailAccountMutationRevision(account.id) && epoch === (accountEpochs.current.get(account.id) ?? 0) && currentAccount(account)
          const range = await collectSearchRange(replay ? Math.max(1, acceptedDepth.current[account.id] || 0) : 1,
            replay ? undefined : cursors.current[account.id] ?? undefined,
            cursor => searchGmailMessages(account, query, cursor),
            message => message.accountId === account.id && message.provider === "gmail" && Boolean(message.id) && !message.isPlaceholder && !message.id.startsWith("notif-"),
            requestCurrent)
          if (!range || !requestCurrent()) {
            if (mounted.current && currentAccount(account)) {
              invalidAccounts.current.add(account.id)
              publishVerification()
              dirty.current = true
            }
            return
          }
          const received = range.messages.map(message => compactMailMessage(message))
          // Replace the verified account's previously loaded range atomically;
          // do not merge stale rows into the authoritative result after a mutation.
          setResults(previous => preserveMailRows(previous, [...new Map([...(replay ? previous.filter(m => m.accountId !== account.id) : previous), ...received].map(message => [messageKey(message), message])).values()].sort(compareMessagesDescending)))
          acceptedDepth.current[account.id] = replay ? range.pages : (acceptedDepth.current[account.id] || 0) + range.pages
          cursors.current[account.id] = range.cursor ?? null
          invalidAccounts.current.delete(account.id)
          searchErrors.current.delete(account.id)
          if (mounted.current) publishVerification()
        } catch (error) {
          invalidAccounts.current.add(account.id)
          searchErrors.current.set(account.id, account.name + "：" + String((error as any)?.message ?? error))
          if (mounted.current) publishVerification()
        }
      }))
      if (!mounted.current) return
      const liveIds = new Set(accounts.filter(currentAccount).map(account => account.id))
      setResults(previous => preserveMailRows(previous, previous.filter(message => liveIds.has(message.accountId))))
      for (const id of [...invalidAccounts.current]) if (!liveIds.has(id)) invalidAccounts.current.delete(id)
      publishVerification()
      setHasMore(accounts.some(account => liveIds.has(account.id) && !invalidAccounts.current.has(account.id) && cursors.current[account.id] !== null))
      setStatus([...searchErrors.current.values()].join("；"))
    } finally {
      busy.current = false
      if (mounted.current) { setLoading(false); if (dirty.current && !opening.current && !mailMutationBusy() && !batchLock.current) setTimeout(() => { void loadPage() }, 0) }
    }
  }

  useEffect(() => {
    mounted.current = true
    void loadPage()
    return () => { mounted.current = false }
  }, [])

  useEffect(() => subscribeMailTransactions(changes => {
    const accepted = changes.filter(change => accounts.some(a => a.id === change.message.accountId && currentAccount(a)))
    if (!accepted.length) return
    const byKey = new Map(accepted.map(change => [messageKey(change.message), change]))
    for (const id of new Set(accepted.map(change => change.message.accountId))) {
      invalidAccounts.current.add(id)
      accountEpochs.current.set(id, (accountEpochs.current.get(id) ?? 0) + 1)
    }
    publishVerification()
    dirty.current = true
    // Gmail query membership is server-defined (including in:trash and OR).
    // Update confirmed labels but retain rows until the loaded range is replayed.
    setResults(items => preserveMailRows(items, items.map(item => {
      const change = byKey.get(messageKey(item))
      return change ? { ...item, unread: change.message.unread, labelIds: change.message.labelIds } : item
    })))
    setUndoItems(items => applyUndoTransaction(items, accepted))
  }), [])
  useEffect(() => subscribeMailIdle(() => { if (dirty.current && !opening.current && !batchLock.current) void loadPage() }), [])
  async function performAction(message: MailMessage, action: MailAction) {
    if (batchLock.current || actionLock.current || opening.current || invalidAccounts.current.has(message.accountId)) { setActionError("搜索结果正在更新，请稍后重试"); return }
    const current = results.find(item => messageKey(item) === messageKey(message))
    if (!current || !mailActionAllowed(current, action)) return
    const account = accounts.find(a => a.id === current.accountId && currentAccount(a))
    if (!account) { setActionError("邮箱连接不可用"); return }
    actionLock.current = true
    setActionBusy(true)
    setActionError("")
    setActionNotice(null)
    setBatchResult(null)
    try { await executeMailAction(account, current, action); setActionError(""); setActionNotice({ text: action === "trash" ? "已移入垃圾箱" : action === "archive" ? "已归档" : "邮件操作完成" }) }
    catch (error) { setActionError(`操作失败：${String((error as any)?.message ?? error)}`) }
    finally { actionLock.current = false; if (mounted.current) setActionBusy(false) }
  }
  const eligible = useMemo(() => results.filter(message => !unverifiedIds.includes(message.accountId) && mailActionAllowed(message, "read")), [results, unverifiedIds])
  const visibleKeys = useMemo(() => new Set(results.filter(message => mailActionAllowed(message, "read")).map(messageKey)), [results])
  const selectedKeys = useMemo(() => new Set((selection ?? []).filter(key => visibleKeys.has(key))), [selection, visibleKeys])
  const accountsById = useMemo(() => new Map(accounts.map(account => [account.id, account])), [accounts])
  const visibleSelection = useMemo(() => selection === null ? null : selection.filter(key => visibleKeys.has(key)), [selection, visibleKeys])
  const batchSelected = useMemo(() => {
    const keys = new Set(visibleSelection ?? [])
    return results.filter(message => keys.has(messageKey(message)))
  }, [results, visibleSelection])
  const selectedUnverified = batchSelected.filter(message => unverifiedIds.includes(message.accountId)).length
  const allSelected = eligible.length > 0 && eligible.every(message => selectedKeys.has(messageKey(message)))

  useEffect(() => { if (!loading && !batchBusy && selection !== null && visibleSelection!.length !== selection.length) setSelection(visibleSelection) }, [selection, visibleSelection, loading, batchBusy])
  async function performBatch(action: MailAction) {
    if (batchLock.current || actionLock.current || opening.current || !visibleSelection?.length) return
    // Capture the selected rows and account scope before the first await.
    const selected = [...batchSelected]
    const verified = selected.filter(message => !invalidAccounts.current.has(message.accountId))
    const blocked = selected.filter(message => invalidAccounts.current.has(message.accountId))
    const batchAccounts = accounts.filter(currentAccount)
    if (!canPerformBatchAction(verified, action)) return
    batchLock.current = true
    setBatchBusy(true)
    setBatchProgress("正在处理 0/" + verified.length)
    setActionError("")
    setActionNotice(null)
    setBatchResult(null)
    try {
      const result = await executeMailBatch(batchAccounts, verified, action, (done, total) => setBatchProgress((action === "trash" ? "正在删除 " : "正在处理 ") + done + "/" + total))
      setSelection([...blocked.map(messageKey), ...result.failures.map(item => messageKey(item.message))])
      setActionNotice(null)
      setActionError("")
      const skippedNames = [...new Set(blocked.map(message => accountsById.get(message.accountId)?.name || "邮箱"))]
      setBatchResult({ text: `成功 ${result.successes.length} 封，失败 ${result.failures.length} 封${blocked.length ? `，未核实跳过 ${blocked.length} 封（${skippedNames.join("、")}）` : ""}${result.failures.length ? "：" + result.failures.map(item => (accountsById.get(item.message.accountId)?.name || "邮箱") + "：" + item.error).join("；") : ""}`, error: result.failures.length > 0 || blocked.length > 0 })
    } catch (error) {
      setBatchResult({ text: `批量操作失败：${String((error as any)?.message ?? error)}`, error: true })
    } finally {
      batchLock.current = false
      setBatchBusy(false)
      setBatchProgress("")
      if (dirty.current) void loadPage()
    }
  }
  async function open(message: MailMessage) {
    if (selection !== null) {
      if (batchLock.current || actionLock.current || (!selectedKeys.has(messageKey(message)) && (invalidAccounts.current.has(message.accountId) || !mailActionAllowed(message, "read")))) return
      const key = messageKey(message)
      setSelection(items => items?.includes(key) ? items.filter(item => item !== key) : [...(items ?? []), key])
      return
    }
    const account = accounts.find(a => a.id === message.accountId && currentAccount(a))
    if (!account) { setActionError("邮箱连接不可用"); return }
    if (opening.current || batchLock.current || actionLock.current || invalidAccounts.current.has(message.accountId)) return
    opening.current = true
    try { await Navigation.present(<NavigationStack><MessageDetail message={message} account={account} /></NavigationStack>) }
    catch (error) { if (mounted.current) setActionError(String((error as any)?.message ?? error)) }
    finally { opening.current = false; if (dirty.current) void loadPage() }
  }

  async function undoLatest() {
      if (undoLock.current || actionLock.current || batchLock.current || !undoItems.length) return
      actionLock.current = true
      setActionBusy(true)
      setActionError("")
      setActionNotice(null)
      setBatchResult(null)
      undoLock.current = true
      const item = undoItems[undoItems.length - 1]
      try { await undoMailAction(item); setUndoItems(items => items.filter(value => value !== item)); setActionError(""); setActionNotice({ text: "已撤销" }) }
      catch (error) { setActionError(`撤销失败：${String((error as any)?.message ?? error)}`) }
      finally { undoLock.current = false; actionLock.current = false; if (mounted.current) setActionBusy(false) }
  }

  const rowRevision = useMemo(() => ({ selection, selectedKeys, accountsById }), [selection, selectedKeys, accountsById])
  const interactionLocked = batchBusy || actionBusy
  const rowActions = useRef({ performAction, open })
  rowActions.current = { performAction, open }
  const resultRows = useMemo(() => results.map(message => <HStack key={messageKey(message)} spacing={8} listRowInsets={mailRowInsets} listRowSeparatorTint="separator"
        {...inboxSwipeActions(message, selection !== null || interactionLocked || unverifiedIds.includes(message.accountId), 1, { action: (item, action) => rowActions.current.performAction(item, action), open: item => rowActions.current.open(item), select: () => {} })}>
        {selection !== null ? <Button action={() => rowActions.current.open(message)} buttonStyle="plain" disabled={interactionLocked || ((!visibleKeys.has(messageKey(message)) || unverifiedIds.includes(message.accountId)) && !selectedKeys.has(messageKey(message)))}><Image systemName={selectedKeys.has(messageKey(message)) ? "checkmark.circle.fill" : "circle"} foregroundStyle="systemBlue" /></Button> : null}
        <Button action={() => rowActions.current.open(message)} buttonStyle="plain" disabled={batchBusy || actionBusy || (unverifiedIds.includes(message.accountId) && !(selection !== null && selectedKeys.has(messageKey(message)))) || (selection !== null && !visibleKeys.has(messageKey(message)))} frame={{ maxWidth: "infinity", alignment: "leading" }}><MailRow message={message} selecting={selection !== null} accountName={accounts.length > 1 ? accountsById.get(message.accountId)?.address : undefined} /></Button>
      </HStack>), [results, rowRevision, interactionLocked, batchBusy, actionBusy, unverifiedIds, visibleKeys, accounts.length])
  const statusBarProps = {
    status: batchBusy ? batchProgress || "正在批量处理邮件…" : actionBusy ? "正在处理邮件…" : loading ? (verificationPending ? "正在核对搜索结果…" : "正在搜索…") : status || "已加载 " + results.length + " 封邮件",
    statusError: !loading && Boolean(status), busy: loading || batchBusy || actionBusy,
    feedback: actionError || actionNotice?.text || batchResult?.text, feedbackError: Boolean(actionError || batchResult?.error), feedbackRevision: actionNotice ?? batchResult,
    undoCount: undoItems.length, undoKey: undoItems.length ? messageKey(undoItems[undoItems.length - 1].message) : "",
    onUndo: undoLatest, undoDisabled: batchBusy || actionBusy,
  }
  const statusOverlay = useMailStatusOverlay(statusBarProps)
  return <List overlay={statusOverlay} navigationTitle={selection !== null ? "已选择 " + batchSelected.length + " 封" : "搜索邮件"} navigationBarTitleDisplayMode="inline" listStyle="plain" listSectionSpacing="compact" toolbar={{ bottomBar: selection !== null ? <MailBatchToolbar messages={batchSelected.filter(message => !unverifiedIds.includes(message.accountId))} busy={interactionLocked} onAction={performBatch} /> : undefined,
    topBarLeading: selection !== null ? <Button title={(allSelected || (!eligible.length && batchSelected.length)) ? "取消全选" : "全选"} action={() => { if (!batchLock.current && !actionLock.current) setSelection(allSelected || (!eligible.length && batchSelected.length) ? [] : eligible.map(messageKey)) }} disabled={interactionLocked || (!eligible.length && !batchSelected.length)} /> : <Menu title="更多" systemImage="ellipsis.circle">
      <Button title="选择邮件" systemImage="checkmark.circle" action={() => { if (!batchLock.current && !actionLock.current) setSelection([]) }} disabled={interactionLocked} />
      <Button title="重新搜索" systemImage="arrow.clockwise" disabled={loading || batchBusy || actionBusy} action={() => { if (batchLock.current || actionLock.current || busy.current) return; dirty.current = true; invalidAccounts.current = new Set(accounts.map(a => a.id)); publishVerification(); acceptedDepth.current = {}; void loadPage() }} />
      <Button title="邮件状态" systemImage="info.circle" action={() => showMailStatusDetails(statusBarProps)} />
      {undoItems.length ? <Button title={"撤销最近操作 (" + undoItems.length + ")"} systemImage="arrow.uturn.backward" action={undoLatest} disabled={batchBusy} /> : null}
    </Menu>, topBarTrailing: selection !== null ? <Button title="取消" action={() => { if (!batchLock.current && !actionLock.current) setSelection(null) }} disabled={interactionLocked} /> : <Button title="完成" action={dismiss} disabled={batchBusy || actionBusy} /> }}>

    <Section>
      <HStack spacing={8}><Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" /><Text font="subheadline">{query}</Text><Spacer /></HStack>
      <Text font="caption" foregroundStyle="secondaryLabel">搜索 {accounts.length} 个 Gmail 账号，包含已归档邮件</Text>
    </Section>
    <Section header={<Text>{results.length ? `已加载 ${results.length} 封邮件` : "搜索结果"}</Text>}>
      {resultRows}
      {verificationPending && !loading ? <Text font="caption" foregroundStyle="secondaryLabel">{selectedUnverified ? "已选 " + selectedUnverified + " 封邮件尚未核实；批量操作仅处理已核实的邮件，未核实项保留。" : "部分邮箱搜索结果尚未核实；其他邮箱仍可操作。"}</Text> : null}
      {!loading && !results.length && !status ? <Text foregroundStyle="secondaryLabel">没有匹配的邮件</Text> : null}
      {verificationPending && !loading ? <Button title="重试未核实邮箱" action={() => loadPage()} disabled={batchBusy || actionBusy} /> : null}
      {hasMore && !loading ? <Button title="加载更多结果" action={() => loadPage("more")} disabled={batchBusy || actionBusy} /> : null}
    </Section>
  </List>
}
