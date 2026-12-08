import { Button, HStack, Image, RoundedRectangle, Text } from "scripting"

type ActionButtonProps = {
  title: string
  action: () => void
  icon?: string
  variant?: "primary" | "secondary" | "destructive" | "quiet"
  compact?: boolean
  expand?: boolean
  disabled?: boolean
}

// Text actions share one visual system. Navigation, media controls and
// interactive widget intents retain their native, purpose-specific controls.
function ActionButton({
  title, action, icon, variant = "secondary",
  compact = false, expand = false, disabled = false
}: ActionButtonProps) {
  const fill = disabled
    ? (variant === "quiet" ? "clear" : "#26292D")
    : variant === "primary" ? "#F0F2F4"
    : variant === "destructive" ? "#3B252B"
    : variant === "quiet" ? "clear" : "#353A40"
  const foreground = disabled ? "#777D84"
    : variant === "primary" ? "#121417"
    : variant === "destructive" ? "#FF9CA8"
    : variant === "quiet" ? "#AEB4BC" : "#F0F2F4"
  return (
    <Button action={action} disabled={disabled} buttonStyle="plain"
      frame={expand ? { maxWidth: "infinity" } : undefined}>
      <HStack spacing={6} alignment="center"
        frame={expand ? { maxWidth: "infinity", height: 46 } : { height: compact ? 40 : 46 }}
        padding={{ horizontal: compact ? 10 : 14 }}
        background={<RoundedRectangle cornerRadius={compact ? 10 : 12} style="continuous" fill={fill} />}>
        {icon ? <Image systemName={icon} font={compact ? 13 : 15} foregroundStyle={foreground} /> : null}
        <Text font={{ name: "system-bold", size: compact ? 13 : 15 }}
          foregroundStyle={foreground} lineLimit={1}>{title}</Text>
      </HStack>
    </Button>
  )
}

export { ActionButton }
