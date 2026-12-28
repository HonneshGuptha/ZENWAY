import { supabase } from "@/lib/supabase"

export type RideUserRole = "passenger" | "driver"

export interface ConfirmCompletionResponse {
  success: boolean
  fully_completed: boolean
  service?: string
  request_id?: string
  passenger_confirmed?: boolean
  driver_confirmed?: boolean
  status?: string
}

export type RideLifecycleStage =
  | "pending"
  | "rejected"
  | "cancelled"
  | "accepted_awaiting_pickup"
  | "accepted_awaiting_both"
  | "accepted_awaiting_peer"
  | "accepted_awaiting_self"
  | "completed"

export interface RideBookingEvaluation {
  stage: RideLifecycleStage
  isFullyCompleted: boolean
  userHasConfirmed: boolean
  peerHasConfirmed: boolean
  canConfirmCompletion: boolean
  isPaidRide: boolean
  canOpenUPI: boolean
  canReportPayment: boolean
  canReceivePayment: boolean
  isAwaitingReceipt: boolean
  canConfirmPaymentReceipt: boolean
  isSettled: boolean
  isDisputed: boolean
  statusBadgeText: string
  helperText: string
}

/**
 * Pure evaluation of a RIDE booking's completion and payment state.
 * Encapsulates Phase B2 mutual completion & payment invariants.
 */
