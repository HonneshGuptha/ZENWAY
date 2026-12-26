import { supabase } from "@/lib/supabase"
import { validateRelistWindow } from "@/utils/rentalAvailability"

export async function relistRentalVehicle(vehicleId: string, start: string, end: string): Promise<void> {
  const validation = validateRelistWindow(start, end)
  if (validation) throw new Error(validation)
  const { data, error } = await supabase.rpc("relist_rental_vehicle", {
    p_vehicle_id: vehicleId,
    p_available_from: new Date(start).toISOString(),
    p_available_until: new Date(end).toISOString(),
  })
  if (error || data !== true) throw new Error(error?.message || "Vehicle could not be relisted. Refresh and try again.")
}
