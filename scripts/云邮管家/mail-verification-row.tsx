import { Button, HStack, Image, Spacer, Text, useEffect, useRef, useState } from "scripting"

type CopyState = "idle" | "copying" | "copied" | "failed"

export function useVerificationCopy(code: string | undefined) {
  const [feedback, setFeedback] = useState<{ code: string; state: CopyState } | null>(null)
  const revision = useRef(0)
  const pending = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function cancelTimer() {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }
  useEffect(() => {
    setFeedback(null)
    return () => {
      revision.current++
      pending.current = false
      cancelTimer()
    }
  }, [code])
  const state: CopyState = feedback && feedback.code === code ? feedback.state : "idle"
  async function copy() {
    if (!code || pending.current) return
    pending.current = true
    const request = ++revision.current
    cancelTimer()
    setFeedback({ code, state: "copying" })
    let result: CopyState
    try {
      await Pasteboard.setString(code)
      result = "copied"
    } catch {
      result = "failed"
    }
    if (request !== revision.current) return
    pending.current = false
    setFeedback({ code, state: result })
    if (result === "copied") {
      try { HapticFeedback.notificationSuccess() } catch {}
    }
    timer.current = setTimeout(() => {
      timer.current = undefined
      if (request === revision.current) setFeedback(null)
    }, 2000)
  }
  return { state, copy }
}

export function VerificationCodeRow({ code, state, onCopy }: {
  code: string; state: CopyState; onCopy: () => void | Promise<void>
}) {
  const copied = state === "copied", failed = state === "failed"
  const title = copied ? "已复制" : failed ? "重试" : state === "copying" ? "复制中" : "复制"
  const color = copied ? "systemGreen" : failed ? "systemRed" : "systemBlue"
  return <Button action={onCopy} disabled={state === "copying"} buttonStyle="plain" frame={{ maxWidth: "infinity" }}>
    <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }} frame={{ minHeight: 44, maxWidth: "infinity", alignment: "leading" }}
      background="tertiarySystemFill" clipShape={{ type: "rect", cornerRadius: 12, style: "continuous" }} contentShape={{ type: "rect", cornerRadius: 12 }}>
      <Text font="subheadline" foregroundStyle="secondaryLabel" fixedSize>验证码</Text>
      <Spacer minLength={4} />
      <Text font="title3" fontWeight="semibold" foregroundStyle="label" lineLimit={1} layoutPriority={1}>{code}</Text>
      <HStack spacing={4} frame={{ width: 70, alignment: "trailing" }}>
        <Image systemName={copied ? "checkmark" : failed ? "arrow.clockwise" : "doc.on.doc"} font="footnote" foregroundStyle={color} fixedSize />
        <Text font="caption" fontWeight="medium" foregroundStyle={color} lineLimit={1}>{title}</Text>
      </HStack>
    </HStack>
  </Button>
}
