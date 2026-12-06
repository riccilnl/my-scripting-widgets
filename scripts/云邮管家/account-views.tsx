import { Button, ContentUnavailableView, HStack, Image, List, Navigation, NavigationLink, Picker, ProgressView, Section, SecureField, Spacer, Text, TextField, Toggle, VStack, useEffect, useRef, useState } from "scripting"
import { createCloudMailAccount, deleteCloudMailAccount, fetchCloudMailAccounts, fetchCloudMailWebsiteConfig, loginCloudMail, pinCloudMailAccount, renameCloudMailAccount, selectCloudMailMailbox, setCloudMailAllReceive } from "./api"
import { authorizeGmail, disconnectGmail, gmailConnectionStage, gmailOAuthConfigured, isGmailAuthorized } from "./gmail"
import { authorizeMicrosoft, disconnectMicrosoft, isMicrosoftAuthorized, microsoftOAuthConfigured } from "./microsoft"
import type { CloudMailRemoteAccount, MailAccount, Provider } from "./models"
import { providerColor, providerIcon, providerName } from "./models"
import { getICloudAccountBackupStatus, loadAccounts, loadMessageSnapshot, loadSecret, makeAccount, removeAccount, restoreAccountsFromICloud, saveAccounts, saveSecret, syncAccountsToICloud, type ICloudAccountBackupStatus } from "./store"
import { testImapAccount } from "./imap"
import { accountSettingsChanged, requireEditableAccount, saveExistingAccountSettings, withAccountOperation, accountOperationBusy } from "./account-settings"
import { imapGatewayConfigured } from "./mail-gateway-config"
import { mailboxIdentity } from "./mail-identity"
import { loadPrivateDeployment, savePrivateDeployment } from "./gmail-config"
import { clearBackgroundPush, detachBackgroundPushAccount, renewBackgroundPushCredential, configureBackgroundPush, hasBackgroundPushConfiguration, importAndConfigureBackgroundPush, loadBackgroundPushAdminToken, loadBackgroundPushStatus, saveBackgroundPushAdminToken, saveBackgroundNotificationPolicies, testBackgroundPush, PushConfigError, type BackgroundPushStatus, type NotificationPolicy } from "./background-push"

function ExpandableSettingsRow({ title, expanded, onChanged }: { title: string; expanded: boolean; onChanged: (value: boolean) => void }) {
  return <Button action={() => onChanged(!expanded)} buttonStyle="plain">
    <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }} contentShape={{ type: "rect", cornerRadius: 0 }}>
      <Text foregroundStyle="label">{title}</Text>
      <Spacer minLength={8} />
      <Image systemName={expanded ? "chevron.down" : "chevron.right"} font="footnote" foregroundStyle="secondaryLabel" frame={{ width: 20 }} />
    </HStack>
  </Button>
}

// A destructive operation requires a separate explicit confirmation, not
// merely a red button or an expanded "advanced" section.
function ConfirmDestructiveRow({ title, confirmTitle, message, icon = "trash", disabled, onConfirm }: {
  title: string; confirmTitle: string; message: string; icon?: string; disabled?: boolean; onConfirm: () => void | Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const lock = useRef(false)
  const [running, setRunning] = useState(false)
  async function confirm() {
    if (lock.current || disabled) return
    lock.current = true
    setRunning(true)
    try { await onConfirm() }
    finally { lock.current = false; setRunning(false); setConfirming(false) }
  }
  return confirming ? <VStack alignment="leading" spacing={8}>
    <Text font="caption" foregroundStyle="secondaryLabel">{message}</Text>
    <HStack spacing={12}>
      <Button title="取消" action={() => setConfirming(false)} disabled={running} buttonStyle="bordered" />
      <Spacer />
      <Button title={running ? "处理中…" : confirmTitle} role="destructive" action={confirm} disabled={disabled || running} buttonStyle="bordered" />
    </HStack>
  </VStack> : <Button title={title} systemImage={icon} role="destructive" action={() => setConfirming(true)} disabled={disabled || running} />
}

function AddCloudMailboxView({ account, onChanged }: { account: MailAccount; onChanged: () => void }) {
  const dismiss = Navigation.useDismiss()
  const [prefix, setPrefix] = useState("")
  const [domain, setDomain] = useState("")
  const [domains, setDomains] = useState<string[]>([])
  const [verifyRequired, setVerifyRequired] = useState(false)
  const [status, setStatus] = useState("正在读取可用域名")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetchCloudMailWebsiteConfig(account).then(config => {
      setDomains(config.domainList)
      setDomain(config.domainList[0] ?? "")
      setVerifyRequired(config.addVerifyOpen)
      setStatus(config.domainList.length ? "" : "站点未返回可用域名")
    }).catch(error => setStatus(String((error as any)?.message ?? error)))
  }, [])

  const createLock = useRef(false)
  async function create() {
    if (createLock.current || busy || !prefix.trim() || !domain.trim() || verifyRequired) return
    createLock.current = true
    const normalizedDomain = domain.startsWith("@") ? domain : `@${domain}`
    const email = `${prefix.trim()}${normalizedDomain}`
    setBusy(true)
    setStatus("正在创建")
    try {
      await withAccountOperation(account.id, async () => { requireEditableAccount(account, loadPrivateDeployment().origin); await createCloudMailAccount(account, email) })
      onChanged()
      dismiss()
    } catch (error) { setStatus(String((error as any)?.message ?? error)) }
    createLock.current = false
    setBusy(false)
  }

  return (
    <List navigationTitle="创建邮箱" navigationBarTitleDisplayMode="inline" toolbar={{ cancellationAction: <Button title="取消" action={dismiss} /> }}>
      <Section header={<Text>邮箱地址</Text>} footer={<Text>{verifyRequired ? "此部署启用了 Turnstile，原生创建可能被服务端拒绝，需要前往网页完成验证。" : "创建数量和可用域名由 Cloud Mail 角色权限控制。"}</Text>}>
        <TextField title="邮箱前缀" prompt="name" value={prefix} onChanged={setPrefix} />
        {domains.length ? (
          <Picker title="域名" value={domain} onChanged={(value: any) => setDomain(String(value))}>
            {domains.map(item => <Text key={item} tag={item}>{item}</Text>)}
          </Picker>
        ) : <TextField title="域名" prompt="@example.com" value={domain} onChanged={setDomain} />}
        <Button title={busy ? "正在创建" : "创建邮箱"} systemImage="plus.circle" action={create} disabled={busy || !prefix.trim() || !domain.trim() || verifyRequired} />
        {verifyRequired ? <Button title="前往网页创建" systemImage="safari" action={() => Safari.openURL(account.baseUrl ?? "")} /> : null}
        {status ? <Text font="caption" foregroundStyle="secondaryLabel">{status}</Text> : null}
      </Section>
    </List>
  )
}

