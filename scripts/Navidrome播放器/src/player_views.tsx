import {
  Button,
  type VirtualNode,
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
  VStack,
  ZStack
} from "scripting"
import { ActionButton } from "./action_button"

import { formatDuration, SongSquareCover, type NavidromeConfig, type NavidromeAlbum, type NavidromeSong } from "./core"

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

// The parent GeometryReader is inside TabView's safe content region.
// Allocate controls first, then give the remaining area to the artwork/lyrics.
function measurePlayerLayout(width: number, height: number, hasError: boolean, hasOutput: boolean) {
  const horizontal = width >= 600 ? 24 : width >= 375 ? 20 : 16
  const vertical = 8
  const gap = 12
  const bodyWidth = Math.max(0, Math.floor(width - horizontal * 2))
  const availableHeight = Math.max(0, Math.floor(height - vertical * 2))
  const split = bodyWidth >= 540 && width > height * 1.25
  const compact = split || availableHeight < 580
  const infoHeight = (compact ? 54 : 62) + (hasOutput ? 18 : 0)
  const sliderHeight = compact ? 48 : 52
  const primaryHeight = compact ? 56 : 68
  const secondaryHeight = 44
  const controlGap = compact ? 6 : 10
  const errorHeight = hasError ? 88 : 0
  const controlsHeight = infoHeight + sliderHeight + primaryHeight + secondaryHeight +
    controlGap * (hasError ? 4 : 3) + errorHeight
  const minArtwork = 96
  const minHeight = split ? Math.max(controlsHeight, minArtwork) : controlsHeight + gap + minArtwork
  const contentHeight = Math.max(availableHeight, minHeight)
  const artworkWidth = split ? Math.floor((bodyWidth - gap) * 0.43) : bodyWidth
  const controlsWidth = split ? bodyWidth - gap - artworkWidth : bodyWidth
  const artworkHeight = split ? contentHeight : contentHeight - controlsHeight - gap
  const coverSize = Math.max(0, Math.floor(Math.min(artworkWidth, artworkHeight, 440)))
  return {
    horizontal, vertical, gap, bodyWidth, contentHeight, split, compact,
    artworkWidth, artworkHeight, controlsWidth, coverSize, infoHeight, sliderHeight,
    primaryHeight, secondaryHeight, controlGap, errorHeight, controlsHeight,
    scroll: minHeight > availableHeight
  }
}

