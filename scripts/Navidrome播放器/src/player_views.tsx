import {
  Button,
  Circle,
  DragGesture,
  ScrollView,
  ScrollViewReader,
  ScrollViewProxy,
  useEffect,
  useRef,
  useState,
  HStack,
  Image,
  RoundedRectangle,
  Slider,
  Spacer,
  Text,
  TextField,
  VStack,
  ZStack
} from "scripting"
import { ActionButton } from "./action_button"

import { formatDuration, SongSquareCover, type NavidromeConfig, type NavidromePlaylist, type NavidromeSong } from "./core"

type CircleIconButtonProps = {
  icon: string
  action: () => void
  size?: number
  iconSize?: number
  fill?: any
  foregroundStyle?: any
}

function CircleIconButton({ icon, action, size = 34, iconSize = 15, fill = "rgba(255,255,255,0.12)", foregroundStyle = "rgba(255,255,255,0.95)" }: CircleIconButtonProps) {
  return (
    <Button action={action} buttonStyle="plain">
      <ZStack frame={{ width: size, height: size }}>
        <Circle fill={fill} />
        <Image systemName={icon} font={iconSize} foregroundStyle={foregroundStyle} />
      </ZStack>
    </Button>
  )
}

type PlayerTabContentProps = {
  coverSize: number
  contentHeight: number
  currentCoverImage: UIImage | null
  currentSong: NavidromeSong | null
  lyricsLoading: boolean
  timedLyricLines: Array<{ time: number; text: string }>
  playerSyncedLyricWindow: Array<{ time: number; text: string } | null>
  currentTimedLyricIndex: number
  lyricLines: string[]
  isCurrentSongLiked: boolean
  isCurrentSongFavoriteSyncing: boolean
  onToggleCurrentSongFavorite: () => void
  onOpenLyrics: () => void
  sliderMax: number
  sliderValue: number
  positionSec: number
  durationSec: number
  onPositionChanged: (value: number) => void
  onEditingChanged: (editing: boolean) => void
  playbackModeIcon: string
  onTogglePlaybackMode: () => void
  onPrevious: () => void
  onTogglePlayPause: () => void
  onNext: () => void
  onOpenQueue: () => void
  isPlaying: boolean
}

