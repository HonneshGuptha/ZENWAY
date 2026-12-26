import * as React from "react"
import { useSonner } from "sonner"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/context/AuthContext"

export interface NotificationRecord {
  id: string
  user_id: string
  type: string
  title: string
  message: string
  data: any
  is_read: boolean
  created_at: string
  actionLabel?: string
  actionUrl?: string
}

export interface MascotNotificationItem extends NotificationRecord {
  durationMs?: number
}

export interface ShowMascotNotificationParams {
  title: string
  message: string
  type?: "rent" | "ride" | "carry" | "profile" | "verify" | "success" | "error" | "info" | "warning" | "system" | string
  actionLabel?: string
  actionUrl?: string
  durationMs?: number
}

function getNotificationDedupKeys(n: NotificationRecord): string[] {
  const entityRefs = [
    n.data?.request_id,
    n.data?.rental_request_id,
    n.data?.ride_request_id,
    n.data?.carry_offer_id,
    n.data?.offer_id,
  ].filter(Boolean)

  return entityRefs.length > 0
    ? entityRefs.map((ref) => `${n.user_id}:${n.type}:${ref}`)
    : [`${n.user_id}:${n.id}`]
}

export function deduplicateNotifications(list: NotificationRecord[]): NotificationRecord[] {
  const seen = new Set<string>()
  const result: NotificationRecord[] = []

  for (const n of list) {
    if (seen.has(n.id)) continue

    const keys = getNotificationDedupKeys(n)
    if (keys.some((k) => seen.has(k))) continue

    seen.add(n.id)
    for (const k of keys) {
      seen.add(k)
    }
    result.push(n)
  }

  return result
}

interface NotificationContextType {
  notifications: NotificationRecord[]
  unreadCount: number
  fetchNotifications: () => Promise<void>
  markAsRead: (id: string) => Promise<void>
  markAllAsRead: () => Promise<void>
  activeMascotNotification: MascotNotificationItem | null
  queueMascotNotification: (notif: MascotNotificationItem) => void
  showMascotNotification: (params: ShowMascotNotificationParams) => void
  dismissActiveNotification: () => void
  isHoverPaused: boolean
  setIsHoverPaused: (paused: boolean) => void
  isKicking: boolean
  triggerKickDismiss: () => void
}

const NotificationContext = React.createContext<NotificationContextType | null>(null)

function SonnerMascotBridge() {
  const { toasts } = useSonner()
  const { queueMascotNotification } = useNotifications()
  // Sonner is a process-wide store. Do not replay stale toasts on account mount.
  const processedIds = React.useRef<Set<string | number>>(new Set(toasts.map(t => t.id)))

  React.useEffect(() => {
    for (const t of toasts) {
      if (processedIds.current.has(t.id)) continue
      processedIds.current.add(t.id)

      const rawTitle = typeof t.title === "string" ? t.title : ""
      const rawDesc = typeof t.description === "string" ? t.description : ""

      let title = rawTitle
      let message = rawDesc

      if (!message) {
        if (t.type === "error") {
          title = "Action Failed"
          message = rawTitle || "An unexpected error occurred."
        } else if (t.type === "info") {
          title = "Notice"
          message = rawTitle
        } else if (t.type === "warning") {
          title = "Attention"
          message = rawTitle
        } else if (t.type === "success") {
          title = "Success"
          message = rawTitle
        } else {
          title = rawTitle || "Notification"
          message = ""
        }
      }

      // Infer domain category if type is generic
      let inferredType = t.type || "system"
      const combined = `${title} ${message}`.toLowerCase()
      if (combined.includes("rent") || combined.includes("vehicle")) {
        inferredType = "rent"
      } else if (combined.includes("ride") || combined.includes("carpool") || combined.includes("seat")) {
        inferredType = "ride"
      } else if (combined.includes("carry") || combined.includes("package") || combined.includes("delivery")) {
        inferredType = "carry"
      } else if (combined.includes("profile") || combined.includes("upi")) {
        inferredType = "profile"
      } else if (combined.includes("verif") || combined.includes("approval") || combined.includes("document")) {
        inferredType = "verify"
      }

      queueMascotNotification({
        id: `sonner-${t.id}`,
        user_id: "local",
        type: inferredType,
        title,
        message,
        data: {},
        is_read: false,
        created_at: new Date().toISOString(),
        durationMs: typeof t.duration === "number" ? t.duration : 4500,
      })
    }
  }, [toasts, queueMascotNotification])

  return null
}

