import { Button, HStack, LazyVStack, ScrollView, Text, useEffect, useMemo, useRef, ZStack } from "scripting";
import type { KeyboardSkin, SkinColors } from "../../contracts/skin";
import { candidateColumnCount, firstDisplayLine, packCandidateRows, type CandidateEntry } from "../../core/rime/CandidateView";

type Props = {
  candidates: CandidateEntry[];
  skin: KeyboardSkin;
  colors: SkinColors;
  width: number;
  height: number;
  hasMore: boolean;
  highlightedOriginalIndex: number;
  onSelect: (originalIndex: number) => void;
  onLoadMore: () => void;
};

const HIT_SURFACE = "rgba(0,0,0,0.001)";
const LOAD_MORE_DELAY_MS = 120;
const LOAD_MORE_KEY = -1;

export function ExpandedCandidatePanel(props: Props) {
  const columns = candidateColumnCount(props.width);
  const slotWidth = props.width / columns;
  const gap = Math.max(0, props.skin.visuals.expandedCandidateItemSpacing);
  const cellHeight = props.skin.visuals.expandedCandidateHeight + gap;
  const font = props.skin.typography.candidate.fontSize;
  const rows = useMemo(() => packCandidateRows(props.candidates, props.width, font, gap + 12),
    [props.candidates, props.width, font, gap]);
  const timerRef = useRef<any>(null);
  const phaseRef = useRef("idle");
  const nearEndRef = useRef(false);
  const requestedCountRef = useRef(-1);
  const latest = useRef(props);
  latest.current = props;

  function cancelPendingLoad() {
    if (timerRef.current != null) clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  function requestMore() {
    cancelPendingLoad();
    const current = latest.current;
    if (!current.hasMore || requestedCountRef.current === current.candidates.length) return;
    requestedCountRef.current = current.candidates.length;
    current.onLoadMore();
  }

  function scheduleLoad() {
    cancelPendingLoad();
    const current = latest.current;
    if (phaseRef.current !== "idle" || !nearEndRef.current || !current.hasMore ||
        requestedCountRef.current === current.candidates.length) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (phaseRef.current === "idle" && nearEndRef.current) requestMore();
    }, LOAD_MORE_DELAY_MS);
  }

  useEffect(() => () => cancelPendingLoad(), []);

  return (
    <ScrollView
      axes="vertical"
      scrollIndicator="hidden"
      scrollDismissesKeyboard="never"
      frame={{ width: props.width, height: props.height }}
      background={HIT_SURFACE as any}
      onScrollPhaseChange={(_, next) => {
        phaseRef.current = next;
        scheduleLoad();
      }}
      onScrollTargetVisibilityChange={{
        idType: "number",
        threshold: 0.5,
        onChanged: (ids) => {
          const nearKeys = rows.slice(-3).map(row => row.key);
          nearEndRef.current = (ids as number[]).some(id => id === LOAD_MORE_KEY || nearKeys.includes(id));
          scheduleLoad();
        }
      }}
    >
      <LazyVStack spacing={0} frame={{ width: props.width }} scrollTargetLayout>
        {rows.map(row => (
          <HStack key={row.key} spacing={0} frame={{ width: props.width, height: cellHeight, alignment: "leading" as any }}>
            {row.cells.map(({ entry, slots }) => {
              const width = slotWidth * slots;
              const selected = entry.originalIndex === props.highlightedOriginalIndex;
              return (
                <Button key={entry.originalIndex}
                  action={() => props.onSelect(entry.originalIndex)}
                  buttonStyle="plain"
                  frame={{ width, height: cellHeight }}
                  contentShape="rect">
                  <ZStack frame={{ width, height: cellHeight }} background={HIT_SURFACE as any}
                    contentShape="rect">
                    <Text font={font} lineLimit={2} minScaleFactor={0.8}
                      frame={{ width: Math.max(1, width - gap), height: Math.max(1, cellHeight - gap) }}
                      foregroundStyle={(selected ? props.colors.candidateSelectedForeground : props.colors.candidateForeground) as any}
                      background={(selected ? props.colors.candidateSelectedBackground : HIT_SURFACE) as any}
                      clipShape={selected ? {type:"rect", cornerRadius:props.skin.visuals.candidateSelectedCornerRadius} as any : undefined}>
                      {firstDisplayLine(entry.candidate.text)}
                    </Text>
                  </ZStack>
                </Button>
              );
            })}
            {row.usedSlots < columns ? <ZStack frame={{ width: (columns - row.usedSlots) * slotWidth, height: cellHeight }} /> : null}
          </HStack>
        ))}
        {props.hasMore ? (
          <Button key={LOAD_MORE_KEY} buttonStyle="plain" action={requestMore}
            frame={{ width: props.width, height: cellHeight }}>
            <Text font={14} foregroundStyle={props.colors.secondaryForeground as any}>更多候选</Text>
          </Button>
        ) : null}
      </LazyVStack>
    </ScrollView>
  );
}
