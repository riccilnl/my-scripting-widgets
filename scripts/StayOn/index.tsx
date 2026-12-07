import {
  AppEvents, Button, Device, HStack, Image, Navigation,
  NavigationStack, Script, Spacer, Text, VStack,
  useEffect, useObservable, useState,
} from "scripting"

const VERSION = "0.1.2"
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
    onPipStart: () => record("pip.didStart"),
    onPipStop: () => record("pip.didStop"),
  }
  return <VStack {...nativePiP} spacing={6}
    frame={{ width: 320, height: 180 }} background="black">
    <Image systemName="power" font="largeTitle" foregroundStyle="green" />
    <Text font="headline" foregroundStyle="white">StayOn</Text>
    <Text font="caption" foregroundStyle="white">屏幕常亮</Text>
  </VStack>
}

// App-scoped idle timer; keep the original value for normal termination.
// Native PiP manages app transitions; the script-level listener records evidence.
function Page() {
  const dismiss = Navigation.useDismiss()
  const pipPresented = useObservable(false)
  const [message, setMessage] = useState("离开 Scripting 时自动开启画中画")
  const canMinimize = Script.supportsMinimization()

  useEffect(() => {
    record("page.mount")
    return () => {
      record("page.unmount")
      // Do not clear native PiP during minimization or view lifecycle changes.
    }
  }, [])

  function stop() {
    record("user.stop")
    pipPresented.setValue(false)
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
      <Text font="title" fontWeight="semibold">常亮已开启</Text>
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
      <Button title="诊断：手动画中画" action={() => {
        const next = !pipPresented.value
        record("manual.pip.request=" + next)
        pipPresented.setValue(next)
      }} buttonStyle="plain" />
      <Text font="caption2" foregroundStyle="secondaryLabel">诊断仅用于验证系统浮窗，不是常亮模式</Text>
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
  const sceneChanged = (phase: "active" | "inactive" | "background") => {
    record("scene." + phase)
    // No JS PiP request here: do not race the documented native transition.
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
