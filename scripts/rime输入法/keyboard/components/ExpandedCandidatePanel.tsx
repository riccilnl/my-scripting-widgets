import { Button, Device, DragGesture, HStack, LazyVStack, ScrollView, Text, useMemo, useRef, ZStack } from "scripting";
import { createCandidateScrollPager } from "../runtime/CandidateScrollPager";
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
  revision: number;
  onLoadMore: (revision: number, count: number) => void;
};

const HIT_SURFACE = "rgba(0,0,0,0.001)";

export function ExpandedCandidatePanel(props: Props) {
  const columns = candidateColumnCount(props.width);
  const slotWidth = props.width / columns;
  const gap = Math.max(0, props.skin.visuals.expandedCandidateItemSpacing);
  const cellHeight = props.skin.visuals.expandedCandidateHeight + gap;
  const font = props.skin.typography.candidate.fontSize;
  const rows = useMemo(() => packCandidateRows(props.candidates, props.width, font, gap + 12),
    [props.candidates, props.width, font, gap]);
  const paging = useRef<ReturnType<typeof createCandidateScrollPager> | null>(null);
  if (!paging.current) paging.current = createCandidateScrollPager();
  const legacyScroll = Number(String(Device.systemVersion ?? "").match(/\d+/)?.[0] ?? 0) < 18;
  const list = { revision: props.revision, count: props.candidates.length, hasMore: props.hasMore,
    request: () => props.onLoadMore(props.revision, props.candidates.length) };

  return (
    <ScrollView
      axes="vertical"
      scrollIndicator="hidden"
      scrollDismissesKeyboard="never"
      frame={{ width: props.width, height: props.height }}
      background={HIT_SURFACE as any}
      onScrollPhaseChange={(_, next) => paging.current?.phase(list, next)}
      simultaneousGesture={legacyScroll && list.hasMore ? DragGesture({minDistance: 8, coordinateSpace: "local"})
        .onChanged(e => { if (e.translation.height < -4) paging.current?.phase(list, "interacting"); })
        .onEnded(() => paging.current?.phase(list, "idle")) : undefined}
      onScrollGeometryChange={{ of: "geometry", onChanged: (_, g) =>
        paging.current?.geometry(list, g.contentOffset.y, g.containerSize.height, g.contentSize.height) }}
    >
      <LazyVStack spacing={0} frame={{ width: props.width, minHeight: props.hasMore ? props.height + 2 : undefined, alignment: "topLeading" }}>
        {rows.map((row,index) => (
          <HStack key={row.key} spacing={0}
            onAppear={legacyScroll && index === rows.length-1 ? () => paging.current?.visibleTail(list,true) : undefined}
            onDisappear={legacyScroll && index === rows.length-1 ? () => paging.current?.visibleTail(list,false) : undefined}
            frame={{ width: props.width, height: cellHeight, alignment: "leading" as any }}>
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
      </LazyVStack>
    </ScrollView>
  );
}
