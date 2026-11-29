import { beforeEach, describe, it, expect, vi } from "vitest"
import { createRentalBookingWithEligibility } from "../services/rentalBookingService"
import {
  isDateExpired,
  getAsiaKolkataDateString,
  determineRequiredCategory,
  evaluateRenterEligibility,
  type VehicleForEligibility,
  type LicenceRecordForEligibility
} from "../utils/renterEligibility"

const { mockCreateRentalBookingRpc, mockGetRenterDrivingLicence } = vi.hoisted(() => ({
  mockCreateRentalBookingRpc: vi.fn(),
  mockGetRenterDrivingLicence: vi.fn(),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: mockCreateRentalBookingRpc },
}))

vi.mock("@/services/drivingLicenceService", () => ({
  getRenterDrivingLicenceForEligibility: mockGetRenterDrivingLicence,
}))

describe("ZENWAY Phase B / B1 — Renter Driving Licence Eligibility Engine", () => {
  // Reference date: 2026-11-27
  const referenceDate = new Date("2026-11-27T10:00:00Z")

  // Sample valid licence records
  const validMcwogDL: LicenceRecordForEligibility = {
    id: "dl-mcwog-1",
    user_id: "user-1",
    is_current: true,
    status: "approved",
    licence_categories: ["MCWOG"],
    expiry_date: "2028-12-31"
  }

  const validMcwgDL: LicenceRecordForEligibility = {
    id: "dl-mcwg-1",
    user_id: "user-1",
    is_current: true,
    status: "approved",
    licence_categories: ["MCWG"],
    expiry_date: "2030-05-15"
  }

  const validLmvDL: LicenceRecordForEligibility = {
    id: "dl-lmv-1",
    user_id: "user-1",
    is_current: true,
    status: "approved",
    licence_categories: ["LMV"],
    expiry_date: "2032-01-01"
  }

  const validComboDL: LicenceRecordForEligibility = {
    id: "dl-combo-1",
    user_id: "user-1",
    is_current: true,
    status: "approved",
    licence_categories: ["MCWG", "LMV"],
    expiry_date: "2035-08-20"
  }

  beforeEach(() => {
    mockCreateRentalBookingRpc.mockReset().mockResolvedValue({
      data: "booking-id",
      error: null,
    })
    mockGetRenterDrivingLicence.mockReset().mockResolvedValue(validLmvDL)
  })

  /* -------------------------------------------------------------------------- */
  /* 1. Date Expiry Tests (Timezone-safe & Boundary Enforcement)                */
  /* -------------------------------------------------------------------------- */
  describe("1. Expiry Date Boundary Evaluation (isDateExpired)", () => {
    it("should treat licence expiring today as NOT expired (valid through its expiry date)", () => {
      // Exactly today: 2026-11-27
      expect(isDateExpired("2026-11-27", referenceDate)).toBe(false)
    })

    it("should treat yesterday as expired", () => {
      expect(isDateExpired("2026-11-26", referenceDate)).toBe(true)
    })

    it("should treat past dates as expired", () => {
      expect(isDateExpired("2024-01-01", referenceDate)).toBe(true)
      expect(isDateExpired("2026-10-31", referenceDate)).toBe(true)
    })

    it("should treat tomorrow as NOT expired", () => {
      expect(isDateExpired("2026-11-28", referenceDate)).toBe(false)
    })

    it("should treat future dates as NOT expired", () => {
      expect(isDateExpired("2030-12-31", referenceDate)).toBe(false)
      expect(isDateExpired("2027-01-01", referenceDate)).toBe(false)
    })

    it("should treat null, undefined, or empty expiry date as expired", () => {
      expect(isDateExpired(null, referenceDate)).toBe(true)
      expect(isDateExpired(undefined, referenceDate)).toBe(true)
      expect(isDateExpired("", referenceDate)).toBe(true)
      expect(isDateExpired("invalid-date", referenceDate)).toBe(true)
    })

    it("should reject impossible dates and timestamp-shaped values", () => {
      expect(isDateExpired("2026-02-29", referenceDate)).toBe(true)
      expect(isDateExpired("2026-11-27T00:00:00Z", referenceDate)).toBe(true)
    })

    it("should compare the expiry day using Asia/Kolkata across UTC midnight", () => {
      const afterUtcMidnight = new Date("2026-11-27T20:00:00Z")
      expect(isDateExpired("2026-11-28", afterUtcMidnight)).toBe(false)
      expect(isDateExpired("2026-11-27", afterUtcMidnight)).toBe(true)
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 2. Vehicle Category Determination & Transmission Rules                     */
  /* -------------------------------------------------------------------------- */
  describe("2. Vehicle Required Category Mapping (determineRequiredCategory)", () => {
    it("should map bicycles to the licence-exempt category", () => {
      const vehicle: VehicleForEligibility = { type: "bicycle" }
      expect(determineRequiredCategory(vehicle)).toEqual({ requiredCategory: "EXEMPT" })
    })

    it("should exempt low-speed e-scooters with ev_speed_class = 'low_speed_exempt' AND ev_exemption_verified = true", () => {
      const vehicle: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "low_speed_exempt",
        ev_exemption_verified: true
      }
      expect(determineRequiredCategory(vehicle)).toEqual({ requiredCategory: "EXEMPT" })
    })

    it("should NOT exempt low-speed e-scooters when ev_exemption_verified is false or missing", () => {
      const vehicleUnverified: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "low_speed_exempt",
        ev_exemption_verified: false
      }
      const resUnverified = determineRequiredCategory(vehicleUnverified)
      expect(resUnverified.requiredCategory).toBe("UNRESOLVED")

      const vehicleMissing: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "low_speed_exempt"
        // ev_exemption_verified omitted
      }
      const resMissing = determineRequiredCategory(vehicleMissing)
      expect(resMissing.requiredCategory).toBe("UNRESOLVED")
    })

    it("should map gearless motorcycle to MCWOG_OR_MCWG", () => {
      const vehicle: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "gearless"
      }
      expect(determineRequiredCategory(vehicle)).toEqual({ requiredCategory: "MCWOG_OR_MCWG" })
    })

    it("should map geared motorcycle to MCWG", () => {
      const vehicle: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "geared"
      }
      expect(determineRequiredCategory(vehicle)).toEqual({ requiredCategory: "MCWG" })
    })

    it("should default unspecified motorcycle transmission to geared (MCWG)", () => {
      const vehicleWithNull: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: null
      }
      expect(determineRequiredCategory(vehicleWithNull)).toEqual({ requiredCategory: "MCWG" })

      const vehicleWithoutProp: VehicleForEligibility = {
        type: "motorcycle"
      }
      expect(determineRequiredCategory(vehicleWithoutProp)).toEqual({ requiredCategory: "MCWG" })
    })

    it("should map car to LMV", () => {
      const vehicle: VehicleForEligibility = { type: "car" }
      expect(determineRequiredCategory(vehicle)).toEqual({ requiredCategory: "LMV" })
    })

    it("should block high-speed registered e-scooter (fail closed) pending policy approval", () => {
      const vehicleGearless: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "high_speed_registered",
        transmission_type: "gearless"
      }
      expect(determineRequiredCategory(vehicleGearless).requiredCategory).toBe("UNRESOLVED")

      const vehicleGeared: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "high_speed_registered",
        transmission_type: "geared"
      }
      expect(determineRequiredCategory(vehicleGeared).requiredCategory).toBe("UNRESOLVED")

      const vehicleUnspecified: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "high_speed_registered"
      }
      expect(determineRequiredCategory(vehicleUnspecified).requiredCategory).toBe("UNRESOLVED")
    })

    it("should fail safely for e-scooter with unspecified speed class", () => {
      const vehicle: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: null
      }
      const res = determineRequiredCategory(vehicle)
      expect(res.requiredCategory).toBe("UNRESOLVED")
      expect(res.unresolvableReason).toContain("E-scooter speed classification is unverified")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 3. Non-Motorized & Exempt Vehicle Booking Eligibility                      */
  /* -------------------------------------------------------------------------- */
  describe("3. Exempt Vehicles (Bicycles and Low-Speed E-Scooters)", () => {
    const bicycle: VehicleForEligibility = {
      type: "bicycle",
      document_verification_status: "approved"
    }
    const verifiedLowSpeedScooter: VehicleForEligibility = {
      type: "e_scooter",
      document_verification_status: "approved",
      ev_speed_class: "low_speed_exempt",
      ev_exemption_verified: true
    }

    it("should allow booking a bicycle without any driving licence", () => {
      const res = evaluateRenterEligibility(bicycle, null, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("EXEMPT")
    })

    it("should allow booking a bicycle even if renter has an expired or rejected licence", () => {
      const expiredDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "expired",
        expiry_date: "2020-01-01"
      }
      const res = evaluateRenterEligibility(bicycle, expiredDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("EXEMPT")
    })

    it("should allow booking an approved low-speed e-scooter without a driving licence", () => {
      const res = evaluateRenterEligibility(verifiedLowSpeedScooter, null, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("EXEMPT")
    })
  })

  describe("Vehicle document verification and grandfathering", () => {
    const approvedCar: VehicleForEligibility = {
      type: "car",
      document_verification_status: "approved"
    }

    it("allows approved motorized vehicles and rejects unapproved or unknown statuses", () => {
      expect(evaluateRenterEligibility(approvedCar, validLmvDL, referenceDate).eligible).toBe(true)

      for (const status of ["pending", "rejected", "not_required", "unknown", null, undefined]) {
        const result = evaluateRenterEligibility({
          type: "car",
          document_verification_status: status
        }, validLmvDL, referenceDate)
        expect(result.eligible).toBe(false)
        expect(result.reason).toBe("UNRESOLVED_REQUIREMENT")
      }
    })

    it("allows legacy-grandfathered motorized vehicles only before their expiry instant", () => {
      const grandfatheredCar: VehicleForEligibility = {
        type: "car",
        document_verification_status: "legacy_grandfathered",
        grandfather_expires_at: "2026-11-27T10:00:01Z"
      }
      expect(evaluateRenterEligibility(grandfatheredCar, validLmvDL, referenceDate).eligible).toBe(true)

      for (const expiry of [
        "2026-11-27T10:00:00Z",
        "2026-11-27T09:59:59Z",
        null,
        "not-a-timestamp",
        "2026-11-27"
      ]) {
        const result = evaluateRenterEligibility({
          ...grandfatheredCar,
          grandfather_expires_at: expiry
        }, validLmvDL, referenceDate)
        expect(result.eligible).toBe(false)
        expect(result.reason).toBe("UNRESOLVED_REQUIREMENT")
      }
    })

    it("does not allow grandfathering to approve an unapproved bicycle", () => {
      const bicycle: VehicleForEligibility = {
        type: "bicycle",
        document_verification_status: "legacy_grandfathered",
        grandfather_expires_at: "2026-11-27T10:00:01Z"
      }
      const result = evaluateRenterEligibility(bicycle, null, referenceDate)
      expect(result.eligible).toBe(false)
      expect(result.reason).toBe("UNRESOLVED_REQUIREMENT")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 4. Licence State Machine Evaluation (Missing, Draft, Pending, Rejected)    */
  /* -------------------------------------------------------------------------- */
  describe("4. Licence State Machine & Feedback (Missing, Draft, Pending, Rejected, Expired)", () => {
    const moto: VehicleForEligibility = {
      type: "motorcycle",
      transmission_type: "geared",
      document_verification_status: "approved"
    }

    it("should reject motorized booking when licence is missing", () => {
      const res = evaluateRenterEligibility(moto, null, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("MISSING")
      expect(res.message).toContain("verified driving licence is required")
    })

    it("should reject motorized booking when licence is in draft state", () => {
      const draftDL: LicenceRecordForEligibility = {
        is_current: false,
        status: "draft",
        licence_categories: ["MCWG"],
        expiry_date: "2030-01-01"
      }
      const res = evaluateRenterEligibility(moto, draftDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("DRAFT")
      expect(res.message).toContain("submission is in draft state")
    })

    it("should reject motorized booking when licence is pending review", () => {
      const pendingDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "pending",
        licence_categories: ["MCWG"],
        expiry_date: "2030-01-01"
      }
      const res = evaluateRenterEligibility(moto, pendingDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("PENDING")
      expect(res.message).toContain("currently pending administrator verification")
    })

    it("should reject motorized booking when licence is rejected and include feedback", () => {
      const rejectedDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "rejected",
        rejection_reason: "Blurry document scan, categories not legible",
        licence_categories: ["MCWG"],
        expiry_date: "2030-01-01"
      }
      const res = evaluateRenterEligibility(moto, rejectedDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("REJECTED")
      expect(res.message).toContain("Blurry document scan, categories not legible")
    })

    it("should reject motorized booking when licence record has status = 'expired'", () => {
      const expiredStatusDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "expired",
        licence_categories: ["MCWG"],
        expiry_date: "2029-01-01"
      }
      const res = evaluateRenterEligibility(moto, expiredStatusDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("EXPIRED")
    })

    it("should reject motorized booking when licence expiry_date < current date", () => {
      const expiredDateDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "approved",
        licence_categories: ["MCWG"],
        expiry_date: "2026-11-26" // Yesterday
      }
      const res = evaluateRenterEligibility(moto, expiredDateDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("EXPIRED")
      expect(res.message).toContain("expired on 2026-11-26")
    })

    it("should accept motorized booking when licence expiry_date is today (valid through expiry date)", () => {
      const todayExpiringDL: LicenceRecordForEligibility = {
        is_current: true,
        status: "approved",
        licence_categories: ["MCWG"],
        expiry_date: "2026-11-27" // Same as referenceDate: remains valid through end of today
      }
      const res = evaluateRenterEligibility(moto, todayExpiringDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should reject motorized booking when is_current is false", () => {
      const nonCurrentDL: LicenceRecordForEligibility = {
        is_current: false,
        status: "approved",
        licence_categories: ["MCWG"],
        expiry_date: "2030-01-01"
      }
      const res = evaluateRenterEligibility(moto, nonCurrentDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("NOT_CURRENT")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 5. Category Endorsement Rules (Motorcycle, Car, E-Scooter)                 */
  /* -------------------------------------------------------------------------- */
  describe("5. Category Endorsement Verification", () => {
    // Gearless Motorcycle
    it("should accept gearless motorcycle with approved MCWOG", () => {
      const gearlessMoto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "gearless",
        document_verification_status: "approved"
      }
      const res = evaluateRenterEligibility(gearlessMoto, validMcwogDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should accept gearless motorcycle with approved MCWG", () => {
      const gearlessMoto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "gearless",
        document_verification_status: "approved"
      }
      const res = evaluateRenterEligibility(gearlessMoto, validMcwgDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should reject gearless motorcycle if renter only has LMV", () => {
      const gearlessMoto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "gearless",
        document_verification_status: "approved"
      }
      const res = evaluateRenterEligibility(gearlessMoto, validLmvDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("CATEGORY_MISMATCH")
      expect(res.message).toContain("requires a two-wheeler licence (MCWOG or MCWG)")
    })

    // Geared Motorcycle
    it("should accept geared motorcycle with approved MCWG", () => {
      const gearedMoto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "geared",
        document_verification_status: "approved"
      }
      const res = evaluateRenterEligibility(gearedMoto, validMcwgDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should REJECT geared motorcycle if renter only has MCWOG (MCWOG cannot drive geared)", () => {
      const gearedMoto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "geared",
        document_verification_status: "approved"
      }
      const res = evaluateRenterEligibility(gearedMoto, validMcwogDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("CATEGORY_MISMATCH")
      expect(res.message).toContain("MCWOG does not cover geared motorcycles")
    })

    // Motorcycle with unspecified transmission (treated as geared)
    it("should accept unspecified motorcycle with MCWG", () => {
      const unspecMoto: VehicleForEligibility = { type: "motorcycle", document_verification_status: "approved" }
      const res = evaluateRenterEligibility(unspecMoto, validMcwgDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should REJECT unspecified motorcycle if renter only has MCWOG", () => {
      const unspecMoto: VehicleForEligibility = { type: "motorcycle", document_verification_status: "approved" }
      const res = evaluateRenterEligibility(unspecMoto, validMcwogDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("CATEGORY_MISMATCH")
      expect(res.message).toContain("requires a geared motorcycle licence (MCWG)")
    })

    // Car
    it("should accept car with approved LMV", () => {
      const car: VehicleForEligibility = { type: "car", document_verification_status: "approved" }
      const res = evaluateRenterEligibility(car, validLmvDL, referenceDate)
      expect(res.eligible).toBe(true)
      expect(res.reason).toBe("APPROVED")
    })

    it("should reject car if renter only has MCWG", () => {
      const car: VehicleForEligibility = { type: "car", document_verification_status: "approved" }
      const res = evaluateRenterEligibility(car, validMcwgDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("CATEGORY_MISMATCH")
      expect(res.message).toContain("Light Motor Vehicle (LMV)")
    })

    it("should reject car if renter only has MCWOG", () => {
      const car: VehicleForEligibility = { type: "car", document_verification_status: "approved" }
      const res = evaluateRenterEligibility(car, validMcwogDL, referenceDate)
      expect(res.eligible).toBe(false)
      expect(res.reason).toBe("CATEGORY_MISMATCH")
    })

    it("should accept car and motorcycle with combo licence (MCWG + LMV)", () => {
      const car: VehicleForEligibility = { type: "car", document_verification_status: "approved" }
      const moto: VehicleForEligibility = {
        type: "motorcycle",
        transmission_type: "geared",
        document_verification_status: "approved"
      }

      expect(evaluateRenterEligibility(car, validComboDL, referenceDate).eligible).toBe(true)
      expect(evaluateRenterEligibility(moto, validComboDL, referenceDate).eligible).toBe(true)
    })

    // High-speed registered E-Scooter (Blocked / Fails Closed until category policy approval)
    it("should block high-speed registered e-scooter (fail closed) even with valid licences", () => {
      const hsScooter: VehicleForEligibility = {
        type: "e_scooter",
        ev_speed_class: "high_speed_registered",
        document_verification_status: "approved"
      }
      const resMcwog = evaluateRenterEligibility(hsScooter, validMcwogDL, referenceDate)
      expect(resMcwog.eligible).toBe(false)
      expect(resMcwog.reason).toBe("UNRESOLVED_REQUIREMENT")
      expect(resMcwog.message).toContain("blocked pending institutional category policy approval")

      const resMcwg = evaluateRenterEligibility(hsScooter, validMcwgDL, referenceDate)
      expect(resMcwg.eligible).toBe(false)
      expect(resMcwg.reason).toBe("UNRESOLVED_REQUIREMENT")

      const resLmv = evaluateRenterEligibility(hsScooter, validLmvDL, referenceDate)
      expect(resLmv.eligible).toBe(false)
      expect(resLmv.reason).toBe("UNRESOLVED_REQUIREMENT")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 6. Booking Submission Service (Eligibility + RPC Contract)                 */
  /* -------------------------------------------------------------------------- */
  describe("6. Booking submission service", () => {
    const startTime = new Date("2026-12-01T10:00:00+05:30")
    const endTime = new Date("2026-12-01T12:00:00+05:30")

    it("does not call the booking RPC when the current licence lacks the category", async () => {
      mockGetRenterDrivingLicence.mockResolvedValue(validMcwgDL)

      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: { id: "car-1", type: "car", document_verification_status: "approved" },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(false)
      if (!result.submitted) expect(result.eligibility.reason).toBe("CATEGORY_MISMATCH")
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })

    it("fails closed and never calls the booking RPC when licence lookup fails", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
      mockGetRenterDrivingLicence.mockRejectedValue(new Error("Supabase network 503"))

      let result: Awaited<ReturnType<typeof createRentalBookingWithEligibility>>
      try {
        result = await createRentalBookingWithEligibility({
          userId: "user-1",
          vehicle: {
            id: "moto-1",
            type: "motorcycle",
            transmission_type: "geared",
            document_verification_status: "approved"
          },
          startTime,
          endTime,
        })
      } finally {
        errorSpy.mockRestore()
      }

      expect(result.submitted).toBe(false)
      if (!result.submitted) expect(result.eligibility.reason).toBe("LOOKUP_FAILED")
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })

    it("sends an eligible booking through the typed server RPC", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: { id: "car-1", type: "car", document_verification_status: "approved" },
        startTime,
        endTime,
      })

      expect(result).toEqual({ submitted: true, bookingId: "booking-id" })
      expect(mockGetRenterDrivingLicence).toHaveBeenCalledWith("user-1")
      expect(mockCreateRentalBookingRpc).toHaveBeenCalledWith("create_rental_booking", {
        p_vehicle_id: "car-1",
        p_start_time: startTime.toISOString(),
        p_end_time: endTime.toISOString(),
      })
    })

    it("allows an administrator-approved bicycle without looking up a driving licence", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: {
          id: "bike-1",
          type: "bicycle",
          document_verification_status: "approved",
        },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(true)
      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).toHaveBeenCalled()
    })

    it("blocks an unapproved bicycle before licence lookup or booking RPC", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: {
          id: "bike-pending",
          type: "bicycle",
          document_verification_status: "pending",
        },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(false)
      if (!result.submitted) {
        expect(result.eligibility.reason).toBe("UNRESOLVED_REQUIREMENT")
        expect(result.eligibility.message).toContain("has not been approved")
      }
      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })

    it("blocks legacy not_required bicycles that may be misclassified motorized vehicles", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: {
          id: "legacy-misclassified-bike",
          type: "bicycle",
          document_verification_status: "not_required",
        },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(false)
      if (!result.submitted) expect(result.eligibility.reason).toBe("UNRESOLVED_REQUIREMENT")
      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })

    it("allows a verified low-speed e-scooter without a licence lookup", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: {
          id: "scooter-1",
          type: "e_scooter",
          document_verification_status: "approved",
          ev_speed_class: "low_speed_exempt",
          ev_exemption_verified: true,
        },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(true)
      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).toHaveBeenCalled()
    })

    it("blocks high-speed e-scooters without licence lookup or RPC submission", async () => {
      const result = await createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: {
          id: "scooter-2",
          type: "e_scooter",
          document_verification_status: "approved",
          ev_speed_class: "high_speed_registered",
        },
        startTime,
        endTime,
      })

      expect(result.submitted).toBe(false)
      if (!result.submitted) expect(result.eligibility.reason).toBe("UNRESOLVED_REQUIREMENT")
      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })

    it("reports missing RPC data as a failed submission", async () => {
      mockCreateRentalBookingRpc.mockResolvedValue({ data: null, error: null })

      await expect(createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: { id: "car-1", type: "car", document_verification_status: "approved" },
        startTime,
        endTime,
      })).rejects.toThrow("Booking request was not created")
    })

    it("surfaces booking RPC errors without reporting success", async () => {
      mockCreateRentalBookingRpc.mockResolvedValue({
        data: null,
        error: { message: "Vehicle Unavailable" },
      })

      await expect(createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: { id: "car-1", type: "car", document_verification_status: "approved" },
        startTime,
        endTime,
      })).rejects.toThrow("Vehicle Unavailable")
    })

    it("rejects invalid reservation dates before licence lookup or RPC submission", async () => {
      await expect(createRentalBookingWithEligibility({
        userId: "user-1",
        vehicle: { id: "car-1", type: "car" },
        startTime: new Date(Number.NaN),
        endTime,
      })).rejects.toThrow("Invalid reservation schedule")

      expect(mockGetRenterDrivingLicence).not.toHaveBeenCalled()
      expect(mockCreateRentalBookingRpc).not.toHaveBeenCalled()
    })
  })

  // ============================================================================
  // Focused Corrective Suite: Fail-Closed NULL Safety & Asia/Kolkata Timezone
  // ============================================================================
  describe("Fail-Closed NULL Safety & Timezone Boundary Gates", () => {
    // Reference instant: 2026-11-27T10:00:00Z (which is 15:30:00 IST on 2026-11-27)
    const testInstant = new Date("2026-11-27T10:00:00Z")
    const todayIST = getAsiaKolkataDateString(testInstant) // "2026-11-27"
    const yesterdayIST = "2026-11-26"
    const car: VehicleForEligibility = {
      id: "car-fail-closed",
      type: "car",
      document_verification_status: "approved"
    }
    const gearedMoto: VehicleForEligibility = {
      id: "moto-fail-closed",
      type: "motorcycle",
      transmission_type: "geared",
      document_verification_status: "approved"
    }
    const gearlessMoto: VehicleForEligibility = {
      id: "scoot-fail-closed",
      type: "motorcycle",
      transmission_type: "gearless",
      document_verification_status: "approved"
    }

    it("should fail closed when category array is NULL", () => {
      const nullCatDL: LicenceRecordForEligibility = {
        id: "dl-null-cat",
        is_current: true,
        status: "approved",
        licence_categories: null,
        expiry_date: "2030-01-01"
      }
      const carResult = evaluateRenterEligibility(car, nullCatDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("CATEGORY_MISMATCH")

      const motoResult = evaluateRenterEligibility(gearedMoto, nullCatDL, testInstant)
      expect(motoResult.eligible).toBe(false)
      expect(motoResult.reason).toBe("CATEGORY_MISMATCH")
    })

    it("should fail closed when category array is empty", () => {
      const emptyCatDL: LicenceRecordForEligibility = {
        id: "dl-empty-cat",
        is_current: true,
        status: "approved",
        licence_categories: [],
        expiry_date: "2030-01-01"
      }
      const carResult = evaluateRenterEligibility(car, emptyCatDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("CATEGORY_MISMATCH")
    })

    it("should fail closed when category array contains only NULL or non-matching entries", () => {
      const nullItemDL: LicenceRecordForEligibility = {
        id: "dl-null-items",
        is_current: true,
        status: "approved",
        licence_categories: [null as unknown as string, "" as unknown as string],
        expiry_date: "2030-01-01"
      }
      const carResult = evaluateRenterEligibility(car, nullItemDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("CATEGORY_MISMATCH")

      const gearlessResult = evaluateRenterEligibility(gearlessMoto, nullItemDL, testInstant)
      expect(gearlessResult.eligible).toBe(false)
      expect(gearlessResult.reason).toBe("CATEGORY_MISMATCH")
    })

    it("should fail closed when required category is missing from populated array", () => {
      const mcwogOnlyDL: LicenceRecordForEligibility = {
        id: "dl-mcwog-only",
        is_current: true,
        status: "approved",
        licence_categories: ["MCWOG"],
        expiry_date: "2030-01-01"
      }
      // Car requires LMV
      const carResult = evaluateRenterEligibility(car, mcwogOnlyDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("CATEGORY_MISMATCH")

      // Geared moto requires MCWG (MCWOG rejected)
      const gearedResult = evaluateRenterEligibility(gearedMoto, mcwogOnlyDL, testInstant)
      expect(gearedResult.eligible).toBe(false)
      expect(gearedResult.reason).toBe("CATEGORY_MISMATCH")
    })

    it("should fail closed when licence status is NULL or undefined", () => {
      const nullStatusDL: LicenceRecordForEligibility = {
        id: "dl-null-status",
        is_current: true,
        status: null,
        licence_categories: ["LMV"],
        expiry_date: "2030-01-01"
      }
      const carResult = evaluateRenterEligibility(car, nullStatusDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("DRAFT")
    })

    it("should fail closed when expiry date is NULL or undefined", () => {
      const nullExpiryDL: LicenceRecordForEligibility = {
        id: "dl-null-expiry",
        is_current: true,
        status: "approved",
        licence_categories: ["LMV"],
        expiry_date: null
      }
      const carResult = evaluateRenterEligibility(car, nullExpiryDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("EXPIRED")
    })

    it("should consider licence VALID through today's Asia/Kolkata date", () => {
      const expiresTodayDL: LicenceRecordForEligibility = {
        id: "dl-expires-today",
        is_current: true,
        status: "approved",
        licence_categories: ["LMV"],
        expiry_date: todayIST
      }
      expect(isDateExpired(todayIST, testInstant)).toBe(false)
      const carResult = evaluateRenterEligibility(car, expiresTodayDL, testInstant)
      expect(carResult.eligible).toBe(true)
      expect(carResult.reason).toBe("APPROVED")
    })

    it("should reject licence expired one day before today's Asia/Kolkata date", () => {
      const expiredYesterdayDL: LicenceRecordForEligibility = {
        id: "dl-expired-yesterday",
        is_current: true,
        status: "approved",
        licence_categories: ["LMV"],
        expiry_date: yesterdayIST
      }
      expect(isDateExpired(yesterdayIST, testInstant)).toBe(true)
      const carResult = evaluateRenterEligibility(car, expiredYesterdayDL, testInstant)
      expect(carResult.eligible).toBe(false)
      expect(carResult.reason).toBe("EXPIRED")
    })

    it("should demonstrate exact midnight boundary in Asia/Kolkata timezone", () => {
      // 23:59:59 IST on 2026-11-27 is 18:29:59 UTC
      const justBeforeMidnightIST = new Date("2026-11-27T18:29:59Z")
      expect(getAsiaKolkataDateString(justBeforeMidnightIST)).toBe("2026-11-27")
      // An expiry date of 2026-11-27 is still valid at 23:59:59 IST
      expect(isDateExpired("2026-11-27", justBeforeMidnightIST)).toBe(false)

      // 00:00:01 IST on 2026-11-28 is 18:30:01 UTC
      const justAfterMidnightIST = new Date("2026-11-27T18:30:01Z")
      expect(getAsiaKolkataDateString(justAfterMidnightIST)).toBe("2026-11-28")
      // An expiry date of 2026-11-27 has now expired at 00:00:01 IST
      expect(isDateExpired("2026-11-27", justAfterMidnightIST)).toBe(true)
    })
  })
})
