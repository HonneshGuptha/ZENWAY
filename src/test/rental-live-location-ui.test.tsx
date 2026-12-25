// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RentalLiveLocation } from "@/components/location/RentalLiveLocation"

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }))
vi.mock("@/hooks/useRealtimeInvalidation", () => ({ useRealtimeInvalidation: vi.fn() }))
vi.mock("@/components/location/RentalLiveMap", () => ({ RentalLiveMap: () => <div>Map loaded</div> }))

const now = Date.parse("2026-12-24T10:00:00Z")
const booking = {
  id: "test-booking", status: "accepted",
  start_time: new Date(now - 30_000).toISOString(), end_time: new Date(now + 120_000).toISOString(),
}
const fix = { latitude: 13.01234, longitude: 77.01234, accuracy: 15, captured_at: new Date(now).toISOString(),
  updated_at: new Date(now).toISOString(), visible_until: new Date(now + 5_000).toISOString() }

describe("Live location role and visibility UI", () => {
  let root: Root
  let container: HTMLDivElement
  const button = (name: string) => Array.from(container.querySelectorAll("button")).find(b => b.textContent?.includes(name))

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    vi.setSystemTime(now)
    rpc.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("only fetches when owner opens the panel, expires the fix and map without retaining a route", async () => {
    rpc.mockResolvedValue({ data: [fix], error: null })
    await act(async () => root.render(<RentalLiveLocation booking={booking} role="owner" userId="owner" />))
    expect(rpc).not.toHaveBeenCalled()
    expect(button("Start sharing")).toBeUndefined()
    await act(async () => button("View shared location")?.click())
    expect(rpc).toHaveBeenCalledWith("get_rental_location", { p_booking_id: booking.id })
    expect(container.textContent).toContain("13.01234")
    expect(container.textContent).not.toContain("Map loaded")
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(container.textContent).not.toContain("13.01234")
    expect(container.textContent).toContain("No current location shared")
  })

  it("clears visible data when hidden and ignores an in-flight result after user closes", async () => {
    let resolve!: (value: unknown) => void
    rpc.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    await act(async () => root.render(<RentalLiveLocation booking={booking} role="owner" userId="owner" />))
    await act(async () => button("View shared location")?.click())
    await act(async () => button("Close location")?.click())
    await act(async () => resolve({ data: [fix], error: null }))
    expect(container.textContent).not.toContain("13.01234")
    rpc.mockResolvedValue({ data: [fix], error: null })
    await act(async () => button("View shared location")?.click())
    expect(container.textContent).toContain("13.01234")
    vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    expect(container.textContent).not.toContain("13.01234")
  })

  it("does not allocate a location timer for an expired accepted booking", async () => {
    const expired = { ...booking, start_time: new Date(now - 90_000).toISOString(), end_time: new Date(now - 1_000).toISOString() }
    await act(async () => root.render(<RentalLiveLocation booking={expired} role="renter" userId="renter" />))
    expect(container.textContent).toContain("scheduled rental window is over")
    expect(vi.getTimerCount()).toBe(0)
  })

  it("opens and closes controls at exact scheduled boundaries without a per-second timer", async () => {
    const scheduled = { ...booking, start_time: new Date(now + 3_000).toISOString(), end_time: new Date(now + 6_000).toISOString() }
    await act(async () => root.render(<RentalLiveLocation booking={scheduled} role="renter" userId="renter" />))
    expect(button("Start sharing")).toBeUndefined()
    expect(container.textContent).toContain("Available when your rental starts")
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(button("Start sharing")).toBeDefined()
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(button("Start sharing")).toBeUndefined()
    expect(rpc).not.toHaveBeenCalled()
  })

  it("does not auto-start renter GPS and removes controls after either party confirms", async () => {
    await act(async () => root.render(<RentalLiveLocation booking={booking} role="renter" userId="renter" />))
    expect(button("Start sharing location")).toBeDefined()
    expect(button("View shared location")).toBeUndefined()
    expect(rpc).not.toHaveBeenCalled()
    await act(async () => root.render(<RentalLiveLocation booking={{ ...booking, owner_confirmed_at: new Date(now).toISOString() }} role="renter" userId="renter" />))
    expect(container.textContent).toContain("completion was confirmed")
  })
})
