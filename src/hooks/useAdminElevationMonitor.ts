import { useEffect } from "react"
import { supabase } from "@/lib/supabase"

export const ADMIN_RECHECK_MS = 30_000
const CHECK_TIMEOUT_MS = 10_000

/** Private admin content must not stay mounted after elevation is lost.
 * This is a client privacy guard, not an authorization mechanism; RLS/RPCs remain authoritative.
 */
export function useAdminElevationMonitor(elevatedSubject: string | null, onLost: () => void) {
  useEffect(() => {
    if (!elevatedSubject) return
    let disposed = false
    let inFlight = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      if (disposed || inFlight) return
      inFlight = true
      try {
        const result = await Promise.race([
          supabase.rpc("check_admin_session", {}),
          new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), CHECK_TIMEOUT_MS) }),
        ])
        if (!disposed && (!result || result.error || result.data !== true)) onLost()
      } catch {
        if (!disposed) onLost()
      } finally {
        if (timeout !== undefined) clearTimeout(timeout)
        inFlight = false
      }
    }
    const onVisibility = () => { if (document.visibilityState === "visible") void check() }
    const onFocus = () => { void check() }
    const interval = setInterval(() => void check(), ADMIN_RECHECK_MS)
    window.addEventListener("focus", onFocus)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      disposed = true
      clearInterval(interval)
      if (timeout !== undefined) clearTimeout(timeout)
      window.removeEventListener("focus", onFocus)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [elevatedSubject, onLost])
}
