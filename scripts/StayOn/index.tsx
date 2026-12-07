import {
  AppEvents, AVPlayerView, Button, Device, HStack, Image,
  Navigation, NavigationStack, Script, Spacer, Text, VStack,
  useEffect, useObservable, useState, PIPStatus,
} from "scripting"

const VERSION = "0.2.0"
const events: string[] = []
let writes = Promise.resolve()
function record(event: string) {
  const line = new Date().toISOString() + " " + event
  console.log(line)
  events.push(line)
  if (events.length > 120) events.shift()
  const snapshot = events.join("\n") + "\n"
  writes = writes.then(async () => {
    try { await FileManager.writeAsString(Script.directory + "/stayon-diagnostics.log", snapshot) }
    catch (e) { console.error(String(e)) }
  })
}

type Phase = "active" | "inactive" | "background"

function Page({ player, pip, shutdown }: {
  player: AVPlayer
  pip: VideoPictureInPictureController
  shutdown: () => Promise<void>
}) {
  const dismiss = Navigation.useDismiss()
  const pipStatus = useObservable<PIPStatus>()
  const [message, setMessage] = useState("正在准备本地视频")
  const [stopping, setStopping] = useState(false)
  const canMinimize = Script.supportsMinimization()
  useEffect(() => {
    record("page.mount")
    const timer = setInterval(() => {
      setMessage(pip.lastError ? pip.lastError :
        pip.isActive ? "画中画运行中" :
        pip.isPossible ? "跨 App 视频画中画已就绪" : "等待视频画中画就绪")
    }, 1000)
    return () => {
      clearInterval(timer)
      record("page.unmount")
    }
  }, [])
  return <NavigationStack>
    <VStack spacing={18} padding={24}
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationTitle="StayOn" navigationBarTitleDisplayMode="inline">
      <Spacer />
      <Image systemName="power.circle.fill" font={88} foregroundStyle="green" />
      <Text font="title" fontWeight="semibold">常亮已开启</Text>
      <Text font="subheadline" foregroundStyle="secondaryLabel">应用内使用 Wake Lock</Text>
      <AVPlayerView player={player} pipStatus={pipStatus}
        renderingMode="layer" pictureInPictureController={pip}
        frame={{ width: 160, height: 90 }} />
      <Text font="caption" foregroundStyle="secondaryLabel">{message}</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">跨 App 使用无声循环视频</Text>
      <Spacer />
      {canMinimize ? <Button title="最小化" action={() => {
        void Script.minimize().then(ok => record("minimize.result=" + ok))
      }} buttonStyle="borderedProminent" /> : <Text>当前环境不支持最小化</Text>}
      <Button title={stopping ? "正在停止" : "停止常亮"} action={() => {
        if (stopping) return
        setStopping(true)
        void shutdown().then(dismiss).catch(e => {
          record("stop.error=" + String(e))
          setStopping(false)
        })
      }} buttonStyle="bordered" />
      <Text font="caption2" foregroundStyle="secondaryLabel">StayOn {VERSION}</Text>
    </VStack>
  </NavigationStack>
}

