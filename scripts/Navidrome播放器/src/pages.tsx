import {
  Button,
  Circle,
  RoundedRectangle,
  HStack,
  GeometryReader,
  LazyVGrid,
  ScrollView,
  Image,
  List,
  ForEach,
  useObservable,
  Navigation,
  NavigationLink,
  ProgressView,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  SecureField,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useRef,
  useState
} from "scripting"
import { ActionButton } from "./action_button"

import {
  SongSquareCover,
  buildArtistCatalog,
  connectionColor,
  formatDuration,
  getErrorMessage,
  isConfigReady,
  isRecord,
  normalizeAlbums,
  normalizeFolders,
  normalizeMusicDirectoryChildren,
  normalizeSongs,
  requestSubsonic,
  sanitizeConfig
} from "./core"

import type {
  ConnectionFeedback,
  ConnectionState,
  NavidromeAlbum,
  NavidromeConfig,
  NavidromeFolder,
  NavidromePlaylist,
  NavidromeSong
} from "./core"

function CatalogSummary({ title, detail, action, actionTitle = "同步", busy = false }: {
  title: string; detail?: string; action?: () => void; actionTitle?: string; busy?: boolean
}) {
  return <HStack alignment="center" spacing={12} frame={{ maxWidth: "infinity", alignment: "leading" }} padding={{ vertical: 8 }}>
    <VStack spacing={4} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font={{ name: "system-bold", size: 20 }} lineLimit={2}>{title}</Text>
      {detail ? <Text font={13} foregroundStyle="secondaryLabel" lineLimit={3}>{detail}</Text> : null}
    </VStack>
    {action ? <ActionButton title={busy ? "处理中" : actionTitle} icon="arrow.clockwise" compact disabled={busy} action={action} /> : null}
  </HStack>
}

function CatalogSearchField({ value, onChange, prompt }: { value: string; onChange: (value: string) => void; prompt: string }) {
  return <HStack spacing={10} alignment="center" frame={{ maxWidth: "infinity" }} padding={{ vertical: 4 }}>
    <Image systemName="magnifyingglass" font={16} foregroundStyle="secondaryLabel" />
    <TextField title="" prompt={prompt} value={value} onChanged={onChange} textFieldStyle="plain" frame={{ maxWidth: "infinity" }} />
  </HStack>
}

function CatalogSongRow({ song, config, subtitle, active = false, onPlay, onMore, index = 0 }: {
  song: NavidromeSong; config?: NavidromeConfig; subtitle?: string; active?: boolean; index?: number;
  onPlay: () => void; onMore: () => void
}) {
  return <HStack spacing={8} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}
    listRowInsets={{ top: 6, bottom: 6, leading: 16, trailing: 12 }}>
    <Button action={onPlay} buttonStyle="plain" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={12} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {config ? <SongSquareCover song={song} config={config} size={44}
          deferMs={index < 20 ? 0 : Math.min(1200, (index - 20) * 15)} /> :
          <ZStack frame={{ width: 44, height: 44 }}>
            <RoundedRectangle cornerRadius={9} style="continuous" fill="#25292E" />
            <Image systemName="music.note" font={18} foregroundStyle="secondaryLabel" />
          </ZStack>}
        <VStack spacing={4} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={16} foregroundStyle={active ? "#FA5268" : "label"} lineLimit={1}>{song.title}</Text>
          <Text font={13} foregroundStyle="secondaryLabel" lineLimit={1}>{subtitle ?? `${song.artist} · ${song.album}`}</Text>
        </VStack>
        {active ? <Image systemName="speaker.wave.2.fill" font={14} foregroundStyle="#FA5268" /> :
          <Text font="caption2" foregroundStyle="secondaryLabel">{formatDuration(song.duration)}</Text>}
      </HStack>
    </Button>
    <Button action={onMore} buttonStyle="plain">
      <Image systemName="ellipsis" font={18} foregroundStyle="secondaryLabel" frame={{ width: 44, height: 44 }} />
    </Button>
  </HStack>
}

function CollectionHeader({ title, detail, cover, config, loading, onRefresh, onPlay, empty }: {
  title: string; detail: string; cover: Pick<NavidromeSong, "coverArt">; config: NavidromeConfig
  loading: boolean; onRefresh: () => void; onPlay: () => void; empty: boolean
}) {
  return <VStack spacing={14} frame={{ maxWidth: "infinity" }} padding={{ vertical: 12 }}>
    <SongSquareCover song={cover} config={config} size={160} />
    <Text font={{ name: "system-bold", size: 23 }} multilineTextAlignment="center" lineLimit={2}>{title}</Text>
    <Text font={13} foregroundStyle="secondaryLabel" multilineTextAlignment="center" lineLimit={3}>{detail}</Text>
    <HStack spacing={10}>
      <ActionButton title="播放" icon="play.fill" variant="primary" expand disabled={loading || empty} action={onPlay} />
      <ActionButton title={loading ? "加载中" : "刷新"} icon="arrow.clockwise" expand disabled={loading} action={onRefresh} />
    </HStack>
  </VStack>
}

type QueueActionMode = "replace" | "next" | "tail"

async function presentSongQueueActions(options: {
  song: NavidromeSong
  onSelect: (mode: QueueActionMode) => void
}): Promise<void> {
  const { song, onSelect } = options
  const selected = await Dialog.actionSheet({
    title: song.title,
    message: `${song.artist} - ${song.album}`,
    actions: [
      { label: "立即播放" },
      { label: "下一首播放" },
      { label: "加入队列末尾" }
    ]
  })

  if (selected === 0) onSelect("replace")
  else if (selected === 1) onSelect("next")
  else if (selected === 2) onSelect("tail")
}