function PlayerTabContent(props: PlayerTabContentProps) {
  const {
    coverSize, contentHeight, currentCoverImage, currentSong,
    lyricsLoading, timedLyricLines, playerSyncedLyricWindow,
    currentTimedLyricIndex, lyricLines, isCurrentSongLiked,
    isCurrentSongFavoriteSyncing, onToggleCurrentSongFavorite, onOpenLyrics,
    sliderMax, sliderValue, positionSec, durationSec, onPositionChanged, onEditingChanged,
    playbackModeIcon, onTogglePlaybackMode, onPrevious, onTogglePlayPause,
    onNext, onOpenQueue, isPlaying
  } = props
  const hasTimedLyrics = timedLyricLines.length > 0
  const lyricIndex = Math.max(0, currentTimedLyricIndex)
  const firstLine = lyricsLoading ? "正在加载歌词…" : hasTimedLyrics
    ? (playerSyncedLyricWindow[1]?.text || timedLyricLines[lyricIndex]?.text || "查看歌词")
    : (lyricLines[0] || "查看歌词")
  const nextLine = !lyricsLoading ? (hasTimedLyrics ? timedLyricLines[lyricIndex + 1]?.text : lyricLines[1]) : undefined

  return (
    <VStack spacing={0} frame={{ maxWidth: "infinity", height: Math.max(contentHeight, coverSize + 324), alignment: "top" }}>
      <Spacer />
      <ZStack frame={{ width: coverSize, height: coverSize }}>
        <RoundedRectangle cornerRadius={16} style="continuous" fill="rgba(255,255,255,0.07)" />
        {currentCoverImage ? (
          <Image image={currentCoverImage} resizable scaleToFill clipped
            frame={{ width: coverSize, height: coverSize }}
            clipShape={{ type: "rect", cornerRadius: 16, style: "continuous" }} />
        ) : <Image systemName="music.note" font={64} foregroundStyle="rgba(255,255,255,0.35)" />}
      </ZStack>
      <Spacer frame={{ height: 22 }} />
      <HStack alignment="center" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <VStack spacing={5} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={{ name: "system-bold", size: 25 }} foregroundStyle="white" lineLimit={1}
            frame={{ maxWidth: "infinity", alignment: "leading" }}>{currentSong?.title ?? "暂无播放"}</Text>
          <Text font={15} foregroundStyle="rgba(255,255,255,0.62)" lineLimit={1}
            frame={{ maxWidth: "infinity", alignment: "leading" }}>{currentSong ? `${currentSong.artist} · ${currentSong.album}` : "从曲库选择歌曲"}</Text>
        </VStack>
        <CircleIconButton icon={isCurrentSongLiked ? "heart.fill" : "heart"}
          size={44} iconSize={23} fill="clear"
          foregroundStyle={isCurrentSongLiked ? "#FF6B88" : "rgba(255,255,255,0.85)"}
          action={() => { if (currentSong && !isCurrentSongFavoriteSyncing) onToggleCurrentSongFavorite() }} />
      </HStack>
      <Spacer frame={{ height: 16 }} />
      {currentSong ? (
        <Button buttonStyle="plain" action={onOpenLyrics}>
          <HStack spacing={10} alignment="center" frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }}>
            <Image systemName="quote.bubble" font={15} foregroundStyle="rgba(255,255,255,0.48)" />
            <VStack spacing={3} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Text font={14} foregroundStyle="rgba(255,255,255,0.80)" lineLimit={1}>{firstLine}</Text>
              {nextLine ? <Text font={12} foregroundStyle="rgba(255,255,255,0.46)" lineLimit={1}>{nextLine}</Text> : null}
            </VStack>
            <Image systemName="chevron.right" font={12} foregroundStyle="rgba(255,255,255,0.35)" />
          </HStack>
        </Button>
      ) : null}
      <Spacer frame={{ height: 18 }} />
      <Spacer />
      <VStack spacing={4} frame={{ maxWidth: "infinity" }}>
        <Slider min={0} max={sliderMax} value={sliderValue} onChanged={onPositionChanged} onEditingChanged={onEditingChanged} tint="white" />
        <HStack alignment="center" frame={{ maxWidth: "infinity" }}>
          <Text font="caption2" foregroundStyle="rgba(255,255,255,0.55)">{formatDuration(positionSec)}</Text>
          <Spacer />
          <Text font="caption2" foregroundStyle="rgba(255,255,255,0.55)">{formatDuration(durationSec)}</Text>
        </HStack>
      </VStack>
      <Spacer frame={{ height: 18 }} />
      <HStack spacing={0} alignment="center" frame={{ maxWidth: "infinity" }}>
        <CircleIconButton icon={playbackModeIcon} action={onTogglePlaybackMode} size={44} iconSize={21} fill="clear" foregroundStyle="rgba(255,255,255,0.65)" />
        <Spacer />
        <CircleIconButton icon="backward.fill" action={onPrevious} size={50} iconSize={28} fill="clear" foregroundStyle="white" />
        <Spacer />
        <CircleIconButton icon={isPlaying ? "pause.fill" : "play.fill"} action={onTogglePlayPause} size={68} iconSize={31} fill="white" foregroundStyle="#121417" />
        <Spacer />
        <CircleIconButton icon="forward.fill" action={onNext} size={50} iconSize={28} fill="clear" foregroundStyle="white" />
        <Spacer />
        <CircleIconButton icon="list.bullet" action={onOpenQueue} size={44} iconSize={21} fill="clear" foregroundStyle="rgba(255,255,255,0.65)" />
      </HStack>
      <Spacer frame={{ height: 14 }} />
    </VStack>
  )
}

type LibraryAction = {
  title: string
  icon: string
  action: () => void
}

type LibraryTabContentProps = {
  config: NavidromeConfig
  queueLabel: string
  currentSong: NavidromeSong | null
  positionSec: number
  durationSec: number
  onContinuePlayback: () => void
  libraryActions: LibraryAction[]
  latestSongsQueue: NavidromeSong[]
  onOpenLatestSongsList: () => void
  onPlayLatestSong: (index: number) => void
  dailyMixQueue: NavidromeSong[]
  onOpenDailyMixList: () => void
  onPlayDailyMixSong: (index: number) => void
  recentSongsQueue: NavidromeSong[]
  onOpenRecentSongsList: () => void
  onPlayRecentSong: (index: number) => void
  songSearchQuery: string
  onSongSearchQueryChange: (value: string) => void
  onOpenSongSearch: () => void
  loadingPlaylists: boolean
  onSyncPlaylists: () => void
  featuredPlaylists: NavidromePlaylist[]
  onOpenPlaylist: (playlist: NavidromePlaylist) => void
}

function LibrarySectionHeader({ title, action, detail = "查看全部", disabled = false }: {
  title: string; action: () => void; detail?: string; disabled?: boolean
}) {
  return <HStack spacing={8} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <Text font={{ name: "system-bold", size: 21 }} foregroundStyle="white">{title}</Text>
    <Spacer />
    <ActionButton title={detail} variant="quiet" compact disabled={disabled} action={action} />
  </HStack>
}

