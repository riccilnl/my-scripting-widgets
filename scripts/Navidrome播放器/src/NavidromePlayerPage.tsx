import {
  AirPlayRoutePicker,
  Script,
  Button,
  Circle,
  HStack,
  GeometryReader,
  Image,
  List,
  Navigation,
  NavigationStack,
  RoundedRectangle,
  ScrollView,
  Section,
  Spacer,
  Text,
  VStack,
  ZStack,
  EditButton,
  ForEach,
  TabView,
  Tab,
  useObservable,
  type VirtualNode,
  fetch,
  useEffect,
  useMemo,
  useRef,
  useState
} from "scripting"
import { ActionButton } from "./action_button"

import {
  MAX_COVER_CACHE_ENTRIES,
  SongSquareCover,
  allSongsCacheScope,
  buildLyricsRequestUrl,
  buildSubsonicUrl,
  isConfigReady,
  loadConfig,
  loadPlaybackSnapshot,
  loadLikedSongsSnapshot,
  normalizeAlbums,
  normalizePlaylists,
  normalizeSongs,
  parseLyricsResponseText,
  parseTimedLyrics,
  readAllSongsCache,
  isRecord,
  requestSubsonic,
  sanitizeConfig,
  saveConfig,
  saveLikedSongsSnapshot,
  savePlaybackSnapshot,
  stripLyricTimeTags,
  writeAllSongsCache,
  type ConnectionFeedback,
  type ConnectionState,
  type NavidromeConfig,
  type NavidromePlaylist,
  type NavidromeSong,
  type PlaybackState,
  type TimedLyricLine
} from "./core"

import {
  AllSongsCatalogPage,
  ArtistCatalogPage,
  ArtistSongsPage,
  LikedSongsCatalogPage,
  NavidromeSettingsPage,
  PlaylistSongsPage,
  PlaylistsCatalogPage
} from "./pages"

import {
  CircleIconButton,
  LibraryTabContent,
  LyricsTabContent,
  NowPlayingBar,
  PlayerTabContent
} from "./player_views"

function presentFullScreen(element: VirtualNode): void {
  void Navigation.present({ element, modalPresentationStyle: "fullScreen" })
}

function QueueSheetPage({
  config, queueLabel, songs, currentIndex, onSelectSong, onChange
}: {
  config: NavidromeConfig
  queueLabel: string
  songs: NavidromeSong[]
  currentIndex: number
  onSelectSong: (expected: NavidromeSong[], index: number) => void
  onChange: (expected: NavidromeSong[], expectedIndex: number, next: NavidromeSong[], nextIndex: number) => boolean
}) {
  const dismiss = Navigation.useDismiss()
  const [rows, setRows] = useState(() => songs.map((song, index) => ({ song, key: String(index) })))
  const [activeIndex, setActiveIndex] = useState(currentIndex)
  const expectedRef = useRef(songs)
  const indexRef = useRef(currentIndex)
  const hasCurrent = activeIndex >= 0 && activeIndex < rows.length
  const start = hasCurrent ? activeIndex + 1 : 0
  const upcoming = rows.slice(start)
  const commit = (next: typeof rows, nextIndex: number) => {
    const nextSongs = next.map(row => row.song)
    if (!onChange(expectedRef.current, indexRef.current, nextSongs, nextIndex)) {
      dismiss()
      return
    }
    expectedRef.current = nextSongs
    indexRef.current = nextIndex
    setRows(next)
    setActiveIndex(nextIndex)
  }
  const renderRow = (row: typeof rows[number], index: number) => (
    <Button key={row.key} action={() => { onSelectSong(expectedRef.current, index); dismiss() }} buttonStyle="plain">
      <HStack spacing={12} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }} padding={{ vertical: 4 }}>
        <SongSquareCover song={row.song} config={config} size={44} />
        <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={16} lineLimit={1} foregroundStyle={index === activeIndex ? "systemGreen" : "label"}>{row.song.title}</Text>
          <Text font={13} foregroundStyle="secondaryLabel" lineLimit={1}>{row.song.artist} · {row.song.album}</Text>
        </VStack>
        {index === activeIndex ? <Image systemName="speaker.wave.2.fill" foregroundStyle="systemGreen" /> : null}
      </HStack>
    </Button>
  )
  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="播放队列" navigationBarTitleDisplayMode="inline"
      toolbar={{ confirmationAction: [<EditButton />] }}>
      <Section title="当前播放">
        <Text font={13} foregroundStyle="secondaryLabel">{queueLabel} · {rows.length} 首</Text>
        {hasCurrent ? renderRow(rows[activeIndex], activeIndex) : <Text foregroundStyle="secondaryLabel">暂无当前歌曲</Text>}
      </Section>
      <Section title={`即将播放 · ${upcoming.length} 首`}>
        {upcoming.length === 0 ? <Text foregroundStyle="secondaryLabel">队列为空</Text> : null}
        <ForEach count={upcoming.length} itemBuilder={offset => renderRow(upcoming[offset], start + offset)}
          onMove={(indices, newOffset) => {
            const selected = new Set(indices)
            const moving = indices.map(i => upcoming[i]).filter(Boolean)
            const remaining = upcoming.filter((_, i) => !selected.has(i))
            remaining.splice(Math.max(0, Math.min(newOffset, remaining.length)), 0, ...moving)
            commit([...rows.slice(0, start), ...remaining], activeIndex)
          }}
          onDelete={indices => {
            const selected = new Set(indices)
            commit([...rows.slice(0, start), ...upcoming.filter((_, i) => !selected.has(i))], activeIndex)
          }} />
        {upcoming.length > 0 ? <ActionButton title="清空待播放" icon="trash" variant="destructive" expand action={() => commit(rows.slice(0, start), activeIndex)} /> : null}
      </Section>
      {hasCurrent && activeIndex > 0 ? <Section title="已播放">
        {rows.slice(0, activeIndex).map(renderRow)}
        <ActionButton title="清空已播放" icon="trash" variant="destructive" expand action={() => commit(rows.slice(activeIndex), 0)} />
      </Section> : null}
    </List>
  )
}

function SongSearchPage({
  config,
  keyword,
  songs,
  onPlaySong,
  onQueueSingleSong
}: {
  config: NavidromeConfig
  keyword: string
  songs: NavidromeSong[]
  onPlaySong: (songs: NavidromeSong[], startIndex: number) => void
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => void
}) {
  const dismiss = Navigation.useDismiss()

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="搜索结果" navigationBarTitleDisplayMode="inline">
      <Section>
        <VStack alignment="leading" spacing={5} padding={{ vertical: 8 }}>
          <Text font={{ name: "system-bold", size: 21 }} lineLimit={2}>{keyword}</Text>
          <Text font={13} foregroundStyle="secondaryLabel">找到 {songs.length} 首歌曲</Text>
        </VStack>
      </Section>
      <Section title={`结果（${songs.length}）`}>
        {songs.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">没有匹配歌曲</Text>
        ) : (
          songs.map((song, index) => (
            <HStack
              key={`search-song-${song.id}-${index}`}
              alignment="center"
              spacing={8}
              frame={{ maxWidth: "infinity", alignment: "leading" }}
              contentShape="rect"
              onTapGesture={() => {
                onPlaySong(songs, index)
                dismiss()
              }}
            >
              <SongSquareCover song={song} config={config} size={44} />
              <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                <Text font={16} lineLimit={1}>{song.title}</Text>
                <Text lineLimit={1} font="caption" foregroundStyle="secondaryLabel">
                  {song.artist} · {song.album}
                </Text>
              </VStack>
              <Button
                title=""
                systemImage="ellipsis"
                action={() => {
                  void (async () => {
                    const selected = await Dialog.actionSheet({
                      title: song.title,
                      message: `${song.artist} - ${song.album}`,
                      actions: [
                        { label: "立即播放" },
                        { label: "下一首播放" },
                        { label: "加入队列末尾" }
                      ]
                    })
                    if (selected === 0) {
                      onPlaySong(songs, index)
                      dismiss()
                    } else if (selected === 1) {
                      onQueueSingleSong(song, "next")
                    } else if (selected === 2) {
                      onQueueSingleSong(song, "tail")
                    }
                  })()
                }}
                buttonStyle="plain"
              />
            </HStack>
          ))
        )}
      </Section>
    </List>
  )
}

function ModuleSongsListPage({
  config,
  title,
  songs,
  onPlaySong
}: {
  config: NavidromeConfig
  title: string
  songs: NavidromeSong[]
  onPlaySong: (index: number) => void
}) {
  const dismiss = Navigation.useDismiss()

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle={title} navigationBarTitleDisplayMode="inline">
      <Section>
        <HStack spacing={12} alignment="center" padding={{ vertical: 8 }}>
          <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font={{ name: "system-bold", size: 21 }}>{title}</Text>
            <Text font={13} foregroundStyle="secondaryLabel">{songs.length} 首歌曲</Text>
          </VStack>
          <ActionButton title="播放全部" icon="play.fill" variant="primary" compact disabled={!songs.length}
            action={() => { onPlaySong(0); dismiss() }} />
        </HStack>
      </Section>

      {songs.length > 0 ? (
        <Section title="歌曲列表">
          {songs.map((song, index) => (
            <HStack
              key={`module-song-${title}-${song.id}-${index}`}
              alignment="center"
              spacing={8}
              frame={{ maxWidth: "infinity", alignment: "leading" }}
              contentShape="rect"
              onTapGesture={() => {
                onPlaySong(index)
                dismiss()
              }}
            >
              <SongSquareCover song={song} config={config} size={44} />
              <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                <Text font={16} lineLimit={1}>{song.title}</Text>
                <Text lineLimit={1} font="caption" foregroundStyle="secondaryLabel">
                  {song.artist} · {song.album}
                </Text>
              </VStack>
              <Button
                title=""
                systemImage="play.fill"
                action={() => {
                  onPlaySong(index)
                  dismiss()
                }}
                buttonStyle="plain"
                foregroundStyle="systemBlue"
              />
            </HStack>
          ))}
        </Section>
      ) : null}
    </List>
  )
}