function PlaylistSongsPage({
  playlist,
  config,
  onPlayPlaylistQueue,
  onQueueSingleSong,
  onGoToPlayer
}: {
  playlist: NavidromePlaylist
  config: NavidromeConfig
  onPlayPlaylistQueue: (playlist: NavidromePlaylist, tracks: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
  onGoToPlayer?: () => void
}) {
  const [tracks, setTracks] = useState<NavidromeSong[]>([])
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("点击刷新加载歌单歌曲")

  async function loadPlaylistTracks(): Promise<void> {
    if (!isConfigReady(config)) {
      setMessage("请先在上一页配置账号")
      return
    }

    setLoading(true)
    setMessage("正在加载歌单歌曲...")
    try {
      const data = await requestSubsonic(config, "getPlaylist", {
        id: playlist.id
      })
      const songs = normalizeSongs(data.playlist?.entry)
      setTracks(songs)
      setMessage(songs.length > 0 ? `共 ${songs.length} 首` : "该歌单暂无歌曲")
    } catch (error) {
      setMessage(`加载失败：${getErrorMessage(error)}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadPlaylistTracks()
  }, [playlist.id, config.serverUrl, config.username, config.password])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16}
      navigationTitle={playlist.name}
      navigationBarTitleDisplayMode="inline"
      toolbar={onGoToPlayer ? { topBarTrailing: <Button title="播放页" buttonStyle="plain" action={onGoToPlayer} /> } : undefined}
    >
      <Section>
        <CollectionHeader title={playlist.name} detail={message} cover={playlist} config={config}
          loading={loading} empty={!tracks.length} onRefresh={() => { void loadPlaylistTracks() }}
          onPlay={() => { void onPlayPlaylistQueue(playlist, tracks, 0) }} />
      </Section>

      <Section title="歌曲">
        {loading ? (
          <Text foregroundStyle="secondaryLabel">正在加载...</Text>
        ) : tracks.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">暂无歌曲</Text>
        ) : (
          tracks.map((track, index) => (
            <CatalogSongRow key={`${playlist.id}-${track.id}-${index}`} song={track} config={config} index={index} subtitle={`${track.artist} · ${track.album}`}
              onPlay={() => { void onPlayPlaylistQueue(playlist, tracks, index) }}
              onMore={() => { void presentSongQueueActions({
                song: track,
                onSelect: mode => {
                  if (mode === "replace") void onPlayPlaylistQueue(playlist, tracks, index)
                  else void onQueueSingleSong(track, mode)
                }
              }) }} />
          ))
        )}
      </Section>
    </List>
  )
}

function PlaylistsCatalogPage({
  config,
  initialPlaylists,
  onSyncPlaylists,
  onPlayPlaylistQueue,
  onQueueSingleSong,
  onGoToPlayer
}: {
  config: NavidromeConfig
  initialPlaylists: NavidromePlaylist[]
  onSyncPlaylists: () => Promise<NavidromePlaylist[] | undefined>
  onPlayPlaylistQueue: (playlist: NavidromePlaylist, tracks: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
  onGoToPlayer: () => void
}) {
  const [playlists, setPlaylists] = useState<NavidromePlaylist[]>(() => initialPlaylists)
  const [query, setQuery] = useState("")
  const [syncing, setSyncing] = useState(false)

  const displayPlaylists = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return playlists
    return playlists.filter((playlist) =>
      `${playlist.name}`.toLowerCase().includes(normalized)
    )
  }, [playlists, query])

  async function syncPlaylists(): Promise<void> {
    if (syncing) return
    setSyncing(true)
    try {
      const latest = await onSyncPlaylists()
      if (latest) setPlaylists(latest)
    } finally {
      setSyncing(false)
    }
  }

  useEffect(() => {
    if (initialPlaylists.length > 0) return
    void syncPlaylists()
  }, [])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="歌单" navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title={`${playlists.length} 个歌单`} actionTitle="同步" busy={syncing} action={() => { void syncPlaylists() }} />
      </Section>

      <Section>
        <CatalogSearchField value={query} onChange={setQuery} prompt="搜索歌单（歌单名）" />
      </Section>

      <Section title={`歌单列表（${displayPlaylists.length}）`}>
        {displayPlaylists.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {playlists.length === 0 ? "暂无歌单，请先同步歌单" : "没有匹配的歌单"}
          </Text>
        ) : (
          displayPlaylists.map((playlist) => (
            <NavigationLink
              key={`playlist-catalog-${playlist.id}`}
              destination={
                <PlaylistSongsPage
                  playlist={playlist}
                  config={config}
                  onPlayPlaylistQueue={onPlayPlaylistQueue}
                  onQueueSingleSong={onQueueSingleSong}
                  onGoToPlayer={onGoToPlayer}
                />
              }
            >
              <HStack alignment="center" spacing={10}>
                <SongSquareCover song={playlist} config={config} size={52} />
                <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity" }}>
                  <Text lineLimit={1}>{playlist.name}</Text>
                  <Text lineLimit={1} font="caption" foregroundStyle="secondaryLabel">
                    {playlist.songCount > 0 ? `${playlist.songCount} 首` : "0 首"}
                  </Text>
                </VStack>

              </HStack>
            </NavigationLink>
          ))
        )}
      </Section>
    </List>
  )
}

function MusicDirectoryPage({
  config,
  directoryId,
  fallbackTitle,
  onPlayDirectoryQueue,
  onQueueSingleSong
}: {
  config: NavidromeConfig
  directoryId: string
  fallbackTitle: string
  onPlayDirectoryQueue: (directoryName: string, songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
}) {
  const [title, setTitle] = useState(fallbackTitle)
  const [folders, setFolders] = useState<NavidromeFolder[]>([])
  const [songs, setSongs] = useState<NavidromeSong[]>([])
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("正在加载目录...")

  async function loadDirectory(): Promise<void> {
    if (!isConfigReady(config)) {
      setMessage("请先配置服务器信息")
      return
    }

    setLoading(true)
    setMessage("正在加载目录...")
    try {
      const data = await requestSubsonic(config, "getMusicDirectory", {
        id: directoryId
      })
      const directory = isRecord(data.directory) ? data.directory : {}
      const directoryName = String(directory.name ?? directory.title ?? fallbackTitle ?? "文件夹")
      const parsed = normalizeMusicDirectoryChildren(directory.child)
      setTitle(directoryName)
      setFolders(parsed.folders)
      setSongs(parsed.songs)
      setMessage(`共 ${parsed.folders.length} 个子文件夹，${parsed.songs.length} 首歌曲`)
    } catch (error) {
      setMessage(`加载失败：${getErrorMessage(error)}`)
      setFolders([])
      setSongs([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadDirectory()
  }, [directoryId, config.serverUrl, config.username, config.password])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle={title} navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title={title} detail={message} actionTitle="刷新" busy={loading} action={() => { void loadDirectory() }} />
      </Section>

      <Section title="子文件夹">
        {folders.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {loading ? "正在加载..." : "无子文件夹"}
          </Text>
        ) : (
          folders.map((folder) => (
            <NavigationLink
              key={`folder-${directoryId}-${folder.id}`}
              destination={
                <MusicDirectoryPage
                  config={config}
                  directoryId={folder.id}
                  fallbackTitle={folder.name}
                  onPlayDirectoryQueue={onPlayDirectoryQueue}
                  onQueueSingleSong={onQueueSingleSong}
                />
              }
            >
              <HStack alignment="center" spacing={10}>
                <Image systemName="folder.fill" font={14} foregroundStyle="systemBlue" />
                <Text lineLimit={1}>{folder.name}</Text>
                <Spacer />

              </HStack>
            </NavigationLink>
          ))
        )}
      </Section>

      <Section title="歌曲">
        {songs.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {loading ? "正在加载..." : "该目录暂无歌曲"}
          </Text>
        ) : (
          songs.map((song, index) => (
            <CatalogSongRow key={`folder-song-${directoryId}-${song.id}-${index}`} song={song} config={config} index={index}
              onPlay={() => { void onPlayDirectoryQueue(title, songs, index) }}
              onMore={() => { void presentSongQueueActions({
                song: song,
                onSelect: mode => {
                  if (mode === "replace") void onPlayDirectoryQueue(title, songs, index)
                  else void onQueueSingleSong(song, mode)
                }
              }) }} />
          ))
        )}
      </Section>
    </List>
  )
}

function MusicFoldersPage({
  config,
  onPlayDirectoryQueue,
  onQueueSingleSong
}: {
  config: NavidromeConfig
  onPlayDirectoryQueue: (directoryName: string, songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
}) {
  const [folders, setFolders] = useState<NavidromeFolder[]>([])
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("正在加载文件夹...")

  async function loadRootFolders(): Promise<void> {
    if (!isConfigReady(config)) {
      setMessage("请先配置服务器信息")
      return
    }

    setLoading(true)
    setMessage("正在加载文件夹...")
    try {
      const data = await requestSubsonic(config, "getMusicFolders")
      const roots = normalizeFolders(data.musicFolders?.musicFolder)
      setFolders(roots)
      setMessage(roots.length > 0 ? `共 ${roots.length} 个根目录` : "服务器没有返回目录")
    } catch (error) {
      setFolders([])
      setMessage(`加载失败：${getErrorMessage(error)}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadRootFolders()
  }, [config.serverUrl, config.username, config.password])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="文件夹" navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title="文件夹" detail={message} actionTitle="刷新" busy={loading} action={() => { void loadRootFolders() }} />
      </Section>

      <Section title="根目录">
        {folders.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {loading ? "正在加载..." : "暂无根目录"}
          </Text>
        ) : (
          folders.map((folder) => (
            <NavigationLink
              key={`root-folder-${folder.id}`}
              destination={
                <MusicDirectoryPage
                  config={config}
                  directoryId={folder.id}
                  fallbackTitle={folder.name}
                  onPlayDirectoryQueue={onPlayDirectoryQueue}
                  onQueueSingleSong={onQueueSingleSong}
                />
              }
            >
              <HStack alignment="center" spacing={10}>
                <Image systemName="externaldrive.fill" font={14} foregroundStyle="systemBlue" />
                <Text lineLimit={1}>{folder.name}</Text>
                <Spacer />

              </HStack>
            </NavigationLink>
          ))
        )}
      </Section>
    </List>
  )
}

