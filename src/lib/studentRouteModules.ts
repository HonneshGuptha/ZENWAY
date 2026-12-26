import type { NavTab } from "@/components/layout/Header"

// Keep the actual route loader and speculative prefetch on the same module request.
export const loadRentPage = () => import("@/pages/exchange/RentPage").then(m => ({ default: m.RentPage }))
export const loadRidePage = () => import("@/pages/exchange/RidePage").then(m => ({ default: m.RidePage }))
export const loadCarryPage = () => import("@/pages/exchange/CarryPage").then(m => ({ default: m.CarryPage }))
export const loadActivityPage = () => import("@/pages/activity/ActivityPage").then(m => ({ default: m.ActivityPage }))
export const loadStudentProfilePage = () => import("@/pages/profile/StudentProfilePage").then(m => ({ default: m.StudentProfilePage }))

type ConnectionHint = { saveData?: boolean; effectiveType?: string }

export function allowsSpeculativeRouteLoad(connection?: ConnectionHint, hidden = false): boolean {
  return !hidden && !connection?.saveData && !["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "")
}

const studentLoaders: Partial<Record<NavTab, () => Promise<unknown>>> = {
  rent: loadRentPage,
  ride: loadRidePage,
  carry: loadCarryPage,
  activity: loadActivityPage,
  profile: loadStudentProfilePage,
}

/** Only prefetch on verified student navigation intent. A failed speculative request must not become an unhandled rejection. */
export function prefetchStudentRoute(tab: NavTab, enabled: boolean) {
  if (!enabled || typeof document === "undefined") return
  const connection = (navigator as Navigator & { connection?: ConnectionHint }).connection
  if (!allowsSpeculativeRouteLoad(connection, document.hidden)) return
  const loader = studentLoaders[tab]
  if (loader) void loader().catch(() => {
    // The actual route load retains normal application error handling.
  })
}
