import {
  HStack,
  VStack,
  Spacer,
  Text,
  ProgressView,
  Image,
  Button,
  Rectangle,
  TextField,
} from "scripting";
export const uiRuntime = { operation: false };
export const errorText = (e: any) => String(e?.message || e);
// One semantic palette; contrast is designed independently for light and dark appearance.
const adaptive = (
  light: `#${string}`,
  dark: `#${string}`,
): { light: `#${string}`; dark: `#${string}` } => ({ light, dark });
export const ui = {
  canvas: adaptive("#F3F5F6", "#0C0E11"),
  surface: adaptive("#FFFFFF", "#1A1D21"),
  raised: adaptive("#EFF2F5", "#292D33"),
  ink: adaptive("#17212B", "#F1F5F9"),
  muted: adaptive("#5B6B7C", "#A8B5C5"),
  subtle: adaptive("#647284", "#8C9BAC"),
  accent: adaptive("#096B60", "#70E1C9"),
  accentBg: adaptive("#D9F1EC", "#163C37"),
  ok: adaptive("#16734F", "#76DBA8"),
  okBg: adaptive("#E2F2E9", "#203C31"),
  warn: adaptive("#986000", "#F3BE6D"),
  warnBg: adaptive("#FFF0D9", "#413323"),
  danger: adaptive("#B64141", "#FF9696"),
  dangerBg: adaptive("#FBE7E7", "#492B30"),
  blue: adaptive("#2C62A4", "#8DBAFF"),
  blueBg: adaptive("#E5EDF9", "#28384E"),
  purple: adaptive("#6E54A7", "#C0A9F6"),
  purpleBg: adaptive("#EFE9FA", "#392E4C"),
  neutralBg: adaptive("#E9EDF1", "#303945"),
};
export type Tone = "accent" | "ok" | "warn" | "danger" | "blue" | "purple" | "neutral";
export function toneStyle(t: Tone) {
  switch (t) {
    case "accent":
      return [ui.accent, ui.accentBg] as const;
    case "ok":
      return [ui.ok, ui.okBg] as const;
    case "warn":
      return [ui.warn, ui.warnBg] as const;
    case "danger":
      return [ui.danger, ui.dangerBg] as const;
    case "blue":
      return [ui.blue, ui.blueBg] as const;
    case "purple":
      return [ui.purple, ui.purpleBg] as const;
    default:
      return [ui.muted, ui.neutralBg] as const;
  }
}
export const layout = {
  pageInset: 16,
  sectionGap: 16,
  cardGap: 8,
  cardRadius: 16,
  cardPadding: 12,
  controlSize: 44,
  cardMinHeight: 96,
} as const;
export const flatRow = {
  listRowInsets: { top: 4, bottom: 4, leading: layout.pageInset, trailing: layout.pageInset },
  listRowSeparator: "hidden" as const,
  listSectionSeparator: "hidden" as const,
};
export function ClearRow() {
  return <Rectangle fill="clear" />;
}
export function IconTile({
  icon,
  tone = "neutral",
  size = 38,
}: {
  icon: string;
  tone?: Tone;
  size?: number;
}) {
  const [fg, bg] = toneStyle(tone);
  return (
    <Image
      systemName={icon}
      font={size >= 48 ? "title2" : size >= 36 ? "title3" : "subheadline"}
      foregroundStyle={fg}
      frame={{ width: size, height: size }}
      background={bg}
      clipShape={{ type: "rect", cornerRadius: Math.round(size * 0.3) }}
    />
  );
}
export function StatusChip({
  label,
  tone = "neutral",
  icon,
}: {
  label: string;
  tone?: Tone;
  icon?: string;
}) {
  const [fg, bg] = toneStyle(tone);
  return (
    <HStack
      spacing={4}
      padding={{ top: 5, bottom: 5, leading: 8, trailing: 8 }}
      background={bg}
      clipShape={{ type: "rect", cornerRadius: 20 }}
    >
      {icon ? <Image systemName={icon} font="caption2" foregroundStyle={fg} /> : null}
      <Text font="caption" fontWeight="medium" foregroundStyle={fg} lineLimit={1}>
        {label}
      </Text>
    </HStack>
  );
}
export function Stat({
  label,
  value,
  icon,
  tone = "neutral",
}: {
  label: string;
  value: string;
  icon: string;
  tone?: Tone;
}) {
  const [fg] = toneStyle(tone);
  return (
    <VStack
      alignment="leading"
      spacing={7}
      padding={12}
      frame={{ maxWidth: "infinity", minHeight: 83, alignment: "leading" }}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 17 }}
    >
      <HStack spacing={5}>
        <Image systemName={icon} foregroundStyle={fg} font="caption" />
        <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
          {label}
        </Text>
      </HStack>
      <Text font={25} fontWeight="semibold" foregroundStyle={ui.ink} lineLimit={1}>
        {value}
      </Text>
    </VStack>
  );
}
export function SectionTitle({
  title,
  subtitle,
  icon,
  action,
  disabled = false,
}: {
  title: string;
  subtitle?: string;
  icon?: string;
  action?: () => void;
  disabled?: boolean;
}) {
  const content = (
    <HStack
      spacing={9}
      padding={{ top: 2, bottom: 3 }}
      frame={{ minHeight: 34, alignment: "leading" }}
    >
      {icon ? <IconTile icon={icon} tone="accent" size={30} /> : null}
      <VStack alignment="leading" spacing={2}>
        <Text font="title3" fontWeight="semibold" foregroundStyle={ui.ink} lineLimit={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text font="caption" foregroundStyle={ui.muted}>
            {subtitle}
          </Text>
        ) : null}
      </VStack>
      <Spacer />
      {action ? (
        <Image systemName="chevron.right" font="footnote" foregroundStyle={ui.subtle} />
      ) : null}
    </HStack>
  );
  return action ? (
    <Button buttonStyle="borderless" disabled={disabled} action={action}>
      {content}
    </Button>
  ) : (
    content
  );
}
export function roomSymbol(name: string) {
  if (/客厅|living/i.test(name)) return "sofa.fill";
  if (/厨房|kitchen/i.test(name)) return "fork.knife";
  if (/卧|bed/i.test(name)) return "bed.double.fill";
  if (/书房|study|office/i.test(name)) return "desktopcomputer";
  if (/浴|卫|bath/i.test(name)) return "shower.fill";
  if (/阳台|balcony/i.test(name)) return "sun.max.fill";
  return "square.grid.2x2.fill";
}
export function deviceTone(domain: string, active: boolean, offline: boolean): Tone {
  if (offline || !active) return "neutral";
  return domain === "light"
    ? "warn"
    : domain === "media_player"
      ? "purple"
      : domain === "climate"
        ? "blue"
        : "accent";
}
export const caption = (v: string) => (
  <Text font="caption" foregroundStyle={ui.muted}>
    {v}
  </Text>
);
export const bad = (v: string) => (
  <Text font="footnote" foregroundStyle={ui.danger}>
    {v}
  </Text>
);
export const spin = () => (
  <HStack>
    <Spacer />
    <ProgressView progressViewStyle="circular" />
    <Spacer />
  </HStack>
);
export function Field({ label, value }: { label: string; value: any }) {
  return (
    <HStack spacing={12}>
      <Text font="subheadline" foregroundStyle={ui.muted}>
        {label}
      </Text>
      <Spacer />
      <Text
        font="subheadline"
        fontWeight="medium"
        foregroundStyle={ui.ink}
        multilineTextAlignment="trailing"
      >
        {String(value ?? "—")}
      </Text>
    </HStack>
  );
}

