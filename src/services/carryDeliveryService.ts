import { supabase } from "@/lib/supabase"

export type CarryUserRole = "requester" | "carrier"

export interface CarryConfirmResponse {
  success: boolean
  fully_completed: boolean
  service?: string
  request_id?: string
  requester_confirmed?: boolean
  carrier_confirmed?: boolean
  status?: string
}

export type CarryDeliveryStage =
  | "open"
  | "accepted_awaiting_pickup"
  | "in_transit_awaiting_both"
  | "in_transit_awaiting_peer"
  | "in_transit_awaiting_self"
  | "delivered"
  | "cancelled"
  | "disputed"
  | "offer_inactive"

export interface CarryDeliveryEvaluation {
  stage: CarryDeliveryStage
  displayStatus: string
  canMarkInTransit: boolean
  canConfirmDelivery: boolean
  isAwaitingPeerConfirmation: boolean
  userHasConfirmed: boolean
  peerHasConfirmed: boolean
  isDelivered: boolean
  isPaidDelivery: boolean
  canOpenUPI: boolean
  canReportPayment: boolean
  isAwaitingReceipt: boolean
  canConfirmPaymentReceipt: boolean
  helperText: string
}

/**
 * Pure evaluation of a CARRY delivery lifecycle and separated post-delivery payment state.
 * Mirrors DB RLS/trigger role checks: only the assigned carrier may move 'accepted' -> 'in_transit',
 * both participants confirm delivery via confirm_mutual_completion('carry', requestId),
 * and payment reporting/receipt happens explicitly after 'delivered'.
 */
export function evaluateCarryDeliveryState(params: {
  requestStatus?: string | null
  offerStatus?: string | null
  requesterConfirmedAt?: string | null
  carrierConfirmedAt?: string | null
  paymentStatus?: string | null
  rewardAmount?: number | null
  userRole: CarryUserRole
}): CarryDeliveryEvaluation {
  const {
    requestStatus = "open",
    offerStatus = "accepted",
    requesterConfirmedAt,
    carrierConfirmedAt,
    paymentStatus = "pending",
    rewardAmount = 0,
    userRole,
  } = params

  const normalizedRequestStatus = (requestStatus || "open").toLowerCase().trim()
  const normalizedOfferStatus = (offerStatus || "accepted").toLowerCase().trim()
  const numericReward = rewardAmount == null ? 0 : Number(rewardAmount)
  const isPaidDelivery = !isNaN(numericReward) && numericReward > 0

  if (userRole === "carrier" && normalizedOfferStatus !== "accepted") {
    return {
      stage: "offer_inactive",
      displayStatus: normalizedOfferStatus,
      canMarkInTransit: false,
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText:
        normalizedOfferStatus === "pending"
          ? "Waiting for requester to accept an offer."
          : normalizedOfferStatus === "rejected"
            ? "Another carrier was selected for this delivery."
            : "This offer is no longer active.",
    }
  }

  if (normalizedRequestStatus === "cancelled") {
    return {
      stage: "cancelled",
      displayStatus: "cancelled",
      canMarkInTransit: false,
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText: "This delivery request has been cancelled.",
    }
  }

  if (normalizedRequestStatus === "disputed") {
    return {
      stage: "disputed",
      displayStatus: "disputed",
      canMarkInTransit: false,
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText: "This delivery is currently under dispute review.",
    }
  }

  if (normalizedRequestStatus === "open") {
    return {
      stage: "open",
      displayStatus: "open",
      canMarkInTransit: false,
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText: "Open for carrier offers.",
    }
  }

  if (normalizedRequestStatus === "accepted") {
    return {
      stage: "accepted_awaiting_pickup",
      displayStatus: "accepted",
      canMarkInTransit: userRole === "carrier",
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText:
        userRole === "carrier"
          ? "Offer accepted. Collect the package and mark In-Transit when you pick it up."
          : "Carrier assigned. Waiting for carrier to pick up the package and mark In-Transit.",
    }
  }

  const userHasConfirmed =
    userRole === "requester" ? Boolean(requesterConfirmedAt) : Boolean(carrierConfirmedAt)
  const peerHasConfirmed =
    userRole === "requester" ? Boolean(carrierConfirmedAt) : Boolean(requesterConfirmedAt)

  if (normalizedRequestStatus === "delivered") {
    if (!isPaidDelivery) {
      return {
        stage: "delivered",
        displayStatus: "delivered",
        canMarkInTransit: false,
        canConfirmDelivery: false,
        isAwaitingPeerConfirmation: false,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        isDelivered: true,
        isPaidDelivery: false,
        canOpenUPI: false,
        canReportPayment: false,
        isAwaitingReceipt: false,
        canConfirmPaymentReceipt: false,
        helperText: "Delivery handoff completed. No reward payment required.",
      }
    }

    const normalizedPaymentStatus = paymentStatus || "pending"
    if (normalizedPaymentStatus === "settled") {
      return {
        stage: "delivered",
        displayStatus: "delivered",
        canMarkInTransit: false,
        canConfirmDelivery: false,
        isAwaitingPeerConfirmation: false,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        isDelivered: true,
        isPaidDelivery: true,
        canOpenUPI: false,
        canReportPayment: false,
        isAwaitingReceipt: false,
        canConfirmPaymentReceipt: false,
        helperText: "Delivery completed and payment settled.",
      }
    }

    if (normalizedPaymentStatus === "reported_paid") {
      return {
        stage: "delivered",
        displayStatus: "delivered",
        canMarkInTransit: false,
        canConfirmDelivery: false,
        isAwaitingPeerConfirmation: false,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        isDelivered: true,
        isPaidDelivery: true,
        canOpenUPI: false,
        canReportPayment: false,
        isAwaitingReceipt: userRole === "requester",
        canConfirmPaymentReceipt: userRole === "carrier",
        helperText:
          userRole === "requester"
            ? "Payment reported sent. Waiting for carrier verification."
            : "Requester reported sending UPI payment. Please verify receipt.",
      }
    }

    return {
      stage: "delivered",
      displayStatus: "delivered",
      canMarkInTransit: false,
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: true,
      peerHasConfirmed: true,
      isDelivered: true,
      isPaidDelivery: true,
      canOpenUPI: userRole === "requester",
      canReportPayment: userRole === "requester",
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText:
        userRole === "requester"
          ? "Delivery completed! Please open UPI to pay your carrier."
          : "Delivery completed. Awaiting requester payment.",
    }
  }

  if (normalizedRequestStatus === "in_transit") {
    if (userHasConfirmed && !peerHasConfirmed) {
      return {
        stage: "in_transit_awaiting_peer",
        displayStatus: "in_transit",
        canMarkInTransit: false,
        canConfirmDelivery: false,
        isAwaitingPeerConfirmation: true,
        userHasConfirmed: true,
        peerHasConfirmed: false,
        isDelivered: false,
        isPaidDelivery,
        canOpenUPI: false,
        canReportPayment: false,
        isAwaitingReceipt: false,
        canConfirmPaymentReceipt: false,
        helperText:
          userRole === "requester"
            ? "Delivery confirmed — waiting for carrier confirmation."
            : "Delivery confirmed — waiting for requester confirmation.",
      }
    }

    if (!userHasConfirmed && peerHasConfirmed) {
      return {
        stage: "in_transit_awaiting_self",
        displayStatus: "in_transit",
        canMarkInTransit: false,
        canConfirmDelivery: true,
        isAwaitingPeerConfirmation: false,
        userHasConfirmed: false,
        peerHasConfirmed: true,
        isDelivered: false,
        isPaidDelivery,
        canOpenUPI: false,
        canReportPayment: false,
        isAwaitingReceipt: false,
        canConfirmPaymentReceipt: false,
        helperText:
          userRole === "requester"
            ? "Carrier confirmed delivery — confirm receipt to complete."
            : "Requester confirmed delivery — confirm handoff to complete.",
      }
    }

    return {
      stage: "in_transit_awaiting_both",
      displayStatus: "in_transit",
      canMarkInTransit: false,
      canConfirmDelivery: !userHasConfirmed,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed,
      peerHasConfirmed,
      isDelivered: false,
      isPaidDelivery,
      canOpenUPI: false,
      canReportPayment: false,
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      helperText: "Package is in transit. Confirm delivery once handoff is complete.",
    }
  }

  return {
    stage: "open",
    displayStatus: normalizedRequestStatus,
    canMarkInTransit: false,
    canConfirmDelivery: false,
    isAwaitingPeerConfirmation: false,
    userHasConfirmed: false,
    peerHasConfirmed: false,
    isDelivered: false,
    isPaidDelivery,
    canOpenUPI: false,
    canReportPayment: false,
    isAwaitingReceipt: false,
    canConfirmPaymentReceipt: false,
    helperText: "",
  }
}

