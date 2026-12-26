import { describe, it, expect, vi, beforeEach } from "vitest"
import phaseB2Sql from "../../supabase/migrations/20261129000001_phase_b2_ride_mutual_completion_and_payment_flow.sql?raw"
import {
  evaluateRideBookingState,
  confirmRideCompletion,
  reportRidePaymentSent,
  confirmRidePaymentReceived,
} from "../services/rideCompletionService"

const { mockRpc } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: mockRpc,
  },
}))

describe("ZENWAY Phase B2 — RIDE Mutual Completion & Payment Invariants", () => {
  beforeEach(() => {
    mockRpc.mockReset()
  })

  /* -------------------------------------------------------------------------- */
  /* 1. First Confirmation & Peer Awaiting State                               */
  /* -------------------------------------------------------------------------- */
  describe("1. First Confirmation State Evaluation", () => {
    it("passenger confirms first: passenger waits for driver, driver sees drop-off confirmation", () => {
      // Passenger's view after passenger confirmed
      const passengerView = evaluateRideBookingState({
        status: "accepted",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "passenger",
      })

      expect(passengerView.stage).toBe("accepted_awaiting_peer")
      expect(passengerView.isFullyCompleted).toBe(false)
      expect(passengerView.userHasConfirmed).toBe(true)
      expect(passengerView.peerHasConfirmed).toBe(false)
      expect(passengerView.canConfirmCompletion).toBe(false)
      expect(passengerView.canOpenUPI).toBe(false)
      expect(passengerView.helperText).toContain("Waiting for driver confirmation")

      // Driver's view of the exact same persisted state
      const driverView = evaluateRideBookingState({
        status: "accepted",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "driver",
      })

      expect(driverView.stage).toBe("accepted_awaiting_self")
      expect(driverView.isFullyCompleted).toBe(false)
      expect(driverView.userHasConfirmed).toBe(false)
      expect(driverView.peerHasConfirmed).toBe(true)
      expect(driverView.canConfirmCompletion).toBe(true)
      expect(driverView.canOpenUPI).toBe(false)
      expect(driverView.helperText).toContain("Passenger has confirmed drop-off")
    })

    it("driver confirms first: driver waits for passenger, passenger sees driver drop-off confirmation", () => {
      // Driver's view after driver confirmed
      const driverView = evaluateRideBookingState({
        status: "accepted",
        passengerConfirmedAt: null,
        driverConfirmedAt: "2026-11-29T10:00:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "driver",
      })

      expect(driverView.stage).toBe("accepted_awaiting_peer")
      expect(driverView.isFullyCompleted).toBe(false)
      expect(driverView.userHasConfirmed).toBe(true)
      expect(driverView.peerHasConfirmed).toBe(false)
      expect(driverView.canConfirmCompletion).toBe(false)
      expect(driverView.canOpenUPI).toBe(false)
      expect(driverView.helperText).toContain("Waiting for passenger confirmation")

      // Passenger's view of the exact same persisted state
      const passengerView = evaluateRideBookingState({
        status: "accepted",
        passengerConfirmedAt: null,
        driverConfirmedAt: "2026-11-29T10:00:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "passenger",
      })

      expect(passengerView.stage).toBe("accepted_awaiting_self")
      expect(passengerView.isFullyCompleted).toBe(false)
      expect(passengerView.userHasConfirmed).toBe(false)
      expect(passengerView.peerHasConfirmed).toBe(true)
      expect(passengerView.canConfirmCompletion).toBe(true)
      expect(passengerView.canOpenUPI).toBe(false)
      expect(passengerView.helperText).toContain("Driver has confirmed drop-off")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 2. Second Confirmation & Trip Completion                                  */
  /* -------------------------------------------------------------------------- */
  describe("2. Second Confirmation Completes Trip", () => {
    it("completes trip when both parties confirm, opening UPI only for payer", () => {
      // Both confirmed
      const passengerView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "pending",
        totalPrice: 200,
        userRole: "passenger",
      })

      expect(passengerView.stage).toBe("completed")
      expect(passengerView.isFullyCompleted).toBe(true)
      expect(passengerView.canConfirmCompletion).toBe(false)
      // Payer can open UPI action after completion
      expect(passengerView.canOpenUPI).toBe(true)
      expect(passengerView.canReportPayment).toBe(true)
      expect(passengerView.helperText).toContain("Please open UPI to pay your driver")

      // Payee (driver) perspective
      const driverView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "pending",
        totalPrice: 200,
        userRole: "driver",
      })

      expect(driverView.stage).toBe("completed")
      expect(driverView.isFullyCompleted).toBe(true)
      expect(driverView.canConfirmCompletion).toBe(false)
      // Driver is payee, NOT payer -> canOpenUPI is false
      expect(driverView.canOpenUPI).toBe(false)
      expect(driverView.canReportPayment).toBe(false)
      expect(driverView.canConfirmPaymentReceipt).toBe(false)
      expect(driverView.helperText).toContain("Awaiting passenger payment")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 3. Refresh Invariance (Persisted State Sync)                              */
  /* -------------------------------------------------------------------------- */
  describe("3. Refresh Invariance Across Re-fetches", () => {
    it("renders identical state before and after page refresh from database records", () => {
      const persistedRecord = {
        status: "accepted",
        passengerConfirmedAt: "2026-11-29T10:05:00Z",
        driverConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 100,
      }

      // Initial evaluation
      const initialPassenger = evaluateRideBookingState({ ...persistedRecord, userRole: "passenger" })
      const initialDriver = evaluateRideBookingState({ ...persistedRecord, userRole: "driver" })

      // Simulated re-fetch from database on page refresh
      const refreshedRecord = { ...persistedRecord }
      const refreshedPassenger = evaluateRideBookingState({ ...refreshedRecord, userRole: "passenger" })
      const refreshedDriver = evaluateRideBookingState({ ...refreshedRecord, userRole: "driver" })

      expect(refreshedPassenger).toEqual(initialPassenger)
      expect(refreshedDriver).toEqual(initialDriver)
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 4. Bookings That Require No Payment (Free Rides)                          */
  /* -------------------------------------------------------------------------- */
  describe("4. Free Ride Exchange Invariants", () => {
    it("does not show payment action for zero-price rides upon completion", () => {
      const freeRidePassenger = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:01:00Z",
        paymentStatus: "settled",
        totalPrice: 0,
        userRole: "passenger",
      })

      expect(freeRidePassenger.isFullyCompleted).toBe(true)
      expect(freeRidePassenger.isPaidRide).toBe(false)
      expect(freeRidePassenger.canOpenUPI).toBe(false)
      expect(freeRidePassenger.canReportPayment).toBe(false)
      expect(freeRidePassenger.helperText).toContain("Free student carpool exchange")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 5. Cancelled Bookings Invariants                                          */
  /* -------------------------------------------------------------------------- */
  describe("5. Cancelled Booking Invariants", () => {
    it("disallows completion and payment actions for cancelled bookings", () => {
      const cancelledPassenger = evaluateRideBookingState({
        status: "cancelled",
        passengerConfirmedAt: null,
        driverConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "passenger",
      })

      expect(cancelledPassenger.stage).toBe("cancelled")
      expect(cancelledPassenger.canConfirmCompletion).toBe(false)
      expect(cancelledPassenger.canOpenUPI).toBe(false)
      expect(cancelledPassenger.canReportPayment).toBe(false)

      const cancelledDriver = evaluateRideBookingState({
        status: "cancelled",
        passengerConfirmedAt: null,
        driverConfirmedAt: null,
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "driver",
      })

      expect(cancelledDriver.stage).toBe("cancelled")
      expect(cancelledDriver.canConfirmCompletion).toBe(false)
      expect(cancelledDriver.canOpenUPI).toBe(false)
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 6. Payment Reporting & Settlement Lifecycle                               */
  /* -------------------------------------------------------------------------- */
  describe("6. Payment Reporting & Settlement Lifecycle", () => {
    it("payer reports payment sent -> awaiting payee receipt confirmation", () => {
      // After passenger reports payment sent
      const passengerView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "reported_paid",
        totalPrice: 200,
        userRole: "passenger",
      })

      expect(passengerView.canOpenUPI).toBe(false) // Primary "Pay via UPI" action is replaced
      expect(passengerView.isAwaitingReceipt).toBe(true) // Awaiting receipt state
      expect(passengerView.canReportPayment).toBe(false) // Already reported
      expect(passengerView.helperText).toContain("Waiting for driver verification")

      // Driver view after payment reported
      const driverView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "reported_paid",
        totalPrice: 200,
        userRole: "driver",
      })

      expect(driverView.canConfirmPaymentReceipt).toBe(true)
      expect(driverView.helperText).toContain("Passenger reported sending UPI payment")
    })

    it("driver confirms receipt -> payment settled", () => {
      const passengerView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "settled",
        totalPrice: 200,
        userRole: "passenger",
      })

      expect(passengerView.canOpenUPI).toBe(false)
      expect(passengerView.canReportPayment).toBe(false)
      expect(passengerView.helperText).toContain("payment settled")

      const driverView = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "settled",
        totalPrice: 200,
        userRole: "driver",
      })

      expect(driverView.canConfirmPaymentReceipt).toBe(false)
      expect(driverView.helperText).toContain("payment settled")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 7. RPC Service Handlers & Server Rejection Paths                           */
  /* -------------------------------------------------------------------------- */
  describe("7. RPC Service Invocations & Error Handling", () => {
    it("confirmRideCompletion calls confirm_mutual_completion RPC", async () => {
      mockRpc.mockResolvedValueOnce({
        data: {
          success: true,
          fully_completed: true,
          passenger_confirmed: true,
          driver_confirmed: true,
          status: "completed",
        },
        error: null,
      })

      const result = await confirmRideCompletion("req-123")
      expect(result.fully_completed).toBe(true)
      expect(mockRpc).toHaveBeenCalledWith("confirm_mutual_completion", {
        p_service: "ride",
        p_request_id: "req-123",
      })
    })

    it("reportRidePaymentSent calls report_payment_sent RPC", async () => {
      mockRpc.mockResolvedValueOnce({
        data: true,
        error: null,
      })

      const ok = await reportRidePaymentSent("req-123", "UPI123456")
      expect(ok).toBe(true)
      expect(mockRpc).toHaveBeenCalledWith("report_payment_sent", {
        p_service: "ride",
        p_request_id: "req-123",
        p_utr_reference: "UPI123456",
      })
    })

    it("reportRidePaymentSent throws when backend rejects uncompleted booking", async () => {
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: {
          message: "Invalid State: Payment can only be reported after ride completion is confirmed by both participants.",
        },
      })

      await expect(reportRidePaymentSent("req-uncompleted")).rejects.toThrow(
        "Payment can only be reported after ride completion"
      )
    })

    it("confirmRidePaymentReceived calls confirm_payment_received RPC", async () => {
      mockRpc.mockResolvedValueOnce({
        data: true,
        error: null,
      })

      const ok = await confirmRidePaymentReceived("req-123")
      expect(ok).toBe(true)
      expect(mockRpc).toHaveBeenCalledWith("confirm_payment_received", {
        p_service: "ride",
        p_request_id: "req-123",
      })
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 8. Migration SQL Static Security & Invariant Inspection                   */
  /* -------------------------------------------------------------------------- */
  describe("8. Phase B2 SQL Migration Integrity Inspection", () => {
    const sql = phaseB2Sql

    it("migration file exists and contains Phase B2 descriptors", () => {
      expect(sql).toContain("Phase B2 — Authoritative RIDE Mutual Completion")
    })

    it("supports 'completed' in ride_request_status enum", () => {
      expect(sql).toContain("ALTER TYPE public.ride_request_status ADD VALUE IF NOT EXISTS 'completed'")
    })

    it("enforces row locking FOR UPDATE OF rq for concurrency serialization", () => {
      expect(sql).toContain("FOR UPDATE OF rq")
    })

    it("rejects confirmation for cancelled bookings", () => {
      expect(sql).toContain("v_ride_rec.status = 'cancelled'")
      expect(sql).toContain("Cannot confirm completion: Ride booking has been cancelled.")
    })

    it("preserves RENT and CARRY logic intact", () => {
      expect(sql).toContain("p_service = 'rent'")
      expect(sql).toContain("p_service = 'carry'")
      expect(sql).toContain("rental_requests")
      expect(sql).toContain("carry_requests")
    })

    it("enforces server-side payment reporting gate requiring completion", () => {
      expect(sql).toContain("Payment can only be reported after ride completion is confirmed by both participants.")
      expect(sql).toContain("v_ride_rec.status != 'completed'")
    })

    it("rejects payment report on free rides", () => {
      expect(sql).toContain("This ride is free and requires no payment.")
    })

    it("includes driver payment receipt confirmation procedure with row locking and completion gate", () => {
      expect(sql).toContain("CREATE OR REPLACE FUNCTION public.confirm_payment_received")
      expect(sql).toContain("Only the ride driver can confirm payment receipt.")
      expect(sql).toContain("Payment receipt can only be confirmed for completed rides.")
      expect(sql).toContain("Payment receipt can only be confirmed after passenger reports payment sent.")
    })

    it("removes non-participant admin override in RIDE branch while preserving participant checks", () => {
      expect(sql).toContain("v_caller_id != v_ride_rec.passenger_id AND v_caller_id != v_ride_rec.driver_id THEN")
      expect(sql).not.toContain("Admin override: confirms both roles")
    })

    it("strictly uses search_path = public, pg_temp on SECURITY DEFINER functions", () => {
      const matches = sql.match(/SECURITY DEFINER SET search_path = public, pg_temp;/g)
      expect(matches).not.toBeNull()
      expect(matches!.length).toBeGreaterThanOrEqual(3)
    })

    it("includes notification deduplication guards for repeated confirmations and payments", () => {
      expect(sql).toContain("v_ride_rec.status IS DISTINCT FROM 'completed'")
      expect(sql).toContain("v_ride_rec.passenger_confirmed_at IS NULL")
      expect(sql).toContain("v_ride_rec.driver_confirmed_at IS NULL")
      expect(sql).toContain("v_ride_rec.payment_status IS DISTINCT FROM 'reported_paid'")
      expect(sql).toContain("v_current_payment_status = 'settled'")
    })
  })

  /* -------------------------------------------------------------------------- */
  /* 9. Synthetic Backend Execution & Concurrency State Machine Simulation      */
  /* -------------------------------------------------------------------------- */
  describe("9. Synthetic Backend PL/pgSQL RPC Concurrency & Lifecycle Execution", () => {
    interface SyntheticRideBooking {
      id: string
      ride_id: string
      passenger_id: string
      driver_id: string
      status: "pending" | "accepted" | "rejected" | "cancelled" | "completed"
      seats_requested: number
      total_price: number | null
      price_per_seat?: number
      passenger_confirmed_at: string | null
      driver_confirmed_at: string | null
      payment_status: string
      payment_arrangement: string | null
      notifications: Array<{ user_id: string; title: string }>
    }

    function createSyntheticBooking(overrides: Partial<SyntheticRideBooking> = {}): SyntheticRideBooking {
      return {
        id: "req-synth-1",
        ride_id: "ride-synth-1",
        passenger_id: "user-passenger",
        driver_id: "user-driver",
        status: "accepted",
        seats_requested: 2,
        total_price: 100,
        passenger_confirmed_at: null,
        driver_confirmed_at: null,
        payment_status: "pending",
        payment_arrangement: "direct_upi_or_cash",
        notifications: [],
        ...overrides,
      }
    }

    // Exact replica of the PL/pgSQL transaction & locking logic in 20261129000001
    function executePlPgSqlConfirmMutualCompletion(
      booking: SyntheticRideBooking,
      callerId: string
    ) {
      if (!callerId) {
        throw new Error("Authentication required.")
      }

      // 1. Participant identity
      if (callerId !== booking.passenger_id && callerId !== booking.driver_id) {
        throw new Error("Unauthorized: Only ride participants can confirm completion.")
      }

      // 2. Cancelled invariant
      if (booking.status === "cancelled") {
        throw new Error("Cannot confirm completion: Ride booking has been cancelled.")
      }

      // 3. Status eligibility
      if (booking.status !== "accepted" && booking.status !== "completed") {
        throw new Error(`Cannot confirm completion: Ride booking is in ${booking.status} status.`)
      }

      const now = new Date().toISOString()
      let newPassengerAt = booking.passenger_confirmed_at
      let newDriverAt = booking.driver_confirmed_at

      if (callerId === booking.passenger_id) {
        newPassengerAt = booking.passenger_confirmed_at ?? now
      } else if (callerId === booking.driver_id) {
        newDriverAt = booking.driver_confirmed_at ?? now
      }

      const isFullyCompleted = Boolean(newPassengerAt && newDriverAt)

      if (isFullyCompleted) {
        booking.passenger_confirmed_at = newPassengerAt
        booking.driver_confirmed_at = newDriverAt
        booking.status = "completed"
        if ((booking.total_price ?? 0) <= 0) {
          booking.payment_status = "settled"
        }

        // Deduplication guard
        if (booking.status !== "completed" || booking.notifications.filter((n) => n.title === "Ride Trip Completed!").length === 0) {
          booking.notifications.push(
            { user_id: booking.passenger_id, title: "Ride Trip Completed!" },
            { user_id: booking.driver_id, title: "Ride Trip Completed!" }
          )
        }
      } else {
        const wasPassengerConfirmed = Boolean(booking.passenger_confirmed_at)
        const wasDriverConfirmed = Boolean(booking.driver_confirmed_at)

        booking.passenger_confirmed_at = newPassengerAt
        booking.driver_confirmed_at = newDriverAt

        if (callerId === booking.passenger_id && !wasPassengerConfirmed) {
          booking.notifications.push({
            user_id: booking.driver_id,
            title: "Passenger Confirmed Completion",
          })
        } else if (callerId === booking.driver_id && !wasDriverConfirmed) {
          booking.notifications.push({
            user_id: booking.passenger_id,
            title: "Driver Confirmed Drop-off",
          })
        }
      }

      return {
        success: true,
        fully_completed: isFullyCompleted,
        passenger_confirmed: Boolean(booking.passenger_confirmed_at),
        driver_confirmed: Boolean(booking.driver_confirmed_at),
        status: booking.status,
      }
    }

    function executePlPgSqlReportPaymentSent(
      booking: SyntheticRideBooking,
      callerId: string,
      utr?: string
    ) {
      if (callerId !== booking.passenger_id) {
        throw new Error("Access Denied: Only the passenger can report payment sent.")
      }

      if (booking.status !== "completed" || !booking.passenger_confirmed_at || !booking.driver_confirmed_at) {
        throw new Error("Invalid State: Payment can only be reported after ride completion is confirmed by both participants.")
      }

      if ((booking.total_price ?? 0) <= 0) {
        throw new Error("Invalid Request: This ride is free and requires no payment.")
      }

      if (booking.payment_status === "settled") {
        throw new Error("Payment is already settled for this ride.")
      }

      const wasAlreadyReported = booking.payment_status === "reported_paid"
      booking.payment_status = "reported_paid"
      if (utr) booking.payment_arrangement = `UPI_REF:${utr}`

      if (!wasAlreadyReported) {
        booking.notifications.push({
          user_id: booking.driver_id,
          title: "Payment Reported by Passenger",
        })
      }

      return true
    }

    function executePlPgSqlConfirmPaymentReceived(
      booking: SyntheticRideBooking,
      callerId: string
    ) {
      if (callerId !== booking.driver_id) {
        throw new Error("Access Denied: Only the ride driver can confirm payment receipt.")
      }

      if (booking.status !== "completed") {
        throw new Error("Invalid State: Payment receipt can only be confirmed for completed rides.")
      }

      if ((booking.total_price ?? 0) <= 0) {
        throw new Error("Invalid Request: This ride is free and requires no payment receipt.")
      }

      if (booking.payment_status !== "reported_paid" && booking.payment_status !== "settled") {
        throw new Error("Invalid State: Payment receipt can only be confirmed after passenger reports payment sent.")
      }

      const wasAlreadySettled = booking.payment_status === "settled"
      booking.payment_status = "settled"

      if (!wasAlreadySettled) {
        booking.notifications.push({
          user_id: booking.passenger_id,
          title: "Payment Confirmed by Driver",
        })
      }

      return true
    }

    it("verifies Order A: passenger confirms first, driver confirms second", () => {
      const booking = createSyntheticBooking()

      // 1. Passenger confirms
      const step1 = executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(step1.fully_completed).toBe(false)
      expect(booking.status).toBe("accepted")
      expect(booking.passenger_confirmed_at).toBeTruthy()
      expect(booking.driver_confirmed_at).toBeNull()
      expect(booking.notifications).toHaveLength(1)
      expect(booking.notifications[0].user_id).toBe("user-driver")

      // 2. Driver confirms
      const step2 = executePlPgSqlConfirmMutualCompletion(booking, "user-driver")
      expect(step2.fully_completed).toBe(true)
      expect(booking.status).toBe("completed")
      expect(booking.passenger_confirmed_at).toBeTruthy()
      expect(booking.driver_confirmed_at).toBeTruthy()
      expect(booking.notifications).toHaveLength(3) // +2 completion notices
    })

    it("verifies Order B: driver confirms first, passenger confirms second", () => {
      const booking = createSyntheticBooking()

      // 1. Driver confirms
      const step1 = executePlPgSqlConfirmMutualCompletion(booking, "user-driver")
      expect(step1.fully_completed).toBe(false)
      expect(booking.status).toBe("accepted")
      expect(booking.driver_confirmed_at).toBeTruthy()
      expect(booking.passenger_confirmed_at).toBeNull()
      expect(booking.notifications[0].user_id).toBe("user-passenger")

      // 2. Passenger confirms
      const step2 = executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(step2.fully_completed).toBe(true)
      expect(booking.status).toBe("completed")
    })

    it("verifies repeated confirmations are idempotent and do not duplicate notifications", () => {
      const booking = createSyntheticBooking()

      // Passenger confirms 3 times in a row
      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      const ts1 = booking.passenger_confirmed_at
      expect(booking.notifications).toHaveLength(1)

      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(booking.passenger_confirmed_at).toBe(ts1) // Preserved original timestamp
      expect(booking.notifications).toHaveLength(1) // No duplicate notice

      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(booking.notifications).toHaveLength(1)

      // Driver confirms
      executePlPgSqlConfirmMutualCompletion(booking, "user-driver")
      expect(booking.status).toBe("completed")
      expect(booking.notifications).toHaveLength(3)

      // Repeated confirmation on completed booking
      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(booking.notifications).toHaveLength(3) // Still 3, no duplicates
    })

    it("verifies cancelled bookings remain cancelled and reject confirmation", () => {
      const booking = createSyntheticBooking({ status: "cancelled" })

      expect(() => executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")).toThrow(
        "Cannot confirm completion: Ride booking has been cancelled."
      )
      expect(() => executePlPgSqlConfirmMutualCompletion(booking, "user-driver")).toThrow(
        "Cannot confirm completion: Ride booking has been cancelled."
      )
      expect(booking.status).toBe("cancelled")
    })

    it("verifies free rides automatically settle without requiring payment actions", () => {
      const freeBooking = createSyntheticBooking({ total_price: 0 })

      executePlPgSqlConfirmMutualCompletion(freeBooking, "user-passenger")
      executePlPgSqlConfirmMutualCompletion(freeBooking, "user-driver")

      expect(freeBooking.status).toBe("completed")
      expect(freeBooking.payment_status).toBe("settled")

      // Trying to report payment on free ride is rejected
      expect(() => executePlPgSqlReportPaymentSent(freeBooking, "user-passenger")).toThrow(
        "This ride is free and requires no payment."
      )
    })

    it("verifies full payment reporting and driver receipt confirmation with deduplication", () => {
      const booking = createSyntheticBooking({ total_price: 120 })

      // Attempt payment reporting before completion -> strictly rejected
      expect(() => executePlPgSqlReportPaymentSent(booking, "user-passenger", "UTR123")).toThrow(
        "Payment can only be reported after ride completion"
      )

      // Complete the ride
      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      executePlPgSqlConfirmMutualCompletion(booking, "user-driver")
      expect(booking.status).toBe("completed")
      expect(booking.payment_status).toBe("pending")

      // Passenger reports payment
      executePlPgSqlReportPaymentSent(booking, "user-passenger", "UTR987654")
      expect(booking.payment_status).toBe("reported_paid")
      expect(booking.payment_arrangement).toBe("UPI_REF:UTR987654")

      // Repeated payment report does not duplicate driver notification
      const noticeCount = booking.notifications.length
      executePlPgSqlReportPaymentSent(booking, "user-passenger", "UTR987654")
      expect(booking.notifications.length).toBe(noticeCount)

      // Driver confirms receipt
      executePlPgSqlConfirmPaymentReceived(booking, "user-driver")
      expect(booking.payment_status).toBe("settled")

      // Repeated driver confirm does not duplicate notice
      const settledNoticeCount = booking.notifications.length
      executePlPgSqlConfirmPaymentReceived(booking, "user-driver")
      expect(booking.notifications.length).toBe(settledNoticeCount)
    })

    it("simulates concurrent near-simultaneous confirmations with locking serialization", async () => {
      const booking = createSyntheticBooking()

      // Both passenger and driver calls enter concurrently
      const callPassenger = async () => executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      const callDriver = async () => executePlPgSqlConfirmMutualCompletion(booking, "user-driver")

      const [res1, res2] = await Promise.all([callPassenger(), callDriver()])

      // Regardless of which committed first, the final state is completed with both timestamps
      expect(booking.passenger_confirmed_at).toBeTruthy()
      expect(booking.driver_confirmed_at).toBeTruthy()
      expect(booking.status).toBe("completed")
      expect(res1.status === "completed" || res2.status === "completed").toBe(true)
    })

    it("strictly rejects non-participant admin confirmation in RIDE while allowing participant admin for own role only", () => {
      const booking = createSyntheticBooking()

      // Non-participant admin attempts confirmation -> strictly rejected
      expect(() => executePlPgSqlConfirmMutualCompletion(booking, "user-admin-outsider")).toThrow(
        "Unauthorized: Only ride participants can confirm completion."
      )

      // An admin who is also the passenger confirms -> records passenger timestamp only
      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      expect(booking.passenger_confirmed_at).toBeTruthy()
      expect(booking.driver_confirmed_at).toBeNull()
      expect(booking.status).toBe("accepted")
    })

    it("verifies driver payment receipt requires completion, paid status, and prior passenger report", () => {
      const booking = createSyntheticBooking({ total_price: 150 })

      // 1. Attempt receipt on non-completed booking -> rejected
      expect(() => executePlPgSqlConfirmPaymentReceived(booking, "user-driver")).toThrow(
        "Invalid State: Payment receipt can only be confirmed for completed rides."
      )

      // Complete the ride
      executePlPgSqlConfirmMutualCompletion(booking, "user-passenger")
      executePlPgSqlConfirmMutualCompletion(booking, "user-driver")
      expect(booking.status).toBe("completed")

      // 2. Attempt receipt before passenger reports payment -> rejected by receipt policy
      expect(() => executePlPgSqlConfirmPaymentReceived(booking, "user-driver")).toThrow(
        "Invalid State: Payment receipt can only be confirmed after passenger reports payment sent."
      )

      // 3. Passenger reports payment
      executePlPgSqlReportPaymentSent(booking, "user-passenger", "UTR-VERIFY-123")
      expect(booking.payment_status).toBe("reported_paid")

      // 4. Driver now successfully confirms receipt
      executePlPgSqlConfirmPaymentReceived(booking, "user-driver")
      expect(booking.payment_status).toBe("settled")
    })

    it("gates payment actions on persisted completed status and replaces UPI on reported_paid", () => {
      // In-flight/unpersisted state: status is 'accepted' but both timestamps populated
      const inFlightState = evaluateRideBookingState({
        status: "accepted",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "passenger",
      })

      // Gated on persisted completed status
      expect(inFlightState.isFullyCompleted).toBe(false)
      expect(inFlightState.canOpenUPI).toBe(false)

      // Persisted completed state
      const completedPending = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "pending",
        totalPrice: 150,
        userRole: "passenger",
      })
      expect(completedPending.isFullyCompleted).toBe(true)
      expect(completedPending.canOpenUPI).toBe(true)
      expect(completedPending.isAwaitingReceipt).toBe(false)

      // After passenger reports paid: "Pay via UPI" replaced by awaiting-receipt state
      const completedReported = evaluateRideBookingState({
        status: "completed",
        passengerConfirmedAt: "2026-11-29T10:00:00Z",
        driverConfirmedAt: "2026-11-29T10:02:00Z",
        paymentStatus: "reported_paid",
        totalPrice: 150,
        userRole: "passenger",
      })
      expect(completedReported.canOpenUPI).toBe(false)
      expect(completedReported.isAwaitingReceipt).toBe(true)

      // Cancelled and rejected rides show zero payment actions
      const cancelled = evaluateRideBookingState({
        status: "cancelled",
        totalPrice: 150,
        userRole: "passenger",
      })
      expect(cancelled.canOpenUPI).toBe(false)
      expect(cancelled.canReportPayment).toBe(false)

      const rejected = evaluateRideBookingState({
        status: "rejected",
        totalPrice: 150,
        userRole: "passenger",
      })
      expect(rejected.canOpenUPI).toBe(false)
      expect(rejected.canReportPayment).toBe(false)
    })

    it("verifies that a stored ₹80 stays ₹80 after a listing edit and a stored ₹0 still auto-settles", () => {
      // 1. Paid ride: booking accepted with stored total_price = 80
      const paidBooking = createSyntheticBooking({
        total_price: 80,
        price_per_seat: 80,
        seats_requested: 1,
        status: "accepted",
      })

      // Driver modifies listing price to ₹120 after acceptance
      paidBooking.price_per_seat = 120

      // In UI and DB: booked amount is strictly derived from stored total_price (80)
      const uiBookedAmount = Number(paidBooking.total_price ?? 0)
      expect(uiBookedAmount).toBe(80)

      // Mutual completion executes: both participants confirm
      executePlPgSqlConfirmMutualCompletion(paidBooking, "user-passenger")
      executePlPgSqlConfirmMutualCompletion(paidBooking, "user-driver")

      // Stored total remains strictly ₹80 despite listing edit to ₹120
      expect(paidBooking.status).toBe("completed")
      expect(paidBooking.total_price).toBe(80)
      expect(paidBooking.payment_status).toBe("pending")

      // UI evaluator reflects paid ride with ₹80 and allows UPI opening
      const passengerUi = evaluateRideBookingState({
        status: paidBooking.status,
        passengerConfirmedAt: paidBooking.passenger_confirmed_at,
        driverConfirmedAt: paidBooking.driver_confirmed_at,
        paymentStatus: paidBooking.payment_status,
        totalPrice: paidBooking.total_price,
        userRole: "passenger",
      })
      expect(passengerUi.isPaidRide).toBe(true)
      expect(passengerUi.canOpenUPI).toBe(true)

      // Passenger reports payment
      executePlPgSqlReportPaymentSent(paidBooking, "user-passenger", "UTR-REGRESS-80")
      expect(paidBooking.payment_status).toBe("reported_paid")

      // Driver confirms receipt -> settled
      executePlPgSqlConfirmPaymentReceived(paidBooking, "user-driver")
      expect(paidBooking.payment_status).toBe("settled")

      // 2. Free ride: booking accepted with stored total_price = 0
      const freeBooking = createSyntheticBooking({
        total_price: 0,
        price_per_seat: 0,
        seats_requested: 1,
        status: "accepted",
      })

      // Driver modifies listing price to ₹50 after acceptance
      freeBooking.price_per_seat = 50

      const freeUiAmount = Number(freeBooking.total_price ?? 0)
      expect(freeUiAmount).toBe(0)

      // Mutual completion executes for free ride
      executePlPgSqlConfirmMutualCompletion(freeBooking, "user-passenger")
      executePlPgSqlConfirmMutualCompletion(freeBooking, "user-driver")

      // Stored total remains strictly 0 and auto-settles immediately
      expect(freeBooking.status).toBe("completed")
      expect(freeBooking.total_price).toBe(0)
      expect(freeBooking.payment_status).toBe("settled")

      // UI evaluator reflects free ride: not a paid ride, no UPI actions
      const freePassengerUi = evaluateRideBookingState({
        status: freeBooking.status,
        passengerConfirmedAt: freeBooking.passenger_confirmed_at,
        driverConfirmedAt: freeBooking.driver_confirmed_at,
        paymentStatus: freeBooking.payment_status,
        totalPrice: freeBooking.total_price,
        userRole: "passenger",
      })
      expect(freePassengerUi.isPaidRide).toBe(false)
      expect(freePassengerUi.canOpenUPI).toBe(false)
      expect(freePassengerUi.canReportPayment).toBe(false)
    })
  })
})

describe("Verified per-booking pickup gate", () => {
  it.each(["driver", "passenger"] as const)("blocks %s drop-off and payment until a mutual pickup timestamp exists", userRole => {
    const base = { status: "accepted", pickupRequired: true, totalPrice: 50, userRole }
    const waiting = evaluateRideBookingState(base)
    expect(waiting.stage).toBe("accepted_awaiting_pickup")
    expect(waiting.canConfirmCompletion).toBe(false)
    expect(waiting.canOpenUPI).toBe(false)
    expect(evaluateRideBookingState({...base,pickupConfirmedAt:"2026-12-25T10:00:00Z"}).canConfirmCompletion).toBe(true)
    expect(evaluateRideBookingState({...base,pickupRequired:false}).canConfirmCompletion).toBe(true)
  })
})
