import { describe, it, expect, vi, beforeEach } from "vitest"
import phaseB3Sql from "../../supabase/migrations/20261201000001_phase_b3_rent_carry_mutual_completion_and_payment_flow.sql?raw"
import {
  confirmRentalCompletion,
  confirmRentalPaymentReceived,
  evaluateRentalBookingState,
  reportRentalPaymentSent,
} from "../services/rentalCompletionService"

const { mockRpc } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: mockRpc,
  },
}))

describe("ZENWAY Phase B3 — RENT Mutual Completion & Payment Flow", () => {
  beforeEach(() => {
    mockRpc.mockReset()
  })

  describe("1. Two-Step Mutual Completion in Either Order", () => {
    it("renter confirms first: renter waits, owner sees confirm return", () => {
      const renterView = evaluateRentalBookingState({
        status: "accepted",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "renter",
      })
      expect(renterView.stage).toBe("active_awaiting_peer")
      expect(renterView.isFullyCompleted).toBe(false)
      expect(renterView.canConfirmCompletion).toBe(false)
      expect(renterView.isAwaitingPeerConfirmation).toBe(true)
      expect(renterView.canOpenUPI).toBe(false)
      expect(renterView.canReportPayment).toBe(false)

      const ownerView = evaluateRentalBookingState({
        status: "accepted",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "owner",
      })
      expect(ownerView.stage).toBe("active_awaiting_self")
      expect(ownerView.isFullyCompleted).toBe(false)
      expect(ownerView.canConfirmCompletion).toBe(true)
      expect(ownerView.canConfirmPaymentReceipt).toBe(false)
    })

    it("owner confirms first on active rental: owner waits, renter sees confirm completion", () => {
      const ownerView = evaluateRentalBookingState({
        status: "active",
        renterConfirmedAt: null,
        ownerConfirmedAt: "2026-12-01T10:00:00Z",
        paymentStatus: "pending",
        totalPrice: 200,
        userRole: "owner",
      })
      expect(ownerView.stage).toBe("active_awaiting_peer")
      expect(ownerView.statusBadgeText).toBe("Active")
      expect(ownerView.isFullyCompleted).toBe(false)
      expect(ownerView.canConfirmCompletion).toBe(false)
      expect(ownerView.isAwaitingPeerConfirmation).toBe(true)

      const renterView = evaluateRentalBookingState({
        status: "active",
        renterConfirmedAt: null,
        ownerConfirmedAt: "2026-12-01T10:00:00Z",
        paymentStatus: "pending",
        totalPrice: 200,
        userRole: "renter",
      })
      expect(renterView.stage).toBe("active_awaiting_self")
      expect(renterView.canConfirmCompletion).toBe(true)
      expect(renterView.canOpenUPI).toBe(false)
    })
  })

  describe("2. Separated Completion and Payment Lifecycle", () => {
    it("paid rental stays payment_status=pending after mutual completion; UPI opens only then", () => {
      const renterCompleted = evaluateRentalBookingState({
        status: "completed",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: "2026-12-01T10:05:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "renter",
      })
      expect(renterCompleted.isFullyCompleted).toBe(true)
      expect(renterCompleted.canOpenUPI).toBe(true)
      expect(renterCompleted.canReportPayment).toBe(true)
      expect(renterCompleted.isAwaitingReceipt).toBe(false)

      const ownerCompleted = evaluateRentalBookingState({
        status: "completed",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: "2026-12-01T10:05:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "owner",
      })
      expect(ownerCompleted.isFullyCompleted).toBe(true)
      expect(ownerCompleted.canConfirmPaymentReceipt).toBe(false)
      expect(ownerCompleted.helperText).toContain("Awaiting renter payment")
    })

    it("keeps historical completed-but-unsettled bookings usable even with null confirmation timestamps", () => {
      const legacyCompletedRenter = evaluateRentalBookingState({
        status: "completed",
        renterConfirmedAt: null,
        ownerConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "renter",
      })
      expect(legacyCompletedRenter.isFullyCompleted).toBe(true)
      expect(legacyCompletedRenter.canOpenUPI).toBe(true)
      expect(legacyCompletedRenter.canReportPayment).toBe(true)
    })

    it("after renter reports payment: hides Pay via UPI and enables owner Confirm Payment Received", () => {
      const renterView = evaluateRentalBookingState({
        status: "completed",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: "2026-12-01T10:05:00Z",
        paymentStatus: "reported_paid",
        totalPrice: 150,
        userRole: "renter",
      })
      expect(renterView.canOpenUPI).toBe(false)
      expect(renterView.canReportPayment).toBe(false)
      expect(renterView.isAwaitingReceipt).toBe(true)

      const ownerView = evaluateRentalBookingState({
        status: "completed",
        renterConfirmedAt: "2026-12-01T10:00:00Z",
        ownerConfirmedAt: "2026-12-01T10:05:00Z",
        paymentStatus: "reported_paid",
        totalPrice: 150,
        userRole: "owner",
      })
      expect(ownerView.canConfirmPaymentReceipt).toBe(true)
      expect(ownerView.isAwaitingReceipt).toBe(false)
    })

    it("handles settled and free rentals cleanly with no payment actions", () => {
      const settledOwner = evaluateRentalBookingState({
        status: "completed",
        paymentStatus: "settled",
        totalPrice: 150,
        userRole: "owner",
      })
      expect(settledOwner.canConfirmPaymentReceipt).toBe(false)
      expect(settledOwner.helperText).toContain("settled")

      const freeRenter = evaluateRentalBookingState({
        status: "completed",
        paymentStatus: "settled",
        totalPrice: 0,
        userRole: "renter",
      })
      expect(freeRenter.isPaidRental).toBe(false)
      expect(freeRenter.canOpenUPI).toBe(false)
    })
  })

  describe("3. RPC Invocations & SQL Invariants", () => {
    it("invokes confirm_mutual_completion, report_payment_sent, and confirm_payment_received for rent", async () => {
      mockRpc.mockResolvedValueOnce({
        data: { success: true, fully_completed: false, service: "rent", request_id: "r-1" },
        error: null,
      })
      const compRes = await confirmRentalCompletion("r-1")
      expect(compRes.fully_completed).toBe(false)
      expect(mockRpc).toHaveBeenCalledWith("confirm_mutual_completion", {
        p_service: "rent",
        p_request_id: "r-1",
      })

      mockRpc.mockResolvedValueOnce({ data: true, error: null })
      await reportRentalPaymentSent("r-1", "UTR-RENT-123")
      expect(mockRpc).toHaveBeenCalledWith("report_payment_sent", {
        p_service: "rent",
        p_request_id: "r-1",
        p_utr_reference: "UTR-RENT-123",
      })

      mockRpc.mockResolvedValueOnce({ data: true, error: null })
      await confirmRentalPaymentReceived("r-1")
      expect(mockRpc).toHaveBeenCalledWith("confirm_payment_received", {
        p_request_id: "r-1",
        p_service: "rent",
      })
    })

    it("verifies Phase B3 migration security, locking, and separated payment rules", () => {
      expect(phaseB3Sql).toContain("SET search_path = public, pg_temp")
      expect(phaseB3Sql).toContain("zenway.in_mutual_completion_rpc")
      expect(phaseB3Sql).toContain("FOR UPDATE")
      expect(phaseB3Sql).toContain("WHEN COALESCE(v_rent_rec.total_price, 0) <= 0 THEN 'settled'")
      expect(phaseB3Sql).toContain("WHEN COALESCE(v_carry_rec.reward_amount, 0) <= 0 THEN 'settled'")
      expect(phaseB3Sql).toContain("ELSIF p_service = 'rent' THEN")
      expect(phaseB3Sql).toContain("ELSIF p_service = 'carry' THEN")
    })
  })
})
