// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalkthroughModal } from "@/components/onboarding/WalkthroughModal"
import { FirstTimeWalkthrough } from "@/components/onboarding/FirstTimeWalkthrough"

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }))

describe("First-time verified walkthrough", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    rpc.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it("opens only on the first account claim and still opens for another new student", async () => {
    rpc.mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: true, error: null })

    const visitHome = async (key: string) => {
      await act(async () => {
        root.render(<StrictMode><FirstTimeWalkthrough key={key} /></StrictMode>)
      })
    }

    await visitHome("student-a-first-login")
    expect(document.body.textContent).toContain("1. Browse")
    expect(rpc).toHaveBeenCalledExactlyOnceWith("claim_student_walkthrough")

    await visitHome("student-a-next-login")
    expect(document.body.textContent).not.toContain("1. Browse")

    await visitHome("student-b-first-login")
    expect(document.body.textContent).toContain("1. Browse")
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it("keeps the automatic tutorial closed when its claim is unavailable", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Unavailable" } })
    await act(async () => { root.render(<FirstTimeWalkthrough />) })
    expect(document.body.textContent).not.toContain("1. Browse")
  })

  it("walks through all 4 steps and supports Skip and Done", async () => {
    const onSkip = vi.fn()
    const onDone = vi.fn()

    await act(async () => {
      root.render(<WalkthroughModal isOpen={true} onSkip={onSkip} onDone={onDone} />)
    })

    expect(document.body.textContent).toContain("How ZENWAY works")
    expect(document.body.textContent).toContain("1. Browse")

    const nextBtn = () =>
      Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Next")
      ) as HTMLButtonElement | undefined

    await act(async () => { nextBtn()?.click() })
    expect(document.body.textContent).toContain("2. Request or Offer")

    await act(async () => { nextBtn()?.click() })
    expect(document.body.textContent).toContain("3. Complete")

    await act(async () => { nextBtn()?.click() })
    expect(document.body.textContent).toContain("4. Pay or Receive")

    const doneBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Done")
    ) as HTMLButtonElement | undefined
    expect(doneBtn).toBeDefined()
    await act(async () => { doneBtn?.click() })
    expect(onDone).toHaveBeenCalledTimes(1)

    const skipBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Skip")
    ) as HTMLButtonElement | undefined
    await act(async () => { skipBtn?.click() })
    expect(onSkip).toHaveBeenCalledTimes(1)
  })
})