function HomeSongSection({ title, songs, config, onOpen, onPlay }: {
  title: string; songs: NavidromeSong[]; config: NavidromeConfig
  onOpen: () => void; onPlay: (index: number) => void
}) {
  return <VStack spacing={10} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <LibrarySectionHeader title={title} action={onOpen} disabled={songs.length === 0} />
    {songs.length === 0 ? <Text font={14} foregroundStyle="rgba(255,255,255,0.48)" padding={{ vertical: 12 }}>暂无歌曲</Text> :
      <VStack spacing={2}>
        {songs.slice(0, 3).map((song, index) => (
          <Button key={`${title}-${song.id}-${index}`} buttonStyle="plain" action={() => onPlay(index)}>
            <HStack spacing={12} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }} padding={{ vertical: 6 }}>
              <SongSquareCover song={song} config={config} size={48} />
              <VStack spacing={4} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                <Text font={16} foregroundStyle="white" lineLimit={1}>{song.title}</Text>
                <Text font={13} foregroundStyle="rgba(255,255,255,0.53)" lineLimit={1}>{song.artist} · {song.album}</Text>
              </VStack>
              <Image systemName="play.fill" font={14} foregroundStyle="rgba(255,255,255,0.55)" frame={{ width: 36, height: 44 }} />
            </HStack>
          </Button>
        ))}
      </VStack>}
  </VStack>
}

