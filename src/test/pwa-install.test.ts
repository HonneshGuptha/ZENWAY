// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { isIosSafariDevice, isStandaloneMode } from "@/hooks/usePwaInstall"

const ROOT = path.resolve(__dirname, "../..")

describe("PWA Install & Service Worker Safety", () => {
  it("provides a valid standalone web manifest and PNG app icons", () => {
    const manifestPath = path.join(ROOT, "public", "manifest.webmanifest")
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      display: string
      start_url: string
      icons: { src: string; sizes: string; type: string }[]
    }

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
    expect(swSource).toContain('url.origin !== self.location.origin')
    expect(swSource).toContain('request.headers.has("authorization")')
    expect(swSource).toContain('request.mode === "navigate"')
    expect(swSource).toContain('url.pathname.startsWith("/admin")')
    expect(swSource).toContain('url.pathname.startsWith("/auth")')
    expect(swSource).toContain('request.method !== "GET"')
    expect(swSource).toContain('key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME')
    expect(swSource).not.toContain('caches.match("/")')
  })

  it("detects standalone mode and iOS Safari safely in jsdom", () => {
    expect(isStandaloneMode()).toBe(false)
    expect(typeof isIosSafariDevice()).toBe("boolean")
  })
})
