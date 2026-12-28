// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import App from "@/App"

const state = vi.hoisted(() => ({ path: "/", tab: "home", user: null as null | { id: string }, imports: [] as string[] }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: state.user, isLoading: false }) }))
vi.mock("@/context/RouterContext", () => ({ useRouter: () => ({ currentPath: state.path, currentTab: state.tab, onTabChange: () => {} }) }))
vi.mock("@/components/ui/mascotConstants", () => ({ hasSeenIntro: () => true }))
vi.mock("@/components/ui/EntryIntro", () => ({ EntryIntro: () => <div>Intro</div> }))
vi.mock("@/components/ui/MascotLoader", () => ({ MascotLoader: () => <div>Loading</div> }))
vi.mock("@/components/layout/AppShell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }))
vi.mock("@/components/auth/RouteGuard", () => ({ RouteGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/components/home/HomeLanding", () => ({ HomeLanding: () => <div>Public landing</div> }))
vi.mock("@/components/home/AuthenticatedHome", () => ({ AuthenticatedHome: () => <div>Student home</div> }))
vi.mock("@/components/notifications/MascotNotificationToast", () => ({ MascotNotificationToast: () => null }))
vi.mock("@/components/layout/ThemeToggle", () => ({ ThemeToggle: () => null }))
vi.mock("@/pages/exchange/RentPage", () => { state.imports.push("rent"); return { RentPage: () => <div>Rental route</div> } })
vi.mock("@/pages/exchange/RidePage", () => { state.imports.push("ride"); return { RidePage: () => <div>Ride route</div> } })
vi.mock("@/pages/exchange/CarryPage", () => { state.imports.push("carry"); return { CarryPage: () => <div>Carry route</div> } })
vi.mock("@/pages/activity/ActivityPage", () => { state.imports.push("activity"); return { ActivityPage: () => <div>Activity route</div> } })
vi.mock("motion/react", () => ({ motion: { div: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }, AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</> }))

describe("Exchange route module boundaries", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    state.path = "/"; state.tab = "home"; state.user = null
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container)
  })
  afterEach(() => { act(() => root.unmount()); container.remove() })

  it("does not import exchange modules for guest landing; loads each when its route renders", async () => {
    await act(async () => root.render(<App />))
    expect(container.textContent).toContain("Public landing")
    expect(state.imports).toEqual([])
    state.user = { id: "synthetic-student" }
    for (const [tab, content] of [["rent", "Rental route"], ["ride", "Ride route"], ["carry", "Carry route"], ["activity", "Activity route"]]) {
      state.path = "/" + tab; state.tab = tab
      await act(async () => root.render(<App />))
      await act(async () => { await vi.dynamicImportSettled() })
      expect(container.textContent).toContain(content)
      expect(state.imports).toContain(tab)
    }
    expect(state.imports).toEqual(["rent", "ride", "carry", "activity"])
  })
})
