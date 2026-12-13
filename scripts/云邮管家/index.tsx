import { deliverPagesAsReady } from "./mail-pagination"
import { createInboxRefreshQueue } from "./mail-sync-queue"
import { AppEvents, Button, HStack, Image, List, Menu, Navigation, NavigationStack, Notification, ProgressView, Script, Section, Spacer, Text, VStack, useEffect, useMemo, useRef, useState } from "scripting"
import { fetchAccountMessages, fetchOlderAccountMessages } from "./api"
import { isGmailAuthorized } from "./gmail"
import { isMicrosoftAuthorized } from "./microsoft"
import type { MailAccount, MailMessage } from "./models"
import { compactMailMessage, providerIcon, providerName } from "./models"
import { loadAccounts, loadMessageContent, saveMessageContents, loadMessageSnapshot, loadSecret, restoreAccountsFromICloud, removeAccountMessageSnapshot } from "./store"
import { imapGatewayConfigured } from "./mail-gateway-config"
import { gmailOAuthConfigured, loadPrivateDeployment } from "./gmail-config"
import { compareMessagesAscending, compareMessagesDescending, messageTimestamp } from "./mail-presentation"
import { groupInbox, mailboxDisplayNames } from "./mail-inbox"
import { MailRow, inboxSwipeActions, mailRowInsets } from "./mail-row"
import { mailActionAllowed } from "./mail-action-policy"
import { applyInboxTransaction, applyUndoTransaction, preserveMailRows, equalValue } from "./mail-list-state"
import { MailBatchToolbar, canPerformBatchAction } from "./mail-batch-toolbar"
import { showMailStatusDetails, useMailStatusOverlay } from "./mail-status-bar"
import { GmailSearchView } from "./mail-search"
import { broadcastRealMessageToDetail, scheduleMessageSnapshot } from "./mail-ui-state"
import { executeMailAction, executeMailBatch, mailMutationBusy, mailMutationRevision, messageKey, subscribeMailTransactions, subscribeMailIdle, undoMailAction, type MailAction, type MailUndo } from "./mail-actions"
import { MessageDetail, ThreadView } from "./message-detail"
import { aggregateThreads, summarizeThread, threadKey } from "./mail-thread"
import { mailboxIdentity, requireCurrentMailbox } from "./mail-identity"
import { AccountsView } from "./account-views"

const scriptEntryAt = Date.now()
let inboxRefreshInFlight = false
let inboxPaginationInFlight = false
const inboxRefreshQueue = createInboxRefreshQueue()
let lastForegroundRefreshAt = 0
let lastNotificationHandledAt = 0

function isNotificationSignal(query?: Record<string, unknown>, notifObj?: any): boolean {
  // Only detect a wake-up signal. Never parse arbitrary push/URL fields as mail.
  const hasQuery = Boolean(query && ["accountId", "messageId", "subject", "preview", "from", "provider", "body", "html", "code"].some(key => Object.prototype.hasOwnProperty.call(query, key)))
  const hasNotification = Boolean(notifObj?.request?.content || notifObj?.userInfo || notifObj?.action || notifObj?.body || notifObj?.title)
  return hasQuery || hasNotification
}

function isAccountReady(account: MailAccount) {
  if (!account.enabled) return false
  if (["qq", "netease163", "netease126", "yeah"].includes(account.provider) && !imapGatewayConfigured()) return false
  return Boolean(account.provider === "gmail" ? isGmailAuthorized(account.id) : account.provider === "microsoft" ? isMicrosoftAuthorized(account.id) : loadSecret(account.id, account))
}

