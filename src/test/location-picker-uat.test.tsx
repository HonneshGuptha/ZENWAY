// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { LocationPickerModal } from "@/components/location/LocationPickerModal"
import { RTC_CAMPUS_LOCATION } from "@/constants/campus"

vi.mock("@/components/location/CampusMap", () => ({
  CampusMap: ({ selectedLocation }: { selectedLocation: { name: string } | null }) => (
    <div data-selected={selectedLocation?.name ?? ""} />
  ),
}))
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogDescription: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogTitle: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}))

it("defaults to Peenya, explicitly confirms GPS, and ignores stale permission callbacks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  let success: PositionCallback | undefined
  let failure: PositionErrorCallback | undefined
  const getCurrentPosition = vi.fn((onSuccess: PositionCallback, onError: PositionErrorCallback) => {
    success = onSuccess
    failure = onError
  })
  const original = Object.getOwnPropertyDescriptor(navigator, "geolocation")
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const select = vi.fn()
  const close = vi.fn()
  const render = (isOpen: boolean, initialLocationName = "") => {
    act(() => root.render(<LocationPickerModal isOpen={isOpen} onClose={close} onSelect={select} initialLocationName={initialLocationName} />))
  }
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label))!
  const click = (label: string) => act(() => button(label).click())
  const chosen = () => host.querySelector("[data-selected]")?.getAttribute("data-selected")
  const position = { coords: { latitude: 13.02, longitude: 77.51 } } as GeolocationPosition
  try {
    render(true)
    expect(chosen()).toBe(RTC_CAMPUS_LOCATION.name)
    expect(getCurrentPosition).not.toHaveBeenCalled()
    click("Use current location")
    const old = success!
    act(() => failure!({ code: 1 } as GeolocationPositionError))
    expect(host.textContent).toContain("Could not access your location")
    expect(chosen()).toBe(RTC_CAMPUS_LOCATION.name)
    click("Use current location")
    click("Yeshwanthpur Metro Station")
    act(() => success!(position))
    expect(chosen()).toBe("Yeshwanthpur Metro Station")
    click("Use current location")
    act(() => success!(position))
    expect(chosen()).toBe("Pin: 13.0200, 77.5100")
    expect(select).not.toHaveBeenCalled()
    click("Select This Location")
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ lat: 13.02, lng: 77.51 }))
    render(false)
    render(true, "Unknown location")
    act(() => old(position))
    expect(chosen()).toBe("")
    expect(button("Select This Location").disabled).toBe(true)
  } finally {
    act(() => root.unmount())
    host.remove()
    if (original) Object.defineProperty(navigator, "geolocation", original)
    else Reflect.deleteProperty(navigator, "geolocation")
    vi.unstubAllGlobals()
  }
})
