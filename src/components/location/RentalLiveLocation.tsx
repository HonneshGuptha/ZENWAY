import * as React from "react"
import { MapPin } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"
import {
  captureRentalLocation, getRentalLocation, isRentalLocationEligible, publishRentalLocation, stopRentalLocation,
  type RentalLocationBooking, type VisibleRentalLocation,
} from "@/services/rentalLocationService"
import { createRentalLocationSession, type LocationShareState } from "@/services/rentalLocationSession"

const RentalLiveMap = React.lazy(() => import("./RentalLiveMap").then(m => ({ default: m.RentalLiveMap })))

export function RentalLiveLocation({ booking, role, userId }: {
  booking: RentalLocationBooking; role: "owner" | "renter"; userId: string
}) {
  const [clock, setClock] = React.useState(Date.now)
  React.useEffect(() => {
    if (!["accepted", "active"].includes(booking.status) || booking.renter_confirmed_at || booking.owner_confirmed_at) return
    const start = Date.parse(booking.start_time)
    const end = Date.parse(booking.end_time)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return
    let timer: number | undefined
    const refresh = () => {
      window.clearTimeout(timer)
      const now = Date.now()
      setClock(now)
      const boundary = now < start ? start : end
      // Historical rentals require no clock. Future and active rentals wake at
      // the next boundary (or once per minute for system-clock adjustments).
      if (now < end) timer = window.setTimeout(refresh, Math.min(boundary - now, 60_000))
    }
    refresh()
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [booking.status, booking.start_time, booking.end_time, booking.renter_confirmed_at, booking.owner_confirmed_at])
  if (!isRentalLocationEligible(booking, clock)) {
    if (!["accepted", "active"].includes(booking.status)) return null
    const start = Date.parse(booking.start_time)
    const end = Date.parse(booking.end_time)
    const detail = booking.renter_confirmed_at || booking.owner_confirmed_at
      ? "Location sharing has ended because completion was confirmed."
      : !Number.isFinite(start) || !Number.isFinite(end) || end <= start
        ? "Location sharing is unavailable because the rental schedule is invalid."
        : clock < start
          ? `Available when your rental starts at ${new Date(start).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.`
          : clock >= end
            ? "Location sharing has ended because the scheduled rental window is over."
            : "Location sharing is available after both participants confirm vehicle handover."
    return (
      <section className="rounded-lg border border-border p-3 space-y-2">
        <h3 className="flex items-center gap-1.5 font-semibold text-foreground"><MapPin className="size-4" /> Rental live location</h3>
        <p className="text-muted-foreground">{detail}</p>
      </section>
    )
  }
  const key = `${userId}:${booking.id}:${role}`
  return role === "renter"
    ? <RenterShare key={key} booking={booking} />
    : <OwnerLocation key={key} bookingId={booking.id} userId={userId} />
}

function RenterShare({ booking }: { booking: RentalLocationBooking }) {
  const [status, setStatus] = React.useState<LocationShareState>("idle")
  const [message, setMessage] = React.useState("")
  const session = React.useRef<ReturnType<typeof createRentalLocationSession> | null>(null)
  const bookingRef = React.useRef(booking)
  React.useEffect(() => { bookingRef.current = booking }, [booking])
  React.useEffect(() => {
    const controller = createRentalLocationSession({
      capture: captureRentalLocation,
      publish: (token, first, fix) => publishRentalLocation(booking.id, token, first, fix),
      revoke: (token) => stopRentalLocation(booking.id, token),
      canShare: () => !document.hidden && isRentalLocationEligible(bookingRef.current),
      createToken: () => crypto.randomUUID(),
      onState: (next, detail) => { setStatus(next); setMessage(detail) },
    })
    session.current = controller
    const onVisibility = () => {
      if (document.hidden) void controller.stop("Sharing paused when you left the foreground. Start again to resume.")
    }
    const onPageHide = () => { void controller.stop() }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", onPageHide)
    return () => {
      session.current = null
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", onPageHide)
      controller.dispose()
    }
  }, [booking.id])

  const active = status === "starting" || status === "sharing"
  return (
    <section className="rounded-lg border border-border p-3 space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground"><MapPin className="size-4" /> Rental live location</h3>
      <p>Optional: your booking owner can see your latest location and accuracy during this rental. No route history. Keep this page open; leaving it stops updates. If the owner opens a street map, its tile provider may receive an approximate map area.</p>
      {message && <p role="status" className={status === "error" ? "text-destructive" : "text-foreground"}>{message}</p>}
      {active ? (
        <Button type="button" size="sm" variant="outline" onClick={() => void session.current?.stop()}>Stop sharing</Button>
      ) : (
        <Button type="button" size="sm" disabled={status === "stopping"} onClick={() => session.current?.start()}>
          {status === "stopping" ? "Stopping…" : "Start sharing location"}
        </Button>
      )}
    </section>
  )
}

function OwnerLocation({ bookingId, userId }: { bookingId: string; userId: string }) {
  const [open, setOpen] = React.useState(false)
  const [fix, setFix] = React.useState<VisibleRentalLocation | null>(null)
  const [mapOpen, setMapOpen] = React.useState(false)
  const [state, setState] = React.useState<"loading" | "empty" | "ready" | "error">("empty")
  const [clock, setClock] = React.useState(Date.now)
  const refreshRef = React.useRef<() => void>(() => {})
  const refresh = React.useCallback(() => refreshRef.current(), [])

  useRealtimeInvalidation({
    enabled: open, topic: `rent-location:${bookingId}`, cleanupScope: `rent-location:${bookingId}:${userId}`,
    onRefresh: refresh, logLabel: "Rental live location",
  })

  React.useEffect(() => {
    if (!open) return
    let alive = true
    let inFlight = false
    let generation = 0
    let pending = false
    const refreshLocation = async () => {
      if (!alive || document.hidden) return
      if (inFlight) { pending = true; return }
      inFlight = true
      const request = ++generation
      try {
        const next = await getRentalLocation(bookingId)
        if (!alive || request !== generation || document.hidden) return
        setFix(next)
        setState(next ? "ready" : "empty")
        if (!next) setMapOpen(false)
      } catch {
        if (!alive || request !== generation) return
        setFix(null)
        setMapOpen(false)
        setState("error")
      } finally {
        inFlight = false
        if (pending && alive && !document.hidden) {
          pending = false
          void refreshLocation()
        }
      }
    }
    refreshRef.current = () => { void refreshLocation() }
    const onVisibility = () => {
      if (document.hidden) {
        generation++
        setFix(null)
        setMapOpen(false)
        setState("loading")
      } else {
        void refreshLocation()
      }
    }
    void refreshLocation()
    const poll = window.setInterval(() => { void refreshLocation() }, 10_000)
    const expiration = window.setInterval(() => setClock(Date.now()), 1000)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      alive = false
      refreshRef.current = () => {}
      window.clearInterval(poll)
      window.clearInterval(expiration)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [bookingId, open])

  const visibleFix = open && fix && Date.parse(fix.visible_until) > clock ? fix : null
  const latestTime = visibleFix ? new Date(visibleFix.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : ""
  return (
    <section className="rounded-lg border border-border p-3 space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground"><MapPin className="size-4" /> Rental live location</h3>
      <Button type="button" variant="outline" size="sm" onClick={() => {
        if (open) {
          setOpen(false); setFix(null); setMapOpen(false)
        } else { setClock(Date.now()); setState("loading"); setOpen(true) }
      }}>{open ? "Close location" : "View shared location"}</Button>
      {open && <div className="space-y-2">
        {visibleFix ? <>
          <p role="status">Last updated {latestTime} · accuracy ±{Math.round(visibleFix.accuracy)} m</p>
          <p className="font-mono text-foreground">{visibleFix.latitude.toFixed(5)}, {visibleFix.longitude.toFixed(5)}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setMapOpen(old => !old)}>{mapOpen ? "Hide street map" : "Show street map (OpenStreetMap)"}</Button>
          {mapOpen && <React.Suspense fallback={<p>Loading map…</p>}><RentalLiveMap fix={visibleFix} /></React.Suspense>}
        </> : <p role="status">{state === "loading" ? "Checking location…" : state === "error" ? "Location unavailable. Retrying while this panel is open." : "No current location shared."}</p>}
      </div>}
    </section>
  )
}