function PresentedPageWithNowPlayingBar({
  children,
  currentCoverImage,
  currentSong,
  playbackHint,
  isPlaying,
  onTogglePlayPause,
  onBackToPlayer,
  showBack = true
}: {
  showBack?: boolean
  children: any
  currentCoverImage: UIImage | null
  currentSong: NavidromeSong | null
  playbackHint: string
  isPlaying: boolean
  onTogglePlayPause: () => void
  onBackToPlayer: () => void
}) {
  const dismiss = Navigation.useDismiss()

  return (
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="#121417" preferredColorScheme="dark">
      {showBack ? <HStack padding={{ horizontal: 20, vertical: 6 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Button action={dismiss} buttonStyle="plain">
          <HStack spacing={7} frame={{ minHeight: 44 }}>
            <Image systemName="chevron.left" font={17} foregroundStyle="white" />
            <Text font={16} foregroundStyle="white">返回</Text>
          </HStack>
        </Button>
        <Spacer />
      </HStack> : null}
      <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        {children}
      </VStack>
      {showBack && currentSong ? <VStack padding={{ horizontal: 16, top: 6, bottom: 8 }}>
        <NowPlayingBar
          isLibraryTab={false}
          currentCoverImage={currentCoverImage}
          currentSong={currentSong}
          playbackHint={playbackHint}
          isPlaying={isPlaying}
          onTogglePlayPause={onTogglePlayPause}
          onOpenPlayerTab={() => {
            dismiss()
            onBackToPlayer()
          }}
        />
      </VStack> : null}
    </VStack>
  )
}

type DownloadRow = { id: string; title: string; detail: string; cached: boolean; pinned?: boolean }
type DownloadPageState = { rows: DownloadRow[]; totalBytes: number; pinnedBytes: number; busy: boolean; currentTitle: string; canDownload: boolean }

function AudioDownloadsPage({ read, download, remove, play }: {
  read: () => Promise<DownloadPageState>
  download: () => Promise<void>
  remove: (id: string) => Promise<void>
  play: (id: string) => void
}) {
  const dismiss = Navigation.useDismiss()
  const [state, setState] = useState<DownloadPageState>({ rows: [], totalBytes: 0, pinnedBytes: 0, busy: false, currentTitle: "", canDownload: false })
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState("")
  const refresh = async () => { try { setState(await read()) } catch { setMessage("读取下载状态失败") } }
  useEffect(() => {
    let stopped = false
    let timer = 0
    const tick = async () => {
      try { const next = await read(); if (!stopped) setState(next) } catch {}
      if (!stopped) timer = setTimeout(() => { void tick() }, 1500)
    }
    void tick()
    return () => { stopped = true; clearTimeout(timer) }
  }, [])
  const perform = async (operation: () => Promise<void>) => {
    if (working) return
    setWorking(true)
    setMessage("")
    try { await operation(); await refresh() } catch { setMessage("操作未完成，请重试") }
    finally { setWorking(false) }
  }
  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="下载与缓存" navigationBarTitleDisplayMode="inline"
      toolbar={{ topBarLeading: <Button title="返回" buttonStyle="plain" action={dismiss} /> }}>
      <Section title="本地存储">
        <VStack spacing={14} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }} padding={{ vertical: 10 }}>
          <Text font="caption" foregroundStyle="secondaryLabel">已用空间</Text>
          <Text font={{ name: "system-bold", size: 32 }}>{(state.totalBytes / 1048576).toFixed(1)} MB</Text>
          <HStack spacing={16}>
            <VStack spacing={5} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Text font={13} foregroundStyle="secondaryLabel">离线收藏</Text>
              <Text font={{ name: "system-bold", size: 17 }}>{(state.pinnedBytes / 1048576).toFixed(1)} MB</Text>
            </VStack>
            <VStack spacing={5} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Text font={13} foregroundStyle="secondaryLabel">普通缓存</Text>
              <Text font={{ name: "system-bold", size: 17 }}>{(Math.max(0, state.totalBytes - state.pinnedBytes) / 1048576).toFixed(1)} MB</Text>
            </VStack>
          </HStack>
          <Text font="caption" foregroundStyle="secondaryLabel">普通缓存自动清理，离线收藏保留。</Text>
        </VStack>
        <ActionButton title={state.busy ? "下载进行中" : "离线收藏当前歌曲"} icon="arrow.down.circle" variant="primary" expand disabled={working || state.busy || !state.canDownload} action={() => { void perform(download) }} />
        {state.currentTitle ? <Text font="caption" foregroundStyle="secondaryLabel">{state.currentTitle}</Text> : null}
        {message ? <Text foregroundStyle="secondaryLabel">{message}</Text> : null}
      </Section>
      <Section title={`下载与缓存 · ${state.rows.length} 项`}>
        {state.rows.length === 0 ? <Text foregroundStyle="secondaryLabel">暂无下载或缓存</Text> : null}
        {state.rows.map(row => (
          <HStack key={row.id} spacing={12} padding={{ vertical: 5 }}>
            <Image systemName={row.cached ? (row.pinned ? "checkmark.circle.fill" : "music.note") : "arrow.down.circle"} font={22} foregroundStyle="secondaryLabel" frame={{ width: 32, height: 44 }} />
            <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Button buttonStyle="plain" action={() => play(row.id)} disabled={!row.cached}><Text font={16} lineLimit={1}>{row.title}</Text></Button>
              <Text font="caption" foregroundStyle="secondaryLabel">{row.detail}</Text>
            </VStack>
            {row.cached ? <Button action={() => { void perform(() => remove(row.id)) }} disabled={working} buttonStyle="plain">
              <Image systemName="trash" font={17} foregroundStyle={working ? "#777D84" : "#FF9CA8"} frame={{ width: 44, height: 44 }} />
            </Button> : <Image systemName="arrow.down.circle" foregroundStyle="secondaryLabel" />}
          </HStack>
        ))}
      </Section>
    </List>
  )
}

