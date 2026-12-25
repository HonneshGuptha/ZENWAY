import * as React from "react"
import { motion, AnimatePresence } from "motion/react"
import { ZenwayLogo } from "@/components/brand/ZenwayLogo"
import { ZenwayMascot, type MascotPose } from "./ZenwayMascot"
import { hasSeenIntro, markIntroSeen, prefersReducedMotion } from "./mascotConstants"

interface EntryIntroProps { onComplete: () => void }
const stages: { pose: MascotPose; caption: string }[] = [
  { pose: "intro", caption: "Meet your campus companion" },
  { pose: "helmet-on", caption: "Ready to move" },
  { pose: "mount", caption: "Let's go" },
  { pose: "loader", caption: "Your campus, connected" },
]

/** First-visit reveal with the approved static pose sequence. */
export function EntryIntro({ onComplete }: EntryIntroProps) {
  const [stage, setStage] = React.useState(-1)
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
    const timers = [850, 1500, 2150, 2800].map((ms, index) => window.setTimeout(() => setStage(index), ms))
    timers.push(window.setTimeout(finish, 3600))
    return () => timers.forEach(window.clearTimeout)
  }, [finish])

  return (
    <div role="dialog" aria-label="ZENWAY Origin Intro Animation" className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background text-foreground overflow-hidden">
      {stages.map(s => <link key={s.pose} rel="preload" as="image" href={`/assets/mascot/zen-${s.pose}.svg`} />)}
      <div className="flex flex-col items-center w-full max-w-lg px-8">
        <div className="h-64 sm:h-80 w-full flex items-center justify-center">
          <AnimatePresence mode="wait">
            {stage === -1 ? (
              <motion.div key="logo" initial={{ opacity: 0, scale: .94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: .2 }}>
                <ZenwayLogo size="xl" />
              </motion.div>
            ) : (
              <motion.div key={stage} initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} exit={stage === 3 ? { x: 150, opacity: 0 } : { opacity: 0 }} transition={{ duration: .16 }}>
                <ZenwayMascot pose={stages[stage].pose} size={380} className="max-w-full" />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <p className="text-sm text-muted-foreground h-6">{stage < 0 ? "ZENWAY" : stages[stage].caption}</p>
        <button type="button" onClick={finish} className="mt-6 min-h-11 px-5 rounded-full border border-border text-sm">Skip intro</button>
      </div>
    </div>
  )
}
