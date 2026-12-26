import { supabase } from "@/lib/supabase"
import { rentalWindowError, type RentalAvailabilityWindow } from "@/utils/rentalAvailability"
import { getRenterDrivingLicenceForEligibility } from "@/services/drivingLicenceService"
import {
  determineRequiredCategory,
  evaluateRenterEligibility,
  type EligibilityResult,
  type LicenceRecordForEligibility,
  type VehicleForEligibility,
} from "@/utils/renterEligibility"

export interface CreateRentalBookingParams {
  userId: string
  vehicle: VehicleForEligibility & RentalAvailabilityWindow & { id: string }
  startTime: Date
  endTime: Date
}

export type CreateRentalBookingResult =
  | { submitted: true; bookingId: string }
  | { submitted: false; eligibility: EligibilityResult }

export async function createRentalBookingWithEligibility(
  params: CreateRentalBookingParams
): Promise<CreateRentalBookingResult> {
  const { userId, vehicle, startTime, endTime } = params
  if (
    Number.isNaN(startTime.getTime()) ||
    Number.isNaN(endTime.getTime()) ||
    endTime <= startTime
  ) {
    throw new Error("Invalid reservation schedule.")
  }

  const windowError = rentalWindowError(vehicle, startTime, endTime)
  if (windowError) throw new Error(windowError)

  const { requiredCategory } = determineRequiredCategory(vehicle)
  let licenceRecord: LicenceRecordForEligibility | null = null

  if (requiredCategory !== "EXEMPT" && requiredCategory !== "UNRESOLVED") {
    try {
      licenceRecord = await getRenterDrivingLicenceForEligibility(userId)
    } catch (error: unknown) {
      console.error("[rentalBookingService] Driving licence lookup error:", error)
      return {
        submitted: false,
        eligibility: {
          eligible: false,
          reason: "LOOKUP_FAILED",
          requiredCategory,
          message:
            "Unable to verify your driving licence status due to a connection error. Booking blocked for safety. Please try again.",
        },
      }
    }
  }

  const eligibility = evaluateRenterEligibility(vehicle, licenceRecord)
  if (!eligibility.eligible) {
    return { submitted: false, eligibility }
  }

  const { data: bookingId, error } = await supabase.rpc("create_rental_booking", {
    p_vehicle_id: vehicle.id,
    p_start_time: startTime.toISOString(),
    p_end_time: endTime.toISOString(),
  })

  if (error) {
    throw new Error(`Failed to submit booking request: ${error.message}`)
  }
  if (!bookingId) {
    throw new Error("Booking request was not created. Please try again.")
  }

  return { submitted: true, bookingId }
}
