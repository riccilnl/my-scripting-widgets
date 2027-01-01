import {
  EmptyView,
  GeometryReader,
  HStack,
  ScrollView,
  Text,
  useColorScheme,
  useEffect,
  useRef,
  useState,
  VStack,
  ZStack
} from "scripting";
import type { KeyboardCommand, SurfaceLayerId } from "./contracts/action";
import { resolveT9CustomKeyCommandValue } from "./contracts/preferences";
import type { KeyDefinition } from "./contracts/key";
import { createLayoutSync, type LayoutSelection } from "./keyboard/runtime/LayoutSync";
import { readKeyboardSettingsSnapshot } from "./settings/keyboardSettings";
import type { KeyboardSkin, SkinShapeStyle } from "./contracts/skin";
import { readKeyboardRuntimeSettings } from "./keyboard/runtime/KeyboardRuntimeSettings";
import { hostReturnKey, projectHostTraits, sameHostTraits, type HostTraits } from "./keyboard/runtime/HostInputTraits";
import { recordClipboardText } from "./keyboard/runtime/AuxiliaryStorage";
import { FROZEN_NUMERIC_SYMBOLS } from "./layout/numeric";
import { FROZEN_COMMON_SYMBOLS, FROZEN_SYMBOL_CATEGORIES } from "./layout/symbols";
import { projectRecentSymbols, rememberRecentSymbol } from "./keyboard/symbols/recentSymbols";
import { resolveSkin } from "./skin/registry";
import { resolveEffectiveColorScheme } from "./skin/appearance";
import {
  resolveKeyboardSurfaceLayouts,
  keyboardLayoutForSurface,
  KEYBOARD_METRICS,
  fitKeyboardLayoutToViewport,
  createKeyboardMetricsResolver,
  type KeyboardMetrics,
  type KeyboardSurfaceLayouts
} from "./layout/metrics";
import { horizontalHitFrame, qwertyHitFrame, qwertyGapNeighbor, verticalHitFrame, type HorizontalHitFrame, type VerticalHitFrame } from "./layout/hitGeometry";
import { InputController } from "./core/input/InputController";
import { RimeEngine, type RimeSnapshot } from "./core/rime/RimeEngine";
import { postCommitEntries } from "./core/rime/PostCommitSuggestions";
import { currentPageEntries, type CandidateEntry } from "./core/rime/CandidateView";
import { CandidateBarSubscriber } from "./keyboard/components/CandidateBarSubscriber";
import { CandidateViewStore, highlightedOriginalIndex, type CandidateViewSnapshot } from "./keyboard/runtime/CandidateViewStore";
import { AuxiliarySurfaceHost, type AuxiliarySurfaceId } from "./keyboard/components/AuxiliarySurfaceHost";
import { ExpandedCandidatePanel } from "./keyboard/components/ExpandedCandidatePanel";
import { KeyView } from "./keyboard/components/KeyView";
import { T9PinyinColumnSubscriber } from "./keyboard/components/T9PinyinColumnSubscriber";
import { T9PinyinViewStore } from "./keyboard/runtime/T9PinyinViewStore";
import { displayedPreeditCursor } from "./keyboard/preedit/displayedPreeditCursor";
import { t9DisplayedPreedit } from "./keyboard/preedit/t9DisplayedPreedit";
import { disposeKeyboardHaptics, playKeyboardHaptic } from "./keyboard/feedback/haptics";
import { createInitialSchemaPrefetch, prepareKeyboardRimeRuntime, type InitialSchemaPrefetch } from "./keyboard/runtime/RimeRuntimeCoordinator";
import { createStartupTrace, type StartupTrace } from "./keyboard/runtime/StartupTrace";
import { clearKeyboardActionQueue, dispatchKeyboardAction, type TouchSpeculation } from "./keyboard/input/actionQueue";
import { executeUnreadyInputFallback, StartupInputBuffer } from "./keyboard/input/UnreadyInputFallback";
import { createT9ProbeDiagnostics, t9ProbeNow, type T9ProbeDiagnostics } from "./keyboard/runtime/T9ProbeDiagnostics";
import { applyRimeHostText } from "./keyboard/input/RimeHostTextBridge";
import { WanxiangUtilitySession } from "./keyboard/runtime/WanxiangUtilitySession";
import { utilityForCommand, type UtilityMode } from "./keyboard/actions/utilityActions";
import { executeHostCommand, isHostCommand } from "./keyboard/toolbar/hostCommand";
import { KeyboardEditController } from "./keyboard/edit/EditController";
import { toolbarItemsForIds } from "./keyboard/toolbar/toolCatalog";
import { resolveBackspaceSwipeUp, spaceActionMap } from "./keyboard/actions/specialKeyActions";
import {
  stepSizeForSpaceDragMode,
  type SpaceDragMode
} from "./keyboard/input/SpaceDragController";
import {
  createKeyboardKeyCatalog,
  spaceKey,
  type KeyboardKeyCatalog
} from "./keyboard/layout/KeyCatalog";

const EXPANDED_CANDIDATE_BATCH = 32;
const EDIT_EFFECTS = { clipboardText: recordClipboardText } as const;

function keyboardBackgroundStyle(style: SkinShapeStyle): SkinShapeStyle {
  if (typeof style !== "string") return "clear";
  const match = style.match(/^rgba\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/i);
  if (!match) {
    // Material styles (for example iOS 26's regularMaterial) should continue
    // inheriting the native host surface instead of reintroducing a hard seam.
    return "clear";
  }
  const transparent = `rgba(${match[1]},${match[2]},${match[3]},0)`;
  return {
    gradient: [
      { color: transparent, location: 0 },
      { color: style, location: 0.12 },
      { color: style, location: 1 }
    ],
    startPoint: { x: 0.5, y: 0 },
    endPoint: { x: 0.5, y: 1 }
  };
}

// Keep the platform's own traits hook and its focus/selection lifecycle,
// but only deliver meaningful layout changes to the whole keyboard tree.
function HostTraitsObserver(props: { onChange: (next: HostTraits) => void }) {
  const traits = projectHostTraits(CustomKeyboard.useTraits());
  useEffect(() => { props.onChange(traits); }, [traits.kind, traits.returnKeyType]);
  return <EmptyView />;
}

// Idle definitions keep the nine-key "0" swipe and the numeric space label.
const idleSpace = { compositionActive: false, candidateCount: 0, t9: false };
const qwertySpace = spaceKey("space", true, idleSpace);
const numericSpace = spaceKey("numeric-space", false, idleSpace);
const t9Space = spaceKey("t9-space", true, { ...idleSpace, t9: true });

type CompositionKeyProps = Parameters<typeof KeyView>[0] & {
  store: CandidateViewStore;
  returnKeyType: string;
  nineKey?: boolean;
  onSpaceDrag?: (steps: number, mode: SpaceDragMode) => void;
};

// Return only tracks the composition boundary. Space also needs the
// 0/1/2/3+ action thresholds. Idle and composing with no candidates differ.
function CompositionKey({ store, returnKeyType, nineKey, onSpaceDrag, ...props }: CompositionKeyProps) {
  const space = props.definition.semantic.kind === "space";
  function project(view: CandidateViewSnapshot) {
    if (!view.compositionActive) return -1;
    return space ? Math.min(3, view.candidates.length) : 0;
  }
  const [count, setCount] = useState(() => project(store.getSnapshot()));
  useEffect(() => {
    let previous = count;
    function update(view: CandidateViewSnapshot) {
      const next = project(view);
      if (next === previous) return;
      previous = next;
      setCount(next);
    }
    const unsubscribe = store.subscribe(update);
    update(store.getSnapshot());
    return unsubscribe;
  }, [store, space]);

  const active = count >= 0;
  if (!space || !onSpaceDrag) {
    return <KeyView {...props} definition={hostReturnKey(props.definition, returnKeyType, active)} />;
  }
  const mode: SpaceDragMode = count > 0 ? "candidate" : "cursor";
  const definition = active ? {
    ...props.definition,
    actions: spaceActionMap({ compositionActive: true, candidateCount: count, t9: nineKey === true })
  } : props.definition;
  return <KeyView {...props} definition={definition} horizontalDrag={{
    stepSize: stepSizeForSpaceDragMode(mode),
    onSteps: (steps) => dispatchKeyboardAction(() => onSpaceDrag(steps, mode))
  }} />;
}

