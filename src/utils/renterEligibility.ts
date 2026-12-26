/**
 * ZENWAY — Renter Driving Licence Eligibility Engine
 *
 * Enforces campus mobility exchange rules for vehicle rentals:
 * - Bicycles: Licence-exempt only after administrator-approved classification.
 * - Low-speed e-scooters: Exempt only when the exemption is verified.
 * - Gearless Motorcycles: Approved MCWOG or MCWG.
 * - Geared Motorcycles: Approved MCWG (MCWOG rejected).
 * - Cars: Approved LMV.
 * - High-speed registered e-scooters: Blocked until a licence-category policy is approved.
 * - Unspecified Motorcycle Transmission: Defaults to geared (requires MCWG).
 * - Unspecified E-scooter speed class: Fails safely with explicit guidance.
 * - A licence remains valid through its expiry date in the Asia/Kolkata timezone.
 */

export type VehicleEligibilityType = "bicycle" | "e_scooter" | "car" | "motorcycle"

export interface VehicleForEligibility {
  id?: string
  title?: string
  type: VehicleEligibilityType
  document_verification_status?: string | null
  grandfather_expires_at?: string | null
  transmission_type?: "gearless" | "geared" | string | null
  ev_speed_class?: "low_speed_exempt" | "high_speed_registered" | string | null
  ev_exemption_verified?: boolean | null
}

export interface LicenceRecordForEligibility {
  id?: string
  user_id?: string
  is_current?: boolean | null
  status?: "draft" | "pending" | "approved" | "rejected" | "expired" | "superseded" | string | null
  licence_categories?: string[] | null
  expiry_date?: string | null
  rejection_reason?: string | null
}

export type EligibilityReason =
  | "EXEMPT"
  | "APPROVED"
  | "MISSING"
  | "DRAFT"
  | "PENDING"
  | "REJECTED"
  | "EXPIRED"
  | "NOT_CURRENT"
  | "CATEGORY_MISMATCH"
  | "UNRESOLVED_REQUIREMENT"
  | "LOOKUP_FAILED"

export interface EligibilityResult {
  eligible: boolean
  reason: EligibilityReason
  requiredCategory?: "EXEMPT" | "MCWOG_OR_MCWG" | "MCWG" | "LMV" | "UNRESOLVED"
  message: string
}

/**
 * Returns the current calendar date string (YYYY-MM-DD) in the official
 * campus business timezone (Asia/Kolkata).
 */
export function getAsiaKolkataDateString(referenceDate: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  return formatter.format(referenceDate)
}

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1) return false

  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= daysInMonth[month - 1]
}

/**
 * Rejects missing or invalid dates and dates before today in Asia/Kolkata.
 * A licence remains valid through its expiry date.
 */
export function isDateExpired(
  expiryDateStr: string | null | undefined,
  referenceDate: Date = new Date()
): boolean {
  if (!expiryDateStr) return true

  const cleanExpiry = expiryDateStr.trim()
  if (!isValidIsoCalendarDate(cleanExpiry) || Number.isNaN(referenceDate.getTime())) {
    return true
  }

  const todayStr = getAsiaKolkataDateString(referenceDate)
  return cleanExpiry < todayStr
}

function isValidGrandfatherExpiry(
  expiryTimestamp: string | null | undefined,
  referenceDate: Date
): boolean {
  if (
    !expiryTimestamp ||
    Number.isNaN(referenceDate.getTime()) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(expiryTimestamp) ||
    !isValidIsoCalendarDate(expiryTimestamp.slice(0, 10))
  ) {
    return false
  }

  const expiryTime = Date.parse(expiryTimestamp)
  return Number.isFinite(expiryTime) && expiryTime > referenceDate.getTime()
}

function isVehicleVerificationEligible(
  vehicle: VehicleForEligibility,
  referenceDate: Date
): boolean {
  if (Number.isNaN(referenceDate.getTime())) return false
  if (vehicle.type === "bicycle") {
    return vehicle.document_verification_status === "approved"
  }
  if (vehicle.document_verification_status === "approved") return true

  return vehicle.document_verification_status === "legacy_grandfathered"
    && isValidGrandfatherExpiry(vehicle.grandfather_expires_at, referenceDate)
}

