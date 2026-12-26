import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  confirmCarryDelivery,
  confirmCarryPickup,
  confirmCarryPaymentReceived,
  evaluateCarryDeliveryState,
  markCarryInTransit,
  reportCarryPaymentSent,
} from "../services/carryDeliveryService"

const { mockRpc, mockUpdateEq, mockUpdate, mockFrom } = vi.hoisted(() => {
  const mockUpdateEq = vi.fn()
  const mockUpdate = vi.fn(() => ({ eq: mockUpdateEq }))
  const mockFrom = vi.fn(() => ({ update: mockUpdate }))
  const mockRpc = vi.fn()
  return { mockRpc, mockUpdateEq, mockUpdate, mockFrom }
})

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: mockRpc,
    from: mockFrom,
  },
}))

describe("ZENWAY Carry Pickup, Mutual Delivery & Separated Payment Workflow", () => {
  beforeEach(() => {
    mockRpc.mockReset()
    mockUpdateEq.mockReset()
    mockUpdate.mockClear()
    mockFrom.mockClear()
  })

  describe("1. Role-Based In-Transit Pickup Gating", () => {
    it("requires sender handover before the assigned carrier can start delivery", () => {
      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "accepted",
        offerStatus: "accepted",
        userRole: "carrier",
      })
      expect(carrierView.canMarkInTransit).toBe(false)
      expect(evaluateCarryDeliveryState({ requestStatus: "accepted", offerStatus: "accepted", userRole: "carrier", pickupHandedOverAt: "2026-12-25T10:00:00Z" }).canMarkInTransit).toBe(true)
      expect(carrierView.canConfirmDelivery).toBe(false)
      expect(carrierView.displayStatus).toBe("accepted")

      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "accepted",
        userRole: "requester",
      })
      expect(requesterView.canMarkInTransit).toBe(false)
      expect(requesterView.canConfirmDelivery).toBe(false)
      expect(requesterView.displayStatus).toBe("accepted")
    })

    it("blocks Mark In-Transit for non-accepted offers on carrier view", () => {
      for (const offerStatus of ["pending", "rejected", "cancelled"] as const) {
        const view = evaluateCarryDeliveryState({
          requestStatus: "open",
          offerStatus,
          userRole: "carrier",
        })
        expect(view.canMarkInTransit).toBe(false)
        expect(view.canConfirmDelivery).toBe(false)
        expect(view.displayStatus).toBe(offerStatus)
      }
    })
  })

  describe("2. Mutual Confirmation Waiting States in Either Order", () => {
    it("allows both participants to confirm delivery once in_transit with no premature payment actions", () => {
      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        requesterConfirmedAt: null,
        carrierConfirmedAt: null,
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "requester",
      })
      expect(requesterView.displayStatus).toBe("in_transit")
      expect(requesterView.canConfirmDelivery).toBe(true)
      expect(requesterView.canOpenUPI).toBe(false)

      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        offerStatus: "accepted",
        requesterConfirmedAt: null,
        carrierConfirmedAt: null,
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(carrierView.displayStatus).toBe("in_transit")
      expect(carrierView.canConfirmDelivery).toBe(true)
      expect(carrierView.canConfirmPaymentReceipt).toBe(false)
    })

    it("shows waiting state to requester after requester confirms first, while carrier can confirm", () => {
      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        requesterConfirmedAt: "2026-12-01T08:00:00Z",
        carrierConfirmedAt: null,
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "requester",
      })
      expect(requesterView.stage).toBe("in_transit_awaiting_peer")
      expect(requesterView.canConfirmDelivery).toBe(false)
      expect(requesterView.isAwaitingPeerConfirmation).toBe(true)
      expect(requesterView.canOpenUPI).toBe(false)

      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        offerStatus: "accepted",
        requesterConfirmedAt: "2026-12-01T08:00:00Z",
        carrierConfirmedAt: null,
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(carrierView.stage).toBe("in_transit_awaiting_self")
      expect(carrierView.canConfirmDelivery).toBe(true)
      expect(carrierView.isAwaitingPeerConfirmation).toBe(false)
    })

    it("shows waiting state to carrier after carrier confirms first, while requester can confirm", () => {
      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        offerStatus: "accepted",
        requesterConfirmedAt: null,
        carrierConfirmedAt: "2026-12-01T08:00:00Z",
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(carrierView.stage).toBe("in_transit_awaiting_peer")
      expect(carrierView.canConfirmDelivery).toBe(false)
      expect(carrierView.isAwaitingPeerConfirmation).toBe(true)

      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "in_transit",
        requesterConfirmedAt: null,
        carrierConfirmedAt: "2026-12-01T08:00:00Z",
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "requester",
      })
      expect(requesterView.stage).toBe("in_transit_awaiting_self")
      expect(requesterView.canConfirmDelivery).toBe(true)
      expect(requesterView.canOpenUPI).toBe(false)
    })
  })

  describe("3. Post-Delivery Payment Separation Lifecycle", () => {
    it("delivered paid parcel opens Pay via UPI for requester while paymentStatus is pending", () => {
      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        requesterConfirmedAt: "2026-12-01T08:00:00Z",
        carrierConfirmedAt: "2026-12-01T08:05:00Z",
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "requester",
      })
      expect(requesterView.isDelivered).toBe(true)
      expect(requesterView.canOpenUPI).toBe(true)
      expect(requesterView.canReportPayment).toBe(true)
      expect(requesterView.isAwaitingReceipt).toBe(false)

      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        offerStatus: "accepted",
        requesterConfirmedAt: "2026-12-01T08:00:00Z",
        carrierConfirmedAt: "2026-12-01T08:05:00Z",
        paymentStatus: "pending",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(carrierView.isDelivered).toBe(true)
      expect(carrierView.canConfirmPaymentReceipt).toBe(false)
    })

    it("after requester reports payment: replaces UPI action with awaiting-receipt and unlocks carrier Confirm Payment Received", () => {
      const requesterView = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        paymentStatus: "reported_paid",
        rewardAmount: 65,
        userRole: "requester",
      })
      expect(requesterView.canOpenUPI).toBe(false)
      expect(requesterView.isAwaitingReceipt).toBe(true)

      const carrierView = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        offerStatus: "accepted",
        paymentStatus: "reported_paid",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(carrierView.canConfirmPaymentReceipt).toBe(true)
    })

    it("free and settled deliveries expose zero payment actions", () => {
      const freeRequester = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        paymentStatus: "settled",
        rewardAmount: 0,
        userRole: "requester",
      })
      expect(freeRequester.isPaidDelivery).toBe(false)
      expect(freeRequester.canOpenUPI).toBe(false)

      const settledCarrier = evaluateCarryDeliveryState({
        requestStatus: "delivered",
        offerStatus: "accepted",
        paymentStatus: "settled",
        rewardAmount: 65,
        userRole: "carrier",
      })
      expect(settledCarrier.canConfirmPaymentReceipt).toBe(false)
    })
  })

  describe("4. Supabase Calls", () => {
    it("markCarryInTransit, confirmCarryDelivery, reportCarryPaymentSent, and confirmCarryPaymentReceived invoke expected RPCs", async () => {
      mockRpc.mockResolvedValueOnce({ data: false, error: null })
      expect(await confirmCarryPickup("carry-req-1")).toBe(false)
      mockRpc.mockResolvedValueOnce({ data: true, error: null })
      await markCarryInTransit("carry-req-1")
      expect(mockRpc).toHaveBeenCalledWith("confirm_carry_pickup", { p_request_id: "carry-req-1" })
      expect(mockFrom).not.toHaveBeenCalled()

      mockRpc.mockResolvedValueOnce({
        data: { success: true, fully_completed: false, service: "carry", request_id: "carry-req-1" },
        error: null,
      })
      const result = await confirmCarryDelivery("carry-req-1")
      expect(mockRpc).toHaveBeenCalledWith("confirm_mutual_completion", {
        p_service: "carry",
        p_request_id: "carry-req-1",
      })
      expect(result.fully_completed).toBe(false)

      mockRpc.mockResolvedValueOnce({ data: true, error: null })
      await reportCarryPaymentSent("carry-req-1", "UTR-CARRY-999")
      expect(mockRpc).toHaveBeenCalledWith("report_payment_sent", {
        p_service: "carry",
        p_request_id: "carry-req-1",
        p_utr_reference: "UTR-CARRY-999",
      })

      mockRpc.mockResolvedValueOnce({ data: true, error: null })
      await confirmCarryPaymentReceived("carry-req-1")
      expect(mockRpc).toHaveBeenCalledWith("confirm_payment_received", {
        p_request_id: "carry-req-1",
        p_service: "carry",
      })
    })
  })
})