type PlayerTabContentProps = {
  layout: ReturnType<typeof measurePlayerLayout>
  errorContent?: VirtualNode
  outputName?: string
  currentCoverImage: UIImage | null
  currentSong: NavidromeSong | null
  lyricsContent?: VirtualNode
  showingLyrics: boolean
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
    layout, errorContent, outputName, currentCoverImage, currentSong,
    lyricsContent, showingLyrics, isCurrentSongLiked,
    isCurrentSongFavoriteSyncing, onToggleCurrentSongFavorite, onOpenLyrics,
    sliderMax, sliderValue, positionSec, durationSec, onPositionChanged, onEditingChanged,
    playbackModeIcon, onTogglePlaybackMode, onPrevious, onTogglePlayPause,
    onNext, onOpenQueue, isPlaying
  } = props
  const { coverSize, artworkWidth, artworkHeight, controlsWidth, compact, contentHeight } = layout
  const artwork = <VStack spacing={0} frame={{ width: artworkWidth, height: artworkHeight, alignment: "center" }}>
    {showingLyrics && lyricsContent ? (
      <VStack frame={{ maxWidth: "infinity", height: artworkHeight }}>{lyricsContent}</VStack>
    ) : <ZStack frame={{ width: coverSize, height: coverSize }}>
      <RoundedRectangle cornerRadius={16} style="continuous" fill="rgba(255,255,255,0.07)" />
      {currentCoverImage ? (
        <Image image={currentCoverImage} resizable scaleToFill clipped
          frame={{ width: coverSize, height: coverSize }}
          clipShape={{ type: "rect", cornerRadius: 16, style: "continuous" }} />
      ) : <Image systemName="music.note" font={Math.max(20, Math.min(64, coverSize * 0.24))}
        foregroundStyle="rgba(255,255,255,0.35)" />}
    </ZStack>}
  </VStack>

  const controls = <VStack spacing={layout.controlGap} frame={{ width: controlsWidth, height: layout.controlsHeight }}>
    <HStack alignment="center" spacing={10} frame={{ maxWidth: "infinity", height: layout.infoHeight, alignment: "leading" }}>
      <VStack spacing={3} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={{ name: "system-bold", size: compact ? 21 : 25 }} foregroundStyle="white" lineLimit={1}
          frame={{ maxWidth: "infinity", alignment: "leading" }}>{currentSong?.title ?? "暂无播放"}</Text>
        <Text font={compact ? 14 : 15} foregroundStyle="rgba(255,255,255,0.62)" lineLimit={1}
          frame={{ maxWidth: "infinity", alignment: "leading" }}>{currentSong ? `${currentSong.artist} · ${currentSong.album}` : "从曲库选择歌曲"}</Text>
        {outputName ? <Text font={12} foregroundStyle="rgba(255,255,255,0.55)" lineLimit={1}>{outputName}</Text> : null}
      </VStack>
      <CircleIconButton icon={isCurrentSongLiked ? "heart.fill" : "heart"}
        size={44} iconSize={23} fill="clear"
        foregroundStyle={isCurrentSongLiked ? "#FA5268" : "rgba(255,255,255,0.85)"}
        action={() => { if (currentSong && !isCurrentSongFavoriteSyncing) onToggleCurrentSongFavorite() }} />
    </HStack>
    {errorContent ? <VStack spacing={0} frame={{ maxWidth: "infinity", height: layout.errorHeight }}>{errorContent}</VStack> : null}
    <VStack spacing={2} frame={{ maxWidth: "infinity", height: layout.sliderHeight }}>
      <Slider min={0} max={sliderMax} value={sliderValue} onChanged={onPositionChanged} onEditingChanged={onEditingChanged} tint="white" />
      <HStack alignment="center" frame={{ maxWidth: "infinity" }}>
        <Text font="caption2" foregroundStyle="rgba(255,255,255,0.55)">{formatDuration(positionSec)}</Text>
        <Spacer />
        <Text font="caption2" foregroundStyle="rgba(255,255,255,0.55)">-{formatDuration(Math.max(0, durationSec - positionSec))}</Text>
      </HStack>
    </VStack>
    <HStack spacing={0} alignment="center" frame={{ maxWidth: "infinity", height: layout.primaryHeight }}>
      <Spacer />
      <CircleIconButton icon="backward.fill" action={onPrevious} size={compact ? 52 : 60} iconSize={compact ? 28 : 32} fill="clear" foregroundStyle="white" />
      <Spacer />
      <CircleIconButton icon={isPlaying ? "pause.fill" : "play.fill"} action={onTogglePlayPause} size={layout.primaryHeight} iconSize={compact ? 34 : 40} fill="clear" foregroundStyle="white" />
      <Spacer />
      <CircleIconButton icon="forward.fill" action={onNext} size={compact ? 52 : 60} iconSize={compact ? 28 : 32} fill="clear" foregroundStyle="white" />
      <Spacer />
    </HStack>
    <HStack spacing={0} alignment="center" frame={{ maxWidth: "infinity", height: layout.secondaryHeight }}>
      <CircleIconButton icon="quote.bubble" action={onOpenLyrics} size={44} iconSize={22}
        fill={showingLyrics ? "#353A40" : "clear"} foregroundStyle={showingLyrics ? "#FA5268" : "#B5B8BE"} />
      <Spacer />
      <CircleIconButton icon={playbackModeIcon} action={onTogglePlaybackMode} size={44} iconSize={22} fill="clear"
        foregroundStyle={playbackModeIcon === "repeat" ? "#B5B8BE" : "#FA5268"} />
      <Spacer />
      <CircleIconButton icon="list.bullet" action={onOpenQueue} size={44} iconSize={22} fill="clear" foregroundStyle="#B5B8BE" />
    </HStack>
  </VStack>

  return layout.split ? <HStack spacing={layout.gap} alignment="center"
    frame={{ width: layout.bodyWidth, height: contentHeight }}>{artwork}{controls}</HStack> :
    <VStack spacing={layout.gap} frame={{ width: layout.bodyWidth, height: contentHeight }}>{artwork}{controls}</VStack>
}

type LibraryAction = {
  title: string
  icon: string
  action: () => void
}

