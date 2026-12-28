import { supabase } from "@/lib/supabase"
import type { RentalLocationFix, VisibleRentalLocation } from "@/services/rentalLocationService"

export interface RidePickupState {
  role: "driver" | "passenger"
  can_confirm: boolean
  can_share: boolean
  share_until: string
  driver_confirmed_at: string | null
  passenger_confirmed_at: string | null
  peer_location: VisibleRentalLocation | null
}

export async function getRidePickup(bookingId: string, showLocation: boolean): Promise<RidePickupState | null> {
  const { data, error } = await supabase.rpc("get_ride_pickup", {
    p_booking_id: bookingId,
    p_include_location: showLocation,
  })
  if (error) throw new Error("Pickup status unavailable.")
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const state = data as unknown as RidePickupState
  if (!["driver", "passenger"].includes(state.role)) return null
  const fix = state.peer_location
  if (!showLocation || !state.can_share || !fix || !Number.isFinite(fix.latitude) ||
      !Number.isFinite(fix.longitude) || !Number.isFinite(fix.accuracy) ||
      !(Date.parse(fix.visible_until) > Date.now())) {
    return { ...state, peer_location: null }
  }
  return state
}

export async function publishRidePickup(bookingId: string, token: string, first: boolean, fix: RentalLocationFix) {
  const { data, error } = await supabase.rpc("publish_ride_pickup_location", {
    p_booking_id: bookingId, p_share_token: token, p_start: first,
    p_latitude: fix.latitude, p_longitude: fix.longitude, p_accuracy: fix.accuracy, p_captured_at: fix.captured_at,
  })
  if (error) throw new Error("Pickup location update unavailable.")
  return data === true
}

export async function stopRidePickup(bookingId: string, token: string) {
  const { data, error } = await supabase.rpc("stop_ride_pickup_location", { p_booking_id: bookingId, p_share_token: token })
  if (error) throw new Error("Pickup location stop unavailable.")
  return data === true
}

export async function confirmRidePickup(bookingId: string) {
  const { data, error } = await supabase.rpc("confirm_ride_pickup", { p_booking_id: bookingId })
  if (error || data !== true) throw new Error("Pickup could not be confirmed. Check the booking status.")
}
