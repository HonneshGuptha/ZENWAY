import * as React from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { ZenwayMascot } from "@/components/ui/ZenwayMascot"
import { Search, Handshake, CheckCircle2, Wallet, ArrowRight, ArrowLeft } from "lucide-react"

export interface WalkthroughModalProps {
  isOpen: boolean
  onSkip: () => void
  onDone: () => void
}

const STEPS = [
  {
    title: "1. Browse",
    description:
      "Explore verified campus vehicles, rides, and parcel requests from fellow students.",
    icon: Search,
  },
  {
    title: "2. Request or Offer",
    description:
      "Send a booking request or delivery offer. Your phone and UPI details stay private until accepted.",
    icon: Handshake,
  },
  {
    title: "3. Complete",
    description:
      "Meet at a campus landmark and both participants confirm completion in the app.",
    icon: CheckCircle2,
  },
  {
    title: "4. Pay or Receive",
    description:
      "Use Pay with UPI or Show QR, tap I've paid after transferring, and let the provider confirm receipt.",
    icon: Wallet,
  },
] as const

export const WalkthroughModal: React.FC<WalkthroughModalProps> = ({
  isOpen,
  onSkip,
  onDone,
}) => {
  const [stepIndex, setStepIndex] = React.useState(0)
  const currentStep = STEPS[stepIndex]
  const Icon = currentStep.icon
  const isLastStep = stepIndex === STEPS.length - 1

  const handleClose = (open: boolean) => {
    if (!open) {
      setStepIndex(0)
      onSkip()
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col items-center gap-4 overflow-y-auto rounded-3xl bg-card p-6 text-center text-card-foreground sm:max-w-md sm:p-7">
        <DialogTitle className="sr-only">How ZENWAY works</DialogTitle>

        <div className="flex w-full items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            How ZENWAY works
          </span>
          <button
            type="button"
            onClick={() => {
              setStepIndex(0)
              onSkip()
            }}
            className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Skip
          </button>
        </div>

        <div className="flex flex-col items-center gap-2 py-1">
          <ZenwayMascot pose="walkthrough" size={84} />
          <div className="flex size-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Icon className="size-5" />
          </div>
        </div>

        <div className="space-y-2">
          <h2 className="font-heading text-lg font-bold text-foreground">
            {currentStep.title}
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {currentStep.description}
          </p>
        </div>

        {/* Step dots */}
        <div className="flex items-center gap-1.5" aria-label={`Step ${stepIndex + 1} of ${STEPS.length}`}>
          {STEPS.map((s, idx) => (
            <button
              key={s.title}
              type="button"
              aria-label={`Go to ${s.title}`}
              onClick={() => setStepIndex(idx)}
              className={`h-2 rounded-full transition-all cursor-pointer ${
                idx === stepIndex ? "w-6 bg-primary" : "w-2 bg-muted-foreground/30"
              }`}
            />
          ))}
        </div>

        <div className="flex w-full items-center justify-between gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={stepIndex === 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            className="gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back</span>
          </Button>

          {isLastStep ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setStepIndex(0)
                onDone()
              }}
              className="gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <span>Done</span>
              <CheckCircle2 className="size-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => setStepIndex((i) => Math.min(STEPS.length - 1, i + 1))}
              className="gap-1.5 cursor-pointer"
            >
              <span>Next</span>
              <ArrowRight className="size-3.5" />
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
