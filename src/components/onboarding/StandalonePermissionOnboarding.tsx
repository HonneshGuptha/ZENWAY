import * as React from "react"
import { MapPin, Bell, ShieldCheck, Compass, CheckCircle2, AlertCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ZenwayLogo } from "@/components/brand/ZenwayLogo"
import {
  markStandaloneOnboardingComplete,
  type LocationPermissionOutcome,
} from "@/utils/standaloneOnboarding"

interface StandalonePermissionOnboardingProps {
  onComplete: () => void
}

export function StandalonePermissionOnboarding({ onComplete }: StandalonePermissionOnboardingProps) {
  const [status, setStatus] = React.useState<"idle" | "requesting" | "granted" | "denied" | "unavailable">("idle")
  const [feedback, setFeedback] = React.useState<string>("")

  React.useEffect(() => {
    let cancelled = false
    async function checkExistingPermission() {
      try {
        if (typeof navigator === "undefined" || !("permissions" in navigator)) return
        const perm = await navigator.permissions.query({ name: "geolocation" as PermissionName })
        if (cancelled) return
        if (perm.state === "denied") {
          setStatus("denied")
          setFeedback("Location permission is currently blocked in browser/device settings. You can still choose campus landmarks or drop a map pin manually.")
        } else if (perm.state === "granted") {
          setStatus("granted")
          setFeedback("Location access is already enabled for foreground campus pickup and active handoff.")
        }
      } catch {
        // Safari/older WebViews may throw on permissions.query('geolocation')
      }
    }
    void checkExistingPermission()
    return () => {
      cancelled = true
    }
  }, [])

  const finish = (outcome: LocationPermissionOutcome) => {
    markStandaloneOnboardingComplete(outcome)
    onComplete()
  }

  const handleAllowLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("unavailable")
      setFeedback("Location is unavailable on this device. Campus landmarks (MSRUAS Peenya) and manual map pins remain available.")
      return
    }
    setStatus("requesting")
    setFeedback("")
    navigator.geolocation.getCurrentPosition(
      () => {
        setStatus("granted")
        setFeedback("Location enabled (precise or approximate as selected). Live sharing only runs when you explicitly start it during an active exchange.")
        markStandaloneOnboardingComplete("granted")
      },
      (err) => {
        if (err.code === 1) {
          setStatus("denied")
          setFeedback("Location permission was not granted. ZENWAY will not ask again on launch — you can always choose campus landmarks or drop a map pin manually.")
          markStandaloneOnboardingComplete("denied")
        } else {
          setStatus("unavailable")
          setFeedback("Could not detect your current location right now. Campus landmarks and manual map pins remain available.")
          markStandaloneOnboardingComplete("unavailable")
        }
      },
      { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 }
    )
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md rounded-3xl border border-border/80 bg-card p-6 sm:p-7 shadow-xl space-y-6">
        <div className="flex items-center justify-between">
          <ZenwayLogo size="sm" />
          <span className="text-[11px] font-mono uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-primary/10 text-primary font-semibold">
            Installed App Setup
          </span>
        </div>

        <div className="space-y-2">
          <h1 className="font-heading text-xl sm:text-2xl font-extrabold tracking-tight text-foreground">
            Campus permissions, on your terms
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
            ZENWAY only uses device permissions when you explicitly trigger a feature — never in the background.
          </p>
        </div>

        <div className="space-y-3">
          <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5 flex items-start gap-3">
            <div className="size-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <MapPin className="size-4" />
            </div>
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-foreground">Foreground Location (Optional)</p>
              <p className="text-muted-foreground leading-relaxed">
                Centers campus pickup spots near MSRUAS Peenya and powers opt-in live location during active RENT or RIDE handoffs.
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5 flex items-start gap-3">
            <div className="size-9 rounded-xl bg-muted text-muted-foreground flex items-center justify-center shrink-0">
              <Bell className="size-4" />
            </div>
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-foreground">In-App &amp; Future Push Alerts</p>
              <p className="text-muted-foreground leading-relaxed">
                Booking updates appear in-app automatically. Optional device push notifications will be configurable once Web Push is enabled.
              </p>
            </div>
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`rounded-xl border p-3 text-xs flex items-start gap-2 ${
              status === "granted"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            }`}
          >
            {status === "granted" ? (
              <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="size-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback}</span>
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          {status === "granted" ? (
            <Button
              type="button"
              onClick={() => finish("granted")}
              className="w-full h-11 rounded-xl font-semibold text-sm cursor-pointer"
            >
              Continue to ZENWAY
            </Button>
          ) : (
            <Button
              type="button"
              onClick={handleAllowLocation}
              disabled={status === "requesting" || status === "denied"}
              className="w-full h-11 rounded-xl font-semibold text-sm cursor-pointer gap-2"
            >
              <Compass className="size-4" />
              <span>{status === "requesting" ? "Requesting Location..." : "Continue to Allow Location"}</span>
            </Button>
          )}

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => finish("manual")}
              className="h-10 rounded-xl text-xs font-semibold cursor-pointer"
            >
              Choose Manually
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => finish("deferred")}
              className="h-10 rounded-xl text-xs font-semibold text-muted-foreground cursor-pointer"
            >
              Not Now
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
          <ShieldCheck className="size-3.5 text-primary shrink-0" />
          <span>No background tracking · No contact or SIM access</span>
        </div>
      </div>
    </div>
  )
}
