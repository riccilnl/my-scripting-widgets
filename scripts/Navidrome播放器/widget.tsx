import {
  Button,
  Circle,
  fetch,
  HStack,
  Image,
  Link,
  RoundedRectangle,
  Script,
  Spacer,
  Text,
  VStack,
  Widget,
  ZStack
} from "scripting"

import {
  allSongsCacheScope,
  buildSubsonicUrl,
  formatDuration,
  isConfigReady,
  loadConfig,
  loadPlaybackSnapshot,
  normalizeSongs,
  type NavidromeConfig,
  type NavidromeSong
} from "./src/core"
import { PlaybackControlIntent } from "./app_intents"

type WidgetSongData = {
  scope: string
  songId: string
  title: string
  artist: string
  album: string
  coverArtId: string | null
  positionSec: number
  durationSec: number
  updatedAt: number
}

const CACHE_KEY_PREFIX = "navidrome_player_widget_now_playing_v2"
const REFRESH_MINUTES = 15
const WIDGET_API_TIMEOUT_SEC = 8
const COVER_TIMEOUT_SEC = 6
const ENTRY_BG_GRADIENT: any = {
  colors: ["#072444", "#0C4A77", "#A445A5"],
  startPoint: "topLeading" as const,
  endPoint: "bottomTrailing" as const
}
const ACCENT_BLUE = "rgba(132,208,255,0.95)"
const ACCENT_PINK = "rgba(255,123,200,0.95)"

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function cacheKey(scope: string): string {
  return `${CACHE_KEY_PREFIX}:${scope}`
}

function normalizeWidgetSongData(value: unknown): WidgetSongData | null {
  if (!isRecord(value)) return null
  const row = value
  const scope = String(row.scope ?? "").trim()
  const songId = String(row.songId ?? "").trim()
  const title = String(row.title ?? "").trim()
  const artist = String(row.artist ?? "").trim()
  const album = String(row.album ?? "").trim()
  const coverArtIdRaw = row.coverArtId
  const coverArtId = typeof coverArtIdRaw === "string" && coverArtIdRaw.trim().length > 0
    ? coverArtIdRaw.trim()
    : null
  const positionSec = Number(row.positionSec)
  const durationSec = Number(row.durationSec)
  const updatedAt = Number(row.updatedAt)

  if (!scope || !songId || !title || !artist) return null
  if (!Number.isFinite(positionSec) || positionSec < 0) return null
  if (!Number.isFinite(durationSec) || durationSec < 0) return null
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null

  return {
    scope,
    songId,
    title,
    artist,
    album: album || "未知专辑",
    coverArtId,
    positionSec,
    durationSec,
    updatedAt
  }
}

function readCache(scope: string): WidgetSongData | null {
  const scopedKey = cacheKey(scope)
  const shared = normalizeWidgetSongData(Storage.get<WidgetSongData>(scopedKey, { shared: true }))
  if (shared && shared.scope === scope) return shared
  const local = normalizeWidgetSongData(Storage.get<WidgetSongData>(scopedKey))
  if (local && local.scope === scope) return local
  return null
}

function writeCache(scope: string, data: WidgetSongData): void {
  const scopedKey = cacheKey(scope)
  Storage.set(scopedKey, data)
  Storage.set(scopedKey, data, { shared: true })
}

function widgetRefreshPolicy(minutes = REFRESH_MINUTES): { policy: "after"; date: Date } {
  return {
    policy: "after",
    date: new Date(Date.now() + minutes * 60000)
  }
}

function progressOf(data: WidgetSongData): number {
  if (data.durationSec <= 0) return 0
  return clamp(data.positionSec / data.durationSec, 0, 1)
}

function freshnessText(updatedAt: number): string {
  const ageMinutes = Math.max(0, Math.floor((Date.now() - updatedAt) / 60000))
  if (ageMinutes <= 1) return "刚刚同步"
  if (ageMinutes < 60) return `${ageMinutes} 分钟前`
  const hours = Math.floor(ageMinutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
}

function playbackHint(updatedAt: number): string {
  const ageSeconds = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000))
  if (ageSeconds <= 120) return "可能正在播放"
  if (ageSeconds <= 1800) return "最近播放"
  return "历史播放"
}

