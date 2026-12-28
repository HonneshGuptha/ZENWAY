// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { act, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { NotificationProvider, useNotifications, type NotificationRecord } from "@/context/NotificationContext"
import { MascotNotificationToast } from "@/components/notifications/MascotNotificationToast"

const db = vi.hoisted(() => ({ from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() }))
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }))
const sonner = vi.hoisted(() => ({ toasts: [] as { id: string; title: string }[] }))
const dragHandlers = vi.hoisted(() => ({ onDragEnd: null as null | ((e: unknown, info: { offset: { x: number }; velocity: { x: number } }) => void) }))

vi.mock("@/lib/supabase", () => ({ supabase: db }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => auth }))
vi.mock("sonner", () => ({ useSonner: () => sonner }))
vi.mock("@/context/RouterContext", () => ({ useRouter: () => ({ navigate: vi.fn() }) }))
vi.mock("motion/react", () => ({
  useMotionValue: (initial: number) => ({ get: () => initial, set: vi.fn() }),
  useTransform: (_mv: unknown, _inOrFn: unknown, out?: unknown) => (Array.isArray(out) ? out[1] : 0),
  motion: {
    div: ({ children, onDragEnd, variants: _v, initial: _i, animate: _a, drag: _d, dragConstraints: _dc, dragElastic: _de, ...rest }: any) => {
      if (typeof onDragEnd === "function") dragHandlers.onDragEnd = onDragEnd
      return <div {...rest}>{children}</div>
    },
  },
}))

const rootDir = resolve(__dirname, "../..")

function makeNotif(user_id: string, id: string, created_at: string): NotificationRecord {
  return {
    id,
    user_id,
    type: "rent",
    title: `Title ${id}`,
    message: `Message ${id}`,
    data: { request_id: id },
    is_read: false,
    created_at,
  }
}

afterEach(() => {
  auth.user = null
  sonner.toasts = []
  dragHandlers.onDragEnd = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe("ZENWAY Final Functional Hardening", () => {
  it("makes log_exchange_cancellation idempotent and adds audit_logs to all admin review RPCs", () => {
    const sql = readFileSync(
      resolve(rootDir, "supabase/migrations/20261228105501_final_functional_hardening.sql"),
      "utf8",
    )
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.log_exchange_cancellation(")
    expect(sql).not.toContain("RAISE EXCEPTION 'Duplicate: Cancellation already logged")
    expect(sql).toContain("ORDER BY al.created_at ASC")
    expect(sql).toContain("STUDENT_VERIFICATION_APPROVED")
    expect(sql).toContain("STUDENT_VERIFICATION_REJECTED")
    expect(sql).toContain("VEHICLE_VERIFICATION_APPROVED")
    expect(sql).toContain("VEHICLE_VERIFICATION_REJECTED")
    expect(sql).toContain("DL_VERIFICATION_APPROVED")
    expect(sql).toContain("DL_VERIFICATION_REJECTED")
    expect(sql).toContain("has_active_admin_session()")
    expect(sql).toContain("SET search_path = public, pg_temp")
  })

  it("checks log_exchange_cancellation error cleanly in CancellationModal", () => {
    const modal = readFileSync(resolve(rootDir, "src/components/exchange/CancellationModal.tsx"), "utf8")
    expect(modal).toContain("log_exchange_cancellation")
    expect(modal).toContain("const { error: logErr } = await")
  })

  it("prevents CARRY card badge/title clipping at narrow mobile widths", () => {
    const carry = readFileSync(resolve(rootDir, "src/pages/exchange/CarryPage.tsx"), "utf8")
    expect(carry).toContain("min-w-0 flex-1 text-base font-semibold truncate")
    expect(carry).toContain("shrink-0 whitespace-nowrap text-[10px] capitalize font-bold")
  })

  it("parallelizes ActivityPage queries with Promise.all", () => {
    const activity = readFileSync(resolve(rootDir, "src/pages/activity/ActivityPage.tsx"), "utf8")
    expect(activity).toContain("await Promise.all([")
  })

  it("shows only latest popup on notification burst, retains full history, and dismisses on swipe", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    auth.user = { id: "user-burst" }

    const limit = vi.fn().mockResolvedValue({ data: [], error: null })
    db.from.mockReturnValue({ select: () => ({ eq: () => ({ order: () => ({ limit }) }) }) })

    type Listener = (payload: { new: NotificationRecord }) => void
    let insertListener: Listener | undefined
    db.channel.mockImplementation(() => {
      const channel = {
        on: (_type: string, options: { event: string }, callback: Listener) => {
          if (options.event === "INSERT") insertListener = callback
          return channel
        },
        subscribe: () => channel,
      }
      return channel
    })

    let ctx!: ReturnType<typeof useNotifications>
    function Observer() {
      const value = useNotifications()
      useLayoutEffect(() => {
        ctx = value
      })
      return null
    }

    const container = document.createElement("div")
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <NotificationProvider>
          <Observer />
          <MascotNotificationToast />
        </NotificationProvider>,
      )
    })

    expect(insertListener).toBeDefined()

    // Trigger 3 notifications in rapid succession (burst)
    await act(async () => {
      insertListener!({ new: makeNotif("user-burst", "burst-1", "2026-12-28T10:00:01.000Z") })
      insertListener!({ new: makeNotif("user-burst", "burst-2", "2026-12-28T10:00:02.000Z") })
      insertListener!({ new: makeNotif("user-burst", "burst-3", "2026-12-28T10:00:03.000Z") })
    })

    // Only the latest popup (burst-3) is displayed; all 3 remain in history
    expect(ctx.activeMascotNotification?.id).toBe("burst-3")
    expect(ctx.notifications.map((n) => n.id)).toEqual(["burst-3", "burst-2", "burst-1"])
    expect(ctx.unreadCount).toBe(3)
    expect(container.textContent).toContain("Title burst-3")
    expect(container.textContent).not.toContain("Title burst-1")

    // Swipe-to-dismiss clears the active popup while keeping full history
    expect(dragHandlers.onDragEnd).toBeTypeOf("function")
    await act(async () => {
      dragHandlers.onDragEnd!({}, { offset: { x: 80 }, velocity: { x: 100 } })
    })

    expect(ctx.activeMascotNotification).toBeNull()
    expect(ctx.notifications.map((n) => n.id)).toEqual(["burst-3", "burst-2", "burst-1"])
    expect(ctx.unreadCount).toBe(3)

    await act(async () => {
      root.unmount()
    })
  })
})
