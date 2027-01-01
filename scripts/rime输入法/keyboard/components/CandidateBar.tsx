import {
  Button,
  Device,
  DragGesture,
  HStack,
  LazyHStack,
  Image,
  ScrollView,
  ScrollViewReader,
  Text,
  useEffect,
  useRef,
  useState,
  VStack,
  ZStack
} from "scripting";
import type { KeyboardCommand } from "../../contracts/action";
import type { KeyboardSkin, SkinColors } from "../../contracts/skin";
import { firstDisplayLine, type CandidateEntry } from "../../core/rime/CandidateView";
import { createCandidateScrollPager } from "../runtime/CandidateScrollPager";
import { createCandidateAutoScroll } from "../runtime/CandidateAutoScroll";
import { ToolbarStrip, type ToolbarItem } from "../toolbar/ToolbarStrip";
import { prepareToolbarGlyphs } from "../toolbar/glyphMetrics";
import { ToolbarGlyph } from "../toolbar/ToolbarGlyph";
import { resolveKeyboardHeaderMode } from "../toolbar/headerMode";

type Props = {
  candidates: CandidateEntry[];
  utilityText?: string;
  showToolbar: boolean;
  compositionActive: boolean;
  highlightedIndex: number;
  ready: boolean;
  error: string | null;
  skin: KeyboardSkin;
  colors: SkinColors;
  width: number;
  expanded: boolean;
  height: number;
  onSelect: (originalIndex: number, revision: number) => void;
  revision: number;
  allowPostCommitClose: boolean;
  onDismissSuggestions: (revision: number) => void;
  hasMore: boolean;
  onLoadMore: (revision: number, count: number, size?: number) => void;
  onToggleExpanded: () => void;
  onDismissKeyboard: () => void;
  onCommand: (command: KeyboardCommand) => void;
  toolbarItems: readonly ToolbarItem[];
};

