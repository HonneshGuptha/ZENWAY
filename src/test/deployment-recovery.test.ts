import { describe, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { isModuleLoadError } from "@/lib/deploymentRecovery"

const source = readFileSync("public/sw.js", "utf8")
function fixture(type: string, cached?: unknown) {
  const events: Record<string, (event: Record<string, unknown>) => void> = {}
  const response = { ok: true, type: "basic", headers: new Headers({ "content-type": type }), clone: () => response }
  const fetch = vi.fn(async () => response)
  const cache = { match: vi.fn(async () => cached), put: vi.fn(async () => undefined) }
  runInNewContext(source, { URL, self: { location: { origin: "https://staging.example.invalid" }, addEventListener: (type: string, handler: typeof events[string]) => { events[type] = handler } }, caches: { open: async () => cache }, fetch })
  const request = { method: "GET", mode: "cors", headers: new Headers(), url: "https://staging.example.invalid/assets/route-old.js" }
  let result: Promise<unknown> | undefined
  events.fetch({ request, respondWith: (promise: Promise<unknown>) => { result = promise } })
  return { response, result, cache, fetch }
}
describe("deployment transition recovery", () => {
  it("never caches SPA HTML returned for an obsolete JavaScript URL", async () => {
    const f = fixture("text/html; charset=utf-8")
    expect(await f.result).toBe(f.response)
    expect(f.cache.put).not.toHaveBeenCalled()
  })
  it("caches a genuine JS module and returns it", async () => {
    const f = fixture("application/javascript")
    expect(await f.result).toBe(f.response)
    expect(f.cache.put).toHaveBeenCalledTimes(1)
  })
  it("serves valid cached asset without a background fetch", async () => {
    const cached = { ok: true, type: "basic", headers: new Headers({ "content-type": "text/javascript" }) }
    const f = fixture("application/javascript", cached)
    expect(await f.result).toBe(cached)
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it("ignores an invalid cached HTML response", async () => {
    const cached = { ok: true, type: "basic", headers: new Headers({ "content-type": "text/html" }) }
    const f = fixture("text/javascript", cached)
    expect(await f.result).toBe(f.response)
    expect(f.cache.put).toHaveBeenCalledTimes(1)
  })
  it("uses reload-specific recovery only for module load failures", () => {
    for (const message of ["Failed to fetch dynamically imported module: /assets/a.js", "Importing a module script failed.", "Unable to preload CSS for /assets/a.css", "Loading chunk abc failed"]) {
      expect(isModuleLoadError(new Error(message))).toBe(true)
    }
    expect(isModuleLoadError(new Error("Unexpected booking state"))).toBe(false)
    expect(isModuleLoadError(null)).toBe(false)
  })
})
