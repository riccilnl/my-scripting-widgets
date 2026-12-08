import {
  AppEvents, Button, Device, HStack, Image, Navigation,
  NavigationStack, Script, Spacer, Text, VStack,
  useEffect, useObservable, useState,
} from "scripting"

const VERSION = "0.2.1"
let phase: "active" | "inactive" | "background" = "active"
let inBackground = false
let requested = false
let nativeRunning = false
let ending = false
let setPiP: ((show: boolean, reason: string) => void) | undefined

function requestPiP(show: boolean, reason: string) {
  if (ending && show) return
  if (!setPiP) {
    record("pip.unbound reason=" + reason)
    return
  }
  if (show && requested) {
    record("pip.request.skip=true reason=" + reason)
    return
  }
  requested = show
  setPiP(show, reason)
}
const diagnosticPath = Script.directory + "/stayon-diagnostics.log"
const events: string[] = []
let writes = Promise.resolve()

function record(event: string) {
  const line = new Date().toISOString() + " " + event
  console.log(line)
  events.push(line)
  if (events.length > 100) events.shift()
  const snapshot = events.join("\n") + "\n"
  writes = writes.then(async () => {
    try { await FileManager.writeAsString(diagnosticPath, snapshot) }
    catch (error) { console.error("StayOn: diagnostic write failed", String(error)) }
  })
}

// The published PiP documentation declares these properties specifically
// for the PiP content view. The current general VStackProps omits them.
// Keep the documented native extension separate from generic layout props;
// no any, type assertion, or undocumented native method is used.
function PiPContent() {
  const nativePiP = {
    pipShowOnBackground: true,
    pipHideOnForeground: true,
    onPipStart: () => {
      nativeRunning = true
      record("pip.didStart phase=" + phase + " requested=" + requested)
      if (ending || !inBackground && phase === "active") {
        requestPiP(false, "lateStart")
      }
    },
    onPipStop: () => {
      nativeRunning = false
      record("pip.didStop phase=" + phase + " requested=" + requested)
    },
  }
  return <VStack {...nativePiP} spacing={6}
    frame={{ width: 320, height: 180 }} background="black">
    <Image systemName="power" font="largeTitle" foregroundStyle="green" />
    <Text font="headline" foregroundStyle="white">StayOn</Text>
    <Text font="caption" foregroundStyle="white">屏幕常亮</Text>
  </VStack>
}

