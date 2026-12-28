import {
  Button,
  HStack,
  Image,
  ScrollView,
  ScrollViewReader,
  Text,
  useEffect,
  useRef,
  VStack,
  ZStack
} from "scripting";
import type { KeyboardCommand } from "../../contracts/action";
import type { KeyboardSkin, SkinColors } from "../../contracts/skin";
import { firstDisplayLine, type CandidateEntry } from "../../core/rime/CandidateView";
import { ToolbarStrip, type ToolbarItem } from "../toolbar/ToolbarStrip";
import { resolveKeyboardHeaderMode } from "../toolbar/headerMode";

type Props = {
  candidates: CandidateEntry[];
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
  const headerMode = resolveKeyboardHeaderMode({
    ready: props.ready,
    error: props.error,
    compositionActive: props.compositionActive,
    candidateCount: props.candidates.length
  });
  const toolbarMode = headerMode === "toolbar" && props.showToolbar;
  const rightButtonImage = hasCandidates
    ? props.expanded
      ? "chevron.up.circle"
      : "chevron.down.circle"
    : "keyboard.chevron.compact.down";
  const candidateScrollProxyRef = useRef<any>(null);
  const userScrollingRef = useRef(false);
  const candidateScrollTimerRef = useRef<any>(null);
  const highlightedEntry = props.candidates[props.highlightedIndex];
  const highlightedKey = highlightedEntry
    ? `candidate-${highlightedEntry.originalIndex}-${highlightedEntry.candidate.text}`
    : null;

  useEffect(() => {
    if (candidateScrollTimerRef.current != null) {
      clearTimeout(candidateScrollTimerRef.current);
      candidateScrollTimerRef.current = null;
    }
    // The first candidate sits at the leading edge; scrolling to it every
    // keystroke is a native no-op that still costs a timer + bridge call.
    if (!highlightedKey || userScrollingRef.current || props.highlightedIndex === 0) return;
    candidateScrollTimerRef.current = setTimeout(() => {
      candidateScrollTimerRef.current = null;
      if (!userScrollingRef.current) candidateScrollProxyRef.current?.scrollTo(highlightedKey, "center");
    }, 0);
    return () => {
      if (candidateScrollTimerRef.current != null) {
        clearTimeout(candidateScrollTimerRef.current);
        candidateScrollTimerRef.current = null;
      }
    };
  }, [highlightedKey]);

  const centerWidth = toolbarMode
    ? Math.max(0, contentWidth - edgeButtonWidth * 2 - edgeSpacing * 2)
    : Math.max(0, contentWidth - edgeButtonWidth - edgeSpacing);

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
              <Image
                systemName="house"
                font={props.skin.visuals.toolbarIconSize}
                offset={{ x: props.skin.visuals.toolbarHomeIconOffsetX, y: 0 }}
                allowsHitTesting={false}
              />
            </ZStack>
          )
          : null}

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
                    onScrollPhaseChange={(_, next) => {
                      userScrollingRef.current = next === "tracking" || next === "interacting" || next === "decelerating";
                      if (userScrollingRef.current && candidateScrollTimerRef.current != null) {
                        clearTimeout(candidateScrollTimerRef.current);
                        candidateScrollTimerRef.current = null;
                      }
                    }}
                    frame={{ width: centerWidth, height: props.height }}
                    background={edgeHitSurface as any}
                    contentShape="rect"
                  >
                    <HStack
                      spacing={0}
                      frame={{ height: props.height }}
                      background={edgeHitSurface as any}
                      contentShape="rect"
                    >
                      {props.candidates.slice(0, 12).map((entry, index) => {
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
                    </HStack>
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
          onTapGesture={() => hasCandidates ? props.onToggleExpanded() : props.onDismissKeyboard()}
        >
          <Image
            systemName={rightButtonImage}
            font={props.skin.visuals.toolbarIconSize}
            offset={{ x: props.skin.visuals.toolbarTrailingIconOffsetX, y: 0 }}
            allowsHitTesting={false}
          />
        </ZStack>
      </HStack>
      <VStack frame={{ width: horizontalInset, height: props.height }} />
    </HStack>
  );
}
