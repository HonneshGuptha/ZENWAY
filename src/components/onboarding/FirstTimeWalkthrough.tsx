import { useEffect, useRef, useState } from "react"
import { WalkthroughModal } from "@/components/onboarding/WalkthroughModal"
import { supabase } from "@/lib/supabase"

export function FirstTimeWalkthrough() {
  const [isOpen, setIsOpen] = useState(false)
  const claim = useRef<PromiseLike<boolean> | null>(null)

  useEffect(() => {
    let active = true
    // Reuse the in-flight claim when React replays this effect in development.
    claim.current ??= supabase.rpc("claim_student_walkthrough").then(
      ({ data, error }) => !error && data === true,
      () => false,
    )

    void claim.current.then((claimed) => {
      if (active && claimed) setIsOpen(true)
    })

    return () => { active = false }
  }, [])

  const dismiss = () => setIsOpen(false)
  return <WalkthroughModal isOpen={isOpen} onSkip={dismiss} onDone={dismiss} />
}