function MainView() {
  const initialAccounts = useMemo(() => loadAccounts(), [])
  const startupCache = useMemo(() => {
    const started = Date.now()
    const snapshot = loadMessageSnapshot()
    return { snapshot, milliseconds: Date.now() - started }
  }, [])
  const initialSnapshot = startupCache.snapshot
  const firstListAppear = useRef<number | null>(null)
  const lastHistoryStats = useRef<{ mailbox: string; messages: number; rows: number; fetchMs: number; mergeMs: number; totalMs: number; firstDeliveryMs?: number } | null>(null)
  const refreshErrors = useRef(new Map<string, string>())
  const refreshStats = useRef<{ rounds: number; accountCalls: number; last?: { accounts: number; updates: number; removed: number; totalMs: number; firstCommitMs?: number } }>({ rounds: 0, accountCalls: 0 })
  const visibleAccounts = useMemo(() => initialAccounts.filter(isAccountReady), [initialAccounts])
  const visibleSnapshot = useMemo(() => {
    const raw = initialSnapshot.filter(message => visibleAccounts.some(a => a.id === message.accountId && a.provider === message.provider))
    return raw.filter(message => !message.isPlaceholder && !message.id.startsWith("notif-") &&
      (!["qq", "netease163", "netease126", "yeah"].includes(message.provider) || message.id.includes(":")))
  }, [initialSnapshot, visibleAccounts])

  // 通知仅作为同步信号，不直接构造邮件。
  const initialNotifPayload = useMemo(() => {
    const query = Script.queryParameters as Record<string, any> | undefined
    const notifObj = (Notification as any)?.current || (Script as any).notificationInfo
    return isNotificationSignal(query, notifObj)
  }, [])

  const initialMessagesList = useMemo(() => {
    const list = visibleAccounts.length ? visibleSnapshot : []
    if (initialNotifPayload) {
      lastNotificationHandledAt = Date.now()
    }
    return list
  }, [visibleAccounts, visibleSnapshot, initialNotifPayload])

  const [accounts, setAccounts] = useState(visibleAccounts)
  const [messages, setMessages] = useState<MailMessage[]>(initialMessagesList)
  const messagesRef = useRef(messages)
  const mailboxScopes = useRef(new Map(initialAccounts.map(account => [account.id, mailboxIdentity(account, loadPrivateDeployment().origin)])))
  function commitMessages(next: MailMessage[], historyUpdates?: Record<string, string | null>, requireSnapshot = false) {
    const origin = loadPrivateDeployment().origin
    const currentScopes = new Map(loadAccounts().filter(account => account.enabled).map(account => [account.id, mailboxIdentity(account, origin)]))
    const safe = next.filter(message => mailboxScopes.current.get(message.accountId) === currentScopes.get(message.accountId) && currentScopes.has(message.accountId))
    const stable = preserveMailRows(messagesRef.current, safe)
    const persisted = stable === messagesRef.current && !historyUpdates ? true : scheduleMessageSnapshot(stable, historyUpdates)
    if (requireSnapshot && !persisted) return false
    if (stable !== messagesRef.current) {
      messagesRef.current = stable
      setMessages(stable)
    }
    return persisted
  }
  const [selection, setSelection] = useState<string[] | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState("")
  const [batchResult, setBatchResult] = useState<{ text: string; error: boolean } | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const actionLock = useRef(false)
  const copyLock = useRef(false)
  const batchLock = useRef(false)
  const [undoItems, setUndoItems] = useState<MailUndo[]>([])
  const undoLock = useRef(false)
  const [verificationToast, setVerificationToast] = useState<MailMessage | null>(null)
  const appLaunchTime = useMemo(() => Date.now(), [])
  const shownVerificationCodes = useRef(new Set<string>())
  const knownMessageIds = useMemo(() => new Set(initialMessagesList.map(messageKey)), [initialMessagesList])

  // 验证码气泡在 8 秒后自动淡出消失，避免长期遮挡收件箱顶部
  useEffect(() => {
    if (!verificationToast) return
    const timer = setTimeout(() => {
      setVerificationToast(null)
    }, 8000)
    return () => clearTimeout(timer)
  }, [verificationToast])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [historyFeedback, setHistoryFeedback] = useState("")
  const lastAutoHistory = useRef("")
  const lastAutoHistoryAt = useRef(0)
  const [accountHasMore, setAccountHasMore] = useState<Record<string, boolean>>(() => Object.fromEntries(initialAccounts.map(account => [account.id, true])))
  const [syncVersion, setSyncVersion] = useState(0)
  const [searchText, setSearchText] = useState("")
  const [searchPresented, setSearchPresented] = useState(false)
  const [activeSearch, setActiveSearch] = useState("")
  const [selectedMailbox, setSelectedMailbox] = useState("all")
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [smartInbox, setSmartInbox] = useState(() => Storage.get("cloud_mail_manager.smart_inbox.v1") !== false)
  const [starredOnly, setStarredOnly] = useState(false)
  const [status, setStatus] = useState(initialAccounts.length ? (initialSnapshot.length ? "正在后台更新" : "正在同步邮件") : "尚未添加邮箱账号")
  const openingMessage = useRef(false)
  const [actionFeedback, setActionFeedback] = useState<{ text: string; error: boolean } | null>(null)
  useEffect(() => {
    if (!actionFeedback || actionFeedback.error || actionBusy) return
    const timer = setTimeout(() => setActionFeedback(current => current === actionFeedback ? null : current), 4000)
    return () => clearTimeout(timer)
  }, [actionFeedback, actionBusy])
  function reportAction(text: string, error = false) { setBatchResult(null); setActionFeedback({ text, error }) }
  const searchableMessages = useMemo(() => messages.map(message => ({
    message,
    text: [message.from, message.to, message.subject, message.preview, message.verificationCode]
      .filter(Boolean)
      .join("\n")
      .toLocaleLowerCase(),
  })), [messages])
  const selectedMailboxAccount = accounts.find(a => a.id === selectedMailbox)
  const effectiveMailboxId = selectedMailboxAccount?.id ?? "all"
  useEffect(() => { if (selectedMailbox !== "all" && !selectedMailboxAccount) setSelectedMailbox("all") }, [selectedMailbox, selectedMailboxAccount])
  const displayedMailbox = useRef(effectiveMailboxId)
  displayedMailbox.current = effectiveMailboxId
  const mailboxNames = useMemo(() => mailboxDisplayNames(accounts), [accounts])
  const selectedMailboxName = mailboxNames.get(effectiveMailboxId) || "所有邮箱"
  const gmailSearchAccounts = accounts.filter(a => a.provider === "gmail" && (effectiveMailboxId === "all" || a.id === effectiveMailboxId))
  const effectiveStarredOnly = starredOnly && gmailSearchAccounts.length > 0
  useEffect(() => { if (starredOnly && !effectiveStarredOnly) setStarredOnly(false) }, [starredOnly, effectiveStarredOnly])
  function changeMailbox(id: string) {
    if (batchLock.current || actionLock.current) return
    setSelectedMailbox(id)
    setSelection(null)
    setHistoryFeedback("")
    if (id !== "all" && !accounts.some(a => a.id === id && a.provider === "gmail")) setStarredOnly(false)
  }
  const filteredMessages = useMemo(() => {
    const list = activeSearch
      ? searchableMessages.filter(item => item.text.includes(activeSearch)).map(item => item.message)
      : messages
    return list.filter(item => (effectiveMailboxId === "all" || item.accountId === effectiveMailboxId) && (!unreadOnly || item.unread) && (!effectiveStarredOnly || item.labelIds?.includes("STARRED"))).sort((a, b) => compareMessagesDescending(a, b))
  }, [messages, searchableMessages, activeSearch, effectiveMailboxId, unreadOnly, effectiveStarredOnly])
  // A batch may never include messages outside the currently visible filter.
  const visibleKeys = useMemo(() => new Set(filteredMessages.map(messageKey)), [filteredMessages])
  const visibleSelection = useMemo(() => selection === null ? null : selection.filter(key => visibleKeys.has(key)), [selection, visibleKeys])
  useEffect(() => { if (!batchBusy && selection !== null && visibleSelection!.length !== selection.length) setSelection(visibleSelection) }, [selection, filteredMessages, batchBusy])
  const [threaded, setThreaded] = useState(() => Storage.get("cloud_mail_manager.threads.v1") !== false)
  const threadGroups = useMemo(() => aggregateThreads(filteredMessages, true), [filteredMessages])
  const threadSummaries = useMemo(() => new Map(Array.from(threadGroups, ([key, items]) => [key, summarizeThread(items)])), [threadGroups])
  const selecting = selection !== null
  const batchSelected = useMemo(() => {
    const keys = new Set(visibleSelection ?? [])
    return filteredMessages.filter(message => keys.has(messageKey(message)))
  }, [filteredMessages, visibleSelection])
  const allSelected = filteredMessages.length > 0 && batchSelected.length === filteredMessages.length

  const displayMessages = useMemo(() => threaded && !selecting ? [...threadGroups.values()].map(items => items[0]) : filteredMessages, [threaded, selecting, threadGroups, filteredMessages])
  const isSmartGrouping = smartInbox && !activeSearch && !effectiveStarredOnly
  const groups = useMemo(() => groupInbox(displayMessages, isSmartGrouping), [displayMessages, isSmartGrouping])
  const unreadCount = useMemo(() => messages.filter(item => item.unread && (effectiveMailboxId === "all" || item.accountId === effectiveMailboxId)).length, [messages, effectiveMailboxId])
  const accountsById = useMemo(() => new Map(accounts.map(account => [account.id, account])), [accounts])
  const selectedKeys = useMemo(() => new Set(selection ?? []), [selection])
  const canLoadMore = accounts.some(a => (effectiveMailboxId === "all" || a.id === effectiveMailboxId) && accountHasMore[a.id] !== false)
  const autoHistoryKey = JSON.stringify([effectiveMailboxId, messages.length])
  const autoPrefetchKeys = useMemo(() => new Set(displayMessages.slice(-6).map(messageKey)), [displayMessages])
  const rowRevision = useMemo(() => ({ selectedKeys, selecting, threaded, threadSummaries, accountsById, effectiveMailboxId, isSmartGrouping, autoPrefetchKeys }), [selectedKeys, selecting, threaded, threadSummaries, accountsById, effectiveMailboxId, isSmartGrouping, autoPrefetchKeys])

  function prefetchHistory() {
    if (Date.now() - lastAutoHistoryAt.current < 20000 || lastAutoHistory.current === autoHistoryKey || !syncVersion || !canLoadMore || loading || loadingMore || activeSearch || unreadOnly || effectiveStarredOnly || selection !== null || !filteredMessages.length || inboxRefreshInFlight || inboxPaginationInFlight || mailMutationBusy() || batchLock.current) return
    lastAutoHistory.current = autoHistoryKey
    lastAutoHistoryAt.current = Date.now()
    void loadMore()
  }

  useEffect(() => {
    const normalized = searchText.trim().toLocaleLowerCase()
    const timer = setTimeout(() => setActiveSearch(normalized), normalized ? 80 : 220)
    return () => clearTimeout(timer)
  }, [searchText])



  const isCurrentAccount = (account: MailAccount) => {
    try { return isAccountReady(requireCurrentMailbox(account, loadPrivateDeployment().origin)) }
    catch { return false }
  }

  function prepareListMessages(verified: MailMessage[]) {
    // saveMessageContents itself excludes previews. Reuse any full body already
    // fetched for verification rather than downloading it again in the detail view.
    const savedBodies = saveMessageContents(verified)
    broadcastRealMessageToDetail(verified)
    return verified.map(message => {
      const cached = savedBodies.has(messageKey(message)) || Boolean(message.contentCached)
      // Gmail, Graph and IMAP now support exact message-detail retrieval. Cloud Mail
      // retains full content until its detail API contract is independently verified.
      return message.provider !== "cloudmail" ? compactMailMessage(message, cached) : message
    })
  }

  const applyIncomingMessages = (account: MailAccount, incoming: MailMessage[], resetAccount: boolean, removedIds: string[] = [], historyId?: string) => {
    if (!hasCurrentScope(account)) return false
    const verified = incoming.filter(item => item.accountId === account.id && !item.isPlaceholder && !item.id.startsWith("notif-"))
    if (resetAccount && ["qq", "netease163", "netease126", "yeah"].includes(account.provider)) removeAccountMessageSnapshot(account.id)
    const summaries = prepareListMessages(verified)
    const items = messagesRef.current
    const liveIds = new Set(loadAccounts().filter(isAccountReady).map(item => item.id))
    const removed = new Set(removedIds)
    const existing = resetAccount ? [] : items.filter(item => item.accountId === account.id && !removed.has(item.id) && !item.isPlaceholder && !item.id.startsWith("notif-"))
    const unique = new Map([...existing, ...summaries].map(item => [item.id, item]))
    const other = items.filter(item => item.accountId !== account.id && liveIds.has(item.accountId) && !item.isPlaceholder && !item.id.startsWith("notif-"))
    const merged = [...other, ...unique.values()].sort(compareMessagesDescending)
    return commitMessages(merged, historyId ? { [account.id]: historyId } : undefined, true)
  }

  function drainPendingRefresh() {
    if (!inboxRefreshQueue.pending || inboxRefreshInFlight || inboxPaginationInFlight || mailMutationBusy() || batchLock.current) return
    void refresh(undefined, inboxRefreshQueue.take())
  }
  function refreshOnForeground() {
    const now = Date.now()
    if (now - lastForegroundRefreshAt < 1500) return
    lastForegroundRefreshAt = now
    void refresh()
  }
  async function refresh(targetAccountId?: string, onlyAccounts?: ReadonlySet<string>) {
    if (inboxRefreshInFlight || inboxPaginationInFlight || mailMutationBusy() || batchLock.current) { inboxRefreshQueue.enqueue(onlyAccounts); return }
    if (!onlyAccounts) inboxRefreshQueue.take()
    inboxRefreshInFlight = true
    const refreshOrigin = loadPrivateDeployment().origin
    const epoch = mailMutationRevision()
    try {
    const allEnabled = loadAccounts().filter(isAccountReady)
    setAccounts(previous => equalValue(previous, allEnabled) ? previous : allEnabled)
    const nextScopes = new Map(allEnabled.map(item => [item.id, mailboxIdentity(item, refreshOrigin)]))
    const changedIds = new Set([...mailboxScopes.current].filter(([id, scope]) => nextScopes.get(id) !== scope).map(([id]) => id))
    const newlyReady = new Set([...nextScopes.keys()].filter(id => !mailboxScopes.current.has(id)))
    const allowedIds = new Set(allEnabled.map(item => item.id))
    for (const id of refreshErrors.current.keys()) if (!allowedIds.has(id) || changedIds.has(id)) refreshErrors.current.delete(id)
    const retained = messagesRef.current.filter(item => allowedIds.has(item.accountId) && !changedIds.has(item.accountId))
    mailboxScopes.current = nextScopes
    if (changedIds.size) {
      setSelection(null)
      setUndoItems(items => items.filter(item => !changedIds.has(item.message.accountId)))
      setVerificationToast(null)
      setAccountHasMore(previous => Object.fromEntries(allEnabled.map(a => [a.id, changedIds.has(a.id) || previous[a.id] !== false])))
    }
    if (changedIds.size || retained.length !== messagesRef.current.length) commitMessages(retained, Object.fromEntries([...changedIds].map(id => [id, null])))
    if (!allEnabled.length) {
      commitMessages([])
      setStatus(loadAccounts().length ? "已有账号但尚未启用或授权，请检查账号设置" : "尚未添加邮箱账号")
      return
    }
    const current = onlyAccounts
      ? allEnabled.filter(a => onlyAccounts.has(a.id) || changedIds.has(a.id) || newlyReady.has(a.id))
      : targetAccountId
        ? [...allEnabled.filter(a => a.id === targetAccountId), ...allEnabled.filter(a => a.id !== targetAccountId)]
        : allEnabled
    if (!current.length) return
    setLoading(true)
    setAccountHasMore(previous => Object.fromEntries(allEnabled.map(account => [account.id, previous[account.id] !== false])))
    if (messagesRef.current.length) setStatus(targetAccountId ? "正在优先同步最新邮件…" : "正在后台更新")
    const accountsWithKnownMail = new Set(messagesRef.current.map(message => message.accountId))
    const errors = refreshErrors.current
    const started = Date.now()
    let firstCommitMs: number | undefined
    let updates = 0
    let removed = 0
    let completed = 0

    const syncAccount = async (account: MailAccount) => {
      try {
        const known = messagesRef.current.filter(item => item.accountId === account.id && !item.isPlaceholder)
        const latest = [...known].sort(compareMessagesDescending)[0]
        refreshStats.current.accountCalls++
        const result = await fetchAccountMessages(account, latest?.id, known)
        if (refreshOrigin !== loadPrivateDeployment().origin || !hasCurrentScope(account)) return
        if (epoch !== mailMutationRevision() || mailMutationBusy()) { inboxRefreshQueue.enqueue([account.id]); return }
        const incoming = result.messages
        const now = Date.now()
        const newVerificationMail = accountsWithKnownMail.has(account.id)
          ? incoming
            .filter(message => {
              if (!message.verificationCode || !message.unread) return false
              if (knownMessageIds.has(messageKey(message))) return false
              if (shownVerificationCodes.current.has(messageKey(message))) return false
              const time = messageTimestamp(message.date)
              // 必须是 10 分钟以内的极其新鲜的未读验证码邮件，并且到达时间不得早于本次打开应用前 5 分钟
              return time <= now && (now - time) <= 10 * 60 * 1000 && time >= (appLaunchTime - 5 * 60 * 1000)
            })
            .sort((a, b) => compareMessagesDescending(a, b))[0]
          : undefined
        if (incoming.some(message => message.accountId !== account.id || message.provider !== account.provider || !message.id || message.isPlaceholder || message.id.startsWith("notif-"))) throw new Error("同步返回无效邮件，游标未推进")
        if (incoming.length > 0 || result.resetAccount || result.historyId || result.removedIds?.length) {
          if (!applyIncomingMessages(account, incoming, result.resetAccount, result.removedIds, result.historyId)) throw new Error("邮件快照保存失败，同步游标未推进")
          updates += incoming.length
          removed += result.removedIds?.length ?? 0
          if (firstCommitMs === undefined && (incoming.length || result.removedIds?.length || result.resetAccount)) firstCommitMs = Date.now() - started
        }
        incoming.forEach(message => knownMessageIds.add(messageKey(message)))
        while (knownMessageIds.size > 5000) knownMessageIds.delete(knownMessageIds.values().next().value!)
        if (newVerificationMail?.verificationCode) {
          shownVerificationCodes.current.add(messageKey(newVerificationMail))
          while (shownVerificationCodes.current.size > 512) shownVerificationCodes.current.delete(shownVerificationCodes.current.values().next().value!)
          setVerificationToast(currentToast => !currentToast || messageTimestamp(newVerificationMail.date) > messageTimestamp(currentToast.date) ? newVerificationMail : currentToast)
        }
        result.commit?.()
        if (result.reconciliationError) errors.set(account.id, account.name + "：" + result.reconciliationError)
        else errors.delete(account.id)
        if (result.needsRefresh) inboxRefreshQueue.enqueue([account.id])
        if (result.hasMore !== undefined) setAccountHasMore(previous => ({ ...previous, [account.id]: result.hasMore! }))
      } catch (error) {
        errors.set(account.id, `${account.name}：${String((error as any)?.message ?? error)}`)
      } finally {
        completed += 1
        setStatus(`已同步 ${completed}/${current.length} 个账号`)
      }
    }

    const slowTimer = setTimeout(() => setStatus("同步仍在进行，请稍候"), 20000)
    try {
      await Promise.allSettled(current.map(account => syncAccount(account)))
      refreshStats.current.rounds++
      refreshStats.current.last = { accounts: current.length, updates, removed, totalMs: Date.now() - started, firstCommitMs }
      setStatus(errors.size ? [...errors.values()].join("；") : "同步完成")
      setSyncVersion(value => value + 1)
    } finally { clearTimeout(slowTimer) }
    } finally {
      setLoading(false)
      inboxRefreshInFlight = false
      if (inboxRefreshQueue.pending) setTimeout(drainPendingRefresh, 0)
    }
  }

  // 外部 URL scheme 与推送仅作为同步信号，不信任其正文、验证码、账号归属或邮件 ID。
  async function handleNotificationTarget() {
    lastNotificationHandledAt = Date.now()
    lastForegroundRefreshAt = lastNotificationHandledAt
    await refresh()
  }

  useEffect(() => {
    // 监听冷启动通过 URL scheme / Notification 传入的参数
    const query = Script.queryParameters as Record<string, any> | undefined
    const notifObj = (Notification as any)?.current || (Script as any).notificationInfo
    if (isNotificationSignal(query, notifObj)) void handleNotificationTarget()

    // 监听热启动（已打开或在后台时）点入通知
    let resumeListener: any
    if (typeof (Script as any).onResume === "function") {
      resumeListener = (Script as any).onResume((info: any) => {
        const resumeQuery = info?.queryParameters as Record<string, any> | undefined
        const resumeNotif = info?.notificationInfo || info?.notification
        if (isNotificationSignal(resumeQuery, resumeNotif)) void handleNotificationTarget()
      })
    }

    return () => {
      if (resumeListener && typeof resumeListener.remove === "function") {
        resumeListener.remove()
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (initialAccounts.length) {
      if (Date.now() - lastNotificationHandledAt >= 1500) {
        refreshOnForeground()
      }
      return () => { cancelled = true }
    }
    setStatus("正在检查 iCloud 账号备份")
    restoreAccountsFromICloud(true).then(restored => {
      if (cancelled) return
      if (!restored.length) {
        setStatus("尚未添加邮箱账号")
        return
      }
      const ready = restored.filter(isAccountReady)
      setAccounts(ready)
      mailboxScopes.current = new Map(ready.map(account => [account.id, mailboxIdentity(account, loadPrivateDeployment().origin)]))
      commitMessages(loadMessageSnapshot().filter(message => ready.some(account => account.id === message.accountId && account.provider === message.provider)))
      setStatus(`已从 iCloud 恢复 ${restored.length} 个账号，正在同步邮件`)
      if (Date.now() - lastNotificationHandledAt >= 1500) {
        setTimeout(refreshOnForeground, 0)
      }
    }).catch(error => {
      if (!cancelled) setStatus(`iCloud 自动恢复失败：${String((error as any)?.message ?? error)}`)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const handleScenePhase = (phase: "active" | "inactive" | "background") => {
      if (phase === "active") {
        if (Date.now() - lastNotificationHandledAt < 1000) return
        refreshOnForeground()
      }
    }
    AppEvents.scenePhase.addListener(handleScenePhase)
    return () => AppEvents.scenePhase.removeListener(handleScenePhase)
  }, [])
  async function loadMore() {
    if (inboxRefreshInFlight || inboxPaginationInFlight || mailMutationBusy() || batchLock.current) return
    const current = loadAccounts().filter(item => hasCurrentScope(item) && (effectiveMailboxId === "all" || item.id === effectiveMailboxId) && accountHasMore[item.id] !== false)
    if (!current.length) return
    inboxPaginationInFlight = true
    const pageOrigin = loadPrivateDeployment().origin
    const epoch = mailMutationRevision()
    setLoadingMore(true)
    setHistoryFeedback("")
    const started = Date.now()
    const pageRowKey = threaded && selection === null ? threadKey : messageKey
    const beforeItems = messagesRef.current.filter(item => effectiveMailboxId === "all" || item.accountId === effectiveMailboxId)
    const beforeIds = new Set(beforeItems.map(messageKey))
    const beforeRows = new Set(beforeItems.map(pageRowKey))
    const nextHasMore = { ...accountHasMore }
    const errors: string[] = []
    let firstDeliveryMs: number | undefined
    let mergeMs = 0
    let invalidated = false
    function flushReady(batch: { account: MailAccount; result: Awaited<ReturnType<typeof fetchOlderAccountMessages>> }[]) {
      const startedMerge = Date.now()
      if (pageOrigin !== loadPrivateDeployment().origin || epoch !== mailMutationRevision() || mailMutationBusy()) {
        invalidated = true
        inboxRefreshQueue.enqueue()
        return
      }
      const accepted = batch.filter(({ account }) => hasCurrentScope(account))
      try {
        const verified = accepted.flatMap(({ result }) => result.messages)
        let persisted = true
        if (verified.length) {
          const summaries = prepareListMessages(verified)
          const merged = new Map(messagesRef.current.map(item => [messageKey(item), item]))
          for (const message of summaries) merged.set(messageKey(message), message)
          persisted = commitMessages([...merged.values()].sort(compareMessagesDescending), undefined, true)
          if (persisted && firstDeliveryMs === undefined) firstDeliveryMs = Date.now() - started
        }
        if (!persisted) throw new Error("邮件快照保存失败，历史分页游标未推进")
        for (const { account, result } of accepted) {
          try {
            result.commit?.()
            nextHasMore[account.id] = result.hasMore
          } catch (error) {
            nextHasMore[account.id] = true
            errors.push(account.name + "：" + String((error as any)?.message ?? error))
          }
        }
      } catch (error) {
        for (const { account } of accepted) nextHasMore[account.id] = true
        errors.push(String((error as any)?.message ?? error))
      } finally {
        mergeMs += Date.now() - startedMerge
        setAccountHasMore(previous => ({ ...previous, ...Object.fromEntries(accepted.map(({ account }) => [account.id, nextHasMore[account.id]])) }))
      }
    }
    try {
      await deliverPagesAsReady(current, async account => {
        const known = messagesRef.current
        const oldest = known.reduce<MailMessage | undefined>((old, item) => item.accountId === account.id && (!old || compareMessagesAscending(item, old) < 0) ? item : old, undefined)
        const result = await fetchOlderAccountMessages(account, oldest, known, threaded && selection === null)
        if (result.messages.some(item => item.accountId !== account.id || item.provider !== account.provider || !item.id || item.isPlaceholder || item.id.startsWith("notif-"))) throw new Error("历史分页返回无效邮件，游标未推进")
        return { account, result }
      }, flushReady, (account, error) => {
        nextHasMore[account.id] = true
        errors.push(account.name + "：" + String((error as any)?.message ?? error))
      })
      const fetchFinished = Date.now()
      if (invalidated || pageOrigin !== loadPrivateDeployment().origin || epoch !== mailMutationRevision() || mailMutationBusy()) {
        inboxRefreshQueue.enqueue()
        return
      }
      setAccountHasMore(nextHasMore)
      const afterItems = messagesRef.current.filter(item => effectiveMailboxId === "all" || item.accountId === effectiveMailboxId)
      const added = afterItems.filter(item => !beforeIds.has(messageKey(item))).length
      const addedRows = new Set(afterItems.map(pageRowKey).filter(key => !beforeRows.has(key))).size
      const more = current.some(account => nextHasMore[account.id] !== false)
      const finished = Date.now()
      const elapsed = ((finished - started) / 1000).toFixed(1)
      lastHistoryStats.current = { mailbox: effectiveMailboxId, messages: added, rows: addedRows, fetchMs: fetchFinished - started, mergeMs, totalMs: finished - started, firstDeliveryMs }
      if (displayedMailbox.current === effectiveMailboxId) setHistoryFeedback(errors.length ? errors.join("；") : added ? "已加载 " + added + " 封邮件" + (threaded && addedRows !== added ? "（新增 " + addedRows + " 行）" : "") + " · " + elapsed + " 秒" : more ? "本批邮件已存在，可继续加载更早的邮件" : "已加载全部历史邮件")
    } catch (error) {
      if (displayedMailbox.current === effectiveMailboxId) setHistoryFeedback("历史加载失败：" + String((error as any)?.message ?? error))
    } finally {
      setLoadingMore(false)
      inboxPaginationInFlight = false
      if (inboxRefreshQueue.pending) setTimeout(drainPendingRefresh, 0)
    }
  }

  async function copyCode(code: string | undefined) {
    if (!code || copyLock.current || batchLock.current || actionLock.current) return false
    copyLock.current = true
    try {
      await Pasteboard.setString(code)
      try { HapticFeedback.notificationSuccess() } catch {}
      reportAction("验证码已复制")
      return true
    } catch (error) {
      reportAction("复制验证码失败：" + String((error as any)?.message ?? error), true)
      return false
    } finally { copyLock.current = false }
  }
  async function copyVerificationCode() {
    const target = verificationToast
    if (await copyCode(target?.verificationCode)) setVerificationToast(current => current === target ? null : current)
  }
  async function copyRowCode(message: MailMessage) {
    await copyCode(message.verificationCode)
  }

  useEffect(() => subscribeMailTransactions(changes => {
    const accepted = changes.filter(change => {
      const account = loadAccounts().find(a => a.id === change.message.accountId)
      return account && hasCurrentScope(account)
    })
    if (!accepted.length) return
    commitMessages(applyInboxTransaction(messagesRef.current, accepted))
    setUndoItems(items => applyUndoTransaction(items, accepted))
  }), [])
  // The mutation revision already invalidates any stale in-flight sync.
  // Only resume a refresh that was actually requested during the mutation.
  useEffect(() => subscribeMailIdle(() => {
    drainPendingRefresh()
  }), [])

  function hasCurrentScope(account: MailAccount) {
    return mailboxScopes.current.get(account.id) === mailboxIdentity(account, loadPrivateDeployment().origin) && isCurrentAccount(account)
  }
  async function performAction(message: MailMessage, action: MailAction) {
    const current = messagesRef.current.find(item => messageKey(item) === messageKey(message))
    if (batchLock.current || actionLock.current || openingMessage.current || !current || !mailActionAllowed(current, action)) return
    const account = loadAccounts().find(a => a.id === message.accountId && hasCurrentScope(a))
    if (!account) { reportAction("邮箱连接不可用", true); return }
    actionLock.current = true
    setActionBusy(true)
    reportAction(action === "trash" ? (account.provider === "gmail" ? "正在移入垃圾箱…" : "正在删除邮件…") : "正在处理邮件…")
    try { await executeMailAction(account, current, action); reportAction(action === "trash" ? (account.provider === "gmail" ? "已移入垃圾箱" : "已删除邮件") : action === "archive" ? "已归档" : "邮件操作完成") }
    catch (error) { reportAction(`邮件操作失败：${String((error as any)?.message ?? error)}`, true) }
    finally { actionLock.current = false; setActionBusy(false) }
  }
  async function performBatch(action: MailAction) {
    if (batchLock.current || actionLock.current || !visibleSelection?.length) return
    const keys = new Set(visibleSelection)
    const selected = messagesRef.current.filter(item => keys.has(messageKey(item)))
    if (!canPerformBatchAction(selected, action)) return
    batchLock.current = true
    setBatchBusy(true)
    setBatchProgress("正在处理 0/" + selected.length)
    setActionFeedback(null)
    setBatchResult(null)
    try {
      const result = await executeMailBatch(loadAccounts().filter(hasCurrentScope), selected, action, (done, total) => setBatchProgress((action === "trash" ? "正在删除 " : "正在处理 ") + done + "/" + total))
      setSelection(result.failures.map(item => messageKey(item.message)))
      setBatchResult({ text: `成功 ${result.successes.length} 封，失败 ${result.failures.length} 封${result.failures.length ? "：" + result.failures.map(item => item.error).join("；") : ""}`, error: result.failures.length > 0 })
    } finally {
      batchLock.current = false
      setBatchBusy(false)
      setBatchProgress("")
      drainPendingRefresh()
    }
  }
  async function undoLatest() {
    if (batchLock.current || actionLock.current || undoLock.current || !undoItems.length) return
    actionLock.current = true
    setActionBusy(true)
    reportAction("正在撤销邮件操作…")
    undoLock.current = true
    const item = undoItems[undoItems.length - 1]
    try {
      await undoMailAction(item)
      setUndoItems(items => items.filter(value => messageKey(value.message) !== messageKey(item.message)))
      reportAction("已撤销，服务端状态已恢复")
    } catch (error) { reportAction(`撤销失败：${String((error as any)?.message ?? error)}`, true) }
    finally { undoLock.current = false; actionLock.current = false; setActionBusy(false) }
  }
  async function openMessage(message: MailMessage) {
    if (selection !== null) {
      if (batchLock.current || actionLock.current) return
      const key = messageKey(message)
      setSelection(items => items?.includes(key) ? items.filter(item => item !== key) : [...(items ?? []), key])
      return
    }
    if (openingMessage.current || batchLock.current || actionLock.current || message.isPlaceholder || message.id.startsWith("notif-") || !messagesRef.current.some(item => messageKey(item) === messageKey(message))) return
    const account = loadAccounts().find(item => item.id === message.accountId && hasCurrentScope(item))
    if (!account) { reportAction("邮箱连接不可用", true); return }
    openingMessage.current = true
    const thread = threaded && message.threadId && (threadGroups.get(threadKey(message))?.length ?? 0) > 1
    try {
      await Navigation.present(<NavigationStack>{thread ? <ThreadView account={account} threadId={message.threadId!} /> : <MessageDetail message={loadMessageContent(message)} account={account} />}</NavigationStack>)
    } catch (error) { reportAction("无法打开邮件：" + String((error as any)?.message ?? error), true) }
    finally { openingMessage.current = false }
  }

  function showLoadingStats() {
    const page = lastHistoryStats.current
    const lines = [
      "启动缓存：" + initialSnapshot.length + " 封 / " + startupCache.milliseconds + " ms",
      "脚本入口至列表出现：" + (firstListAppear.current === null ? "尚未记录" : firstListAppear.current + " ms"),
      "当前已加载：" + messagesRef.current.length + " 封",
      "当前列表：" + displayMessages.length + " 行",
    ]
    const sync = refreshStats.current
    lines.push("本次运行同步：" + sync.rounds + " 轮 / " + sync.accountCalls + " 次账号调用")
    if (sync.last) lines.push("最近同步：" + sync.last.accounts + " 个账号 / " + sync.last.totalMs + " ms", "更新记录 " + sync.last.updates + " · 移除记录 " + sync.last.removed, "首批变更提交 " + (sync.last.firstCommitMs === undefined ? "无变更" : sync.last.firstCommitMs + " ms"))
    if (page) lines.push("最近历史分页：" + page.messages + " 封 / " + page.rows + " 新增行", "全部账号返回 " + page.fetchMs + " ms · 累计本地合并 " + page.mergeMs + " ms", "首批交付 " + (page.firstDeliveryMs === undefined ? "无新增" : page.firstDeliveryMs + " ms"), "合计 " + page.totalMs + " ms")
    lines.push("以上为脚本计时，不含系统 App 冷启动，不是 FPS 或进程内存测量。")
    Dialog.alert({ title: "加载统计", message: lines.join("\n") })
  }

  const syncStatusError = !loading && accounts.length > 0 && Boolean(status) && !["同步完成", "正在后台更新", "正在同步邮件", "尚未添加邮箱账号"].includes(status) && !status.startsWith("已同步 ")
  const footerStatus = batchBusy ? batchProgress || "正在批量处理邮件…" : actionBusy ? "正在处理邮件…" : loading ? status || "正在同步邮件" : loadingMore ? "正在加载更早的邮件…" : status || "同步完成"
  const footerFeedback = actionFeedback?.text || batchResult?.text
  const statusBarProps = {
    status: footerStatus, busy: loading || loadingMore || batchBusy || actionBusy, statusError: syncStatusError && !loadingMore,
    feedback: footerFeedback, feedbackError: Boolean(actionFeedback?.error || batchResult?.error), feedbackRevision: actionFeedback ?? batchResult,
    undoCount: undoItems.length, undoKey: undoItems.length ? messageKey(undoItems[undoItems.length - 1].message) : "",
    onUndo: undoLatest, undoDisabled: batchBusy || actionBusy,
  }
  const baseStatusOverlay = useMailStatusOverlay(statusBarProps)
  const statusOverlay = verificationToast ? {
    alignment: "bottom" as const,
    content: <VStack spacing={4} padding={{ bottom: baseStatusOverlay ? 0 : 12 }}>
      <Button action={copyVerificationCode} buttonStyle="plain">
        <HStack spacing={10} padding={{ horizontal: 14, vertical: 10 }} frame={{ maxWidth: 320 }}
          background="regularMaterial" clipShape="capsule" shadow={{ color: "rgba(0, 0, 0, 0.18)", radius: 9, x: 0, y: 3 }}>
          <Image systemName="lock.shield" font="title2" foregroundStyle="systemBlue" fixedSize />
          <VStack alignment="leading" spacing={2}>
            <Text font="caption" foregroundStyle="secondaryLabel">新验证码 · 点击复制</Text>
            <Text font="headline">{verificationToast.verificationCode ?? ""}</Text>
          </VStack>
          <Spacer minLength={8} />
          <Image systemName="doc.on.doc" foregroundStyle="systemBlue" fixedSize />
        </HStack>
      </Button>
      {baseStatusOverlay?.content ?? null}
    </VStack>,
  } : baseStatusOverlay


  function selectConversation(message: MailMessage) {
    if (batchLock.current || actionLock.current || mailMutationBusy() || selecting) return
    const members = threadGroups.get(threadKey(message)) ?? []
    if (!members.length) return
    setSelection(members.map(messageKey))
  }
  // Keep the current action handlers without recreating every native row
  // when sync status changes. The Section owns the keyed row nodes directly.
  const rowActions = useRef({ performAction, openMessage, selectConversation, copyRowCode, prefetchHistory })
  rowActions.current = { performAction, openMessage, selectConversation, copyRowCode, prefetchHistory }
  const groupSections = useMemo(() => groups.map(group => <Section key={group.title || "all"} header={group.title ? <HStack spacing={7} padding={{ vertical: 5 }}>
          {isSmartGrouping ? <Image systemName={group.title === "重要邮件" ? "bolt.fill" : group.title === "服务通知" ? "bell" : group.title === "订阅与推广" ? "newspaper" : group.title === "社交与论坛" ? "person.2" : "tray"} font="caption" foregroundStyle={group.title === "重要邮件" ? "systemOrange" : "secondaryLabel"} /> : null}
          <Text font="subheadline" fontWeight="semibold" foregroundStyle={isSmartGrouping && group.title === "重要邮件" ? "systemOrange" : "label"}>{group.title}</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">{group.messages.length}</Text>
          <Spacer />
        </HStack> : undefined}>
          {group.messages.map(message => {
            const threadSummary = threaded && selection === null ? threadSummaries.get(threadKey(message)) : undefined
            const threadCount = threadSummary?.count ?? 1
            return <HStack key={threaded && !selecting ? threadKey(message) : messageKey(message)} spacing={8} listRowInsets={mailRowInsets} listRowSeparatorTint="separator"
              onAppear={!isSmartGrouping && autoPrefetchKeys.has(messageKey(message)) ? () => rowActions.current.prefetchHistory() : undefined}
              {...inboxSwipeActions(message, selecting || actionBusy || batchBusy, threadCount, {
                action: (item, action) => rowActions.current.performAction(item, action),
                open: item => rowActions.current.openMessage(item),
                select: item => rowActions.current.selectConversation(item),
              })}>
              {selection !== null ? <Button action={() => rowActions.current.openMessage(message)} buttonStyle="plain"><Image systemName={selectedKeys.has(messageKey(message)) ? "checkmark.circle.fill" : "circle"} foregroundStyle="systemBlue" /></Button> : null}
              <Button action={() => rowActions.current.openMessage(message)} buttonStyle="plain" frame={{ maxWidth: "infinity" }}>
                <MailRow message={message} selecting={selection !== null} threadCount={threadCount} threadUnread={threadSummary?.unread} threadStarred={threadSummary?.starred} threadHasAttachment={threadSummary?.hasAttachment} accountName={accounts.length > 1 && effectiveMailboxId === "all" ? accountsById.get(message.accountId)?.address || providerName(message.provider) : undefined} />
              </Button>
              {message.verificationCode && selection === null ? <Button action={() => rowActions.current.copyRowCode(message)} buttonStyle="plain"><Image systemName="doc.on.doc" foregroundStyle="systemBlue" font="subheadline" frame={{ width: 32, height: 36 }} background="tertiarySystemFill" clipShape={{ type: "rect", cornerRadius: 9, style: "continuous" }} /></Button> : null}
            </HStack>
          })}
        </Section>), [groups, rowRevision, accounts.length, actionBusy, batchBusy])

  return (
    <NavigationStack>
      <List overlay={statusOverlay} onAppear={() => { if (firstListAppear.current === null) firstListAppear.current = Date.now() - scriptEntryAt }} navigationTitle={selecting ? "已选择 " + batchSelected.length + " 封" : "收件箱"} navigationBarTitleDisplayMode="inline" listStyle="plain" listSectionSpacing="compact" refreshable={refresh} searchable={{ value: searchText, onChanged: value => { if (!batchLock.current && !actionLock.current) setSearchText(value) }, prompt: "搜索发件人、主题或摘要", presented: { value: searchPresented, onChanged: value => { if (!batchLock.current && !actionLock.current) setSearchPresented(value) } } }} searchToolbarBehavior="minimize" toolbar={{
        bottomBar: selecting ? <MailBatchToolbar messages={batchSelected} busy={batchBusy || actionBusy} onAction={performBatch} /> : undefined,
        topBarLeading: selecting ? <Button title={allSelected ? "取消全选" : "全选"} action={() => setSelection(allSelected ? [] : filteredMessages.map(messageKey))} disabled={batchBusy || !filteredMessages.length} /> : <Button title="邮箱" systemImage="person.crop.circle" disabled={batchBusy || actionBusy} action={async () => { if (batchLock.current || actionLock.current || mailMutationBusy()) return; await Navigation.present(<NavigationStack><AccountsView onChanged={refresh} /></NavigationStack>); await refresh() }} />,
        topBarTrailing: selection !== null
          ? <Button title="取消" action={() => setSelection(null)} disabled={batchBusy} />
          : <Menu title="更多" systemImage="ellipsis.circle">
              <Button title="选择邮件" systemImage="checkmark.circle" disabled={actionBusy || batchBusy} action={() => { if (!actionLock.current && !batchLock.current) setSelection([]) }} />
              <Button title={smartInbox ? "切换为时间排序" : "切换为智能收件箱"} systemImage={smartInbox ? "clock" : "tray.2"} disabled={actionBusy || batchBusy} action={() => {
                if (actionLock.current || batchLock.current) return
                const next = !smartInbox
                setSmartInbox(next)
                Storage.set("cloud_mail_manager.smart_inbox.v1", next)
              }} />
              {gmailSearchAccounts.length ? <Button title={threaded ? "关闭会话聚合" : "开启会话聚合"} systemImage="rectangle.stack" disabled={actionBusy || batchBusy} action={() => {
                if (actionLock.current || batchLock.current) return
                const next = !threaded
                setThreaded(next)
                Storage.set("cloud_mail_manager.threads.v1", next)
              }} /> : null}
              <Button title="刷新收件箱" systemImage="arrow.clockwise" action={() => refresh()} />
              <Button title="邮件状态" systemImage="info.circle" action={() => showMailStatusDetails(statusBarProps)} />
              {undoItems.length ? <Button title={"撤销最近操作 (" + undoItems.length + ")"} systemImage="arrow.uturn.backward" action={undoLatest} disabled={batchBusy} /> : null}
              {undoItems.length ? <Button title="清除撤销记录" systemImage="xmark.circle" action={() => setUndoItems([])} disabled={batchBusy} /> : null}
              <Button title="加载统计" systemImage="chart.bar" action={showLoadingStats} />
            </Menu>,
      }}>

        {!accounts.length ? <Section>
          <VStack spacing={12} padding={{ vertical: 24 }} frame={{ maxWidth: "infinity" }}>
            <Image systemName="tray" font="largeTitle" foregroundStyle="secondaryLabel" />
            <Text font="headline">{loadAccounts().length ? (!gmailOAuthConfigured() && loadAccounts().some(a => a.provider !== "cloudmail") ? "邮件服务尚未配置" : "邮箱尚未连接") : "欢迎使用云邮管家"}</Text>
            <Text font="subheadline" foregroundStyle="secondaryLabel">{loadAccounts().length ? (!gmailOAuthConfigured() && loadAccounts().some(a => a.provider !== "cloudmail") ? "请检查私有邮件服务配置；改名后请先恢复原脚本名称。" : "请在账号管理中登录或启用邮箱。") : "连接邮箱，在这里查看所有邮件。"}</Text>
            <Button title={loadAccounts().length ? "管理邮箱" : "添加邮箱"} systemImage="plus" buttonStyle="borderedProminent" disabled={batchBusy || actionBusy} action={async () => {
              if (batchLock.current || actionLock.current || mailMutationBusy()) return
              await Navigation.present(<NavigationStack><AccountsView onChanged={refresh} /></NavigationStack>)
              await refresh()
            }} />
          </VStack>
        </Section> : null}
        {accounts.length ? <Section>
          <HStack spacing={10} frame={{ height: 36 }} listRowInsets={{ top: 8, bottom: 8, leading: 16, trailing: 16 }} listRowSeparator="hidden">
            <Menu label={<HStack spacing={5}><Text font="subheadline" fontWeight="medium" lineLimit={1} truncationMode="middle">{selectedMailboxName}</Text><Image systemName="chevron.down" font="caption2" foregroundStyle="secondaryLabel" fixedSize /></HStack>} frame={{ maxWidth: 220, alignment: "leading" }} disabled={batchBusy}>
              <Button title="所有邮箱" systemImage={effectiveMailboxId === "all" ? "checkmark" : "tray.2"} action={() => changeMailbox("all")} />
              {accounts.map(account => <Button key={account.id} title={mailboxNames.get(account.id) || "邮箱"} systemImage={effectiveMailboxId === account.id ? "checkmark" : providerIcon(account.provider)} action={() => changeMailbox(account.id)} />)}
            </Menu>
            <Spacer minLength={0} />
            <Button action={() => { if (!batchLock.current && !actionLock.current) { setUnreadOnly(!unreadOnly); setSelection(null) } }} buttonStyle="plain" disabled={batchBusy || actionBusy} fixedSize layoutPriority={2}>
              <HStack spacing={5} padding={{ horizontal: 10 }} frame={{ height: 36 }} fixedSize={{ horizontal: true, vertical: false }} background={unreadOnly ? { light: "#E7F0FF", dark: "#203E66" } : "tertiarySystemFill"} clipShape="capsule">
                <Image systemName="envelope.badge" font="caption2" foregroundStyle={unreadOnly ? "systemBlue" : "secondaryLabel"} fixedSize />
                <Text font="caption" fontWeight="medium" foregroundStyle={unreadOnly ? "systemBlue" : "label"} lineLimit={1} fixedSize>未读 {unreadCount}</Text>
              </HStack>
            </Button>
            {gmailSearchAccounts.length ? <Button action={() => { if (!batchLock.current && !actionLock.current) { setStarredOnly(!effectiveStarredOnly); setSelection(null) } }} buttonStyle="plain" disabled={batchBusy || actionBusy} fixedSize layoutPriority={2}>
              <Image systemName={effectiveStarredOnly ? "star.fill" : "star"} font="body" foregroundStyle={effectiveStarredOnly ? "systemOrange" : "secondaryLabel"} frame={{ width: 36, height: 36 }} background="tertiarySystemFill" clipShape="circle" />
            </Button> : null}
          </HStack>
        </Section> : null}
        {(activeSearch || effectiveStarredOnly) && gmailSearchAccounts.length ? <Section>
          <Button title={effectiveStarredOnly && !activeSearch ? "查看全部 Gmail 星标" : "搜索全部 Gmail 邮件"} systemImage="magnifyingglass" disabled={batchBusy || actionBusy} action={async () => {
            if (batchLock.current || actionLock.current) return
            const query = [searchText.trim(), effectiveStarredOnly ? "is:starred" : "", unreadOnly ? "is:unread" : ""].filter(Boolean).join(" ")
            if (!query) return
            await Navigation.present(<NavigationStack><GmailSearchView query={query} accounts={gmailSearchAccounts} /></NavigationStack>)
            await refresh()
          }} />
          <Text font="caption" foregroundStyle="secondaryLabel">包含未加载及已归档邮件；本地结果仍显示在下方。</Text>
        </Section> : null}
        {accounts.length > 0 && !filteredMessages.length && !loading ? <Section>
          <VStack spacing={8} padding={{ vertical: 20 }} frame={{ maxWidth: "infinity" }}>
            <Image systemName={activeSearch ? "magnifyingglass" : unreadOnly ? "checkmark.circle" : "tray"} font="largeTitle" foregroundStyle="secondaryLabel" />
            <Text font="headline">{activeSearch ? "本地未找到邮件" : effectiveStarredOnly ? "没有已加载的星标邮件" : unreadOnly ? "没有未读邮件" : "暂无邮件"}</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">{activeSearch ? (gmailSearchAccounts.length ? "可搜索全部 Gmail 邮件" : "试试其他关键词") : effectiveStarredOnly ? "加载更早邮件或搜索 is:starred" : unreadOnly ? "当前已加载的邮件没有未读项" : "下拉刷新以接收新邮件"}</Text>
          </VStack>
        </Section> : null}
        {loading && messages.length === 0 ? <Section><HStack><ProgressView /><Text foregroundStyle="secondaryLabel">正在同步邮件</Text></HStack></Section> : null}
        {groupSections}
        <Section footer={activeSearch ? <Text>本地找到 {filteredMessages.length} 封邮件</Text> : historyFeedback && !loadingMore ? <Text font="caption" foregroundStyle="secondaryLabel">{historyFeedback}</Text> : undefined}>
          {!activeSearch && syncVersion > 0 && canLoadMore ? (
            <HStack
              key={`load-older-${effectiveMailboxId}`}
              spacing={8}
              frame={{ maxWidth: "infinity" }}
              padding={{ vertical: 12 }}
              onAppear={prefetchHistory}
            >
              {loadingMore ? <ProgressView /> : null}
              <Button title={loadingMore ? "正在加载…" : "加载更早的邮件"} action={loadMore} disabled={loading || loadingMore} />
            </HStack>
          ) : null}
        </Section>
      </List>
    </NavigationStack>
  )
}

async function run() {
  await Navigation.present(<MainView />)
  Script.exit()
}

run().catch(async error => {
  console.error(error)
  Script.exit()
})