function LibraryTabContent(props: LibraryTabContentProps) {
  const {
    config, queueLabel, currentSong, positionSec, durationSec, onContinuePlayback,
    libraryActions, latestSongsQueue, onOpenLatestSongsList, onPlayLatestSong,
    dailyMixQueue, onOpenDailyMixList, onPlayDailyMixSong,
    recentSongsQueue, onOpenRecentSongsList, onPlayRecentSong,
    songSearchQuery, onSongSearchQueryChange, onOpenSongSearch,
    loadingPlaylists, onSyncPlaylists, featuredPlaylists, onOpenPlaylist
  } = props
  const libraryRows = [libraryActions.slice(0, 2), libraryActions.slice(2, 4)]
  return (
    <VStack spacing={26} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={10} alignment="center" padding={{ horizontal: 14, vertical: 4 }}
        frame={{ maxWidth: "infinity", minHeight: 48 }}
        background={<RoundedRectangle cornerRadius={14} style="continuous" fill="#202327" />}>
        <Image systemName="magnifyingglass" font={17} foregroundStyle="rgba(255,255,255,0.52)" />
        <TextField title="" prompt="搜索歌曲、歌手、专辑" value={songSearchQuery}
          onChanged={onSongSearchQueryChange} frame={{ maxWidth: "infinity" }} textFieldStyle="plain" />
        <ActionButton title="搜索" compact variant="quiet" disabled={!songSearchQuery.trim()} action={onOpenSongSearch} />
      </HStack>

      <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={{ name: "system-bold", size: 21 }} foregroundStyle="white">我的曲库</Text>
        {libraryRows.map((row, index) => (
          <HStack key={index} spacing={10} frame={{ maxWidth: "infinity" }}>
            {row.map(item => (
              <Button key={item.title} buttonStyle="plain" action={item.action} frame={{ maxWidth: "infinity" }}>
                <HStack spacing={10} alignment="center" frame={{ maxWidth: "infinity", minHeight: 56, alignment: "leading" }}
                  padding={{ horizontal: 12 }}
                  background={<RoundedRectangle cornerRadius={14} style="continuous" fill="#202327" />}>
                  <Image systemName={item.icon} font={20} foregroundStyle="rgba(255,255,255,0.83)" />
                  <Text font={15} foregroundStyle="white" lineLimit={1}>{item.title}</Text>
                  <Spacer />
                </HStack>
              </Button>
            ))}
          </HStack>
        ))}
        {libraryActions.slice(4).map(item => (
          <Button key={item.title} buttonStyle="plain" action={item.action}>
            <HStack spacing={10} padding={{ horizontal: 12 }} frame={{ maxWidth: "infinity", minHeight: 48, alignment: "leading" }}>
              <Image systemName={item.icon} font={19} foregroundStyle="rgba(255,255,255,0.65)" />
              <Text font={15} foregroundStyle="white">{item.title}</Text>
              <Spacer />
              <Image systemName="chevron.right" font={12} foregroundStyle="rgba(255,255,255,0.38)" />
            </HStack>
          </Button>
        ))}
      </VStack>

      {currentSong ? <VStack spacing={10} alignment="leading" frame={{ maxWidth: "infinity" }}>
        <Text font={{ name: "system-bold", size: 21 }} foregroundStyle="white">继续播放</Text>
        <Button buttonStyle="plain" action={onContinuePlayback}>
          <HStack spacing={14} alignment="center" padding={14}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
            background={<RoundedRectangle cornerRadius={16} style="continuous" fill="#202327" />}>
            <SongSquareCover song={currentSong} config={config} size={66} />
            <VStack spacing={5} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <Text font={{ name: "system-bold", size: 16 }} foregroundStyle="white" lineLimit={1}>{currentSong.title}</Text>
              <Text font={13} foregroundStyle="rgba(255,255,255,0.60)" lineLimit={1}>{currentSong.artist}</Text>
              <Text font="caption2" foregroundStyle="rgba(255,255,255,0.44)" lineLimit={1}>{queueLabel} · {formatDuration(positionSec)} / {formatDuration(durationSec)}</Text>
            </VStack>
            <ZStack frame={{ width: 40, height: 40 }}>
              <Circle fill="white" />
              <Image systemName="play.fill" font={17} foregroundStyle="#121417" />
            </ZStack>
          </HStack>
        </Button>
      </VStack> : null}

      <HomeSongSection title="每日推荐" songs={dailyMixQueue} config={config} onOpen={onOpenDailyMixList} onPlay={onPlayDailyMixSong} />
      <HomeSongSection title="最新歌曲" songs={latestSongsQueue} config={config} onOpen={onOpenLatestSongsList} onPlay={onPlayLatestSong} />

      <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <LibrarySectionHeader title="我的歌单" action={onSyncPlaylists} detail={loadingPlaylists ? "同步中" : "同步"} disabled={loadingPlaylists} />
        {featuredPlaylists.length === 0 ? <Text font={14} foregroundStyle="rgba(255,255,255,0.48)" padding={{ vertical: 10 }}>{loadingPlaylists ? "正在加载歌单…" : "暂无歌单"}</Text> :
          featuredPlaylists.map(playlist => (
            <Button key={playlist.id} buttonStyle="plain" action={() => onOpenPlaylist(playlist)}>
              <HStack spacing={12} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }} padding={{ vertical: 3 }}>
                <ZStack frame={{ width: 48, height: 48 }}>
                  <RoundedRectangle cornerRadius={10} style="continuous" fill="#25292E" />
                  <Image systemName="music.note.list" font={20} foregroundStyle="rgba(255,255,255,0.78)" />
                </ZStack>
                <VStack spacing={4} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                  <Text font={16} foregroundStyle="white" lineLimit={1}>{playlist.name}</Text>
                  <Text font={13} foregroundStyle="rgba(255,255,255,0.52)">{playlist.songCount} 首</Text>
                </VStack>
                <Image systemName="chevron.right" font={12} foregroundStyle="rgba(255,255,255,0.38)" />
              </HStack>
            </Button>
          ))}
      </VStack>
      <HomeSongSection title="最近播放" songs={recentSongsQueue} config={config} onOpen={onOpenRecentSongsList} onPlay={onPlayRecentSong} />
    </VStack>
  )
}

type LyricsTabContentProps = {
  currentSong: NavidromeSong | null
  lyricsLoading: boolean
  timedLyricLines: Array<{ time: number; text: string }>
  currentTimedLyricIndex: number
  renderedLyricLines: string[]
  totalLyricLines: number
  onSeek: (seconds: number) => void
}

