import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"

export const PlaybackControlIntent = AppIntentManager.register({
  name: "NavidromePlaybackControl",
  protocol: AppIntentProtocol.AudioPlaybackIntent,
  perform: async (command: "previous" | "toggle" | "next") => {
    if (command !== "previous" && command !== "toggle" && command !== "next") throw new Error("不支持的播放命令")
    const sessionId = Storage.get<string>("navidrome_player_session_v1", { shared: true })
    if (!sessionId) throw new Error("请先打开 Navidrome 播放器")
    await ScriptSession.request(sessionId, { command }, { timeout: 5000 })
    Widget.reloadAll()
  }
})
