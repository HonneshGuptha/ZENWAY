// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalkthroughModal } from "@/components/onboarding/WalkthroughModal"
import {
  hasCompletedWalkthrough,
  markWalkthroughCompleted,
} from "@/utils/walkthroughStorage"

describe("First-time verified walkthrough", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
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

  it("isolates walkthrough completion across accounts on shared devices", () => {
    expect(hasCompletedWalkthrough("student-a")).toBe(false)
    expect(hasCompletedWalkthrough("student-b")).toBe(false)

    markWalkthroughCompleted("student-a")
    expect(hasCompletedWalkthrough("student-a")).toBe(true)
    expect(hasCompletedWalkthrough("student-b")).toBe(false)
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