/**
 * Transitions an accepted carry request to in_transit.
 * Enforced by DB RLS and trigger to permit only the assigned carrier.
 */
export async function markCarryInTransit(requestId: string): Promise<void> {
  const { error } = await supabase
    .from("carry_requests")
    .update({ status: "in_transit" })
    .eq("id", requestId)

  if (error) {
    throw new Error(error.message || "Failed to mark package in-transit.")
  }
}

/**
 * Confirms delivery handoff via the authoritative Carry mutual-completion RPC.
 */
export async function confirmCarryDelivery(requestId: string): Promise<CarryConfirmResponse> {
  const { data, error } = await supabase.rpc("confirm_mutual_completion", {
    p_service: "carry",
    p_request_id: requestId,
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm delivery.")
  }

  return (
    (data as unknown as CarryConfirmResponse) || {
      success: true,
      fully_completed: false,
    }
  )
}

/**
 * Reports UPI delivery payment sent (requester only, gated on delivered status).
 */
export async function reportCarryPaymentSent(
  requestId: string,
  utrReference?: string
): Promise<boolean> {
  const { data, error } = await supabase.rpc("report_payment_sent", {
    p_service: "carry",
    p_request_id: requestId,
    p_utr_reference: utrReference?.trim() || undefined,
  })

  if (error) {
    throw new Error(error.message || "Failed to report payment sent.")
  }

  return Boolean(data)
}

/**
 * Confirms payment receipt by the assigned carrier (carrier only, gated on delivered + reported_paid).
 */
export async function confirmCarryPaymentReceived(requestId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("confirm_payment_received", {
    p_request_id: requestId,
    p_service: "carry",
  })

  if (error) {
    throw new Error(error.message || "Failed to confirm payment receipt.")
  }

  return Boolean(data)
}
