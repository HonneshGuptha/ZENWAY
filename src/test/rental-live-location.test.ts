import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import { createRentalLocationSession } from "@/services/rentalLocationSession"
import { getRentalLocation, isRentalLocationEligible, publishRentalLocation, stopRentalLocation } from "@/services/rentalLocationService"

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }))

const fix = { latitude: 13, longitude: 77, accuracy: 15, captured_at: "2026-12-24T10:00:00Z" }
const booking = {
  id: "booking", status: "accepted", start_time: "2026-12-24T09:00:00Z", end_time: "2026-12-24T11:00:00Z",
}
const now = Date.parse("2026-12-24T10:00:00Z")
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe("Rent live location contract", () => {
  beforeEach(() => { rpc.mockReset(); vi.useFakeTimers(); vi.setSystemTime(now) })
  afterEach(() => vi.useRealTimers())

  it("allows the exact optional map tile host without granting it script or API access", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"))
    const csp: string = config.headers[0].headers.find((h: { key: string }) => h.key === "Content-Security-Policy").value
    expect(csp.split(";").find(s => s.trim().startsWith("img-src"))?.trim().split(" ")).toContain("https://tile.openstreetmap.org")
    expect(csp.split(";").find(s => s.trim().startsWith("script-src"))).not.toContain("openstreetmap.org")
    expect(csp.split(";").find(s => s.trim().startsWith("connect-src"))).not.toContain("openstreetmap.org")
  })

  it("gates sharing on active window and both completion confirmations", () => {
    expect(isRentalLocationEligible(booking)).toBe(true)
    expect(isRentalLocationEligible({ ...booking, status: "active" })).toBe(true)
    for (const status of ["pending", "cancelled", "completed", "rejected"]) {
      expect(isRentalLocationEligible({ ...booking, status })).toBe(false)
    }
    expect(isRentalLocationEligible({ ...booking, owner_confirmed_at: fix.captured_at })).toBe(false)
    expect(isRentalLocationEligible({ ...booking, renter_confirmed_at: fix.captured_at })).toBe(false)
    expect(isRentalLocationEligible(booking, Date.parse(booking.end_time))).toBe(false)
    expect(isRentalLocationEligible(booking, Date.parse(booking.start_time) - 1)).toBe(false)
  })

  it("publishes only the fresh fix, booking id and opaque token; separates start and update", async () => {
    rpc.mockResolvedValue({ data: true, error: null })
    expect(await publishRentalLocation("booking", "token", true, fix)).toBe(true)
    expect(await publishRentalLocation("booking", "token", false, fix)).toBe(true)
    expect(rpc).toHaveBeenNthCalledWith(1, "publish_rental_location", {
      p_booking_id: "booking", p_share_token: "token", p_start: true,
      p_latitude: 13, p_longitude: 77, p_accuracy: 15, p_captured_at: fix.captured_at,
    })
    expect(rpc.mock.calls[1][1].p_start).toBe(false)
    expect(await stopRentalLocation("booking", "token")).toBe(true)
    expect(rpc).toHaveBeenLastCalledWith("stop_rental_location", { p_booking_id: "booking", p_share_token: "token" })
  })

  it("hides expired or invalid coordinates, never treats an error as a location", async () => {
    const current = { ...fix, updated_at: fix.captured_at, visible_until: new Date(now + 90_000).toISOString() }
    rpc.mockResolvedValueOnce({ data: [current], error: null })
    expect(await getRentalLocation("booking")).toEqual(current)
    rpc.mockResolvedValueOnce({ data: [{ ...current, visible_until: new Date(now).toISOString() }], error: null })
    expect(await getRentalLocation("booking")).toBeNull()
    rpc.mockResolvedValueOnce({ data: [], error: null })
    expect(await getRentalLocation("booking")).toBeNull()
    rpc.mockResolvedValueOnce({ data: null, error: { message: "internal detail" } })
    await expect(getRentalLocation("booking")).rejects.toThrow("Location unavailable.")
  })
})