function NavidromePlayerPage() {
  type AudioCacheEntry = {
    songId: string
    path: string
    sizeBytes: number
    lastPlayedAt: number
    pinned?: boolean
    song?: NavidromeSong
  }

  const dismiss = Navigation.useDismiss()
  const player = useMemo(() => new AVPlayer(), [])
  const closingRef = useRef(false)

  const [config, setConfig] = useState<NavidromeConfig>(() => loadConfig())
  const [songs, setSongs] = useState<NavidromeSong[]>([])
  const [allSongsLibrary, setAllSongsLibrary] = useState<NavidromeSong[]>([])
  const [playlists, setPlaylists] = useState<NavidromePlaylist[]>([])
  const [queueLabel, setQueueLabel] = useState("当前队列")
  const [songSearchQuery, setSongSearchQuery] = useState("")
  const [latestSongsQueue, setLatestSongsQueue] = useState<NavidromeSong[]>([])
  const [recentSongsQueue, setRecentSongsQueue] = useState<NavidromeSong[]>([])
  const tabSelection = useObservable<string>("player")
  const setUiTab = (value: "player" | "library" | "lyrics") => tabSelection.setValue(value)

  const [currentIndex, setCurrentIndex] = useState(-1)
  const [playbackMode, setPlaybackMode] = useState<"sequence" | "repeat_one" | "shuffle">("sequence")
  const [playbackState, setPlaybackState] = useState<PlaybackState>("idle")
  const [playbackError, setPlaybackError] = useState("")
  const [positionSec, setPositionSec] = useState(0)
  const [durationSec, setDurationSec] = useState(0)
  const [isSeeking, setIsSeeking] = useState(false)
  const [currentCoverImage, setCurrentCoverImage] = useState<UIImage | null>(null)

  const [connectionState, setConnectionState] = useState<ConnectionState>("idle")
  const [connectionMessage, setConnectionMessage] = useState("尚未测试连接")
  const [loadingSongs, setLoadingSongs] = useState(false)
  const [loadingPlaylists, setLoadingPlaylists] = useState(false)

  const [lyricsText, setLyricsText] = useState("")
  const [lyricsLoading, setLyricsLoading] = useState(false)

  const [likedSongIds, setLikedSongIds] = useState<Set<string>>(() => new Set())
  const [likedSongsCatalog, setLikedSongsCatalog] = useState<NavidromeSong[]>([])
  const [favoritePendingSongId, setFavoritePendingSongId] = useState<string | null>(null)

  const configRef = useRef(config)
  const songsRef = useRef(songs)
  const shuffleHistoryRef = useRef<number[]>([])
  const queueLabelRef = useRef("当前队列")
  const currentIndexRef = useRef(currentIndex)
  const playbackModeRef = useRef<"sequence" | "repeat_one" | "shuffle">("sequence")
  const lyricsRequestIdRef = useRef(0)
  const coverCacheRef = useRef<Map<string, UIImage | null>>(new Map())
  const seekPositionRef = useRef(0)
  const lastManualSeekAtRef = useRef(0)
  const lastSnapshotSavedAtRef = useRef(0)
  const audioCacheEntriesRef = useRef<Map<string, AudioCacheEntry>>(new Map())
  const audioCacheInFlightRef = useRef<Set<string>>(new Set())
  const audioCacheLoadedScopeRef = useRef("")
  const shouldResumeAfterInterruptionRef = useRef(false)
  const shouldAutoPlayOnReadyRef = useRef(false)
  const playbackUsingCacheRef = useRef(false)
  const playbackCacheFallbackTriedRef = useRef(false)
  const preparedSongRef = useRef<string | null>(null)
  const sourceReadyRef = useRef(false)
  const pendingSeekRef = useRef<number | null>(null)
  const [minimized, setMinimized] = useState(false)
  const [audioOutputName, setAudioOutputName] = useState("")

  useEffect(() => {
    let active = true
    const updateOutput = (route: Awaited<typeof SharedAudioSession.currentRoute>) => {
      if (active) setAudioOutputName(route.outputs.map(port => port.portName).filter(Boolean).join(" · "))
    }
    const listener: Parameters<typeof SharedAudioSession.addRouteChangeListener>[0] = (reason, route) => {
      updateOutput(route)
      if (reason === "oldDeviceUnavailable" && player.timeControlStatus === TimeControlStatus.playing) pausePlayback()
    }
    SharedAudioSession.addRouteChangeListener(listener)
    void Promise.resolve(SharedAudioSession.currentRoute).then(updateOutput).catch(() => {})
    return () => {
      active = false
      SharedAudioSession.removeRouteChangeListener(listener)
    }
  }, [player])

  useEffect(() => {
    if (!Script.supportsMinimization()) return
    const offMinimize = Script.onMinimize(() => setMinimized(true))
    const offResume = Script.onResume(() => setMinimized(false))
    return () => { offMinimize(); offResume() }
  }, [])

  const recentSongsStorageKey = (targetConfig: NavidromeConfig): string => {
    return `navidrome_recent_songs_v1:${allSongsCacheScope(targetConfig)}`
  }

  const loadRecentSongs = (targetConfig: NavidromeConfig): NavidromeSong[] => {
    const key = recentSongsStorageKey(targetConfig)
    return (
      Storage.get<NavidromeSong[]>(key, { shared: true }) ??
      Storage.get<NavidromeSong[]>(key) ??
      []
    )
  }

  const saveRecentSongs = (targetConfig: NavidromeConfig, songsToSave: NavidromeSong[]): void => {
    const key = recentSongsStorageKey(targetConfig)
    Storage.set(key, songsToSave, { shared: true })
    Storage.set(key, songsToSave)
  }

  const audioCacheScopeKey = (targetConfig: NavidromeConfig): string => {
    return `navidrome_audio_cache_meta_v1:${allSongsCacheScope(targetConfig)}`
  }

  const ensureAudioCacheDirectory = async (): Promise<string> => {
    const dirPath = `${FileManager.documentsDirectory}/navidrome_audio_cache`
    try {
      await FileManager.createDirectory(dirPath, true)
    } catch {
      // Ignore create failures here, write path will fail later if unavailable.
    }
    return dirPath
  }

  const audioCacheFilePath = (targetConfig: NavidromeConfig, song: NavidromeSong): string => {
    const scope = allSongsCacheScope(targetConfig)
    const scopeData = Data.fromRawString(scope)
    const songData = Data.fromRawString(song.id)
    const scopeHash = scopeData ? Crypto.md5(scopeData).toHexString() : "default"
    const songHash = songData ? Crypto.md5(songData).toHexString() : "song"
    return `${FileManager.documentsDirectory}/navidrome_audio_cache/${scopeHash}_${songHash}.mp3`
  }

  const loadAudioCacheEntries = (targetConfig: NavidromeConfig): Map<string, AudioCacheEntry> => {
    const key = audioCacheScopeKey(targetConfig)
    const raw =
      Storage.get<AudioCacheEntry[]>(key, { shared: true }) ??
      Storage.get<AudioCacheEntry[]>(key) ??
      []

    const map = new Map<string, AudioCacheEntry>()
    for (const item of raw) {
      if (!item || !item.songId || !item.path) continue
      map.set(item.songId, {
        songId: item.songId,
        path: item.path,
        sizeBytes: Number(item.sizeBytes) > 0 ? Number(item.sizeBytes) : 0,
        lastPlayedAt: Number(item.lastPlayedAt) > 0 ? Number(item.lastPlayedAt) : 0,
        pinned: item.pinned === true,
        song: item.song
      })
    }
    return map
  }

  const saveAudioCacheEntries = (targetConfig: NavidromeConfig, entries: Map<string, AudioCacheEntry>): void => {
    const key = audioCacheScopeKey(targetConfig)
    const payload = Array.from(entries.values())
    Storage.set(key, payload)
    Storage.set(key, payload, { shared: true })
  }

  const ensureAudioCacheLoaded = (targetConfig: NavidromeConfig): void => {
    const scope = allSongsCacheScope(targetConfig)
    if (audioCacheLoadedScopeRef.current === scope) return
    audioCacheEntriesRef.current = loadAudioCacheEntries(targetConfig)
    audioCacheLoadedScopeRef.current = scope
  }

  const pruneAudioCacheIfNeeded = async (targetConfig: NavidromeConfig): Promise<void> => {
    ensureAudioCacheLoaded(targetConfig)
    const entries = audioCacheEntriesRef.current
    const maxBytes = Math.max(128, targetConfig.cacheLimitMB) * 1024 * 1024
    let totalBytes = 0
    for (const entry of entries.values()) {
      if (!entry.pinned) totalBytes += entry.sizeBytes
    }
    if (totalBytes <= maxBytes) return

    const sorted = Array.from(entries.values()).filter(entry => !entry.pinned).sort((a, b) => a.lastPlayedAt - b.lastPlayedAt)
    for (const entry of sorted) {
      if (totalBytes <= maxBytes) break
      if (playbackUsingCacheRef.current && songsRef.current[currentIndexRef.current]?.id === entry.songId) continue
      try {
        await FileManager.remove(entry.path)
      } catch {
        continue
      }
      entries.delete(entry.songId)
      totalBytes -= entry.sizeBytes
    }
    saveAudioCacheEntries(targetConfig, entries)
  }

  const markCachedSongPlayed = (targetConfig: NavidromeConfig, songId: string): void => {
    ensureAudioCacheLoaded(targetConfig)
    const entry = audioCacheEntriesRef.current.get(songId)
    if (!entry) return
    entry.lastPlayedAt = Date.now()
    audioCacheEntriesRef.current.set(songId, entry)
    saveAudioCacheEntries(targetConfig, audioCacheEntriesRef.current)
  }

  const removeCachedSongEntry = (targetConfig: NavidromeConfig, songId: string): void => {
    ensureAudioCacheLoaded(targetConfig)
    const entry = audioCacheEntriesRef.current.get(songId)
    if (!entry) return
    audioCacheEntriesRef.current.delete(songId)
    saveAudioCacheEntries(targetConfig, audioCacheEntriesRef.current)
    void FileManager.remove(entry.path).catch(() => {})
  }

  const resolveCachedSongPath = (targetConfig: NavidromeConfig, songId: string): string | null => {
    ensureAudioCacheLoaded(targetConfig)
    const entry = audioCacheEntriesRef.current.get(songId)
    if (!entry) return null
    try {
      const stat = FileManager.statSync(entry.path)
      const size = Number(stat.size)
      const validFile = stat.type === "file" && Number.isFinite(size) && size > 0
      if (!validFile) {
        removeCachedSongEntry(targetConfig, songId)
        return null
      }
      return entry.path
    } catch {
      removeCachedSongEntry(targetConfig, songId)
      return null
    }
  }

  const preparePlaybackSource = (
    targetConfig: NavidromeConfig,
    song: NavidromeSong
  ): {
    prepared: boolean
    usedCache: boolean
  } => {
    const cachedPath = resolveCachedSongPath(targetConfig, song.id)
    if (cachedPath) {
      const cachedSource = `file://${cachedPath}`
      const cachedPrepared = player.setSource(cachedSource)
      if (cachedPrepared) {
        markCachedSongPlayed(targetConfig, song.id)
        playbackUsingCacheRef.current = true
        playbackCacheFallbackTriedRef.current = false
        return {
          prepared: true,
          usedCache: true
        }
      }
      removeCachedSongEntry(targetConfig, song.id)
    }

    if (!isConfigReady(targetConfig)) {
      playbackUsingCacheRef.current = false
      setPlaybackState("error")
      setConnectionState("error")
      setConnectionMessage("未取得登录密码，无法播放网络歌曲")
      return { prepared: false, usedCache: false }
    }
    const remoteSource = buildSubsonicUrl(targetConfig, "stream", { id: song.id })
    const remotePrepared = player.setSource(remoteSource)
    if (!remotePrepared) {
      playbackUsingCacheRef.current = false
      playbackCacheFallbackTriedRef.current = false
      setPlaybackState("error")
      setConnectionState("error")
      setConnectionMessage("播放失败：无法加载音频源")
      return {
        prepared: false,
        usedCache: false
      }
    }

    playbackUsingCacheRef.current = false
    playbackCacheFallbackTriedRef.current = false
    return {
      prepared: true,
      usedCache: false
    }
  }

  type PendingAudioDownload = { taskId: string; songId: string; path: string; pinned?: boolean; song?: NavidromeSong }

  const pendingAudioKey = (targetConfig: NavidromeConfig): string =>
    `navidrome_pending_audio_v1:${allSongsCacheScope(targetConfig)}`

  const pendingAudioDownloads = (targetConfig: NavidromeConfig): PendingAudioDownload[] =>
    Storage.get<PendingAudioDownload[]>(pendingAudioKey(targetConfig)) ?? []

  const savePendingAudioDownloads = (targetConfig: NavidromeConfig, rows: PendingAudioDownload[]): void => {
    Storage.set(pendingAudioKey(targetConfig), rows)
  }

  const finishAudioDownload = async (targetConfig: NavidromeConfig, pending: PendingAudioDownload, success: boolean): Promise<void> => {
    const rows = pendingAudioDownloads(targetConfig)
    const saved = rows.find(row => row.taskId === pending.taskId)
    if (!saved) return
    savePendingAudioDownloads(targetConfig, rows.filter(row => row.taskId !== pending.taskId))
    try {
      if (!success) throw new Error("缓存下载失败")
      const stat = FileManager.statSync(pending.path)
      const size = Number(stat.size)
      if (stat.type !== "file" || !Number.isFinite(size) || size <= 0) throw new Error("缓存文件无效")
      const active = audioCacheLoadedScopeRef.current === allSongsCacheScope(targetConfig)
      const entries = active ? audioCacheEntriesRef.current : loadAudioCacheEntries(targetConfig)
      entries.set(pending.songId, {
        songId: pending.songId, path: pending.path, sizeBytes: size, lastPlayedAt: Date.now(), pinned: saved.pinned === true, song: saved.song
      })
      saveAudioCacheEntries(targetConfig, entries)
      if (allSongsCacheScope(configRef.current) === allSongsCacheScope(targetConfig)) {
        await pruneAudioCacheIfNeeded(configRef.current)
      }
    } catch {
      try { await FileManager.remove(pending.path) } catch {}
    }
  }

  const bindAudioDownload = (targetConfig: NavidromeConfig, pending: PendingAudioDownload, task: URLSessionDownloadTask): void => {
    task.onFinishDownload = (error, details) => {
      void finishAudioDownload(targetConfig, pending, !error && !!details?.destination)
    }
    task.onComplete = (error) => {
      if (error) void finishAudioDownload(targetConfig, pending, false)
    }
    if (task.state === "suspended") task.resume()
  }

  const restoreAudioDownloads = async (targetConfig: NavidromeConfig): Promise<void> => {
    const rows = pendingAudioDownloads(targetConfig)
    if (!rows.length) return
    try {
      const tasks = await BackgroundURLSession.getDownloadTasks()
      for (const row of rows) {
        if (!pendingAudioDownloads(targetConfig).some(item => item.taskId === row.taskId)) continue
        const task = tasks.find(item => item.id === row.taskId)
        if (task && task.state !== "completed" && task.state !== "unknown") {
          bindAudioDownload(targetConfig, row, task)
        } else {
          // A completed native task may have moved the file while the script was closed.
          await finishAudioDownload(targetConfig, row, true)
        }
      }
    } catch (error) {
      console.log("Navidrome download recovery:", String(error))
    }
  }

  const cacheSongInBackground = async (targetConfig: NavidromeConfig, song: NavidromeSong, manual = false): Promise<void> => {
    if (!manual && !targetConfig.cacheWhilePlaying) return
    ensureAudioCacheLoaded(targetConfig)
    const existing = audioCacheEntriesRef.current.get(song.id)
    if (existing) {
      if (manual && !existing.pinned) {
        existing.pinned = true
        existing.song = song
        saveAudioCacheEntries(targetConfig, audioCacheEntriesRef.current)
      }
      return
    }
    const pendingRows = pendingAudioDownloads(targetConfig)
    if (manual && pendingRows.some(row => row.songId === song.id)) {
      savePendingAudioDownloads(targetConfig, pendingRows.map(row => row.songId === song.id ? { ...row, pinned: true, song } : row))
      return
    }
    if (!isConfigReady(targetConfig)) {
      if (manual) throw new Error("请先完成登录设置")
      return
    }
    const key = `${allSongsCacheScope(targetConfig)}:${song.id}`
    if (audioCacheInFlightRef.current.size || pendingAudioDownloads(targetConfig).length) return
    audioCacheInFlightRef.current.add(key)
    try {
      await ensureAudioCacheDirectory()
      if (allSongsCacheScope(configRef.current) !== allSongsCacheScope(targetConfig) || (!manual && !configRef.current.cacheWhilePlaying)) return
      const filePath = audioCacheFilePath(targetConfig, song)
      const task = BackgroundURLSession.startDownload({
        url: buildSubsonicUrl(targetConfig, "stream", { id: song.id }),
        destination: filePath
      })
      const pending = { taskId: task.id, songId: song.id, path: filePath, pinned: manual, song }
      try {
        savePendingAudioDownloads(targetConfig, [...pendingAudioDownloads(targetConfig), pending])
        bindAudioDownload(targetConfig, pending, task)
      } catch (error) {
        task.cancel()
        throw error
      }
    } catch (error) {
      console.log("Navidrome audio cache:", String(error))
    } finally {
      audioCacheInFlightRef.current.delete(key)
    }
  }
  const readAudioCacheStats = async (targetConfig: NavidromeConfig): Promise<{ songCount: number; totalBytes: number }> => {
    const ready = sanitizeConfig(targetConfig)
    if (!ready.serverUrl || !ready.username) {
      return { songCount: 0, totalBytes: 0 }
    }

    ensureAudioCacheLoaded(ready)
    const entries = audioCacheEntriesRef.current
    let totalBytes = 0
    let changed = false

    for (const [songId, entry] of entries.entries()) {
      try {
        const stat = await FileManager.stat(entry.path)
        if (stat.type !== "file") {
          entries.delete(songId)
          changed = true
          continue
        }
        const statSize = Number(stat.size)
        const sizeBytes = Number.isFinite(statSize) && statSize > 0
          ? statSize
          : Math.max(0, entry.sizeBytes)
        totalBytes += sizeBytes
        if (entry.sizeBytes !== sizeBytes) {
          entries.set(songId, {
            ...entry,
            sizeBytes
          })
          changed = true
        }
      } catch {
        entries.delete(songId)
        changed = true
      }
    }

    if (changed) {
      saveAudioCacheEntries(ready, entries)
    }

    return {
      songCount: entries.size,
      totalBytes
    }
  }

  const clearAudioCache = async (targetConfig: NavidromeConfig): Promise<void> => {
    const ready = sanitizeConfig(targetConfig)
    if (!isConfigReady(ready)) return

    const allPending = pendingAudioDownloads(ready)
    const pending = allPending.filter(row => !row.pinned)
    savePendingAudioDownloads(ready, allPending.filter(row => row.pinned))
    try {
      const tasks = await BackgroundURLSession.getDownloadTasks()
      for (const task of tasks) {
        if (pending.some(row => row.taskId === task.id)) task.cancel()
      }
    } catch {}
    for (const row of pending) {
      try { await FileManager.remove(row.path) } catch {}
    }
    ensureAudioCacheLoaded(ready)
    const entries = audioCacheEntriesRef.current
    for (const entry of entries.values()) {
      if (entry.pinned || (playbackUsingCacheRef.current && songsRef.current[currentIndexRef.current]?.id === entry.songId)) continue
      try {
        await FileManager.remove(entry.path)
        entries.delete(entry.songId)
      } catch {
        // Keep metadata if deletion fails.
      }
    }
    saveAudioCacheEntries(ready, entries)
  }

  const persistPlaybackSnapshot = (
    targetConfig: NavidromeConfig,
    song: NavidromeSong,
    position: number,
    duration: number
  ): void => {
    savePlaybackSnapshot({
      scope: allSongsCacheScope(targetConfig),
      songId: song.id,
      positionSec: Math.max(0, position),
      durationSec: Math.max(0, duration),
      updatedAt: Date.now(),
      queue: songsRef.current,
      queueIndex: currentIndexRef.current,
      playbackMode: playbackModeRef.current,
      queueLabel: queueLabelRef.current,
      song
    })
  }

  const tryRestorePlaybackFromSnapshot = (songsSource: NavidromeSong[], targetConfig: NavidromeConfig, verifiedCatalog = false): void => {
    if (songsRef.current.length > 0 && currentIndexRef.current >= 0) return

    const snapshot = loadPlaybackSnapshot()
    if (!snapshot || snapshot.scope !== allSongsCacheScope(targetConfig)) return

    // A persisted song ID is not proof that the server still has the track.
    const catalog = new Map(verifiedCatalog ? songsSource.map(song => [song.id, song] as const) : [])
    const localEntries = loadAudioCacheEntries(targetConfig)
    const playable = (song: NavidromeSong | undefined): NavidromeSong | undefined => {
      if (!song) return undefined
      const confirmed = catalog.get(song.id)
      if (confirmed) return confirmed
      const entry = localEntries.get(song.id)
      if (!entry) return undefined
      try {
        const stat = FileManager.statSync(entry.path)
        if (stat.type === "file" && Number(stat.size) > 0) return entry.song ?? song
      } catch {}
      return undefined
    }
    const matchedSong = catalog.get(snapshot.songId) ?? playable(snapshot.song ?? songsSource.find(song => song.id === snapshot.songId))
    if (!matchedSong) return
    const savedQueue = snapshot.queue?.length ? snapshot.queue : [matchedSong]
    const rows = savedQueue.map((song, originalIndex) => ({ song: playable(song), originalIndex }))
      .filter((row): row is { song: NavidromeSong; originalIndex: number } => !!row.song)
    const restoredQueue = rows.map(row => row.song)
    const savedIndex = snapshot.queueIndex ?? -1
    let index = rows.findIndex(row => row.originalIndex === savedIndex && row.song.id === snapshot.songId)
    if (index < 0) index = restoredQueue.findIndex(song => song.id === snapshot.songId)
    if (index < 0) { index = restoredQueue.length; restoredQueue.push(matchedSong) }
    setSongs(restoredQueue)
    songsRef.current = restoredQueue
    queueLabelRef.current = snapshot.queueLabel ?? "继续播放"
    setQueueLabel(queueLabelRef.current)
    playbackModeRef.current = snapshot.playbackMode ?? "sequence"
    setPlaybackMode(playbackModeRef.current)
    currentIndexRef.current = index
    setCurrentIndex(index)
    const safePosition = Math.max(0, snapshot.positionSec)
    setPositionSec(safePosition)
    seekPositionRef.current = safePosition
    setDurationSec(Math.max(snapshot.durationSec, matchedSong.duration))
    setPlaybackState("paused")
  }

  const formatLyricTimestamp = (ms: number): string => {
    const total = Math.max(0, Math.floor(ms))
    const minutes = Math.floor(total / 60000)
    const seconds = Math.floor((total % 60000) / 1000)
    const centiseconds = Math.floor((total % 1000) / 10)
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`
  }

  const extractLyricsFromServerPayload = (payload: unknown): string | null => {
    if (typeof payload === "string") {
      const text = payload.trim()
      return text.length > 0 ? text : null
    }

    if (Array.isArray(payload)) {
      const structured = payload
        .filter((item) => isRecord(item))
        .map((item) => {
          const linesRaw = item.line
          if (!Array.isArray(linesRaw)) return null
          const synced = item.synced !== false
          const lines = linesRaw
            .map((line) => {
              if (!isRecord(line)) return ""
              const text = String(line.value ?? line.text ?? line.lyric ?? "").trim()
              if (!text) return ""
              if (!synced) return text
              const startMs = Number(line.start ?? line.time ?? line.timestamp ?? line.ms)
              if (!Number.isFinite(startMs) || startMs < 0) return text
              return `[${formatLyricTimestamp(startMs)}]${text}`
            })
            .filter((line) => line.length > 0)
          if (lines.length === 0) return null
          const text = lines.join("\n")
          return {
            text,
            synced,
            lang: String(item.lang ?? item.language ?? "").toLowerCase()
          }
        })
        .filter((item): item is { text: string; synced: boolean; lang: string } => item !== null)

      if (structured.length > 0) {
        const preferred =
          structured.find((item) => item.synced && (item.lang.startsWith("zh") || item.lang.startsWith("cn"))) ??
          structured.find((item) => item.synced) ??
          structured.find((item) => item.lang.startsWith("zh") || item.lang.startsWith("cn")) ??
          structured[0]
        return preferred?.text ?? null
      }

      const joined = payload
        .map((item) => extractLyricsFromServerPayload(item))
        .filter((text): text is string => Boolean(text))
        .join("\n")
        .trim()
      return joined.length > 0 ? joined : null
    }

    if (!isRecord(payload)) return null

    const directKeys = [
      "lyrics",
      "lyric",
      "lrc",
      "text",
      "content",
      "value",
      "line",
      "structuredLyrics",
      "lyricsList"
    ]
    for (const key of directKeys) {
      if (key in payload) {
        const extracted = extractLyricsFromServerPayload(payload[key])
        if (extracted) return extracted
      }
    }

    return null
  }

  const fetchServerLyrics = async (song: NavidromeSong): Promise<string | null> => {
    const currentConfig = configRef.current

    try {
      const bySongId = await requestSubsonic(currentConfig, "getLyricsBySongId", { id: song.id })
      const parsed = extractLyricsFromServerPayload(bySongId)
      if (parsed) return parsed
    } catch {
      // Ignore and fallback to legacy endpoint.
    }

    try {
      const byMeta = await requestSubsonic(currentConfig, "getLyrics", {
        artist: song.artist,
        title: song.title
      })
      return extractLyricsFromServerPayload(byMeta)
    } catch {
      return null
    }
  }

  useEffect(() => {
    configRef.current = config
  }, [config])

  useEffect(() => {
    songsRef.current = songs
  }, [songs])

  useEffect(() => {
    currentIndexRef.current = currentIndex
  }, [currentIndex])

  useEffect(() => {
    playbackModeRef.current = playbackMode
  }, [playbackMode])

  useEffect(() => {
    let cleanedUp = false

    const interruptionListener: AudioSessionInterruptionListener = (type) => {
      if (type === "began") {
        const wasPlaying = player.timeControlStatus === TimeControlStatus.playing
        shouldResumeAfterInterruptionRef.current = wasPlaying
        if (wasPlaying) {
          player.pause()
          setPlaybackState("paused")
        }
        MediaPlayer.playbackState = MediaPlayerPlaybackState.interrupted
        return
      }

      if (type === "ended" && shouldResumeAfterInterruptionRef.current) {
        shouldResumeAfterInterruptionRef.current = false
        const resumed = player.play()
        if (resumed) {
          setPlaybackState("playing")
          MediaPlayer.playbackState = MediaPlayerPlaybackState.playing
        }
      }
    }

    SharedAudioSession.addInterruptionListener(interruptionListener)

    void (async () => {
      let configured = false
      let lastError: unknown = null
      const categoryOptionsFallbacks: AudioSessionCategoryOptions[][] = [
        [],
        ["mixWithOthers"],
        ["allowAirPlay"]
      ]

      for (const options of categoryOptionsFallbacks) {
        try {
          await SharedAudioSession.setCategory("playback", options)
          await SharedAudioSession.setActive(true)
          configured = true
          break
        } catch (error) {
          lastError = error
        }
      }

      if (configured) {
        return
      }

      try {
        await SharedAudioSession.setCategory("playback", [])
        await SharedAudioSession.setActive(true)
      } catch {
        if (cleanedUp) return
        console.log(`SharedAudioSession init failed after fallback: ${String(lastError)}`)
      }
    })()

    return () => {
      cleanedUp = true
      shouldResumeAfterInterruptionRef.current = false
      SharedAudioSession.removeInterruptionListener(interruptionListener)
      void SharedAudioSession.setActive(false, ["notifyOthersOnDeactivation"]).catch(() => {})
    }
  }, [player])

  useEffect(() => {
    if (!isConfigReady(config)) {
      setLikedSongIds(new Set())
      setLikedSongsCatalog([])
      setRecentSongsQueue([])
      return
    }
    const likedSongs = loadLikedSongsSnapshot(allSongsCacheScope(config))
    setLikedSongIds(new Set(likedSongs.map((song) => song.id)))
    setLikedSongsCatalog(likedSongs)

    const recentSongs = loadRecentSongs(config)
    setRecentSongsQueue(recentSongs)
  }, [config.serverUrl, config.username, config.password])

  useEffect(() => {
    const song = currentIndex >= 0 ? songs[currentIndex] ?? null : null
    if (!song || !song.coverArt) {
      setCurrentCoverImage(null)
      return
    }

    const cached = coverCacheRef.current.get(song.coverArt)
    if (cached !== undefined) {
      setCurrentCoverImage(cached)
      return
    }

    const songId = song.id
    void UIImage.fromURL(buildSubsonicUrl(configRef.current, "getCoverArt", { id: song.coverArt, size: 512 }))
      .then((image) => {
        if (currentIndexRef.current < 0) return
        const latest = songsRef.current[currentIndexRef.current]
        if (!latest || latest.id !== songId) return
        const normalized = image ?? null
        coverCacheRef.current.set(song.coverArt as string, normalized)
        while (coverCacheRef.current.size > MAX_COVER_CACHE_ENTRIES) {
          const oldest = coverCacheRef.current.keys().next().value
          if (!oldest) break
          coverCacheRef.current.delete(oldest)
        }
        setCurrentCoverImage(normalized)
      })
      .catch(() => {
        coverCacheRef.current.set(song.coverArt as string, null)
        setCurrentCoverImage(null)
      })
  }, [currentIndex, songs, config.serverUrl, config.username])

  const formatRequestError = (error: unknown): string => {
    if (error instanceof Error && error.message) return error.message
    return String(error)
  }

  async function testConnection(nextConfig?: NavidromeConfig): Promise<ConnectionFeedback> {
    const ready = sanitizeConfig(nextConfig ?? configRef.current)
    setConfig(ready)
    configRef.current = ready
    if (!isConfigReady(ready)) {
      const message = "请先填写服务器地址、用户名和密码"
      setConnectionState("error")
      setConnectionMessage(message)
      return { state: "error", message }
    }

    setConnectionState("loading")
    setConnectionMessage("连接测试中...")
    try {
      await requestSubsonic(ready, "ping")
      const message = "连接成功"
      setConnectionState("ok")
      setConnectionMessage(message)
      return { state: "ok", message }
    } catch (error) {
      const message = `连接失败：${formatRequestError(error)}`
      setConnectionState("error")
      setConnectionMessage(message)
      return { state: "error", message }
    }
  }

  const librarySyncStatus = useObservable<string>("")
  const librarySyncRef = useRef<{ scope: string; promise: Promise<NavidromeSong[]> } | null>(null)
  const librarySongsRef = useRef<NavidromeSong[]>(allSongsLibrary)
  librarySongsRef.current = allSongsLibrary

  async function loadAllSongsFromServer(nextConfig?: NavidromeConfig): Promise<NavidromeSong[]> {
    const ready = sanitizeConfig(nextConfig ?? configRef.current)
    if (!isConfigReady(ready)) {
      setConnectionState("error")
      setConnectionMessage("请先填写服务器地址、用户名和密码")
      return librarySongsRef.current
    }
    const scope = allSongsCacheScope(ready)
    const stillCurrent = () => allSongsCacheScope(configRef.current) === scope && !closingRef.current
    if (!stillCurrent()) return []
    if (librarySyncRef.current?.scope === scope) return librarySyncRef.current.promise
    setLoadingSongs(true)
    setConnectionState("loading")
    setConnectionMessage("同步歌曲中...")
    librarySyncStatus.setValue("正在同步曲库")
    const sync = async (): Promise<NavidromeSong[]> => {
      let fallback: NavidromeSong[] = []
      const collected = new Map<string, NavidromeSong>()
      try {
        const cache = await readAllSongsCache(ready)
        if (!stillCurrent()) return []
        fallback = cache?.songs ?? []
        if (fallback.length && librarySongsRef.current.length === 0) {
          librarySongsRef.current = fallback
          setAllSongsLibrary(fallback)
          setLatestSongsQueue(fallback.slice(-12).reverse())
        }
        const limit = 500
        let offset = 0
        while (true) {
          const data = await requestSubsonic(ready, "search3", {
            query: "", artistCount: 0, albumCount: 0, songCount: limit, songOffset: offset
          })
          if (!stillCurrent()) return []
          if (!isRecord(data.searchResult3)) throw new Error("缺少歌曲搜索结果")
          const raw = data.searchResult3.song
          const rows = normalizeSongs(raw)
          if (raw != null && (!Array.isArray(raw) && !isRecord(raw))) throw new Error("歌曲列表格式不正确")
          const rawCount = Array.isArray(raw) ? raw.length : raw == null ? 0 : 1
          if (rows.length !== rawCount) throw new Error("歌曲列表包含无效记录")
          if (rows.length === 0) break
          let added = 0
          for (const song of rows) {
            if (!collected.has(song.id)) added++
            collected.set(song.id, song)
          }
          if (added !== rows.length) throw new Error("服务器返回重复歌曲，未覆盖曲库")
          offset += rows.length
          setConnectionMessage(`同步歌曲中... 已收集 ${collected.size} 首`)
          librarySyncStatus.setValue(`已读取 ${collected.size} 首`)
          if (rows.length < limit) break
        }
        if (!stillCurrent()) return []
        const result = Array.from(collected.values())
        if (!result.length && fallback.length) throw new Error("服务器未返回歌曲，保留本地曲库")
        librarySongsRef.current = result
        setAllSongsLibrary(result)
        tryRestorePlaybackFromSnapshot(result, ready, true)
        void loadLatestSongsModule(ready, result)
        await writeAllSongsCache(ready, result, new Map())
        if (!stillCurrent()) return []
        setConnectionState("ok")
        setConnectionMessage(`全部歌曲同步成功：${result.length} 首`)
        librarySyncStatus.setValue(`已同步 ${result.length} 首`)
        return result
      } catch (error) {
        if (!stillCurrent()) return []
        const recovered = fallback.length ? fallback : librarySongsRef.current.length ? librarySongsRef.current : Array.from(collected.values())
        librarySongsRef.current = recovered
        setAllSongsLibrary(recovered)
        setLatestSongsQueue(recovered.slice(-12).reverse())
        tryRestorePlaybackFromSnapshot(recovered, ready)
        setConnectionState("error")
        setConnectionMessage(`歌曲同步失败：${formatRequestError(error)}，保留 ${recovered.length} 首`)
        librarySyncStatus.setValue(`同步失败，保留 ${recovered.length} 首：${formatRequestError(error)}`)
        return recovered
      }
    }
    const promise = sync()
    librarySyncRef.current = { scope, promise }
    try {
      return await promise
    } finally {
      if (librarySyncRef.current?.promise === promise) {
        librarySyncRef.current = null
        if (stillCurrent()) setLoadingSongs(false)
      }
    }
  }


  async function loadPlaylistsFromServer(nextConfig?: NavidromeConfig): Promise<void> {
    const ready = sanitizeConfig(nextConfig ?? configRef.current)
    setConfig(ready)
    configRef.current = ready

    if (!isConfigReady(ready)) {
      setConnectionState("error")
      setConnectionMessage("请先填写服务器地址、用户名和密码")
      return
    }

    setLoadingPlaylists(true)
    try {
      const data = await requestSubsonic(ready, "getPlaylists")
      const rows = normalizePlaylists(data.playlists?.playlist)
      setPlaylists(rows)
      setConnectionState("ok")
      setConnectionMessage(`歌单同步完成：${rows.length} 个`)
    } catch (error) {
      setConnectionState("error")
      setConnectionMessage(`歌单同步失败：${formatRequestError(error)}`)
    } finally {
      setLoadingPlaylists(false)
    }
  }

  async function loadLatestSongsModule(nextConfig?: NavidromeConfig, fallbackSongs?: NavidromeSong[]): Promise<void> {
    const ready = sanitizeConfig(nextConfig ?? configRef.current)
    if (!isConfigReady(ready)) {
      setLatestSongsQueue([])
      return
    }

    try {
      const albumsRaw = await requestSubsonic(ready, "getAlbumList2", {
        type: "newest",
        size: 10
      })
      const newestAlbums = normalizeAlbums(albumsRaw.albumList2?.album)

      if (newestAlbums.length === 0) {
        const fallback = (fallbackSongs ?? allSongsLibrary).slice(-12).reverse()
        setLatestSongsQueue(fallback)
        return
      }

      const songsById = new Map<string, NavidromeSong>()
      const ALBUM_DETAIL_CONCURRENCY = 3
      let cursor = 0

      const worker = async () => {
        while (true) {
          const current = cursor
          cursor += 1
          if (current >= newestAlbums.length) break
          const album = newestAlbums[current]
          try {
            const detail = await requestSubsonic(ready, "getAlbum", { id: album.id })
            const songs = normalizeSongs(detail.album?.song)
            for (const song of songs) {
              if (!songsById.has(song.id)) songsById.set(song.id, song)
            }
          } catch {
            // Skip single album failure and keep collecting remaining albums.
          }
        }
      }

      await Promise.all(new Array(Math.min(ALBUM_DETAIL_CONCURRENCY, newestAlbums.length)).fill(0).map(() => worker()))

      const latestSongs = Array.from(songsById.values()).slice(0, 12)
      if (latestSongs.length > 0) {
        setLatestSongsQueue(latestSongs)
      } else {
        const fallback = (fallbackSongs ?? allSongsLibrary).slice(-12).reverse()
        setLatestSongsQueue(fallback)
      }
    } catch {
      const fallback = (fallbackSongs ?? allSongsLibrary).slice(-12).reverse()
      setLatestSongsQueue(fallback)
    }
  }

  function playSong(index: number, recordHistory = true): void {
    if (index < 0 || index >= songsRef.current.length) return
    const song = songsRef.current[index]
    const readyConfig = configRef.current

    setRecentSongsQueue((prev) => {
      const deduped = [song, ...prev.filter((item) => item.id !== song.id)].slice(0, 30)
      saveRecentSongs(configRef.current, deduped)
      return deduped
    })

    const previous = currentIndexRef.current
    if (recordHistory && playbackModeRef.current === "shuffle" && previous >= 0 && previous !== index) {
      shuffleHistoryRef.current.push(previous)
      if (shuffleHistoryRef.current.length > 500) shuffleHistoryRef.current.shift()
    }
    currentIndexRef.current = index
    setCurrentIndex(index)
    preparedSongRef.current = song.id
    sourceReadyRef.current = false
    pendingSeekRef.current = 0
    shouldAutoPlayOnReadyRef.current = true
    setPositionSec(0)
    seekPositionRef.current = 0
    setDurationSec(song.duration)
    setPlaybackError("")
    setPlaybackState("loading")
    const sourcePrepared = preparePlaybackSource(readyConfig, song)
    if (!sourcePrepared.prepared) {
      preparedSongRef.current = null
      shouldAutoPlayOnReadyRef.current = false
      return
    }
    if (!sourcePrepared.usedCache) {
      void cacheSongInBackground(readyConfig, song)
    }
  }

  function playNext(fromEnded = false): void {
    if (songsRef.current.length === 0) return
    const mode = playbackModeRef.current
    const length = songsRef.current.length
    const current = currentIndexRef.current
    let next = 0

    if (current < 0) {
      next = 0
    } else if (fromEnded && mode === "repeat_one") {
      next = current
    } else if (mode === "shuffle") {
      if (length <= 1) {
        next = 0
      } else {
        next = current
        while (next === current) {
          next = Math.floor(Math.random() * length)
        }
      }
    } else {
      next = (current + 1) % length
    }

    playSong(next)
  }

  function playPrevious(): void {
    if (songsRef.current.length === 0) return
    const mode = playbackModeRef.current
    const length = songsRef.current.length
    const current = currentIndexRef.current
    let prev = 0

    if (current < 0) {
      prev = 0
    } else if (mode === "shuffle") {
      const prior = shuffleHistoryRef.current.pop()
      if (prior === undefined) return
      playSong(prior, false)
      return
    } else {
      prev = (current - 1 + length) % length
    }

    playSong(prev)
  }

  function cyclePlaybackMode(): void {
    const previous = playbackModeRef.current
    playbackModeRef.current = previous === "sequence" ? "repeat_one" : previous === "repeat_one" ? "shuffle" : "sequence"
    shuffleHistoryRef.current = []
    setPlaybackMode(playbackModeRef.current)
    const song = songsRef.current[currentIndexRef.current]
    if (song) persistPlaybackSnapshot(configRef.current, song, seekPositionRef.current, player.duration || song.duration)
  }

  function pausePlayback(): void {
    shouldAutoPlayOnReadyRef.current = false
    shouldResumeAfterInterruptionRef.current = false
    player.pause()
    const song = songsRef.current[currentIndexRef.current]
    if (song && sourceReadyRef.current) persistPlaybackSnapshot(configRef.current, song, seekPositionRef.current, player.duration || song.duration)
    setPlaybackState("paused")
  }

  function resumePlayback(): void {
    if (songsRef.current.length === 0) {
      if (allSongsLibrary.length > 0) {
        replaceQueue(allSongsLibrary, "全部歌曲", 0)
      }
      return
    }
    if (currentIndexRef.current < 0) {
      playSong(0)
      return
    }
    const song = songsRef.current[currentIndexRef.current]
    if (!song) {
      setPlaybackState("error")
      return
    }

    const readyConfig = configRef.current
    if (preparedSongRef.current === song.id) {
      if (sourceReadyRef.current) {
        shouldAutoPlayOnReadyRef.current = false
        if (!player.play()) setPlaybackState("error")
      } else {
        shouldAutoPlayOnReadyRef.current = true
        setPlaybackState("loading")
      }
      return
    }
    const targetPosition = Math.max(0, Math.min(seekPositionRef.current, song.duration || seekPositionRef.current))
    preparedSongRef.current = song.id
    sourceReadyRef.current = false
    pendingSeekRef.current = targetPosition
    shouldAutoPlayOnReadyRef.current = true
    setPlaybackError("")
    setPlaybackState("loading")
    const sourcePrepared = preparePlaybackSource(readyConfig, song)
    if (!sourcePrepared.prepared) {
      preparedSongRef.current = null
      shouldAutoPlayOnReadyRef.current = false
      return
    }
    if (!sourcePrepared.usedCache) {
      void cacheSongInBackground(readyConfig, song)
    }
  }

  function replaceQueue(nextSongs: NavidromeSong[], label: string, startIndex?: number): void {
    setSongs(nextSongs)
    songsRef.current = nextSongs
    queueLabelRef.current = label
    setQueueLabel(label)
    shuffleHistoryRef.current = []
    if (typeof startIndex === "number") {
      if (nextSongs.length === 0) {
        currentIndexRef.current = -1
        preparedSongRef.current = null
        sourceReadyRef.current = false
        shouldAutoPlayOnReadyRef.current = false
        player.stop()
        setCurrentIndex(-1)
        setPlaybackState("idle")
        return
      }
      const safeIndex = Math.min(Math.max(startIndex, 0), nextSongs.length - 1)
      playSong(safeIndex, false)
    }
  }

  function queueSingleSong(song: NavidromeSong, mode: "next" | "tail"): void {
    const currentQueue = songsRef.current
    const current = currentIndexRef.current

    if (currentQueue.length === 0 || current < 0 || current >= currentQueue.length) {
      replaceQueue([song], "当前队列", 0)
      return
    }

    const next = currentQueue.slice()
    if (mode === "next") next.splice(current + 1, 0, song)
    else next.push(song)
    songsRef.current = next
    setSongs(next)
    queueLabelRef.current = "当前队列"
    setQueueLabel("当前队列")
    shuffleHistoryRef.current = []
    const active = next[current]
    if (active) persistPlaybackSnapshot(configRef.current, active, seekPositionRef.current, player.duration || active.duration)
  }

  async function toggleSongFavorite(song: NavidromeSong): Promise<void> {
    const ready = sanitizeConfig(configRef.current)
    if (!isConfigReady(ready)) return
    if (favoritePendingSongId !== null) return
    const previousSongs = likedSongsCatalog.slice()

    const next = new Set(likedSongIds)
    const liked = next.has(song.id)
    if (liked) next.delete(song.id)
    else next.add(song.id)
    setLikedSongIds(next)

    const optimistic = liked
      ? likedSongsCatalog.filter((row) => row.id !== song.id)
      : [song, ...likedSongsCatalog]
    setLikedSongsCatalog(optimistic)
    saveLikedSongsSnapshot({ scope: allSongsCacheScope(ready), updatedAt: Date.now(), songs: optimistic })

    setFavoritePendingSongId(song.id)
    try {
      await requestSubsonic(ready, liked ? "unstar" : "star", { id: song.id })
    } catch {
      setLikedSongIds(new Set(previousSongs.map((row) => row.id)))
      setLikedSongsCatalog(previousSongs)
      saveLikedSongsSnapshot({ scope: allSongsCacheScope(ready), updatedAt: Date.now(), songs: previousSongs })
    } finally {
      setFavoritePendingSongId((prev) => (prev === song.id ? null : prev))
    }
  }

  function toggleCurrentSongFavorite(): void {
    const song = currentIndex >= 0 ? songs[currentIndex] ?? null : null
    if (!song) return
    void toggleSongFavorite(song)
  }

  async function fetchLyricsForSong(song: NavidromeSong): Promise<void> {
    const requestId = lyricsRequestIdRef.current + 1
    lyricsRequestIdRef.current = requestId

    setLyricsLoading(true)
    try {
      if (lyricsRequestIdRef.current !== requestId) return

      const serverLyrics = await fetchServerLyrics(song)
      if (lyricsRequestIdRef.current !== requestId) return
      if (serverLyrics) {
        setLyricsText(serverLyrics)
        return
      }

      const lyricsApiUrl = configRef.current.lyricsApiUrl.trim()
      if (!lyricsApiUrl) {
        setLyricsText("")
        return
      }

      const response = await fetch(buildLyricsRequestUrl(lyricsApiUrl, song), {
        timeout: 15,
        allowInsecureRequest: true,
        debugLabel: "NavidromeLyrics"
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = await response.text()
      const parsed = parseLyricsResponseText(text)
      if (lyricsRequestIdRef.current !== requestId) return
      if (!parsed) {
        setLyricsText("")
      } else {
        setLyricsText(parsed)
      }
    } catch {
      if (lyricsRequestIdRef.current !== requestId) return
      setLyricsText("")
    } finally {
      if (lyricsRequestIdRef.current === requestId) {
        setLyricsLoading(false)
      }
    }
  }

  useEffect(() => {
    const song = currentIndex >= 0 ? songs[currentIndex] ?? null : null
    if (!song) {
      setLyricsLoading(false)
      return
    }
    void fetchLyricsForSong(song)
  }, [currentIndex, songs, config.lyricsApiUrl])

  useEffect(() => {
    player.onReadyToPlay = () => {
      if (closingRef.current) return
      const current = songsRef.current[currentIndexRef.current]
      if (!current || preparedSongRef.current !== current.id) return
      sourceReadyRef.current = true
      if (pendingSeekRef.current !== null) {
        player.currentTime = Math.min(pendingSeekRef.current, player.duration || current.duration || pendingSeekRef.current)
        pendingSeekRef.current = null
        lastManualSeekAtRef.current = Date.now()
      }
      setDurationSec(player.duration > 0 ? player.duration : current.duration)
      if (!shouldAutoPlayOnReadyRef.current) {
        setPlaybackState("paused")
        return
      }
      shouldAutoPlayOnReadyRef.current = false
      const ok = player.play()
      if (!ok) {
        setPlaybackState("error")
        return
      }
      setPlaybackState("playing")
      persistPlaybackSnapshot(configRef.current, current, seekPositionRef.current, player.duration || current.duration)
      lastSnapshotSavedAtRef.current = Date.now()
    }

    player.onTimeControlStatusChanged = (status) => {
      if (closingRef.current || !preparedSongRef.current) return
      if (status === TimeControlStatus.playing) {
        setPlaybackState("playing")
      } else if (status === TimeControlStatus.waitingToPlayAtSpecifiedRate) {
        setPlaybackState("loading")
      } else {
        setPlaybackState("paused")
      }
    }

    player.onEnded = () => {
      if (!closingRef.current && preparedSongRef.current) playNext(true)
    }

    player.onError = (message) => {
      if (closingRef.current || !preparedSongRef.current) return
      const current = currentIndexRef.current >= 0 ? songsRef.current[currentIndexRef.current] ?? null : null
      if (current && playbackUsingCacheRef.current && !playbackCacheFallbackTriedRef.current) {
        playbackCacheFallbackTriedRef.current = true
        removeCachedSongEntry(configRef.current, current.id)
        const remoteSource = buildSubsonicUrl(configRef.current, "stream", { id: current.id })
        sourceReadyRef.current = false
        pendingSeekRef.current = seekPositionRef.current
        const fallbackPrepared = player.setSource(remoteSource)
        if (fallbackPrepared) {
          shouldAutoPlayOnReadyRef.current = true
          playbackUsingCacheRef.current = false
          setPlaybackState("loading")
          return
        }
      }
      shouldAutoPlayOnReadyRef.current = false
      preparedSongRef.current = null
      sourceReadyRef.current = false
      setPlaybackState("error")
      setPlaybackError("音频加载失败。请同步曲库后重新选择歌曲。")
      setConnectionState("error")
      setConnectionMessage(`播放失败：${message}`)
    }

    return () => {
      const alreadyClosing = closingRef.current
      closingRef.current = true
      shouldAutoPlayOnReadyRef.current = false
      shouldResumeAfterInterruptionRef.current = false
      const song = songsRef.current[currentIndexRef.current]
      try {
        if (!alreadyClosing && song && sourceReadyRef.current) persistPlaybackSnapshot(configRef.current, song, seekPositionRef.current, player.duration || song.duration)
      } catch {}
      try { player.onReadyToPlay = undefined; player.onTimeControlStatusChanged = undefined; player.onEnded = undefined; player.onError = undefined } catch {}
      try { player.stop() } catch {}
      try { player.dispose() } catch {}
      try { MediaPlayer.commandHandler = null; MediaPlayer.setAvailableCommands([]); MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped; MediaPlayer.nowPlayingInfo = null } catch {}
    }
  }, [player])

  useEffect(() => {
    let stopped = false
    let timerId = 0
    const PROGRESS_TICK_MS = minimized ? 1000 : 350

    const tick = () => {
      if (stopped) return
      const isUserInteractingSeek = isSeeking || Date.now() - lastManualSeekAtRef.current < 900
      if (!isUserInteractingSeek && sourceReadyRef.current && currentIndexRef.current >= 0 && player.timeControlStatus === TimeControlStatus.playing) {
        const current = player.currentTime
        if (Number.isFinite(current)) {
          const safeCurrent = Math.max(0, current)
          setPositionSec(safeCurrent)
          seekPositionRef.current = safeCurrent

          const currentSong = songsRef.current[currentIndexRef.current]
          if (currentSong && Date.now() - lastSnapshotSavedAtRef.current > 15000) {
            persistPlaybackSnapshot(
              configRef.current,
              currentSong,
              safeCurrent,
              player.duration > 0 ? player.duration : currentSong.duration
            )
            lastSnapshotSavedAtRef.current = Date.now()
          }
        }
      }
      timerId = setTimeout(tick, PROGRESS_TICK_MS)
    }

    timerId = setTimeout(tick, PROGRESS_TICK_MS)
    return () => {
      stopped = true
      clearTimeout(timerId)
    }
  }, [player, isSeeking, minimized])

  useEffect(() => {
    const ready = sanitizeConfig(config)
    if (!ready.serverUrl || !ready.username) return
    void restoreAudioDownloads(ready)
    if (!isConfigReady(ready)) {
      tryRestorePlaybackFromSnapshot([], ready)
      setConnectionState("error")
      setConnectionMessage("密码未读取，请检查登录设置；本地收藏仍可播放")
      return
    }
    void loadAllSongsFromServer(ready)
    void loadPlaylistsFromServer(ready)
  }, [config.serverUrl, config.username, config.password])

  function applyConfig(nextConfig: NavidromeConfig): void {
    const normalized = sanitizeConfig(nextConfig)
    if (!isConfigReady(normalized)) {
      setConnectionState("error")
      setConnectionMessage("配置不完整，未覆盖原有登录信息")
      return
    }
    setConfig(normalized)
    configRef.current = normalized
    saveConfig(normalized)
  }

  function openSettings(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
          showBack={false}
        >
          <NavidromeSettingsPage
            config={config}
            connectionState={connectionState}
            connectionMessage={connectionMessage}
            loadingSongs={loadingSongs}
            onSave={applyConfig}
            onTestConnection={testConnection}
            onSyncSongs={loadAllSongsFromServer}
            onReadAudioCacheStats={readAudioCacheStats}
            onClearAudioCache={clearAudioCache}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openPlaylist(playlist: NavidromePlaylist): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <PlaylistSongsPage
            playlist={playlist}
            config={configRef.current}
            onQueueSingleSong={async (song, mode) => {
              queueSingleSong(song, mode)
            }}
            onPlayPlaylistQueue={async (nextPlaylist, tracks, startIndex) => {
              replaceQueue(tracks, `歌单：${nextPlaylist.name}`, startIndex)
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openSongSearch(): void {
    const keyword = songSearchQuery.trim()
    if (!keyword) return
    const query = keyword.toLowerCase()
    const filtered = allSongsLibrary.filter((song) => {
      return (
        song.title.toLowerCase().includes(query) ||
        song.artist.toLowerCase().includes(query) ||
        song.album.toLowerCase().includes(query)
      )
    })

    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <SongSearchPage
            config={configRef.current}
            keyword={keyword}
            songs={filtered}
            onPlaySong={(matchedSongs, startIndex) => {
              replaceQueue(matchedSongs, `搜索：${keyword}`, startIndex)
              setUiTab("player")
            }}
            onQueueSingleSong={queueSingleSong}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openAllSongsCatalog(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <AllSongsCatalogPage
            syncStatus={librarySyncStatus}
            config={configRef.current}
            initialSongs={allSongsLibrary}
            currentSongId={currentIndex >= 0 ? songs[currentIndex]?.id ?? null : null}
            onSyncSongs={loadAllSongsFromServer}
            getLatestSongs={() => librarySongsRef.current}
            onQueueSingleSong={async (song, mode) => {
              queueSingleSong(song, mode)
            }}
            onPlaySong={async (librarySongs, startIndex) => {
              replaceQueue(librarySongs, "全部歌曲", startIndex)
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openLikedSongsCatalog(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <LikedSongsCatalogPage
            config={configRef.current}
            initialSongs={likedSongsCatalog}
            currentSongId={currentIndex >= 0 ? songs[currentIndex]?.id ?? null : null}
            onRefreshFavorites={async () => {
              if (!isConfigReady(configRef.current)) return
              const data = await requestSubsonic(configRef.current, "getStarred2")
              const list = normalizeSongs(data.starred2?.song ?? data.starred?.song)
              setLikedSongIds(new Set(list.map((row) => row.id)))
              setLikedSongsCatalog(list)
              saveLikedSongsSnapshot({ scope: allSongsCacheScope(configRef.current), updatedAt: Date.now(), songs: list })
            }}
            getLatestSongs={() => likedSongsCatalog}
            onQueueSingleSong={async (song, mode) => {
              queueSingleSong(song, mode)
            }}
            onPlaySong={async (nextSongs, startIndex) => {
              replaceQueue(nextSongs, "我喜欢的", startIndex)
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openPlaylistsCatalog(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <PlaylistsCatalogPage
            config={configRef.current}
            initialPlaylists={playlists}
            onSyncPlaylists={async () => {
              await loadPlaylistsFromServer()
            }}
            getLatestPlaylists={() => playlists}
            onQueueSingleSong={async (song, mode) => {
              queueSingleSong(song, mode)
            }}
            onPlayPlaylistQueue={async (playlist, tracks, startIndex) => {
              replaceQueue(tracks, `歌单：${playlist.name}`, startIndex)
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openArtistSongs(artistName: string, artistSongs: NavidromeSong[]): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <ArtistSongsPage
            config={configRef.current}
            artistName={artistName}
            songs={artistSongs}
            onQueueSingleSong={async (song, mode) => {
              queueSingleSong(song, mode)
            }}
            onPlayArtistQueue={async (name, tracks, startIndex) => {
              replaceQueue(tracks, `歌手：${name}`, startIndex)
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openArtistCatalog(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <ArtistCatalogPage
            initialSongs={allSongsLibrary}
            onSyncSongs={loadAllSongsFromServer}
            getLatestSongs={() => librarySongsRef.current}
            onOpenArtist={openArtistSongs}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  const playbackCommandRef = useRef<(command: string) => void>(() => {})
  playbackCommandRef.current = command => {
    if (command === "previous") playPrevious()
    else if (command === "next") playNext()
    else if (command === "toggle") {
      if (playbackState === "playing" || playbackState === "loading") pausePlayback()
      else resumePlayback()
    } else throw new Error("不支持的播放命令")
  }
  useEffect(() => {
    if (typeof ScriptSession === "undefined" || typeof ScriptSession.register !== "function") return
    let sessionId: string | undefined
    try {
      sessionId = ScriptSession.register(async message => {
        if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("无效命令")
        const command = (message as { command?: unknown }).command
        if (command !== "previous" && command !== "next" && command !== "toggle") throw new Error("不支持的播放命令")
        if (!songsRef.current.length) throw new Error("播放队列为空")
        playbackCommandRef.current(command)
        return { accepted: true }
      })
      Storage.set("navidrome_player_session_v1", sessionId, { shared: true })
    } catch {
      if (sessionId) {
        try { ScriptSession.unregister(sessionId) } catch {}
      }
      return
    }
    return () => {
      try { ScriptSession.unregister(sessionId!) } catch {}
      try {
        if (Storage.get<string>("navidrome_player_session_v1", { shared: true }) === sessionId) {
          Storage.remove("navidrome_player_session_v1", { shared: true })
        }
      } catch {}
    }
  }, [])

  function openDownloads(): void {
    const initialScope = allSongsCacheScope(configRef.current)
    const ensureScope = () => {
      const current = configRef.current
      if (allSongsCacheScope(current) !== initialScope) throw new Error("账号已切换")
      return current
    }
    const songName = (id: string) =>
      songsRef.current.find(song => song.id === id)?.title ??
      allSongsLibrary.find(song => song.id === id)?.title ?? id
    presentFullScreen(
      <NavigationStack>
        <AudioDownloadsPage
          read={async () => {
            const ready = ensureScope()
            const stats = await readAudioCacheStats(ready)
            const pending = pendingAudioDownloads(ready)
            let tasks: URLSessionDownloadTask[] = []
            try { tasks = await BackgroundURLSession.getDownloadTasks() } catch {}
            ensureScope()
            const current = songsRef.current[currentIndexRef.current]
            const rows: DownloadRow[] = pending.map(row => {
              const task = tasks.find(item => item.id === row.taskId)
              const percent = task ? Math.round(task.progress.fractionCompleted * 100) : 0
              return { id: row.songId, title: songName(row.songId), detail: task ? `${row.pinned ? "离线收藏" : "缓存"} · ${percent}%` : "等待恢复", cached: false, pinned: row.pinned }
            })
            for (const row of audioCacheEntriesRef.current.values()) {
              if (!rows.some(item => item.id === row.songId)) {
                rows.push({ id: row.songId, title: row.song?.title ?? songName(row.songId), detail: `${row.pinned ? "离线收藏" : "普通缓存"} · ${(row.sizeBytes / 1048576).toFixed(1)} MB`, cached: true, pinned: row.pinned })
              }
            }
            return {
              rows, totalBytes: stats.totalBytes, pinnedBytes: Array.from(audioCacheEntriesRef.current.values()).filter(row => row.pinned).reduce((sum, row) => sum + row.sizeBytes, 0), busy: pending.length > 0 || audioCacheInFlightRef.current.size > 0,
              currentTitle: current?.title ?? "", canDownload: !!current && !audioCacheEntriesRef.current.get(current.id)?.pinned
            }
          }}
          download={async () => {
            const ready = ensureScope()
            const song = songsRef.current[currentIndexRef.current]
            if (!song) return
            await cacheSongInBackground(ready, song, true)
          }}
          play={id => {
            const ready = ensureScope()
            ensureAudioCacheLoaded(ready)
            const entry = audioCacheEntriesRef.current.get(id)
            const song = entry?.song ?? allSongsLibrary.find(song => song.id === id) ?? songsRef.current.find(song => song.id === id)
            if (!song || !resolveCachedSongPath(ready, id)) return
            replaceQueue([song], "离线播放", 0)
            setUiTab("player")
          }}
          remove={async id => {
            const ready = ensureScope()
            ensureAudioCacheLoaded(ready)
            if (playbackUsingCacheRef.current && songsRef.current[currentIndexRef.current]?.id === id) throw new Error("正在使用该缓存")
            const entry = audioCacheEntriesRef.current.get(id)
            if (!entry) return
            await FileManager.remove(entry.path)
            audioCacheEntriesRef.current.delete(id)
            saveAudioCacheEntries(ready, audioCacheEntriesRef.current)
          }}
        />
      </NavigationStack>
    )
  }

  function openQueueSheet(): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <QueueSheetPage
            config={configRef.current}
            queueLabel={queueLabel}
            songs={songs}
            currentIndex={currentIndex}
            onChange={(expected, expectedIndex, next, nextIndex) => {
              if (songsRef.current !== expected || currentIndexRef.current !== expectedIndex) return false
              songsRef.current = next
              currentIndexRef.current = nextIndex
              setSongs(next)
              setCurrentIndex(nextIndex)
              shuffleHistoryRef.current = []
              const song = next[nextIndex]
              if (song) persistPlaybackSnapshot(configRef.current, song, seekPositionRef.current, player.duration || song.duration)
              return true
            }}
            onSelectSong={(expected, index) => {
              if (songsRef.current !== expected) return
              playSong(index)
              setUiTab("player")
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }

  function openModuleSongsList(title: string, songsInModule: NavidromeSong[], queueLabelTitle: string): void {
    presentFullScreen(
      <NavigationStack>
        <PresentedPageWithNowPlayingBar
          currentCoverImage={currentCoverImage}
          currentSong={currentIndex >= 0 ? songs[currentIndex] ?? null : null}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onBackToPlayer={() => setUiTab("player")}
        >
          <ModuleSongsListPage
            config={configRef.current}
            title={title}
            songs={songsInModule}
            onPlaySong={(index) => {
              if (songsInModule.length === 0) return
              replaceQueue(songsInModule, queueLabelTitle, index)
              setUiTab("player")
            }}
          />
        </PresentedPageWithNowPlayingBar>
      </NavigationStack>
    )
  }



  useEffect(() => {
    MediaPlayer.setAvailableCommands([
      "play",
      "pause",
      "togglePausePlay",
      "nextTrack",
      "previousTrack",
      "changePlaybackPosition"
    ])

    MediaPlayer.commandHandler = ((command: MediaPlayerRemoteCommand, event: MediaPlayerRemoteCommandEvent) => {
      if (command === "play") {
        if (currentIndexRef.current < 0) {
          if (songsRef.current.length > 0) playSong(0)
          return
        }
        resumePlayback()
        return
      }

      if (command === "pause") {
        pausePlayback()
        return
      }

      if (command === "togglePausePlay") {
        if (player.timeControlStatus === TimeControlStatus.playing) {
          pausePlayback()
        } else if (currentIndexRef.current < 0) {
          if (songsRef.current.length > 0) playSong(0)
        } else {
          resumePlayback()
        }
        return
      }

      if (command === "nextTrack") {
        playNext()
        return
      }

      if (command === "previousTrack") {
        playPrevious()
        return
      }

      if (command === "changePlaybackPosition") {
        const position = Number((event as MediaPlayerChangePlaybackPositionCommandEvent).positionTime)
        if (!Number.isFinite(position)) return
        const safePosition = Math.max(0, position)
        player.currentTime = safePosition
        setPositionSec(safePosition)
        seekPositionRef.current = safePosition
      }
    }) as any

    return () => {
      MediaPlayer.commandHandler = null
      MediaPlayer.nowPlayingInfo = null
      MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped
    }
  }, [player])

  const timedLyricLines = useMemo(() => parseTimedLyrics(lyricsText), [lyricsText])
  const lyricLines = useMemo(
    () => lyricsText.split(/\r?\n/).map((line) => stripLyricTimeTags(line)).filter((line) => line.length > 0),
    [lyricsText]
  )

  const currentSong = currentIndex >= 0 ? songs[currentIndex] ?? null : null
  const isCurrentSongLiked = currentSong ? likedSongIds.has(currentSong.id) : false
  const isCurrentSongFavoriteSyncing = currentSong ? favoritePendingSongId === currentSong.id : false
  const sliderMax = Math.max(durationSec, 1)
  const sliderValue = Math.min(Math.max(positionSec, 0), sliderMax)
  const renderedLyricLines = lyricLines.slice(0, 140)

  useEffect(() => {
    if (closingRef.current || !currentSong || !sourceReadyRef.current ||
        preparedSongRef.current !== currentSong.id || playbackState === "error" || playbackState === "idle") {
      MediaPlayer.nowPlayingInfo = null
      MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped
      return
    }

    const safeDuration = Math.max(currentSong.duration, durationSec, 0)
    MediaPlayer.nowPlayingInfo = {
      title: currentSong.title,
      artist: currentSong.artist,
      albumTitle: currentSong.album,
      artwork: currentCoverImage ?? undefined,
      mediaType: MediaType.audio,
      playbackRate: playbackState === "playing" ? 1 : 0,
      elapsedPlaybackTime: Math.max(0, positionSec),
      playbackDuration: safeDuration
    }

    if (playbackState === "playing") {
      MediaPlayer.playbackState = MediaPlayerPlaybackState.playing
    } else if (playbackState === "paused") {
      MediaPlayer.playbackState = MediaPlayerPlaybackState.paused
    } else if (playbackState === "loading") {
      MediaPlayer.playbackState = MediaPlayerPlaybackState.paused
    } else {
      MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped
    }
  }, [currentSong, currentCoverImage, playbackState, positionSec, durationSec])

  const currentTimedLyricIndex = useMemo(() => {
    if (timedLyricLines.length === 0) return -1
    const currentTime = Math.max(0, positionSec)
    let low = 0
    let high = timedLyricLines.length - 1
    let answer = -1
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      if (timedLyricLines[mid].time <= currentTime) {
        answer = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return answer
  }, [timedLyricLines, positionSec])

  const playerSyncedLyricWindow = useMemo(() => {
    if (timedLyricLines.length === 0) return [] as Array<TimedLyricLine | null>
    const center = currentTimedLyricIndex >= 0 ? currentTimedLyricIndex : 0
    return [
      timedLyricLines[center - 1] ?? null,
      timedLyricLines[center] ?? null,
      timedLyricLines[center + 1] ?? null
    ]
  }, [timedLyricLines, currentTimedLyricIndex])

  const featuredPlaylists = playlists.slice(0, 30)

  const dailyMixQueue = useMemo(() => {
    if (allSongsLibrary.length === 0) return [] as NavidromeSong[]

    const dayKey = new Date().toISOString().slice(0, 10)
    let seed = 0
    const source = `${dayKey}:${config.serverUrl}:${config.username}`
    for (let i = 0; i < source.length; i += 1) {
      seed = (seed * 131 + source.charCodeAt(i)) >>> 0
    }
    const nextRandom = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }

    const list = allSongsLibrary.slice()
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(nextRandom() * (i + 1))
      const tmp = list[i]
      list[i] = list[j]
      list[j] = tmp
    }
    return list.slice(0, Math.min(12, list.length))
  }, [allSongsLibrary, config.serverUrl, config.username])

  const playbackHint =
    playbackState === "playing"
      ? "正在播放"
      : playbackState === "paused"
        ? "暂停中"
          : playbackState === "loading"
            ? "缓冲中"
            : playbackState === "error" ? "播放失败" : "待播放"
  const playbackModeIcon = playbackMode === "repeat_one" ? "repeat.1" : playbackMode === "shuffle" ? "shuffle" : "repeat"

  const pageBackground = "#121417" as const
  const activeTab = tabSelection.value

  const libraryActions = [
    { title: "全部歌曲", icon: "music.note.list", action: openAllSongsCatalog },
    { title: "我喜欢的", icon: "heart.fill", action: openLikedSongsCatalog },
    { title: "歌单", icon: "music.note.list", action: openPlaylistsCatalog },
    { title: "歌手", icon: "person.2.fill", action: openArtistCatalog },
    { title: "下载与缓存", icon: "arrow.down.circle", action: openDownloads }
  ]

  return (
    <NavigationStack>
      <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground}>
        <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground} ignoresSafeArea />
        <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground}>
          <VStack padding={{ horizontal: 16, top: 2, bottom: 4 }}>
            <ZStack frame={{ maxWidth: "infinity" }}>
              <Text font={{ name: "system-bold", size: 16 }} foregroundStyle="rgba(255,255,255,0.90)" lineLimit={1}>{activeTab === "player" ? "正在播放" : activeTab === "lyrics" ? "歌词" : "Navidrome"}</Text>
              <HStack alignment="center" spacing={2} frame={{ maxWidth: "infinity" }}>
                <CircleIconButton icon="xmark" action={() => {
                  if (closingRef.current) return
                  closingRef.current = true
                  try { pausePlayback() } catch {}
                  sourceReadyRef.current = false
                  preparedSongRef.current = null
                  shouldAutoPlayOnReadyRef.current = false
                  shouldResumeAfterInterruptionRef.current = false
                  try { player.stop() } catch {}
                  try { MediaPlayer.commandHandler = null } catch {}
                  try { MediaPlayer.setAvailableCommands([]) } catch {}
                  try { MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped } catch {}
                  try { MediaPlayer.nowPlayingInfo = null } catch {}
                  dismiss()
                }} size={44} iconSize={17} fill="clear" foregroundStyle="rgba(255,255,255,0.82)" />
                {Script.supportsMinimization() ? <CircleIconButton icon="minus" action={() => { void Script.minimize() }} size={44} iconSize={17} fill="clear" foregroundStyle="rgba(255,255,255,0.82)" /> : <Spacer frame={{ width: 44 }} />}
                <Spacer />
                <HStack spacing={2}>
                  {activeTab === "library" ? <CircleIconButton
                    icon={loadingSongs || loadingPlaylists ? "arrow.triangle.2.circlepath.circle.fill" : "arrow.clockwise"}
                    action={() => {
                      if (loadingSongs || loadingPlaylists) return
                      void loadAllSongsFromServer()
                      void loadPlaylistsFromServer()
                    }}
                    size={44} iconSize={19} fill="clear"
                    foregroundStyle="rgba(255,255,255,0.82)"
                  /> : <AirPlayRoutePicker tintColor="white" activeTintColor="#7DD3FC" accessibilityLabel="选择音频输出" frame={{ width: 44, height: 44 }} />}
                  <CircleIconButton icon="gearshape" action={openSettings} size={44} iconSize={19} fill="clear" foregroundStyle="rgba(255,255,255,0.82)" />
                </HStack>
              </HStack>
            </ZStack>
          </VStack>
          <TabView selection={tabSelection} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground} preferredColorScheme="dark">
            <Tab title="推荐" systemImage="house.fill" value="library">
              <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground}>
                <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }} background={pageBackground}>
                  <VStack spacing={16} padding={{ horizontal: 16, top: 14, bottom: 24 }}>
              <LibraryTabContent
                config={config}
                queueLabel={queueLabel}
                currentSong={currentSong}
                positionSec={positionSec}
                durationSec={durationSec}
                onContinuePlayback={() => {
                  if (playbackState === "playing") {
                    setUiTab("player")
                    return
                  }
                  resumePlayback()
                  setUiTab("player")
                }}
                libraryActions={libraryActions}
                latestSongsQueue={latestSongsQueue}
                onOpenLatestSongsList={() => openModuleSongsList("最新歌曲", latestSongsQueue, "最新歌曲")}
                onPlayLatestSong={(index) => {
                  if (latestSongsQueue.length === 0) return
                  replaceQueue(latestSongsQueue, "最新歌曲", index)
                  setUiTab("player")
                }}
                dailyMixQueue={dailyMixQueue}
                onOpenDailyMixList={() => openModuleSongsList("每日推荐", dailyMixQueue, "每日推荐")}
                onPlayDailyMixSong={(index) => {
                  if (dailyMixQueue.length === 0) return
                  replaceQueue(dailyMixQueue, "每日推荐", index)
                  setUiTab("player")
                }}
                recentSongsQueue={recentSongsQueue}
                onOpenRecentSongsList={() => openModuleSongsList("最近播放", recentSongsQueue, "最近播放")}
                onPlayRecentSong={(index) => {
                  if (recentSongsQueue.length === 0) return
                  replaceQueue(recentSongsQueue, "最近播放", index)
                  setUiTab("player")
                }}
                songSearchQuery={songSearchQuery}
                onSongSearchQueryChange={setSongSearchQuery}
                onOpenSongSearch={openSongSearch}
                loadingPlaylists={loadingPlaylists}
                onSyncPlaylists={() => {
                  void loadPlaylistsFromServer()
                }}
                featuredPlaylists={featuredPlaylists}
                onOpenPlaylist={openPlaylist}
              />
                  </VStack>
                </ScrollView>
        {currentSong ? <VStack padding={{ horizontal: 16, top: 6, bottom: 8 }}>
        <NowPlayingBar
          isLibraryTab={true}
          currentCoverImage={currentCoverImage}
          currentSong={currentSong}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onOpenPlayerTab={() => setUiTab("player")}
        />
        </VStack> : null}
              </VStack>
            </Tab>
            <Tab title="播放" systemImage="play.circle.fill" value="player">
              <GeometryReader>
                {proxy => {
                  // Reserve controls, title, preview and spacing before sizing the artwork.
                  const showOutput = !!audioOutputName && !/^(扬声器|揚聲器|speaker|iphone)$/i.test(audioOutputName.trim())
                  const statusHeight = (playbackState === "error" ? 76 : 0) + (showOutput ? 28 : 0)
                  const contentHeight = Math.max(320, proxy.size.height - statusHeight - 24)
                  const coverSize = Math.max(96, Math.min(384, proxy.size.width - 56, contentHeight - 324))
                  return (
              <ScrollView scrollIndicator="hidden" background={pageBackground}>
                <VStack spacing={10} padding={{ horizontal: 28, top: 12, bottom: 12 }}>
            {playbackState === "error" ? (
              <VStack spacing={8} alignment="center" frame={{ maxWidth: "infinity" }}>
                <Text font={13} foregroundStyle="rgba(255,255,255,0.85)" multilineTextAlignment="center">{playbackError || "播放失败，请检查连接或重新选择歌曲。"}</Text>
                <ActionButton title={loadingSongs ? "正在同步曲库" : "同步曲库"} icon="arrow.clockwise" disabled={loadingSongs} action={() => { void loadAllSongsFromServer() }} />
              </VStack>
            ) : null}

              <PlayerTabContent
                coverSize={coverSize}
                contentHeight={contentHeight}
                onOpenLyrics={() => setUiTab("lyrics")}
                currentCoverImage={currentCoverImage}
                currentSong={currentSong}
                lyricsLoading={lyricsLoading}
                timedLyricLines={timedLyricLines}
                playerSyncedLyricWindow={playerSyncedLyricWindow}
                currentTimedLyricIndex={currentTimedLyricIndex}
                lyricLines={lyricLines}
                isCurrentSongLiked={isCurrentSongLiked}
                isCurrentSongFavoriteSyncing={isCurrentSongFavoriteSyncing}
                onToggleCurrentSongFavorite={toggleCurrentSongFavorite}
                sliderMax={sliderMax}
                sliderValue={sliderValue}
                positionSec={positionSec}
                durationSec={durationSec}
                onPositionChanged={(value) => {
                  lastManualSeekAtRef.current = Date.now()
                  setPositionSec(value)
                  seekPositionRef.current = value
                  player.currentTime = value
                }}
                onEditingChanged={(editing) => {
                  lastManualSeekAtRef.current = Date.now()
                  setIsSeeking(editing)
                  player.currentTime = seekPositionRef.current
                }}
                playbackModeIcon={playbackModeIcon}
                onTogglePlaybackMode={cyclePlaybackMode}
                onPrevious={playPrevious}
                onTogglePlayPause={() => {
                  if (playbackState === "playing") pausePlayback()
                  else resumePlayback()
                }}
                onNext={playNext}
                onOpenQueue={openQueueSheet}
                isPlaying={playbackState === "playing"}
              />
            {showOutput ? (
              <Text font={12} foregroundStyle="rgba(255,255,255,0.65)" lineLimit={1}>{audioOutputName}</Text>
            ) : null}
                </VStack>
              </ScrollView>
                  )
                }}
              </GeometryReader>
            </Tab>
            <Tab title="歌词" systemImage="quote.bubble" value="lyrics">
              <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={pageBackground}>
              <LyricsTabContent
                currentSong={currentSong}
                lyricsLoading={lyricsLoading}
                timedLyricLines={timedLyricLines}
                currentTimedLyricIndex={currentTimedLyricIndex}
                renderedLyricLines={renderedLyricLines}
                totalLyricLines={lyricLines.length}
                onSeek={seconds => {
                  const target = Math.max(0, Math.min(seconds, durationSec || seconds))
                  lastManualSeekAtRef.current = Date.now()
                  seekPositionRef.current = target
                  setPositionSec(target)
                  if (sourceReadyRef.current) player.currentTime = target
                  else pendingSeekRef.current = target
                  if (currentSong) persistPlaybackSnapshot(configRef.current, currentSong, target, durationSec)
                }}
              />
        {currentSong ? <VStack padding={{ horizontal: 16, top: 6, bottom: 8 }}>
        <NowPlayingBar
          isLibraryTab={false}
          currentCoverImage={currentCoverImage}
          currentSong={currentSong}
          playbackHint={playbackHint}
          isPlaying={playbackState === "playing"}
          onTogglePlayPause={() => {
            if (playbackState === "playing") pausePlayback()
            else resumePlayback()
          }}
          onOpenPlayerTab={() => setUiTab("player")}
        />
        </VStack> : null}
              </VStack>
            </Tab>
          </TabView>
        </VStack>
      </ZStack>
    </NavigationStack>
  )
}

export { NavidromePlayerPage }