function CloudMailboxEditor({ connection, mailbox, onChanged }: { connection: MailAccount; mailbox: CloudMailRemoteAccount; onChanged: () => void }) {
  const dismiss = Navigation.useDismiss()
  const [name, setName] = useState(mailbox.name)
  const [currentName, setCurrentName] = useState(mailbox.name)
  const [allReceive, setAllReceive] = useState(mailbox.allReceive === 1)
  const [deleted, setDeleted] = useState(false)
  const [busy, setBusy] = useState(false)
  const operationLock = useRef(false)
  const [status, setStatus] = useState("")

  async function perform(action: () => Promise<void>, close = false) {
    if (operationLock.current || deleted) return
    operationLock.current = true
    setBusy(true); setStatus("")
    try {
      await withAccountOperation(connection.id, async () => { requireEditableAccount(connection, loadPrivateDeployment().origin); await action() })
      setBusy(false)
      if (close) {
        // Keep the editor route stable after deletion; the parent reloads when
        // the user returns, avoiding a concurrent native navigation update.
        setDeleted(true)
        onChanged()
        setStatus("已删除，请返回上一页")
      } else onChanged()
    } catch (error) { setStatus(String((error as any)?.message ?? error)); setBusy(false) }
    finally { operationLock.current = false }
  }

  return (
    <List navigationTitle={mailbox.email} navigationBarTitleDisplayMode="inline">
      <Section header={<Text>邮箱</Text>}>
        <Text>{mailbox.email}</Text>
        <TextField title="显示名称" value={name} onChanged={setName} disabled={busy || deleted} />
        <Button title="保存名称" systemImage="checkmark" action={() => perform(async () => { await renameCloudMailAccount(connection, mailbox.accountId, name); setCurrentName(name.trim()); setStatus("名称已保存") })} disabled={busy || deleted || !name.trim() || name.trim() === currentName} />
      </Section>
      <Section header={<Text>收件设置</Text>} footer={<Text>Cloud Mail 同一时间最多有一个统一收件邮箱。再次点击当前邮箱会关闭统一收件。</Text>}>
        <Button title={allReceive ? "关闭统一收件" : "设为统一收件箱"} systemImage="tray.full" action={() => perform(async () => { await setCloudMailAllReceive(connection, mailbox.accountId); const verified = (await fetchCloudMailAccounts(connection)).find(item => item.accountId === mailbox.accountId); if (!verified) throw new Error("收件设置未能核实，请返回刷新"); setAllReceive(verified.allReceive === 1) })} disabled={busy || deleted} />
        <Button title="置顶邮箱" systemImage="pin" action={() => perform(async () => { await pinCloudMailAccount(connection, mailbox.accountId); setStatus("邮箱已置顶") })} disabled={busy || deleted} />
      </Section>
      <Section>
        <ConfirmDestructiveRow title="删除邮箱" confirmTitle="确认删除邮箱" message={"将删除 " + mailbox.email + " 的服务端邮箱，请确认。"} onConfirm={() => perform(() => deleteCloudMailAccount(connection, mailbox.accountId), true)} disabled={busy || deleted || mailbox.email.toLowerCase() === (connection.loginAddress ?? connection.address).toLowerCase() || mailbox.accountId === connection.remoteAccountId} />
        {mailbox.email.toLowerCase() === (connection.loginAddress ?? connection.address).toLowerCase() ? <Text font="caption" foregroundStyle="secondaryLabel">登录主邮箱不能删除</Text> : mailbox.accountId === connection.remoteAccountId ? <Text font="caption" foregroundStyle="secondaryLabel">请先切换收件邮箱，再删除此邮箱</Text> : null}
        {status ? <Text font="caption" foregroundStyle="secondaryLabel">{status}</Text> : null}
      </Section>
    </List>
  )
}

function CloudMailboxesView({ connection: initialConnection, onConnectionChanged }: { connection: MailAccount; onConnectionChanged: (account: MailAccount) => void }) {
  const [connection, setConnection] = useState(initialConnection)
  const liveConnection = useRef(initialConnection)
  const [mailboxes, setMailboxes] = useState<CloudMailRemoteAccount[]>([])
  const [selectedId, setSelectedId] = useState(initialConnection.remoteAccountId)
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState(false)
  const [status, setStatus] = useState("")
  const lock = useRef(false)
  function accept(updated: MailAccount) {
    liveConnection.current = updated
    setConnection(updated)
    setSelectedId(updated.remoteAccountId)
    onConnectionChanged(updated)
  }
  async function reload() {
    if (lock.current) return
    lock.current = true
    setLoading(true); setStatus("")
    try {
      await withAccountOperation(liveConnection.current.id, async () => {
      const before = liveConnection.current
      const origin = loadPrivateDeployment().origin
      const originalSecret = loadSecret(before.id, before)
      requireEditableAccount(before, origin)
      const list = await fetchCloudMailAccounts(before)
      const live = loadAccounts().find(item => item.id === before.id)
      if (!live || loadPrivateDeployment().origin !== origin || mailboxIdentity(live, origin) !== mailboxIdentity(before, origin) || loadSecret(live.id, live) !== originalSecret) throw new Error("连接已变化，请返回重新打开")
      setMailboxes(list)
      const selected = list.find(item => item.accountId === live.remoteAccountId)
      if (selected && selected.allReceive !== live.allReceive) {
        const updated = { ...live, allReceive: selected.allReceive }
        saveAccounts(loadAccounts().map(item => item.id === live.id ? updated : item))
        const confirmed = loadAccounts().find(item => item.id === live.id)
        if (!confirmed || mailboxIdentity(confirmed, "") !== mailboxIdentity(updated, "")) throw new Error("收件设置保存失败")
        accept(confirmed)
      }
      })
    } catch (error) { setStatus(String((error as any)?.message ?? error)) }
    finally { lock.current = false; setLoading(false) }
  }
  async function selectMailbox(mailbox: CloudMailRemoteAccount) {
    if (lock.current || accountOperationBusy(liveConnection.current.id) || selectedId === mailbox.accountId) return
    lock.current = true
    setSwitching(true)
    setStatus("正在切换收件邮箱…")
    try {
      const updated = await withAccountOperation(liveConnection.current.id, () => selectCloudMailMailbox(liveConnection.current, mailbox.accountId))
      accept(updated)
      setStatus("当前收件邮箱：" + updated.address)
    } catch (error) { setStatus(String((error as any)?.message ?? error)) }
    finally { lock.current = false; setSwitching(false) }
  }

  useEffect(() => { reload() }, [])

  return (
    <List navigationTitle="Cloud Mail 邮箱" refreshable={reload} toolbar={{
      topBarTrailing: <Button title="创建" systemImage="plus" action={() => Navigation.present(<AddCloudMailboxView account={connection} onChanged={reload} />)} disabled={loading || switching} />,
    }} overlay={!loading && !mailboxes.length ? <ContentUnavailableView title="暂无邮箱" systemImage="tray" description={status || "创建一个新邮箱"} /> : undefined}>
      {loading ? <HStack><ProgressView /><Text foregroundStyle="secondaryLabel">正在读取邮箱</Text></HStack> : null}
      {mailboxes.map(mailbox => (
        <Section key={mailbox.accountId}>
          <HStack>
            <Button action={() => selectMailbox(mailbox)} buttonStyle="plain" disabled={loading || switching}>
              <HStack spacing={12}>
                <Image systemName={mailbox.accountId === selectedId ? "checkmark.circle.fill" : "circle"} foregroundStyle={mailbox.accountId === selectedId ? "systemGreen" : "secondaryLabel"} />
                <VStack alignment="leading" spacing={3}>
                  <Text fontWeight="semibold">{mailbox.name || mailbox.email}</Text>
                  <Text font="caption" foregroundStyle="secondaryLabel">{mailbox.email}</Text>
                </VStack>
              </HStack>
            </Button>
            <Spacer />
            {mailbox.allReceive === 1 ? <Image systemName="tray.full.fill" foregroundStyle="systemOrange" /> : null}
            <NavigationLink disabled={loading || switching || accountOperationBusy(connection.id)} destination={<CloudMailboxEditor connection={connection} mailbox={mailbox} onChanged={reload} />}><Image systemName="ellipsis.circle" /></NavigationLink>
          </HStack>
        </Section>
      ))}
      {status ? <Section><Text font="caption" foregroundStyle="secondaryLabel">{status}</Text></Section> : null}
    </List>
  )
}

