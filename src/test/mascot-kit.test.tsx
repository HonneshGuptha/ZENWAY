// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { readFileSync } from "node:fs"
import { expect, it, vi } from "vitest"
import { ZenwayMascot, type MascotPose } from "@/components/ui/ZenwayMascot"
import { PublicZenwayMascot } from "@/components/ui/PublicZenwayMascot"
import { MascotKickVector } from "@/components/notifications/MascotKickVector"

it("uses all approved service and status pose assets without sample notification text", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  const root = createRoot(container)
  const poses: MascotPose[] = ["stand","intro","helmet-on","mount","loader","home","rent","ride","carry","activity","walkthrough","payment","notfound","error","notify","kick"]
  try {
    act(() => root.render(<>{poses.map(p => <ZenwayMascot key={p} pose={p} />)}<MascotKickVector pose="kick" /></>))
    const images = [...container.querySelectorAll("img")]
    expect(images).toHaveLength(17)
    for (const img of images) {
      const src = img.getAttribute("src")!
      const svg = readFileSync(`public${src}`, "utf8")
      expect(svg).toContain("viewBox")
      expect(svg).not.toMatch(/<script|Ride request accepted|View details/)
      expect(img.alt).toBe("")
    }
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})


it("keeps original vector mascot available for the public identity without replacing authenticated poses", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  const root = createRoot(container)
  try {
    act(() => root.render(<><PublicZenwayMascot pose="riding" /><ZenwayMascot pose="loader" /></>))
    expect(container.querySelector('svg[aria-label="ZENWAY Mascot Riding Bike"]')).not.toBeNull()
    expect(container.querySelector('img[src="/assets/mascot/zen-loader.svg"]')).not.toBeNull()
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
