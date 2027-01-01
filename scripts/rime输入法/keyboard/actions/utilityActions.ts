import type { KeyboardCommand } from "../../contracts/action";

export type UtilityMode = {
  prefix: string;
  title: string;
  numeric: boolean;
  kind: "reverse" | "calculator" | "number" | "date" | "unicode" | "lunar" | "today" | "clock";
};

const modes: Record<string, UtilityMode> = {
  "`": { prefix: "`", title: "反查 · 拆分/笔画", numeric: false, kind: "reverse" },
  V: { prefix: "V", title: "计算器", numeric: true, kind: "calculator" },
  R: { prefix: "R", title: "数字转换", numeric: true, kind: "number" },
  N: { prefix: "N", title: "日期转换", numeric: true, kind: "date" },
  U: { prefix: "U", title: "Unicode", numeric: false, kind: "unicode" },
  onl: { prefix: "onl", title: "农历", numeric: false, kind: "lunar" },
  orc: { prefix: "orc", title: "日期", numeric: false, kind: "today" },
  osj: { prefix: "osj", title: "时间", numeric: false, kind: "clock" }
};

// Only executable Wanxiang shortcut bindings, never natural typing or an
// explicitly configured insertDirect/clipboard action, open a utility.
export function utilityForCommand(command: KeyboardCommand): UtilityMode | undefined {
  return command.type === "rimeText" && Object.prototype.hasOwnProperty.call(modes, command.text)
    ? modes[command.text] : undefined;
}
