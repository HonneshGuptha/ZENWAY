import * as React from "react"
import { hasSeenIntro, markIntroSeen, prefersReducedMotion } from "./mascotConstants"
import { INTRO_DURATION_MS, renderIntroFrame } from "./mascotIntroRig"

interface EntryIntroProps { onComplete: () => void }

/** A single articulated vector timeline. No swapped images or per-frame React state. */
export function EntryIntro({ onComplete }: EntryIntroProps) {
  const vectorRef = React.useRef<SVGSVGElement>(null)
  const completed = React.useRef(false)
  const onCompleteRef = React.useRef(onComplete)
  React.useEffect(() => { onCompleteRef.current = onComplete }, [onComplete])
  const finish = React.useCallback(() => {
    if (completed.current) return
    completed.current = true
    markIntroSeen()
    onCompleteRef.current()
  }, [])

  React.useEffect(() => {
    if (hasSeenIntro() || prefersReducedMotion()) {
      finish()
      return
    }
    const vector = vectorRef.current
    if (!vector) { finish(); return }
    let frame = 0
    let started: number | null = null
    let lastPaint = -Infinity
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    const onReducedMotion = () => { if (media?.matches) finish() }
    const onVisibility = () => { if (document.hidden) finish() }
    const tick = (now: number) => {
      if (completed.current) return
      started ??= now
      const elapsed = now - started
      if (elapsed >= INTRO_DURATION_MS) { finish(); return }
      // Cap to 60fps even on high-refresh displays. The rig accepts only a
      // numeric time and produces fixed, internally authored SVG shapes.
      if (now - lastPaint >= 15) {
        vector.innerHTML = renderIntroFrame(elapsed / 1000)
        lastPaint = now
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    const watchdog = window.setTimeout(finish, INTRO_DURATION_MS + 500)
    media?.addEventListener?.("change", onReducedMotion)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(watchdog)
      media?.removeEventListener?.("change", onReducedMotion)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [finish])

  return (
    <div role="dialog" aria-label="ZENWAY Origin Intro Animation" className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background text-foreground overflow-hidden">
      <svg ref={vectorRef} viewBox="0 0 480 340" aria-hidden="true" className="w-full max-w-xl h-auto px-4" />
      <button type="button" onClick={finish} className="mt-6 min-h-11 px-5 rounded-full border border-border text-sm">Skip intro</button>
    </div>
  )
}
