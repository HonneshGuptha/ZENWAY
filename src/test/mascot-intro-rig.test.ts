// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { INTRO_DURATION_MS, renderIntroFrame } from "@/components/ui/mascotIntroRig"

describe("Approved articulated mascot intro", () => {
  it("generates valid, finite, local SVG geometry throughout a 60 fps timeline", () => {
    const parser = new DOMParser()
    for (let frame = 0; frame <= INTRO_DURATION_MS / 1000 * 60; frame++) {
      const art = renderIntroFrame(frame / 60)
      expect(art).not.toMatch(/NaN|Infinity|undefined|<script|foreignObject|\b(?:href|onload|onclick)=/i)
      const svg = parser.parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${art}</svg>`, "image/svg+xml")
      expect(svg.querySelector("parsererror")).toBeNull()
    }
  }, 15_000)
  it("moves the same articulated vehicle and mascot through each stage, with no image assets", () => {
    const before = renderIntroFrame(1.65)
    const during = renderIntroFrame(2.45)
    const after = renderIntroFrame(3.7)
    expect(before).not.toBe(during)
    expect(during).not.toBe(after)
    for (const frame of [before, during, after]) {
      expect(frame).toContain("#EA2E00")
      expect(frame).toContain("#FFFFFF")
      expect(frame).not.toContain("<image")
    }
    expect(renderIntroFrame(NaN)).toBe(renderIntroFrame(0))
  })
})
