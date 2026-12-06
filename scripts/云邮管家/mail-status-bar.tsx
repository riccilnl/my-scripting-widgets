import { Button, HStack, Image, ProgressView, Text, VStack, useEffect, useRef, useState } from "scripting"

export type MailStatusBarProps = {
  status: string
  busy?: boolean
  statusError?: boolean
  feedback?: string
  feedbackError?: boolean
  feedbackRevision?: unknown
  undoCount?: number
  undoKey?: string
  onUndo?: () => void | Promise<void>
  undoDisabled?: boolean
}

type ToastEvent = Pick<MailStatusBarProps, "status" | "busy" | "statusError" | "feedback" | "feedbackError" | "feedbackRevision" | "undoCount" | "undoKey">

// Only new activity may re-open a dismissed notification. In particular, an
// existing undo token or unchanged error must not keep the overlay alive.
export function mailToastChanges(previous: ToastEvent | undefined, next: ToastEvent) {
  return {
    feedbackChanged: Boolean(next.feedback && (previous?.feedback !== next.feedback || previous?.feedbackError !== next.feedbackError || previous?.feedbackRevision !== next.feedbackRevision)),
    errorChanged: Boolean(next.statusError && (!previous?.statusError || previous.status !== next.status)),
    undoChanged: Boolean(next.undoCount && (next.undoCount !== previous?.undoCount || next.undoKey !== previous?.undoKey)),
    completed: Boolean(previous?.busy && !next.busy),
  }
}
export function mailToastDuration(previous: ToastEvent | undefined, next: ToastEvent, active = { feedback: false, undo: false }): number | undefined {
  if (next.busy) return 0
  const { feedbackChanged, errorChanged, undoChanged, completed } = mailToastChanges(previous, next)
  if (!feedbackChanged && !errorChanged && !undoChanged && !completed) return undefined
  if (next.statusError || (next.feedbackError && (feedbackChanged || active.feedback))) return 10000
  if (undoChanged || (active.undo && next.undoCount)) return 8000
  return feedbackChanged || active.feedback ? 4000 : 2000
}

export function showMailStatusDetails({ status, feedback, undoCount }: MailStatusBarProps) {
  const lines = [status, feedback, undoCount ? "可撤销 " + undoCount + " 项操作" : ""].filter(Boolean)
  Dialog.alert({ title: "邮件状态", message: lines.join("\n\n") })
}

export function useMailStatusOverlay(props: MailStatusBarProps) {
  const hidden = { visible: false, feedback: false, undo: false }
  const [presentation, setPresentation] = useState(hidden)
  const live = useRef(presentation)
  const previous = useRef<ToastEvent | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function publish(value: typeof presentation) {
    live.current = value
    setPresentation(value)
  }
  function cancelTimer() {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }
  useEffect(() => {
    const next: ToastEvent = {
      busy: props.busy, status: props.status, statusError: props.statusError,
      feedback: props.feedback, feedbackError: props.feedbackError, feedbackRevision: props.feedbackRevision,
      undoCount: props.undoCount, undoKey: props.undoKey,
    }
    const changes = mailToastChanges(previous.current, next)
    const active = {
      feedback: Boolean(next.feedback && (changes.feedbackChanged || live.current.feedback)),
      undo: Boolean(next.undoCount && (changes.undoChanged || live.current.undo)),
    }
    const duration = mailToastDuration(previous.current, next, active)
    previous.current = next
    if (duration === undefined) return
    cancelTimer()
    publish({ visible: true, ...active })
    if (duration > 0) timer.current = setTimeout(() => {
      timer.current = undefined
      publish(hidden)
    }, duration)
  }, [props.busy, props.status, props.statusError, props.feedback, props.feedbackError, props.feedbackRevision, props.undoCount, props.undoKey])
  useEffect(() => () => { cancelTimer() }, [])
  function dismiss() {
    cancelTimer()
    publish(hidden)
  }
  const nextChanges = mailToastChanges(previous.current, props)
  const showFeedback = presentation.feedback || nextChanges.feedbackChanged
  const showUndo = presentation.undo || nextChanges.undoChanged
  return props.busy || presentation.visible ? {
    alignment: "bottom" as const,
    content: <MailStatusBar {...props} feedback={showFeedback ? props.feedback : ""}
      feedbackError={showFeedback && props.feedbackError} undoCount={showUndo ? props.undoCount : 0}
      onDetails={() => showMailStatusDetails(props)} onDismiss={dismiss} />,
  } : undefined
}

// A true overlay: it does not reserve or alter the List's layout, and its
// node is absent after dismissal. Use system material for light/dark mode.
export function MailStatusBar({ onDismiss, onDetails, ...props }: MailStatusBarProps & { onDismiss: () => void; onDetails?: () => void }) {
  const { status, busy = false, statusError = false, feedback = "", feedbackError = false, undoCount = 0, onUndo, undoDisabled = false } = props
  const hasError = statusError || feedbackError
  const title = feedback || (!busy && undoCount && !statusError ? "可撤销最近操作" : status) || "同步完成"
  const subtitle = feedback && status && feedback !== status && (busy || statusError) ? status : ""
  const icon = hasError ? "exclamationmark.circle.fill" : undoCount ? "checkmark.circle.fill" : "checkmark.circle"
  return <HStack padding={{ horizontal: 16, bottom: 12 }}><HStack spacing={10} padding={{ horizontal: 12, vertical: 9 }}
    frame={{ minHeight: 48, maxWidth: 340 }} background="regularMaterial" clipShape={{ type: "rect", cornerRadius: 23, style: "continuous" }}
    shadow={{ color: "rgba(0, 0, 0, 0.18)", radius: 9, x: 0, y: 3 }}>
    <Button action={onDetails || (() => showMailStatusDetails(props))} buttonStyle="plain" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={9} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <HStack frame={{ width: 26, height: 26 }}>
          {busy && !feedbackError ? <ProgressView /> : <Image systemName={icon} font="title3" foregroundStyle={hasError ? "systemRed" : "systemBlue"} />}
        </HStack>
        <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="subheadline" fontWeight="medium" foregroundStyle={feedbackError || (!feedback && statusError) ? "systemRed" : "label"} lineLimit={1}>{title}</Text>
          {subtitle ? <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>{subtitle}</Text> : null}
        </VStack>
      </HStack>
    </Button>
    {undoCount > 0 && onUndo ? <Button action={onUndo} disabled={undoDisabled} buttonStyle="plain">
      <Text font="subheadline" fontWeight="semibold" foregroundStyle="systemBlue" padding={{ horizontal: 10, vertical: 7 }} background={{ light: "#E7F0FF", dark: "#203E66" }} clipShape="capsule">撤销</Text>
    </Button> : null}
    {!busy ? <Button action={onDismiss} buttonStyle="plain" frame={{ width: 28, height: 32 }}>
      <Image systemName="xmark" font="caption" foregroundStyle="secondaryLabel" />
    </Button> : null}
  </HStack></HStack>
}