function KeyboardRoot(props: {
  initialSettings: ReturnType<typeof readKeyboardRuntimeSettings>;
  layouts: KeyboardSurfaceLayouts;
  initialRequestedHeight: number;
  initialHostTraits: HostTraits;
  skin: KeyboardSkin;
  startupTrace: StartupTrace | null;
  initialSchemaPrefetch: InitialSchemaPrefetch;
}) {
  const startupRenderMarked = useRef<"new" | "started" | "done">("new");
  if (startupRenderMarked.current === "new") {
    startupRenderMarked.current = "started";
    props.startupTrace?.mark("ui.root.render.begin");
  }
  const skin = props.skin;
  const colorScheme = useColorScheme();
  const effectiveScheme = resolveEffectiveColorScheme(colorScheme === "dark" ? "dark" : "light");
  const colors = effectiveScheme === "dark" ? skin.dark : skin.light;
  const metricsResolverRef = useRef<ReturnType<typeof createKeyboardMetricsResolver> | null>(null);
  if (!metricsResolverRef.current) metricsResolverRef.current = createKeyboardMetricsResolver();
  const engineRef = useRef<RimeEngine | null>(null);
  // Tool sessions are created only by explicit feature gestures. The main
  // session and its pending composition are parked, not used as tool state.
  const utilityRef = useRef<{
    session: WanxiangUtilitySession;
    origin: SurfaceLayerId;
    numericOrigin?: "main" | "symbols";
    before: string | null;
    after: string | null;
    selected: string | null;
    shifted: boolean;
    capsLocked: boolean;
    lastShiftTapAt: number;
  } | null>(null);
  const [utilityOpen, setUtilityOpen] = useState(false);
  const touchDiagnosticsRef = useRef<T9ProbeDiagnostics | null>(null);
  const [inputDiagnosticsEnabled, setInputDiagnosticsEnabled] = useState(false);
  const controllerRef = useRef<InputController | null>(null);
  const rimeFailedRef = useRef(false);
  const startupInputRef = useRef<StartupInputBuffer | null>(null);
  if (!startupInputRef.current) startupInputRef.current = new StartupInputBuffer();
  const startupInput = startupInputRef.current;
  function cancelStartupInput() {
    if (startupInput.active) {
      clearKeyboardActionQueue();
      startupInput.cancel();
      firstInputBeforeReadyRef.current = false;
    }
  }
  const candidateStoreRef = useRef<CandidateViewStore | null>(null);
  if (!candidateStoreRef.current) candidateStoreRef.current = new CandidateViewStore();
  const candidateStore = candidateStoreRef.current;
  const t9PinyinStoreRef = useRef<T9PinyinViewStore | null>(null);
  if (!t9PinyinStoreRef.current) t9PinyinStoreRef.current = new T9PinyinViewStore();
  const t9PinyinStore = t9PinyinStoreRef.current;
  const editControllerRef = useRef<KeyboardEditController | null>(null);
  if (!editControllerRef.current) editControllerRef.current = new KeyboardEditController();
  const editController = editControllerRef.current;
  const markedTextActiveRef = useRef(false);
  const lastT9ActiveRef = useRef(false);

  const initialSettings = props.initialSettings;
  const showToolbar = initialSettings.showToolbar;
  const [selection, setSelection] = useState<LayoutSelection>(() => ({
    chineseLayout: initialSettings.chineseLayout,
    preferredSchemaId: initialSettings.schemes[initialSettings.chineseLayout],
    revision: initialSettings.revision
  }));
  const keyFacePreferences = initialSettings.keyFacePreferences;
  const feedbackRef = useRef({ revision: initialSettings.revision,
    hapticsEnabled: initialSettings.hapticsEnabled, keyPopupEnabled: initialSettings.keyPopupEnabled });
  const [keyPopupEnabled, setKeyPopupEnabled] = useState(initialSettings.keyPopupEnabled);

  const toolbarItemsRef = useRef<ReturnType<typeof toolbarItemsForIds> | null>(null);
  if (!toolbarItemsRef.current) {
    toolbarItemsRef.current = toolbarItemsForIds(initialSettings.toolbarItems);
  }
  const toolbarItems = toolbarItemsRef.current;

  const catalogRevisionRef = useRef(initialSettings.actionRevision);
  const [keyCatalog, setKeyCatalog] = useState<KeyboardKeyCatalog>(() =>
    createKeyboardKeyCatalog(initialSettings.actionPreferences, initialSettings.t9CustomKey));
  const [ready, setReady] = useState(false);
  // Diagnostic-only timestamp for the first Rime-bound tap before setup ends.
  const firstInputBeforeReadyRef = useRef(false);
  const activeStartupTraceRef = useRef(props.startupTrace);
  const [error, setError] = useState<string | null>(null);
  const [hostTraits, setHostTraits] = useState(props.initialHostTraits);
  const hostTraitsRef = useRef(hostTraits);
  function syncHostTraits(next: HostTraits) {
    if (sameHostTraits(hostTraitsRef.current, next)) return;
    if (hostTraitsRef.current.kind !== next.kind) cancelStartupInput();
    hostTraitsRef.current = next;
    setHostTraits(next);
  }
  const hostKind = hostTraits.kind;
  const appliedHostKindRef = useRef(hostKind);
  const [hostAscii, setHostAscii] = useState(hostKind === "ascii");
  const hostAsciiRef = useRef(hostKind === "ascii");
  const [rimeAsciiMode, setAsciiMode] = useState(false);
  const rimeAsciiModeRef = useRef(false);
  function syncAsciiMode(next: boolean) {
    if (rimeAsciiModeRef.current === next) return;
    rimeAsciiModeRef.current = next;
    setAsciiMode(next);
  }
  const asciiMode = hostAscii || rimeAsciiMode;
  const [shifted, setShifted] = useState(false);
  const shiftedRef = useRef(false);
  const [capsLocked, setCapsLocked] = useState(false);
  const capsLockedRef = useRef(false);
  const lastShiftTapRef = useRef(0);
  const [surfaceLayer, setSurfaceLayer] = useState<SurfaceLayerId>(hostKind === "numeric" ? "numeric" : "main");
  // A host-selected numeric field has no prior keyboard to return to.
  const numericOriginRef = useRef<"main" | "symbols" | undefined>(undefined);
  const effectiveLayout = asciiMode ? "qwerty" : selection.chineseLayout;
  const [layouts, setLayouts] = useState(props.layouts);
  const geometryRevisionRef = useRef(initialSettings.geometryRevision);
  const heightOverrideRef = useRef(initialSettings.layoutPreferences.keyboardTotalHeightOverride);
  const surfaceLayout = keyboardLayoutForSurface(layouts, effectiveLayout, surfaceLayer);
  const requestedHeightRef = useRef(props.initialRequestedHeight);
  useEffect(() => {
    // Layout/mode changes only, never per character/candidate or scroll.
    if (requestedHeightRef.current === surfaceLayout.requestedHeight) return;
    requestedHeightRef.current = surfaceLayout.requestedHeight;
    try { CustomKeyboard.requestHeight(surfaceLayout.requestedHeight); } catch {}
  }, [surfaceLayout.requestedHeight]);
  const [symbolCategory, setSymbolCategory] = useState("recent");
  const [recentSymbols, setRecentSymbols] = useState<string[]>([]);
  const [auxiliarySurface, setAuxiliarySurface] = useState<AuxiliarySurfaceId | null>(null);
  // Updated before host callbacks. The candidate store publishes UI state
  // after the host write. Only subscribed keys need these updates.
  const compositionActiveRef = useRef(false);
  const [candidateExpanded, setCandidateExpanded] = useState(false);
  const [expandedCandidates, setExpandedCandidates] = useState<CandidateEntry[]>([]);
  const [expandedHasMore, setExpandedHasMore] = useState(false);
  const [expandedRevision, setExpandedRevision] = useState(-1);
  const expandedDirtyRef = useRef(false);
  const expandedLoadLimitRef = useRef(EXPANDED_CANDIDATE_BATCH);
  const expandedLoadTriggerCountRef = useRef(-1);

  function applyPendingHostKind() {
    const kind = hostTraitsRef.current.kind;
    if (appliedHostKindRef.current === kind || compositionActiveRef.current || engineRef.current?.hasComposition()) return;
    appliedHostKindRef.current = kind;
    const nextAscii = kind === "ascii";
    hostAsciiRef.current = nextAscii;
    setHostAscii(nextAscii);
    numericOriginRef.current = undefined;
    setSurfaceLayer(kind === "numeric" ? "numeric" : "main");
    setAuxiliarySurface(null);
    resetExpandedCandidates();
    shiftedRef.current = false;
    capsLockedRef.current = false;
    lastShiftTapRef.current = 0;
    setShifted(false);
    setCapsLocked(false);
  }
  useEffect(() => { applyPendingHostKind(); }, [hostKind]);

  const syncRef = useRef<ReturnType<typeof createLayoutSync> | null>(null);
  if (!syncRef.current) {
    syncRef.current = createLayoutSync(selection, () => {
      const snapshot = readKeyboardSettingsSnapshot();
      if (!snapshot) return null;
      const { chineseLayout, schemes, feedbackPreferences } = snapshot.settings;
      if (snapshot.geometryRevision > geometryRevisionRef.current) {
        geometryRevisionRef.current = snapshot.geometryRevision;
        const next = snapshot.settings.layoutPreferences.keyboardTotalHeightOverride;
        if (heightOverrideRef.current !== next) {
          heightOverrideRef.current = next;
          setLayouts(resolveKeyboardSurfaceLayouts(snapshot.settings.layoutPreferences, skin.layoutDefaults));
        }
      }
      if (snapshot.actionRevision > catalogRevisionRef.current) {
        catalogRevisionRef.current = snapshot.actionRevision;
        const custom = snapshot.settings.t9CustomKeyPreferences;
        setKeyCatalog(createKeyboardKeyCatalog(snapshot.settings.actionPreferences, {
          label: custom.label, command: resolveT9CustomKeyCommandValue(custom)
        }));
      }
      if (snapshot.revision >= feedbackRef.current.revision) {
        const popupChanged = feedbackRef.current.keyPopupEnabled !== feedbackPreferences.keyPopupEnabled;
        feedbackRef.current = { revision: snapshot.revision, ...feedbackPreferences };
        if (popupChanged) setKeyPopupEnabled(feedbackPreferences.keyPopupEnabled);
      }
      return { chineseLayout, preferredSchemaId: schemes[chineseLayout], revision: snapshot.revision };
    }, () => compositionActiveRef.current || Boolean(engineRef.current?.hasComposition()), setSelection);
  }
  const sync = syncRef.current;
  useEffect(() => {
    const onHostWillChange = () => { if (!controllerRef.current) cancelStartupInput(); };
    const onHostChange = () => {
      onHostWillChange();
      const tool = utilityRef.current;
      if (tool && ((CustomKeyboard.textBeforeCursor ?? null) !== tool.before ||
          (CustomKeyboard.textAfterCursor ?? null) !== tool.after ||
          (CustomKeyboard.selectedText ?? null) !== tool.selected)) {
        // Never restore pending composition or utility output in another
        // document/selection after the application changes the caret.
        closeUtility(undefined, false);
      }
      const view = candidateStore.getSnapshot();
      const anchor = view.candidates[view.candidates.length - 1]?.continuationAfter;
      if (anchor) {
        const before = CustomKeyboard.textBeforeCursor;
        if (typeof before === "string" && !before.endsWith(anchor)) {
          candidateStore.publish([], 0, false);
          resetExpandedCandidates();
        }
      }
      sync.hostEvent();
    };
    CustomKeyboard.addListener("textWillChange", onHostWillChange);
    CustomKeyboard.addListener("selectionWillChange", onHostWillChange);
    CustomKeyboard.addListener("textDidChange", onHostChange);
    CustomKeyboard.addListener("selectionDidChange", onHostChange);
    return () => {
      CustomKeyboard.removeListener("textWillChange", onHostWillChange);
      CustomKeyboard.removeListener("selectionWillChange", onHostWillChange);
      CustomKeyboard.removeListener("textDidChange", onHostChange);
      CustomKeyboard.removeListener("selectionDidChange", onHostChange);
    };
  }, []);

  // Stores and the edit controller live for the view, across Rime sessions.
  useEffect(() => () => {
    candidateStore.dispose();
    t9PinyinStore.dispose();
    editController.dispose();
    disposeKeyboardHaptics();
  }, []);

  const firstSession = useRef(true);
  if (startupRenderMarked.current === "started") {
    props.startupTrace?.mark("ui.root.hooksReady");
    startupRenderMarked.current = "done";
  }
  useEffect(() => {
    let disposed = false;
    const { chineseLayout, preferredSchemaId } = selection;
    const initialSchemaPrefetch = firstSession.current ? props.initialSchemaPrefetch : undefined;
    const startupTrace = firstSession.current ? props.startupTrace : createStartupTrace();
    activeStartupTraceRef.current = startupTrace;
    if (!firstSession.current) firstInputBeforeReadyRef.current = false;
    startupTrace?.setLayout(chineseLayout);
    startupTrace?.mark("ui.effect.begin");
    if (!firstSession.current) {
      setUtilityOpen(false);
      clearKeyboardActionQueue();
      rimeFailedRef.current = false;
      lastT9ActiveRef.current = false;
      setError(null);
      setReady(false);
      syncAsciiMode(false);
      numericOriginRef.current = undefined;
      setSurfaceLayer(appliedHostKindRef.current === "numeric" ? "numeric" : "main");
      setAuxiliarySurface(null);
      resetExpandedCandidates();
      compositionActiveRef.current = false;
      candidateStore.publish([], 0, false, true);
      t9PinyinStore.publish({
        options: [], selected: [], partial: "", compositionActive: false,
        canUndo: false, revision: candidateStore.getSnapshot().revision
      });
    }
    firstSession.current = false;
    const currentDiagnostics = touchDiagnosticsRef.current;
    if (currentDiagnostics && !currentDiagnostics.isCurrent()) currentDiagnostics.dispose();
    const t9ProbeDiagnostics = currentDiagnostics?.isCurrent()
      ? currentDiagnostics : createT9ProbeDiagnostics();
    touchDiagnosticsRef.current = t9ProbeDiagnostics;
    setInputDiagnosticsEnabled(Boolean(t9ProbeDiagnostics));

    void prepareKeyboardRimeRuntime({
      chineseLayout,
      preferredSchemaId,
      isCancelled: () => disposed,
      initialSchemaPrefetch,
      startupTrace
    })
      .then((engine) => {
        if (disposed) {
          engine.close();
          return;
        }
        engineRef.current = engine;
        if (touchDiagnosticsRef.current) {
          try { touchDiagnosticsRef.current.setRimeVersion(Rime.version); } catch {}
        }
        engine.setT9ProbeObserver(chineseLayout === "t9" && touchDiagnosticsRef.current
          ? (timing) => touchDiagnosticsRef.current?.record(timing) : null);
        controllerRef.current = new InputController(engine);
        rimeFailedRef.current = false;
        syncAsciiMode(engine.asciiMode);
        setReady(true);
        startupTrace?.mark("ui.readyRequested");
        publish(engine.peek());
        startupTrace?.mark("ui.firstPublished");
        // Persist the opt-in trace only AFTER releasing queued input; its one
        // synchronous write must not sit between session readiness and replay.
        if (startupTrace && startupInput.active) {
          startupTrace.mark("input.replayBegin");
          let first = true;
          startupInput.drain(cmd => {
            dispatch(cmd, true);
            if (first) { first = false; startupTrace.mark("input.firstReplayReturned"); }
          });
          startupTrace.mark("input.replayDrained");
        } else startupInput.drain(cmd => dispatch(cmd, true));
        startupTrace?.finish("ready");
      })
      .catch((error) => {
        if (!disposed) {
          cancelStartupInput();
          rimeFailedRef.current = true;
          syncAsciiMode(true);
          setError("Rime 启动失败，已切换基础英文输入：" + ((error as Error)?.message ?? String(error)));
          startupTrace?.finish("error");
        }
      });

    return () => {
      disposed = true;
      cancelStartupInput();
      startupTrace?.finish("cancelled");
      controllerRef.current = null;
      touchDiagnosticsRef.current?.dispose();
      touchDiagnosticsRef.current = null;
      try { utilityRef.current?.session.close(); } catch {}
      utilityRef.current = null;
      try { engineRef.current?.close(); } catch {}
      engineRef.current = null;
      if (markedTextActiveRef.current) {
        try { CustomKeyboard.unmarkText(); } catch {}
        markedTextActiveRef.current = false;
      }
      clearKeyboardActionQueue();
    };
  }, [selection]);


  function openAuxiliarySurface(surface: AuxiliarySurfaceId) {
    if (engineRef.current?.hasComposition()) return;
    resetExpandedCandidates();
    setAuxiliarySurface(surface);
  }

  function closeAuxiliarySurface() {
    setAuxiliarySurface(null);
  }

  function resetExpandedCandidates() {
    if (expandedDirtyRef.current) {
      expandedDirtyRef.current = false;
      setCandidateExpanded(false);
      setExpandedCandidates([]);
      setExpandedHasMore(false);
    }
    expandedLoadLimitRef.current = EXPANDED_CANDIDATE_BATCH;
    expandedLoadTriggerCountRef.current = -1;
  }

  function publishUtility(more = false) {
    const tool = utilityRef.current;
    if (!tool) return;
    const view = tool.session.view(more);
    compositionActiveRef.current = true;
    if (more) {
      const previous = candidateStore.getSnapshot();
      candidateStore.extendUtilityPage(previous.revision, previous.candidates.length, view.candidates, view.hasMore);
    } else {
      candidateStore.publish(view.candidates, 0, true, false, view.inputKey, view.hasMore, view.label);
    }
  }

  function closeUtility(result?: string, restore = true) {
    const tool = utilityRef.current;
    if (!tool) return;
    utilityRef.current = null;
    setUtilityOpen(false);
    tool.session.close();
    numericOriginRef.current = tool.numericOrigin;
    shiftedRef.current = tool.shifted;
    capsLockedRef.current = tool.capsLocked;
    lastShiftTapRef.current = tool.lastShiftTapAt;
    setShifted(tool.shifted);
    setCapsLocked(tool.capsLocked);
    setSurfaceLayer(tool.origin);
    resetExpandedCandidates();
    const engine = engineRef.current;
    if (!engine) {
      candidateStore.publish([], 0, false);
      compositionActiveRef.current = false;
      return;
    }
    if (!restore) {
      // Dismissing/switching away from the keyboard must not restore a
      // parked main preedit as committed host text.
      engine.clearComposition();
      compositionActiveRef.current = false;
      candidateStore.publish([], 0, false);
      return;
    }
    if (result) insertHostText(result);
    // Resume the unchanged normal session after the explicitly inserted
    // result (or with no document edit on cancellation).
    publish(engine.peek());
  }

  function openUtility(mode: UtilityMode): boolean {
    const engine = engineRef.current;
    if (!engine || hostAsciiRef.current || engine.asciiMode || selection.chineseLayout !== "qwerty") return false;
    const schema = engine.currentSchemaId;
    // The shortcut/prefix and native result contracts were verified against
    // the shipped Lite schema. Leave unrelated installed schemas untouched.
    if (schema !== "wanxiang_lite") return false;
    const parked = utilityRef.current;
    let isolated: RimeEngine | undefined;
    let session: WanxiangUtilitySession;
    try {
      const native = new Rime.Session();
      isolated = new RimeEngine(native);
      if (!isolated.selectSchema(schema)) throw new Error("Utility schema unavailable");
      native.setOption("ascii_mode", false);
      session = new WanxiangUtilitySession(mode, isolated);
    } catch {
      isolated?.close();
      return true; // A failed tool activation is not literal input.
    }
    if (parked) {
      parked.session.close();
      utilityRef.current = { ...parked, session };
      setSurfaceLayer(mode.numeric ? "numeric" : "main");
      resetExpandedCandidates();
      publishUtility();
      return true;
    }
    if (markedTextActiveRef.current) {
      sync.noteLocalEdit();
      // Suspend visible normal composition without committing it. The
      // normal Rime session retains the original input, menu and cursor.
      markedTextActiveRef.current = applyRimeHostText({
        snapshot: { context: null, commit: null }, visiblePreedit: "", cursor: 0,
        markedTextActive: true, insertCommittedText: insertHostText, host: CustomKeyboard
      });
    }
    utilityRef.current = { session, origin: surfaceLayer, numericOrigin: numericOriginRef.current,
      before: CustomKeyboard.textBeforeCursor ?? null, after: CustomKeyboard.textAfterCursor ?? null,
      selected: CustomKeyboard.selectedText ?? null, shifted: shiftedRef.current,
      capsLocked: capsLockedRef.current, lastShiftTapAt: lastShiftTapRef.current };
    numericOriginRef.current = undefined;
    shiftedRef.current = false;
    capsLockedRef.current = false;
    lastShiftTapRef.current = 0;
    setShifted(false);
    setCapsLocked(false);
    setUtilityOpen(true);
    setSurfaceLayer(mode.numeric ? "numeric" : "main");
    resetExpandedCandidates();
    publishUtility();
    return true;
  }

  function chooseUtilityCandidate(index: number) {
    const tool = utilityRef.current;
    const entry = candidateStore.getSnapshot().candidates.find(item => item.originalIndex === index);
    if (!tool || !entry) return;
    const result = tool.session.choose(entry);
    if (result !== null) closeUtility(result);
    else closeUtility();
  }

  function dispatchUtility(command: KeyboardCommand): boolean {
    const tool = utilityRef.current;
    if (!tool) return false;
    switch (command.type) {
      case "character":
      case "insertDirect":
      case "insertLiteral":
      case "rimeText": {
        if (command.type === "insertLiteral" && command.text === "=" &&
            tool.session.mode.kind === "calculator") {
          const highlighted = candidateStore.getSnapshot().candidates[0];
          if (highlighted) chooseUtilityCandidate(highlighted.originalIndex);
          return true;
        }
        let text = command.type === "character" && (shiftedRef.current || capsLockedRef.current)
          ? command.text.toUpperCase() : command.text;
        if (tool.session.mode.kind === "calculator") text = text.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
        if (tool.session.type(text)) publishUtility();
        else closeUtility();
        if (command.type === "character" && shiftedRef.current && !capsLockedRef.current) {
          shiftedRef.current = false;
          setShifted(false);
        }
        return true;
      }
      case "space":
      case "return": {
        const highlighted = candidateStore.getSnapshot().candidates[0];
        // Do not ask Rime to commit raw input or select the bare prefix.
        if (highlighted) chooseUtilityCandidate(highlighted.originalIndex);
        return true;
      }
      case "selectCandidateOnPage": {
        const entry = candidateStore.getSnapshot().candidates[command.index];
        if (entry) chooseUtilityCandidate(entry.originalIndex);
        return true;
      }
      case "backspace":
        // Reaching an empty utility is not an implicit exit. A held
        // backspace repeats; closing here would let its next repeat erase
        // the parked ordinary composition or previously committed text.
        if (tool.session.backspace()) publishUtility();
        return true;
      case "backspaceSwipeUp":
      case "clearComposition":
        closeUtility();
        return true;
      case "setSurface":
        return false;
      case "toggleShift":
        // The isolated tool, not the suspended normal preedit, owns this key.
        shiftedRef.current = !shiftedRef.current;
        capsLockedRef.current = false;
        setShifted(shiftedRef.current);
        setCapsLocked(false);
        return true;
      case "toggleAscii":
      case "nextKeyboard":
      case "keyboardHome":
        closeUtility(undefined, false);
        return false;
      default:
        // An explicit host action leaves the utility before touching the app.
        closeUtility(undefined, false);
        return false;
    }
  }

  function publish(snapshot: RimeSnapshot, finalStep = true, continuedText = "") {
    const engine = engineRef.current;
    // The nine-key bridge is only part of the selected nine-key layout.
    // A 26-key publish does not need another schema/status read before
    // host text. Its mode still gets sampled once after the host write.
    const t9Layout = selection.chineseLayout === "t9";
    const engineAsciiBefore = engine && t9Layout ? engine.asciiMode : undefined;
    const t9Active = Boolean(t9Layout && engine && !hostAsciiRef.current &&
      !engineAsciiBefore && engine.isT9BridgeTargetSchema());
    // F23 may reconcile constraints and refresh Rime's menu. Publish only
    // the final context, preserving the commit already drained by the mutation.
    // Probe after real composition changes, including the transition back to
    // idle (which clears bridge constraints). Idle-to-idle needs no Lua work.
    const needsProbe = Boolean(finalStep && t9Active && engine &&
      (!lastT9ActiveRef.current || snapshot.context?.preedit || t9PinyinStore.getSnapshot().compositionActive));
    if (finalStep) lastT9ActiveRef.current = t9Active;
    const t9State = needsProbe && engine ? engine.queryT9PinyinState() : null;
    const t9Options = t9State?.options ?? [];
    const context = needsProbe && engine ? engine.peek().context : snapshot.context;
    snapshot = { context, commit: snapshot.commit };
    const nextPreedit = context?.preedit ?? "";
    // Idle-to-idle publish (English typing, idle space/backspace): no commit,
    // no preedit, no marked text, empty candidate/T9 stores and root states
    // already idle. Store publishes, host-text writes and same-value state
    // sets would all be no-ops; skip them and only sync ascii mode.
    const idleNoop = Boolean(finalStep && !continuedText && !snapshot.commit && !nextPreedit && !context?.menu?.candidates?.length &&
      !markedTextActiveRef.current && !candidateExpanded &&
      !compositionActiveRef.current &&
      candidateStore.getSnapshot().candidates.length === 0 &&
      !t9PinyinStore.getSnapshot().compositionActive);
    const nextCompositionActive = Boolean(nextPreedit);
    if (finalStep) compositionActiveRef.current = nextCompositionActive;
    // Preserve Rime's final snapshot while delivering marked text before
    // candidate/root UI work. Host callbacks consult the composition ref above.
    try {
      if (!idleNoop) {
        const visiblePreedit = finalStep && t9Active
          ? t9DisplayedPreedit(nextPreedit, t9Options)
          : nextPreedit;
        const diagnostics = touchDiagnosticsRef.current;
        const hasHostWrite = Boolean(snapshot.commit || visiblePreedit || markedTextActiveRef.current);
        if (hasHostWrite) {
          sync.noteLocalEdit();
          diagnostics?.markHostRequest();
          if (snapshot.commit) diagnostics?.recordActivity("hostTextRequests");
          if (visiblePreedit || markedTextActiveRef.current) diagnostics?.recordActivity("hostPreeditRequests");
        }
        const hostStarted = diagnostics && hasHostWrite ? t9ProbeNow() : 0;
        markedTextActiveRef.current = applyRimeHostText({
          snapshot,
          visiblePreedit,
          cursor: displayedPreeditCursor(
            visiblePreedit,
            context?.cursorPos ?? visiblePreedit.length
          ),
          markedTextActive: markedTextActiveRef.current,
          insertCommittedText: (text) => editController.insertTextReplacingSelectAll(text),
          host: CustomKeyboard
        });
        if (diagnostics && hasHostWrite) diagnostics.recordStage("hostWrite", t9ProbeNow() - hostStarted);
      }
    } finally {
      if (finalStep && !idleNoop) {
        const diagnostics = touchDiagnosticsRef.current;
        const uiStarted = diagnostics ? t9ProbeNow() : 0;
        let nextCandidates = currentPageEntries(context);
        const committedText = snapshot.commit || continuedText;
        if (committedText && !nextPreedit && !t9Layout && !hostAsciiRef.current &&
            nextCandidates.length < 5 && (!nextCandidates.length ||
              (context?.menu?.isLastPage && !context.menu.pageNo)) && engine?.allowsLitePostPrediction) {
          // Keep native indices and ordering. Only supplement a complete, short menu.
          const offline = postCommitEntries(committedText, () => CustomKeyboard.textBeforeCursor);
          if (!nextCandidates.length) nextCandidates = offline;
          else {
            for (const entry of offline) {
              if (nextCandidates.some(item => item.candidate.text === entry.candidate.text)) continue;
              nextCandidates.push(entry);
              if (nextCandidates.length === 5) break;
            }
          }
        }
        // Keep Rime's first page on the typing path, including idle native
        // predictions. Scrolling requests bounded batches without committing.
        candidateStore.publish(nextCandidates, Math.max(0, context?.menu?.highlightedIndex ?? 0),
          nextCompositionActive, !t9Layout && Boolean(committedText), nextPreedit,
          nextCandidates.length > 0 && context?.menu?.isLastPage === false &&
          (nextCompositionActive || (!t9Layout && !hostAsciiRef.current && !context.menu.pageNo)));

        if (t9Layout || t9PinyinStore.getSnapshot().compositionActive) {
          const active = Boolean(t9Active && nextPreedit);
          const constraints = active && engine
            ? t9State?.constraints ?? engine.readT9Constraints()
            : { selected: [], partial: "" };
          t9PinyinStore.publish({
            options: active ? t9Options : [],
            ...constraints,
            compositionActive: active,
            // A verified F27 capability is already cached by probeT9Bridge.
            canUndo: Boolean(active && engine?.supportsT9ConstraintUndo()),
            revision: candidateStore.getSnapshot().revision
          });
        }

        if (!nextPreedit || candidateExpanded || expandedDirtyRef.current) resetExpandedCandidates();
        if (diagnostics) diagnostics.recordStage("candidateUI", t9ProbeNow() - uiStarted);
      }
      // Flush a deferred focus change even when a new session opens idle.
      if (finalStep && !nextPreedit && appliedHostKindRef.current !== hostTraitsRef.current.kind) {
        applyPendingHostKind();
      }
    }
    if (finalStep && engine) syncAsciiMode(engineAsciiBefore ?? engine.asciiMode);
    if (finalStep && !nextPreedit) sync.idle();
  }

  function insertHostText(text: string) {
    sync.noteLocalEdit();
    const diagnostics = touchDiagnosticsRef.current;
    diagnostics?.markHostRequest();
    diagnostics?.recordActivity("hostTextRequests");
    const started = diagnostics ? t9ProbeNow() : 0;
    editController.insertTextReplacingSelectAll(text);
    if (diagnostics) diagnostics.recordStage("hostWrite", t9ProbeNow() - started);
  }

  function dispatch(command: KeyboardCommand, replaying = false) {
    const recorder = touchDiagnosticsRef.current;
    if (!replaying) {
      if (command.type === "space") recorder?.markSpaceCommand();
      recorder?.recordActivity("commands");
      if (command.type === "character") recorder?.recordActivity("characterCommands");
    }
    // Host navigation or an explicit host edit invalidates an unpublished
    // composition. It must never replay after the cursor or document changed.
    if (!controllerRef.current && isHostCommand(command)) cancelStartupInput();
    if (!controllerRef.current && !rimeFailedRef.current && !isHostCommand(command) &&
        command.type !== "setSurface" && command.type !== "openClipboardHistory" &&
        command.type !== "openCommonPhrases" && command.type !== "selectCandidateOnPage" &&
        startupInput.offer(command, hostAsciiRef.current)) {
      if (!firstInputBeforeReadyRef.current) {
        firstInputBeforeReadyRef.current = true;
        activeStartupTraceRef.current?.mark("input.firstBeforeReady");
      }
      return;
    }
    const utility = utilityForCommand(command);
    if (utility && openUtility(utility)) return;
    if (utilityRef.current && dispatchUtility(command)) return;
    if (command.type === "openClipboardHistory") {
      openAuxiliarySurface("clipboard");
      return;
    }
    if (command.type === "openCommonPhrases") {
      openAuxiliarySurface("commonPhrases");
      return;
    }
    if (command.type === "setSurface") {
      setAuxiliarySurface(null);
      if (command.surface === "symbols") setSymbolCategory("recent");
      if (command.surface === "numeric" && surfaceLayer !== "numeric") numericOriginRef.current = surfaceLayer;
      setSurfaceLayer(command.surface);
      return;
    }
    if (command.type === "selectCandidateOnPage") {
      const engine = engineRef.current;
      if (engine) publish(engine.selectCandidateOnCurrentPage(command.index));
      return;
    }
    if (command.type === "backspaceSwipeUp") {
      dispatch(resolveBackspaceSwipeUp(Boolean(engineRef.current?.hasComposition())));
      return;
    }
    if (isHostCommand(command)) {
      return executeHostCommand(command, {
        edit: (editCommand) => editController.execute(editCommand, EDIT_EFFECTS),
        nextKeyboard: () => { try { CustomKeyboard.nextKeyboard(); } catch {} },
        dismissToHome: () => { try { CustomKeyboard.dismissToHome(); } catch {} }
      });
    }
    if (command.type === "insertLiteral" && surfaceLayer === "symbols") {
      setRecentSymbols((history) => rememberRecentSymbol(history, command.text));
    }
    // An explicit language-key press leaves host-only ASCII mode. Only
    // toggle the native session if it was itself in ASCII.
    if (command.type === "toggleAscii" && hostAsciiRef.current) {
      hostAsciiRef.current = false;
      setHostAscii(false);
      setSurfaceLayer("main");
      if (!engineRef.current?.asciiMode) {
        shiftedRef.current = false;
        capsLockedRef.current = false;
        lastShiftTapRef.current = 0;
        setShifted(false);
        setCapsLocked(false);
        return;
      }
    }
    const controller = controllerRef.current;
    if (!controller) {
      const handled = executeUnreadyInputFallback(command, rimeFailedRef.current || hostAsciiRef.current, {
        insertText: (text) => editController.insertTextReplacingSelectAll(text),
        deleteBackward: () => {
          if (!editController.consumeSelectionForDeletion()) CustomKeyboard.deleteBackward();
        }
      });
      if (handled && command.type === "insertLiteral" && command.returnTo) finishNumericShortcut(command.returnTo);
      return;
    }
    const diagnostics = touchDiagnosticsRef.current;
    const rimeStarted = diagnostics ? t9ProbeNow() : 0;
    const effect = controller.dispatch(command, {
      shifted: shiftedRef.current,
      capsLocked: capsLockedRef.current,
      lastShiftTapAt: lastShiftTapRef.current,
      forceAscii: hostAsciiRef.current,
      // Sample at dispatch, including queued startup input. No native read.
      composingChinese: compositionActiveRef.current && !hostAsciiRef.current,
      idleAsciiView: asciiMode && !markedTextActiveRef.current &&
        !compositionActiveRef.current && !candidateExpanded &&
        !candidateStore.getSnapshot().candidates.length && !t9PinyinStore.getSnapshot().compositionActive
    });
    if (diagnostics) diagnostics.recordStage("rimeDispatch", t9ProbeNow() - rimeStarted);
    if (effect.steps) {
      for (let index = 0; index < effect.steps.length; index++) {
        const step = effect.steps[index];
        if (step.insertText) insertHostText(step.insertText);
        publish(step.snapshot, index === effect.steps.length - 1);
      }
    } else if (effect.insertText) {
      insertHostText(effect.insertText);
    }
    if (effect.deleteBackward) {
      sync.noteLocalEdit();
      diagnostics?.markHostRequest();
      diagnostics?.recordActivity("hostDeleteRequests");
      const hostStarted = diagnostics ? t9ProbeNow() : 0;
      if (!editController.consumeSelectionForDeletion()) {
        const before = CustomKeyboard.textBeforeCursor ?? "";
        editController.rememberDeletedText(before.slice(-1));
        CustomKeyboard.deleteBackward();
      }
      if (diagnostics) diagnostics.recordStage("hostWrite", t9ProbeNow() - hostStarted);
    }
    if (effect.shifted !== shiftedRef.current) {
      shiftedRef.current = effect.shifted;
      setShifted(effect.shifted);
    }
    if (effect.capsLocked !== capsLockedRef.current) {
      capsLockedRef.current = effect.capsLocked;
      setCapsLocked(effect.capsLocked);
    }
    if (effect.lastShiftTapAt !== lastShiftTapRef.current) lastShiftTapRef.current = effect.lastShiftTapAt;
    if (command.type === "toggleAscii") setSurfaceLayer("main");
    // Shift/Caps modifies only keyboard-side state: Rime, its candidates and
    // host marked text have not changed. Avoid an extra T9 Lua probe and
    // native marked-text write on every Shift tap.
    if (effect.skipPublish) sync.idle();
    else if (!effect.steps && command.type !== "toggleShift") publish(effect.snapshot);
    if (command.type === "insertLiteral" && command.returnTo && (effect.insertText || effect.snapshot.commit)) {
      finishNumericShortcut(command.returnTo);
    }
  }

  function finishNumericShortcut(origin: "main" | "symbols") {
    if (numericOriginRef.current !== origin) return;
    setSurfaceLayer(current => current === "numeric" ? origin : current);
  }

  function moveSpaceDrag(steps: number, mode: "candidate" | "cursor") {
    if (utilityRef.current) return;
    const requested = Math.trunc(steps);
    if (requested === 0) return;

    if (mode === "candidate") {
      const engine = engineRef.current;
      if (!engine || !engine.hasComposition()) return;
      const result = engine.moveHighlightedCandidate(requested);
      if (result.movedSteps === 0) return;
      playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
      publish(result.snapshot);
      return;
    }

    // Never move the host cursor through a composition created by another
    // finger while this cursor gesture is in flight.
    if (engineRef.current?.hasComposition()) return;
    cancelStartupInput();
    const before = CustomKeyboard.textBeforeCursor ?? "";
    const after = CustomKeyboard.textAfterCursor ?? "";
    const available = requested < 0 ? before.length : after.length;
    const distance = Math.min(Math.abs(requested), available);
    if (distance <= 0) return;
    const actual = requested < 0 ? -distance : distance;
    editController.execute({ type: "moveCursor", offset: actual });
    playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
  }

  function executeKeyCommand(
    command: KeyboardCommand | KeyboardCommand[],
    options?: { feedback?: boolean; speculation?: TouchSpeculation }
  ) {
    if (Array.isArray(command)) {
      // Rollback and replacement form one queue entry: no later key can
      // interleave between them or be deleted by an older touch.
      dispatchKeyboardAction(() => {
        let pending: void | Promise<void> = undefined;
        for (const step of command) {
          pending = pending !== undefined ? pending.then(() => dispatch(step)) : dispatch(step);
        }
        return pending;
      }, options?.speculation);
    } else if (options?.speculation) dispatchKeyboardAction(() => dispatch(command), options.speculation);
    else dispatchKeyboardAction(() => dispatch(command));
    if (options?.feedback !== false) playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
  }

  function pressT9Pinyin(option: string, revision: number) {
    dispatchKeyboardAction(() => {
      const current = t9PinyinStore.getSnapshot();
      if (current.revision !== revision || candidateStore.getSnapshot().revision !== revision ||
          !current.compositionActive || !current.options.includes(option)) return;
      playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
      selectT9Pinyin(option);
    });
  }

  function undoT9Pinyin(revision: number) {
    dispatchKeyboardAction(() => {
      const current = t9PinyinStore.getSnapshot();
      const engine = engineRef.current;
      if (!engine || engine.asciiMode || !engine.isT9BridgeTargetSchema() ||
          current.revision !== revision || candidateStore.getSnapshot().revision !== revision ||
          (!current.partial && current.selected.length === 0)) return;
      const result = engine.undoT9Selection();
      if (result.consumed) {
        playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
        publish(result);
      }
    });
  }

  function pressRimeText(text: string) {
    playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
    dispatchKeyboardAction(() => insertRimeText(text));
  }

  function insertRimeText(text: string) {
    dispatch({ type: "rimeText", text });
  }

  function selectCandidate(index: number, revision: number) {
    dispatchKeyboardAction(() => {
      const engine = engineRef.current;
      const view = candidateStore.getSnapshot();
      if (!engine || revision !== view.revision) return;
      if (utilityRef.current) {
        playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
        chooseUtilityCandidate(index);
        return;
      }
      if (index < 0) {
        const entry = view.candidates.find((item) => item.originalIndex === index);
        if (!entry?.continuationAfter) return;
        const before = CustomKeyboard.textBeforeCursor;
        candidateStore.publish([], 0, false); // invalidate queued duplicate taps
        resetExpandedCandidates();
        if (!engine.allowsLitePostPrediction || hostAsciiRef.current || engine.hasComposition() ||
            (typeof before === "string" && !before.endsWith(entry.continuationAfter))) return;
        // A mixed panel still belongs to Rime. Dismiss that idle panel before
        // a direct host write so a subsequent space cannot select a stale word.
        if (view.candidates[0]?.originalIndex >= 0) {
          const cleared = engine.clearComposition();
          if (cleared.context?.preedit || cleared.context?.menu?.candidates?.length) {
            publish(cleared);
            return;
          }
        }
        playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
        insertHostText(entry.candidate.text);
        // The host write above is the only commit. A passive peek has no commit.
        publish(engine.peek(), true, entry.candidate.text);
        return;
      }
      const anchor = view.candidates[view.candidates.length - 1]?.continuationAfter;
      if (anchor) {
        const before = CustomKeyboard.textBeforeCursor;
        if (!engine.allowsLitePostPrediction || hostAsciiRef.current || engine.hasComposition() ||
            (typeof before === "string" && !before.endsWith(anchor))) {
          candidateStore.publish([], 0, false);
          resetExpandedCandidates();
          return;
        }
      }
      playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
      resetExpandedCandidates();
      publish(engine.selectCandidate(index));
    });
  }

  function dismissPostCommitSuggestions(revision: number) {
    dispatchKeyboardAction(() => {
      const engine = engineRef.current;
      const view = candidateStore.getSnapshot();
      if (utilityRef.current) {
        if (view.revision === revision) {
          closeUtility();
          playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
        }
        return;
      }
      if (selection.chineseLayout !== "qwerty" || hostAsciiRef.current ||
          view.revision !== revision || view.compositionActive || !view.candidates.length ||
          !engine || engine.asciiMode || engine.hasComposition()) return;
      if (!candidateStore.dismissIdleSuggestions(revision)) return;
      resetExpandedCandidates();
      // Only native entries have a live Rime panel. The existing cancellation
      // API clears it without committing text or changing prediction options.
      // If it stays idle and still reports old entries, the store suppresses
      // them until a genuinely new commit or composition.
      if (view.candidates.some(item => item.originalIndex >= 0)) engine.clearComposition();
      playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
    });
  }

  function selectT9Pinyin(option: string) {
    const engine = engineRef.current;
    if (!engine || hostAsciiRef.current || engine.asciiMode || !engine.isT9BridgeTargetSchema()) return;
    const result = engine.selectT9Pinyin(option);
    if (result.consumed) publish(result);
  }

  function candidateMenuStillMatches(engine: RimeEngine): boolean {
    const published = candidateStore.getSnapshot();
    const context = engine.peek().context;
    const live = currentPageEntries(context);
    return published.highlightedIndex === Math.max(0, context?.menu?.highlightedIndex ?? 0) &&
      live.length === published.nativeCount &&
      live.every((entry, index) => entry.originalIndex === published.candidates[index].originalIndex &&
        entry.candidate.text === published.candidates[index].candidate.text);
  }

  function loadMoreStripCandidates(revision: number, count: number, size = 12) {
    const engine = engineRef.current;
    const view = candidateStore.getSnapshot();
    if (!engine || candidateExpanded || expandedDirtyRef.current || !view.hasMore ||
        view.revision !== revision || view.candidates.length !== count) return;
    if (utilityRef.current) {
      publishUtility(true);
      return;
    }
    const batch = engine.collectCandidateBatch(count + size, count);
    if (!candidateMenuStillMatches(engine)) { publish(engine.peek()); return; }
    candidateStore.appendPage(revision, count, batch);
  }

  function openExpandedCandidates() {
    if (utilityRef.current) return false;
    const engine = engineRef.current;
    if (!engine) return false;
    const view = candidateStore.getSnapshot();
    if (selection.chineseLayout === "qwerty" && !hostAsciiRef.current && !engine.asciiMode && !view.compositionActive) return false;
    const batch = engine.collectCandidateBatch(EXPANDED_CANDIDATE_BATCH);
    if (!candidateMenuStillMatches(engine)) {
      resetExpandedCandidates();
      publish(engine.peek());
      return false;
    }
    expandedLoadLimitRef.current = EXPANDED_CANDIDATE_BATCH;
    expandedLoadTriggerCountRef.current = -1;
    expandedDirtyRef.current = true;
    setExpandedRevision(candidateStore.getSnapshot().revision);
    setExpandedCandidates(batch.items);
    setExpandedHasMore(batch.hasMore);
    return batch.items.length > 0;
  }

  function toggleCandidateExpanded() {
    if (candidateExpanded) {
      resetExpandedCandidates();
      return;
    }
    setCandidateExpanded(openExpandedCandidates());
  }

  function loadMoreExpandedCandidates(revision: number, expectedCount: number) {
    const engine = engineRef.current;
    if (!engine || !candidateExpanded || !expandedHasMore || revision !== expandedRevision ||
        expectedCount !== expandedCandidates.length ||
        expandedRevision !== candidateStore.getSnapshot().revision) return;
    const currentCount = expandedCandidates.length;
    if (expandedLoadTriggerCountRef.current === currentCount) return;
    expandedLoadTriggerCountRef.current = currentCount;

    const nextLimit = expandedLoadLimitRef.current + EXPANDED_CANDIDATE_BATCH;
    // Native Rime pages still need traversing, but avoid rebuilding all
    // previously rendered candidate wrappers on every incremental load.
    const batch = engine.collectCandidateBatch(nextLimit, currentCount);
    if (!candidateMenuStillMatches(engine)) {
      resetExpandedCandidates();
      publish(engine.peek());
      return;
    }
    expandedLoadLimitRef.current = nextLimit;
    const madeProgress = batch.items.length > 0;
    setExpandedHasMore(batch.hasMore && madeProgress);

    if (!madeProgress) return;
    setExpandedCandidates((previous) => [...previous, ...batch.items]);
  }

  function refreshInputDiagnostics() {
    const current = touchDiagnosticsRef.current;
    if (current?.isCurrent()) return;
    current?.dispose();
    const next = createT9ProbeDiagnostics();
    touchDiagnosticsRef.current = next;
    if (next) { try { next.setRimeVersion(Rime.version); } catch {} }
    setInputDiagnosticsEnabled(Boolean(next));
    engineRef.current?.setT9ProbeObserver(selection.chineseLayout === "t9" && next
      ? (timing) => touchDiagnosticsRef.current?.record(timing) : null);
  }

  function physicalTouchFeedback() {
    const enabled = feedbackRef.current.hapticsEnabled;
    const diagnostics = touchDiagnosticsRef.current;
    if (enabled && diagnostics) {
      diagnostics.markHapticRequest();
      diagnostics.recordActivity("hapticRequests");
      const started = t9ProbeNow();
      const returned = playKeyboardHaptic(true, true);
      const elapsed = t9ProbeNow() - started;
      if (returned) diagnostics.recordActivity("hapticNativeReturns");
      diagnostics.recordStage("hapticCall", elapsed);
    } else playKeyboardHaptic(enabled, true);
  }

  function dismissKeyboard() {
    cancelStartupInput();
    if (utilityRef.current) closeUtility(undefined, false);
    const view = candidateStore.getSnapshot();
    if (view.candidates[view.candidates.length - 1]?.continuationAfter) {
      candidateStore.publish([], 0, false);
      resetExpandedCandidates();
    }
    try {
      touchDiagnosticsRef.current?.flush();
      CustomKeyboard.dismiss();
      // iOS may keep the keyboard extension process alive after dismissing
      // its view. Release Core Haptics without waiting for an unmount event.
      disposeKeyboardHaptics();
    } catch {}
  }

  function renderKey(
    definition: KeyDefinition,
    width: number,
    metrics: KeyboardMetrics,
    hit?: Partial<HorizontalHitFrame & VerticalHitFrame>,
    gapLetterAt?: Parameters<typeof KeyView>[0]["gapLetterAt"]
  ) {
    const keyProps: Parameters<typeof KeyView>[0] = {
      definition, gapLetterAt,
      deferCharacterTap: utilityOpen,
      preferences: keyFacePreferences,
      actionHints: keyFacePreferences.showActionHints ? keyCatalog.actionHintsByKeyId[definition.id] : undefined,
      skin, colors, width, height: metrics.keyHeight,
      touchWidth: hit?.touchWidth, touchHeight: hit?.touchHeight,
      visualOffsetX: hit?.visualOffsetX, visualOffsetY: hit?.visualOffsetY,
      shifted, capsLocked, asciiMode,
      repeatBackspace: definition.actions.tap.type === "backspace",
      keyPopupEnabled,
      onTouchStart: physicalTouchFeedback,
      onNativeTiming: inputDiagnosticsEnabled ? (timing) => touchDiagnosticsRef.current?.recordTouch(timing) : undefined,
      onNativePhase: inputDiagnosticsEnabled ? (phase) => touchDiagnosticsRef.current?.setNativePhase(phase) : undefined,
      onCommand: executeKeyCommand
    };
    if (definition.semantic.kind === "space" || definition.actions.tap.type === "return") {
      return <CompositionKey key={definition.id} {...keyProps} store={candidateStore}
        returnKeyType={hostTraits.returnKeyType} onSpaceDrag={moveSpaceDrag}
        nineKey={effectiveLayout === "t9" && surfaceLayer === "main"} />;
    }
    return <KeyView key={definition.id} {...keyProps} />;
  }

  function renderQwertyKey(
    definition: KeyDefinition,
    width: number,
    index: number,
    count: number,
    rowIndex: number,
    metrics: KeyboardMetrics,
    leadingInset = 0,
    trailingInset = 0
  ) {
    const frame = qwertyHitFrame(rowIndex, index, count, width, metrics.keySpacing, leadingInset, trailingInset);
    const vertical = verticalHitFrame(rowIndex, 4, metrics.keyHeight, metrics.rowSpacing);
    const column = rowIndex === 2 ? index - 1 : index;
    return renderKey(definition, width, metrics, { ...frame, ...vertical },
      definition.semantic.kind !== "letter" ? undefined : (point) => {
        const target = qwertyGapNeighbor(metrics, rowIndex, column, point.x - frame.visualOffsetX, point.y - vertical.visualOffsetY);
        return target ? keyCatalog.qwertyRows[target.row]?.[target.column] : undefined;
      });
  }

  function renderQwerty(metrics: KeyboardMetrics) {
    const [row1, row2, row3] = keyCatalog.qwertyRows;
    const row0Touch = verticalHitFrame(0, 4, metrics.keyHeight, metrics.rowSpacing);
    const row1Touch = verticalHitFrame(1, 4, metrics.keyHeight, metrics.rowSpacing);
    const row2Touch = verticalHitFrame(2, 4, metrics.keyHeight, metrics.rowSpacing);
    const row3Touch = verticalHitFrame(3, 4, metrics.keyHeight, metrics.rowSpacing);
    const thirdRowDefinitions: KeyDefinition[] = [
      keyCatalog.qwerty.shift,
      ...row3,
      keyCatalog.qwerty.backspace
    ];
    const thirdRowWidths = [
      metrics.shiftWidth,
      ...row3.map(() => metrics.thirdRowLetterWidth),
      metrics.shiftWidth
    ];
    const bottomDefinitions: KeyDefinition[] = [
      keyCatalog.qwerty.numbers,
      keyCatalog.qwerty.comma,
      qwertySpace,
      keyCatalog.qwerty.mode,
      keyCatalog.qwerty.enter
    ];
    const bottomWidths = [
      metrics.bottom.numbers,
      metrics.bottom.comma,
      metrics.bottom.space,
      metrics.bottom.mode,
      metrics.bottom.enter
    ];

    return (
      <VStack spacing={0} frame={{ width: metrics.width, height: metrics.bodyHeight }}>
        <HStack spacing={0} frame={{ width: metrics.width, height: row0Touch.touchHeight }}>
          {row1.map((definition, index) =>
            renderQwertyKey(
              definition,
              metrics.letterWidth,
              index,
              row1.length,
              0,
              metrics
            )
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: row1Touch.touchHeight }}>
          {row2.map((definition, index) =>
            renderQwertyKey(
              definition,
              metrics.secondRowLetterWidth,
              index,
              row2.length,
              1,
              metrics,
              index === 0 ? metrics.secondRowInset : 0,
              index === row2.length - 1 ? metrics.secondRowInset : 0
            )
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: row2Touch.touchHeight }}>
          {thirdRowDefinitions.map((definition, index) =>
            renderQwertyKey(
              definition,
              thirdRowWidths[index],
              index,
              thirdRowDefinitions.length,
              2,
              metrics
            )
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: row3Touch.touchHeight }}>
          {bottomDefinitions.map((definition, index) =>
            renderQwertyKey(
              definition,
              bottomWidths[index],
              index,
              bottomDefinitions.length,
              3,
              metrics
            )
          )}
        </HStack>
      </VStack>
    );
  }

  function renderT9(metrics: KeyboardMetrics) {
    const leftCenterWidth = metrics.width - metrics.t9.rightWidth - metrics.keySpacing;
    const rowTouches = [0, 1, 2, 3].map((index) =>
      verticalHitFrame(index, 4, metrics.keyHeight, metrics.rowSpacing)
    );
    const topTouchHeight = rowTouches[0].touchHeight +
      rowTouches[1].touchHeight + rowTouches[2].touchHeight;
    const bottomDefinitions: KeyDefinition[] = [
      keyCatalog.t9.symbols,
      keyCatalog.t9.numeric,
      t9Space,
      keyCatalog.t9.mode
    ];
    const bottomWidths = [
      metrics.t9.bottomNumbersWidth,
      metrics.t9.bottomCommaWidth,
      metrics.t9.bottomSpaceWidth,
      metrics.t9.bottomModeWidth
    ];
    const enterTouchHeight = rowTouches[2].touchHeight + rowTouches[3].touchHeight;

    return (
      <HStack spacing={metrics.keySpacing} frame={{ width: metrics.width, height: metrics.bodyHeight }}>
        <VStack spacing={0} frame={{ width: leftCenterWidth, height: metrics.bodyHeight }}>
          <HStack spacing={metrics.keySpacing} frame={{ width: leftCenterWidth, height: topTouchHeight, alignment: "topLeading" as any }}>
            <VStack frame={{ width: metrics.t9.leftWidth, height: topTouchHeight, alignment: "topLeading" as any }}>
              <T9PinyinColumnSubscriber
                store={t9PinyinStore}
                asciiMode={asciiMode}
                skin={skin}
                colors={colors}
                width={metrics.t9.leftWidth}
                height={metrics.t9.panelHeight}
                onSelect={pressT9Pinyin}
                onUndo={undoT9Pinyin}
                onPunctuation={pressRimeText}
              />
            </VStack>
            <VStack spacing={0} frame={{ width: metrics.t9.centerWidth, height: topTouchHeight }}>
              {keyCatalog.t9Rows.map((row, rowIndex) => (
                <HStack key={`t9-row-${rowIndex}`} spacing={0} frame={{ width: metrics.t9.centerWidth, height: rowTouches[rowIndex].touchHeight }}>
                  {row.map((definition, index) =>
                    renderKey(definition, metrics.t9.keyWidth, metrics, {
                      ...horizontalHitFrame(index, row.length, metrics.t9.keyWidth, metrics.keySpacing),
                      ...rowTouches[rowIndex]
                    })
                  )}
                </HStack>
              ))}
            </VStack>
          </HStack>
          <HStack spacing={0} frame={{ width: leftCenterWidth, height: rowTouches[3].touchHeight }}>
            {bottomDefinitions.map((definition, index) =>
              renderKey(definition, bottomWidths[index], metrics, {
                ...horizontalHitFrame(index, bottomDefinitions.length, bottomWidths[index], metrics.keySpacing),
                ...rowTouches[3]
              })
            )}
          </HStack>
        </VStack>
        <VStack spacing={0} frame={{ width: metrics.t9.rightWidth, height: metrics.bodyHeight }}>
          {renderKey(
            keyCatalog.t9.backspace,
            metrics.t9.rightWidth,
            metrics,
            rowTouches[0]
          )}
          {renderKey(
            keyCatalog.t9.delimiter,
            metrics.t9.rightWidth,
            metrics,
            rowTouches[1]
          )}
          <ZStack frame={{ width: metrics.t9.rightWidth, height: enterTouchHeight, alignment: "topLeading" as any }}>
            <CompositionKey
              store={candidateStore}
              returnKeyType={hostTraits.returnKeyType}
              definition={keyCatalog.t9.enter}
              preferences={keyFacePreferences}
              skin={skin}
              colors={colors}
              width={metrics.t9.rightWidth}
              height={metrics.t9.enterOverlayHeight}
              touchWidth={metrics.t9.rightWidth}
              touchHeight={enterTouchHeight}
              visualOffsetX={0}
              visualOffsetY={rowTouches[2].visualOffsetY}
              shifted={false}
              asciiMode={asciiMode}
              keyPopupEnabled={keyPopupEnabled}
              onTouchStart={physicalTouchFeedback}
        onNativeTiming={inputDiagnosticsEnabled
          ? (timing) => touchDiagnosticsRef.current?.recordTouch(timing)
          : undefined}
        onNativePhase={inputDiagnosticsEnabled
          ? (phase) => touchDiagnosticsRef.current?.setNativePhase(phase)
          : undefined}
              onCommand={executeKeyCommand}
            />
          </ZStack>
        </VStack>
      </HStack>
    );
  }

  function renderNumeric(metrics: KeyboardMetrics) {
    const rowTouches = [0, 1, 2, 3].map((index) =>
      verticalHitFrame(index, 4, metrics.keyHeight, metrics.rowSpacing)
    );
    const leftTopHeight = rowTouches[0].touchHeight + rowTouches[1].touchHeight + rowTouches[2].touchHeight;
    const visibleSymbols = FROZEN_NUMERIC_SYMBOLS;
    return (
      <HStack spacing={metrics.keySpacing} frame={{ width: metrics.width, height: metrics.bodyHeight }}>
        <VStack spacing={0} frame={{ width: metrics.numeric.leftWidth, height: metrics.bodyHeight }}>
          <ZStack
            frame={{ width: metrics.numeric.leftWidth, height: leftTopHeight }}
            background={colors.keyBackgrounds.normal as any}
            foregroundStyle={colors.foreground as any}
            clipShape={{ type: "rect", cornerRadius: skin.visuals.keyCornerRadius } as any}
          >
            <ScrollView axes="vertical" scrollIndicator="hidden" frame={{ width: metrics.numeric.leftWidth, height: leftTopHeight }}>
              <VStack spacing={0} frame={{ width: metrics.numeric.leftWidth, alignment: "top" as any }}>
                {visibleSymbols.map((item) => (
                  <Text
                    key={`numeric-symbol-${item.label}`}
                    font={18}
                    frame={{ width: metrics.numeric.leftWidth, height: leftTopHeight / 4, alignment: "center" as any }}
                    contentShape="rect"
                    onTapGesture={() => {
                      playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
                      const returnTo = numericOriginRef.current;
                      dispatchKeyboardAction(() => dispatch({ type: "insertLiteral", text: item.value, returnTo }));
                    }}
                  >
                    {item.label}
                  </Text>
                ))}
              </VStack>
            </ScrollView>
          </ZStack>
          {renderKey(
            keyCatalog.numeric.symbols,
            metrics.numeric.leftWidth,
            metrics,
            rowTouches[3]
          )}
        </VStack>
        <VStack spacing={0} frame={{ width: metrics.numeric.centerWidth, height: metrics.bodyHeight }}>
          {keyCatalog.numericRows.map((row, rowIndex) => (
            <HStack key={`numeric-row-${rowIndex}`} spacing={0} frame={{ width: metrics.numeric.centerWidth, height: rowTouches[rowIndex].touchHeight }}>
              {row.map((definition, index) =>
                renderKey(definition, metrics.numeric.keyWidth, metrics, {
                  ...horizontalHitFrame(index, row.length, metrics.numeric.keyWidth, metrics.keySpacing),
                  ...rowTouches[rowIndex]
                })
              )}
            </HStack>
          ))}
          <HStack spacing={0} frame={{ width: metrics.numeric.centerWidth, height: rowTouches[3].touchHeight }}>
            {[
              keyCatalog.numeric.abc,
              keyCatalog.numeric.zero,
              numericSpace
            ].map((definition, index) =>
              renderKey(definition, metrics.numeric.keyWidth, metrics, {
                ...horizontalHitFrame(index, 3, metrics.numeric.keyWidth, metrics.keySpacing),
                ...rowTouches[3]
              })
            )}
          </HStack>
        </VStack>
        <VStack spacing={0} frame={{ width: metrics.numeric.rightWidth, height: metrics.bodyHeight }}>
          {[
            keyCatalog.numeric.backspace,
            keyCatalog.numeric.dot,
            keyCatalog.numeric.equal,
            keyCatalog.numeric.enter
          ].map((definition, index) =>
            renderKey(definition, metrics.numeric.rightWidth, metrics, rowTouches[index])
          )}
        </VStack>
      </HStack>
    );
  }

  function renderSymbols(metrics: KeyboardMetrics) {
    const category = FROZEN_SYMBOL_CATEGORIES.find((item) => item.id === symbolCategory);
    const symbols = symbolCategory === "recent"
      ? projectRecentSymbols(recentSymbols, FROZEN_COMMON_SYMBOLS)
      : category?.symbols ?? [...FROZEN_COMMON_SYMBOLS];
    const row0 = symbols.slice(0, 10);
    const row1 = symbols.slice(10, 19);
    const row2 = symbols.slice(19, 26);
    const rowTouches = [0, 1, 2, 3].map((index) =>
      verticalHitFrame(index, 4, metrics.keyHeight, metrics.rowSpacing)
    );
    const categoryItems = [
      { id: "back", label: "←" },
      { id: "recent", label: "◷" },
      ...FROZEN_SYMBOL_CATEGORIES.map((item) => ({ id: item.id, label: item.label }))
    ];
    const categoryWidth = metrics.width / categoryItems.length;
    const sym = (symbol: string, id: string): KeyDefinition => ({
      id,
      semantic: { kind: "text", text: symbol, textRole: "function" },
      actions: { tap: { type: "insertLiteral", text: symbol } },
      visualRole: "normal"
    });
    const thirdRowDefinitions: KeyDefinition[] = [
      keyCatalog.symbols.numbers,
      ...row2.map((symbol, index) => sym(symbol, `symbol-r2-${index}`)),
      keyCatalog.symbols.backspace
    ];
    const thirdRowWidths = [
      metrics.shiftWidth,
      ...row2.map(() => metrics.thirdRowLetterWidth),
      metrics.shiftWidth
    ];

    return (
      <VStack spacing={0} frame={{ width: metrics.width, height: metrics.bodyHeight }}>
        <HStack spacing={0} frame={{ width: metrics.width, height: rowTouches[0].touchHeight }}>
          {row0.map((symbol, index) =>
            renderKey(sym(symbol, `symbol-r0-${index}`), metrics.letterWidth, metrics, {
              ...horizontalHitFrame(index, row0.length, metrics.letterWidth, metrics.keySpacing),
              ...rowTouches[0]
            })
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: rowTouches[1].touchHeight }}>
          {row1.map((symbol, index) =>
            renderKey(sym(symbol, `symbol-r1-${index}`), metrics.secondRowLetterWidth, metrics, {
              ...horizontalHitFrame(
                index,
                row1.length,
                metrics.secondRowLetterWidth,
                metrics.keySpacing,
                index === 0 ? metrics.secondRowInset : 0,
                index === row1.length - 1 ? metrics.secondRowInset : 0
              ),
              ...rowTouches[1]
            })
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: rowTouches[2].touchHeight }}>
          {thirdRowDefinitions.map((definition, index) =>
            renderKey(definition, thirdRowWidths[index], metrics, {
              ...horizontalHitFrame(index, thirdRowDefinitions.length, thirdRowWidths[index], metrics.keySpacing),
              ...rowTouches[2]
            })
          )}
        </HStack>
        <HStack spacing={0} frame={{ width: metrics.width, height: rowTouches[3].touchHeight }}>
          {categoryItems.map((item) => (
            <ZStack
              key={`symbol-category-${item.id}`}
              alignment="topLeading"
              frame={{ width: categoryWidth, height: rowTouches[3].touchHeight }}
              background={"rgba(0,0,0,0.001)" as any}
              contentShape="rect"
              onTapGesture={() => {
                playKeyboardHaptic(feedbackRef.current.hapticsEnabled);
                if (item.id === "back") setSurfaceLayer("main");
                else setSymbolCategory(item.id);
              }}
            >
              <VStack spacing={0} frame={{ width: categoryWidth, height: rowTouches[3].touchHeight, alignment: "topLeading" as any }}>
                {rowTouches[3].visualOffsetY > 0
                  ? <VStack frame={{ width: categoryWidth, height: rowTouches[3].visualOffsetY }} />
                  : null}
                <Text
                  font={item.label.length > 1 ? 14 : 18}
                  foregroundStyle={(item.id === "back" || item.id === symbolCategory ? colors.foreground : colors.secondaryForeground) as any}
                  frame={{ width: categoryWidth, height: metrics.keyHeight, alignment: "center" as any }}
                  allowsHitTesting={false}
                >
                  {item.label}
                </Text>
              </VStack>
            </ZStack>
          ))}
        </HStack>
      </VStack>
    );
  }

  return (
    <GeometryReader>
      {(proxy: any) => {
        const width = Math.max(240, Number(proxy.size?.width ?? 390));
        // The host may grant less height than requested on newer iOS versions.
        // Fit the keys to the real viewport and anchor the header at the top.
        const measuredHeight = Number(proxy.size?.height ?? 0);
        const layout = fitKeyboardLayoutToViewport(surfaceLayout, measuredHeight);
        const metrics = metricsResolverRef.current!(width, layout, skin.geometry);
        const totalHeight = layout.requestedHeight;
        return (
          <ZStack
            onAppear={() => { sync.appear(); refreshInputDiagnostics(); }}
            onDisappear={() => {
              cancelStartupInput();
              if (utilityRef.current) closeUtility(undefined, false);
            }}
            frame={{ width, height: totalHeight, alignment: "topLeading" as any }}
          >
            <HostTraitsObserver onChange={syncHostTraits} />
            <VStack
              frame={{ width, height: totalHeight }}
              background={keyboardBackgroundStyle(colors.keyboardBackground) as any}
              allowsHitTesting={false}
            />
            {auxiliarySurface
              ? (
                <AuxiliarySurfaceHost
                  key={`aux-${auxiliarySurface}`}
                  surface={auxiliarySurface}
                  skin={skin}
                  colors={colors}
                  width={metrics.width}
                  height={totalHeight}
                  onClose={closeAuxiliarySurface}
                  onInsertText={(text) => editController.insertTextReplacingSelectAll(text)}
                  onHaptic={() => playKeyboardHaptic(feedbackRef.current.hapticsEnabled)}
                />
              )
              : (
            <VStack spacing={KEYBOARD_METRICS.rowSpacing} frame={{ width: metrics.width }}>
              <CandidateBarSubscriber
                  store={candidateStore}
                  showToolbar={showToolbar}
                  ready={ready}
                  error={error}
                  skin={skin}
                  colors={colors}
                  width={metrics.width}
                  height={metrics.candidateHeight}
                  expanded={candidateExpanded}
                  onLoadMore={loadMoreStripCandidates}
                  onSelect={selectCandidate}
                  allowPostCommitClose={selection.chineseLayout === "qwerty" && !asciiMode}
                  onDismissSuggestions={dismissPostCommitSuggestions}
                  onToggleExpanded={toggleCandidateExpanded}
                  onDismissKeyboard={dismissKeyboard}
                  onCommand={executeKeyCommand}
                  toolbarItems={toolbarItems}
                />
              {candidateExpanded
                ? (
                  <ExpandedCandidatePanel
                    candidates={expandedCandidates}
                    highlightedOriginalIndex={highlightedOriginalIndex(candidateStore.getSnapshot())}
                    skin={skin}
                    colors={colors}
                    width={metrics.width}
                    height={metrics.bodyHeight}
                    hasMore={expandedHasMore}
                    revision={expandedRevision}
                    onSelect={(index) => selectCandidate(index, expandedRevision)}
                    onLoadMore={loadMoreExpandedCandidates}
                  />
                )
                : surfaceLayer === "numeric"
                ? renderNumeric(metrics)
                : surfaceLayer === "symbols"
                ? renderSymbols(metrics)
                : effectiveLayout === "t9"
                ? renderT9(metrics)
                : renderQwerty(metrics)}
            </VStack>
              )}
          </ZStack>
        );
      }}
    </GeometryReader>
  );
}

