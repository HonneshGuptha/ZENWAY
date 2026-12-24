import { describe, expect, it } from "vitest"
import { allowsSpeculativeRouteLoad } from "@/lib/studentRouteModules"

describe("Student route prefetch connection policy", () => {
  it("skips background, data-saving and slow-network speculative loads", () => {
    expect(allowsSpeculativeRouteLoad(undefined, true)).toBe(false)
    expect(allowsSpeculativeRouteLoad({ saveData: true, effectiveType: "4g" })).toBe(false)
    for (const effectiveType of ["slow-2g", "2g", "3g"]) {
      expect(allowsSpeculativeRouteLoad({ effectiveType })).toBe(false)
    }
  })
  it("permits navigation-intent prefetch on visible unconstrained connections", () => {
    expect(allowsSpeculativeRouteLoad()).toBe(true)
    expect(allowsSpeculativeRouteLoad({ saveData: false, effectiveType: "4g" })).toBe(true)
  })
})