export function evaluateRideBookingState(params: {
  status: string
  pickupRequired?: boolean
  pickupConfirmedAt?: string | null
  passengerConfirmedAt?: string | null
  driverConfirmedAt?: string | null
  paymentStatus?: string | null
  totalPrice?: number | null
  userRole: RideUserRole
}): RideBookingEvaluation {
  const {
    status,
    pickupRequired,
    pickupConfirmedAt,
    passengerConfirmedAt,
    driverConfirmedAt,
    paymentStatus = "pending",
    totalPrice = 0,
    userRole,
  } = params

  const numericPrice = totalPrice == null ? 0 : Number(totalPrice)
  const isPaidRide = !isNaN(numericPrice) && numericPrice > 0

  const userHasConfirmed = userRole === "passenger"
    ? Boolean(passengerConfirmedAt)
    : Boolean(driverConfirmedAt)

  const peerHasConfirmed = userRole === "passenger"
    ? Boolean(driverConfirmedAt)
    : Boolean(passengerConfirmedAt)

  const isDisputedPayment = paymentStatus === "disputed"
  const baseNoPayment = {
    canOpenUPI: false,
    canReportPayment: false,
    canReceivePayment: false,
    isAwaitingReceipt: false,
    canConfirmPaymentReceipt: false,
    isSettled: false,
    isDisputed: isDisputedPayment,
  }

  // 1. Terminal / Non-accepted states
  if (status === "cancelled") {
    return {
      stage: "cancelled",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: "Cancelled",
      helperText: "This ride booking has been cancelled.",
    }
  }

  if (status === "rejected") {
    return {
      stage: "rejected",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: "Declined",
      helperText: "This seat request was declined by the driver.",
    }
  }

  if (status === "pending") {
    return {
      stage: "pending",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: "Pending Review",
      helperText: "Awaiting driver confirmation for seat reservation.",
    }
  }

  if (status === "accepted" && pickupRequired && !pickupConfirmedAt) {
    return {
      stage: "accepted_awaiting_pickup",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: "Awaiting pickup",
      helperText: "Confirm pickup with your booking partner before drop-off.",
    }
  }

  // 2. Completion Check: Gated strictly on persisted completed status
  const isFullyCompleted = status === "completed"

  if (isFullyCompleted) {
    const isSettled = isPaidRide && paymentStatus === "settled"
    const isDisputed = paymentStatus === "disputed"
    const isReported = paymentStatus === "reported_paid"
    const isAwaitingReceipt = userRole === "passenger" && isPaidRide && isReported

    return {
      stage: "completed",
      isFullyCompleted: true,
      userHasConfirmed: true,
      peerHasConfirmed: true,
      canConfirmCompletion: false,
      isPaidRide,
      // Payment action appears ONLY for the payer AFTER completion where payment applies
      // After passenger reports payment, "Pay with UPI" action is replaced with awaiting-receipt state
      canOpenUPI: userRole === "passenger" && isPaidRide && !isSettled && !isReported && !isDisputed,
      canReportPayment: userRole === "passenger" && isPaidRide && !isSettled && !isReported && !isDisputed,
      canReceivePayment: userRole === "driver" && isPaidRide && !isSettled && !isDisputed,
      isAwaitingReceipt,
      // Driver confirms payment receipt for completed paid ride (after passenger reports payment)
      canConfirmPaymentReceipt: userRole === "driver" && isPaidRide && isReported && !isSettled && !isDisputed,
      isSettled,
      isDisputed,
      statusBadgeText: isDisputed ? "Disputed" : isSettled ? "Settled" : "Completed",
      helperText: !isPaidRide
        ? "Trip completed! Free student carpool exchange."
        : isDisputed
        ? "Payment is under dispute review."
        : isSettled
        ? "Trip completed and payment settled."
        : isReported
        ? userRole === "passenger"
          ? "Payment reported sent. Waiting for driver verification."
          : "Passenger reported sending UPI payment. Please verify receipt."
        : userRole === "passenger"
        ? "Trip completed! Please open UPI to pay your driver."
        : "Trip completed. Awaiting passenger payment.",
    }
  }

  // 3. Accepted: Mutual Confirmation In-Progress
  if (userHasConfirmed && !peerHasConfirmed) {
    return {
      stage: "accepted_awaiting_peer",
      isFullyCompleted: false,
      userHasConfirmed: true,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: "Awaiting Peer Confirmation",
      helperText: userRole === "passenger"
        ? "You confirmed completion. Waiting for driver confirmation."
        : "You confirmed drop-off. Waiting for passenger confirmation.",
    }
  }

  if (!userHasConfirmed && peerHasConfirmed) {
    return {
      stage: "accepted_awaiting_self",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: true,
      canConfirmCompletion: true,
      isPaidRide,
      ...baseNoPayment,
      statusBadgeText: userRole === "passenger" ? "Driver Confirmed Drop-off" : "Passenger Confirmed Drop-off",
      helperText: userRole === "passenger"
        ? "Driver has confirmed drop-off. Please confirm completion to finalize the trip."
        : "Passenger has confirmed drop-off. Please confirm completion to finalize the trip.",
    }
  }

  // Neither has confirmed yet
  return {
    stage: "accepted_awaiting_both",
    isFullyCompleted: false,
    userHasConfirmed: false,
    peerHasConfirmed: false,
    canConfirmCompletion: true,
    isPaidRide,
    ...baseNoPayment,
    statusBadgeText: pickupConfirmedAt ? "In progress" : "Seat Confirmed",
    helperText: userRole === "passenger"
      ? pickupConfirmedAt ? "Pickup verified. Confirm completion upon drop-off." : "Seat confirmed. Confirm completion upon drop-off."
      : pickupConfirmedAt ? "Pickup verified. Confirm drop-off once trip is done." : "Seat confirmed. Confirm drop-off once trip is done.",
  }
}

/**
 * Authoritative RPC caller to confirm ride completion.
 * Derives participant identity and role on server side.
 */
export async function confirmRideCompletion(requestId: string): Promise<ConfirmCompletionResponse> {
  const { data, error } = await supabase.rpc("confirm_mutual_completion", {
    p_service: "ride",
    p_request_id: requestId,
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm completion.")
  }

  return (data as unknown as ConfirmCompletionResponse) || { success: true, fully_completed: false }
}

/**
 * Authoritative RPC caller to report UPI payment sent.
 * Strictly rejected server-side if ride is not completed.
 */
export async function reportRidePaymentSent(requestId: string, utrReference?: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("report_payment_sent", {
    p_service: "ride",
    p_request_id: requestId,
    p_utr_reference: utrReference || null,
  })

  if (error) {
    throw new Error(error.message || "Failed to report payment sent.")
  }

  return Boolean(data)
}

/**
 * Authoritative RPC caller for driver to confirm receipt of reported payment.
 */
export async function confirmRidePaymentReceived(requestId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("confirm_payment_received", {
    p_service: "ride",
    p_request_id: requestId,
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm payment receipt.")
  }

  return Boolean(data)
}