export function CandidateBar(props: Props) {
  const status = props.error
    ? `Rime：${props.error}`
    : !props.ready
    ? "Rime 初始化中…"
    : props.utilityText
    ? props.utilityText
    : props.compositionActive && props.candidates.length === 0
    ? "Rime 暂无候选词"
    : !props.showToolbar
    ? "工具栏已关闭（可在设置中开启）"
    : "";
  const horizontalInset = props.skin.visuals.toolbarHorizontalInset;
  const edgeButtonWidth = props.skin.visuals.toolbarEdgeButtonWidth;
  const edgeSpacing = 0;
  const edgeHitSurface = "rgba(0,0,0,0.001)";
  const contentWidth = Math.max(0, props.width - horizontalInset * 2);
  const hasCandidates = props.candidates.length > 0;
  const utilityMode = Boolean(props.utilityText);
  const postCommitMode = props.allowPostCommitClose && !props.compositionActive && hasCandidates;
  const visibleCandidates = props.candidates;
  const paging = useRef<ReturnType<typeof createCandidateScrollPager> | null>(null);
  if (!paging.current) paging.current = createCandidateScrollPager();
  const legacyScroll = Number(String(Device.systemVersion ?? "").match(/\d+/)?.[0] ?? 0) < 18;
  const list = { revision: props.revision, count: visibleCandidates.length,
    hasMore: props.ready && !props.error && props.hasMore && !props.expanded,
    request: (size?: number) => props.onLoadMore(props.revision, visibleCandidates.length, size) };
  const headerMode = resolveKeyboardHeaderMode({
    ready: props.ready,
    error: props.error,
    compositionActive: props.compositionActive,
    candidateCount: props.candidates.length
  });
  const toolbarMode = headerMode === "toolbar" && props.showToolbar;
  const [, refreshGlyphs] = useState(0);
  useEffect(() => {
    if (!toolbarMode) return;
    const names = ["house", ...props.toolbarItems.map(item => item.systemImage), "keyboard.chevron.compact.down"];
    return prepareToolbarGlyphs(names, props.skin.visuals.toolbarIconSize, () => refreshGlyphs(n => n + 1));
  }, [toolbarMode, props.toolbarItems, props.skin.visuals.toolbarIconSize]);
  const rightButtonImage = postCommitMode || utilityMode
    ? "xmark.circle"
    : hasCandidates
    ? props.expanded
      ? "chevron.up.circle"
      : "chevron.down.circle"
    : "keyboard.chevron.compact.down";
  const candidateScrollProxyRef = useRef<any>(null);
  const userScrollingRef = useRef(false);
  const candidateScrollTimerRef = useRef<any>(null);
  const scrollPolicyRef = useRef<ReturnType<typeof createCandidateAutoScroll> | null>(null);
  if (!scrollPolicyRef.current) {
    const tracksScrollPhases = Number(String(Device.systemVersion ?? "").match(/\d+/)?.[0] ?? 0) >= 18;
    scrollPolicyRef.current = createCandidateAutoScroll(tracksScrollPhases);
  }
  const scrollPolicy = scrollPolicyRef.current;
  const utilityWidth = utilityMode && hasCandidates ? Math.min(140, Math.floor(contentWidth * 0.4)) : 0;
  const centerWidth = toolbarMode
    ? Math.max(0, contentWidth - edgeButtonWidth * 2 - edgeSpacing * 2)
    : Math.max(0, contentWidth - edgeButtonWidth - edgeSpacing - utilityWidth);
  const lastViewportRef = useRef({ width: centerWidth, height: props.height });
  const highlightedEntry = props.candidates[props.highlightedIndex];
  const highlightedKey = highlightedEntry
    ? `candidate-${highlightedEntry.originalIndex}-${highlightedEntry.candidate.text}`
    : null;

  useEffect(() => {
    // The first page is already visible. Any new menu cancels its pending fill.
    return paging.current?.scheduleInitial(list);
  }, [list.revision, list.count, list.hasMore, centerWidth]);

  useEffect(() => {
    if (candidateScrollTimerRef.current != null) {
      clearTimeout(candidateScrollTimerRef.current);
      candidateScrollTimerRef.current = null;
    }
    if (lastViewportRef.current.width !== centerWidth || lastViewportRef.current.height !== props.height) {
      lastViewportRef.current = { width: centerWidth, height: props.height };
      scrollPolicy.invalidate();
    }
    if (!highlightedKey) { scrollPolicy.invalidate(); return; }
    if (userScrollingRef.current || !scrollPolicy.shouldScroll(props.highlightedIndex)) return;
    candidateScrollTimerRef.current = setTimeout(() => {
      candidateScrollTimerRef.current = null;
      if (!userScrollingRef.current && candidateScrollProxyRef.current) {
        candidateScrollProxyRef.current.scrollTo(highlightedKey, "center");
        scrollPolicy.didScroll(props.highlightedIndex);
      }
    }, 0);
    return () => {
      if (candidateScrollTimerRef.current != null) {
        clearTimeout(candidateScrollTimerRef.current);
        candidateScrollTimerRef.current = null;
      }
    };
  }, [highlightedKey, props.highlightedIndex, centerWidth, props.height, postCommitMode ? props.revision : 0]);

  return (
    <HStack spacing={0} frame={{ width: props.width, height: props.height }}>
      <VStack frame={{ width: horizontalInset, height: props.height }} />
      <HStack spacing={edgeSpacing} frame={{ width: contentWidth, height: props.height }}>
        {toolbarMode
          ? (
            <ZStack
              frame={{ width: edgeButtonWidth, height: props.height }}
              foregroundStyle={props.colors.foreground as any}
              background={edgeHitSurface as any}
              contentShape="rect"
              onTapGesture={() => props.onCommand({ type: "keyboardHome" })}
            >
              <ToolbarGlyph name="house" size={props.skin.visuals.toolbarIconSize}
                x={props.skin.visuals.toolbarHomeIconOffsetX} />
            </ZStack>
          )
          : null}

        {utilityWidth > 0 ? (
          <Text font={props.skin.typography.status.fontSize}
            foregroundStyle={props.colors.secondaryForeground as any}
            frame={{ width: utilityWidth, height: props.height }} lineLimit={1}
            minScaleFactor={0.65}>
            {props.utilityText}
          </Text>
        ) : null}
        {toolbarMode
          ? (
            <ToolbarStrip
              items={props.toolbarItems}
              colors={props.colors}
              width={centerWidth}
              height={props.height}
              skin={props.skin}
              onCommand={props.onCommand}
            />
          )
          : hasCandidates
          ? (
            <ScrollViewReader>
              {(proxy: any) => {
                candidateScrollProxyRef.current = proxy;
                return (
                  <ScrollView
                    scrollEdgeEffectHidden={true}
                    axes="horizontal"
                    scrollIndicator="hidden"
                    scrollDismissesKeyboard={postCommitMode || utilityMode ? "never" : undefined}
                    simultaneousGesture={legacyScroll && list.hasMore ? DragGesture({minDistance: 8, coordinateSpace: "local"})
                      .onChanged(e => { if (e.translation.width < -4) paging.current?.phase(list, "interacting"); })
                      .onEnded(() => paging.current?.phase(list, "idle")) : undefined}
                    onScrollGeometryChange={{ of: "geometry", onChanged: (_, g) =>
                      paging.current?.geometry(list, g.contentOffset.x, g.containerSize.width, g.contentSize.width) }}
                    onScrollPhaseChange={(_, next) => {
                      paging.current?.phase(list, next);
                      userScrollingRef.current = next === "tracking" || next === "interacting" || next === "decelerating";
                      if (userScrollingRef.current) {
                        scrollPolicy.invalidate();
                        if (candidateScrollTimerRef.current != null) {
                          clearTimeout(candidateScrollTimerRef.current);
                          candidateScrollTimerRef.current = null;
                        }
                      }
                    }}
                    frame={{ width: centerWidth, height: props.height }}
                    background={edgeHitSurface as any}
                    contentShape="rect"
                  >
                    <LazyHStack
                      spacing={0}
                      frame={{ minWidth: list.hasMore ? centerWidth + 2 : undefined, height: props.height, alignment: "leading" }}
                      background={edgeHitSurface as any}
                      contentShape="rect"
                    >
                      {visibleCandidates.map((entry, index) => {
                        const displayText = firstDisplayLine(entry.candidate.text);
                        const isSingleCharacter = Array.from(displayText).length === 1;
                        const minTouchWidth = isSingleCharacter
                          ? props.skin.visuals.candidateSingleCharTouchWidth
                          : props.skin.visuals.candidateMinTouchWidth;
                        const selected = index === props.highlightedIndex;
                        const candidateKey = `candidate-${entry.originalIndex}-${entry.candidate.text}`;
                        const visualGap = Math.max(0, props.skin.visuals.candidateItemSpacing);
                        const cellMinWidth = minTouchWidth + visualGap;
                        return (
                          <Button
                            key={candidateKey}
                            onAppear={legacyScroll && index === visibleCandidates.length-1 ? () => paging.current?.visibleTail(list,true) : undefined}
                            onDisappear={legacyScroll && index === visibleCandidates.length-1 ? () => paging.current?.visibleTail(list,false) : undefined}
                            action={() => props.onSelect(entry.originalIndex, props.revision)}
                            buttonStyle="plain"
                            frame={{ minWidth: cellMinWidth, height: props.height }}
                            contentShape="rect"
                          >
                            <ZStack
                              padding={{ leading: visualGap / 2, trailing: visualGap / 2 }}
                              frame={{ minWidth: cellMinWidth, height: props.height }}
                              background={edgeHitSurface as any}
                              contentShape="rect"
                            >
                              <ZStack
                                padding={{
                                  leading: props.skin.visuals.candidateTextHorizontalPadding,
                                  trailing: props.skin.visuals.candidateTextHorizontalPadding,
                                  top: props.skin.visuals.candidateTextVerticalPadding,
                                  bottom: props.skin.visuals.candidateTextVerticalPadding
                                }}
                                background={(selected ? props.colors.candidateSelectedBackground : "clear") as any}
                                clipShape={selected
                                  ? { type: "rect", cornerRadius: props.skin.visuals.candidateSelectedCornerRadius } as any
                                  : undefined}
                              >
                                <Text
                                  font={props.skin.typography.candidate.fontSize}
                                  foregroundStyle={(selected ? props.colors.candidateSelectedForeground : props.colors.candidateForeground) as any}
                                  lineLimit={1}
                                  minScaleFactor={0.65}
                                  allowsHitTesting={false}
                                >
                                  {displayText}
                                </Text>
                              </ZStack>
                            </ZStack>
                          </Button>
                        );
                      })}
                    </LazyHStack>
                  </ScrollView>
                );
              }}
            </ScrollViewReader>
          )
          : (
            <VStack frame={{ width: centerWidth, height: props.height }}>
              <Text
                font={props.skin.typography.status.fontSize}
                foregroundStyle={props.colors.secondaryForeground as any}
                lineLimit={1}
              >
                {status}
              </Text>
            </VStack>
          )}

        <ZStack
          frame={{ width: edgeButtonWidth, height: props.height }}
          foregroundStyle={props.colors.foreground as any}
          background={edgeHitSurface as any}
          contentShape="rect"
          onTapGesture={() => (postCommitMode || utilityMode) ? props.onDismissSuggestions(props.revision) : hasCandidates ? props.onToggleExpanded() : props.onDismissKeyboard()}
        >
          {toolbarMode
            ? <ToolbarGlyph name={rightButtonImage} size={props.skin.visuals.toolbarIconSize}
                x={props.skin.visuals.toolbarTrailingIconOffsetX} />
            : <Image systemName={rightButtonImage} font={props.skin.visuals.toolbarIconSize}
                offset={{ x: props.skin.visuals.toolbarTrailingIconOffsetX, y: 0 }} allowsHitTesting={false} />}
        </ZStack>
      </HStack>
      <VStack frame={{ width: horizontalInset, height: props.height }} />
    </HStack>
  );
}