async function requestSubsonicWidget(
  config: NavidromeConfig,
  endpoint: string,
  params: Record<string, string | number | null | undefined> = {}
): Promise<Record<string, unknown>> {
  const url = buildSubsonicUrl(config, endpoint, params)
  const response = await fetch(url, {
    timeout: WIDGET_API_TIMEOUT_SEC,
    allowInsecureRequest: true,
    debugLabel: "NavidromeWidget"
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }

  const payload = await response.json()
  if (!isRecord(payload)) {
    throw new Error("返回数据格式不正确")
  }

  const body = payload["subsonic-response"]
  if (!isRecord(body)) {
    throw new Error("缺少 subsonic-response 字段")
  }

  if (body.status !== "ok") {
    const errorRow = isRecord(body.error) ? body.error : null
    const message = String(errorRow?.message ?? errorRow?.code ?? "未知错误")
    throw new Error(`Navidrome 错误：${message}`)
  }

  return body
}

async function loadCoverImage(config: NavidromeConfig, coverArtId: string | null): Promise<UIImage | null> {
  if (!coverArtId) return null
  try {
    const url = buildSubsonicUrl(config, "getCoverArt", {
      id: coverArtId,
      size: 512
    })
    const response = await fetch(url, {
      timeout: COVER_TIMEOUT_SEC,
      allowInsecureRequest: true,
      debugLabel: "NavidromeWidgetCover"
    })
    if (!response.ok) return null
    const data = await response.data()
    return UIImage.fromData(data)
  } catch {
    return null
  }
}

async function fetchCurrentSong(config: NavidromeConfig, songId: string): Promise<NavidromeSong | null> {
  try {
    const payload = await requestSubsonicWidget(config, "getSong", { id: songId })
    return normalizeSongs(payload.song)[0] ?? null
  } catch {
    return null
  }
}

async function loadWidgetSongData(config: NavidromeConfig, scope: string): Promise<WidgetSongData> {
  if (!isConfigReady(config)) {
    throw new Error("请先打开播放器并完成服务器配置")
  }

  const snapshot = loadPlaybackSnapshot()
  if (!snapshot) {
    throw new Error("暂无播放记录")
  }

  if (snapshot.scope !== allSongsCacheScope(config)) {
    throw new Error("播放快照与当前账号不一致")
  }

  const song = snapshot.song ?? await fetchCurrentSong(config, snapshot.songId)
  if (!song) {
    throw new Error("无法获取当前歌曲信息")
  }

  const next: WidgetSongData = {
    scope,
    songId: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    coverArtId: song.coverArt ?? null,
    positionSec: Math.max(0, snapshot.positionSec),
    durationSec: Math.max(song.duration, snapshot.durationSec, 0),
    updatedAt: Math.max(1, snapshot.updatedAt)
  }

  writeCache(scope, next)
  return next
}

function ProgressPills(props: { progress: number; segments?: number; activeFill?: any; inactiveFill?: any; height?: number }) {
  const segments = props.segments ?? 18
  const active = clamp(Math.round(props.progress * segments), 0, segments)
  const activeFill = props.activeFill ?? "rgba(255,255,255,0.90)"
  const inactiveFill = props.inactiveFill ?? "rgba(255,255,255,0.16)"
  const height = props.height ?? 4

  return (
    <HStack spacing={2} frame={{ maxWidth: "infinity" }}>
      {Array.from({ length: segments }).map((_, index) => (
        <RoundedRectangle
          key={`pill-${index}`}
          cornerRadius={999}
          fill={index < active ? activeFill : inactiveFill}
          frame={{ maxWidth: "infinity", minHeight: height, maxHeight: height }}
        />
      ))}
    </HStack>
  )
}

function SmallWidgetView(props: { data: WidgetSongData; coverImage: UIImage | null; isCached: boolean }) {
  const { data, coverImage, isCached } = props
  const openUrl = Script.createRunURLScheme(Script.name)

  return (
    <Link url={openUrl}>
      <ZStack
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        clipShape={{ type: "rect", cornerRadius: 28, style: "continuous" }}
      >
        {coverImage ? (
          <Image
            image={coverImage}
            resizable
            scaleToFill
            clipped
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          />
        ) : (
          <RoundedRectangle
            cornerRadius={28}
            style="continuous"
            fill={ENTRY_BG_GRADIENT}
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          />
        )}

        <Circle frame={{ width: 136, height: 136 }} fill="rgba(132,208,255,0.20)" blur={42} offset={{ x: -46, y: -64 }} />
        <Circle frame={{ width: 126, height: 126 }} fill="rgba(255,123,200,0.18)" blur={52} offset={{ x: 60, y: 66 }} />

        <RoundedRectangle
          cornerRadius={28}
          style="continuous"
          fill={{ colors: ["rgba(0,0,0,0.06)", "rgba(0,0,0,0.66)"], startPoint: "topLeading", endPoint: "bottomTrailing" }}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        />

        <VStack
          spacing={0}
          padding={12}
          frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "leading" }}
          alignment="leading"
        >
          <HStack frame={{ maxWidth: "infinity" }} alignment="top">
            <ZStack frame={{ width: 30, height: 30 }}>
              <RoundedRectangle cornerRadius={8} style="continuous" fill="rgba(0,0,0,0.26)" />
              <Image systemName="music.note" font={14} foregroundStyle="white" />
            </ZStack>
            <Spacer />
            <Text
              font={9}
              foregroundStyle={isCached ? "rgba(250,212,123,0.98)" : "rgba(153,255,202,0.96)"}
              padding={{ horizontal: 7, vertical: 4 }}
              background={<RoundedRectangle cornerRadius={999} style="continuous" fill="rgba(0,0,0,0.24)" />}
            >
              {isCached ? "缓存" : "实时"}
            </Text>
          </HStack>
          <Spacer />
          <VStack spacing={2} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text
              font={{ name: "system-bold", size: 14 }}
              foregroundStyle="white"
              lineLimit={1}
            >
              {data.title}
            </Text>
            <Text font={11} foregroundStyle="rgba(255,255,255,0.74)" lineLimit={1}>
              {data.artist} - {data.album}
            </Text>
          </VStack>
        </VStack>

        <VStack
          spacing={0}
          padding={{ horizontal: 12, vertical: 12 }}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        >
          <Spacer />
          <HStack frame={{ maxWidth: "infinity" }}>
            <Spacer />
            <ZStack frame={{ width: 28, height: 28 }}>
              <RoundedRectangle cornerRadius={999} style="continuous" fill="rgba(255,255,255,0.26)" />
              <Image systemName="play.fill" font={12} foregroundStyle="white" />
            </ZStack>
          </HStack>
        </VStack>
      </ZStack>
    </Link>
  )
}