function AllSongsCatalogPage({
  config,
  initialSongs,
  currentSongId,
  onSyncSongs,
  getLatestSongs,
  syncStatus,
  onPlaySong,
  onQueueSingleSong
}: {
  config: NavidromeConfig
  initialSongs: NavidromeSong[]
  currentSongId: string | null
  onSyncSongs: () => Promise<NavidromeSong[]>
  getLatestSongs: () => NavidromeSong[]
  syncStatus: ReturnType<typeof useObservable<string>>
  onPlaySong: (songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
}) {
  const [songs, setSongs] = useState<NavidromeSong[]>(() => initialSongs)
  const [query, setQuery] = useState("")
  const [syncing, setSyncing] = useState(false)
  const [firstLoading, setFirstLoading] = useState(initialSongs.length === 0)
  const mountedRef = useRef(true)
  const syncingRef = useRef(false)

  const displaySongs = useMemo(() => {
    const source = songs.map((song, index) => ({ id: `${song.id}-${index}`, song, index }))
    const normalized = query.trim().toLowerCase()
    if (!normalized) return source
    return source.filter(({ song }) =>
      `${song.title} ${song.artist} ${song.album}`.toLowerCase().includes(normalized)
    )
  }, [songs, query])

  const visibleRows = useObservable(displaySongs)
  useEffect(() => { visibleRows.setValue(displaySongs) }, [displaySongs])

  async function syncSongs(): Promise<void> {
    if (syncingRef.current) return
    syncingRef.current = true
    if (songs.length === 0 && mountedRef.current) {
      setFirstLoading(true)
    }
    if (mountedRef.current) {
      setSyncing(true)
    }

    try {
      const latestBeforeSync = getLatestSongs()
      if (mountedRef.current) {
        setSongs(latestBeforeSync)
        if (latestBeforeSync.length > 0) {
          setFirstLoading(false)
        }
      }

      const syncedSongs = await onSyncSongs()
      if (!mountedRef.current) return
      const latestSongs = syncedSongs.length > 0 ? syncedSongs : getLatestSongs()
      setSongs(latestSongs)
      if (latestSongs.length > 0) {
        setFirstLoading(false)
      }
    } finally {
      syncingRef.current = false
      if (mountedRef.current) {
        setSyncing(false)
        setFirstLoading(false)
      }
    }
  }

  useEffect(() => {
    if (initialSongs.length > 0) return
    void syncSongs()
  }, [])

  useEffect(() => {
    return () => {
      mountedRef.current = false
      syncingRef.current = false
    }
  }, [])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="全部歌曲" navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title={`${songs.length} 首歌曲`} detail={syncStatus.value} actionTitle="同步" busy={syncing} action={() => { void syncSongs() }} />
      </Section>

      <Section>
        <CatalogSearchField value={query} onChange={setQuery} prompt="搜索歌曲（歌名/歌手/专辑）" />
      </Section>

      <Section title={`歌曲列表（${displaySongs.length}）`}>
        {firstLoading && songs.length === 0 ? (
          <VStack spacing={8} alignment="leading">
            <ProgressView title="正在加载全部歌曲..." progressViewStyle="linear" />
            <Text font="caption" foregroundStyle="secondaryLabel">
              首次进入会自动同步，请等待服务器返回完整曲库。
            </Text>
          </VStack>
        ) : displaySongs.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {songs.length === 0 ? "暂无歌曲，请先同步歌曲" : "没有匹配的歌曲"}
          </Text>
        ) : (
          <ForEach data={visibleRows} editActions={null} builder={({ id, song, index }) => (
            <CatalogSongRow key={id} song={song} config={config} index={index} active={currentSongId === song.id}
              onPlay={() => { void onPlaySong(songs, index) }}
              onMore={() => { void presentSongQueueActions({
                song: song,
                onSelect: mode => {
                  if (mode === "replace") void onPlaySong(songs, index)
                  else void onQueueSingleSong(song, mode)
                }
              }) }} />
          )} />
        )}
      </Section>
    </List>
  )
}

