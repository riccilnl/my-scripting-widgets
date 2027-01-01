import type { InputCommand } from "../../contracts/action";
import type { RimeProcessResult, RimeSnapshot } from "../rime/RimeEngine";
import { KEY_BACKSPACE, KEY_RETURN, KEY_SPACE } from "../rime/keys";

type InputState = {
  shifted: boolean;
  capsLocked: boolean;
  lastShiftTapAt: number;
  /** Host email/URL override; does not change the Rime session's saved mode. */
  forceAscii?: boolean;
  /** Host and candidate UI already agree that this is idle ASCII input. */
  idleAsciiView?: boolean;
  composingChinese?: boolean;
};

type InputEffect = {
  snapshot: RimeSnapshot;
  shifted: boolean;
  capsLocked: boolean;
  lastShiftTapAt: number;
  insertText?: string;
  deleteBackward?: boolean;
  skipPublish?: true;
  steps?: Array<{ snapshot: RimeSnapshot; insertText?: string }>;
};

type InputEnginePort = {
  peek(): RimeSnapshot;
  hasComposition(): boolean;
  processKey(keyCode: number, modifiers?: number): RimeProcessResult;
  clearComposition(): RimeSnapshot;
  commitComposition(): RimeProcessResult;
  toggleAsciiMode(): RimeSnapshot;
  readonly asciiMode: boolean;
};

function hasComposition(snapshot: RimeSnapshot): boolean {
  return Boolean(snapshot.context?.preedit ?? "");
}

export class InputController {
  constructor(private readonly engine: InputEnginePort) {}

  private clearIdleSuggestion(before: RimeSnapshot): RimeSnapshot {
    return !hasComposition(before) && before.context?.menu?.candidates?.length
      ? this.engine.clearComposition() : before;
  }