function MediumWidgetView(props: { data: WidgetSongData; coverImage: UIImage | null; isCached: boolean }) {
  const { data, coverImage, isCached } = props
  const progress = progressOf(data)
  const openUrl = Script.createRunURLScheme(Script.name)

  const hasSession = !!Storage.get<string>("navidrome_player_session_v1", { shared: true })
  return (
      <ZStack
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        clipShape={{ type: "rect", cornerRadius: 28, style: "continuous" }}
      >
        <RoundedRectangle cornerRadius={28} style="continuous" fill={ENTRY_BG_GRADIENT} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
        <Circle frame={{ width: 176, height: 176 }} fill="rgba(132,208,255,0.20)" blur={56} offset={{ x: -96, y: -72 }} />
        <Circle frame={{ width: 168, height: 168 }} fill="rgba(255,123,200,0.18)" blur={66} offset={{ x: 132, y: 78 }} />

        <HStack spacing={12} padding={12} frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "leading" }} alignment="center">
          <Link url={openUrl}><ZStack frame={{ width: 126, height: 126 }} layoutPriority={2}>
            <RoundedRectangle
              cornerRadius={18}
              style="continuous"
              fill="rgba(255,255,255,0.14)"
              shadow={{ color: "rgba(0,0,0,0.30)", radius: 9, y: 4 }}
              frame={{ width: 126, height: 126 }}
            />
            {coverImage ? (
              <Image
                image={coverImage}
                resizable
                scaleToFill
                clipped
                frame={{ width: 126, height: 126 }}
                clipShape={{ type: "rect", cornerRadius: 18, style: "continuous" }}
              />
            ) : (
              <VStack spacing={6}>
                <Image systemName="music.note" font={28} foregroundStyle="rgba(255,255,255,0.82)" />
                <Text font={9} foregroundStyle="rgba(255,255,255,0.64)">NAVIDROME</Text>
              </VStack>
            )}
          </ZStack></Link>

          <VStack spacing={8} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <HStack frame={{ maxWidth: "infinity" }}>
              <Spacer />
              <Text
                font={9}
                foregroundStyle={isCached ? "rgba(250,212,123,0.98)" : "rgba(153,255,202,0.96)"}
                padding={{ horizontal: 7, vertical: 4 }}
                background={<RoundedRectangle cornerRadius={999} style="continuous" fill="rgba(0,0,0,0.24)" />}
              >
                {isCached ? "缓存" : "实时"}
              </Text>
            </HStack>

            <VStack spacing={1} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Text font={{ name: "system-bold", size: 18 }} foregroundStyle="white" lineLimit={1}>
                {data.title}
              </Text>
              <Text font={{ name: "system-semibold", size: 13 }} foregroundStyle={ACCENT_PINK} lineLimit={1}>
                {data.artist}
              </Text>
            </VStack>

            {hasSession ? (
              <HStack frame={{ maxWidth: "infinity" }} alignment="center" spacing={6}>
                <Button title="" systemImage="backward.fill" intent={PlaybackControlIntent("previous")} />
                <Spacer />
                <Button title="" systemImage="playpause.fill" intent={PlaybackControlIntent("toggle")} />
                <Spacer />
                <Button title="" systemImage="forward.fill" intent={PlaybackControlIntent("next")} />
              </HStack>
            ) : <Link url={openUrl}><Text font={12} foregroundStyle="white">打开播放器</Text></Link>}

            <VStack spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <ProgressPills
                progress={progress}
                segments={20}
                height={4}
                activeFill="rgba(255,255,255,0.78)"
                inactiveFill="rgba(255,255,255,0.20)"
              />
              <HStack frame={{ maxWidth: "infinity" }}>
                <Text font={10} foregroundStyle="rgba(255,255,255,0.66)">
                  {formatDuration(data.positionSec)}
                </Text>
                <Spacer />
                <Text font={10} foregroundStyle={ACCENT_BLUE}>
                  {formatDuration(data.durationSec)}
                </Text>
              </HStack>
            </VStack>
          </VStack>
        </HStack>
      </ZStack>
  )
}