describe("Foreground location session", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup(overrides: Partial<Parameters<typeof createRentalLocationSession>[0]> = {}) {
    const options = {
      capture: vi.fn().mockResolvedValue(fix),
      publish: vi.fn().mockResolvedValue(true),
      revoke: vi.fn().mockResolvedValue(true),
      canShare: vi.fn().mockReturnValue(true),
      createToken: vi.fn().mockReturnValue("token"),
      onState: vi.fn(),
      delayMs: 20_000,
      ...overrides,
    }
    return { options, session: createRentalLocationSession(options) }
  }

  it("does nothing until explicit start; does not duplicate starts or claim success before ack", async () => {
    const ack = deferred<boolean>()
    const { session, options } = setup({ publish: vi.fn().mockReturnValue(ack.promise) })
    expect(options.capture).not.toHaveBeenCalled()
    session.start(); session.start()
    await flush()
    expect(options.capture).toHaveBeenCalledTimes(1)
    expect(options.publish).toHaveBeenCalledExactlyOnceWith("token", true, fix)
    expect(options.onState).not.toHaveBeenCalledWith("sharing", expect.anything())
    ack.resolve(true); await flush()
    expect(options.onState).toHaveBeenLastCalledWith("sharing", expect.anything())
    await session.stop()
  })

  it("serializes stop after an in-flight start, prevents late resurrection", async () => {
    const ack = deferred<boolean>()
    const { session, options } = setup({ publish: vi.fn().mockReturnValue(ack.promise) })
    session.start(); await flush()
    const done = session.stop()
    expect(options.revoke).not.toHaveBeenCalled()
    session.start()
    ack.resolve(true); await done
    expect(options.revoke).toHaveBeenCalledExactlyOnceWith("token")
    expect(options.onState).not.toHaveBeenCalledWith("sharing", expect.anything())
    await vi.advanceTimersByTimeAsync(40_000)
    expect(options.publish).toHaveBeenCalledTimes(1)
  })

  it("does not publish a location captured after Stop or unmount", async () => {
    const capture = deferred<typeof fix>()
    const { session, options } = setup({ capture: vi.fn().mockReturnValue(capture.promise) })
    session.start()
    await session.stop()
    capture.resolve(fix); await flush()
    expect(options.publish).not.toHaveBeenCalled()
    session.dispose()
  })

  it("updates with the same token without calling Start again; stops if eligibility ends", async () => {
    const canShare = vi.fn().mockReturnValue(true)
    const { session, options } = setup({ canShare })
    session.start(); await flush()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(options.publish).toHaveBeenNthCalledWith(2, "token", false, fix)
    canShare.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(options.publish).toHaveBeenCalledTimes(2)
    expect(options.revoke).toHaveBeenCalledExactlyOnceWith("token")
  })

  it("fails closed on permission denial, rejection or network failure", async () => {
    for (const overrides of [
      { capture: vi.fn().mockRejectedValue(new Error("Permission denied")) },
      { publish: vi.fn().mockResolvedValue(false) },
      { publish: vi.fn().mockRejectedValue(new Error("Unavailable")) },
    ]) {
      const { session, options } = setup(overrides)
      session.start(); await flush()
      expect(options.onState).toHaveBeenLastCalledWith("error", expect.anything())
      await vi.advanceTimersByTimeAsync(40_000)
      expect(options.capture).toHaveBeenCalledTimes(1)
    }
  })

  it("reports failed stop honestly and never sends another update", async () => {
    const { session, options } = setup({ revoke: vi.fn().mockRejectedValue(new Error("offline")) })
    session.start(); await flush()
    await session.stop()
    expect(options.onState).toHaveBeenLastCalledWith("error", expect.stringContaining("acknowledgement unavailable"))
    await vi.advanceTimersByTimeAsync(100_000)
    expect(options.publish).toHaveBeenCalledTimes(1)
  })
})