function main() {
  // Opt-in only: tracing begins when the JS entrypoint executes, not while
  // Scripting loads/parses its statically imported modules.
  const startupTrace = createStartupTrace();
  try {
    startupTrace?.mark("ui.settings.begin");
    const initialSettings = readKeyboardRuntimeSettings();
    startupTrace?.setLayout(initialSettings.chineseLayout);
    startupTrace?.mark("ui.settings.end");
    const skin = resolveSkin(initialSettings.skinId);
    const initialHostTraits = projectHostTraits(CustomKeyboard.traits);
    const layouts = resolveKeyboardSurfaceLayouts(initialSettings.layoutPreferences, skin.layoutDefaults);
    const layout = keyboardLayoutForSurface(layouts,
      initialHostTraits.kind === "ascii" ? "qwerty" : initialSettings.chineseLayout,
      initialHostTraits.kind === "numeric" ? "numeric" : "main");
    startupTrace?.mark("ui.layoutReady");
    try { CustomKeyboard.setToolbarVisible(false); } catch {}
    try {
      const keyboard = CustomKeyboard as any;
      if (typeof keyboard.setHasDictationKey === "function") keyboard.setHasDictationKey(false);
      else keyboard.hasDictationKey = false;
    } catch {}
    try { CustomKeyboard.requestHeight(layout.requestedHeight); } catch {}
    startupTrace?.mark("ui.present.begin");
    const initialSchemaPrefetch = createInitialSchemaPrefetch(startupTrace);
    CustomKeyboard.present(<KeyboardRoot initialSettings={initialSettings} layouts={layouts} initialRequestedHeight={layout.requestedHeight} initialHostTraits={initialHostTraits} skin={skin} startupTrace={startupTrace} initialSchemaPrefetch={initialSchemaPrefetch} />);
    startupTrace?.mark("ui.present.return");
    initialSchemaPrefetch.start();
  } catch (error) {
    startupTrace?.finish("error");
    throw error;
  }
}

main();
