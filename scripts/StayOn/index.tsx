import {
  AppEvents, Button, Device, Divider, HStack, Image, Navigation,
  NavigationStack, Script, Spacer, Text, Toggle, VStack,
  useEffect, useObservable, useRef, useState,
} from "scripting"

const VERSION = "0.2.3"
let wakeWanted = true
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
function PiPContent({ onStart, onStop }: { onStart: () => void; onStop: () => void }) {
  const nativePiP = {
    pipShowOnBackground: false,
    pipHideOnForeground: false,
    onPipStart: onStart,
    onPipStop: onStop,
  }
  return <VStack {...nativePiP} spacing={6}
    frame={{ width: 320, height: 180 }} background="black">
    <Image systemName="power" font="largeTitle" foregroundStyle="green" />
    <Text font="headline" foregroundStyle="white">StayOn</Text>
    <Text font="caption" foregroundStyle="white">屏幕常亮</Text>
  </VStack>
}

// App-scoped idle timer; keep the original value for normal termination.
// User gesture directly sets the same observable as the successful 0.1.2 button.
function Page() {
  const dismiss = Navigation.useDismiss()
  const pipPresented = useObservable(false)
  const requested = useRef(false)
  const [crossEnabled, setCrossEnabled] = useState(false)
  const [pipActive, setPipActive] = useState(false)
  const [wakeEnabled, setWakeEnabled] = useState(wakeWanted)
  const [message, setMessage] = useState("")
  const canMinimize = Script.supportsMinimization()

  useEffect(() => {
    record("page.mount")
    return () => {
      record("page.unmount")
      // Do not clear native PiP during minimization or view lifecycle changes.
    }
  }, [])

  function changeCross(next: boolean) {
    record("manual.pip.request=" + next)
    requested.current = next
    try {
      // Keep this synchronous in the native control's user interaction.
      pipPresented.setValue(next)
      setCrossEnabled(next)
      setMessage("")
    } catch (error) {
      requested.current = false
      setCrossEnabled(false)
      setMessage("画中画请求失败：" + String(error))
      record("pip.request.error=" + String(error))
    }
  }

  function changeWake(next: boolean) {
    try {
      Device.setWakeLockEnabled(next)
      wakeWanted = next
      setWakeEnabled(next)
      record("wake.request=" + next)
    } catch (error) {
      setMessage("常亮设置失败：" + String(error))
      record("wake.error=" + String(error))
    }
  }

  function onPipStart() {
    record("pip.didStart requested=" + requested.current)
    if (!requested.current) {
      pipPresented.setValue(false)
      return
    }
    setPipActive(true)
  }

  function onPipStop() {
    record("pip.didStop")
    requested.current = false
    pipPresented.setValue(false)
    setCrossEnabled(false)
    setPipActive(false)
  }

  function stop() {
    record("user.stop")
    changeCross(false)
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
      background="black"
      environments={{ colorScheme: "dark" }}
      toolbarColorScheme="dark"
      toolbarBackground="black"
      navigationTitle="StayOn"
      navigationBarTitleDisplayMode="inline"
      pip={{
        isPresented: pipPresented,
        maximumUpdatesPerSecond: 1,
        content: <PiPContent onStart={onPipStart} onStop={onPipStop} />
      }}
    >
      <Spacer />
      <Image systemName="power.circle.fill" font={88}
        foregroundStyle={wakeEnabled || pipActive ? "#34C759" : "#636366"} />
      <Text font="title2" fontWeight="semibold" foregroundStyle="white">屏幕常亮</Text>
      <VStack spacing={0} padding={18} frame={{ maxWidth: "infinity" }}
        background="#1C1C1E" clipShape={{ type: "rect", cornerRadius: 20 }}>
        <Toggle title="应用内常亮" systemImage="iphone"
          value={wakeEnabled} onChanged={changeWake} toggleStyle="switch"
          frame={{ minHeight: 48 }} />
        <Divider />
        <Toggle title="跨 App 常亮" systemImage="pip"
          value={crossEnabled} onChanged={changeCross} toggleStyle="switch"
          frame={{ minHeight: 48 }} />
        {crossEnabled && !pipActive
          ? <Text font="caption" foregroundStyle="#AEAEB2">正在启动画中画…</Text>
          : null}
      </VStack>
      {message ? <Text font="footnote" foregroundStyle="#FF9F0A">{message}</Text> : null}
      <Spacer />
      <HStack spacing={12}>
        {canMinimize ? <Button action={() => { void minimize() }} buttonStyle="plain"
          frame={{ maxWidth: "infinity" }}>
          <HStack spacing={8} frame={{ maxWidth: "infinity", height: 54 }}
            background="#242426" clipShape={{ type: "rect", cornerRadius: 16 }}>
            <Image systemName="arrow.down.right.and.arrow.up.left" font="body" foregroundStyle="white" />
            <Text font="body" fontWeight="semibold" foregroundStyle="white">最小化</Text>
          </HStack>
        </Button> : null}
        <Button action={stop} buttonStyle="plain" frame={{ maxWidth: "infinity" }}>
          <HStack spacing={8} frame={{ maxWidth: "infinity", height: 54 }}
            background="#361C20" clipShape={{ type: "rect", cornerRadius: 16 }}>
            <Image systemName="power" font="body" foregroundStyle="#FF6961" />
            <Text font="body" fontWeight="semibold" foregroundStyle="#FF6961">停止常亮</Text>
          </HStack>
        </Button>
      </HStack>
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
      Device.setWakeLockEnabled(wakeWanted)
    } catch (error) {
      record("wake.error=" + String(error))
    }
  }
  const sceneChanged = (phase: "active" | "inactive" | "background") => {
    record("scene." + phase)
    // No automatic PiP requests; only the user controls cross-app mode.
    if (phase === "active") ensureWakeLock()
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
      })
    }
    await Navigation.present({
      element: <Page />,
      modalPresentationStyle: "fullScreen",
      swipeBackBehavior: "minimize",
    })
  } finally {
    record("script.finally")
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