async function main() {
  let originalWake: boolean | undefined
  let player: AVPlayer | undefined
  let pip: VideoPictureInPictureController | undefined
  let phase: Phase = "active"
  let ending = false
  let pending = false
  let listening = false
  let removeMinimize: (() => void) | undefined
  let removeResume: (() => void) | undefined
  let restoreAudio: (() => Promise<void>) | undefined
  let stopped = Promise.resolve()
  let resolveStopped: (() => void) | undefined
  function snapshot() {
    return " phase=" + phase + " possible=" + pip?.isPossible +
      " active=" + pip?.isActive + " suspended=" + pip?.isSuspended +
      " playing=" + player?.timeControlStatus + " error=" + pip?.lastError
  }
  function start(reason: string) {
    if (ending || phase === "active" || !pip || pending || pip.isActive) return
    if (!pip.isPossible) { record("pip.notPossible " + reason + snapshot()); return }
    pending = true
    stopped = new Promise<void>(resolve => { resolveStopped = resolve })
    const accepted = pip.start()
    record("pip.start reason=" + reason + " accepted=" + accepted + snapshot())
    if (!accepted) { pending = false; resolveStopped?.(); resolveStopped = undefined }
  }
  function stop(reason: string) {
    if (!pip || !pending && !pip.isActive) return
    record("pip.stop reason=" + reason + snapshot())
    pip.stop()
  }
  async function shutdown() {
    ending = true
    stop("shutdown")
    // Keep the player and source mounted until native PiP stops.
    await Promise.race([stopped, new Promise<void>(r => setTimeout(r, 1800))])
    if (pip?.isActive || pending) record("pip.stop.timeout" + snapshot())
  }
  function sceneChanged(next: Phase) {
    const previous = phase
    phase = next
    record("scene." + next + snapshot())
    if (next === "active") {
      Device.setWakeLockEnabled(true)
      stop("scene.active")
    } else if (next === "inactive" && previous === "active") {
      // Start while the application is leaving the foreground,
      // before the original video layer may become unavailable.
      start("scene.inactive")
    } else if (next === "background") {
      start("scene.background")
    }
  }
  try {
    originalWake = await Device.isWakeLockEnabled
    Device.setWakeLockEnabled(true)
    record("start version=" + VERSION + " wake=" + await Device.isWakeLockEnabled)
    if (!VideoPictureInPictureController.isSupported()) throw Error("系统不支持视频画中画")
    player = new AVPlayer()
    pip = new VideoPictureInPictureController()
    const media = player
    const native = pip
    native.onStateChanged = state => {
      record("pip." + state + snapshot())
      if (state === "didStart") {
        pending = false
        if (phase === "active" || ending) stop("lateStart")
      } else if (state === "didStop" || state === "failedToStart") {
        pending = false
        resolveStopped?.()
        resolveStopped = undefined
      }
    }
    native.onPossibleChanged = possible => {
      record("pip.possible=" + possible + snapshot())
      if (possible && phase === "background") start("possibleChanged")
    }
    const originalCategory = await SharedAudioSession.category
    const originalOptions = await SharedAudioSession.categoryOptions
    const originalMode = await SharedAudioSession.mode
    restoreAudio = async () => {
      // Do not deactivate the app-wide audio session: other scripts may own it.
      const category = await SharedAudioSession.category
      const options = await SharedAudioSession.categoryOptions
      if (category === "playback" && options.length === 1 && options.includes("mixWithOthers")) {
        await SharedAudioSession.setCategory(originalCategory, originalOptions)
        await SharedAudioSession.setMode(originalMode)
        record("audio.configuration.restored")
      } else record("audio.configuration.changedByOtherOwner")
    }
    await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
    await SharedAudioSession.setActive(true)
    record("audio.playback.mixWithOthers")
    media.volume = 0
    media.numberOfLoops = -1
    media.onReadyToPlay = () => {
      if (!ending) record("video.ready play=" + media.play())
    }
    media.onTimeControlStatusChanged = status => record("video." + status)
    media.onError = message => record("video.error=" + message)
    if (!media.setSource(Script.directory + "/awake.mp4")) throw Error("本地视频加载失败")
    AppEvents.scenePhase.addListener(sceneChanged)
    listening = true
    if (Script.supportsMinimization()) {
      Script.enableMinimize()
      removeMinimize = Script.onMinimize(() => record("script.minimized" + snapshot()))
      removeResume = Script.onResume(() => {
        record("script.resumed" + snapshot())
        if (phase === "active") stop("script.resumed")
      })
    }
    await Navigation.present({
      element: <Page player={media} pip={native} shutdown={shutdown} />,
      modalPresentationStyle: "fullScreen", swipeBackBehavior: "minimize",
    })
  } catch (error) {
    record("fatal=" + String(error))
  } finally {
    await shutdown()
    if (listening) AppEvents.scenePhase.removeListener(sceneChanged)
    removeMinimize?.()
    removeResume?.()
    if (pip) {
      pip.onStateChanged = null
      pip.onPossibleChanged = null
      pip.dispose()
    }
    if (player) { player.stop(); player.dispose() }
    try { await restoreAudio?.() } catch (e) { record("audio.restore.error=" + String(e)) }
    if (originalWake !== undefined) {
      Device.setWakeLockEnabled(originalWake)
      record("wake.restored=" + await Device.isWakeLockEnabled)
    }
    await writes
    Script.exit()
  }
}

void main().catch(error => console.error("StayOn:", String(error)))
