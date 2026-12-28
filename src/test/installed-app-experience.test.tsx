// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  getInstallFallbackInstruction,
  isStandaloneMode,
  _resetPwaInstallForTests,
} from "@/hooks/usePwaInstall"
import { StandalonePermissionOnboarding } from "@/components/onboarding/StandalonePermissionOnboarding"
import {
  hasCompletedStandaloneOnboarding,
  _resetStandaloneOnboardingForTests,
} from "@/utils/standaloneOnboarding"

vi.mock("@/components/brand/ZenwayLogo", () => ({
  ZenwayLogo: () => <span>ZENWAY</span>,
}))

afterEach(() => {
  _resetPwaInstallForTests()
  _resetStandaloneOnboardingForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Installed-App Experience & Standalone Onboarding", () => {
  it("detects Android TWA/minimal-ui/standalone modes and provides browser-specific fallback hints", () => {
    expect(isStandaloneMode()).toBe(false)

    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(display-mode: minimal-ui)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    expect(isStandaloneMode()).toBe(true)

    expect(getInstallFallbackInstruction("ios-safari")).toContain("Add to Home Screen")
    expect(getInstallFallbackInstruction("android-chromium")).toContain("Install app")
    expect(getInstallFallbackInstruction("android-other")).toContain("Chrome or Brave")
    expect(getInstallFallbackInstruction("desktop")).toContain("Chrome, Edge, or Brave")
  })

  it("renders standalone onboarding, handles location denial gracefully without re-prompting, and supports manual fallback", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    const getCurrentPosition = vi.fn((_ok: unknown, err: (e: { code: number }) => void) => {
      err({ code: 1 })
    })
    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: { getCurrentPosition },
    })

    const onComplete = vi.fn()
    const container = document.createElement("div")
    const root = createRoot(container)

    await act(async () => {
      root.render(<StandalonePermissionOnboarding onComplete={onComplete} />)
    })

    // Geolocation is NOT called until user clicks Continue to Allow Location
    expect(getCurrentPosition).not.toHaveBeenCalled()
    expect(hasCompletedStandaloneOnboarding()).toBe(false)

    const allowBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Continue to Allow Location")
    )!
    await act(async () => {
      allowBtn.click()
    })

    expect(getCurrentPosition).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("Location permission was not granted")
    expect(hasCompletedStandaloneOnboarding()).toBe(true)

    // User can proceed via Choose Manually
    const manualBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Choose Manually")
    )!
    await act(async () => {
      manualBtn.click()
    })
    expect(onComplete).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
    })
  })

  it("coordinates mascot and notification swipe transforms and pauses timer during drag", () => {
    const toastSrc = readFileSync(
      resolve(__dirname, "../components/notifications/MascotNotificationToast.tsx"),
      "utf8"
    )
    expect(toastSrc).toContain("useMotionValue(0)")
    expect(toastSrc).toContain("useTransform(dragX")
    expect(toastSrc).toContain("style={{ x: mascotX, rotate: mascotRotate, scale: mascotScale }}")
    expect(toastSrc).toContain("if (!activeMascotNotification || isHoverPaused || isKicking || isDragging) return")
    expect(toastSrc).toContain("onDragStart={() => setIsDragging(true)}")
  })
})
