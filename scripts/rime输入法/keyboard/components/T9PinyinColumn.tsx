import { ScrollView, Text, VStack, ZStack } from "scripting";
import type { KeyboardSkin, SkinColors } from "../../contracts/skin";
import type { T9PinyinSnapshot } from "../runtime/T9PinyinViewStore";

type Props = {
  snapshot: T9PinyinSnapshot;
  skin: KeyboardSkin;
  colors: SkinColors;
  width: number;
  height: number;
  onSelect: (option: string, revision: number) => void;
  onUndo: (revision: number) => void;
  onPunctuation?: (symbol: string) => void;
};

export function T9PinyinColumn(props: Props) {
  const { options, selected, partial, compositionActive, canUndo, revision } = props.snapshot;
  const constrained = compositionActive && (selected.length > 0 || partial.length > 0);
  const last = partial || selected[selected.length - 1] || "";
  const rowHeight = props.height / 4;
  const items = compositionActive ? options : "，。？！、；：（）“”…—@#=".split("");
  return (
    <ZStack
      frame={{ width: props.width, height: props.height }}
      background={props.colors.t9PinyinBackground as any}
      foregroundStyle={props.colors.foreground as any}
      clipShape={{ type: "rect", cornerRadius: props.skin.visuals.keyCornerRadius } as any}
    >
      <VStack spacing={0} frame={{ width: props.width, height: props.height }}>
        {constrained ? (
          <VStack spacing={1}
            frame={{ width: props.width, height: rowHeight }}
            background={props.colors.candidateSelectedBackground as any}
            foregroundStyle={props.colors.candidateSelectedForeground as any}
            contentShape="rect"
            onTapGesture={canUndo ? () => props.onUndo(revision) : undefined}>
            <Text font={13} lineLimit={1} minScaleFactor={0.7}>{last}</Text>
            <Text font={10}>{canUndo ? "撤销" : "已选"}</Text>
          </VStack>
        ) : null}
        {compositionActive && options.length === 0 ? (
          <VStack frame={{ width: props.width, height: props.height - (constrained ? rowHeight : 0) }}>
            <Text font={12} foregroundStyle={props.colors.secondaryForeground as any}
              lineLimit={1} minScaleFactor={0.7}>{constrained ? "选词" : "无拼音"}</Text>
          </VStack>
        ) : (
          <ScrollView
            key={compositionActive ? "pinyin-" + selected.join("'") + "-" + partial : "punctuation"}
            axes="vertical" scrollIndicator="hidden"
            frame={{ width: props.width, height: props.height - (constrained ? rowHeight : 0) }}>
            <VStack spacing={0} frame={{ width: props.width, alignment: "top" as any }}>
              {items.map((option, index) => (
                <Text key={`t9-left-${index}-${option}`}
                  font={compositionActive ? 17 : 18}
                  lineLimit={1} minScaleFactor={0.7}
                  frame={{ width: props.width, height: rowHeight, alignment: "center" as any }}
                  contentShape="rect"
                  onTapGesture={() => {
                    if (compositionActive) props.onSelect(option, revision);
                    else props.onPunctuation?.(option);
                  }}>
                  {option}
                </Text>
              ))}
            </VStack>
          </ScrollView>
        )}
      </VStack>
    </ZStack>
  );
}
