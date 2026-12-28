export interface RentalAvailabilityWindow {
  available_from?: string | null
  available_until?: string | null
}

/** Device-local input, submitted as a UTC instant; server remains authoritative. */
export function toLocalDateTimeInput(value: string | Date): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ""
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function validateRelistWindow(start: string, end: string, now = Date.now()): string | null {
  if (!start || !end) return "Choose the availability start and end."
  const from = new Date(start).getTime(), until = new Date(end).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(until)) return "Choose valid dates and times."
  if (from < now - 60_000) return "Availability must start now or later."
  if (until <= Math.max(from, now)) return "Availability end must be after the start and current time."
  return null
}

export function isRentalAvailabilityExpired(window: RentalAvailabilityWindow, now = Date.now()): boolean {
  if (!window.available_from && !window.available_until) return false
  const from = Date.parse(window.available_from ?? "")
  const until = Date.parse(window.available_until ?? "")
  return !Number.isFinite(from) || !Number.isFinite(until) || until <= from || until <= now
}

export function canRelistRental(window: RentalAvailabilityWindow & {status: string}, now = Date.now()): boolean {
  return window.status === "paused" || (window.status === "available" && isRentalAvailabilityExpired(window, now))
}

/** Legacy unbounded listings retain existing date validation. */
export function rentalWindowError(window: RentalAvailabilityWindow, start: Date, end: Date, now = Date.now()): string | null {
  if (isRentalAvailabilityExpired(window, now)) return "This availability window has ended. Ask the owner to relist."
  if (!window.available_from && !window.available_until) return null
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return "Select valid reservation dates."
  if (start.getTime() < Date.parse(window.available_from!) || end.getTime() > Date.parse(window.available_until!)) {
    return "Choose a reservation entirely within the owner's availability window."
  }
  return null
}