function LyricsTabContent({ currentSong, lyricsLoading, timedLyricLines, currentTimedLyricIndex, renderedLyricLines, totalLyricLines, onSeek }: LyricsTabContentProps) {
  const proxyRef = useRef<ScrollViewProxy>()
  const [following, setFollowing] = useState(true)
  const songId = currentSong?.id
  useEffect(() => { setFollowing(true) }, [songId])
  useEffect(() => {
    if (!following || lyricsLoading || currentTimedLyricIndex < 0) return
    const timer = setTimeout(() => proxyRef.current?.scrollTo(`lyric-${currentTimedLyricIndex}`, "center"), 60)
    return () => clearTimeout(timer)
  }, [currentTimedLyricIndex, following, songId, lyricsLoading])
  return (
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <HStack spacing={12} alignment="center" padding={{ horizontal: 24, top: 14, bottom: 12 }}>
        <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={{ name: "system-bold", size: 23 }} foregroundStyle="white" lineLimit={1}>{currentSong?.title ?? "暂无播放"}</Text>
          <Text font={14} foregroundStyle="rgba(255,255,255,0.55)" lineLimit={1}>{currentSong?.artist ?? "选择歌曲后查看歌词"}</Text>
        </VStack>
        {timedLyricLines.length > 0 ? <ActionButton title={following ? "跟随中" : "跟随"} icon={following ? "checkmark" : "location"}
          compact variant={following ? "secondary" : "quiet"} action={() => setFollowing(value => !value)} /> : null}
      </HStack>
      {lyricsLoading || (!timedLyricLines.length && !renderedLyricLines.length) ? (
        <VStack spacing={10} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          <Spacer />
          <Image systemName="quote.bubble" font={34} foregroundStyle="rgba(255,255,255,0.28)" />
          <Text font={16} foregroundStyle="rgba(255,255,255,0.55)">{lyricsLoading ? "正在加载歌词…" : "暂无歌词"}</Text>
          <Spacer />
        </VStack>
      ) : timedLyricLines.length > 0 ? (
        <ScrollViewReader>
          {proxy => {
            proxyRef.current = proxy
            return <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}
              simultaneousGesture={DragGesture({ minDistance: 12 }).onChanged(() => setFollowing(false))}>
              <VStack alignment="leading" spacing={25} padding={{ horizontal: 26, top: 110, bottom: 140 }}>
                {timedLyricLines.map((line, index) => (
                  <Button key={`lyric-${index}`} buttonStyle="plain"
                    action={() => { onSeek(line.time); setFollowing(true) }}>
                    <Text font={{ name: "system-bold", size: 25 }}
                      foregroundStyle={index === currentTimedLyricIndex ? "white" : "rgba(255,255,255,0.36)"}
                      multilineTextAlignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                      {line.text}
                    </Text>
                  </Button>
                ))}
              </VStack>
            </ScrollView>
          }}
        </ScrollViewReader>
      ) : (
        <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
          <VStack alignment="leading" spacing={20} padding={{ horizontal: 26, top: 16, bottom: 32 }}>
            {renderedLyricLines.map((line, index) => (
              <Text key={index} font={21} foregroundStyle="rgba(255,255,255,0.82)" frame={{ maxWidth: "infinity", alignment: "leading" }}
                multilineTextAlignment="leading">{line}</Text>
            ))}
            {totalLyricLines > renderedLyricLines.length ? <Text font="caption" foregroundStyle="secondaryLabel">仅显示前 {renderedLyricLines.length} 行</Text> : null}
          </VStack>
        </ScrollView>
      )}
    </VStack>
  )
}

type NowPlayingBarProps = {
  isLibraryTab: boolean
  currentCoverImage: UIImage | null
  currentSong: NavidromeSong | null
  playbackHint: string
  isPlaying: boolean
  onTogglePlayPause: () => void
  onOpenPlayerTab: () => void
}

function NowPlayingBar({ currentCoverImage, currentSong, playbackHint, isPlaying, onTogglePlayPause, onOpenPlayerTab }: NowPlayingBarProps) {
  return (
    <HStack spacing={8} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}
      padding={{ horizontal: 10, vertical: 6 }}
      background={<RoundedRectangle cornerRadius={14} style="continuous" fill="#25292E" />}>
      <Button action={onOpenPlayerTab} buttonStyle="plain" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <HStack spacing={10} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <ZStack frame={{ width: 44, height: 44 }}>
            <RoundedRectangle cornerRadius={8} style="continuous" fill="#33383E" />
            {currentCoverImage ? <Image image={currentCoverImage} resizable scaleToFill clipped
              frame={{ width: 44, height: 44 }} clipShape={{ type: "rect", cornerRadius: 8, style: "continuous" }} /> :
              <Image systemName="music.note" font={18} foregroundStyle="rgba(255,255,255,0.60)" />}
          </ZStack>
          <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font={{ name: "system-bold", size: 15 }} foregroundStyle="white" lineLimit={1}>{currentSong?.title ?? "未开始播放"}</Text>
            <Text font={12} foregroundStyle="rgba(255,255,255,0.57)" lineLimit={1}>{currentSong ? `${currentSong.artist} · ${playbackHint}` : "从曲库选择歌曲"}</Text>
          </VStack>
        </HStack>
      </Button>
      <CircleIconButton icon={isPlaying ? "pause.fill" : "play.fill"} size={44} iconSize={22}
        fill="clear" foregroundStyle="white" action={onTogglePlayPause} />
    </HStack>
  )
}

export {
  CircleIconButton,
  PlayerTabContent,
  LibraryTabContent,
  LyricsTabContent,
  NowPlayingBar
}
