// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  _resetPwaInstallForTests,
  isIosSafariDevice,
  isStandaloneMode,
  usePwaInstall,
} from "@/hooks/usePwaInstall"

const ROOT = path.resolve(__dirname, "../..")

function HookProbe({ onState }: { onState: (s: ReturnType<typeof usePwaInstall>) => void }) {
  const state = usePwaInstall()
  onState(state)
  return null
}

describe("PWA Install & Service Worker Safety", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    _resetPwaInstallForTests()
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

  it("provides a valid standalone web manifest and PNG app icons", () => {
    const manifestPath = path.join(ROOT, "public", "manifest.webmanifest")
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      name: string
      short_name: string
      display: string
      start_url: string
      icons: { src: string; sizes: string; type: string }[]
    }

    expect(manifest.short_name).toBe("ZENWAY")
    expect(manifest.display).toBe("standalone")
    expect(manifest.start_url).toBe("/")
    expect(manifest.icons.some((i) => i.sizes === "192x192" && i.type === "image/png")).toBe(true)
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.type === "image/png")).toBe(true)

    for (const icon of manifest.icons) {
      const file = path.join(ROOT, "public", icon.src.replace(/^\//, ""))
      expect(fs.existsSync(file)).toBe(true)
    }
    expect(fs.existsSync(path.join(ROOT, "public", "apple-touch-icon.png"))).toBe(true)
  })

  it("keeps Supabase/API, auth, Authorization headers, navigation, and /admin routes out of sw.js cache and scopes cleanup", () => {
    const swSource = fs.readFileSync(path.join(ROOT, "public", "sw.js"), "utf8")
    expect(swSource).toContain("url.origin !== self.location.origin")
    expect(swSource).toContain('request.headers.has("authorization")')
    expect(swSource).toContain('request.mode === "navigate"')
    expect(swSource).toContain('url.pathname.startsWith("/admin")')
    expect(swSource).toContain('url.pathname.startsWith("/auth")')
    expect(swSource).toContain('request.method !== "GET"')
    expect(swSource).toContain("key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME")
    expect(swSource).not.toContain('caches.match("/")')
  })

  it("consumes beforeinstallprompt on tap, handles dismissal, and re-enables on a fresh browser event", async () => {
    let latest: ReturnType<typeof usePwaInstall> | undefined
    await act(async () => {
      root.render(<HookProbe onState={(s) => { latest = s }} />)
    })

    expect(latest?.isInstallAvailable).toBe(false)
    expect(latest?.canPromptInstall).toBe(false)

    // 1. Browser fires beforeinstallprompt -> CTA becomes available
    const promptFn1 = vi.fn().mockResolvedValue(undefined)
    const evt1 = new Event("beforeinstallprompt") as Event & {
      prompt: () => Promise<void>
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
    }
    evt1.prompt = promptFn1
    evt1.userChoice = Promise.resolve({ outcome: "dismissed", platform: "web" })

    await act(async () => {
      window.dispatchEvent(evt1)
    })
    expect(latest?.canPromptInstall).toBe(true)
    expect(latest?.isInstallAvailable).toBe(true)

    // 2. Tap triggers prompt once and consumes event; dismissal hides CTA
    let outcome: string | undefined
    await act(async () => {
      outcome = await latest?.triggerInstall()
    })
    expect(promptFn1).toHaveBeenCalledTimes(1)
    expect(outcome).toBe("dismissed")
    expect(latest?.canPromptInstall).toBe(false)
    expect(latest?.isInstallAvailable).toBe(false)

    // 3. Fresh beforeinstallprompt event re-enables CTA and acceptance marks installed
    const promptFn2 = vi.fn().mockResolvedValue(undefined)
    const evt2 = new Event("beforeinstallprompt") as Event & {
      prompt: () => Promise<void>
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
    }
    evt2.prompt = promptFn2
    evt2.userChoice = Promise.resolve({ outcome: "accepted", platform: "web" })

    await act(async () => {
      window.dispatchEvent(evt2)
    })
    expect(latest?.canPromptInstall).toBe(true)

    await act(async () => {
      outcome = await latest?.triggerInstall()
    })
    expect(promptFn2).toHaveBeenCalledTimes(1)
    expect(outcome).toBe("accepted")
    expect(latest?.isInstalled).toBe(true)
    expect(latest?.isInstallAvailable).toBe(false)
  })

  it("places Install ZENWAY only in the public landing navbar and removes it from signed-in dropdown and Help", () => {
    const headerSrc = fs.readFileSync(path.join(ROOT, "src/components/layout/Header.tsx"), "utf8")
    const helpSrc = fs.readFileSync(path.join(ROOT, "src/pages/support/HelpPage.tsx"), "utf8")

    expect(headerSrc).toContain('const showLandingInstallCta = !user && currentPath === "/" && isInstallAvailable')
    expect(headerSrc).toContain("Tap Share → Add to Home Screen")
    // Signed-in dropdown no longer contains Install ZENWAY
    expect(headerSrc.split("/* Logged-Out Top Bar:")[0]).not.toContain("Install ZENWAY")
    expect(helpSrc).not.toContain("Install ZENWAY")
  })

  it("detects standalone mode and iOS Safari safely in jsdom", () => {
    expect(isStandaloneMode()).toBe(false)
    expect(typeof isIosSafariDevice()).toBe("boolean")
  })
})
