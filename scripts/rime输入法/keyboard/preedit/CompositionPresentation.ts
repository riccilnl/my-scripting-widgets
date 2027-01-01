import type { KeyboardCommand } from "../../contracts/action";

/** Explicit native Wanxiang function bindings. The actual native prompt also
 * activates non-embedded presentation for legacy/custom bindings. */
export function isAuxiliaryRimeCommand(command: KeyboardCommand): boolean {
  // Current and legacy settings can both supply an explicit native prefix.
  if (command.type === "character") return command.text.length === 1 && "VNRU`".includes(command.text);
  if (command.type !== "rimeText") return false;
  return /^[VNRU`]/.test(command.text) || /^(?:onl|orc|orq|osj)$/.test(command.text);
}

const FUNCTION_PREFIX = /^(?:[VNRU`]|onl|orc|orq|osj)/;

export function usesNonEmbeddedPreedit(previous: boolean, preedit: string): boolean {
  return Boolean(preedit && (previous || (FUNCTION_PREFIX.test(preedit) && /〔[^〕]+〕/.test(preedit))));
}

/** The native segment prompt is a display suffix, not part of the marked
 * coding string. Normal pinyin (including the repeated/length-limit warning)
 * remains inline; only the hint is drawn in the keyboard. */
export function splitNativePreedit(preedit: string): { text: string; prompt: string } {
  const suffix = preedit.includes("〔") ? /(?:[ ]*〔[^〕]+〕)+$/.exec(preedit) : null;
  return suffix ? { text: preedit.slice(0, suffix.index), prompt: suffix[0].trim() }
    : { text: preedit, prompt: "" };
}

/** A bare native function prefix has no result, even when Rime offers the
 * literal punctuation/letter as a fallback. This is preedit, not commit text. */
export function isBareAuxiliaryPrefix(preedit: string): boolean {
  return /^[VNRU`]\s*(?:〔[^〕]+〕)?$/.test(preedit);
}
