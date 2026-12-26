// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import { isOperationalService, serviceStage, serviceWorkspaceUrl, notificationWorkspaceUrl } from "@/utils/serviceWorkspace"
import { ServiceWorkspaceHeader, ServiceWorkspaceLink } from "@/components/exchange/ServiceWorkspace"

describe("service workspace lifecycle", () => {
  it.each(["completed", "delivered"])("keeps %s paid services operational through receipt confirmation", status => {
    for (const paymentStatus of [null, "pending", "reported_paid", "disputed"]) {
      const record = { status, paymentStatus, amount: 100 }
      expect(isOperationalService(record)).toBe(true)
      expect(serviceStage(record)).toBe("payment")
    }
    expect(isOperationalService({status, paymentStatus: "settled", amount: 100})).toBe(false)
    expect(isOperationalService({status, paymentStatus: null, amount: 0})).toBe(false)
    expect(isOperationalService({status, paymentStatus: null, amount: null})).toBe(true)
  })
  it("keeps accepted/active requests operational, closes rejected or cancelled, and never closes a dispute", () => {
    for (const status of ["pending", "open", "accepted", "active", "in_transit"]) expect(isOperationalService({status})).toBe(true)
    for (const status of ["rejected", "cancelled"]) {
      expect(isOperationalService({status})).toBe(false)
      expect(isOperationalService({status, paymentStatus: "disputed"})).toBe(true)
    }
  })
  it("deep links the real participant booking for all generic payment events", () => {
    const id = "19eae6ca-c53a-4f84-832b-f7515ad549e3"
    expect(notificationWorkspaceUrl("payment_reported", {rental_request_id:id})).toBe(serviceWorkspaceUrl("rent",id))
    expect(notificationWorkspaceUrl("payment_reported", {ride_request_id:id})).toBe(serviceWorkspaceUrl("ride",id))
    expect(notificationWorkspaceUrl("payment_settled", {carry_request_id:id})).toBe(serviceWorkspaceUrl("carry",id))
    expect(notificationWorkspaceUrl("rental_request_accepted", {rental_request_id:id})).toBe(serviceWorkspaceUrl("rent",id))
    expect(notificationWorkspaceUrl("ride_request_accepted", {request_id:"invalid"})).toBe("/ride?view=manage")
  })
  it.each(["rent","ride","carry"] as const)("renders %s payment stage inside the same workspace, then exposes history only after settlement", service => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    const host = document.createElement("div")
    const root = createRoot(host)
    const onBack = vi.fn(), onHistory = vi.fn(), onOpen = vi.fn()
    const status = service === "carry" ? "delivered" : "completed"
    const render = (paymentStatus: string) => act(() => root.render(<ServiceWorkspaceHeader service={service} record={{status, paymentStatus, amount:100}} title="QA Booking" role="Participant" onBack={onBack} onHistory={onHistory} />))
    try {
      render("pending")
      expect(host.textContent).toContain("Settlement pending")
      expect(host.textContent).not.toContain("View Activity history")
      expect(host.querySelector('[aria-current="step"]')?.textContent).toBe("Payment")
      act(() => host.querySelector("button")!.click())
      expect(onBack).toHaveBeenCalledOnce()
      expect(onHistory).not.toHaveBeenCalled()
      render("reported_paid")
      expect(host.textContent).toContain("QA Booking")
      expect(host.textContent).toContain("Settlement pending")
      render("settled")
      expect(host.querySelector('[aria-current="step"]')?.textContent).toBe("Closed")
      expect(host.textContent).toContain("View Activity history")
      act(() => host.querySelector("button")!.click())
      expect(onHistory).toHaveBeenCalledOnce()
      act(() => root.render(<ServiceWorkspaceLink title="Unpaid" record={{status, paymentStatus:"pending", amount:100}} onOpen={onOpen} />))
      act(() => host.querySelector("button")!.click())
      expect(onOpen).toHaveBeenCalledOnce()
    } finally {
      act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  })
})

it("keeps a verified ride pickup in service until its own booking completes", () => {
  expect(serviceStage({status:"accepted",started:false,amount:50})).toBe("confirmed")
  expect(serviceStage({status:"accepted",started:true,amount:50})).toBe("in_service")
  expect(serviceStage({status:"completed",started:true,amount:50,paymentStatus:"pending"})).toBe("payment")
  expect(serviceStage({status:"completed",started:true,amount:50,paymentStatus:"settled"})).toBe("closed")
})
