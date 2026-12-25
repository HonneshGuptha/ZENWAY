import * as React from "react"
import { MapPin } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"
import { captureRentalLocation } from "@/services/rentalLocationService"
import { createRentalLocationSession, type LocationShareState } from "@/services/rentalLocationSession"
import { getRidePickup, confirmRidePickup, publishRidePickup, stopRidePickup, type RidePickupState } from "@/services/ridePickupService"

const PickupMap = React.lazy(() => import("@/components/location/RentalLiveMap").then(m => ({ default: m.RentalLiveMap })))

/** Mount only in an accepted, dedicated booking workspace; key by booking and session. */
export function RidePickupPanel({ bookingId, userId, onStarted }: { bookingId: string; userId: string; onStarted?: () => void | Promise<void> }) {
  const [state, setState] = React.useState<RidePickupState | null>(null)
  const [showLocation, setShowLocation] = React.useState(false)
  const [mapOpen, setMapOpen] = React.useState(false)
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [privacyClosed, setPrivacyClosed] = React.useState(false)
  const busyRef = React.useRef(false)
  const startedReported = React.useRef(false)
  const [clock, setClock] = React.useState(Date.now)
  const refreshRef = React.useRef<() => Promise<void>>(async () => {})
  const refresh = React.useCallback(() => refreshRef.current(), [])
  useRealtimeInvalidation({ enabled: true, topic: `ride-pickup:${userId}`, cleanupScope: `ride-pickup:${userId}`, onRefresh: refresh, logLabel: "Ride pickup" })

  React.useEffect(() => {
    let alive = true
    let inFlight = false
    let pending = false
    let generation = 0
    const read = async () => {
      if (!alive || document.hidden) return
      if (inFlight) { pending = true; return }
      inFlight = true
      const request = ++generation
      try {
        const next = await getRidePickup(bookingId, showLocation)
        if (!alive || request !== generation || document.hidden) return
        if (next?.driver_confirmed_at || next?.passenger_confirmed_at) setPrivacyClosed(true)
        setState(next)
        if (next?.driver_confirmed_at && next.passenger_confirmed_at && !startedReported.current) {
          startedReported.current = true
          void onStarted?.()
        }
        setError(next ? "" : "Pickup unavailable.")
        if (!next?.peer_location) setMapOpen(false)
      } catch {
        if (alive && request === generation) { setState(null); setMapOpen(false); setError("Pickup unavailable. Retrying…") }
      } finally {
        inFlight = false
        if (pending && alive && !document.hidden) { pending = false; void read() }
      }
    }
    refreshRef.current = read
    const onVisibility = () => {
      if (document.hidden) { generation++; setState(null); setMapOpen(false) }
      else void read()
    }
    void read()
    const poll = window.setInterval(() => void read(), 10_000)
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      alive = false
      refreshRef.current = async () => {}
      clearInterval(poll); clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [bookingId, showLocation, onStarted])

  const ownConfirmed = state?.role === "driver" ? state.driver_confirmed_at : state?.passenger_confirmed_at
  const bothConfirmed = !!state?.driver_confirmed_at && !!state.passenger_confirmed_at
  const peer = state?.role === "driver" ? "passenger" : "driver"
  const canShare = !privacyClosed && !!state?.can_share && Date.parse(state.share_until) > clock && !busy
  const fix = canShare && showLocation && state?.peer_location && Date.parse(state.peer_location.visible_until) > clock ? state.peer_location : null
  const confirm = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true); setMapOpen(false)
    try { await confirmRidePickup(bookingId); setPrivacyClosed(true); setState(old => old ? { ...old, can_share: false, peer_location: null } : null); await refresh() }
    catch (err) { setError(err instanceof Error ? err.message : "Pickup confirmation unavailable.") }
    finally { busyRef.current = false; setBusy(false) }
  }
  return (
    <section className="rounded-lg border border-border p-3 space-y-2" aria-label="Ride pickup coordination">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground"><MapPin className="size-4" /> Ride pickup</h3>
      {error && <p role="status">{error}</p>}
      {!state && !error && <p role="status">Checking pickup status…</p>}
      {state && <>
        <p role="status">{bothConfirmed ? "Pickup confirmed by both students. Live location ended." : state.driver_confirmed_at || state.passenger_confirmed_at ? "Pickup confirmation received. Location sharing ended." : !state.can_confirm ? "Pickup coordination closed." : "Meet your booking partner before confirming pickup."}</p>
        {canShare && <>
          <p>Optional: only your booked {peer} sees your latest fix. No route history. Leaving this page stops updates. Map tiles may reveal an approximate area to the tile provider.</p>
          <PickupShare bookingId={bookingId} peer={peer} />
          <Button type="button" size="sm" variant="outline" onClick={() => {setShowLocation(old => !old); setState(old => old ? { ...old, peer_location: null } : null); setMapOpen(false)}}>{showLocation ? "Close shared location" : `View ${peer} location`}</Button>
          {showLocation && (fix ? <div className="space-y-2">
            <p role="status">Last updated {new Date(fix.updated_at).toLocaleTimeString()} · accuracy ±{Math.round(fix.accuracy)} m</p>
            <p className="font-mono">{fix.latitude.toFixed(5)}, {fix.longitude.toFixed(5)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setMapOpen(old => !old)}>{mapOpen ? "Hide map" : "Show street map"}</Button>
            {mapOpen && <React.Suspense fallback={<p>Loading map…</p>}><PickupMap fix={fix} label="Latest shared pickup position map" /></React.Suspense>}
          </div> : <p role="status">No current location shared.</p>)}
        </>}
        {state.can_confirm && !ownConfirmed && <Button type="button" size="sm" disabled={busy} onClick={() => void confirm()}>{busy ? "Confirming…" : "Confirm pickup — we have met"}</Button>}
        {ownConfirmed && !bothConfirmed && <p>Awaiting your {peer}'s pickup confirmation.</p>}
      </>}
    </section>
  )
}

function PickupShare({ bookingId, peer }: { bookingId: string; peer: string }) {
  const [status, setStatus] = React.useState<LocationShareState>("idle")
  const [message, setMessage] = React.useState("")
  const controller = React.useRef<ReturnType<typeof createRentalLocationSession> | null>(null)
  React.useEffect(() => {
    const session = createRentalLocationSession({
      capture: captureRentalLocation,
      publish: (token, first, fix) => publishRidePickup(bookingId, token, first, fix),
      revoke: token => stopRidePickup(bookingId, token),
      canShare: () => !document.hidden,
      createToken: () => crypto.randomUUID(),
      onState: (next, detail) => { setStatus(next); setMessage(detail) },
      serviceLabel: "ride pickup", recipientLabel: peer,
    })
    controller.current = session
    const onVisibility = () => { if (document.hidden) void session.stop("Sharing paused. Start again in the foreground.") }
    const onPageHide = () => { void session.stop() }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", onPageHide)
    return () => { controller.current = null; session.dispose(); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("pagehide", onPageHide) }
  }, [bookingId, peer])
  return <div className="space-y-1">
    {message && <p role="status">{message}</p>}
    {status === "sharing" || status === "starting"
      ? <Button type="button" size="sm" variant="outline" onClick={() => void controller.current?.stop()}>Stop sharing</Button>
      : <Button type="button" size="sm" disabled={status === "stopping"} onClick={() => controller.current?.start()}>Start sharing location</Button>}
  </div>
}