function LikedSongsCatalogPage({
  config,
  initialSongs,
  currentSongId,
  onRefreshFavorites,
  onPlaySong,
  onQueueSingleSong
}: {
  config?: NavidromeConfig
  initialSongs: NavidromeSong[]
  currentSongId: string | null
  onRefreshFavorites: () => Promise<NavidromeSong[] | undefined>
  onPlaySong: (songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
}) {
  const [songs, setSongs] = useState<NavidromeSong[]>(() => initialSongs)
  const [query, setQuery] = useState("")
  const [refreshing, setRefreshing] = useState(false)

  const displaySongs = useMemo(() => {
    const source = songs.map((song, index) => ({ song, index }))
    const normalized = query.trim().toLowerCase()
    if (!normalized) return source
    return source.filter(({ song }) =>
      `${song.title} ${song.artist} ${song.album}`.toLowerCase().includes(normalized)
    )
  }, [songs, query])

  async function refreshFavorites(): Promise<void> {
    if (refreshing) return
    setRefreshing(true)
    try {
      const latest = await onRefreshFavorites()
      if (latest) setSongs(latest)
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (initialSongs.length > 0) return
    void refreshFavorites()
  }, [])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="我喜欢的" navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title={`${songs.length} 首收藏`} actionTitle="刷新" busy={refreshing} action={() => { void refreshFavorites() }} />
      </Section>

      <Section>
        <CatalogSearchField value={query} onChange={setQuery} prompt="搜索收藏（歌名/歌手/专辑）" />
      </Section>

      <Section title={`歌曲列表（${displaySongs.length}）`}>
        {displaySongs.length === 0 ? (
          <Text foregroundStyle="secondaryLabel">
            {songs.length === 0 ? "暂无收藏歌曲，播放页点击心形可收藏" : "没有匹配的歌曲"}
          </Text>
        ) : (
          displaySongs.map(({ song, index }) => (
            <CatalogSongRow key={`liked-song-${song.id}-${index}`} song={song} config={config} index={index} active={currentSongId === song.id}
              onPlay={() => { void onPlaySong(songs, index) }}
              onMore={() => { void presentSongQueueActions({
                song: song,
                onSelect: mode => {
                  if (mode === "replace") void onPlaySong(songs, index)
                  else void onQueueSingleSong(song, mode)
                }
              }) }} />
          ))
        )}
      </Section>
    </List>
  )
}

function ArtistSongsPage({
  config,
  artistName,
  songs,
  onPlayArtistQueue,
  onQueueSingleSong,
  onGoToPlayer
}: {
  config: NavidromeConfig
  artistName: string
  songs: NavidromeSong[]
  onPlayArtistQueue: (artistName: string, songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
  onGoToPlayer?: () => void
}) {
  const groups = useMemo(() => {
    const result = new Map<string, Array<{ song: NavidromeSong; index: number }>>()
    songs.forEach((song, index) => {
      const key = song.album || "未知专辑"
      const rows = result.get(key) ?? []
      rows.push({ song, index })
      result.set(key, rows)
    })
    return Array.from(result.entries()).sort(([a], [b]) => a.localeCompare(b))
  }, [songs])
  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle={artistName} navigationBarTitleDisplayMode="inline"
      toolbar={onGoToPlayer ? { topBarTrailing: <Button title="播放页" buttonStyle="plain" action={onGoToPlayer} /> } : undefined}>
      <Section>
        <CatalogSummary title={artistName} detail={`共 ${songs.length} 首歌曲`} />
        <ActionButton title="播放全部" icon="play.fill" variant="primary" expand disabled={!songs.length}
          action={() => { void onPlayArtistQueue(artistName, songs, 0) }} />
      </Section>

      {songs.length === 0 ? <Section><Text foregroundStyle="secondaryLabel">暂无歌曲</Text></Section> :
        groups.map(([album, rows]) => <Section key={album} title={album}>
          {rows.map(({ song, index }) => (
            <CatalogSongRow key={`artist-song-${artistName}-${song.id}-${index}`} song={song} config={config} index={index} subtitle={song.album}
              onPlay={() => { void onPlayArtistQueue(artistName, songs, index) }}
              onMore={() => { void presentSongQueueActions({
                song: song,
                onSelect: mode => {
                  if (mode === "replace") void onPlayArtistQueue(artistName, songs, index)
                  else void onQueueSingleSong(song, mode)
                }
              }) }} />
          ))}
        </Section>)}
    </List>
  )
}

