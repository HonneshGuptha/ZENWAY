const ONBOARDING_STORAGE_KEY = "zenway:standalone-onboarding:v1"

export type LocationPermissionOutcome = "granted" | "denied" | "unavailable" | "manual" | "deferred"

export function hasCompletedStandaloneOnboarding(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.localStorage?.getItem(ONBOARDING_STORAGE_KEY))
  } catch {
    return false
  }
}

export function markStandaloneOnboardingComplete(outcome: LocationPermissionOutcome): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, outcome)
    }
  } catch {
    // Storage may be unavailable in restricted contexts
  }
}

export function _resetStandaloneOnboardingForTests(): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY)
    }
  } catch {
    // ignore
  }
}
