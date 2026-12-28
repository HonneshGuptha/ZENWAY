import { supabase } from "@/lib/supabase"

export type RentalUserRole = "renter" | "owner"

export interface RentalConfirmCompletionResponse {
  success: boolean
  fully_completed: boolean
  service?: string
  request_id?: string
  renter_confirmed?: boolean
  owner_confirmed?: boolean
  status?: string
}

export type RentalLifecycleStage =
  | "pending"
  | "rejected"
  | "cancelled"
  | "accepted_awaiting_handover"
  | "active_awaiting_both"
  | "active_awaiting_peer"
  | "active_awaiting_self"
  | "completed"

export interface RentalBookingEvaluation {
  stage: RentalLifecycleStage
  isFullyCompleted: boolean
  userHasConfirmed: boolean
  peerHasConfirmed: boolean
  canConfirmCompletion: boolean
  isAwaitingPeerConfirmation: boolean
  isPaidRental: boolean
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
 * Pure evaluation of a RENT booking's mutual completion and post-completion payment state.
 * Completion never infers payment for positive amounts; payment actions open after completion.
 */
export function evaluateRentalBookingState(params: {
  status: string
  handoverRequired?: boolean
  renterConfirmedAt?: string | null
  ownerConfirmedAt?: string | null
  paymentStatus?: string | null
  totalPrice?: number | null
  userRole: RentalUserRole
}): RentalBookingEvaluation {
  const {
    status,
    handoverRequired,
    renterConfirmedAt,
    ownerConfirmedAt,
    paymentStatus = "pending",
    totalPrice = 0,
    userRole,
  } = params

  const numericPrice = totalPrice == null ? 0 : Number(totalPrice)
  const isPaidRental = !isNaN(numericPrice) && numericPrice > 0

  const userHasConfirmed =
    userRole === "renter" ? Boolean(renterConfirmedAt) : Boolean(ownerConfirmedAt)
  const peerHasConfirmed =
    userRole === "renter" ? Boolean(ownerConfirmedAt) : Boolean(renterConfirmedAt)

  const isSettledPayment = paymentStatus === "settled"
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

  if (status === "cancelled") {
    return {
      stage: "cancelled",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: false,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: "Cancelled",
      helperText: "This rental booking has been cancelled.",
    }
  }

  if (status === "rejected") {
    return {
      stage: "rejected",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: false,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: "Rejected",
      helperText: "This rental request was declined by the owner.",
    }
  }

  if (status === "pending") {
    return {
      stage: "pending",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: false,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: "Pending",
      helperText: "Awaiting owner review and approval.",
    }
  }

  if (handoverRequired && status === "accepted") {
    return {
      stage: "accepted_awaiting_handover",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: false,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: "Awaiting handover",
      helperText: "",
    }
  }

  const isCompleted =
    status === "completed" ||
    (Boolean(renterConfirmedAt) && Boolean(ownerConfirmedAt))

  if (isCompleted) {
    if (!isPaidRental) {
      return {
        stage: "completed",
        isFullyCompleted: true,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        canConfirmCompletion: false,
        isAwaitingPeerConfirmation: false,
        isPaidRental: false,
        ...baseNoPayment,
        statusBadgeText: "Completed",
        helperText: "Rental completed! No payment required for this exchange.",
      }
    }

    const normalizedPaymentStatus = paymentStatus || "pending"
    if (normalizedPaymentStatus === "disputed") {
      return {
        stage: "completed",
        isFullyCompleted: true,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        canConfirmCompletion: false,
        isAwaitingPeerConfirmation: false,
        isPaidRental: true,
        ...baseNoPayment,
        isDisputed: true,
        statusBadgeText: "Disputed",
        helperText: "Payment is under dispute review.",
      }
    }

    if (isSettledPayment) {
      return {
        stage: "completed",
        isFullyCompleted: true,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        canConfirmCompletion: false,
        isAwaitingPeerConfirmation: false,
        isPaidRental: true,
        ...baseNoPayment,
        isSettled: true,
        statusBadgeText: "Settled",
        helperText: "Rental completed and payment settled.",
      }
    }

    if (normalizedPaymentStatus === "reported_paid") {
      return {
        stage: "completed",
        isFullyCompleted: true,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        canConfirmCompletion: false,
        isAwaitingPeerConfirmation: false,
        isPaidRental: true,
        canOpenUPI: false,
        canReportPayment: false,
        canReceivePayment: userRole === "owner",
        isAwaitingReceipt: userRole === "renter",
        canConfirmPaymentReceipt: userRole === "owner",
        isSettled: false,
        isDisputed: false,
        statusBadgeText: "Completed",
        helperText:
          userRole === "renter"
            ? "Payment reported sent. Waiting for owner verification."
            : "Renter reported sending UPI payment. Please verify receipt.",
      }
    }

    return {
      stage: "completed",
      isFullyCompleted: true,
      userHasConfirmed: true,
      peerHasConfirmed: true,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: false,
      isPaidRental: true,
      canOpenUPI: userRole === "renter",
      canReportPayment: userRole === "renter",
      canReceivePayment: userRole === "owner",
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      isSettled: false,
      isDisputed: false,
      statusBadgeText: "Completed",
      helperText:
        userRole === "renter"
          ? "Rental completed! Please open UPI to pay the vehicle owner."
          : "Rental completed. Awaiting renter payment.",
    }
  }

  // Accepted or active rental awaiting mutual completion
  if (userHasConfirmed && !peerHasConfirmed) {
    return {
      stage: "active_awaiting_peer",
      isFullyCompleted: false,
      userHasConfirmed: true,
      peerHasConfirmed: false,
      canConfirmCompletion: false,
      isAwaitingPeerConfirmation: true,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: status === "active" ? "Active" : "Accepted",
      helperText:
        userRole === "renter"
          ? "You confirmed completion. Waiting for owner confirmation."
          : "You confirmed return. Waiting for renter confirmation.",
    }
  }

  if (!userHasConfirmed && peerHasConfirmed) {
    return {
      stage: "active_awaiting_self",
      isFullyCompleted: false,
      userHasConfirmed: false,
      peerHasConfirmed: true,
      canConfirmCompletion: true,
      isAwaitingPeerConfirmation: false,
      isPaidRental,
      ...baseNoPayment,
      statusBadgeText: status === "active" ? "Active" : "Accepted",
      helperText:
        userRole === "renter"
          ? "Owner confirmed return. Please confirm completion to finalize the rental."
          : "Renter confirmed completion. Please confirm return to finalize the rental.",
    }
  }

  return {
    stage: "active_awaiting_both",
    isFullyCompleted: false,
    userHasConfirmed: false,
    peerHasConfirmed: false,
    canConfirmCompletion: true,
    isAwaitingPeerConfirmation: false,
    isPaidRental,
    ...baseNoPayment,
    statusBadgeText: status === "active" ? "Active" : "Accepted",
    helperText: "Rental active. Confirm completion when vehicle is returned.",
  }
}

export async function confirmRentalCompletion(
  requestId: string
): Promise<RentalConfirmCompletionResponse> {
  const { data, error } = await supabase.rpc("confirm_mutual_completion", {
    p_service: "rent",
    p_request_id: requestId,
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm rental completion.")
  }

  return (data as unknown as RentalConfirmCompletionResponse) || {
    success: true,
    fully_completed: false,
  }
}

export async function reportRentalPaymentSent(
  requestId: string,
  utrReference?: string
): Promise<boolean> {
  const { data, error } = await supabase.rpc("report_payment_sent", {
    p_service: "rent",
    p_request_id: requestId,
    p_utr_reference: utrReference?.trim() || undefined,
  })

  if (error) {
    throw new Error(error.message || "Failed to report payment sent.")
  }

  return Boolean(data)
}

export async function confirmRentalPaymentReceived(
  requestId: string
): Promise<boolean> {
  const { data, error } = await supabase.rpc("confirm_payment_received", {
    p_request_id: requestId,
    p_service: "rent",
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm payment receipt.")
  }

  return Boolean(data)
}
