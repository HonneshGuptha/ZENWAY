// @vitest-environment jsdom
import { act, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { NotificationProvider, useNotifications, type NotificationRecord } from "@/context/NotificationContext"

const db = vi.hoisted(() => ({ from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() }))
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }))
vi.mock("@/lib/supabase", () => ({ supabase: db }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => auth }))
const sonner = vi.hoisted(() => ({ toasts: [] as { id: string; title: string }[] }))
vi.mock("sonner", () => ({ useSonner: () => sonner }))

function notification(user_id: string, id: string): NotificationRecord {
  return { id, user_id, type: "rent", title: id, message: id, data: {}, is_read: false, created_at: "" }
}

type History = { data: NotificationRecord[] | null; error: Error | null }
function pendingHistory() {
  let resolve!: (value: History) => void
  const promise = new Promise<History>(done => { resolve = done })
  return { promise, resolve }
}

afterEach(() => {
  sonner.toasts = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

it.each(["success", "failure"])("isolates A → sign out → B with delayed B history (%s)", async outcome => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const root = createRoot(document.createElement("div"))
  const delayedA = pendingHistory()
  const delayedB = pendingHistory()
  const limit = vi.fn()
    .mockResolvedValueOnce({ data: [notification("A", "A-history")], error: null })
    .mockReturnValueOnce(delayedA.promise)
    .mockReturnValueOnce(delayedB.promise)
  db.from.mockReturnValue({ select: () => ({ eq: () => ({ order: () => ({ limit }) }) }) })

  type Listener = (payload: { new: NotificationRecord }) => void
  const inserts = new Map<string, Listener>()
  db.channel.mockImplementation(() => {
    const channel = {
      on: (_type: string, options: { event: string; filter: string }, callback: Listener) => {
        if (options.event === "INSERT") inserts.set(options.filter, callback)
        return channel
      },
      subscribe: () => channel,
    }
    return channel
  })

  let current!: ReturnType<typeof useNotifications>
  const snapshots: { user?: string; ids: string[]; count: number; active?: string }[] = []
  function Observer() {
    const value = useNotifications()
    useLayoutEffect(() => {
      current = value
      snapshots.push({
        user: auth.user?.id, ids: value.notifications.map(n => n.id),
        count: value.unreadCount, active: value.activeMascotNotification?.id,
      })
    })
    return null
  }
  async function switchUser(id: string | null) {
    auth.user = id ? { id } : null
    await act(async () => root.render(<NotificationProvider><Observer /></NotificationProvider>))
  }
  function expectEmpty() {
    expect(current.notifications).toEqual([])
    expect(current.unreadCount).toBe(0)
    expect(current.activeMascotNotification).toBeNull()
  }

  try {
    await switchUser("A")
    expect(current.unreadCount).toBe(1)
    expect(current.notifications[0].id).toBe("A-history")
    const accountA = current
    const lateFetch = accountA.fetchNotifications()
    act(() => {
      accountA.queueMascotNotification(notification("A", "A-active"))
      accountA.queueMascotNotification(notification("A", "A-queued"))
    })
    expect(current.activeMascotNotification?.id).toBe("A-queued")
    const lateInsert = inserts.get("user_id=eq.A")!

    sonner.toasts = [{ id: "stale-a", title: "Account A private toast" }]
    await switchUser(null)
    expectEmpty()
    await switchUser("B")
    expectEmpty()
    await act(async () => {
      delayedA.resolve({ data: [notification("A", "A-late")], error: null })
      await lateFetch
      lateInsert({ new: notification("A", "A-realtime") })
      accountA.showMascotNotification({ title: "A-local", message: "late action" })
    })
    expectEmpty()

    const error = outcome === "failure" ? new Error("B history unavailable") : null
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    await act(async () => delayedB.resolve({ data: error ? null : [notification("B", "B-history")], error }))
    if (error) {
      expect(log).toHaveBeenCalledWith("[Notifications] Fetch error:", error)
      expectEmpty()
    } else {
      expect(current.notifications.map(n => n.id)).toEqual(["B-history"])
      expect(current.unreadCount).toBe(1)
    }

    sonner.toasts = [...sonner.toasts, { id: "fresh-b", title: "Account B new toast" }]
    await switchUser("B")
    expect(current.activeMascotNotification?.id).toBe("sonner-fresh-b")
    act(() => current.dismissActiveNotification())
    const insertB = inserts.get("user_id=eq.B")!
    act(() => {
      insertB({ new: { ...notification("B", "B-first"), created_at: "2026-12-25T10:00:00Z" } })
      insertB({ new: { ...notification("B", "B-next"), created_at: "2026-12-25T10:00:02Z" } })
      insertB({ new: { ...notification("B", "B-delayed"), created_at: "2026-12-25T10:00:01Z" } })
    })
    expect(current.activeMascotNotification?.id).toBe("B-next")
    expect(current.notifications.map(n => n.id)).toEqual(expect.arrayContaining(["B-first", "B-next", "B-delayed"]))
    const unreadBeforeDismiss = current.unreadCount
    act(() => current.dismissActiveNotification())
    expect(current.unreadCount).toBe(unreadBeforeDismiss)
    expect(current.activeMascotNotification).toBeNull()
    // Burst larger than the initial history query limit, delivered out of order.
    const burst = Array.from({length: 100}, (_, i) => ({
      ...notification("B", `B-burst-${i}`),
      created_at: new Date(Date.UTC(2026, 11, 25, 11, 0, i)).toISOString(),
    }))
    act(() => {
      insertB({new: burst[99]})
      for (const item of burst.slice(0, 99).reverse()) insertB({new: item})
    })
    expect(current.activeMascotNotification?.id).toBe("B-burst-99")
    expect(current.notifications.filter(n => n.id.startsWith("B-burst-"))).toHaveLength(100)
    act(() => current.dismissActiveNotification())
    act(() => insertB({new: {...notification("B", "B-late-after-dismiss"), created_at: burst[12].created_at}}))
    expect(current.activeMascotNotification).toBeNull()
    expect(current.notifications.some(n => n.id === "B-late-after-dismiss")).toBe(true)
    act(() => insertB({new: {...notification("B", "B-future"), created_at: "2026-12-25T12:00:00.000Z"}}))
    expect(current.activeMascotNotification?.id).toBe("B-future")
    for (const snapshot of snapshots.filter(s => s.user !== "A")) {
      expect(snapshot.ids.every(id => id.startsWith("B-"))).toBe(true)
      expect(snapshot.count).toBeLessThanOrEqual(snapshot.ids.length)
      expect(snapshot.active === undefined || snapshot.active.startsWith("B-") || snapshot.active === "sonner-fresh-b").toBe(true)
    }
  } finally {
    act(() => root.unmount())
  }
})