type HomeTabContentProps = {
  config: NavidromeConfig
  albumTileSize: number
  latestAlbums: NavidromeAlbum[]
  onOpenAlbum: (album: NavidromeAlbum) => void
  onOpenAlbums: () => void
  dailyMixQueue: NavidromeSong[]
  onOpenDailyMixList: () => void
  onPlayDailyMixSong: (index: number) => void
  recentSongsQueue: NavidromeSong[]
  onOpenRecentSongsList: () => void
  onPlayRecentSong: (index: number) => void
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

function AlbumTile({ album, config, size, action }: {
  album: NavidromeAlbum; config: NavidromeConfig; size: number; action: () => void
}) {
  return <Button action={action} buttonStyle="plain">
    <VStack spacing={6} alignment="leading" frame={{ width: size, alignment: "leading" }}>
      <SongSquareCover song={album} config={config} size={size} />
      <Text font={15} foregroundStyle="white" lineLimit={1}>{album.name}</Text>
      <Text font={13} foregroundStyle="#9B9EA4" lineLimit={1}>{album.artist}</Text>
    </VStack>
  </Button>
}

function HomeTabContent(props: HomeTabContentProps) {
  const { config, albumTileSize, latestAlbums, onOpenAlbum, onOpenAlbums, dailyMixQueue, onOpenDailyMixList, onPlayDailyMixSong,
    recentSongsQueue, onOpenRecentSongsList, onPlayRecentSong } = props
  return <VStack spacing={28} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <LibrarySectionHeader title="最近添加" action={onOpenAlbums} />
      {latestAlbums.length ? <VStack spacing={16} alignment="leading">
        {[latestAlbums.slice(0, 2), latestAlbums.slice(2, 4)].filter(row => row.length).map((row, index) =>
          <HStack key={index} spacing={12} alignment="top">
            {row.map(album => <AlbumTile key={album.id} album={album} config={config}
              size={albumTileSize} action={() => onOpenAlbum(album)} />)}
            {row.length === 1 ? <Spacer /> : null}
          </HStack>)}
      </VStack> : <Text font={14} foregroundStyle="#9B9EA4">暂无最近添加的专辑</Text>}
    </VStack>
    <HomeSongSection title="每日精选" songs={dailyMixQueue} config={config} onOpen={onOpenDailyMixList} onPlay={onPlayDailyMixSong} />
    <HomeSongSection title="最近播放" songs={recentSongsQueue} config={config} onOpen={onOpenRecentSongsList} onPlay={onPlayRecentSong} />
  </VStack>
}

function LibraryTabContent({ actions, songCount, playlistCount, favoriteCount }: {
  actions: LibraryAction[]; songCount: number; playlistCount: number; favoriteCount: number
}) {
  return <VStack alignment="leading" spacing={18} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <Text font={14} foregroundStyle="#9B9EA4">{songCount} 首歌曲 · {playlistCount} 个歌单 · {favoriteCount} 首收藏</Text>
    <VStack spacing={0} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      {actions.map((item, index) => <VStack key={item.title} spacing={0}>
        <Button action={item.action} buttonStyle="plain">
          <HStack spacing={14} alignment="center" frame={{ maxWidth: "infinity", minHeight: 58, alignment: "leading" }}>
            <Image systemName={item.icon} font={23} foregroundStyle="#FA5268" frame={{ width: 32, height: 44 }} />
            <Text font={18} foregroundStyle="white">{item.title}</Text>
            <Spacer />
            <Image systemName="chevron.right" font={12} foregroundStyle="#8C8F95" />
          </HStack>
        </Button>
        {index < actions.length - 1 ? <VStack frame={{ maxWidth: "infinity", height: 1 }} background="#2C2F33" /> : null}
      </VStack>)}
    </VStack>
  </VStack>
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
      {timedLyricLines.length > 0 ? <HStack>
        <Spacer />
        <ActionButton title={following ? "跟随中" : "跟随"} icon={following ? "checkmark" : "location"}
          compact variant={following ? "secondary" : "quiet"} action={() => setFollowing(value => !value)} />
      </HStack> : null}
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
              <VStack alignment="leading" spacing={25} padding={{ horizontal: 6, top: 70, bottom: 70 }}>
                {timedLyricLines.map((line, index) => (
                  <Button key={`lyric-${index}`} buttonStyle="plain"
                    action={() => { onSeek(line.time); setFollowing(true) }}>
                    <Text font={{ name: "system-bold", size: 25 }}
                      foregroundStyle={index === currentTimedLyricIndex ? "white" : "#8C8F95"}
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
          <VStack alignment="leading" spacing={20} padding={{ horizontal: 6, top: 12, bottom: 24 }}>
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

export {
  CircleIconButton,
  measurePlayerLayout,
  PlayerTabContent,
  HomeTabContent,
  LibraryTabContent,
  LyricsTabContent
}
