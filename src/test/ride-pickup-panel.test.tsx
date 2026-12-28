// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { RidePickupPanel } from "@/components/location/RidePickupPanel"
import type { RidePickupState } from "@/services/ridePickupService"

const mock = vi.hoisted(() => ({
  get: vi.fn(), publish: vi.fn(), stop: vi.fn(), confirm: vi.fn(), refresh: null as null | (() => Promise<void>),
  sessionStart: vi.fn(), sessionDispose: vi.fn(),
}))
vi.mock("@/services/ridePickupService", () => ({
  getRidePickup: mock.get, publishRidePickup: mock.publish, stopRidePickup: mock.stop, confirmRidePickup: mock.confirm,
}))
vi.mock("@/hooks/useRealtimeInvalidation", () => ({
  useRealtimeInvalidation: (options: {onRefresh: () => Promise<void>}) => { mock.refresh = options.onRefresh },
}))
vi.mock("@/services/rentalLocationSession", () => ({
  createRentalLocationSession: () => ({ start: mock.sessionStart, stop: vi.fn(), dispose: mock.sessionDispose }),
}))
vi.mock("@/services/rentalLocationService", () => ({ captureRentalLocation: vi.fn() }))

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })
it.each(["driver", "passenger"] as const)("shares opt-in for %s and shuts both controls after a peer pickup", async role => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  Object.defineProperty(document, "hidden", {configurable:true,value:false})
  const peer = role === "driver" ? "passenger" : "driver"
  const future = new Date(Date.now()+60_000).toISOString()
  const fix = { latitude:13.02, longitude:77.52, accuracy:12, captured_at:new Date().toISOString(), updated_at:new Date().toISOString(), visible_until:future }
  let state: RidePickupState = {role,can_confirm:true,can_share:true,share_until:future,driver_confirmed_at:null,passenger_confirmed_at:null,peer_location:null}
  mock.get.mockImplementation(async (_id, open) => ({...state,peer_location:open && state.can_share ? fix : null}))
  const el = document.createElement("div"); document.body.append(el)
  const root = createRoot(el)
  const onStarted = vi.fn()
  const click = async (label: string) => {
    const button = Array.from(el.querySelectorAll("button")).find(b => b.textContent === label)
    expect(button,label).toBeTruthy()
    await act(async () => button!.click())
  }
  try {
    await act(async () => root.render(<RidePickupPanel bookingId="test" userId={role} onStarted={onStarted}/>))
    expect(mock.get).toHaveBeenCalledWith("test",false)
    expect(el.textContent).not.toContain("13.02000")
    await click("Start sharing location")
    expect(mock.sessionStart).toHaveBeenCalledTimes(1)
    await click(`View ${peer} location`)
    expect(mock.get).toHaveBeenCalledWith("test",true)
    expect(el.textContent).toContain("13.02000")
    state = {...state,can_share:false,[`${peer}_confirmed_at`]:new Date().toISOString()}
    await act(async () => {await mock.refresh?.()})
    expect(el.textContent).not.toContain("13.02000")
    expect(el.textContent).not.toContain("Start sharing location")
    expect(mock.sessionDispose).toHaveBeenCalled()
    mock.confirm.mockImplementation(async () => {state={...state,[`${role}_confirmed_at`]:new Date().toISOString()}})
    await click("Confirm pickup — we have met")
    expect(mock.confirm).toHaveBeenCalledWith("test")
    expect(el.textContent).toContain("Pickup confirmed by both students")
    expect(onStarted).toHaveBeenCalledTimes(1)
    await act(async () => {await mock.refresh?.()})
    expect(onStarted).toHaveBeenCalledTimes(1)
    expect(el.textContent).not.toContain("Confirm pickup — we have met")
  } finally { act(() => root.unmount()); el.remove() }
})
