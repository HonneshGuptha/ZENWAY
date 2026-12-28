// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomeLanding } from "@/components/home/HomeLanding"
import { AuthenticatedHome } from "@/components/home/AuthenticatedHome"
import { BottomDock } from "@/components/layout/BottomDock"

const state = vi.hoisted(() => ({
  viewer: null as string | null,
  navigate: vi.fn(),
  calls: [] as string[],
  waiting: new Map<string, (result: unknown) => void>(),
}))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({
  user: state.viewer ? { id: state.viewer } : null,
  profile: state.viewer ? { full_name: "Synthetic Student", role: "student", university_name: "Test Campus" } : null,
  isVerified: !!state.viewer, isPending: false, isUnverified: false,
}) }))
vi.mock("@/context/RouterContext", () => ({ useRouter: () => ({ navigate: state.navigate }) }))
vi.mock("@/hooks/usePwaInstall", () => ({
  usePwaInstall: () => ({ isInstalled:false,isInstallAvailable:false,canPromptInstall:false,isIos:false,installPlatform:"desktop",triggerInstall:vi.fn() }),
  getInstallFallbackInstruction: () => "Open in Chrome, Edge, or Brave and install ZENWAY.",
}))
vi.mock("@/components/onboarding/FirstTimeWalkthrough", () => ({ FirstTimeWalkthrough: () => null }))
vi.mock("@/components/ui/ZenwayMascot", () => ({ ZenwayMascot: () => null }))
vi.mock("@/lib/studentRouteModules", () => ({ prefetchStudentRoute: vi.fn() }))
vi.mock("@/lib/supabase", () => ({
  supabase: { from: (table: string) => {
    state.calls.push(table)
    const chain = {
      select: () => chain,
      eq: () => chain,
      in: () => chain,
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        new Promise(res => state.waiting.set(table, res)).then(resolve, reject),
    }
    return chain
  } },
}))
vi.mock("motion/react", async () => {
  const React = await import("react")
  const tags = new Map<string, React.ComponentType<Record<string, unknown>>>()
  return {
    useReducedMotion: () => true,
    motion: new Proxy({}, { get: (_, key: string) => {
      if (!tags.has(key)) tags.set(key, ({ children, ...props }) => {
        const domProps = Object.fromEntries(Object.entries(props).filter(([k])=>!["initial","animate","exit","variants","transition","whileHover","whileTap","whileInView","viewport","layoutId"].includes(k)))
        return React.createElement(key, domProps, children as React.ReactNode)
      })
      return tags.get(key)
    } }),
  }
})

describe("Original public identity and Signature authenticated application", () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    state.viewer = null; state.navigate.mockClear(); state.calls.length=0; state.waiting.clear()
    container=document.createElement("div"); document.body.appendChild(container); root=createRoot(container)
  })
  afterEach(() => { act(()=>root.unmount()); container.remove() })
  it("preserves the production public hero and real service navigation", async () => {
    const onNavigate = vi.fn()
    await act(async () => root.render(<HomeLanding onNavigate={onNavigate} />))
    const hero = container.querySelector("section")!
    expect(hero.textContent).toContain("Campus mobility,")
    expect(hero.textContent).toContain("reimagined for peers.")
    expect(container.querySelector(".signature-hero")).toBeNull()
    expect(hero.querySelector('img[src="/assets/img/photo-f29678913-960.jpg"]')).not.toBeNull()
    const buttons = Array.from(container.querySelectorAll("button"))
    for (const [label,tab] of [["Browse Vehicles","rent"],["Find Carpools","ride"],["Explore Deliveries","carry"]]) {
      await act(async()=>buttons.find(b=>b.textContent?.includes(label))!.click())
      expect(onNavigate).toHaveBeenLastCalledWith(tab)
    }
    await act(async()=>buttons.find(b=>b.textContent?.includes("Get Started Free"))!.click())
    expect(state.navigate).toHaveBeenLastCalledWith("/register")
    expect(state.calls).toEqual([])
    expect(container.textContent).not.toContain("Instant Email Alerts")
    expect(container.textContent).toContain("In-app Updates")
    await act(async()=>buttons.find(b=>b.textContent?.includes("Install ZENWAY"))!.click())
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Chrome, Edge, or Brave")
  })
  it("launches all three independent lookup waves in parallel and hides preceding account counts", async () => {
    state.viewer="viewer-a"
    await act(async()=>root.render(<AuthenticatedHome onNavigate={vi.fn()} />))
    expect(state.calls).toEqual(["vehicles","rides","carry_requests"])
    await act(async()=> {
      for(const table of ["vehicles","rides","carry_requests"]) state.waiting.get(table)?.({data:[{id:"synthetic"}],error:null})
    })
    expect(state.calls.slice(3)).toEqual(["rental_requests","ride_requests","carry_offers"])
    await act(async()=>{
      state.waiting.get("rental_requests")?.({count:2,error:null})
      state.waiting.get("ride_requests")?.({count:1,error:null})
      state.waiting.get("carry_offers")?.({count:0,error:null})
    })
    expect(container.textContent).toContain("3 waiting")
    expect(container.textContent).not.toContain("5.0 ★ Standing")
    state.viewer="viewer-b"
    await act(async()=>root.render(<AuthenticatedHome onNavigate={vi.fn()} />))
    expect(container.textContent).not.toContain("3 waiting")
  })
  it("keeps accessible navigation labels and active tab semantics",async()=>{
    const onTabChange=vi.fn()
    await act(async()=>root.render(<BottomDock currentTab="ride" onTabChange={onTabChange} />))
    const buttons=Array.from(container.querySelectorAll("button"))
    expect(buttons.map(b=>b.textContent)).toEqual(["HOME","RENT","RIDE","CARRY","ACTIVITY"])
    expect(buttons.find(b=>b.getAttribute("aria-current")==="page")?.getAttribute("aria-label")).toBe("RIDE")
    await act(async()=>buttons.find(b=>b.getAttribute("aria-label")==="CARRY")!.click())
    expect(onTabChange).toHaveBeenCalledWith("carry")
  })
})
