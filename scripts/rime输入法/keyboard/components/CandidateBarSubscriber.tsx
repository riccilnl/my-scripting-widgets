import { Button, HStack, Image, Text, VStack, useEffect, useState } from "scripting";
import { CandidateBar } from "./CandidateBar";
import type { CandidateViewStore } from "../runtime/CandidateViewStore";

type Props = Omit<Parameters<typeof CandidateBar>[0], "candidates" | "highlightedIndex" | "revision" | "compositionActive" | "hasMore"> & {
  store: CandidateViewStore;
};

/** Candidate-only subscription; native hit geometry stays in frozen CandidateBar. */
export function CandidateBarSubscriber({ store, ...props }: Props) {
  const [snapshot, setSnapshot] = useState(() => store.getSnapshot());

  useEffect(() => {
    const unsubscribe = store.subscribe(setSnapshot);
    // A fast Rime startup may publish before this effect subscribes.
    setSnapshot(store.getSnapshot());
    return unsubscribe;
  }, [store]);

  // Non-embedded native coding area and explicit cancel. Keep the existing
  // header budget, geometry and candidate identities; normal typing unchanged.
  if (!snapshot.displayPreedit) return <CandidateBar {...props}
    compositionActive={snapshot.compositionActive} candidates={snapshot.candidates}
    highlightedIndex={snapshot.highlightedIndex} revision={snapshot.revision} hasMore={snapshot.hasMore} />;
  const preeditHeight = Math.min(18, Math.floor(props.height * 0.33));
  return <VStack spacing={0} frame={{ width: props.width, height: props.height }}>
    <HStack spacing={0} frame={{ width: props.width, height: preeditHeight }}>
      <Text font={props.skin.typography.status.fontSize} foregroundStyle={props.colors.secondaryForeground as any}
        frame={{ width: props.width - (snapshot.auxiliaryComposition ? 42 : 12), height: preeditHeight, alignment: "leading" as any }}
        lineLimit={1} minScaleFactor={0.65}>{snapshot.displayPreedit}</Text>
      {snapshot.auxiliaryComposition ? <Button action={() => props.onCommand({type:"clearComposition"})}>
        <Image systemName="xmark.circle" font={14} frame={{width:30,height:preeditHeight}} />
      </Button> : null}
    </HStack>
    <CandidateBar {...props} height={props.height - preeditHeight}
      compositionActive={snapshot.compositionActive} candidates={snapshot.candidates}
      highlightedIndex={snapshot.highlightedIndex} revision={snapshot.revision} hasMore={snapshot.hasMore} />
  </VStack>;
}