function UnsupportedView() {
  return (
    <VStack
      spacing={8}
      padding={14}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}
      background={<RoundedRectangle cornerRadius={18} style="continuous" fill="systemBackground" />}
    >
      <Image systemName="rectangle.badge.xmark" font={28} foregroundStyle="secondaryLabel" />
      <Text font={13} foregroundStyle="secondaryLabel">仅支持小号和中号桌面组件</Text>
    </VStack>
  )
}

function ErrorView(props: { message: string }) {
  return (
    <VStack
      spacing={8}
      padding={14}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}
      background={<RoundedRectangle cornerRadius={18} style="continuous" fill="systemBackground" />}
      alignment="center"
    >
      <Image systemName="wifi.exclamationmark" font={24} foregroundStyle="secondaryLabel" />
      <Text font={13} foregroundStyle="label">Navidrome 小组件</Text>
      <Text font={11} foregroundStyle="secondaryLabel" multilineTextAlignment="center">
        {props.message}
      </Text>
    </VStack>
  )
}

function presentNowPlayingWidget(data: WidgetSongData, coverImage: UIImage | null, isCached: boolean): void {
  if (Widget.family === "systemSmall") {
    Widget.present(<SmallWidgetView data={data} coverImage={coverImage} isCached={isCached} />, widgetRefreshPolicy())
    return
  }

  if (Widget.family === "systemMedium") {
    Widget.present(<MediumWidgetView data={data} coverImage={coverImage} isCached={isCached} />, widgetRefreshPolicy())
    return
  }

  Widget.present(<UnsupportedView />, widgetRefreshPolicy(40))
}

async function main(): Promise<void> {
  if (Script.env !== "widget") {
    Script.exit()
    return
  }

  if (Widget.family !== "systemSmall" && Widget.family !== "systemMedium") {
    Widget.present(<UnsupportedView />, widgetRefreshPolicy(40))
    Script.exit()
    return
  }

  try {
    const config = loadConfig()
    if (!isConfigReady(config)) {
      throw new Error("请先打开播放器并完成服务器配置")
    }
    const scope = allSongsCacheScope(config)
    const data = await loadWidgetSongData(config, scope)
    const coverImage = await loadCoverImage(config, data.coverArtId)
    presentNowPlayingWidget(data, coverImage, false)
    Script.exit()
    return
  } catch (error) {
    const config = loadConfig()
    const scope = isConfigReady(config) ? allSongsCacheScope(config) : ""
    const cache = scope ? readCache(scope) : null
    if (cache) {
      const coverImage = await loadCoverImage(config, cache.coverArtId)
      presentNowPlayingWidget(cache, coverImage, true)
      Script.exit()
      return
    }

    const message = error instanceof Error ? error.message : "小组件加载失败"
    Widget.present(<ErrorView message={message} />, widgetRefreshPolicy(20))
    Script.exit()
  }
}

void main()