export const tabs = [
  ["home", "house.fill", "家庭"],
  ["rooms", "square.grid.2x2", "房间"],
  ["favorites", "star.fill", "收藏"],
  ["all", "list.bullet", "实体"],
  ["manage", "gearshape.fill", "管理"],
];
export function BottomNav({ selected, change }: { selected: string; change: (v: string) => void }) {
  return (
    <HStack
      spacing={0}
      padding={{ top: 4, bottom: 4, leading: 4, trailing: 4 }}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 22 }}
    >
      {tabs.map(([v, icon, label]) => (
        <Button
          key={v}
          buttonStyle="plain"
          accessibilityLabel={label}
          accessibilityValue={selected === v ? "已选中" : "未选中"}
          action={() => change(v)}
        >
          <VStack
            spacing={4}
            padding={{ top: 6, bottom: 6, leading: 2, trailing: 2 }}
            frame={{ maxWidth: "infinity", minHeight: 48 }}
            background={selected === v ? ui.accentBg : "clear"}
            clipShape={{ type: "rect", cornerRadius: 18 }}
          >
            <Image
              systemName={icon}
              font="title3"
              foregroundStyle={selected === v ? ui.accent : ui.muted}
            />
            <Text
              font="caption"
              fontWeight={selected === v ? "semibold" : "medium"}
              foregroundStyle={selected === v ? ui.accent : ui.muted}
            >
              {label}
            </Text>
          </VStack>
        </Button>
      ))}
    </HStack>
  );
}
export function MenuRow({
  label,
  icon,
  action,
  count,
  disabled = false,
}: {
  label: string;
  icon: string;
  action: () => void;
  count?: string;
  disabled?: boolean;
}) {
  return (
    <Button buttonStyle="borderless" action={action} disabled={disabled}>
      <HStack
        spacing={12}
        padding={{ top: 7, bottom: 7, leading: 12, trailing: 12 }}
        frame={{ minHeight: 50 }}
        background={ui.surface}
        clipShape={{ type: "rect", cornerRadius: 16 }}
      >
        <IconTile icon={icon} tone="accent" size={32} />
        <Text
          font="subheadline"
          fontWeight="medium"
          foregroundStyle={ui.ink}
          lineLimit={2}
          layoutPriority={1}
        >
          {label}
        </Text>
        <Spacer minLength={0} />
        {count ? (
          <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
            {count}
          </Text>
        ) : null}
        <Image systemName="chevron.right" font="caption2" foregroundStyle={ui.subtle} />
      </HStack>
    </Button>
  );
}
export function EmptyState({
  icon,
  title,
  message,
  action,
  label,
}: {
  icon: string;
  title: string;
  message: string;
  action?: () => void;
  label?: string;
}) {
  return (
    <VStack
      alignment="center"
      spacing={13}
      padding={24}
      frame={{ maxWidth: "infinity" }}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 24 }}
    >
      <IconTile icon={icon} tone="accent" size={64} />
      <Text
        font="title3"
        fontWeight="semibold"
        foregroundStyle={ui.ink}
        multilineTextAlignment="center"
      >
        {title}
      </Text>
      <Text font="subheadline" foregroundStyle={ui.muted} multilineTextAlignment="center">
        {message}
      </Text>
      {action && label ? (
        <Button buttonStyle="borderless" action={action}>
          <Text
            font="headline"
            foregroundStyle={ui.accent}
            padding={13}
            frame={{ maxWidth: "infinity" }}
            background={ui.accentBg}
            clipShape={{ type: "rect", cornerRadius: 16 }}
          >
            {label}
          </Text>
        </Button>
      ) : null}
    </VStack>
  );
}

export function SearchField({
  title,
  value,
  change,
}: {
  title: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <HStack
      spacing={8}
      padding={{ leading: 12, trailing: 6 }}
      frame={{ minHeight: 46 }}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 15 }}
    >
      <Image systemName="magnifyingglass" foregroundStyle={ui.muted} font="subheadline" />
      <TextField title={title} value={value} onChanged={change} />
      {value ? (
        <Button buttonStyle="plain" accessibilityLabel="清空搜索" action={() => change("")}>
          <Image
            systemName="xmark.circle.fill"
            foregroundStyle={ui.subtle}
            frame={{ width: 44, height: 44 }}
          />
        </Button>
      ) : null}
    </HStack>
  );
}