/**
 * Determines the required licence category for a given vehicle configuration.
 */
export function determineRequiredCategory(
  vehicle: VehicleForEligibility
): { requiredCategory: "EXEMPT" | "MCWOG_OR_MCWG" | "MCWG" | "LMV" | "UNRESOLVED"; unresolvableReason?: string } {
  // 1. Bicycles have no licence-category requirement; booking still checks classification approval.
  if (vehicle.type === "bicycle") {
    return { requiredCategory: "EXEMPT" }
  }

  // 2. E-scooter rules:
  // - Exempt low-speed e-scooters ONLY when ev_speed_class = 'low_speed_exempt' AND ev_exemption_verified = true
  // - Block high-speed registered e-scooters until an explicit category policy is approved (fail closed)
  // - Block unknown or unverified vehicle classifications (fail closed)
  if (vehicle.type === "e_scooter") {
    if (vehicle.ev_speed_class === "low_speed_exempt" && vehicle.ev_exemption_verified === true) {
      return { requiredCategory: "EXEMPT" }
    }
    if (vehicle.ev_speed_class === "high_speed_registered") {
      return {
        requiredCategory: "UNRESOLVED",
        unresolvableReason:
          "High-speed registered e-scooter reservations are blocked pending institutional category policy approval."
      }
    }
    return {
      requiredCategory: "UNRESOLVED",
      unresolvableReason:
        "E-scooter speed classification is unverified or lacks approved exemption (<=25 km/h). Reservation is blocked for safety."
    }
  }

  // 3. Car rules
  if (vehicle.type === "car") {
    return { requiredCategory: "LMV" }
  }

  // 4. Motorcycle rules
  if (vehicle.type === "motorcycle") {
    if (vehicle.transmission_type === "gearless") {
      return { requiredCategory: "MCWOG_OR_MCWG" }
    }
    // Geared or unspecified transmission: Default to geared (requires MCWG)
    return { requiredCategory: "MCWG" }
  }

  return {
    requiredCategory: "UNRESOLVED",
    unresolvableReason: `Unrecognized vehicle type "${vehicle.type}".`
  }
}

/**
 * Identifies a vehicle-side blocker without requiring the current student's DL.
 * A missing licence is deliberately not a listing-side blocker: the existing
 * booking check will fetch the student's authoritative current licence.
 */
export function getVehicleBookingBlocker(
  vehicle: VehicleForEligibility,
  referenceDate: Date = new Date()
): EligibilityResult | null {
  const result = evaluateRenterEligibility(vehicle, null, referenceDate)
  return result.reason === "UNRESOLVED_REQUIREMENT" ? result : null
}

/**
 * Evaluates whether a renter is eligible to reserve a specific vehicle.
 * Evaluates current status, approval, expiry, and licence-category endorsement.
 */
