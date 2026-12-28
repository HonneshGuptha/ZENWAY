// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ActivityPage } from "@/pages/activity/ActivityPage"

const db = vi.hoisted(() => ({ from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() }))
const toastMock = vi.hoisted(() => ({ error: vi.fn() }))

vi.mock("@/lib/supabase", () => ({ supabase: db }))
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isVerified: true }),
}))
vi.mock("@/context/RouterContext", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}))
vi.mock("@/hooks/useRealtimeInvalidation", () => ({
  useRealtimeInvalidation: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: toastMock }))

type QuerySpec =
  | "rentCustomer"
  | "myVehicles"
  | "rentOwner"
  | "ridePassenger"
  | "ridesDriver"
  | "driverBookings"
  | "carryCustomer"
  | "carryCarrier"

function mockSupabaseForFailure(failingQuery: QuerySpec) {
  db.from.mockImplementation((table: string) => ({
    select: (cols: string) => {
      if (table === "rental_requests") {
        return {
          eq: async () =>
            failingQuery === "rentCustomer"
              ? { data: null, error: new Error("rentCustomer failed") }
              : { data: [], error: null },
          in: async () =>
            failingQuery === "rentOwner"
              ? { data: null, error: new Error("rentOwner failed") }
              : { data: [], error: null },
        }
      }
      if (table === "vehicles") {
        return {
          eq: async () =>
            failingQuery === "myVehicles"
              ? { data: null, error: new Error("myVehicles failed") }
              : { data: failingQuery === "rentOwner" ? [{ id: "veh-1" }] : [], error: null },
        }
      }
      if (table === "ride_requests") {
        return {
          eq: async () =>
            failingQuery === "ridePassenger"
              ? { data: null, error: new Error("ridePassenger failed") }
              : { data: [], error: null },
          in: async () =>
            failingQuery === "driverBookings"
              ? { data: null, error: new Error("driverBookings failed") }
              : { data: [], error: null },
        }
      }
      if (table === "rides") {
        return {
          eq: async () =>
            failingQuery === "ridesDriver"
              ? { data: null, error: new Error("ridesDriver failed") }
              : {
                  data:
                    failingQuery === "driverBookings"
                      ? [{ id: "ride-1", origin_name: "A", destination_name: "B", price_per_seat: 20 }]
                      : [],
                  error: null,
                },
        }
      }
      if (table === "carry_requests") {
        return {
          eq: async () =>
            failingQuery === "carryCustomer"
              ? { data: null, error: new Error("carryCustomer failed") }
              : { data: [], error: null },
        }
      }
      if (table === "carry_offers" && cols.includes("carry_offers_request_id_fkey")) {
        return {
          eq: async () =>
            failingQuery === "carryCarrier"
              ? { data: null, error: new Error("carryCarrier failed") }
              : { data: [], error: null },
        }
      }
      return { eq: async () => ({ data: [], error: null }) }
    },
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("ActivityPage parallel query error handling", () => {
  it.each<QuerySpec>([
    "rentCustomer",
    "myVehicles",
    "rentOwner",
    "ridePassenger",
    "ridesDriver",
    "driverBookings",
    "carryCustomer",
    "carryCarrier",
  ])("surfaces error when %s query fails", async (failingQuery) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    mockSupabaseForFailure(failingQuery)

    const container = document.createElement("div")
    const root = createRoot(container)
    await act(async () => {
      root.render(<ActivityPage />)
    })

    expect(container.textContent).toContain(`${failingQuery} failed`)
    expect(toastMock.error).toHaveBeenCalledWith(`${failingQuery} failed`)

    await act(async () => {
      root.unmount()
    })
  })
})