function ArtistCatalogPage({
  config,
  initialSongs,
  onSyncSongs,
  getLatestSongs,
  onPlayArtistQueue,
  onQueueSingleSong,
  onGoToPlayer
}: {
  config: NavidromeConfig
  initialSongs: NavidromeSong[]
  onSyncSongs: () => Promise<NavidromeSong[]>
  getLatestSongs: () => NavidromeSong[]
  onPlayArtistQueue: (artistName: string, songs: NavidromeSong[], startIndex: number) => Promise<void>
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => Promise<void>
  onGoToPlayer: () => void
}) {
  const [songs, setSongs] = useState<NavidromeSong[]>(() => initialSongs)
  const [syncing, setSyncing] = useState(false)

  const groupedArtists = useMemo(() => buildArtistCatalog(songs), [songs])
  const artistCount = useMemo(
    () => groupedArtists.reduce((sum, group) => sum + group.artists.length, 0),
    [groupedArtists]
  )

  async function syncSongs(): Promise<void> {
    if (syncing) return
    setSyncing(true)
    try {
      const syncedSongs = await onSyncSongs()
      setSongs(syncedSongs.length > 0 ? syncedSongs : getLatestSongs())
    } finally {
      setSyncing(false)
    }
  }

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle="歌手" navigationBarTitleDisplayMode="inline">
      <Section>
        <CatalogSummary title={`${artistCount} 位歌手`} detail={`${songs.length} 首歌曲`} busy={syncing} action={() => { void syncSongs() }} />
      </Section>

      {groupedArtists.length === 0 ? (
        <Section title="列表">
          <Text foregroundStyle="secondaryLabel">暂无歌手数据，请先同步歌曲</Text>
        </Section>
      ) : (
        groupedArtists.map((group) => (
          <Section key={`artist-group-${group.initial}`} title={group.initial}>
            {group.artists.map((artist) => (
              <NavigationLink key={`artist-item-${artist.initial}-${artist.name}`}
                destination={<ArtistSongsPage config={config} artistName={artist.name} songs={artist.songs}
                  onPlayArtistQueue={onPlayArtistQueue} onQueueSingleSong={onQueueSingleSong} onGoToPlayer={onGoToPlayer} />}>
                <HStack alignment="center" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                  <ZStack frame={{ width: 44, height: 44 }}>
                    <Circle fill="#25292E" />
                    <Text font={{ name: "system-bold", size: 18 }} foregroundStyle="label">
                      {artist.initial}
                    </Text>
                  </ZStack>
                  <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                    <Text lineLimit={1}>{artist.name}</Text>
                    <Text lineLimit={1} font="caption" foregroundStyle="secondaryLabel">
                      {artist.songs.length} 首
                    </Text>
                  </VStack>
                </HStack>
              </NavigationLink>
            ))}
          </Section>
        ))
      )}
    </List>
  )
}

function AlbumSongsPage({ album, config, onPlayAlbum, onQueueSingleSong, onGoToPlayer }: {
  album: NavidromeAlbum; config: NavidromeConfig
  onPlayAlbum: (album: NavidromeAlbum, songs: NavidromeSong[], index: number) => void
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => void
  onGoToPlayer?: () => void
}) {
  const [tracks, setTracks] = useState<NavidromeSong[]>([])
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("正在加载")
  const mounted = useRef(true)
  const busy = useRef(false)
  useEffect(() => {
    mounted.current = true
    void load()
    return () => { mounted.current = false }
  }, [album.id, config.serverUrl, config.username, config.password])
  async function load() {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    try {
      if (!isConfigReady(config)) throw new Error("请先配置音乐服务器")
      const data = await requestSubsonic(config, "getAlbum", { id: album.id })
      if (!isRecord(data.album)) throw new Error("缺少专辑详情")
      const rows = normalizeSongs(data.album.song)
      if (mounted.current) {
        setTracks(rows)
        setMessage(`${rows.length} 首歌曲`)
      }
    } catch (error) {
      if (mounted.current) setMessage(`加载失败：${getErrorMessage(error)}`)
    } finally {
      busy.current = false
      if (mounted.current) setLoading(false)
    }
  }
  return <List preferredColorScheme="dark" listSectionSpacing={16} navigationTitle={album.name} navigationBarTitleDisplayMode="inline"
    toolbar={onGoToPlayer ? { topBarTrailing: <Button title="播放页" buttonStyle="plain" action={onGoToPlayer} /> } : undefined}>
    <Section>
      <CollectionHeader title={album.name} detail={`${album.artist} · ${message}`} cover={album} config={config}
        loading={loading} empty={!tracks.length} onRefresh={() => { void load() }}
        onPlay={() => onPlayAlbum(album, tracks, 0)} />
    </Section>
    <Section title="歌曲">
      {tracks.length ? tracks.map((song, index) => <CatalogSongRow key={`${song.id}-${index}`} song={song}
        config={config} index={index} onPlay={() => onPlayAlbum(album, tracks, index)}
        onMore={() => { void presentSongQueueActions({ song, onSelect: mode => {
          if (mode === "replace") onPlayAlbum(album, tracks, index)
          else onQueueSingleSong(song, mode)
        } }) }} />) : <Text foregroundStyle="secondaryLabel">{loading ? "正在加载" : "暂无歌曲"}</Text>}
    </Section>
  </List>
}