// App-scoped idle timer; keep the original value for normal termination.
// Native transition plus script-level explicit observable reconciliation.
function Page() {
  const dismiss = Navigation.useDismiss()
  const pipPresented = useObservable(false)
  const [message, setMessage] = useState("跨 App 常亮需以实际浮窗为准")
  const canMinimize = Script.supportsMinimization()

  useEffect(() => {
    record("page.mount")
    const control = (show: boolean, reason: string) => {
      try {
        const before = pipPresented.value
        pipPresented.setValue(show)
        record("pip.request=" + show + " previous=" + before + " reason=" + reason + " current=" + pipPresented.value)
      } catch (error) {
        record("pip.request.error=" + String(error))
      }
    }
    setPiP = control
    return () => {
      record("page.unmount")
      if (setPiP === control) {
        setPiP = undefined
        requested = false
      }
    }
  }, [])

  function stop() {
    record("user.stop")
    ending = true
    requestPiP(false, "user.stop")
    dismiss()
  }

  async function minimize() {
    try {
      record("minimize.request")
      const minimized = await Script.minimize()
      record("minimize.result=" + minimized)
      if (!minimized) {
        setMessage("最小化未成功，请检查是否启用了多窗口模式")
      }
    } catch (error) {
      record("minimize.error=" + String(error))
      setMessage("最小化失败：" + String(error))
    }
  }

  return <NavigationStack>
    <VStack spacing={20} padding={24} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationTitle="StayOn"
      navigationBarTitleDisplayMode="inline"
      pip={{
        isPresented: pipPresented,
        maximumUpdatesPerSecond: 1,
        content: <PiPContent />
      }}
    >
      <Spacer />
      <Image systemName="power.circle.fill" font={96} foregroundStyle="green" />
      <Text font="title" fontWeight="semibold">应用内常亮已开启</Text>
      <Text font="subheadline" foregroundStyle="secondaryLabel">Scripting 内使用原生 Wake Lock</Text>
      <VStack spacing={12} padding={16} frame={{ maxWidth: "infinity" }}>
        <HStack>
          <Image systemName="iphone" foregroundStyle="green" />
          <Text>应用内常亮</Text>
          <Spacer />
          <Text foregroundStyle="secondaryLabel">无浮窗</Text>
        </HStack>
        <HStack>
          <Image systemName="pip" foregroundStyle="green" />
          <Text>跨 App 常亮</Text>
          <Spacer />
          <Text foregroundStyle="secondaryLabel">自动切换</Text>
        </HStack>
        <Text font="caption" foregroundStyle="secondaryLabel">{message}</Text>
      </VStack>
      <Spacer />
      {canMinimize ? <Button title="最小化" action={() => { void minimize() }} buttonStyle="borderedProminent" frame={{ maxWidth: "infinity" }} /> : <Text font="caption" foregroundStyle="secondaryLabel">当前环境不支持脚本最小化</Text>}
      <Button title="停止常亮" action={stop} buttonStyle="bordered" />
      <Text font="caption2" foregroundStyle="secondaryLabel">StayOn {VERSION}</Text>
    </VStack>
  </NavigationStack>
}

async function main() {
  let original: boolean | undefined
  let removeMinimize: (() => void) | undefined
  let removeResume: (() => void) | undefined
  let listening = false
  const ensureWakeLock = () => {
    try {
      Device.setWakeLockEnabled(true)
    } catch (error) {
      record("wake.error=" + String(error))
    }
  }
  const sceneChanged = (next: "active" | "inactive" | "background") => {
    const previous = phase
    phase = next
    record("scene." + next + " previous=" + previous + " requested=" + requested + " nativeRunning=" + nativeRunning)
    if (next === "active") {
      inBackground = false
      ensureWakeLock()
      requestPiP(false, "scene.active")
    } else if (next === "inactive" && previous === "active") {
      // Previously tested custom PiP requests were sent only after background.
      // Try while the app is transitioning out; do not send a second start
      // on background if the early request has already been dispatched.
      requestPiP(true, "scene.inactive")
    } else if (next === "background") {
      inBackground = true
      requestPiP(true, "scene.background")
    }
  }
  try {
    original = await Device.isWakeLockEnabled
    record("start version=" + VERSION + " env=" + Script.env + " originalWake=" + original)
    Device.setWakeLockEnabled(true)
    record("wake.enabled=" + await Device.isWakeLockEnabled)
    AppEvents.scenePhase.addListener(sceneChanged)
    listening = true
    if (Script.supportsMinimization()) {
      Script.enableMinimize()
      removeMinimize = Script.onMinimize(() => {
        record("script.minimized")
        ensureWakeLock()
      })
      removeResume = Script.onResume(() => {
        record("script.resumed")
        ensureWakeLock()
        if (!inBackground && phase === "active") requestPiP(false, "script.resumed")
      })
    }
    await Navigation.present({
      element: <Page />,
      modalPresentationStyle: "fullScreen",
      swipeBackBehavior: "minimize",
    })
  } finally {
    record("script.finally")
    ending = true
    requestPiP(false, "script.finally")
    if (listening) AppEvents.scenePhase.removeListener(sceneChanged)
    removeMinimize?.()
    removeResume?.()
    try {
      if (original !== undefined) {
        Device.setWakeLockEnabled(original)
        record("wake.restored=" + await Device.isWakeLockEnabled)
      }
    } finally {
      await writes
      Script.exit()
    }
  }
}

void main().catch(error => console.error("StayOn:", String(error)))
