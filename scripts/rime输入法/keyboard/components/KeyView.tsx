import {
  Device,
  DragGesture,
  HStack,
  Image,
  Text,
  useEffect,
  useMemo,
  useRef,
  useState,
  VStack,
  ZStack
} from "scripting";
import type { KeyboardCommand } from "../../contracts/action";
import type { KeyDefinition } from "../../contracts/key";
import type { KeyActionHints, KeyFacePreferences } from "../../contracts/keyface";
import type { KeyboardSkin, SkinColors } from "../../contracts/skin";
import {
  createTouchIntentMachine,
  LONG_PRESS_DURATION,
  type TouchIntentResolution,
  type TouchTranslation
} from "../input/TouchIntentMachine";
import {
  commandForTouchResolution,
  commandsForSpeculativeResolution,
  speculativeTapCommand
} from "../input/keyActionResolver";
import {
  BACKSPACE_LONG_PRESS_DURATION,
  BACKSPACE_REPEAT_SAFETY_DURATION,
  createBackspaceRepeatController,
  shouldCancelBackspaceRepeat
} from "../input/BackspaceRepeatController";
import { createSpaceDragController } from "../input/SpaceDragController";
import { createNativeTouchAdapter, type NativeKeyTouchEvent, type NativeTouchDisposition } from "../input/NativeTouchAdapter";
import type { ScriptingNativeTouchViewProps } from "../input/ScriptingNativeTouchTypes";
import type { TouchSpeculation } from "../input/actionQueue";
import { t9ProbeNow, type NativeTouchTiming } from "../runtime/T9ProbeDiagnostics";
import { keyPressVisualState } from "../feedback/keyPressVisual";
import { projectBaseKeyFace } from "../keyface/BaseKeyFaceProjector";

const HIT_TEST_BACKGROUND = "rgba(0,0,0,0.001)";
const USE_NATIVE_KEY_TOUCH = Number(String(Device.systemVersion ?? "").match(/\d+/)?.[0] ?? 0) >= 18;

type Props = {
  definition: KeyDefinition;
  preferences: KeyFacePreferences;
  actionHints?: KeyActionHints;
  skin: KeyboardSkin;
  colors: SkinColors;
  width: number;
  height: number;
  touchWidth?: number;
  touchHeight?: number;
  visualOffsetX?: number;
  visualOffsetY?: number;
  gapLetterAt?: (point: { x: number; y: number }) => KeyDefinition | undefined;
  shifted?: boolean;
  capsLocked?: boolean;
  asciiMode?: boolean;
  horizontalDrag?: {
    stepSize: number;
    onSteps: (steps: number) => void;
  };
  repeatBackspace?: boolean;
  repeatAuxiliaryOnly?: () => boolean;
  keyPopupEnabled: boolean;
  onTouchStart?: () => void;
  onNativeTiming?: (timing: NativeTouchTiming) => void;
  onNativePhase?: (phase: "began" | "spaceEnded" | null) => void;
  onCommand: (command: KeyboardCommand | KeyboardCommand[], options?: { feedback?: boolean; speculation?: TouchSpeculation }) => void;
};

function dragTranslation(details: any): TouchTranslation {
  return {
    dx: Number(details?.translation?.width ?? 0),
    dy: Number(details?.translation?.height ?? 0),
    vx: Number(details?.velocity?.width ?? 0),
    vy: Number(details?.velocity?.height ?? 0)
  };
}

