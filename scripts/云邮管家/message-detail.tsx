import { Button, Divider, HStack, Image, List, Menu, Navigation, NavigationStack, ProgressView, Section, Spacer, Text, VStack, WebView, ZStack, useEffect, useMemo, useRef, useState } from "scripting"
import { fetchSingleMessage } from "./api"
import type { MailAccount, MailAttachment, MailMessage } from "./models"
import { downloadGmailAttachment, fetchGmailThread } from "./gmail"
import { mailActionAllowed, mailActionVisible } from "./mail-action-policy"
import { MailRow, inboxSwipeActions, mailRowInsets } from "./mail-row"
import { VerificationCodeRow, useVerificationCopy } from "./mail-verification-row"
import { loadAccounts } from "./store"
import { loadPrivateDeployment } from "./gmail-config"
import { compareMessagesAscending } from "./mail-presentation"
import { requireCurrentMailbox } from "./mail-identity"
import { providerName } from "./models"
import { loadMessageContent, isMessageContentFull, loadMessageSnapshot } from "./store"
import { safeHttpsUrl, unsubscribeFromHtml, unsubscribeMessage } from "./unsubscribe"
import { formatBytes, formatDate } from "./mail-presentation"
import { cachedMailBodyDocument } from "./mail-renderer"
import { activeDetailSubscribers, type ActiveDetailSubscriber } from "./mail-ui-state"
import { executeMailAction, mailMutationBusy, mailMutationRevision, messageKey, subscribeMailChanges, subscribeMailTransactions, subscribeMailIdle, undoMailAction, type MailAction, type MailUndo } from "./mail-actions"
import { applyThreadTransaction, applyUndoTransaction, preserveMailRows } from "./mail-list-state"
import { useMailStatusOverlay, showMailStatusDetails } from "./mail-status-bar"
import { translateResilient, translateWithGoogle } from "./mail-translation"

const mailTranslationCache = new Map<string, string[]>()
function hydrateDetailMessage(message: MailMessage): MailMessage {
  const hydrated = loadMessageContent(message)
  if (isMessageContentFull(hydrated)) return hydrated
  const cached = loadMessageSnapshot().find(item => !item.isPlaceholder && item.accountId === message.accountId && item.id === message.id)
  return cached ? { ...loadMessageContent(cached), unread: message.unread, labelIds: message.labelIds } : hydrated
}

