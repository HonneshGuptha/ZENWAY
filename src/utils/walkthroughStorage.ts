const WALKTHROUGH_VERSION = "v1"

function walkthroughKey(userId: string): string {
  return `zenway_walkthrough_${WALKTHROUGH_VERSION}:${userId}`
}

export function hasCompletedWalkthrough(userId?: string | null): boolean {
  if (!userId) return false
  try {
    return localStorage.getItem(walkthroughKey(userId)) === "done"
  } catch {
    return false
  }
}

export function markWalkthroughCompleted(userId?: string | null): void {
  if (!userId) return
  try {
    localStorage.setItem(walkthroughKey(userId), "done")
  } catch {
    // Ignore storage errors in restricted contexts
  }
}