export function KeyView(props: Props) {
  const { definition, preferences, skin, colors, width, height } = props;
  const touchWidth = props.touchWidth ?? width;
  const touchHeight = props.touchHeight ?? height;
  const visualOffsetX = props.visualOffsetX ?? Math.max(0, (touchWidth - width) / 2);
  const visualOffsetY = props.visualOffsetY ?? Math.max(0, (touchHeight - height) / 2);
  // Candidate/highlight and unrelated root renders must not regenerate
  // immutable key labels, icons, and text style projections.
  const face = useMemo(() => projectBaseKeyFace(
    definition,
    {
      shifted: props.shifted === true,
      capsLocked: props.capsLocked === true,
      asciiMode: props.asciiMode === true
    },
    preferences
  ), [definition, preferences, props.shifted, props.capsLocked, props.asciiMode]);
  const typography = skin.typography.keys[face.centerTextRole];
  const visualRole = skin.keyVisualRoleOverrides?.[definition.id] ?? definition.visualRole;
  const keyBackground = colors.keyBackgroundOverrides?.[definition.id] ?? colors.keyBackgrounds[visualRole];
  const foreground = visualRole === "accent"
    ? "rgba(255,255,255,1)"
    : colors.foreground;
  const [pressed, setPressed] = useState(false);
  const pressedRef = useRef(false);
  const machineRef = useRef<ReturnType<typeof createTouchIntentMachine> | null>(null);
  const nativeTouchAdapterRef = useRef<ReturnType<typeof createNativeTouchAdapter> | null>(null);
  const nativeCallbacksRef = useRef({
    began: (_event: NativeKeyTouchEvent) => {},
    moved: (_event: NativeKeyTouchEvent) => {},
    ended: (_event: NativeKeyTouchEvent) => {},
    cancelled: () => {},
    settled: () => {}
  });
  const spaceDragRef = useRef<ReturnType<typeof createSpaceDragController> | null>(null);
  const backspaceRepeatRef = useRef<ReturnType<typeof createBackspaceRepeatController> | null>(null);
  const backspaceRepeatConsumedRef = useRef(false);
  const speculativeTapRef = useRef<object | null>(null);
  const speculativeResolvedRef = useRef(false);
  const gapLetterAtRef = useRef(props.gapLetterAt);
  gapLetterAtRef.current = props.gapLetterAt;
  const popupOverrideRef = useRef<string | undefined>(undefined);
  const backspaceRepeatStartTimerRef = useRef<any>(null);
  const longPressTimerRef = useRef<any>(null);
  const actionsRef = useRef(definition.actions);
  const correctedActionsRef = useRef<KeyDefinition["actions"] | undefined>(undefined);
  const horizontalDragRef = useRef(props.horizontalDrag);
  const activeHorizontalDragRef = useRef<typeof props.horizontalDrag>(undefined);
  const onCommandRef = useRef(props.onCommand);
  const onTouchStartRef = useRef(props.onTouchStart);
  const nativeTimingRef = useRef(props.onNativeTiming);
  const isSpaceKey = definition.semantic.kind === "space";
  const nativePhaseRef = useRef(props.onNativePhase);
  nativePhaseRef.current = props.onNativePhase;
  nativeTimingRef.current = props.onNativeTiming;
  actionsRef.current = definition.actions;
  horizontalDragRef.current = props.horizontalDrag;
  onCommandRef.current = props.onCommand;
  onTouchStartRef.current = props.onTouchStart;
  if (!machineRef.current) machineRef.current = createTouchIntentMachine({
    adaptiveSwipe: USE_NATIVE_KEY_TOUCH && definition.semantic.kind === "t9",
    supportsSwipe: (gesture) => Boolean((correctedActionsRef.current ?? actionsRef.current)[gesture])
  });
  if (props.horizontalDrag && !spaceDragRef.current) spaceDragRef.current = createSpaceDragController();
  if (props.repeatBackspace && !backspaceRepeatRef.current) backspaceRepeatRef.current = createBackspaceRepeatController();
  const pressVisual = keyPressVisualState(pressed, skin.visuals.keyPressScale);
  const keyHintHorizontalInset = definition.semantic.kind === "t9"
    ? skin.visuals.keyHintT9HorizontalInset
    : skin.visuals.keyHintQwertyHorizontalInset;
  // SF Symbols are optically larger than text at the same point size.
  // Letter-key gesture hints must not compete with their primary labels.
  const keyHintSymbolSize = definition.semantic.kind === "letter"
    ? Math.min(skin.visuals.keyHintSymbolSize, skin.typography.keyHint.fontSize * 0.8)
    : skin.visuals.keyHintSymbolSize;
  const keyHintTrackWidth = Math.max(16, width - keyHintHorizontalInset * 2);
  const keyHintHalfWidth = Math.max(8, keyHintTrackWidth / 2);
  const basePopupLabel = definition.semantic.kind === "letter"
    || definition.semantic.kind === "t9"
    || (definition.semantic.kind === "text"
      && definition.semantic.textRole === "numeric"
      && /^\d$/.test(definition.semantic.text))
    ? face.centerText
    : undefined;
  const altLabel = pressed ? popupOverrideRef.current : undefined;
  const popupLabel = altLabel ? (props.shifted || props.capsLocked ? altLabel.toUpperCase() : altLabel) : basePopupLabel;
  const popupVisible = props.keyPopupEnabled && pressed && !!popupLabel;
  const popupWidth = width + skin.visuals.keyPopupExtraWidth;
  const popupEdge = visualOffsetX <= 0.5
    ? "left"
    : touchWidth - (visualOffsetX + width) <= 0.5
    ? "right"
    : "center";
  const popupOffsetX = popupEdge === "left"
    ? skin.visuals.keyPopupExtraWidth / 2
    : popupEdge === "right"
    ? -skin.visuals.keyPopupExtraWidth / 2
    : 0;


  function setPressedVisual(next: boolean) {
    if (pressedRef.current === next) return;
    pressedRef.current = next;
    setPressed(next);
  }

  function clearLongPressTimer() {
    if (longPressTimerRef.current == null) return;
    clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  }

  function clearBackspaceRepeatStartTimer() {
    if (backspaceRepeatStartTimerRef.current == null) return;
    clearTimeout(backspaceRepeatStartTimerRef.current);
    backspaceRepeatStartTimerRef.current = null;
  }

  function stopBackspaceRepeat() {
    backspaceRepeatRef.current?.stop();
  }

  function startBackspaceRepeat() {
    if (!props.repeatBackspace) return;
    const machine = machineRef.current;
    const controller = backspaceRepeatRef.current;
    if (!machine || !controller || backspaceRepeatConsumedRef.current) return;
    const snapshot = machine.snapshot();
    if (snapshot.state !== "pending" || snapshot.exceededSwipeThreshold) return;
    clearBackspaceRepeatStartTimer();
    backspaceRepeatConsumedRef.current = true;
    machine.cancel();
    setPressedVisual(true);
    const auxiliaryOnly = props.repeatAuxiliaryOnly?.() === true;
    controller.start(
      () => {
        if (auxiliaryOnly && !props.repeatAuxiliaryOnly?.()) {
          controller.stop();
          setPressedVisual(false);
          return;
        }
        onCommandRef.current({ type: "backspace", ...(auxiliaryOnly ? { auxiliaryOnly: true } : {}) });
      },
      () => setPressedVisual(false)
    );
  }

  function scheduleBackspaceRepeatStart() {
    clearBackspaceRepeatStartTimer();
    if (!props.repeatBackspace) return;
    backspaceRepeatStartTimerRef.current = setTimeout(() => {
      backspaceRepeatStartTimerRef.current = null;
      startBackspaceRepeat();
    }, BACKSPACE_LONG_PRESS_DURATION);
  }

  function emitResolution(resolution: TouchIntentResolution) {
    if (speculativeResolvedRef.current) {
      speculativeResolvedRef.current = false;
      return;
    }
    if (speculativeTapRef.current) {
      const token = speculativeTapRef.current;
      speculativeTapRef.current = null;
      onCommandRef.current(commandsForSpeculativeResolution(correctedActionsRef.current ?? actionsRef.current, resolution),
        { feedback: false, speculation: { token, phase: "resolve" } });
      return;
    }
    const command = commandForTouchResolution(correctedActionsRef.current ?? actionsRef.current, resolution);
    if (command) onCommandRef.current(command, { feedback: false });
  }

  function undoSpeculativeTap() {
    if (!speculativeTapRef.current) return;
    const token = speculativeTapRef.current;
    speculativeTapRef.current = null;
    onCommandRef.current([{ type: "backspace" }], { feedback: false, speculation: { token, phase: "resolve" } });
  }

  function scheduleLongPress() {
    clearLongPressTimer();
    if (!(correctedActionsRef.current ?? actionsRef.current).longPress) return;
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      const machine = machineRef.current;
      if (!machine) return;
      emitResolution(machine.longPressElapsed());
    }, LONG_PRESS_DURATION);
  }

  function handleTouchChanged(details: any) {

        const machine = machineRef.current;
        const spaceDrag = spaceDragRef.current;
        if (!machine) return;
        const translation = dragTranslation(details);
        const horizontalDrag = activeHorizontalDragRef.current;

        if (horizontalDrag && spaceDrag?.isConsumed()) {
          const drag = spaceDrag.update(translation, horizontalDrag.stepSize);
          if (drag.steps !== 0) horizontalDrag.onSteps(drag.steps);
          return;
        }

        if (props.repeatBackspace && backspaceRepeatConsumedRef.current) {
          if (shouldCancelBackspaceRepeat(details)) stopBackspaceRepeat();
          return;
        }

        if (machine.begin()) {
          speculativeResolvedRef.current = false;
          const ordinary = speculativeTapCommand(definition);
          // Each accepted physical down owns exactly one immediate feedback
          // and pressed-state request. Neither waits on the host/Rime bridge.
          onTouchStartRef.current?.();
          // Decide once from the initial landing, never wait for a move/up to settle a letter.
          const pointed = ordinary && gapLetterAtRef.current && details?.startLocation
            ? gapLetterAtRef.current(details.startLocation) : undefined;
          const alternate = pointed ? speculativeTapCommand(pointed) : null;
          // Keep the chosen letter's entire gesture map for this touch. The native
          // adapter still owns the physical surface and touchId, independently.
          correctedActionsRef.current = alternate && pointed ? pointed.actions : definition.actions;
          const speculative = ordinary && speculativeTapCommand(
            alternate && pointed ? pointed : definition, () => CustomKeyboard.selectedText);
          popupOverrideRef.current = alternate?.type === "character" ? alternate.text : undefined;
          setPressedVisual(true);
          if (speculative) {
            const token = {};
            speculativeTapRef.current = token;
            onCommandRef.current(speculative, { feedback: false, speculation: { token, phase: "begin" } });
          }
          activeHorizontalDragRef.current = horizontalDragRef.current;
          spaceDrag?.begin();
          scheduleLongPress();
          scheduleBackspaceRepeatStart();
          backspaceRepeatConsumedRef.current = false;
        }

        const activeDrag = activeHorizontalDragRef.current;
        if (activeDrag && spaceDrag) {
          const drag = spaceDrag.update(translation, activeDrag.stepSize);
          if (drag.consumed) {
            clearLongPressTimer();
            clearBackspaceRepeatStartTimer();
            stopBackspaceRepeat();
            undoSpeculativeTap();
            machine.cancel();
            if (drag.steps !== 0) activeDrag.onSteps(drag.steps);
            return;
          }
        }

        machine.update(translation);
        const snapshot = machine.snapshot();
        if (speculativeTapRef.current && snapshot.state === "swipeLocked" && snapshot.lockedSwipe) {
          // Resolve the swipe as soon as it locks: undo the speculative
          // character and run the gesture without waiting for touch-up.
          emitResolution({ type: "gesture", gesture: snapshot.lockedSwipe });
          speculativeResolvedRef.current = true;
        }
        if (snapshot.state !== "pending" || !snapshot.longPressEligible) {
          clearLongPressTimer();
        }
        if (snapshot.state !== "pending" || snapshot.exceededSwipeThreshold ||
            (props.repeatBackspace && shouldCancelBackspaceRepeat(details))) {
          clearBackspaceRepeatStartTimer();
        }
  }

  function handleTouchEnded(details: any) {
        clearLongPressTimer();
        clearBackspaceRepeatStartTimer();
        backspaceRepeatRef.current?.stop();
        const machine = machineRef.current;
        const spaceDrag = spaceDragRef.current;
        if (!machine) return;
        const translation = dragTranslation(details);
        const horizontalDrag = activeHorizontalDragRef.current;
        activeHorizontalDragRef.current = undefined;

        if (backspaceRepeatConsumedRef.current) {
          backspaceRepeatConsumedRef.current = false;
          setPressedVisual(false);
          machine.cancel();
          spaceDrag?.reset();
          correctedActionsRef.current = undefined;
          return;
        }

        if (horizontalDrag && spaceDrag) {
          const drag = spaceDrag.update(translation, horizontalDrag.stepSize);
          if (drag.consumed) {
            if (drag.steps !== 0) horizontalDrag.onSteps(drag.steps);
            undoSpeculativeTap();
            setPressedVisual(false);
            machine.cancel();
            spaceDrag?.reset();
            correctedActionsRef.current = undefined;
            return;
          }
        }

        const resolution = machine.end(translation);
        spaceDrag?.reset();
        setPressedVisual(false);
        emitResolution(resolution);
        correctedActionsRef.current = undefined;
  }

  function cancelTouchWithoutCommit() {
    clearLongPressTimer();
    clearBackspaceRepeatStartTimer();
    stopBackspaceRepeat();
    backspaceRepeatConsumedRef.current = false;
    undoSpeculativeTap();
    machineRef.current?.cancel();
    spaceDragRef.current?.reset();
    activeHorizontalDragRef.current = undefined;
    correctedActionsRef.current = undefined;
    setPressedVisual(false);
  }

  // A replacement touch or the missing-ended watchdog retires an already
  // accepted letter as a tap; no synthesized second character or backspace.
  function settleAcceptedTouch() {
    clearLongPressTimer();
    clearBackspaceRepeatStartTimer();
    stopBackspaceRepeat();
    backspaceRepeatConsumedRef.current = false;
    const token = speculativeTapRef.current;
    speculativeTapRef.current = null;
    speculativeResolvedRef.current = false;
    if (token) onCommandRef.current([], { feedback: false, speculation: { token, phase: "resolve" } });
    machineRef.current?.cancel();
    spaceDragRef.current?.reset();
    activeHorizontalDragRef.current = undefined;
    correctedActionsRef.current = undefined;
    setPressedVisual(false);
  }

  // Callback indirection keeps the native surface stable while React rerenders.
  nativeCallbacksRef.current = {
    began: handleTouchChanged,
    moved: handleTouchChanged,
    ended: handleTouchEnded,
    cancelled: cancelTouchWithoutCommit,
    settled: settleAcceptedTouch
  };
  if (!nativeTouchAdapterRef.current) {
    nativeTouchAdapterRef.current = createNativeTouchAdapter({
      began: (event) => nativeCallbacksRef.current.began(event),
      moved: (event) => nativeCallbacksRef.current.moved(event),
      ended: (event) => nativeCallbacksRef.current.ended(event),
      cancelled: () => nativeCallbacksRef.current.cancelled(),
      settled: speculativeTapCommand(definition) ? () => nativeCallbacksRef.current.settled() : undefined
    }, props.repeatBackspace ? BACKSPACE_LONG_PRESS_DURATION + BACKSPACE_REPEAT_SAFETY_DURATION + 100 : undefined);
  }
  const nativeTouchProps: ScriptingNativeTouchViewProps = useMemo(() => ({
    onTouchGesture: {
      coordinateSpace: "local",
      onEvent: (event: NativeKeyTouchEvent) => {
        const observe = nativeTimingRef.current;
        if (!observe || event.phase === "moved") {
          nativeTouchAdapterRef.current?.receive(event);
          return;
        }
        const started = t9ProbeNow();
        const phase = event.phase === "began" ? "began" :
          event.phase === "ended" && isSpaceKey ? "spaceEnded" : null;
        if (phase) nativePhaseRef.current?.(phase);
        let disposition: NativeTouchDisposition | undefined;
        try { disposition = nativeTouchAdapterRef.current?.receive(event); }
        finally {
          if (phase) nativePhaseRef.current?.(null);
          // Uptime timestamps share a native clock; JS uses only its own elapsed time.
          try { observe({
            phase: event.phase,
            disposition,
            deliveryMs: event.receivedAt - event.timestamp,
            nativeMs: event.dispatchAt - event.receivedAt,
            jsMs: Math.max(0, t9ProbeNow() - started)
          }); } catch {}
        }
      }
    }
  }), [isSpaceKey]);
  // Keep DragGesture on iOS 17 only. Never attach both gesture systems.
  const manualGesture = useMemo(() => USE_NATIVE_KEY_TOUCH ? undefined : ({
    gesture: DragGesture({ minDistance: 0, coordinateSpace: "local" })
      .onChanged((details: any) => handleTouchChanged(details))
      .onEnded((details: any) => handleTouchEnded(details)),
    mask: "gesture" as any
  }), []);


  useEffect(() => {
    return () => {
      nativeTouchAdapterRef.current?.dispose();
      clearLongPressTimer();
      clearBackspaceRepeatStartTimer();
      stopBackspaceRepeat();
      backspaceRepeatConsumedRef.current = false;
      machineRef.current?.cancel();
      spaceDragRef.current?.reset();
    };
  }, []);

  return (
    <ZStack
      alignment="topLeading"
      frame={{ width: touchWidth, height: touchHeight }}
      background={HIT_TEST_BACKGROUND as any}
      contentShape="rect"
      zIndex={popupVisible ? 50 : pressed ? 5 : 0}
      {...(USE_NATIVE_KEY_TOUCH ? nativeTouchProps : { highPriorityGesture: manualGesture })}
    >
      <VStack
        spacing={0}
        frame={{ width: touchWidth, height: touchHeight, alignment: "topLeading" as any }}
      >
        {visualOffsetY > 0
          ? <VStack frame={{ width: touchWidth, height: visualOffsetY }} />
          : null}
        <HStack
          spacing={0}
          frame={{ width: touchWidth, height, alignment: "leading" as any }}
        >
          {visualOffsetX > 0
            ? <VStack frame={{ width: visualOffsetX, height }} />
            : null}
          <ZStack
            alignment="topLeading"
            frame={{ width, height }}
          >
            <ZStack
              frame={{ width, height }}
              background={keyBackground as any}
            scaleEffect={pressVisual.scale}
            foregroundStyle={foreground as any}
            clipShape={{ type: "rect", cornerRadius: skin.visuals.keyCornerRadius } as any}
            shadow={skin.visuals.keyShadow as any}
            overlay={pressed
              ? {
                alignment: "center" as any,
                content: (
                  <ZStack
                    frame={{ width, height }}
                    background={{
                      style: foreground as any,
                      shape: { type: "rect", cornerRadius: skin.visuals.keyCornerRadius }
                    } as any}
                    opacity={skin.visuals.keyPressOverlayOpacity}
                    allowsHitTesting={false}
                  />
                )
              }
              : undefined}
          >
            {face.centerImage
              ? <Image systemName={face.centerImage} font={skin.visuals.iconSize} />
              : face.centerText
              ? (
                <Text
                  font={face.centerFontSizeOverride ?? typography.fontSize}
                  fontWeight={typography.fontWeight as any}
                  lineLimit={1}
                  minScaleFactor={0.72}
                >
                  {face.centerText}
                </Text>
              )
              : null}

            {props.actionHints?.topLeft || props.actionHints?.topRight
              ? (
                <HStack
                  spacing={0}
                  frame={{
                    width: keyHintTrackWidth,
                    height,
                    alignment: "top" as any
                  }}
                  offset={{ x: 0, y: skin.visuals.keyHintTopInset }}
                >
                  <ZStack
                    frame={{
                      width: keyHintHalfWidth,
                      alignment: "leading" as any
                    }}
                  >
                    {props.actionHints?.topLeft?.kind === "symbol"
                      ? (
                        <Image
                          systemName={props.actionHints.topLeft.systemImage}
                          font={keyHintSymbolSize}
                          foregroundStyle={colors.secondaryForeground as any}
                        />
                      )
                      : props.actionHints?.topLeft?.kind === "text"
                      ? (
                        <Text
                          font={definition.semantic.kind === "t9" && /^\d$/.test(props.actionHints.topLeft.text)
                            ? skin.typography.t9DigitHint.fontSize
                            : skin.typography.keyHint.fontSize}
                          fontWeight={(definition.semantic.kind === "t9" && /^\d$/.test(props.actionHints.topLeft.text)
                            ? skin.typography.t9DigitHint.fontWeight
                            : skin.typography.keyHint.fontWeight) as any}
                          foregroundStyle={colors.secondaryForeground as any}
                          lineLimit={1}
                          minScaleFactor={skin.visuals.keyHintMinScaleFactor}
                        >
                          {props.actionHints.topLeft.text}
                        </Text>
                      )
                      : null}
                  </ZStack>
                  <ZStack
                    frame={{
                      width: keyHintHalfWidth,
                      alignment: "trailing" as any
                    }}
                  >
                    {props.actionHints?.topRight?.kind === "symbol"
                      ? (
                        <Image
                          systemName={props.actionHints.topRight.systemImage}
                          font={keyHintSymbolSize}
                          foregroundStyle={colors.secondaryForeground as any}
                        />
                      )
                      : props.actionHints?.topRight?.kind === "text"
                      ? (
                        <Text
                          font={definition.semantic.kind === "t9" && /^\d$/.test(props.actionHints.topRight.text)
                            ? skin.typography.t9DigitHint.fontSize
                            : skin.typography.keyHint.fontSize}
                          fontWeight={(definition.semantic.kind === "t9" && /^\d$/.test(props.actionHints.topRight.text)
                            ? skin.typography.t9DigitHint.fontWeight
                            : skin.typography.keyHint.fontWeight) as any}
                          foregroundStyle={colors.secondaryForeground as any}
                          lineLimit={1}
                          minScaleFactor={skin.visuals.keyHintMinScaleFactor}
                        >
                          {props.actionHints.topRight.text}
                        </Text>
                      )
                      : null}
                  </ZStack>
                </HStack>
              )
              : null}

            {face.bottomRightText
              ? (
                <Text
                  font={face.bottomRightFontSize ?? skin.typography.keys.mode.fontSize}
                  fontWeight={skin.typography.keys.mode.fontWeight as any}
                  foregroundStyle={(face.bottomRightActive ? colors.foreground : colors.secondaryForeground) as any}
                  frame={{ width, height, alignment: "bottomTrailing" as any }}
                  padding={{ trailing: 8, bottom: 5 }}
                >
                  {face.bottomRightText}
                </Text>
              )
              : null}
          </ZStack>

          {popupVisible
            ? (
              <ZStack
                frame={{ width: popupWidth, height }}
                background={keyBackground as any}
                foregroundStyle={foreground as any}
                clipShape={{ type: "rect", cornerRadius: skin.visuals.keyPopupCornerRadius } as any}
                shadow={skin.visuals.keyPopupShadow as any}
                position={{
                  x: width / 2 + popupOffsetX,
                  y: -(height / 2 + skin.visuals.keyPopupGap)
                }}
                zIndex={100}
                allowsHitTesting={false}
              >
                <Text
                  font={skin.visuals.keyPopupFontSize}
                  lineLimit={1}
                  minScaleFactor={0.52}
                >
                  {popupLabel}
                </Text>
              </ZStack>
            )
            : null}
          </ZStack>
        </HStack>
      </VStack>
    </ZStack>
  );
}
