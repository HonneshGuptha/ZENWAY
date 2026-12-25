export const CAMPUS_LOCATION = "RUAS Peenya Campus"

export type RideDirection = "to_college" | "from_college"

export const POPULAR_LOCALITIES: string[] = [
  "Vijayanagar",
  "RPC Layout",
  "Yeshwanthpur",
  "Rajajinagar",
  "Jalahalli",
  "Kamakshipalya",
]

const CAMPUS_KEYWORDS = [
  "ruas", // catches "RUAS", "MSRUAS", "MSRUAS gate 3"
  "ramaiah", // catches "Ramaiah University", "M.S. Ramaiah"
  "peenya campus",
  "rtc campus",
  "college",
]

export function isCampusLocation(location: string | undefined | null): boolean {
  if (!location) return false
  const normalized = location.trim().toLowerCase()
  return CAMPUS_KEYWORDS.some((keyword) => normalized.includes(keyword))
}

/**
 * Determines whether a ride route is heading to college, from college, or a custom route.
 */
export function getRideDirection(
  origin: string | undefined | null,
  destination: string | undefined | null
): RideDirection | null {
  if (isCampusLocation(destination)) return "to_college"
  if (isCampusLocation(origin)) return "from_college"
  return null
}

/**
 * Trims, collapses internal whitespace, and lowercases a hub name.
 */
export function normalizeHubName(name: string | undefined | null): string {
  if (!name) return ""
  return name.trim().replace(/\s+/g, " ").toLowerCase()
}

/**
 * Calculates a horizontal bar width percentage relative to the highest demand count in a queue.
 * Ensures a minimum of 12% width for visual clarity.
 */
export function calculateBarWidth(suggestionCount: number, maxCount: number): number {
  if (!maxCount || maxCount <= 0) return 12
  return Math.max(12, Math.round((Math.max(0, suggestionCount) / maxCount) * 100))
}

export interface CampusLocation {
  name: string
  lat: number
  lng: number
  category?: "academic" | "hostel" | "transit" | "gate" | "general"
}

// Approximate RTC campus reference point, not a verified building or gate.
export const RTC_CAMPUS_LOCATION: CampusLocation = {
  name: "MSRUAS Peenya RTC Campus",
  lat: 13.019621,
  lng: 77.508457,
  category: "academic",
}

export const CAMPUS_LANDMARKS: CampusLocation[] = [
  RTC_CAMPUS_LOCATION,
  { name: "MSRUAS Main Gate (New BEL Road)", lat: 13.0298, lng: 77.5658, category: "gate" },
  { name: "Faculty of Engineering & Tech (FET)", lat: 13.0315, lng: 77.5640, category: "academic" },
  { name: "MSRUAS Central Library", lat: 13.0308, lng: 77.5645, category: "academic" },
  { name: "Student Hostels (West Gate)", lat: 13.0322, lng: 77.5630, category: "hostel" },
  { name: "Campus Sports Complex & Gym", lat: 13.0328, lng: 77.5652, category: "academic" },
  { name: "Mathikere Bus Stand & Junction", lat: 13.0335, lng: 77.5585, category: "transit" },
  { name: "Yeshwanthpur Metro Station", lat: 13.0235, lng: 77.5503, category: "transit" },
  { name: "MSRIT Campus Connect Gate", lat: 13.0301, lng: 77.5635, category: "gate" },
  { name: "Hebbal Flyover Junction", lat: 13.0358, lng: 77.5970, category: "transit" },
]

/** Resolve only saved landmarks or explicitly selected map pins. Unknown text is not a coordinate. */
export function resolveCampusLocation(name?: string | null): CampusLocation | null {
  if (!name?.trim()) return null
  const normalized = name.trim().toLowerCase()
  if (["ruas peenya campus", "peenya campus block", "rtc campus"].includes(normalized)) return RTC_CAMPUS_LOCATION
  const match = CAMPUS_LANDMARKS.find(l => l.name.toLowerCase() === normalized)
  if (match) return match
  const pin = name.trim().match(/^Pin: (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)$/)
  if (pin && Math.abs(Number(pin[1])) <= 90 && Math.abs(Number(pin[2])) <= 180) {
    return { name, lat: Number(pin[1]), lng: Number(pin[2]), category: "general" }
  }
  return null
}

/** Text search supports confirmed Peenya campus aliases, not arbitrary gate labels. */
export function matchesPickupLocation(location: string, query: string): boolean {
  const normalize = (value: string) => value.toLowerCase().trim().replace(/\s+/g, " ")
  const value = normalize(location)
  const term = normalize(query)
  if (!term || value.includes(term)) return true
  const isPeenyaTerm = /^(?:msruas |ruas |msramaiah )?peenya(?: rtc)?(?: campus)?$/.test(term) || term === "rtc campus"
  return isPeenyaTerm && (value.includes("peenya") || value === "rtc campus")
}
