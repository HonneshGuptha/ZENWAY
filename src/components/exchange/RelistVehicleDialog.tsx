import * as React from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toLocalDateTimeInput, validateRelistWindow } from "@/utils/rentalAvailability"

export function RelistVehicleDialog({ vehicle, busy, onClose, onRelist }: {
  vehicle: {id: string; title: string}
  busy: boolean
  onClose: () => void
  onRelist: (id: string, start: string, end: string) => Promise<void>
}) {
  // Mount afresh for every deliberate relist; never reuse previous timings.
  const [start, setStart] = React.useState("")
  const [end, setEnd] = React.useState("")
  const validation = validateRelistWindow(start, end)
  const [attempted, setAttempted] = React.useState(false)
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>Relist {vehicle.title}</DialogTitle>
        <DialogDescription>Reuse the existing vehicle details. Choose fresh availability in your device’s local time.</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); setAttempted(true); if (!validateRelistWindow(start, end) && !busy) void onRelist(vehicle.id,start,end) }}>
        <div className="space-y-1">
          <Label htmlFor="relist-start">Available from</Label>
          <Input id="relist-start" type="datetime-local" value={start} min={toLocalDateTimeInput(new Date())} onChange={e => setStart(e.target.value)} required disabled={busy}/>
        </div>
        <div className="space-y-1">
          <Label htmlFor="relist-end">Available until</Label>
          <Input id="relist-end" type="datetime-local" value={end} min={start || toLocalDateTimeInput(new Date())} onChange={e => setEnd(e.target.value)} required disabled={busy}/>
        </div>
        {(attempted || (start && end)) && validation && <p role="alert" className="text-xs text-destructive">{validation}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !!validation}>{busy ? "Relisting…" : "Confirm relist"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
