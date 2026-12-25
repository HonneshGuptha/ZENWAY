import { Button } from "@/components/ui/button"
import { rentalHandoverState, type RentalHandoverBooking } from "@/services/rentalHandoverService"

export function RentalHandoverPanel({ booking, role, now, busy, onConfirm, onCancel, onDispute }: {
  booking: RentalHandoverBooking
  role: "owner" | "renter"
  now: number
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
  onDispute: () => void
}) {
  const state = rentalHandoverState(booking, role, now)
  if (!state) return null
  return <section className="rounded-lg border border-border p-3 space-y-2">
    <h3 className="font-semibold text-foreground">Vehicle handover</h3>
    <p>{state.message}</p>
    <div className="flex flex-wrap gap-2">
      {state.canConfirm && <Button size="sm" disabled={busy} onClick={onConfirm}>
        {role === "renter" ? "Confirm vehicle received" : "Confirm handover & start rental"}
      </Button>}
      {!booking.renter_pickup_at && <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>Cancel uncollected rental</Button>}
      <Button size="sm" variant="outline" disabled={busy} onClick={onDispute}>File dispute</Button>
    </div>
  </section>
}