function AlbumCatalogPage({ config, sort, onPlayAlbum, onQueueSingleSong, onGoToPlayer }: {
  config: NavidromeConfig; sort: "alphabeticalByName" | "newest"
  onPlayAlbum: (album: NavidromeAlbum, songs: NavidromeSong[], index: number) => void
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => void
  onGoToPlayer: () => void
}) {
  const [albums, setAlbums] = useState<NavidromeAlbum[]>([])
  const [query, setQuery] = useState("")
  const [loading, setLoading] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [message, setMessage] = useState("")
  const mounted = useRef(true)
  const busy = useRef(false)
  const offset = useRef(0)
  const albumsRef = useRef<NavidromeAlbum[]>([])
  const limit = 100
  async function load(reset: boolean) {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    setMessage("")
    try {
      if (!isConfigReady(config)) throw new Error("请先配置音乐服务器")
      const start = reset ? 0 : offset.current
      const data = await requestSubsonic(config, "getAlbumList2", { type: sort, size: limit, offset: start })
      if (!isRecord(data.albumList2)) throw new Error("缺少专辑列表")
      const raw = data.albumList2.album
      const rows = normalizeAlbums(raw)
      if (rows.length !== (Array.isArray(raw) ? raw.length : raw == null ? 0 : 1)) throw new Error("专辑列表格式异常")
      if (!mounted.current) return
      const previous = reset ? [] : albumsRef.current
      const byId = new Map(previous.map(album => [album.id, album]))
      for (const album of rows) byId.set(album.id, album)
      if (byId.size !== previous.length + rows.length) throw new Error("服务器返回重复分页")
      const next = Array.from(byId.values())
      albumsRef.current = next
      offset.current = start + rows.length
      setAlbums(next)
      setHasMore(rows.length === limit)
    } catch (error) {
      if (mounted.current) setMessage(`加载失败：${getErrorMessage(error)}`)
    } finally {
      busy.current = false
      if (mounted.current) setLoading(false)
    }
  }
  useEffect(() => {
    mounted.current = true
    void load(true)
    return () => { mounted.current = false }
  }, [])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? albums.filter(a => `${a.name} ${a.artist}`.toLowerCase().includes(q)) : albums
  }, [albums, query])
  return <GeometryReader>{proxy => {
    const size = Math.max(100, Math.min(256, Math.floor((proxy.size.width - 44) / 2)))
    return <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      padding={{ horizontal: 16, top: 8 }} background="#121417" preferredColorScheme="dark"
      navigationTitle={sort === "newest" ? "最近添加" : "专辑"} navigationBarTitleDisplayMode="inline">
      <CatalogSummary title={`已加载 ${albums.length} 张专辑`} detail={message || (hasMore ? "可继续加载" : "已加载全部专辑")}
        busy={loading} actionTitle="刷新" action={() => { void load(true) }} />
      <CatalogSearchField value={query} onChange={setQuery} prompt="筛选已加载的专辑" />
      <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
        <VStack spacing={18} alignment="leading">
          <LazyVGrid columns={[{ size, spacing: 12 }, { size }]} alignment="leading" spacing={18}>
            {filtered.map(album => <NavigationLink key={album.id}
              destination={<AlbumSongsPage album={album} config={config} onPlayAlbum={onPlayAlbum}
                onQueueSingleSong={onQueueSingleSong} onGoToPlayer={onGoToPlayer} />}>
              <VStack spacing={6} alignment="leading" frame={{ width: size, alignment: "leading" }}>
                <SongSquareCover song={album} config={config} size={size} />
                <Text font={15} foregroundStyle="white" lineLimit={1}>{album.name}</Text>
                <Text font={13} foregroundStyle="secondaryLabel" lineLimit={1}>{album.artist}</Text>
              </VStack>
            </NavigationLink>)}
          </LazyVGrid>
          {!filtered.length && !loading ? <Text foregroundStyle="secondaryLabel">暂无匹配专辑</Text> : null}
          {hasMore ? <ActionButton title={loading ? "加载中" : "加载更多"} expand disabled={loading} action={() => { void load(false) }} /> : null}
        </VStack>
      </ScrollView>
    </VStack>
  }}</GeometryReader>
}

function SearchTabContent({ config, songs, currentSongId, onPlay, onQueueSingleSong, loading }: {
  config: NavidromeConfig; songs: NavidromeSong[]; currentSongId: string | null; loading: boolean
  onPlay: (songs: NavidromeSong[], index: number) => void
  onQueueSingleSong: (song: NavidromeSong, mode: "next" | "tail") => void
}) {
  const [query, setQuery] = useState("")
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? songs.filter(song => `${song.title} ${song.artist} ${song.album}`.toLowerCase().includes(q)) : []
  }, [songs, query])
  const rows = useMemo(() => filtered.map((song, index) => ({ id: `${song.id}-${index}`, song, index })), [filtered])
  const visibleRows = useObservable(rows)
  useEffect(() => { visibleRows.setValue(rows) }, [rows])
  return <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="#121417">
    <VStack spacing={12} alignment="leading" padding={{ horizontal: 20, top: 14 }}>
      <Text font={{ name: "system-bold", size: 34 }} foregroundStyle="white">搜索</Text>
      <HStack padding={{ horizontal: 12, vertical: 8 }}
        background={<RoundedRectangle cornerRadius={12} style="continuous" fill="#25292E" />}>
        <CatalogSearchField value={query} onChange={setQuery} prompt="歌曲、歌手、专辑" />
        {query ? <Button title="" systemImage="xmark.circle.fill" buttonStyle="plain" action={() => setQuery("")} /> : null}
      </HStack>
    </VStack>
    <List preferredColorScheme="dark" listSectionSpacing="compact">
      <Section title={query.trim() ? `${filtered.length} 首匹配歌曲` : "搜索曲库"}>
        {filtered.length ? <ForEach data={visibleRows} editActions={null} builder={({ id, song, index }) =>
          <CatalogSongRow key={id} song={song} config={config} index={index} active={song.id === currentSongId}
            onPlay={() => onPlay(filtered, index)} onMore={() => { void presentSongQueueActions({
              song, onSelect: mode => {
                if (mode === "replace") onPlay(filtered, index)
                else onQueueSingleSong(song, mode)
              }
            }) }} />
        } /> : <Text foregroundStyle="secondaryLabel">{loading && !songs.length ? "正在同步曲库" : query.trim() ? "没有匹配歌曲" : "输入歌名、歌手或专辑名称"}</Text>}
      </Section>
    </List>
  </VStack>
}

