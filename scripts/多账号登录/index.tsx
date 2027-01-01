import {
  Button, HStack, Image, List, Navigation, NavigationLink, NavigationStack,
  Script, Section, Spacer, Text, TextField, VStack, WebView,
  useRef, useState,
} from "scripting"
import {
  addIdentity, addService, cookieForRestore, identitiesOf, identityStatus,
  nextIdentityLabel, normalizeServiceUrl, parseSnapshot, parseState,
  removeIdentity, removeService, sanitizeStorage, serializeCookies,
  snapshotHasSession, touchClosed, touchOpened,
  type Identity, type Service, type SessionSnapshot, type State,
} from "./core"

const VERSION = "0.1.0"
const STATE_KEY = "multi-account.state.v1"
const sessionKey = (identityId: string) => "multi-account.session." + identityId

function loadState(): State {
  try {
    return parseState(Storage.get(STATE_KEY))
  } catch {
    return parseState(null)
  }
}

function saveState(state: State): void {
  if (!Storage.set(STATE_KEY, state)) throw new Error("保存失败，请重试")
}

function readSnapshot(identityId: string): SessionSnapshot | null {
  try {
    return parseSnapshot(Keychain.get(sessionKey(identityId)))
  } catch {
    return null
  }
}

const CAPTURE_STORAGE_JS = `
  const dump = (store) => {
    const out = {}
    try {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i)
        if (k !== null) out[k] = store.getItem(k)
      }
    } catch (e) {}
    return out
  }
  return JSON.stringify({
    origin: location.origin,
    local: dump(window.localStorage),
    session: dump(window.sessionStorage),
  })
`

function restoreStorageJS(local: Record<string, string>, session: Record<string, string>): string {
  return `
    const local = ${JSON.stringify(local)}
    const session = ${JSON.stringify(session)}
    try { for (const k in local) window.localStorage.setItem(k, local[k]) } catch (e) {}
    try { for (const k in session) window.sessionStorage.setItem(k, session[k]) } catch (e) {}
    return true
  `
}

interface Pane {
  service: Service
  identity: Identity
  controller: InstanceType<typeof WebViewController>
}

function PaneView({ pane, busy, onClose }: {
  pane: Pane
  busy: boolean
  onClose: () => void
}) {
  const controller = pane.controller
  return <NavigationStack presentationDetents={["large"]}>
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationTitle={pane.service.name + " · " + pane.identity.label}
      navigationBarTitleDisplayMode="inline"
      toolbar={{
        topBarLeading: [
          <Button title="后退" systemImage="chevron.left" labelStyle="iconOnly"
            action={() => controller.goBack()} />,
          <Button title="前进" systemImage="chevron.right" labelStyle="iconOnly"
            action={() => controller.goForward()} />,
          <Button title="刷新" systemImage="arrow.clockwise" labelStyle="iconOnly"
            action={() => controller.reload()} />,
        ],
        topBarTrailing: <Button title={busy ? "保存中…" : "关闭并保存"}
          disabled={busy} action={onClose} />,
      }}>
      <WebView controller={controller}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
    </VStack>
  </NavigationStack>
}

function ServiceForm({ title, initialName, initialUrl, submitTitle, onSubmit, onCancel }: {
  title: string
  initialName: string
  initialUrl: string
  submitTitle: string
  onSubmit: (name: string, url: string) => string | null
  onCancel: () => void
}) {
  const [name, setName] = useState(initialName)
  const [url, setUrl] = useState(initialUrl)
  const [error, setError] = useState("")
  function submit() {
    const problem = onSubmit(name, url)
    if (problem) setError(problem)
  }
  return <NavigationStack presentationDetents={["large"]}>
    <List listStyle="insetGroup" navigationTitle={title} navigationBarTitleDisplayMode="inline"
      toolbar={{
        topBarLeading: <Button title="取消" action={onCancel} />,
        topBarTrailing: <Button title={submitTitle} action={submit} />,
      }}>
      <Section header={<Text>服务</Text>}
        footer={<Text>填这个软件的网页版地址。每个账号会在独立的网页容器里登录，互不串号。</Text>}>
        <TextField title="名称" prompt="例如 ChatGPT" value={name} onChanged={setName} />
        <TextField title="网址" prompt="https://…" value={url} onChanged={setUrl}
          keyboardType="URL" textInputAutocapitalization="never" />
        {error ? <Text font="caption" foregroundStyle="systemRed">{error}</Text> : null}
      </Section>
    </List>
  </NavigationStack>
}

