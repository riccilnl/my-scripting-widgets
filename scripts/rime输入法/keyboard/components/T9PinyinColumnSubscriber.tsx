import { useEffect, useState } from "scripting";
import { T9PinyinColumn } from "./T9PinyinColumn";
import type { T9PinyinViewStore } from "../runtime/T9PinyinViewStore";

type Props = Omit<Parameters<typeof T9PinyinColumn>[0], "snapshot"> & {
  store: T9PinyinViewStore;
  asciiMode: boolean;
};

export function T9PinyinColumnSubscriber({ store, asciiMode, ...props }: Props) {
  const [snapshot, setSnapshot] = useState(() => store.getSnapshot());
  useEffect(() => {
    const unsubscribe = store.subscribe(setSnapshot);
    setSnapshot(store.getSnapshot());
    return unsubscribe;
  }, [store]);

  return <T9PinyinColumn {...props} snapshot={asciiMode
    ? { options: [], selected: [], partial: "", compositionActive: false, canUndo: false, revision: snapshot.revision }
    : snapshot} />;
}