function AccountEditor({ initial, initialProvider, autoStartAuthorization = false, onSaved }: { initial?: MailAccount; initialProvider?: Provider; autoStartAuthorization?: boolean; onSaved: () => void }) {
  const dismiss = Navigation.useDismiss()
  const [seed] = useState(() => initial ?? makeAccount(initialProvider ?? "cloudmail"))
  const editorOrigin = useRef(loadPrivateDeployment().origin)
  const [baseline, setBaseline] = useState(initial)
  const saveLock = useRef(false)
  const connectionLock = useRef(false)
  const [provider, setProvider] = useState<Provider>(seed.provider)
  const [name, setName] = useState(seed.name)
  const [address, setAddress] = useState(seed.address)
  const [baseUrl, setBaseUrl] = useState(seed.baseUrl ?? "")
  const [secret, setSecret] = useState("")
  const [enabled, setEnabled] = useState(seed.enabled)
  const [loginStatus, setLoginStatus] = useState(initial && initial.provider !== "cloudmail" && !gmailOAuthConfigured() ? "私有邮件服务未配置，请检查设置或恢复原脚本名称" : initial && loadSecret(initial.id) ? "已登录" : "未登录")
  const [loggingIn, setLoggingIn] = useState(false)
  const [authorizing, setAuthorizing] = useState(false)
  const [connectingQQ, setConnectingQQ] = useState(false)
  const gmailAuthorized = provider === "gmail" && isGmailAuthorized(seed.id)
  const microsoftAuthorized = provider === "microsoft" && isMicrosoftAuthorized(seed.id)
  const isImapProvider = ["qq", "netease163", "netease126", "yeah"].includes(provider)

  const [saving, setSaving] = useState(false)
  const [showConnection, setShowConnection] = useState(false)
  const [showDanger, setShowDanger] = useState(false)
  const connected = gmailAuthorized || microsoftAuthorized || (provider !== "gmail" && provider !== "microsoft" && Boolean(loadSecret(seed.id)))
  const busy = saving || authorizing || loggingIn || connectingQQ
  const dirty = Boolean(baseline && accountSettingsChanged(baseline, name, enabled))
  function savedConnection() {
    return baseline ? requireEditableAccount(baseline, editorOrigin.current) : undefined
  }

  async function persist() {
    if (!baseline || !dirty || busy || saveLock.current || connectionLock.current) return
    saveLock.current = true
    setSaving(true)
    try {
      const updated = await withAccountOperation(baseline.id, () => saveExistingAccountSettings(baseline, editorOrigin.current, name, enabled))
      setBaseline(updated)
      setName(updated.name)
      setEnabled(updated.enabled)
      setLoginStatus("设置已保存")
      onSaved()
    } catch (error) { setLoginStatus(String((error as any)?.message ?? error)) }
    finally { saveLock.current = false; setSaving(false) }
  }

  async function connectGmail() {
    if (busy || dirty || saveLock.current || connectionLock.current) return
    connectionLock.current = true
    setAuthorizing(true)
    setLoginStatus("正在打开 Google 授权")
    try {
      const account = savedConnection() ?? { ...seed, provider: "gmail" as const, name: name.trim() || "Gmail", address: address.trim(), enabled }
      const updated = await authorizeGmail(account)
      setAddress(updated.address)
      setName(updated.name)
      setEnabled(updated.enabled)
      setBaseline(updated)
      setShowConnection(false)
      onSaved()
      try {
        await renewBackgroundPushCredential(updated)
        setLoginStatus("Google 已连接")
      } catch (error) {
        setLoginStatus("本机已连接；后台推送凭据未更新：" + String((error as any)?.message ?? error))
      }
    } catch (error) {
      setLoginStatus(String((error as any)?.message ?? error))
    } finally { connectionLock.current = false; setAuthorizing(false) }
  }

  async function disconnectGoogle() {
    if (busy || dirty || saveLock.current || connectionLock.current) return
    connectionLock.current = true
    setAuthorizing(true)
    try {
      savedConnection()
      await detachBackgroundPushAccount(seed.id)
      savedConnection()
      disconnectGmail(seed.id)
      setLoginStatus("已断开 Google 本机连接及该账号的后台推送；Google 应用授权可在账号安全页撤销")
      onSaved()
    } catch (error) { setLoginStatus(String((error as any)?.message ?? error)) }
    finally { connectionLock.current = false; setAuthorizing(false) }
  }

  async function connectMicrosoft() {
    if (busy || dirty || saveLock.current || connectionLock.current) return
    connectionLock.current = true
    setAuthorizing(true)
    setLoginStatus("正在打开 Microsoft 365 授权")
    try {
      const account = savedConnection() ?? { ...seed, provider: "microsoft" as const, name: name.trim() || "Microsoft 365", address: address.trim(), enabled }
      const updated = await authorizeMicrosoft(account)
      setAddress(updated.address)
      setName(updated.name)
      setEnabled(updated.enabled)
      setBaseline(updated)
      setShowConnection(false)
      onSaved()
      try {
        await renewBackgroundPushCredential(updated)
        setLoginStatus("Microsoft 365 已连接")
      } catch (error) {
        setLoginStatus("本机已连接；后台推送凭据未更新：" + String((error as any)?.message ?? error))
      }
    } catch (error) { setLoginStatus(String((error as any)?.message ?? error)) }
    finally { connectionLock.current = false; setAuthorizing(false) }
  }

  async function disconnectMicrosoftAccount() {
    if (busy || dirty || saveLock.current || connectionLock.current) return
    connectionLock.current = true
    setAuthorizing(true)
    try {
      savedConnection()
      await detachBackgroundPushAccount(seed.id)
      savedConnection()
      disconnectMicrosoft(seed.id)
      setLoginStatus("已断开 Microsoft 365 连接")
      onSaved()
    } catch (error) { setLoginStatus(String((error as any)?.message ?? error)) }
    finally { connectionLock.current = false; setAuthorizing(false) }
  }

  const imapAuthorizationPortal: Partial<Record<Provider, string>> = {
    qq: "https://wx.mail.qq.com/account",
    netease163: "https://mail.163.com/?dv=pc",
    netease126: "https://mail.126.com/",
    yeah: "https://www.yeah.net/",
  }

  function authorizationCodeFromText(value: string | null) {
    const source = value?.trim() ?? ""
    if (!source) return ""
    if (provider === "qq") {
      const compact = source.replace(/\s+/g, "")
      if (/^[A-Za-z0-9]{16}$/.test(compact)) return compact
      return source.match(/(?:^|[^A-Za-z0-9])([A-Za-z0-9]{16})(?=$|[^A-Za-z0-9])/)?.[1] ?? ""
    }
    if (provider === "netease163") return /^[A-Za-z0-9]{16}$/.test(source) ? source : ""
    const compact = source.replace(/\s+/g, "")
    return /^[A-Za-z0-9_-]{6,64}$/.test(compact) ? compact : ""
  }

  async function pasteAuthorizationCode(showMissingMessage = true) {
    const pasted = authorizationCodeFromText(await Pasteboard.getString())
    if (!pasted) {
      if (showMissingMessage) setLoginStatus(`剪贴板里没有可用的${providerName(provider)}授权码`)
      return ""
    }
    setSecret(pasted)
    setLoginStatus(`授权码已填入（尾号 ${pasted.slice(-4)}），请连接邮箱`)
    return pasted
  }

  async function visibleImapAddress(web: WebViewController) {
    const domains: Partial<Record<Provider, string>> = { qq: "qq.com", netease163: "163.com" }
    const domain = domains[provider]
    if (!domain) return ""
    try {
      const candidates = await web.evaluateJavaScript<string[]>(`
        const emails = []
        const visit = currentWindow => {
          try {
            const text = currentWindow.document.body?.innerText ?? ""
            emails.push(...(text.match(/[A-Z0-9._%+-]+@(?:qq\\.com|163\\.com)\\b/gi) ?? []))
            for (const frame of currentWindow.frames) visit(frame)
          } catch {}
        }
        visit(window)
        return [...new Set(emails.map(email => email.toLowerCase()))]
      `)
      const expected = new RegExp(`^[^\\s@]+@${domain.replace(".", "\\.")}$`, "i")
      return candidates?.find(item => expected.test(item)) ?? ""
    } catch {
      return ""
    }
  }

  async function openImapAuthorization() {
    const url = imapAuthorizationPortal[provider]
    if (!url || busy || dirty || saveLock.current || connectionLock.current) return
    const web = new WebViewController()
    connectionLock.current = true
    setAuthorizing(true)
    let pasteboardChangeCount: number
    try { pasteboardChangeCount = await Pasteboard.changeCount } catch (error) { connectionLock.current = false; setAuthorizing(false); web.dispose(); setLoginStatus(String((error as any)?.message ?? error)); return }
    try {
      if (provider === "qq" || provider === "netease163") {
        web.setCustomUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
      }
      if (provider === "qq" || provider === "netease163") {
        web.shouldAllowRequest = async request => {
          if (!request.url) return true
          if (provider === "qq") {
            try {
              const host = new URL(request.url).hostname.toLowerCase()
              return host !== "wap.mail.qq.com" && host !== "w.mail.qq.com"
            } catch { return true }
          }
          if (request.navigationType === "linkActivated" && /^https?:\/\//i.test(request.url)) {
            const targetURL = request.url
            setTimeout(() => { void web.loadURL(targetURL) }, 0)
            return false
          }
          return true
        }
      }
      setLoginStatus(`正在打开${providerName(provider)}官方页面`)
      const loaded = await web.loadURL(url)
      if (!loaded) throw new Error("官方页面加载失败")
      await web.present({ fullscreen: true, navigationTitle: `${providerName(provider)}官方授权` })

      const detectedAddress = await visibleImapAddress(web)
      const pasteboardChanged = await Pasteboard.changeCount !== pasteboardChangeCount
      const detectedCode = pasteboardChanged ? authorizationCodeFromText(await Pasteboard.getString()) : ""
      if (initial && detectedAddress && detectedAddress !== initial.address.trim().toLowerCase()) throw new Error("授权邮箱与当前账号不一致，请重新登录正确邮箱")
      if (detectedAddress && !initial) setAddress(detectedAddress)
      if (detectedCode) setSecret(detectedCode)

      const email = initial ? initial.address.trim().toLowerCase() : detectedAddress || address.trim().toLowerCase()
      if (email && detectedCode) {
        await connectImap(email, detectedCode, true)
      } else if (detectedAddress) {
        setLoginStatus(`已识别${providerName(provider)}地址，请复制授权码后点“粘贴授权码”`)
      } else if (detectedCode) {
        setLoginStatus(`授权码已填入，请确认${providerName(provider)}地址后连接`)
      } else {
        setLoginStatus(provider === "qq" || provider === "netease163" ? "未识别到本次授权信息，请填写邮箱地址并粘贴授权码" : "请粘贴刚生成的邮箱授权码")
      }
    } catch (error) {
      setLoginStatus(String((error as any)?.message ?? error))
    } finally {
      connectionLock.current = false
      setAuthorizing(false)
      web.dispose()
    }
  }

  async function connectImap(addressInput = address, authorizationCode = secret, fromAuthorization = false) {
    if (!imapGatewayConfigured()) { setLoginStatus("QQ 和网易邮箱服务尚未上线"); return false }
    const email = addressInput.trim().toLowerCase()
    if (saving || dirty || connectingQQ || saveLock.current || (connectionLock.current && !fromAuthorization)) return false
    if (initial && email !== initial.address.trim().toLowerCase()) { setLoginStatus("授权邮箱与当前账号不一致"); return false }
    const code = authorizationCode.replace(/\s+/g, "")
    const domains: Partial<Record<Provider, string>> = { qq: "qq.com", netease163: "163.com", netease126: "126.com", yeah: "yeah.net" }
    const domain = domains[provider]
    if (!domain || !new RegExp(`^[^\\s@]+@${domain.replace(".", "\\.")}$`, "i").test(email)) { setLoginStatus(`请输入有效的${providerName(provider)}地址`); return false }
    if (!code) { setLoginStatus(`请输入${providerName(provider)}授权码`); return false }
    if (provider === "qq" && !/^[A-Za-z0-9]{16}$/.test(code)) { setLoginStatus("QQ 邮箱授权码应为 16 位字符"); return false }
    if (provider === "netease163" && !/^[A-Za-z0-9]{16}$/.test(code)) { setLoginStatus("网易 163 授权码应为 16 位字母或数字"); return false }
    setAddress(email)
    setSecret(code)
    const accounts = loadAccounts()
    const duplicate = !initial ? accounts.find(item => item.provider === provider && item.address.trim().toLowerCase() === email) : undefined
    const accountSeed = duplicate ?? accounts.find(item => item.id === seed.id) ?? seed
    const account: MailAccount = { ...accountSeed, provider, name: name.trim() || providerName(provider), address: email, baseUrl: "", enabled }
    if (!fromAuthorization) connectionLock.current = true
    setConnectingQQ(true)
    const codeSuffix = code.slice(-4)
    setLoginStatus(`正在连接${providerName(provider)}（授权码尾号 ${codeSuffix}）`)
    try {
      if (initial) savedConnection()
      const gatewayOrigin = loadPrivateDeployment().origin
      await testImapAccount(account, code)
      if (gatewayOrigin !== loadPrivateDeployment().origin) throw new Error("连接期间网关配置已变更，请重新连接")
      const latest = loadAccounts()
      const live = initial ? savedConnection()! : account
      const index = latest.findIndex(item => item.id === live.id)
      const renewed = initial ? live : { ...live, qqBeforeUID: undefined, qqPaginationEnded: false, syncState: undefined }
      saveSecret(renewed.id, code, renewed)
      if (index >= 0) latest[index] = renewed
      else latest.push(renewed)
      saveAccounts(latest)
      setBaseline(renewed)
      setSecret("")
      setLoginStatus(providerName(provider) + "已连接")
      onSaved()
      if (initial) setShowConnection(false)
      else dismiss()
      return true
    } catch (error) {
      setLoginStatus(`连接失败：${String((error as any)?.message ?? error)}（授权码尾号 ${codeSuffix}）`)
      return false
    } finally { if (!fromAuthorization) connectionLock.current = false; setConnectingQQ(false) }
  }

  useEffect(() => {
    if (!autoStartAuthorization || (provider !== "qq" && provider !== "netease163")) return
    const timer = setTimeout(() => { void openImapAuthorization() }, 200)
    return () => clearTimeout(timer)
  }, [])

  async function login() {
    if (busy || dirty || saveLock.current || connectionLock.current) return
    connectionLock.current = true
    setLoggingIn(true)
    setLoginStatus("正在登录")
    try {
      const account = savedConnection() ?? { ...seed, provider: "cloudmail" as const, name: name.trim() || "Cloud Mail", address: address.trim(), baseUrl: baseUrl.trim(), inboxPath: "/api/email/list", enabled }
      const updated = await withAccountOperation(account.id, () => loginCloudMail(account, secret, Boolean(initial)))
      setAddress(updated.address)
      setName(updated.name)
      setEnabled(updated.enabled)
      setBaseline(updated)
      setLoginStatus("登录成功")
      setSecret("")
      onSaved()
      if (initial) setShowConnection(false)
      else dismiss()
    } catch (error) {
      setLoginStatus(String((error as any)?.message ?? error))
    }
    connectionLock.current = false
    setLoggingIn(false)
  }

  const connectionForm = provider === "cloudmail" ? <>
    {!initial ? <TextField title="部署地址" prompt="https://mail.example.com" value={baseUrl} onChanged={setBaseUrl} disabled={busy} /> : null}
    <SecureField title="登录密码" value={secret} onChanged={setSecret} disabled={busy} />
    <Button title={loggingIn ? "正在登录…" : initial ? "验证登录" : "登录并保存"} systemImage="person.badge.key" action={login} disabled={busy || dirty || !baseUrl.trim() || !address.trim() || !secret} />
    <Text font="caption" foregroundStyle="secondaryLabel">密码仅用于本次登录，不会保存。</Text>
  </> : provider === "gmail" ? <>
    <Button title={authorizing ? "正在授权…" : gmailAuthorized ? "重新授权 Google" : "使用 Google 登录"} systemImage="person.badge.key" action={connectGmail} disabled={busy || dirty} />
  </> : provider === "microsoft" ? <>
    <Button title={authorizing ? "正在授权…" : microsoftAuthorized ? "重新授权 Microsoft 365" : "使用 Microsoft 365 登录"} systemImage="person.badge.key" action={connectMicrosoft} disabled={busy || dirty || !microsoftOAuthConfigured()} />
  </> : <>
    <Button title={authorizing ? "正在打开官方页面…" : "获取授权码"} systemImage="person.badge.key" action={openImapAuthorization} disabled={busy || dirty || !imapGatewayConfigured()} />
    <Text font="caption" foregroundStyle="secondaryLabel">在官方页面开启 IMAP 并复制授权码，返回后自动填入，也可手动粘贴。不会读取密码、短信或网页 Cookie。</Text>
    <HStack spacing={10}>
      <SecureField title="邮箱授权码" value={secret} onChanged={setSecret} disabled={busy || dirty} />
      <Button title="粘贴" systemImage="doc.on.clipboard" buttonStyle="plain" action={() => pasteAuthorizationCode()} disabled={busy || dirty} />
    </HStack>
    <Button title={connectingQQ ? "正在连接…" : initial ? "验证并更新授权码" : "连接并保存"} systemImage="checkmark.circle" action={() => connectImap()} disabled={busy || dirty || !imapGatewayConfigured() || !address.trim() || !secret.trim()} />
  </>

  return (
    <List navigationTitle={initial ? "编辑账号" : "添加账号"} navigationBarTitleDisplayMode="inline" toolbar={{
      cancellationAction: initial ? undefined : <Button title="取消" action={dismiss} />,
      confirmationAction: initial ? <Button title={saving ? "保存中…" : "保存"} action={persist} disabled={busy || !dirty} /> : undefined,
    }}>
      <Section header={<Text>账号信息</Text>}>
        {initial ? <HStack spacing={10}><Image systemName={providerIcon(provider)} foregroundStyle={providerColor(provider)} font="title2" frame={{ width: 30 }} /><Text>{providerName(provider)}</Text><Spacer /><Text font="caption" foregroundStyle={connected ? "systemGreen" : "systemOrange"}>{connected ? "已连接" : "未连接"}</Text></HStack> : <Picker title="邮箱服务" value={provider} onChanged={(value: any) => {
          const next = value as Provider
          if (initial && next !== initial.provider) { setLoginStatus("已有账号不能更改服务类型，请添加新账号"); return }
          setProvider(next)
          setSecret("")
          if (!initial) setName(providerName(next))
        }}>
          <Text tag="cloudmail">Cloud Mail</Text>
          {initial?.provider === "gmail" ? <Text tag="gmail">Gmail</Text> : null}
          {microsoftOAuthConfigured() || initial?.provider === "microsoft" ? <Text tag="microsoft">Microsoft 365</Text> : null}
          {imapGatewayConfigured() || initial?.provider === "qq" ? <Text tag="qq">QQ 邮箱</Text> : null}
          {imapGatewayConfigured() || initial?.provider === "netease163" ? <Text tag="netease163">网易 163</Text> : null}
          {imapGatewayConfigured() || initial?.provider === "netease126" ? <Text tag="netease126">网易 126</Text> : null}
          {imapGatewayConfigured() || initial?.provider === "yeah" ? <Text tag="yeah">Yeah 邮箱</Text> : null}
        </Picker>}
        <TextField title="显示名称" value={name} onChanged={setName} disabled={busy} />
        {initial || provider === "gmail" || provider === "microsoft" ? <HStack><Text>邮箱地址</Text><Spacer minLength={8} /><Text foregroundStyle="secondaryLabel" lineLimit={2}>{address || "授权后获取"}</Text></HStack> : <TextField title="邮箱地址" prompt="name@example.com" value={address} onChanged={setAddress} disabled={busy} />}
        {initial && provider === "cloudmail" ? <HStack><Text>部署地址</Text><Spacer minLength={8} /><Text foregroundStyle="secondaryLabel" lineLimit={2}>{baseUrl}</Text></HStack> : null}
        {initial && provider === "cloudmail" && baseline?.loginAddress && baseline.loginAddress !== address ? <HStack><Text>登录邮箱</Text><Spacer minLength={8} /><Text foregroundStyle="secondaryLabel" lineLimit={2}>{baseline.loginAddress}</Text></HStack> : null}
      </Section>
      <Section header={<Text>同步设置</Text>} footer={initial ? <Text>停用后不再同步此邮箱，并解除后台推送订阅。</Text> : undefined}>
        <Toggle title="启用此账号" value={enabled} onChanged={setEnabled} disabled={busy} />
      </Section>
      <Section header={<Text>连接管理</Text>}>
        {initial && connected ? <><ExpandableSettingsRow title={isImapProvider ? "更新授权码" : "重新登录"} expanded={showConnection} onChanged={setShowConnection} />{showConnection ? <>{connectionForm}</> : null}</> : connectionForm}
        {dirty ? <Text font="caption" foregroundStyle="secondaryLabel">请先保存账号设置，再管理连接。</Text> : null}
        {loginStatus ? <Text font="caption" foregroundStyle={loginStatus === "设置已保存" || loginStatus.endsWith("已连接") || loginStatus === "登录成功" ? "systemGreen" : "secondaryLabel"}>{loginStatus === "已登录" && connected ? "连接已保存" : loginStatus}</Text> : null}
      </Section>
      {initial?.provider === "cloudmail" && loadSecret(seed.id) ? (
        <Section header={<Text>站内邮箱</Text>} footer={<Text>管理这个 Cloud Mail 用户下的全部邮箱地址。</Text>}>
          <NavigationLink title="邮箱地址管理" disabled={busy || dirty} destination={<CloudMailboxesView connection={loadAccounts().find(item => item.id === initial.id) ?? initial} onConnectionChanged={updated => { setBaseline(updated); setAddress(updated.address); onSaved() }} />} />
        </Section>
      ) : null}

      {initial ? <Section>
        <><ExpandableSettingsRow title="高级操作" expanded={showDanger} onChanged={setShowDanger} />{showDanger ? <>
          {gmailAuthorized ? <ConfirmDestructiveRow title="断开 Google 连接" confirmTitle="确认断开" icon="link.badge.minus" message="将移除本机授权及该邮箱的后台推送订阅，邮件不会删除。" onConfirm={disconnectGoogle} disabled={busy || dirty} /> : null}
          {microsoftAuthorized ? <ConfirmDestructiveRow title="断开 Microsoft 365 连接" confirmTitle="确认断开" icon="link.badge.minus" message="将移除本机授权及该邮箱的后台推送订阅，邮件不会删除。" onConfirm={disconnectMicrosoftAccount} disabled={busy || dirty} /> : null}
          <ConfirmDestructiveRow title="删除连接" confirmTitle="确认删除连接" message="将移除本机账号、缓存及后台推送订阅；不删除服务端邮件。" disabled={busy || dirty} onConfirm={async () => {
            if (busy || dirty || saveLock.current || connectionLock.current) return
            connectionLock.current = true
            setAuthorizing(true)
            try {
              await withAccountOperation(initial.id, async () => {
                savedConnection()
                await detachBackgroundPushAccount(initial.id)
                savedConnection()
                removeAccount(savedConnection()!)
              })
              onSaved()
              dismiss()
            } catch (error) { setLoginStatus(String((error as any)?.message ?? error)) }
            finally { connectionLock.current = false; setAuthorizing(false) }
          }} />
          <Text font="caption" foregroundStyle="secondaryLabel">删除连接仅移除本机账号及其后台推送订阅，不删除邮箱服务端邮件。</Text>
        </> : null}</>
      </Section> : null}
    </List>
  )
}