function IdentityForm({ title, initialLabel, submitTitle, onSubmit, onCancel }: {
  title: string
  initialLabel: string
  submitTitle: string
  onSubmit: (label: string) => void
  onCancel: () => void
}) {
  const [label, setLabel] = useState(initialLabel)
  return <NavigationStack presentationDetents={["large"]}>
    <List listStyle="insetGroup" navigationTitle={title} navigationBarTitleDisplayMode="inline"
      toolbar={{
        topBarLeading: <Button title="取消" action={onCancel} />,
        topBarTrailing: <Button title={submitTitle} action={() => onSubmit(label)} />,
      }}>
      <Section footer={<Text>给这个账号起个名字，方便区分。保存后会打开登录页，登录一次即可，之后打开自动恢复。</Text>}>
        <TextField title="账号名称" prompt="例如 工作号" value={label} onChanged={setLabel} />
      </Section>
    </List>
  </NavigationStack>
}

function ServicePage({ serviceId, state, update, openPane, notice, setNotice }: {
  serviceId: string
  state: State
  update: (mutate: (draft: State) => void) => void
  openPane: (service: Service, identity: Identity) => void
  notice: string
  setNotice: (text: string) => void
}) {
  const [showAdd, setShowAdd] = useState(false)
  const [editing, setEditing] = useState<Identity | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Identity | null>(null)
  const [confirmDeleteService, setConfirmDeleteService] = useState(false)
  const [showEditService, setShowEditService] = useState(false)

  const service = state.services.find(s => s.id === serviceId)
  if (!service) {
    return <List listStyle="insetGroup" navigationTitle="服务">
      <Section><Text foregroundStyle="secondaryLabel">这个服务已被删除。</Text></Section>
    </List>
  }
  const identities = identitiesOf(state, service.id)

  function createIdentity(label: string) {
    const draft: State = JSON.parse(JSON.stringify(state))
    const created = addIdentity(draft, service!.id, label, Date.now(), Math.random())
    update(next => { next.identities.push(created) })
    setShowAdd(false)
    openPane(service!, created)
  }

  function deleteIdentity(identity: Identity) {
    update(draft => { removeIdentity(draft, identity.id) })
    try { Keychain.remove(sessionKey(identity.id)) } catch { /* 已删 */ }
    setPendingDelete(null)
    setNotice("已删除账号「" + identity.label + "」及其保存的登录态")
  }

  function deleteService() {
    const removed = identitiesOf(state, service!.id)
    update(draft => { removeService(draft, service!.id) })
    for (const identity of removed) {
      try { Keychain.remove(sessionKey(identity.id)) } catch { /* 已删 */ }
    }
    setConfirmDeleteService(false)
    setNotice("已删除服务「" + service!.name + "」和它的全部账号")
  }

  return <List listStyle="insetGroup" navigationTitle={service.name}
    navigationBarTitleDisplayMode="inline"
    toolbar={{
      topBarTrailing: <Button title="新账号" systemImage="plus" labelStyle="iconOnly"
        action={() => setShowAdd(true)} />,
    }}
    sheet={[
      {
        isPresented: showAdd, onChanged: setShowAdd,
        content: <IdentityForm title="新账号" submitTitle="创建并登录"
          initialLabel={nextIdentityLabel(state, service.id)}
          onSubmit={createIdentity} onCancel={() => setShowAdd(false)} />,
      },
      {
        isPresented: editing !== null,
        onChanged: (shown: boolean) => { if (!shown) setEditing(null) },
        content: editing
          ? <IdentityForm title="改名" submitTitle="保存" initialLabel={editing.label}
              onSubmit={label => {
                const trimmed = label.trim()
                if (trimmed) {
                  update(draft => {
                    const target = draft.identities.find(i => i.id === editing.id)
                    if (target) target.label = trimmed
                  })
                }
                setEditing(null)
              }}
              onCancel={() => setEditing(null)} />
          : <VStack />,
      },
      {
        isPresented: showEditService, onChanged: setShowEditService,
        content: <ServiceForm title="编辑服务" submitTitle="保存"
          initialName={service.name} initialUrl={service.url}
          onSubmit={(name, url) => {
            try {
              const normalized = normalizeServiceUrl(url)
              update(draft => {
                const target = draft.services.find(s => s.id === service.id)
                if (target) {
                  target.name = name.trim() || target.name
                  target.url = normalized
                }
              })
              setShowEditService(false)
              return null
            } catch (e) {
              return String(e instanceof Error ? e.message : e)
            }
          }}
          onCancel={() => setShowEditService(false)} />,
      },
    ]}>
    <Section header={<Text>账号</Text>}
      footer={<Text>每个账号独立登录、互不串号。关闭后登录态保存在本机钥匙串，再打开自动恢复，不用重新登录。</Text>}>
      {identities.length === 0
        ? <VStack alignment="center" spacing={8} padding={20} frame={{ maxWidth: "infinity" }}>
            <Image systemName="person.2" font={30} foregroundStyle="secondaryLabel" />
            <Text font="headline">还没有账号</Text>
            <Text font="subheadline" foregroundStyle="secondaryLabel">
              点右上角 + 新建第一个账号并登录
            </Text>
          </VStack>
        : identities.map(identity => <HStack key={identity.id} spacing={12} frame={{ minHeight: 48 }}>
            <Image systemName="person.crop.circle"
              foregroundStyle={identity.hasSession ? "systemGreen" : "secondaryLabel"} font={26} />
            <VStack alignment="leading" spacing={3}>
              <Text font="body" lineLimit={1}>{identity.label}</Text>
              <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
                {identityStatus(identity)}
              </Text>
            </VStack>
            <Spacer />
            <Button title={identity.hasSession ? "打开" : "登录"}
              buttonStyle="borderedProminent"
              action={() => openPane(service, identity)} />
            <Button title="改名" systemImage="pencil" labelStyle="iconOnly"
              action={() => setEditing(identity)} />
            <Button title="删除" systemImage="trash" labelStyle="iconOnly" role="destructive"
              action={() => setPendingDelete(identity)}
              confirmationDialog={{
                title: "删除账号「" + identity.label + "」？保存的登录态会一并清除。",
                isPresented: pendingDelete?.id === identity.id,
                onChanged: (shown: boolean) => { if (!shown) setPendingDelete(null) },
                actions: <VStack>
                  <Button title="删除" role="destructive" action={() => deleteIdentity(identity)} />
                  <Button title="取消" role="cancel" action={() => setPendingDelete(null)} />
                </VStack>,
              }} />
          </HStack>)}
    </Section>
    <Section header={<Text>服务设置</Text>}>
      <HStack spacing={8}>
        <Image systemName="globe" foregroundStyle="secondaryLabel" />
        <Text font="subheadline" lineLimit={1}>{service.url}</Text>
      </HStack>
      <Button title="编辑名称和网址" systemImage="pencil" action={() => setShowEditService(true)} />
      <Button title="删除这个服务" systemImage="trash" role="destructive"
        action={() => setConfirmDeleteService(true)}
        confirmationDialog={{
          title: "删除服务「" + service.name + "」？它的全部账号和保存的登录态都会清除。",
          isPresented: confirmDeleteService,
          onChanged: setConfirmDeleteService,
          actions: <VStack>
            <Button title="删除" role="destructive" action={deleteService} />
            <Button title="取消" role="cancel" action={() => setConfirmDeleteService(false)} />
          </VStack>,
        }} />
    </Section>
    {notice ? <Section title="状态"><Text font="subheadline">{notice}</Text></Section> : null}
  </List>
}

