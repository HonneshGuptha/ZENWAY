import * as React from "react"
import { supabase } from "@/lib/supabase"

// The SDK reuses channels by topic until asynchronous removal finishes.
const channelCleanups = new Map<string, Promise<unknown>>()

interface UseRealtimeInvalidationOptions {
  enabled: boolean
  topic: string
  onRefresh: () => void | Promise<void>
  cleanupScope: string
  logLabel: string
}

/**
 * Subscribes to a private Supabase Realtime broadcast topic and triggers
 * debounced foreground refreshes with visibility and 60-second fallback guards.
 */
export function useRealtimeInvalidation({
  enabled,
  topic,
  onRefresh,
  cleanupScope,
  logLabel,
}: UseRealtimeInvalidationOptions) {
  const onRefreshRef = React.useRef(onRefresh)
  React.useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  React.useEffect(() => {
    if (!enabled || !topic) return

    let active = true
    let refreshTimer: number | undefined
    const scheduleRefresh = () => {
      if (!active || document.hidden || refreshTimer !== undefined) return
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined
        if (active && !document.hidden) void onRefreshRef.current()
      }, 200)
    }

    const previousCleanup = channelCleanups.get(cleanupScope) ?? Promise.resolve()
    const subscription = previousCleanup.then(() => {
      if (!active) return
      return supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "changed" }, scheduleRefresh)
        .subscribe((status) => {
          if (status === "SUBSCRIBED") scheduleRefresh()
        })
    })

    document.addEventListener("visibilitychange", scheduleRefresh)
    window.addEventListener("focus", scheduleRefresh)
    const fallback = window.setInterval(scheduleRefresh, 60_000)

    return () => {
      active = false
      window.clearTimeout(refreshTimer)
      window.clearInterval(fallback)
      document.removeEventListener("visibilitychange", scheduleRefresh)
      window.removeEventListener("focus", scheduleRefresh)
      const nextCleanup = subscription
        .then((channel) => {
          if (channel) return supabase.removeChannel(channel)
        })
        .catch((error) => {
          console.error(`[${logLabel}] Realtime cleanup error:`, error)
        })
      channelCleanups.set(cleanupScope, nextCleanup)
    }
  }, [cleanupScope, enabled, logLabel, topic])
}
