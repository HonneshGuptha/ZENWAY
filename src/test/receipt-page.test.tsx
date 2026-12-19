// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ReceiptPage } from "@/pages/activity/ReceiptPage"

const fixture = vi.hoisted(() => ({
  userId: "viewer",
  queryParams: new URLSearchParams(),
  maybeSingle: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: fixture.userId } }),
}))

vi.mock("@/context/RouterContext", () => ({
  useRouter: () => ({ queryParams: fixture.queryParams, navigate: fixture.navigate }),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: fixture.maybeSingle }) }) }),
  },
}))

describe("Settled receipts", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it.each([
    ["assigned-carrier", "Received Receipt"],
    ["rejected-carrier", "Settled receipt is unavailable for this delivery."],
  ])("checks the assigned carrier for viewer %s", async (viewer, expected) => {
    fixture.userId = viewer
    fixture.queryParams = new URLSearchParams("service=carry&id=carry-1")
    fixture.maybeSingle.mockResolvedValue({
      error: null,
      data: {
        id: "carry-1",
        requester_id: "requester",
        assigned_carrier_id: "assigned-carrier",
        payment_status: "settled",
        reward_amount: 60,
        offers: [{ carrier_id: "rejected-carrier", status: "rejected" }],
      },
    })

    await act(async () => root.render(<ReceiptPage />))

    expect(container.textContent).toContain(expected)
    if (viewer === "rejected-carrier") expect(container.textContent).not.toContain("Received Receipt")
  })

  it.each([
    [80, "₹80"],
    [null, "Settled receipt is unavailable for this ride."],
  ])("uses the stored Ride total (%s)", async (totalPrice, expected) => {
    fixture.userId = "passenger"
    fixture.queryParams = new URLSearchParams("service=ride&id=ride-1")
    fixture.maybeSingle.mockResolvedValue({
      error: null,
      data: {
        id: "ride-1",
        passenger_id: "passenger",
        total_price: totalPrice,
        seats_requested: 2,
        payment_status: "settled",
        ride: { driver_id: "driver", price_per_seat: 100 },
      },
    })

    await act(async () => root.render(<ReceiptPage />))

    expect(container.textContent).toContain(expected)
    expect(container.textContent).not.toContain("₹200")
  })
})