export function AccountsView({ onChanged }: { onChanged: () => void }) {
  const dismiss = Navigation.useDismiss()
  const [accounts, setAccounts] = useState(loadAccounts())
  const [addingGmail, setAddingGmail] = useState(false)
  const [addingMicrosoft, setAddingMicrosoft] = useState(false)
  const [pushEnabled, setPushEnabled] = useState(hasBackgroundPushConfiguration())
  const [pushAdminToken, setPushAdminToken] = useState(loadBackgroundPushAdminToken())
  const [deploymentOrigin, setDeploymentOrigin] = useState(loadPrivateDeployment().origin || "")
  const [deploymentSecret, setDeploymentSecret] = useState("")
  function saveDeployment() {
    if (pushBusy || pushRequestLock.current || addingGmail || addingMicrosoft) return
    try {
      const previousOrigin = loadPrivateDeployment().origin
      if (deploymentOrigin.trim().replace(/\/+$/, "") !== previousOrigin && (pushEnabled || hasBackgroundPushConfiguration())) throw new Error("请先关闭旧网关的后台推送，再更换网关")
      if (deploymentOrigin.trim().replace(/\/+$/, "") !== previousOrigin && !deploymentSecret.trim()) throw new Error("更换网关必须填写该网关的独立密钥")
      savePrivateDeployment(deploymentOrigin, deploymentSecret || loadPrivateDeployment().clientSecret)
      setDeploymentOrigin(loadPrivateDeployment().origin)
      setDeploymentSecret("")
      if (previousOrigin !== loadPrivateDeployment().origin) {
        pushRequestGeneration.current++
        setPushAdminToken("")
        setPushEnabled(false)
        setPushDetails(null)
        setPushPolicies({})      }
      setGatewayStatus("邮件服务设置已保存")
      reload()
    } catch (error) { setGatewayStatus(String((error as any)?.message ?? error)) }
  }
  const [pushBusy, setPushBusy] = useState(false)
  const [pushDetails, setPushDetails] = useState<BackgroundPushStatus | null>(null)
  const [pushStatusKnown, setPushStatusKnown] = useState(false)
  const [pushPolicies, setPushPolicies] = useState<Record<string, NotificationPolicy>>({})
  const pushRequestLock = useRef(false)
  const pushRequestGeneration = useRef(0)
  const notificationCategories = [["primary", "主要"], ["updates", "服务通知"], ["promotions", "推广"], ["social", "社交"], ["forums", "论坛"]]
  function policyFor(id: string): NotificationPolicy {
    return pushPolicies[id] ?? pushDetails?.accounts?.find(a => a.id === id)?.notificationPolicy ?? { mode: "all", categories: [] }
  }
  function updatePolicy(id: string, update: (policy: NotificationPolicy) => NotificationPolicy) {
    if (pushBusy || pushRequestLock.current) return
    setPushPolicies(previous => ({ ...previous, [id]: update(previous[id] ?? pushDetails?.accounts?.find(a => a.id === id)?.notificationPolicy ?? { mode: "all", categories: [] }) }))
  }
  async function pushBaseline(): Promise<BackgroundPushStatus> {
    if (pushDetails?.configMutationVersion === 2 && pushDetails.configRevision) return pushDetails
    const result = await loadBackgroundPushStatus()
    setPushEnabled(result.enabled)
    setPushDetails(result)
    if (result.configMutationVersion !== 2 || !result.configRevision) throw new Error("请先升级 Worker，当前服务不支持安全的通知配置更新")
    if (result.enabled) throw new Error("已读取现有通知配置，请核对后重新操作")
    return result
  }
  async function recoverPushConfig(error: unknown) {
    if (error instanceof PushConfigError && (error.status === 409 || error.status === 428)) {
      setPushPolicies({})
      try {
        const latest = await loadBackgroundPushStatus()
        setPushDetails(latest)
        setPushEnabled(latest.enabled)
        return "通知配置已变化，已刷新，请重新确认设置"
      } catch { setPushDetails(null); return "通知配置已变化，读取最新状态失败，请重新打开账号设置" }
    }
    return String((error as any)?.message ?? error)
  }
  async function saveNotificationPolicies() {
    if (pushBusy || pushRequestLock.current || pushDetails?.configMutationVersion !== 2) return
    pushRequestLock.current = true
    pushRequestGeneration.current++
    setPushBusy(true)
    try {
      const result = await saveBackgroundNotificationPolicies(await pushBaseline(), pushPolicies)
      if (result.notificationPolicyVersion !== 1) throw new Error("Worker 未确认通知过滤配置")
      for (const [id, policy] of Object.entries(pushPolicies)) {
        const saved = result.accounts?.find(item => item.id === id)?.notificationPolicy
        if (!saved || saved.mode !== policy.mode || (policy.mode === "custom" && [...saved.categories].sort().join(",") !== [...policy.categories].sort().join(","))) throw new Error("服务端返回的过滤配置不一致")
      }
      setPushDetails(result)
      setPushPolicies({})
      setNotificationStatus("智能通知设置已保存")
    } catch (error) { setNotificationStatus(await recoverPushConfig(error)) }
    finally { pushRequestLock.current = false; setPushBusy(false) }
  }
  const [iCloudStatus, setICloudStatus] = useState<ICloudAccountBackupStatus | null>(null)
  const [iCloudBusy, setICloudBusy] = useState(false)
  const [status, setStatus] = useState("")
  const [showAdvanced, setShowAdvanced] = useState(!gmailOAuthConfigured())
  const [showGateway, setShowGateway] = useState(!gmailOAuthConfigured())
  const [showBackup, setShowBackup] = useState(false)
  const [showPush, setShowPush] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [showOtherProviders, setShowOtherProviders] = useState(false)
  const [gatewayStatus, setGatewayStatus] = useState("")
  const [backupStatus, setBackupStatus] = useState("")
  const [notificationStatus, setNotificationStatus] = useState("")
  const reload = () => { setAccounts(loadAccounts()); onChanged() }

  useEffect(() => {
    let mounted = true
    const generation = pushRequestGeneration.current
    loadBackgroundPushStatus().then(result => {
      if (!mounted || generation !== pushRequestGeneration.current) return
      setPushEnabled(result.enabled)
      setPushDetails(result)
      setPushStatusKnown(true)
    }).catch(error => { if (mounted && generation === pushRequestGeneration.current) { setPushStatusKnown(false); setNotificationStatus("通知状态读取失败：" + String((error as any)?.message ?? error)) } })
    getICloudAccountBackupStatus().then(result => {
      if (mounted) setICloudStatus(result)
    }).catch(error => {
      if (mounted) setBackupStatus(`iCloud 状态读取失败：${String((error as any)?.message ?? error)}`)
    })
    return () => { mounted = false }
  }, [])

  async function syncICloudAccounts() {
    if (iCloudBusy) return
    setICloudBusy(true)
    setBackupStatus("正在将账号配置同步到 iCloud")
    try {
      const result = await syncAccountsToICloud()
      setICloudStatus(result)
      setBackupStatus(`已将 ${result.accountCount} 个账号配置同步到 iCloud`)
    } catch (error) {
      setBackupStatus(`iCloud 同步失败：${String((error as any)?.message ?? error)}`)
    } finally { setICloudBusy(false) }
  }

  async function restoreICloudAccounts() {
    if (iCloudBusy) return
    setICloudBusy(true)
    setBackupStatus("正在从 iCloud 恢复账号配置")
    try {
      const beforeIds = new Set(loadAccounts().map(item => item.id))
      const restored = await restoreAccountsFromICloud()
      reload()
      const result = await getICloudAccountBackupStatus()
      setICloudStatus(result)
      setBackupStatus(result.backupExists ? `已从 iCloud 恢复 ${restored.length} 个账号配置` : "iCloud 中没有账号备份")
    } catch (error) {
      setBackupStatus(`iCloud 恢复失败：${String((error as any)?.message ?? error)}`)
    } finally { setICloudBusy(false) }
  }

  async function importPushKey() {
    if (pushBusy || pushRequestLock.current) return
    pushRequestLock.current = true
    pushRequestGeneration.current++
    setPushBusy(true)
    setNotificationStatus("正在导入新 Key、同步 Worker 并验证远程推送")
    try {
      saveBackgroundPushAdminToken(pushAdminToken)
      const result = await importAndConfigureBackgroundPush(loadAccounts(), loadMessageSnapshot(), await pushBaseline())
      setPushEnabled(true)
      setPushDetails(result)
      setNotificationStatus(`通知设置已保存，已提交至 ${result.verification.deliveredTo} 台设备`)
    } catch (error) {
      setNotificationStatus("Remote Push Key 同步失败：" + await recoverPushConfig(error))
    } finally { pushRequestLock.current = false; setPushBusy(false) }
  }

  async function enablePush() {
    if (pushBusy || pushRequestLock.current) return
    pushRequestLock.current = true
    pushRequestGeneration.current++
    setPushBusy(true)
    setNotificationStatus("正在启用后台邮件推送")
    try {
      saveBackgroundPushAdminToken(pushAdminToken)
      const result = await configureBackgroundPush(loadAccounts(), loadMessageSnapshot(), await pushBaseline())
      setPushEnabled(true)
      setPushDetails(result)
      setNotificationStatus(`后台推送配置已同步，正在监控 ${result.accountCount} 个邮箱`)
    } catch (error) {
      setNotificationStatus(await recoverPushConfig(error))
    } finally { pushRequestLock.current = false; setPushBusy(false) }
  }

  async function testPush() {
    if (pushBusy || pushRequestLock.current) return
    pushRequestLock.current = true
    pushRequestGeneration.current++
    setPushBusy(true)
    setNotificationStatus("正在使用 Worker 已保存的订阅发送测试")
    try {
      saveBackgroundPushAdminToken(pushAdminToken)
      const result = await testBackgroundPush()
      setNotificationStatus(`测试通知已提交至 ${result.deliveredTo} 台设备`)
    } catch (error) {
      setNotificationStatus(await recoverPushConfig(error))
    } finally { pushRequestLock.current = false; setPushBusy(false) }
  }

  async function disablePush() {
    if (pushBusy || pushRequestLock.current) return
    pushRequestLock.current = true
    pushRequestGeneration.current++
    setPushBusy(true)
    setNotificationStatus("正在关闭后台邮件推送")
    try {
      const result = await clearBackgroundPush(await pushBaseline())
      setPushEnabled(false)
      setPushDetails(result)
      setPushPolicies({})
      setNotificationStatus("后台推送已关闭，Worker 中的所有者配置已删除")
    } catch (error) {
      setNotificationStatus(await recoverPushConfig(error))
    } finally { pushRequestLock.current = false; setPushBusy(false) }
  }

  async function addMicrosoft() {
    if (addingMicrosoft || addingGmail || pushRequestLock.current) return
    if (!microsoftOAuthConfigured()) {
      setStatus("Microsoft 365 登录服务配置中，请稍后再试")
      return
    }
    setAddingMicrosoft(true)
    setStatus("正在打开 Microsoft 365 登录")
    try {
      const updated = await authorizeMicrosoft(makeAccount("microsoft"))
      try { await renewBackgroundPushCredential(updated); setStatus("Microsoft 365 邮箱已添加") } catch (error) { setStatus("本机已连接；后台推送凭据未更新：" + String((error as any)?.message ?? error)) }
      reload()
    } catch (error) { setStatus(String((error as any)?.message ?? error)) }
    finally { setAddingMicrosoft(false) }
  }

  async function addGmail() {
    if (addingGmail || addingMicrosoft || pushRequestLock.current) return
    if (!gmailOAuthConfigured()) { setShowAdvanced(true); setShowGateway(true); setStatus("请先完成邮件服务设置"); return }
    setAddingGmail(true)
    setStatus("正在打开 Google 登录")
    try {
      const updated = await authorizeGmail(makeAccount("gmail"))
      try { await renewBackgroundPushCredential(updated); setStatus("邮箱已添加") } catch (error) { setStatus("本机已连接；后台推送凭据未更新：" + String((error as any)?.message ?? error)) }
      reload()
    } catch (error) {
      setStatus(String((error as any)?.message ?? error))
    } finally { setAddingGmail(false) }
  }

  function addImapProvider(provider: "qq" | "netease163") {
    Navigation.present(<AccountEditor initialProvider={provider} autoStartAuthorization onSaved={reload} />)
  }

  function addCloudMail() {
    Navigation.present(<AccountEditor initialProvider="cloudmail" onSaved={reload} />)
  }

  return (
    <List navigationTitle="邮箱账号" navigationBarTitleDisplayMode="inline" toolbar={{ topBarTrailing: <Button title="完成" action={dismiss} /> }}>
      <Section header={<Text>我的邮箱</Text>}>
        {!accounts.length ? <VStack alignment="leading" spacing={6} padding={{ vertical: 8 }}>
          <Text fontWeight="semibold">尚未添加邮箱</Text>
          <Text font="subheadline" foregroundStyle="secondaryLabel">添加邮箱后，即可在收件箱统一查看邮件。</Text>
        </VStack> : null}
        {accounts.map(account => {
          const connected = account.provider === "gmail" ? isGmailAuthorized(account.id) : account.provider === "microsoft" ? isMicrosoftAuthorized(account.id) : Boolean(loadSecret(account.id)) && (account.provider === "cloudmail" || imapGatewayConfigured())
          return <NavigationLink key={account.id} destination={<AccountEditor initial={account} onSaved={reload} />}>
            <HStack spacing={12}>
              <Image systemName={providerIcon(account.provider)} foregroundStyle={providerColor(account.provider)} font="title2" frame={{ width: 32, height: 36 }} />
              <VStack alignment="leading" spacing={4}>
                <Text fontWeight="medium" lineLimit={1}>{account.address || account.name}</Text>
                <Text font="caption" foregroundStyle="secondaryLabel">{providerName(account.provider)}</Text>
              </VStack>
              <Spacer />
              <Text font="caption" foregroundStyle={account.enabled && connected ? "secondaryLabel" : "systemOrange"}>{!account.enabled ? "已停用" : connected ? "已连接" : account.provider !== "cloudmail" && !gmailOAuthConfigured() ? "需配置服务" : "需登录"}</Text>
            </HStack>
          </NavigationLink>
        })}
      </Section>
      <Section header={<Text>添加邮箱</Text>}>
        <Button action={addGmail} disabled={addingGmail || addingMicrosoft || pushBusy} buttonStyle="plain">
          <HStack spacing={12}>
            <Image systemName="g.circle.fill" foregroundStyle="systemRed" font="title2" frame={{ width: 32 }} />
            <VStack alignment="leading" spacing={4}>
              <Text fontWeight="medium">Gmail</Text>
              <Text font="caption" foregroundStyle="secondaryLabel">使用 Google 账号登录</Text>
            </VStack>
            <Spacer />
            {addingGmail ? <ProgressView /> : <Image systemName="plus.circle" foregroundStyle="systemBlue" font="title3" />}
          </HStack>
        </Button>
        <><ExpandableSettingsRow title="其他邮箱服务" expanded={showOtherProviders} onChanged={setShowOtherProviders} />{showOtherProviders ? <>
          <Button title="Cloud Mail" systemImage="cloud.fill" action={addCloudMail} disabled={addingGmail || addingMicrosoft || pushBusy} />
          {imapGatewayConfigured() ? <Button title="QQ 邮箱" systemImage="q.circle.fill" action={() => addImapProvider("qq")} disabled={addingGmail || addingMicrosoft || pushBusy} /> : null}
          {imapGatewayConfigured() ? <Button title="网易 163" systemImage="envelope.fill" action={() => addImapProvider("netease163")} disabled={addingGmail || addingMicrosoft || pushBusy} /> : null}
          <Button title={addingMicrosoft ? "正在连接…" : "Microsoft 365"} systemImage="m.circle.fill" action={addMicrosoft} disabled={addingMicrosoft || addingGmail || !microsoftOAuthConfigured()} />
        </> : null}</>
        {status ? <Text font="caption" foregroundStyle="secondaryLabel">{status}</Text> : null}
      </Section>
      <Section header={<Text>偏好设置</Text>}>
        <><ExpandableSettingsRow title={pushStatusKnown || pushDetails ? (pushEnabled ? "邮件通知 · 已开启" : "邮件通知") : "邮件通知 · 待核实"} expanded={showPush} onChanged={setShowPush} />{showPush ? <>
        <SecureField title="通知服务管理员密钥" value={pushAdminToken} onChanged={setPushAdminToken} />
         <Text font="caption" foregroundStyle={pushAdminToken.trim() ? "systemGreen" : "systemRed"}>{pushAdminToken.trim() ? "已填写管理员密钥" : "请填写管理员密钥"}</Text>
        <Button title="导入通知订阅密钥" systemImage="doc.on.clipboard" action={importPushKey} disabled={pushBusy || !pushAdminToken.trim()} />
        <HStack spacing={12}>
          <Image systemName={pushEnabled ? "bell.badge.fill" : "bell.slash.fill"} foregroundStyle={pushEnabled ? "systemGreen" : "secondaryLabel"} frame={{ width: 28 }} />
          <VStack alignment="leading" spacing={3}>
            <Text fontWeight="semibold">后台接收</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">{pushStatusKnown || pushDetails ? (pushEnabled ? "已启用" : "未启用") : "未核实服务端状态"}</Text>
          </VStack>
          <Spacer />
          <Button title={pushBusy ? "处理中" : pushEnabled ? "更新" : "开启"} systemImage={pushEnabled ? "arrow.clockwise" : "bell.badge"} action={enablePush} disabled={pushBusy || !pushAdminToken.trim()} />
        </HStack>
        {pushEnabled ? <Button title="发送测试通知" systemImage="paperplane" action={testPush} disabled={pushBusy || !pushAdminToken.trim()} /> : null}
        {pushDetails?.accounts?.map(account => <Text key={account.id} font="caption" foregroundStyle={account.active ? "secondaryLabel" : "systemRed"}>{account.provider}：{account.active ? `正常${account.lastCheckedAt ? `，上次检查 ${account.lastCheckedAt}` : ""}` : account.lastError || "检查失败"}</Text>)}
        {pushEnabled && pushDetails?.notificationPolicyVersion === 1 && pushDetails?.configMutationVersion === 2 ? <>
          {pushDetails.accounts?.map(account => {
            const policy = policyFor(account.id)
            return <VStack key={account.id} alignment="leading" spacing={8}>
              <Text fontWeight="medium">{account.address ?? accounts.find(item => item.id === account.id)?.address ?? account.provider}</Text>
              <Picker title="通知范围" disabled={pushBusy} value={policy.mode} onChanged={(value: string) => { if (value === "all" || value === "important" || value === "custom" || value === "off") updatePolicy(account.id, current => ({ ...current, mode: value })) }}>
                <Text tag="all">全部邮件</Text><Text tag="important">仅重要邮件</Text><Text tag="custom">自定义类别</Text><Text tag="off">关闭此账号通知</Text>
              </Picker>
              {policy.mode === "custom" ? notificationCategories.map(([key, title]) => <Toggle key={key} title={title} disabled={pushBusy} value={policy.categories.includes(key)} onChanged={value => updatePolicy(account.id, current => ({ ...current, categories: value ? [...new Set([...current.categories, key])] : current.categories.filter(item => item !== key) }))} />) : null}
            </VStack>
          })}
          <Text font="caption" foregroundStyle="secondaryLabel">重要标记及验证码邮件不受类别过滤影响；关闭账号通知时全部静音。</Text>
          <Button title="保存智能通知" action={saveNotificationPolicies} disabled={pushBusy || !Object.keys(pushPolicies).length} />
        </> : null}
        {pushEnabled && pushDetails?.configMutationVersion !== 2 ? <Text font="caption" foregroundStyle="secondaryLabel">请先升级 Worker，通知配置需要版本校验。</Text> : null}
        {pushEnabled ? <ConfirmDestructiveRow title="关闭通知并清除服务端配置" confirmTitle="确认关闭通知" message="将停止所有后台邮件推送并删除 Worker 中的所有者配置。" onConfirm={disablePush} disabled={pushBusy} /> : null}
          {notificationStatus ? <Text font="caption" foregroundStyle="secondaryLabel">{notificationStatus}</Text> : null}
          <Text font="caption" foregroundStyle="secondaryLabel">开启后，私有邮件服务会保存邮箱刷新令牌及通知订阅密钥，用于后台接收邮件。</Text>
        </> : null}</>
        <><ExpandableSettingsRow title="iCloud 备份" expanded={showBackup} onChanged={setShowBackup} />{showBackup ? <>
        <HStack spacing={12}>
          <Image systemName={iCloudStatus?.available ? "icloud.fill" : "icloud.slash.fill"} foregroundStyle={iCloudStatus?.available ? "systemBlue" : "secondaryLabel"} frame={{ width: 28 }} />
          <VStack alignment="leading" spacing={3}>
            <Text fontWeight="semibold">iCloud Drive</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">{!iCloudStatus ? "正在读取状态" : !iCloudStatus.available ? "未启用或未授权" : iCloudStatus.backupExists ? `已有 ${iCloudStatus.accountCount} 个账号备份` : "尚无账号备份"}</Text>
          </VStack>
        </HStack>
        {iCloudStatus?.updatedAt ? <Text font="caption" foregroundStyle="secondaryLabel">最近同步：{new Date(iCloudStatus.updatedAt).toLocaleString("zh-CN")}</Text> : null}
        <Button title={iCloudBusy ? "正在处理" : "立即同步到 iCloud"} systemImage="arrow.up.icloud" action={syncICloudAccounts} disabled={iCloudBusy || iCloudStatus?.available === false} />
        <Button title="从 iCloud 恢复" systemImage="arrow.down.icloud" action={restoreICloudAccounts} disabled={iCloudBusy || !iCloudStatus?.backupExists} />
          {backupStatus ? <Text font="caption" foregroundStyle="secondaryLabel">{backupStatus}</Text> : null}
          <Text font="caption" foregroundStyle="secondaryLabel">仅备份账号设置，不包含密码或授权凭据。</Text>
        </> : null}</>
        <><ExpandableSettingsRow title="高级设置" expanded={showAdvanced} onChanged={setShowAdvanced} />{showAdvanced ? <>
          <><ExpandableSettingsRow title={gmailOAuthConfigured() ? "私有邮件服务 · 已配置" : "私有邮件服务 · 未配置"} expanded={showGateway} onChanged={setShowGateway} />{showGateway ? <>
          <TextField title="服务地址" value={deploymentOrigin} onChanged={setDeploymentOrigin} />
          <SecureField title="访问密钥" value={deploymentSecret} onChanged={setDeploymentSecret} />
          <Button title="保存设置" action={saveDeployment} disabled={!deploymentOrigin.trim() || (!deploymentSecret.trim() && deploymentOrigin.trim().replace(/\/+$/, "") !== loadPrivateDeployment().origin) || pushBusy || addingGmail || addingMicrosoft} />
          <Text font="caption" foregroundStyle="secondaryLabel">填写私有 Worker 的 HTTPS 地址与 RELAY_CLIENT_SECRET。密钥仅保存在本机。更换服务地址可能需要重新授权。</Text>
            {gatewayStatus ? <Text font="caption" foregroundStyle="secondaryLabel">{gatewayStatus}</Text> : null}
          </> : null}</>
          <><ExpandableSettingsRow title="连接详情" expanded={showDiagnostics} onChanged={setShowDiagnostics} />{showDiagnostics ? <>
            <Text font="caption" foregroundStyle="secondaryLabel">{gmailConnectionStage() || "暂无连接记录"}</Text>
          </> : null}</>
        </> : null}</>
      </Section>
    </List>
  )
}