  dispatch(command: InputCommand, state: InputState, nowMs = Date.now()): InputEffect {
    // If the root is already idle in ASCII, ordinary editing commands do not
    // change Rime's menu or composition. Keep the native mode check (the
    // rendered keyboard may be one event behind a language switch).
    if (state.idleAsciiView) {
      let direct: string | undefined;
      const deletion = command.type === "backspace";
      switch (command.type) {
        case "character":
          direct = state.shifted || state.capsLocked ? command.text.toUpperCase() : command.text;
          break;
        case "insertDirect":
        case "insertLiteral":
        case "rimeText":
          direct = command.text;
          break;
        case "space": direct = " "; break;
        case "return": direct = "\n"; break;
      }
      if ((direct !== undefined || deletion) && (state.forceAscii || this.engine.asciiMode)) {
        return {
          snapshot: { context: null, commit: null },
          skipPublish: true,
          shifted: command.type === "character" ? state.capsLocked : state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          ...(deletion ? { deleteBackward: true } : { insertText: direct })
        };
      }
    }

    switch (command.type) {
      case "toggleShift": {
        // A stray Shift during pinyin must not uppercase the next key or
        // arm a double tap across the commit boundary.
        if (state.composingChinese && !state.forceAscii && !this.engine.asciiMode) {
          return { snapshot: { context: null, commit: null },
            shifted: false, capsLocked: false, lastShiftTapAt: 0 };
        }
        let shifted: boolean;
        let capsLocked: boolean;
        if (state.capsLocked) {
          capsLocked = false;
          shifted = false;
        } else if (state.lastShiftTapAt > 0 && nowMs - state.lastShiftTapAt < 430) {
          capsLocked = true;
          shifted = true;
        } else {
          capsLocked = false;
          shifted = !state.shifted;
        }
        // Shift/Caps is keyboard-side state only and dispatch skips publish
        // for it, so do not pay a native context snapshot here.
        return {
          snapshot: { context: null, commit: null },
          shifted,
          capsLocked,
          lastShiftTapAt: nowMs,
        };
      }

      case "toggleAscii": {
        let committed: string | null = null;
        if (this.engine.hasComposition()) {
          const before = this.engine.peek();
          // Do not discard unfinished pinyin or commit unresolved numeric codes.
          if (!before.context?.menu?.candidates?.length || !before.context.commitTextPreview) {
            return { ...state, snapshot: before };
          }
          const result = this.engine.commitComposition();
          if (!result.commit || hasComposition(result)) {
            return { ...state, snapshot: result };
          }
          committed = result.commit;
        }
        const snapshot = this.engine.toggleAsciiMode();
        return {
          snapshot: { ...snapshot, commit: committed ?? snapshot.commit },
          shifted: false,
          capsLocked: false,
          lastShiftTapAt: state.lastShiftTapAt,
        };
      }

      case "character": {
        const text = state.shifted || state.capsLocked
          ? command.text.toUpperCase()
          : command.text;
        // Frozen 4.6.24 semantics: English/ascii input bypasses Rime entirely.
        if ((state.forceAscii || this.engine.asciiMode)) {
          return {
            snapshot: this.engine.peek(),
            shifted: state.capsLocked ? true : false,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            insertText: text
          };
        }
        const result = this.engine.processKey(text.charCodeAt(0));
        return {
          snapshot: result,
          shifted: state.capsLocked ? true : false,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          insertText: !result.consumed ? text : undefined
        };
      }

      case "insertDirect": {
        return {
          snapshot: this.clearIdleSuggestion(this.engine.peek()),
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          insertText: command.text
        };
      }

      case "insertLiteral": {
        const before = this.engine.peek();
        // Frozen pressSymbol/pressNumericDigit/T9 delimiter contract:
        // no live composition => host literal; live Chinese composition => Rime.
        if ((this.engine.asciiMode || state.forceAscii) || !hasComposition(before)) {
          return {
            snapshot: this.clearIdleSuggestion(before),
            shifted: state.shifted,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            insertText: command.text
          };
        }
        const result = this.engine.processKey(command.text.charCodeAt(0));
        return {
          snapshot: result,
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          insertText: !result.consumed ? command.text : undefined
        };
      }

      case "rimeText": {
        // Frozen configured-action contract: Chinese text is offered to Rime one
        // code point at a time. This also supports verified multi-character Wanxiang
        // shortcuts such as `onl`, `orc`, and `osj`. English remains direct.
        if ((this.engine.asciiMode || state.forceAscii)) {
          return {
            snapshot: this.engine.peek(),
            shifted: state.shifted,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            insertText: command.text
          };
        }

        const steps: Array<{ snapshot: RimeSnapshot; insertText?: string }> = [];
        for (const ch of command.text) {
          const result = this.engine.processKey(ch.codePointAt(0)!);
          steps.push({ snapshot: result, insertText: result.consumed ? undefined : ch });
        }
        return {
          snapshot: steps.length ? steps[steps.length - 1].snapshot : this.engine.peek(),
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          steps
        };
      }

      case "clearComposition": {
        return {
          snapshot: this.engine.clearComposition(),
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt
        };
      }

      case "space": {
        const before = this.engine.peek();
        if ((this.engine.asciiMode || state.forceAscii) || !hasComposition(before)) {
          return {
            snapshot: this.clearIdleSuggestion(before),
            shifted: state.shifted,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            insertText: " "
          };
        }
        const result = this.engine.processKey(KEY_SPACE);
        return {
          snapshot: result,
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          insertText: !result.consumed ? " " : undefined
        };
      }

      case "return": {
        if ((this.engine.asciiMode || state.forceAscii)) {
          return {
            snapshot: this.engine.peek(),
            shifted: state.shifted,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            insertText: "\n"
          };
        }
        const result = this.engine.processKey(KEY_RETURN);
        return {
          snapshot: result,
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
          insertText: !result.consumed ? "\n" : undefined
        };
      }

      case "backspace": {
        const before = this.engine.peek();
        if ((this.engine.asciiMode || state.forceAscii) || !hasComposition(before)) {
          return {
            snapshot: this.clearIdleSuggestion(before),
            shifted: state.shifted,
            capsLocked: state.capsLocked,
            lastShiftTapAt: state.lastShiftTapAt,
            deleteBackward: true
          };
        }
        const result = this.engine.processKey(KEY_BACKSPACE);
        return {
          snapshot: result,
          shifted: state.shifted,
          capsLocked: state.capsLocked,
          lastShiftTapAt: state.lastShiftTapAt,
        };
      }
    }
  }
}
