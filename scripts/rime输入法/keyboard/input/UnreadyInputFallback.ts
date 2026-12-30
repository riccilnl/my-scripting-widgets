import type { KeyboardCommand } from "../../contracts/action";

/**
 * Rime not yet initialized: never leak a Chinese T9 digit or unfinished pinyin
 * into the host text field. Only explicitly literal operations are safe during
 * startup. After a confirmed startup failure, the UI switches to ASCII and
 * ordinary QWERTY character taps become safe too.
 */
export function executeUnreadyInputFallback(
  command: KeyboardCommand,
  failed: boolean,
  host: { insertText: (text: string) => void; deleteBackward: () => void; }
): boolean {
  switch (command.type) {
    case "insertDirect":
    case "insertLiteral":
      if (command.text) host.insertText(command.text);
      return true;
    case "space":
      host.insertText(" ");
      return true;
    case "return":
      host.insertText("\n");
      return true;
    case "backspace":
      host.deleteBackward();
      return true;
    case "character":
      if (!failed) return false;
      if (command.text) host.insertText(command.text);
      return true;
    case "rimeText":
      // Configured Rime shortcuts are not necessarily literal text.
      return false;
    default:
      return false;
  }
}

/** A view-local journal, alive only between the first composition key and
 * session creation. No timers, disk writes or host text snapshots. Standalone
 * literal operations still work immediately; an edit following queued pinyin
 * must instead see the composition produced by that earlier key. */
export class StartupInputBuffer {
  private pending: KeyboardCommand[] = [];
  private generation = 0;
  private draining = false;
  get active(): boolean { return this.draining || this.pending.length > 0; }
  offer(command: KeyboardCommand, directAscii: boolean): boolean {
    if (directAscii) return false;
    if (!this.active && command.type !== "character" && command.type !== "rimeText" &&
        command.type !== "toggleAscii" && command.type !== "toggleShift") return false;
    this.pending.push(command);
    return true;
  }
  cancel(): void { this.pending = []; this.generation++; }
  drain(run: (cmd: KeyboardCommand) => void): void {
    const pending = this.pending, generation = this.generation;
    this.pending = [];
    this.draining = pending.length > 0;
    try {
      for (const cmd of pending) {
        if (generation !== this.generation) break;
        run(cmd);
      }
    } finally { this.draining = false; }
  }
}