interface NotificationState {
  history: NotificationRecord[]
  // Transient presentation contains at most one item; durable history is separate.
  mascots: MascotNotificationItem[]
  hoverPaused: boolean
  kicking: boolean
  // Monotonic watermark survives dismissal; late server events remain history-only.
  latestRealtimeAt: string | null
}

function emptyNotifications(): NotificationState {
  return { history: [], mascots: [], hoverPaused: false, kicking: false, latestRealtimeAt: null }
}

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const userId = useAuth().user?.id
  const session = React.useMemo(() => ({
    userId,
    knownIds: new Set<string>(),
    recentMessages: new Map<string, number>(),
  }), [userId])
  const [owned, setOwned] = React.useState(() => ({ session, state: emptyNotifications() }))
  if (owned.session !== session) {
    setOwned({ session, state: emptyNotifications() })
  }

  // Bind every writer to the login that created it, including asynchronous completions.
  const update = React.useCallback((change: (state: NotificationState) => NotificationState) => {
    setOwned(current => current.session === session ? { session, state: change(current.state) } : current)
  }, [session])
  const { history: notifications, mascots, hoverPaused: isHoverPaused, kicking: isKicking } = owned.state
  const activeNotification = mascots[0] ?? null
  const unreadCount = notifications.filter(n => !n.is_read).length

  const fetchNotifications = React.useCallback(async () => {
    if (!userId) return
    try {
      const { data, error } = await supabase
        .from("notifications")
        .select("id, user_id, type, title, message, data, is_read, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(30)

      if (error) throw error

      const list = (data || []) as NotificationRecord[]
      const deduped = deduplicateNotifications(list)
      for (const n of deduped) {
        session.knownIds.add(n.id)
        for (const key of getNotificationDedupKeys(n)) {
          session.knownIds.add(key)
        }
      }
      update(state => {
        const fetchedIds = new Set(deduped.map(n => n.id))
        const merged = [...deduped, ...state.history.filter(n => !fetchedIds.has(n.id))]
        merged.sort((a, b) => b.created_at.localeCompare(a.created_at))
        return { ...state, history: deduplicateNotifications(merged) }
      })
    } catch (err) {
      console.error("[Notifications] Fetch error:", err)
    }
  }, [userId, session, update])

  // Single authoritatively subscribed Realtime Channel
  React.useEffect(() => {
    if (!userId) return
    let subscribed = true
    queueMicrotask(() => {
      if (subscribed) void fetchNotifications()
    })

    const channelName = `user-notifs-${userId}-${Math.random().toString(36).slice(2, 7)}`
    const channel = supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const newNotif = payload.new as NotificationRecord

          if (!subscribed || newNotif.user_id !== userId) return
          const dedupKeys = getNotificationDedupKeys(newNotif)
          const alreadyKnown =
            session.knownIds.has(newNotif.id) ||
            dedupKeys.some((k) => session.knownIds.has(k))
          const showMascot = !newNotif.is_read && !alreadyKnown
          session.knownIds.add(newNotif.id)
          for (const key of dedupKeys) {
            session.knownIds.add(key)
          }
          update(state => {
            const isNewest = state.latestRealtimeAt === null || newNotif.created_at >= state.latestRealtimeAt
            const replacePopup = showMascot && isNewest && (!state.mascots[0] || newNotif.created_at >= state.mascots[0].created_at)
            return {
              ...state,
              history: deduplicateNotifications([newNotif, ...state.history].sort((a, b) => b.created_at.localeCompare(a.created_at))),
              latestRealtimeAt: isNewest ? newNotif.created_at : state.latestRealtimeAt,
              mascots: replacePopup ? [newNotif] : state.mascots,
              hoverPaused: replacePopup ? false : state.hoverPaused,
              kicking: replacePopup ? false : state.kicking,
            }
          })
        }
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const updatedNotif = payload.new as NotificationRecord
          if (!subscribed || updatedNotif.user_id !== userId) return
          update(state => ({
            ...state,
            history: state.history.map(n => n.id === updatedNotif.id ? updatedNotif : n),
          }))
        }
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          console.error("[Notifications] Realtime channel error")
        }
      })

    // Background sync fallback every 60 seconds
    const interval = setInterval(fetchNotifications, 60000)

    return () => {
      subscribed = false
      clearInterval(interval)
      supabase.removeChannel(channel)
    }
  }, [userId, session, update, fetchNotifications])

  // Mark single as read
  const markAsRead = React.useCallback(async (id: string) => {
    try {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      if (isUuid) {
        await supabase
          .from("notifications")
          .update({ is_read: true })
          .eq("id", id)
      }

      update(state => ({
        ...state,
        history: state.history.map(n => n.id === id ? { ...n, is_read: true } : n),
      }))
    } catch (err) {
      console.error("[Notifications] Mark read error:", err)
    }
  }, [update])

  // Mark all as read
  const markAllAsRead = React.useCallback(async () => {
    if (!userId) return
    try {
      await supabase
        .from("notifications")
        .update({ is_read: true })
        .eq("user_id", userId)
        .eq("is_read", false)

      update(state => ({ ...state, history: state.history.map(n => ({ ...n, is_read: true })) }))
    } catch (err) {
      console.error("[Notifications] Mark all read error:", err)
    }
  }, [userId, update])

  // Latest-wins transient presentation (no popup backlog)
  const queueMascotNotification = React.useCallback((notif: MascotNotificationItem) => {
    if (!userId || (notif.user_id !== userId && notif.user_id !== "local")) return
    // Deduplication check by ID
    if (!notif.id) {
      notif.id = `mascot-toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    }
    if (session.knownIds.has(notif.id)) {
      return
    }

    // Debounce duplicate identical notifications within 1.5s
    const dedupeKey = `${notif.title}:${notif.message}:${notif.type}`
    const now = Date.now()
    const lastSeen = session.recentMessages.get(dedupeKey)
    if (lastSeen && now - lastSeen < 1500) {
      return
    }
    session.recentMessages.set(dedupeKey, now)
    session.knownIds.add(notif.id)

    update(state => ({ ...state, mascots: [notif], kicking: false, hoverPaused: false }))
  }, [userId, session, update])

  // Clean explicit helper for local action confirmations
  const showMascotNotification = React.useCallback(
    ({
      title,
      message,
      type = "system",
      actionLabel,
      actionUrl,
      durationMs = 5000,
    }: ShowMascotNotificationParams) => {
      const id = `mascot-toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      queueMascotNotification({
        id,
        user_id: userId || "local",
        type,
        title,
        message,
        data: {},
        is_read: false,
        created_at: new Date().toISOString(),
        actionLabel,
        actionUrl,
        durationMs,
      })
    },
    [userId, queueMascotNotification]
  )

  // Start kick exit sequence
  const triggerKickDismiss = React.useCallback(() => {
    update(state => ({ ...state, kicking: true }))
  }, [update])

  const setIsHoverPaused = React.useCallback((paused: boolean) => {
    update(state => ({ ...state, hoverPaused: paused }))
  }, [update])

  const dismissActiveNotification = React.useCallback(() => {
    if (!activeNotification) return
    update(state => state.mascots[0] === activeNotification
      ? { ...state, mascots: [], kicking: false, hoverPaused: false }
      : state)
  }, [activeNotification, update])

  const value = React.useMemo(
    () => ({
      notifications,
      unreadCount,
      fetchNotifications,
      markAsRead,
      markAllAsRead,
      activeMascotNotification: activeNotification,
      queueMascotNotification,
      showMascotNotification,
      dismissActiveNotification,
      isHoverPaused,
      setIsHoverPaused,
      isKicking,
      triggerKickDismiss,
    }),
    [
      notifications,
      unreadCount,
      fetchNotifications,
      markAsRead,
      markAllAsRead,
      activeNotification,
      queueMascotNotification,
      showMascotNotification,
      dismissActiveNotification,
      isHoverPaused,
      setIsHoverPaused,
      isKicking,
      triggerKickDismiss,
    ]
  )

  return (
    <NotificationContext.Provider value={value}>
      {userId && <SonnerMascotBridge key={userId} />}
      {children}
    </NotificationContext.Provider>
  )
}

export function useNotifications() {
  const context = React.useContext(NotificationContext)
  if (!context) {
    throw new Error("useNotifications must be used within a NotificationProvider")
  }
  return context
}