export function MessageDetail({ message, account, onClose, showThread = true }: { message: MailMessage; account?: MailAccount; onClose?: () => void; showThread?: boolean }) {
  const dismissBase = Navigation.useDismiss()
  const dismiss = () => { onClose?.(); dismissBase() }
  const [activeMessage, setActiveMessage] = useState(() => hydrateDetailMessage(message))
  const verificationCopy = useVerificationCopy(activeMessage.verificationCode)
  const [busy, setBusy] = useState(false)
  const [mailActionProgress, setMailActionProgress] = useState("")
  const [mailActionFeedback, setMailActionFeedback] = useState<{ text: string; error: boolean } | null>(null)
  const attachmentLock = useRef(false)
  async function previewAttachment(attachment: MailAttachment) {
    if (!account || attachmentLock.current || actionLock.current || translationLock.current || busy) return
    if (account.provider !== "gmail") {
      const url = attachment.url ? safeHttpsUrl(attachment.url) : undefined
      if (url) await Safari.openURL(url)
      return
    }
    attachmentLock.current = true
    setBusy(true)
    setStatus("正在下载附件…")
    const origin = loadPrivateDeployment().origin
    const directory = `${FileManager.temporaryDirectory}/cloud-mail-attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const filename = attachment.filename.replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "_").slice(0, 160) || "附件"
    const path = `${directory}/${filename}`
    try {
      const data = await downloadGmailAttachment(account, message.id, attachment)
      if (origin !== loadPrivateDeployment().origin || !loadAccounts().some(a => a.id === account.id && a.address === account.address && a.provider === account.provider && a.enabled)) throw new Error("邮箱配置已变化")
      await FileManager.createDirectory(directory, true)
      await FileManager.writeAsData(path, data)
      await QuickLook.previewURLs([path])
      setStatus("")
    } catch (error) { setStatus(`附件打开失败：${String((error as any)?.message ?? error)}`) }
    finally {
      try { if (FileManager.existsSync(path)) FileManager.removeSync(path); if (FileManager.existsSync(directory)) FileManager.removeSync(directory) } catch {}
      attachmentLock.current = false; setBusy(false)
    }
  }
  const [translated, setTranslated] = useState(false)
  const [confirmUnsubscribeKey, setConfirmUnsubscribeKey] = useState("")
  const [status, setStatus] = useState("")
  const [bodyReady, setBodyReady] = useState(false)
  const documentGeneration = useRef(0)
  const documentReady = useRef(false)
  const handlersReady = useRef<Promise<void>>(Promise.resolve())
  const loadQueue = useRef<Promise<void>>(Promise.resolve())
  const detailMounted = useRef(true)
  const translationLock = useRef(false)
  const translationRequest = useRef(0)
  const [syncFailed, setSyncFailed] = useState(false)
  const [renderRetry, setRenderRetry] = useState(0)
  const controller = useMemo(() => new WebViewController(), [])
  const translationKey = JSON.stringify([activeMessage.accountId, activeMessage.id, activeMessage.body, activeMessage.html ?? ""])
  const translationSupported = parseFloat(Device.systemVersion) >= 18
  const translator = useMemo(() => translationSupported ? new Translation() : undefined, [])
  const unsubscribeInfo = useMemo(() => activeMessage.unsubscribeUrl
    ? { url: activeMessage.unsubscribeUrl, oneClick: Boolean(activeMessage.unsubscribeOneClick) }
    : unsubscribeFromHtml(activeMessage.html ?? ""), [activeMessage])

  // 1. 订阅后台增量同步：只要当前邮件仍是通知临时对象或缺少完整 html，
  // 一旦后台拉回真实邮件，即刻无缝替换当前内容并即时更新，无需用户退出重进！
  const detailRequest = useRef(0)
  const [syncingBody, setSyncingBody] = useState(false)
  useEffect(() => {
    const isComplete = isMessageContentFull(activeMessage)
    if (isComplete) return
    const sub: ActiveDetailSubscriber = {
      targetMessage: activeMessage,
      updateMessage: (realMsg: MailMessage) => {
        detailRequest.current++
        setSyncingBody(false)
        setActiveMessage(realMsg)
        setStatus("")
        setSyncFailed(false)
      }
    }
    activeDetailSubscribers.add(sub)

    return () => { activeDetailSubscribers.delete(sub) }
  }, [activeMessage.accountId, activeMessage.id, isMessageContentFull(activeMessage)])

  // A single provider request per message; lifecycle invalidation prevents stale updates.
  async function syncBody(force = false) {
    if (syncingBody || (!force && isMessageContentFull(activeMessage))) return
    if (!account) { setSyncFailed(true); setStatus("邮箱连接不可用，无法读取正文"); return }
    const generation = ++detailRequest.current
    const revision = mailMutationRevision()
    setSyncingBody(true)
    setSyncFailed(false)
    setStatus("正在加载正文…")
    try {
      const result = await fetchSingleMessage(account, activeMessage.id, force)
      if (generation !== detailRequest.current) return
      if (!result) throw new Error("未找到完整正文")
      setActiveMessage(current => force && !mailMutationBusy() && revision === mailMutationRevision() ? result : { ...result, unread: current.unread, labelIds: current.labelIds })
      setStatus("")
    } catch (error) {
      if (generation !== detailRequest.current) return
      setSyncFailed(true)
      setStatus(`正文加载失败：${String((error as any)?.message ?? error)}`)
    } finally {
      if (generation === detailRequest.current) setSyncingBody(false)
    }
  }

  useEffect(() => {
    if (!isMessageContentFull(activeMessage)) void syncBody()
    return () => { detailRequest.current++ }
  }, [activeMessage.accountId, activeMessage.id])

  async function performUnsubscribe() {
    if (!unsubscribeInfo || busy || actionLock.current || attachmentLock.current || translationLock.current) return
    const url = safeHttpsUrl(unsubscribeInfo.url)
    if (!url) { setStatus("退订地址不符合安全要求"); return }
    const key = JSON.stringify([activeMessage.accountId, activeMessage.id, url])
    if (confirmUnsubscribeKey !== key || !status.startsWith("确认退订：")) {
      setConfirmUnsubscribeKey(key)
      setStatus(`确认退订：${new URL(url).hostname}。再次点击退订按钮继续。`)
      return
    }
    setConfirmUnsubscribeKey("")
    actionLock.current = true
    setBusy(true)
    setStatus("正在取消订阅…")
    if (!unsubscribeInfo.oneClick) {
      try { await Safari.openURL(url); setStatus("已打开退订网页，请在网页确认") }
      catch { setStatus("无法打开退订网页") }
      finally { actionLock.current = false; setBusy(false) }
      return
    }
    try {
      const oneClick = await unsubscribeMessage({
        ...activeMessage,
        unsubscribeUrl: unsubscribeInfo.url,
        unsubscribeOneClick: unsubscribeInfo.oneClick,
      })
      setStatus(oneClick ? "已取消订阅" : "退订请求已提交，部分发件方可能稍后生效")
    } catch (error) {
      setStatus(`取消订阅失败：${String((error as any)?.message ?? error)}`)
    } finally { actionLock.current = false; setBusy(false) }
  }

  async function translateBody(allowGoogle = false) {
    if (busy || !documentReady.current || syncingBody || translationLock.current || actionLock.current || attachmentLock.current) return
    translationLock.current = true
    const generation = documentGeneration.current
    const request = ++translationRequest.current
    const current = () => detailMounted.current && documentGeneration.current === generation && translationRequest.current === request && documentReady.current
    const verifyCurrent = () => { if (!current()) throw new Error("正文已更新，请重新翻译") }
    setBusy(true)
    setStatus(allowGoogle ? "正在准备 Google 翻译…" : "正在准备系统翻译…")
    try {
      if (translated) {
        const restored = await controller.evaluateJavaScript("if (window.__mailDocumentGeneration !== " + generation + " || !window.__mailTranslation) return false; window.__mailTranslation.restore(); return true")
        verifyCurrent()
        if (restored !== true) throw new Error("原文尚未准备完成")
        setTranslated(false)
        setStatus("")
        return
      }
      const cached = mailTranslationCache.get(translationKey)
      if (cached) {
        verifyCurrent()
        const applied = await controller.evaluateJavaScript(`if (window.__mailDocumentGeneration !== ${generation} || !window.__mailTranslation || window.__mailTranslation.read().length !== ${cached.length}) return false; window.__mailTranslation.apply(${JSON.stringify(cached)}); return true`)
        verifyCurrent()
        if (applied !== true) throw new Error("翻译缓存与正文不匹配")
        setTranslated(true)
        setStatus("已使用翻译缓存")
        return
      }
      const sourceTexts = await controller.evaluateJavaScript<string[]>("if (window.__mailDocumentGeneration !== " + generation + ") return null; return window.__mailTranslation?.read() ?? null")
      verifyCurrent()
      if (!Array.isArray(sourceTexts) || sourceTexts.some(value => typeof value !== "string")) throw new Error("正文读取失败")
      const uniqueTexts: string[] = []
      const uniqueIndex = new Map<string, number>()
      const nodeIndexes: number[] = []
      let total = 0
      let truncated = false
      for (const value of sourceTexts) {
        const normalized = value.trim()
        const chineseCount = (normalized.match(/[\u3400-\u9fff]/g) ?? []).length
        const latinCount = (normalized.match(/[A-Za-z]/g) ?? []).length
        const translatable = latinCount >= 2 && chineseCount <= latinCount * 1.5
        if (!normalized || !translatable) { nodeIndexes.push(-1); continue }
        let index = uniqueIndex.get(normalized)
        if (index === undefined) {
          if (total + normalized.length > 8_000 || uniqueTexts.length >= 80) {
            truncated = true
            nodeIndexes.push(-1)
            continue
          }
          index = uniqueTexts.length
          uniqueIndex.set(normalized, index)
          uniqueTexts.push(normalized)
          total += normalized.length
        }
        nodeIndexes.push(index)
      }
      if (!uniqueTexts.length) { setStatus("正文已经是中文或没有可翻译文字"); return }
      setStatus(`正在翻译 ${uniqueTexts.length} 段…`)
      if (!allowGoogle && !translator) throw new Error("系统翻译不可用；如需联网翻译，请选择 Google 翻译（发送正文）")
      const result = allowGoogle
        ? { texts: await translateWithGoogle(uniqueTexts), engine: "google" as const }
        : { texts: await translateResilient(translator!, uniqueTexts), engine: "apple" as const }
      verifyCurrent()
      const translatedUnique = result.texts
      if (translatedUnique.length !== uniqueTexts.length || translatedUnique.some(value => typeof value !== "string")) throw new Error("翻译结果不完整")
      const translatedTexts = sourceTexts.map((source, index) => {
        if (nodeIndexes[index] < 0) return source
        const leading = source.match(/^\s*/)?.[0] ?? ""
        const trailing = source.match(/\s*$/)?.[0] ?? ""
        return `${leading}${translatedUnique[nodeIndexes[index]]}${trailing}`
      })
      verifyCurrent()
      const applied = await controller.evaluateJavaScript(`if (window.__mailDocumentGeneration !== ${generation} || !window.__mailTranslation || window.__mailTranslation.read().length !== ${translatedTexts.length}) return false; window.__mailTranslation.apply(${JSON.stringify(translatedTexts)}); return true`)
      verifyCurrent()
      if (applied !== true) throw new Error("正文已变化，未应用翻译")
      mailTranslationCache.set(translationKey, translatedTexts)
      while (mailTranslationCache.size > 12) mailTranslationCache.delete(mailTranslationCache.keys().next().value!)
      setTranslated(true)
      const engineName = result.engine === "google" ? "Google" : "系统"
      setStatus(truncated ? `已用${engineName}快速翻译正文主要内容` : `已用${engineName}翻译并保留原邮件布局`)
    } catch (error) {
      if (current()) setStatus(`翻译失败：${String((error as any)?.message ?? error)}`)
    } finally { if (translationRequest.current === request) { translationLock.current = false; if (detailMounted.current) setBusy(false) } }
  }

  const actionLock = useRef(false)
  async function performAction(action: MailAction, automatic = false) {
    if (!account || actionLock.current || busy || translationLock.current || attachmentLock.current || !mailActionAllowed(activeMessage, action)) return
    actionLock.current = true
    setBusy(true)
    setMailActionFeedback(null)
    setMailActionProgress(action === "trash" ? (account.provider === "gmail" ? "正在移入垃圾箱…" : "正在删除邮件…") : action === "archive" ? "正在归档…" : automatic ? "正在标记已读…" : "正在处理邮件…")
    try {
      await executeMailAction(account, activeMessage, action)
      if (!detailMounted.current) return
      if (action === "trash" || action === "archive") dismiss()
      else if (!automatic) setMailActionFeedback({ text: "邮件操作完成", error: false })
    } catch (error) { if (detailMounted.current) setMailActionFeedback({ text: `${automatic ? "标记已读" : "邮件操作"}失败：${String((error as any)?.message ?? error)}`, error: true }) }
    finally { actionLock.current = false; if (detailMounted.current) { setMailActionProgress(""); setBusy(false) } }
  }
  useEffect(() => subscribeMailChanges(change => {
    if (messageKey(change.message) !== messageKey(message)) return
    setActiveMessage(current => ({ ...current, unread: change.message.unread, labelIds: change.message.labelIds }))
  }), [message.accountId, message.id])

  useEffect(() => {
    controller.shouldAllowRequest = async request => {
      // loadHTML 的初始主文档是 other，且当前运行时 request.url 实际可能为 undefined。
      if (request.navigationType === "other" && !request.url) return true
      if (["formSubmitted", "formResubmitted"].includes(request.navigationType)) return false
      let url: URL
      try { url = new URL(request.url) } catch { return false }
      if (request.navigationType === "linkActivated") {
        if (["mailto:", "tel:", "https:"].includes(url.protocol)) {
          await Safari.openURL(url.href)
          return false
        }
        return false
      }
      return url.href === "about:blank"
    }
    let mounted = true
    detailMounted.current = true
    const linkHandler = controller.addScriptMessageHandler("mailOpenLink", async (href?: string) => {
      if (typeof href === "string" && href) {
        if (/^(?:https|mailto|tel):/i.test(href)) await Safari.openURL(href)
      }
      return true
    })
    const readyHandler = controller.addScriptMessageHandler("mailBodyReady", (generation?: number) => {
      if (mounted && generation === documentGeneration.current) {
        documentReady.current = true
        setBodyReady(true)
      }
      return true
    })

    handlersReady.current = Promise.all([linkHandler, readyHandler]).then(() => {})

    if (account && activeMessage.unread && mailActionAllowed(activeMessage, "read")) {
      void performAction("read", true)
    }
    return () => { mounted = false; detailMounted.current = false; documentReady.current = false; documentGeneration.current++; translationRequest.current++; controller.dispose(); onClose?.() }
  }, [])

  // 当 activeMessage 内容改变或准备就绪时，加载最新 HTML 文档
  useEffect(() => {
    const generation = ++documentGeneration.current
    documentReady.current = false
    setBodyReady(false)
    setTranslated(false)
    setConfirmUnsubscribeKey("")
    if (translationLock.current) {
      translationRequest.current++
      translationLock.current = false
      setBusy(false)
      setStatus("正文已更新，请重新翻译")
    }
    const template = cachedMailBodyDocument(activeMessage)
    const marker = "window.webkit?.messageHandlers?.mailBodyReady?.postMessage(true)"
    const offset = template.lastIndexOf(marker)
    const html = offset < 0 ? template : template.slice(0, offset) + "window.__mailDocumentGeneration=" + generation + ";window.webkit?.messageHandlers?.mailBodyReady?.postMessage(" + generation + ")" + template.slice(offset + marker.length)
    const currentDocument = () => detailMounted.current && documentGeneration.current === generation
    loadQueue.current = loadQueue.current.catch(() => {}).then(async () => {
      await handlersReady.current
      if (!currentDocument()) return
      if (offset < 0) throw new Error("正文渲染协议不兼容")
      const loaded = await controller.loadHTML(html, "about:blank")
      if (!currentDocument()) return
      if (!loaded) throw new Error("正文显示失败")
      // The native callback is the fast path; verify the current document even
      // if the callback arrived before the native view finished mounting.
      const ready = await controller.evaluateJavaScript("return window.__mailDocumentGeneration === " + generation + " && Boolean(window.__mailTranslation)")
      if (!currentDocument()) return
      if (ready !== true) throw new Error("正文尚未准备完成")
      documentReady.current = true
      setBodyReady(true)
      if (isMessageContentFull(activeMessage)) setSyncFailed(false)
    }).catch(error => {
      if (currentDocument()) {
        documentReady.current = false
        setBodyReady(false)
        setSyncFailed(true)
        setStatus("正文显示失败：" + String((error as any)?.message ?? error))
      }
    })
  }, [activeMessage.id, activeMessage.body, activeMessage.html, activeMessage.isPlaceholder, account?.baseUrl, renderRetry])

  const actionStatusOverlay = useMailStatusOverlay({ status: mailActionProgress || "邮件操作完成", busy: Boolean(mailActionProgress), feedback: mailActionFeedback?.text, feedbackError: mailActionFeedback?.error, feedbackRevision: mailActionFeedback })
  return (
    <VStack
      spacing={0}
      overlay={actionStatusOverlay}
      navigationTitle="邮件"
      navigationBarTitleDisplayMode="inline"
      translationHost={translator ?? undefined}
      ignoresSafeArea={{ edges: "bottom" }}
      toolbar={{
        topBarLeading: <Button title="返回" systemImage="chevron.left" action={dismiss} disabled={Boolean(mailActionProgress)} />,
      topBarTrailing: <Menu title="更多" systemImage="ellipsis.circle">
        <Button title="分享" systemImage="square.and.arrow.up" disabled={busy || syncingBody || !isMessageContentFull(activeMessage)} action={() => ShareSheet.present([`${activeMessage.subject}\n\n${activeMessage.body}`])} />
        {activeMessage.verificationCode ? <Button title="复制验证码" systemImage="doc.on.doc" action={verificationCopy.copy} disabled={verificationCopy.state === "copying"} /> : null}
        {translated ? <Button title="显示原文" systemImage="translate" action={() => translateBody()} disabled={busy || syncingBody || !bodyReady} /> : <>
          {translator ? <Button title="系统翻译" systemImage="translate" action={() => translateBody(false)} disabled={busy || syncingBody || !bodyReady || !isMessageContentFull(activeMessage)} /> : null}
          <Button title="Google 翻译（发送正文）" systemImage="translate" action={() => translateBody(true)} disabled={busy || syncingBody || !bodyReady || !isMessageContentFull(activeMessage)} />
        </>}
        {unsubscribeInfo ? <Button title={confirmUnsubscribeKey && status.startsWith("确认退订：") ? "确认退订" : "取消订阅"} systemImage="envelope.badge" action={performUnsubscribe} disabled={busy} /> : null}
      </Menu>,
      bottomBar: <HStack spacing={12} font="body" imageScale="medium" labelStyle="iconOnly">
        {account && mailActionVisible(activeMessage, "unread") ? <Button title={activeMessage.unread ? "已读" : "未读"} systemImage={activeMessage.unread ? "envelope.open" : "envelope.badge"} action={() => performAction(activeMessage.unread ? "read" : "unread")} disabled={busy} /> : null}
        {account && mailActionVisible(activeMessage, "star") ? <Button title={activeMessage.labelIds?.includes("STARRED") ? "取消星标" : "星标"} systemImage={activeMessage.labelIds?.includes("STARRED") ? "star.fill" : "star"} action={() => performAction(activeMessage.labelIds?.includes("STARRED") ? "unstar" : "star")} disabled={busy} /> : null}
        {account && mailActionVisible(activeMessage, "archive") ? <Button title="归档" systemImage="archivebox" action={() => performAction("archive")} disabled={busy} /> : null}
        {account && mailActionVisible(activeMessage, "trash") ? <Button title={account?.provider === "gmail" ? "移入垃圾箱" : "删除"} systemImage="trash" role="destructive" action={() => performAction("trash")} disabled={busy} /> : null}
      </HStack>,
    }} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <VStack alignment="leading" spacing={14} padding={{ top: 16, leading: 20, bottom: 18, trailing: 20 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font="title2" fontWeight="semibold">{activeMessage.subject || "无主题"}</Text>
        {showThread && account?.provider === "gmail" && activeMessage.threadId ? <Button title="查看完整会话" systemImage="rectangle.stack" disabled={busy} action={() => Navigation.present(<NavigationStack><ThreadView account={account} threadId={activeMessage.threadId!} /></NavigationStack>)} /> : null}
        <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
          <Image systemName="person.crop.circle.fill" font="largeTitle" foregroundStyle="systemGray3" />
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="subheadline" fontWeight="semibold" lineLimit={1}>{activeMessage.from}</Text>
            <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>{activeMessage.to ? `收件人：${activeMessage.to}` : (account?.address || providerName(activeMessage.provider))}</Text>
          </VStack>
          <Text font="caption" foregroundStyle="secondaryLabel">{formatDate(activeMessage.date)}</Text>
        </HStack>
        {activeMessage.verificationCode ? <VerificationCodeRow code={activeMessage.verificationCode} state={verificationCopy.state} onCopy={verificationCopy.copy} /> : null}
      </VStack>
      <Divider />
      <ZStack alignment="trailing" padding={{ top: 4, leading: 4, bottom: 4, trailing: 4 }} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        <WebView controller={controller} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
        <VStack background="systemBackground" frame={{ width: 8, maxHeight: "infinity" }} allowsHitTesting={false} />
        {busy && !mailActionProgress ? <VStack><Spacer /><HStack spacing={8} padding={10}><ProgressView /><Text font="caption" foregroundStyle="secondaryLabel">{status}</Text></HStack></VStack> : null}
      </ZStack>
      {!busy && status ? (
        <HStack spacing={8} padding={{ horizontal: 16, vertical: 6 }} alignment="center">
          <Text font="caption" foregroundStyle="secondaryLabel">{status}</Text>
          {syncFailed ? (
            <Button title="重试" systemImage="arrow.clockwise" controlSize="mini" buttonStyle="bordered" action={() => { setSyncFailed(false); setStatus(""); if (isMessageContentFull(activeMessage)) setRenderRetry(value => value + 1); else void syncBody(true) }} />
          ) : null}
        </HStack>
      ) : null}
      {(activeMessage.attachments?.length ?? 0) > 0 ? (
        <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Divider />
          <Text font="caption" fontWeight="semibold" foregroundStyle="secondaryLabel" padding={{ top: 8, leading: 16, bottom: 3, trailing: 16 }}>附件（{activeMessage.attachments?.length ?? 0}）</Text>
          {(activeMessage.attachments ?? []).map(attachment => (
            <Button key={attachment.id} action={() => previewAttachment(attachment)} disabled={busy || (account?.provider !== "gmail" && !attachment.url)} buttonStyle="bordered" buttonBorderShape={{ roundedRectangleRadius: 10 }}>
              <HStack padding={{ top: 7, leading: 12, bottom: 7, trailing: 12 }}>
                <Image systemName="paperclip" foregroundStyle="systemBlue" />
                <Text lineLimit={1}>{attachment.filename}</Text>
                <Spacer />
                <Text font="caption" foregroundStyle="secondaryLabel">{formatBytes(attachment.size)}</Text>
              </HStack>
            </Button>
          ))}
        </VStack>
      ) : null}
    </VStack>
  )
}

export function ThreadView({ account, threadId }: { account: MailAccount; threadId: string }) {
  const dismiss = Navigation.useDismiss()
  const [messages, setMessages] = useState<MailMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState("")
  const [actionStatus, setActionStatus] = useState<{ text: string; error: boolean } | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [undoItems, setUndoItems] = useState<MailUndo[]>([])
  const actionLock = useRef(false)
  const generation = useRef(0)
  const mounted = useRef(true)
  const pending = useRef(false)
  const inFlight = useRef(false)
  const opening = useRef(false)
  const initialOrigin = useRef(loadPrivateDeployment().origin)
  async function refresh() {
    if (!mounted.current) return
    if (mailMutationBusy() || inFlight.current) { pending.current = true; return }
    pending.current = false
    inFlight.current = true
    const request = ++generation.current
    const origin = initialOrigin.current
    const revision = mailMutationRevision()
    setLoading(true)
    try {
      const live = requireCurrentMailbox(account, origin)
      const result = await fetchGmailThread(live, threadId)
      if (!mounted.current || request !== generation.current) return
      requireCurrentMailbox(account, origin)
      if (revision !== mailMutationRevision() || mailMutationBusy()) { pending.current = true; return }
      setMessages(previous => preserveMailRows(previous, result.filter(message => !message.labelIds?.includes("TRASH")).sort(compareMessagesAscending)))
      setStatus("")
    } catch (error) { if (mounted.current && request === generation.current) setStatus(String((error as any)?.message ?? error)) }
    finally {
      inFlight.current = false
      if (mounted.current && request === generation.current) {
        setLoading(false)
        if (pending.current && !mailMutationBusy()) setTimeout(() => { void refresh() }, 0)
      }
    }
  }
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; generation.current++ } }, [])
  useEffect(() => subscribeMailIdle(() => { if (pending.current && !inFlight.current) void refresh() }), [])
  useEffect(() => subscribeMailTransactions(changes => {
    if (!mounted.current) return
    try { requireCurrentMailbox(account, initialOrigin.current) } catch { return }
    const accepted = changes.filter(change => change.message.accountId === account.id && change.message.threadId === threadId && change.message.provider === "gmail")
    if (!accepted.length) return
    setMessages(items => applyThreadTransaction(items, accepted, account.id, threadId))
    setUndoItems(items => applyUndoTransaction(items, accepted))
  }), [])
  async function performThreadAction(message: MailMessage, action: MailAction) {
    const current = messages.find(item => messageKey(item) === messageKey(message))
    if (actionLock.current || opening.current || !current || !mailActionAllowed(current, action)) return
    actionLock.current = true
    setActionBusy(true)
    setActionStatus(null)
    try {
      const live = requireCurrentMailbox(account, initialOrigin.current)
      await executeMailAction(live, current, action)
      if (mounted.current) setActionStatus({ text: action === "trash" ? "已移入垃圾箱" : action === "archive" ? "已归档" : "邮件操作完成", error: false })
    } catch (error) { if (mounted.current) setActionStatus({ text: String((error as any)?.message ?? error), error: true }) }
    finally { actionLock.current = false; if (mounted.current) setActionBusy(false) }
  }
  async function undoLatest() {
    if (actionLock.current || opening.current || !undoItems.length) return
    actionLock.current = true
    setActionBusy(true)
    setActionStatus(null)
    try {
      await undoMailAction(undoItems[undoItems.length - 1])
      if (mounted.current) setActionStatus({ text: "已撤销", error: false })
    } catch (error) { if (mounted.current) setActionStatus({ text: String((error as any)?.message ?? error), error: true }) }
    finally { actionLock.current = false; if (mounted.current) setActionBusy(false) }
  }
  async function openThreadMessage(message: MailMessage) {
    if (opening.current || actionLock.current) return
    opening.current = true
    try {
      const live = requireCurrentMailbox(account, initialOrigin.current)
      await Navigation.present(<NavigationStack><MessageDetail account={live} message={message} showThread={false} /></NavigationStack>)
      await refresh()
    } catch (error) { if (mounted.current) setStatus(String((error as any)?.message ?? error)) }
    finally { opening.current = false }
  }
  const statusBarProps = {
    status: actionBusy ? "正在处理邮件…" : loading ? "正在同步会话…" : status || "同步完成",
    busy: actionBusy || loading, statusError: !loading && Boolean(status),
    feedback: actionStatus?.text, feedbackError: actionStatus?.error, feedbackRevision: actionStatus,
    undoCount: undoItems.length, undoKey: undoItems.length ? messageKey(undoItems[undoItems.length - 1].message) : "",
    onUndo: undoLatest, undoDisabled: actionBusy,
  }
  const statusOverlay = useMailStatusOverlay(statusBarProps)
  return <List overlay={statusOverlay} navigationTitle="邮件会话" navigationBarTitleDisplayMode="inline" listStyle="plain" listSectionSpacing="compact" refreshable={refresh} toolbar={{ topBarLeading: <Menu title="更多" systemImage="ellipsis.circle">
      <Button title="邮件状态" systemImage="info.circle" action={() => showMailStatusDetails(statusBarProps)} />
      {undoItems.length ? <Button title="撤销最近操作" systemImage="arrow.uturn.backward" action={undoLatest} disabled={actionBusy} /> : null}
    </Menu>, topBarTrailing: <Button title="完成" action={dismiss} disabled={actionBusy} /> }}>
    <Section header={<Text>{messages.length ? messages.length + " 封邮件 · 按时间排列" : "完整会话"}</Text>}>
      {messages.map(message => <HStack key={messageKey(message)} spacing={8} listRowInsets={mailRowInsets} listRowSeparatorTint="separator"
        {...inboxSwipeActions(message, actionBusy, 1, { action: performThreadAction, open: openThreadMessage, select: () => {} })}>
        <Button buttonStyle="plain" frame={{ maxWidth: "infinity", alignment: "leading" }} action={() => openThreadMessage(message)} disabled={actionBusy}><MailRow message={message} /></Button>
      </HStack>)}
      {!loading && !messages.length ? <Text foregroundStyle="secondaryLabel">会话内暂无邮件</Text> : null}
      {!loading && status ? <Button title="重试" action={refresh} /> : null}
    </Section>
  </List>
}