function NavidromeSettingsPage({
  config,
  connectionState,
  connectionMessage,
  loadingSongs,
  onSave,
  onTestConnection,
  onSyncSongs,
  onReadAudioCacheStats,
  onClearAudioCache
}: {
  config: NavidromeConfig
  connectionState: ConnectionState
  connectionMessage: string
  loadingSongs: boolean
  onSave: (nextConfig: NavidromeConfig) => void
  onTestConnection: (nextConfig: NavidromeConfig) => Promise<ConnectionFeedback>
  onSyncSongs: (nextConfig: NavidromeConfig) => Promise<NavidromeSong[]>
  onReadAudioCacheStats: (nextConfig: NavidromeConfig) => Promise<{ songCount: number; totalBytes: number }>
  onClearAudioCache: (nextConfig: NavidromeConfig) => Promise<void>
}) {
  const dismiss = Navigation.useDismiss()
  const [draft, setDraft] = useState<NavidromeConfig>(() => config)
  const [localConnectionState, setLocalConnectionState] = useState<ConnectionState>(connectionState)
  const [localConnectionMessage, setLocalConnectionMessage] = useState(connectionMessage)
  const [testingConnection, setTestingConnection] = useState(false)
  const [syncingSongs, setSyncingSongs] = useState(false)
  const [cacheStatsLoading, setCacheStatsLoading] = useState(false)
  const [clearingCache, setClearingCache] = useState(false)
  const [cacheStats, setCacheStats] = useState<{ songCount: number; totalBytes: number }>({
    songCount: 0,
    totalBytes: 0
  })
  const [cacheMessage, setCacheMessage] = useState("尚未读取缓存状态")

  useEffect(() => {
    setDraft(config)
  }, [
    config.serverUrl,
    config.username,
    config.password,
    config.lyricsApiUrl,
    config.cacheWhilePlaying,
    config.cacheLimitMB
  ])

  useEffect(() => {
    setLocalConnectionState(connectionState)
    setLocalConnectionMessage(connectionMessage)
  }, [connectionState, connectionMessage])

  useEffect(() => {
    if (!loadingSongs) {
      setSyncingSongs(false)
    }
  }, [loadingSongs])

  const syncProgressMatch = localConnectionMessage.match(/(\d{1,3})%/)
  const syncProgress = syncProgressMatch
    ? Math.max(0, Math.min(100, Number(syncProgressMatch[1])))
    : null

  const commit = (): NavidromeConfig => {
    const next = sanitizeConfig(draft)
    setDraft(next)
    onSave(next)
    return next
  }

  const formatBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
    const units = ["B", "KB", "MB", "GB"]
    let value = bytes
    let idx = 0
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024
      idx += 1
    }
    const digits = idx === 0 ? 0 : value < 10 ? 2 : value < 100 ? 1 : 0
    return `${value.toFixed(digits)} ${units[idx]}`
  }

  async function refreshAudioCacheStats(
    nextConfig?: NavidromeConfig,
    options?: { silent?: boolean }
  ): Promise<void> {
    const silent = options?.silent === true
    if (!silent && cacheStatsLoading) return

    const target = sanitizeConfig(nextConfig ?? draft)
    if (!isConfigReady(target)) {
      setCacheStats({ songCount: 0, totalBytes: 0 })
      if (!silent) {
        setCacheMessage("请先填写服务器地址、用户名和密码")
      }
      return
    }

    if (!silent) {
      setCacheStatsLoading(true)
      setCacheMessage("正在读取缓存状态...")
    }
    try {
      const stats = await onReadAudioCacheStats(target)
      setCacheStats(stats)
      if (!silent) {
        if (stats.songCount <= 0) {
          setCacheMessage("暂无本地缓存")
        } else {
          setCacheMessage(`已缓存 ${stats.songCount} 首，约 ${formatBytes(stats.totalBytes)}`)
        }
      }
    } catch (error) {
      if (!silent) {
        setCacheMessage(`读取缓存失败：${getErrorMessage(error)}`)
      }
    } finally {
      if (!silent) {
        setCacheStatsLoading(false)
      }
    }
  }

  async function clearAudioCache(): Promise<void> {
    const target = sanitizeConfig(draft)
    if (!isConfigReady(target)) {
      setCacheMessage("请先填写服务器地址、用户名和密码")
      return
    }
    if (clearingCache) return

    const selected = await Dialog.actionSheet({
      title: "清理本地缓存",
      message: "将删除当前账号已缓存的歌曲文件，此操作不可撤销。",
      actions: [
        { label: "确认清理" },
        { label: "取消" }
      ]
    })
    if (selected !== 0) return

    setClearingCache(true)
    setCacheMessage("正在清理缓存...")
    try {
      await onClearAudioCache(target)
      await refreshAudioCacheStats(target)
      setCacheMessage("缓存已清理")
    } catch (error) {
      setCacheMessage(`清理失败：${getErrorMessage(error)}`)
    } finally {
      setClearingCache(false)
    }
  }

  useEffect(() => {
    void refreshAudioCacheStats(config)
  }, [config.serverUrl, config.username, config.password])

  useEffect(() => {
    if (!isConfigReady(config)) return
    let stopped = false
    let timerId = 0

    const tick = () => {
      if (stopped) return
      void refreshAudioCacheStats(config, { silent: true })
      timerId = setTimeout(tick, 4000)
    }

    timerId = setTimeout(tick, 4000)
    return () => {
      stopped = true
      if (timerId > 0) {
        clearTimeout(timerId)
      }
    }
  }, [config.serverUrl, config.username, config.password])

  return (
    <List preferredColorScheme="dark" listSectionSpacing={16}
      navigationTitle="设置"
      navigationBarTitleDisplayMode="inline"
      toolbar={{
        cancellationAction: <Button title="取消" buttonStyle="plain" action={dismiss} />,
        topBarTrailing: (
          <ActionButton
            title="保存" variant="primary" compact
            action={() => {
              commit()
              dismiss()
            }}
          />
        )
      }}
    >
      <Section title="服务器">
        <TextField
          title="服务器地址"
          prompt="https://music.example.com"
          value={draft.serverUrl}
          onChanged={(value) => {
            setDraft((previous) => ({
              ...previous,
              serverUrl: value
            }))
          }}
        />
        <TextField
          title="用户名"
          value={draft.username}
          onChanged={(value) => {
            setDraft((previous) => ({
              ...previous,
              username: value
            }))
          }}
        />
        <SecureField
          title="密码"
          value={draft.password}
          onChanged={(value) => {
            setDraft((previous) => ({
              ...previous,
              password: value
            }))
          }}
        />
      </Section>

      <Section title="歌词">
        <TextField
          title="歌词 API"
          prompt="https://api.lrc.cx/lyrics"
          value={draft.lyricsApiUrl}
          onChanged={(value) => {
            setDraft((previous) => ({
              ...previous,
              lyricsApiUrl: value
            }))
          }}
        />
        <Text font="caption2" foregroundStyle="tertiaryLabel">
          示例：`https://api.lrc.cx/lyrics` 或 `...?title={"{title}"}&artist={"{artist}"}`
        </Text>
      </Section>

      <Section title="离线缓存">
        <Toggle
          title="边听边存"
          value={draft.cacheWhilePlaying}
          onChanged={(value) => {
            setDraft((previous) => ({
              ...previous,
              cacheWhilePlaying: value
            }))
          }}
        />
        <TextField
          title="缓存上限 (MB)"
          prompt="例如 512"
          value={String(draft.cacheLimitMB)}
          onChanged={(value) => {
            const parsed = Number(value.replace(/[^\d]/g, ""))
            setDraft((previous) => ({
              ...previous,
              cacheLimitMB: Number.isFinite(parsed) ? parsed : 0
            }))
          }}
        />
        <Text font="caption2" foregroundStyle="tertiaryLabel">
          开启后会缓存播放过的歌曲到本地，超出上限时会优先删除较早播放的缓存。
        </Text>
        <Text font="caption2" foregroundStyle="tertiaryLabel">
          保存后生效。
        </Text>
        <HStack spacing={10}>
          <ActionButton
            title={cacheStatsLoading ? "读取中" : "刷新状态"}
            icon="arrow.clockwise" expand
            action={() => {
              void refreshAudioCacheStats()
            }}
            disabled={cacheStatsLoading || clearingCache}
          />
          <ActionButton
            title={clearingCache ? "清理中" : "清理缓存"}
            icon="trash" variant="destructive" expand
            action={() => {
              void clearAudioCache()
            }}
            disabled={clearingCache || cacheStatsLoading || cacheStats.songCount <= 0}
          />
        </HStack>
        <Text font="caption2" foregroundStyle="secondaryLabel">
          已缓存 {cacheStats.songCount} 首 · {formatBytes(cacheStats.totalBytes)}
        </Text>
        <Text font="caption2" foregroundStyle="tertiaryLabel">
          {cacheMessage}
        </Text>
      </Section>

      <Section title="连接与曲库">
        <HStack spacing={10}>
          <ActionButton
            title={testingConnection ? "测试中" : "保存并测试"}
            variant="primary" expand disabled={testingConnection || syncingSongs || loadingSongs}
            action={() => {
              const next = commit()
              setTestingConnection(true)
              setLocalConnectionState("loading")
              setLocalConnectionMessage("连接测试中...")
              void onTestConnection(next)
                .then((feedback) => {
                  setLocalConnectionState(feedback.state)
                  setLocalConnectionMessage(feedback.message)
                })
                .catch((error) => {
                  setLocalConnectionState("error")
                  setLocalConnectionMessage(`连接失败：${getErrorMessage(error)}`)
                })
                .finally(() => {
                  setTestingConnection(false)
                })
            }}
          />
          <ActionButton
            title={syncingSongs || loadingSongs ? "同步中" : "同步歌曲"}
            icon="arrow.clockwise" expand disabled={testingConnection || syncingSongs || loadingSongs}
            action={() => {
              if (syncingSongs || loadingSongs) return
              const next = commit()
              setSyncingSongs(true)
              setLocalConnectionState("loading")
              setLocalConnectionMessage("同步歌曲中...")
              void onSyncSongs(next)
                .catch((error) => {
                  setLocalConnectionState("error")
                  setLocalConnectionMessage(`同步失败：${getErrorMessage(error)}`)
                })
                .finally(() => {
                  setSyncingSongs(false)
                })
            }}
          />
        </HStack>
        {syncingSongs || loadingSongs ? (
          syncProgress == null ? (
            <ProgressView
              title="同步歌曲中"
              progressViewStyle="linear"
            />
          ) : (
            <ProgressView
              value={syncProgress}
              total={100}
              title={`同步歌曲中 ${syncProgress}%`}
              progressViewStyle="linear"
            />
          )
        ) : null}
        <Text font="caption" foregroundStyle={connectionColor(localConnectionState)}>
          {localConnectionMessage}
        </Text>
      </Section>
    </List>
  )
}

export {
  PlaylistSongsPage,
  PlaylistsCatalogPage,
  MusicDirectoryPage,
  MusicFoldersPage,
  AllSongsCatalogPage,
  LikedSongsCatalogPage,
  ArtistSongsPage,
  ArtistCatalogPage,
  AlbumCatalogPage,
  AlbumSongsPage,
  SearchTabContent,
  NavidromeSettingsPage
}