export function evaluateRenterEligibility(
  vehicle: VehicleForEligibility,
  licenceRecord: LicenceRecordForEligibility | null | undefined,
  referenceDate: Date = new Date()
): EligibilityResult {
  const { requiredCategory, unresolvableReason } = determineRequiredCategory(vehicle)

  if (!isVehicleVerificationEligible(vehicle, referenceDate)) {
    return {
      eligible: false,
      reason: "UNRESOLVED_REQUIREMENT",
      requiredCategory,
      message: vehicle.type === "bicycle"
        ? "This bicycle's classification has not been approved by an administrator. Booking is blocked until review."
        : "Vehicle verification is pending, expired, or unverified. Booking is blocked until approval."
    }
  }

  // 1. Vehicle is exempt (e.g. bicycle or low-speed e-scooter)
  if (requiredCategory === "EXEMPT") {
    return {
      eligible: true,
      reason: "EXEMPT",
      requiredCategory: "EXEMPT",
      message: "No driving licence required for this vehicle."
    }
  }

  // 2. Unresolved requirement fails safely
  if (requiredCategory === "UNRESOLVED" || !requiredCategory) {
    return {
      eligible: false,
      reason: "UNRESOLVED_REQUIREMENT",
      requiredCategory: "UNRESOLVED",
      message:
        unresolvableReason ||
        "Vehicle compliance and speed classification could not be established. Reservation is blocked for safety."
    }
  }

  // 3. Licence record presence check
  if (!licenceRecord) {
    return {
      eligible: false,
      reason: "MISSING",
      requiredCategory,
      message:
        "A verified driving licence is required to reserve this motorized vehicle. Please submit your driving licence in your profile."
    }
  }

  // 4. Evaluate licence status explicitly (NULL, undefined, or non-approved fails closed)
  if (!licenceRecord.status || licenceRecord.status === "draft") {
    return {
      eligible: false,
      reason: "DRAFT",
      requiredCategory,
      message:
        "Your driving licence submission is in draft state. Please complete and submit your licence verification in your profile."
    }
  }

  if (licenceRecord.status === "pending") {
    return {
      eligible: false,
      reason: "PENDING",
      requiredCategory,
      message:
        "Your driving licence submission is currently pending administrator verification. Motorized vehicle booking will be unlocked once approved."
    }
  }

  if (licenceRecord.status === "rejected") {
    const reasonText = licenceRecord.rejection_reason
      ? `Rejection reason: "${licenceRecord.rejection_reason}".`
      : "Please review administrator feedback."
    return {
      eligible: false,
      reason: "REJECTED",
      requiredCategory,
      message: `Your driving licence was rejected. ${reasonText} Please resubmit in your profile.`
    }
  }

  if (licenceRecord.status === "expired") {
    return {
      eligible: false,
      reason: "EXPIRED",
      requiredCategory,
      message: "Your driving licence record is marked as expired. Please renew your licence in your profile."
    }
  }

  if (licenceRecord.status !== "approved") {
    return {
      eligible: false,
      reason: "NOT_CURRENT",
      requiredCategory,
      message: `Your driving licence status is "${licenceRecord.status}". An approved licence is required.`
    }
  }

  // 5. Must be current active record
  if (licenceRecord.is_current !== true) {
    return {
      eligible: false,
      reason: "NOT_CURRENT",
      requiredCategory,
      message:
        "Your approved driving licence record is no longer active. Please submit an updated driving licence in your profile."
    }
  }

  // 6. Must not be expired (expiry_date < today in Asia/Kolkata, or missing expiry)
  if (!licenceRecord.expiry_date || isDateExpired(licenceRecord.expiry_date, referenceDate)) {
    return {
      eligible: false,
      reason: "EXPIRED",
      requiredCategory,
      message: `Your driving licence expired on ${licenceRecord.expiry_date || "an earlier date"}. Please renew your driving licence in your profile.`
    }
  }

  // 7. Verify category endorsement (fail-closed on NULL, empty, or non-string array)
  const categories = Array.isArray(licenceRecord.licence_categories)
    ? licenceRecord.licence_categories.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : []

  if (requiredCategory === "LMV") {
    if (!categories.includes("LMV")) {
      return {
        eligible: false,
        reason: "CATEGORY_MISMATCH",
        requiredCategory: "LMV",
        message: `This car requires a Light Motor Vehicle (LMV) driving licence. Your licence currently endorses: ${categories.join(", ") || "None"}.`
      }
    }
  } else if (requiredCategory === "MCWG") {
    if (!categories.includes("MCWG")) {
      return {
        eligible: false,
        reason: "CATEGORY_MISMATCH",
        requiredCategory: "MCWG",
        message: `This vehicle requires a geared motorcycle licence (MCWG). Your licence currently endorses: ${categories.join(", ") || "None"} (MCWOG does not cover geared motorcycles).`
      }
    }
  } else if (requiredCategory === "MCWOG_OR_MCWG") {
    const hasCategory = categories.includes("MCWOG") || categories.includes("MCWG")
    if (!hasCategory) {
      return {
        eligible: false,
        reason: "CATEGORY_MISMATCH",
        requiredCategory: "MCWOG_OR_MCWG",
        message: `This vehicle requires a two-wheeler licence (MCWOG or MCWG). Your licence currently endorses: ${categories.join(", ") || "None"}.`
      }
    }
  }

  // All checks satisfied!
  return {
    eligible: true,
    reason: "APPROVED",
    requiredCategory,
    message: "Driving licence verified and eligible."
  }
}
