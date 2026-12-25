import { supabase } from "@/lib/supabase"

export interface RentalLocationFix {
  latitude: number
  longitude: number
  accuracy: number
  captured_at: string
}

export interface VisibleRentalLocation extends RentalLocationFix {
  updated_at: string
  visible_until: string
}

export interface RentalLocationBooking {
  id: string
  status: string
  handover_required?: boolean
  start_time: string
  end_time: string
  renter_confirmed_at?: string | null
  owner_confirmed_at?: string | null
}

/** UI gate only. The RPC independently verifies the caller, both students and booking lifecycle. */
export function isRentalLocationEligible(booking: RentalLocationBooking, now = Date.now()): boolean {
  return ["accepted", "active"].includes(booking.status)
    && (!booking.handover_required || booking.status === "active")
    && !booking.renter_confirmed_at && !booking.owner_confirmed_at
    && now >= Date.parse(booking.start_time) && now < Date.parse(booking.end_time)
}

export async function publishRentalLocation(bookingId: string, token: string, start: boolean, fix: RentalLocationFix): Promise<boolean> {
  const { data, error } = await supabase.rpc("publish_rental_location", {
    p_booking_id: bookingId, p_share_token: token, p_start: start,
    p_latitude: fix.latitude, p_longitude: fix.longitude,
    p_accuracy: fix.accuracy, p_captured_at: fix.captured_at,
  })
  if (error) throw new Error("Location update unavailable.")
  return data === true
}

export async function stopRentalLocation(bookingId: string, token: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("stop_rental_location", {
    p_booking_id: bookingId, p_share_token: token,
  })
  if (error) throw new Error("Location stop unavailable.")
  return data === true
}

export async function getRentalLocation(bookingId: string): Promise<VisibleRentalLocation | null> {
  const { data, error } = await supabase.rpc("get_rental_location", { p_booking_id: bookingId })
  if (error) throw new Error("Location unavailable.")
  const fix = data?.[0]
  if (!fix || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)
      || !Number.isFinite(fix.accuracy) || !(Date.parse(fix.visible_until) > Date.now())) return null
  return fix
}

/** Request fresh position only during an explicitly started foreground share. */
export function captureRentalLocation(): Promise<RentalLocationFix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Location is not supported on this device."))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({
        latitude: position.coords.latitude, longitude: position.coords.longitude,
        accuracy: position.coords.accuracy, captured_at: new Date(position.timestamp).toISOString(),
      }),
      (error) => reject(new Error(error.code === 1
        ? "Location permission was denied. No new location will be shared."
        : "Could not get a fresh location. Try again in the foreground.")),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 },
    )
  })
}
