import { describe, expect, it } from "vitest"
import { getVehicleBookingBlocker } from "@/utils/renterEligibility"

const now = new Date("2026-12-25T00:00:00Z")

describe("vehicle-side booking availability", () => {
  it("blocks pending and unclassified bicycles before the user enters a schedule", () => {
    for (const status of ["pending", "rejected", "legacy_grandfathered", null]) {
      expect(getVehicleBookingBlocker({ type: "bicycle", document_verification_status: status }, now)?.reason).toBe("UNRESOLVED_REQUIREMENT")
    }
    expect(getVehicleBookingBlocker({ type: "bicycle", document_verification_status: "approved" }, now)).toBeNull()
  })

  it("preserves the separate per-renter licence check for approved motorized vehicles", () => {
    expect(getVehicleBookingBlocker({ type: "car", document_verification_status: "approved" }, now)).toBeNull()
    expect(getVehicleBookingBlocker({ type: "motorcycle", document_verification_status: "approved" }, now)).toBeNull()
    expect(getVehicleBookingBlocker({ type: "car", document_verification_status: "pending" }, now)?.reason).toBe("UNRESOLVED_REQUIREMENT")
  })

  it("blocks unresolved scooter classifications while allowing verified low-speed exemptions", () => {
    expect(getVehicleBookingBlocker({ type: "e_scooter", document_verification_status: "approved", ev_speed_class: "high_speed_registered" }, now)?.reason).toBe("UNRESOLVED_REQUIREMENT")
    expect(getVehicleBookingBlocker({ type: "e_scooter", document_verification_status: "approved", ev_speed_class: "low_speed_exempt", ev_exemption_verified: true }, now)).toBeNull()
  })

  it("uses the existing grandfather-window rules", () => {
    const car = { type: "car" as const, document_verification_status: "legacy_grandfathered" }
    expect(getVehicleBookingBlocker({ ...car, grandfather_expires_at: "2026-12-24T23:59:59Z" }, now)?.reason).toBe("UNRESOLVED_REQUIREMENT")
    expect(getVehicleBookingBlocker({ ...car, grandfather_expires_at: "2026-12-26T00:00:00Z" }, now)).toBeNull()
  })
})
