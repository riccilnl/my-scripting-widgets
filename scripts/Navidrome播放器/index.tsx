import { AirPlayRoutePicker, EditButton, ForEach, Navigation, Script, ScrollViewReader, TabView, Tab, useObservable } from "scripting"

import { NavidromePlayerPage } from "./src/NavidromePlayerPage"
import { isConfigReady, loadConfig, requestSubsonic, parseTimedLyrics } from "./src/core"

async function run(): Promise<void> {
  if (Script.queryParameters.diagnostic === "api") {
    const config = loadConfig()
    let serverReachable = false
    if (isConfigReady(config)) {
      try {
        await requestSubsonic(config, "ping")
        serverReachable = true
      } catch {}
    }
    const symbol = UIImage.fromSFSymbol("music.note")
    let nativeTasksReadable = false
    let routeReadable = false
    try { nativeTasksReadable = Array.isArray(await BackgroundURLSession.getDownloadTasks()) } catch {}
    try { routeReadable = Array.isArray((await SharedAudioSession.currentRoute).outputs) } catch {}
    Script.exit({
      version: Script.metadata.version,
      lyricsScrollReader: typeof ScrollViewReader !== "undefined",
      lyricsTimestampTest: parseTimedLyrics("[01:23.45]test")[0]?.time === 83.45,
      mainSessionAPI: typeof ScriptSession !== "undefined" && typeof ScriptSession.register === "function" && typeof ScriptSession.request === "function",
      nativeTabs: typeof TabView !== "undefined" && typeof Tab !== "undefined" && typeof useObservable === "function",
      nativeQueueViews: typeof EditButton !== "undefined" && typeof ForEach !== "undefined",
      imageColorExtraction: typeof symbol?.averageColor === "function",
      nativeTasksReadable,
      routeReadable,
      serverConfigured: isConfigReady(config),
      configFields: { server: !!config.serverUrl, username: !!config.username, password: !!config.password },
      colorShape: (() => {
        try {
          const value = symbol?.averageColor()
          return { kind: typeof value, keys: value && typeof value === "object" ? Object.keys(value) : [], rgb: value && typeof value === "object" && ["red", "green", "blue"].every(key => typeof (value as any)[key] === "number") }
        } catch { return null }
      })(),
      serverReachable,
      routeEvents: typeof SharedAudioSession.addRouteChangeListener === "function" && typeof SharedAudioSession.removeRouteChangeListener === "function",
      airPlayPicker: typeof AirPlayRoutePicker !== "undefined",
      minimization: typeof Script.minimize === "function" && typeof Script.supportsMinimization === "function" && Script.supportsMinimization(),
      resumeEvents: typeof Script.onResume === "function" && typeof Script.onMinimize === "function",
      nativeDownloads: typeof BackgroundURLSession !== "undefined" && typeof BackgroundURLSession.startDownload === "function" && typeof BackgroundURLSession.getDownloadTasks === "function",
      avPlayer: typeof AVPlayer !== "undefined"
    })
    return
  }
  try {
    await Navigation.present({
      element: <NavidromePlayerPage />,
      modalPresentationStyle: "fullScreen",
      swipeBackBehavior: "minimize"
    })
  } finally {
    try { MediaPlayer.commandHandler = null } catch {}
    try { MediaPlayer.setAvailableCommands([]) } catch {}
    try { MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped } catch {}
    try { MediaPlayer.nowPlayingInfo = null } catch {}
    try { await SharedAudioSession.setActive(false, ["notifyOthersOnDeactivation"]) } catch {}
    Script.exit()
  }
}

void run()
