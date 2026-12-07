import {
  AppEvents, Button, Device, HStack, Image, Navigation,
  NavigationStack, Script, Spacer, Text, VStack,
  useObservable, useState,
} from "scripting"

const VERSION = "0.1.0"

// App-scoped idle timer; keep the original value for normal termination.
// PiP is delegated to the native view modifier, not a background JS timer.
function Page() {
  const dismiss = Navigation.useDismiss()
  const pipPresented = useObservable(false)
  const [message, setMessage] = useState("离开 Scripting 时自动开启画中画")
  const canMinimize = Script.supportsMinimization()

  function stop() {
    pipPresented.setValue(false)
    dismiss()
  }

  async function minimize() {
    try {
      if (!await Script.minimize()) {
        setMessage("最小化未成功，请检查 Scripting 的多窗口设置")
      }
    } catch (error) {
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
        content: <VStack
          spacing={6}
          frame={{ width: 320, height: 180 }}
          background="black"
          pipShowOnBackground={true}
          pipHideOnForeground={true}
          onPipStart={() => {
            console.log("StayOn: native PiP started")
            setMessage("画中画已启动；返回 Scripting 后自动关闭")
          }}
          onPipStop={() => {
            console.log("StayOn: native PiP stopped")
            setMessage("画中画已关闭；下次离开 Scripting 时自动启动")
          }}
        >
          <Image systemName="power" font="largeTitle" foregroundStyle="green" />
          <Text font="headline" foregroundStyle="white">StayOn</Text>
          <Text font="caption" foregroundStyle="white">屏幕常亮</Text>
        </VStack>
      }}
    >
      <Spacer />
      <Image systemName="power.circle.fill" font={96} foregroundStyle="green" />
      <Text font="title" fontWeight="semibold">常亮已开启</Text>
      <Text font="subheadline" foregroundStyle="secondary">Scripting 内使用原生 Wake Lock</Text>
      <VStack spacing={12} padding={16} frame={{ maxWidth: "infinity" }}>
        <HStack>
          <Image systemName="iphone" foregroundStyle="green" />
          <Text>应用内常亮</Text>
          <Spacer />
          <Text foregroundStyle="secondary">无浮窗</Text>
        </HStack>
        <HStack>
          <Image systemName="pip" foregroundStyle="green" />
          <Text>跨 App 常亮</Text>
          <Spacer />
          <Text foregroundStyle="secondary">自动切换</Text>
        </HStack>
        <Text font="caption" foregroundStyle="secondary">{message}</Text>
      </VStack>
      <Spacer />
      {canMinimize ? <Button title="最小化" action={() => { void minimize() }} buttonStyle="borderedProminent" frame={{ maxWidth: "infinity" }} /> : <Text font="caption" foregroundStyle="secondary">当前环境不支持脚本最小化</Text>}
      <Button title="停止常亮" action={stop} buttonStyle="bordered" />
      <Text font="caption2" foregroundStyle="secondary">StayOn {VERSION}</Text>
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
      console.error("StayOn: Wake Lock failed", String(error))
    }
  }
  const sceneChanged = (phase: "active" | "inactive" | "background") => {
    console.log("StayOn: scene", phase)
    // Do not treat transient inactive states as leaving the app.
    // Native PiP flags handle actual app background/foreground transitions.
    if (phase === "active") ensureWakeLock()
  }
  try {
    original = await Device.isWakeLockEnabled
    Device.setWakeLockEnabled(true)
    AppEvents.scenePhase.addListener(sceneChanged)
    listening = true
    if (Script.supportsMinimization()) {
      Script.enableMinimize()
      removeMinimize = Script.onMinimize(ensureWakeLock)
      removeResume = Script.onResume(ensureWakeLock)
    }
    await Navigation.present({
      element: <Page />,
      modalPresentationStyle: "fullScreen",
      swipeBackBehavior: "minimize",
    })
  } finally {
    if (listening) AppEvents.scenePhase.removeListener(sceneChanged)
    removeMinimize?.()
    removeResume?.()
    try {
      if (original !== undefined) Device.setWakeLockEnabled(original)
    } finally {
      Script.exit()
    }
  }
}

void main().catch(error => console.error("StayOn:", String(error)))