function Home() {
  const [state, setState] = useState<State>(() => loadState())
  const [notice, setNotice] = useState("")
  const [showAddService, setShowAddService] = useState(false)
  const [pane, setPane] = useState<Pane | null>(null)
  const [paneBusy, setPaneBusy] = useState(false)
  const paneFinished = useRef(false)

  function update(mutate: (draft: State) => void) {
    setState(previous => {
      const draft: State = JSON.parse(JSON.stringify(previous))
      mutate(draft)
      try {
        saveState(draft)
      } catch (e) {
        setNotice(String(e instanceof Error ? e.message : e))
        return previous
      }
      return draft
    })
  }

  async function openPane(service: Service, identity: Identity) {
    if (pane) return
    setNotice("")
    const controller = new WebViewController({ ephemeral: true })
    const snapshot = readSnapshot(identity.id)
    try {
      if (snapshot) {
        for (const cookie of snapshot.cookies) {
          try { await controller.setCookie(cookieForRestore(cookie)) } catch { /* 单条失败不挡打开 */ }
        }
      }
      update(draft => touchOpened(draft, identity.id, Date.now()))
      paneFinished.current = false
      setPane({ service, identity, controller })
      await controller.loadURL(service.url)
      // localStorage 里的登录令牌要在页面同源时注入，注入后刷新一次让页面读到。
      if (snapshot && snapshot.storage.length) {
        try {
          const origin = await controller.evaluateJavaScript<string>("return location.origin")
          const match = snapshot.storage.find(s => s.origin === origin)
          if (match) {
            await controller.evaluateJavaScript(restoreStorageJS(match.local, match.session))
            controller.reload()
          }
        } catch { /* 注入失败时 cookie 登录态仍然有效 */ }
      }
    } catch (e) {
      controller.dispose()
      setPane(null)
      setNotice("打开失败：" + String(e instanceof Error ? e.message : e))
    }
  }

  async function finishPane() {
    const current = pane
    if (!current || paneFinished.current) return
    paneFinished.current = true
    setPaneBusy(true)
    let hasSession = current.identity.hasSession
    try {
      const cookies = serializeCookies(await current.controller.getAllCookies(), Date.now())
      let storage: SessionSnapshot["storage"] = []
      try {
        const raw = await current.controller.evaluateJavaScript<string>(CAPTURE_STORAGE_JS)
        storage = sanitizeStorage(raw ? [JSON.parse(raw)] : [])
      } catch { /* 页面已跳走时只保存 cookie */ }
      const snapshot: SessionSnapshot = {
        version: 1, savedAt: Date.now(), cookies, storage,
      }
      hasSession = snapshotHasSession(snapshot)
      if (hasSession) {
        if (!Keychain.set(sessionKey(current.identity.id), JSON.stringify(snapshot))) {
          throw new Error("登录态保存失败")
        }
      } else {
        try { Keychain.remove(sessionKey(current.identity.id)) } catch { /* 本来就没有 */ }
      }
      update(draft => touchClosed(draft, current.identity.id, Date.now(), hasSession))
      setNotice(hasSession
        ? "「" + current.identity.label + "」登录态已保存，下次打开自动恢复"
        : "「" + current.identity.label + "」未检测到登录态，下次打开需要重新登录")
    } catch (e) {
      setNotice("保存登录态失败：" + String(e instanceof Error ? e.message : e))
    } finally {
      current.controller.dispose()
      setPaneBusy(false)
      setPane(null)
    }
  }

  return <NavigationStack>
    <List listStyle="insetGroup" navigationTitle="多账号登录"
      navigationBarTitleDisplayMode="inline"
      toolbar={{
        topBarTrailing: <Button title="添加服务" systemImage="plus" labelStyle="iconOnly"
          action={() => setShowAddService(true)} />,
      }}
      sheet={[
        {
          isPresented: showAddService, onChanged: setShowAddService,
          content: <ServiceForm title="添加服务" submitTitle="添加"
            initialName="" initialUrl=""
            onSubmit={(name, url) => {
              try {
                normalizeServiceUrl(url)
                update(draft => { addService(draft, name, url, Date.now(), Math.random()) })
                setShowAddService(false)
                return null
              } catch (e) {
                return String(e instanceof Error ? e.message : e)
              }
            }}
            onCancel={() => setShowAddService(false)} />,
        },
        {
          isPresented: pane !== null,
          onChanged: (shown: boolean) => { if (!shown) void finishPane() },
          content: pane
            ? <PaneView pane={pane} busy={paneBusy} onClose={() => void finishPane()} />
            : <VStack />,
        },
      ]}>
      <Section header={<Text>服务</Text>}
        footer={<Text>同软件多个账号各开一个独立网页容器登录，互不串号；关闭后保留身份，再打开免登录恢复。登录态只存本机钥匙串，不上传。</Text>}>
        {state.services.length === 0
          ? <VStack alignment="center" spacing={8} padding={20} frame={{ maxWidth: "infinity" }}>
              <Image systemName="person.2.circle" font={32} foregroundStyle="secondaryLabel" />
              <Text font="headline">先添加一个服务</Text>
              <Text font="subheadline" foregroundStyle="secondaryLabel">
                填软件的网页版地址，再给每个账号各登录一次
              </Text>
              <Button title="添加服务" buttonStyle="borderedProminent"
                action={() => setShowAddService(true)} />
            </VStack>
          : state.services.map(service => {
              const identities = identitiesOf(state, service.id)
              const loggedIn = identities.filter(i => i.hasSession).length
              return <NavigationLink key={service.id}
                destination={<ServicePage serviceId={service.id} state={state}
                  update={update} openPane={(s, i) => void openPane(s, i)}
                  notice={notice} setNotice={setNotice} />}>
                <HStack spacing={12} frame={{ minHeight: 48 }}>
                  <Image systemName="globe" foregroundStyle="systemBlue" font={24} />
                  <VStack alignment="leading" spacing={3}>
                    <Text font="body" lineLimit={1}>{service.name}</Text>
                    <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
                      {identities.length} 个账号 · {loggedIn} 个已保存登录态
                    </Text>
                  </VStack>
                  <Spacer />
                  <Image systemName="chevron.right" font={12} foregroundStyle="tertiaryLabel" />
                </HStack>
              </NavigationLink>
            })}
      </Section>
      {notice ? <Section title="状态"><Text font="subheadline">{notice}</Text></Section> : null}
      <Section>
        <Text font="caption" foregroundStyle="secondaryLabel">
          多账号登录 v{VERSION} · 网页版多开，原生 App 内的账号不受影响
        </Text>
      </Section>
    </List>
  </NavigationStack>
}

async function main() {
  await Navigation.present({ element: <Home /> })
  Script.exit()
}

void main()
