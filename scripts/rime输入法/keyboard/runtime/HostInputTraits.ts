import type { KeyDefinition } from "../../contracts/key";

export type HostInputKind = "normal" | "numeric" | "ascii";

export function hostInputKind(keyboardType: unknown): HostInputKind {
  switch (String(keyboardType ?? "")) {
    case "numberPad": case "decimalPad": case "phonePad": case "asciiCapableNumberPad":
      return "numeric";
    case "emailAddress": case "URL": case "url": case "asciiCapable":
      return "ascii";
    default:
      return "normal";
  }
}

export type HostTraits = { kind: HostInputKind; returnKeyType: string };

export function projectHostTraits(traits: { keyboardType?: unknown; returnKeyType?: unknown } | null | undefined): HostTraits {
  return { kind: hostInputKind(traits?.keyboardType), returnKeyType: String(traits?.returnKeyType ?? "") };
}

export function sameHostTraits(a: HostTraits, b: HostTraits): boolean {
  return a.kind === b.kind && a.returnKeyType === b.returnKeyType;
}

/** Traits affect labels, not the existing Rime/host Return dispatch contract. */
export function hostReturnKey(definition: KeyDefinition, type: unknown, composing: boolean): KeyDefinition {
  if (definition.actions.tap.type !== "return") return definition;
  const labels: Record<string, string> = {
    go: "前往", search: "搜索", done: "完成", send: "发送", next: "下一项",
    join: "加入", route: "路线", continue: "继续", emergencyCall: "呼叫"
  };
  const label = composing ? "回车" : labels[String(type ?? "")] ?? "换行";
  return { ...definition, semantic: { kind: "text", text: label, textRole: "function" } };
}
