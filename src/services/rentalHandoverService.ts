import { supabase } from "@/lib/supabase"

export interface RentalHandoverBooking {
  status: string
  handover_required?: boolean
  renter_pickup_at?: string | null
  start_time: string
  end_time: string
}

export function rentalHandoverState(booking: RentalHandoverBooking, role: "owner" | "renter", now = Date.now()) {
  if (!booking.handover_required || booking.status !== "accepted") return null
  const start = Date.parse(booking.start_time), end = Date.parse(booking.end_time)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { canConfirm: false, message: "Rental schedule is invalid. Contact support." }
  if (now < start) return { canConfirm: false, message: "Handover opens at the scheduled rental start." }
  if (now >= end) return { canConfirm: false, message: "Rental window expired before verified handover. Cancel an uncollected booking or contact support." }
  if (role === "renter") return booking.renter_pickup_at
    ? { canConfirm: false, message: "Receipt confirmed. Waiting for owner to start the rental." }
    : { canConfirm: true, message: "Confirm receipt only after you have received the vehicle." }
  return booking.renter_pickup_at
    ? { canConfirm: true, message: "Renter confirmed receipt. Check any required licence and confirm handover to start the rental." }
    : { canConfirm: false, message: "Waiting for renter to confirm receipt of the vehicle." }
}

export async function confirmRentalHandover(requestId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("confirm_rental_handover", { p_request_id: requestId })
  if (error) throw new Error(error.message || "Handover failed.")
  if (typeof data !== "boolean") throw new Error("Handover was not acknowledged.")
  return data
}
