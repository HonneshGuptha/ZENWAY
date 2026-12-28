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
  canReceivePayment: boolean
  isAwaitingReceipt: boolean
  canConfirmPaymentReceipt: boolean
  isSettled: boolean
  isDisputed: boolean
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
  pickupHandedOverAt?: string | null
  requesterConfirmedAt?: string | null
  carrierConfirmedAt?: string | null
  paymentStatus?: string | null
  rewardAmount?: number | null
  userRole: CarryUserRole
}): CarryDeliveryEvaluation {
  const {
    requestStatus = "open",
    offerStatus = "accepted",
    pickupHandedOverAt,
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
      ...baseNoPayment,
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
      ...baseNoPayment,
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
      ...baseNoPayment,
      isDisputed: true,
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
      ...baseNoPayment,
      helperText: "Open for carrier offers.",
    }
  }

  if (normalizedRequestStatus === "accepted") {
    return {
      stage: "accepted_awaiting_pickup",
      displayStatus: "accepted",
      canMarkInTransit: userRole === "carrier" && Boolean(pickupHandedOverAt),
      canConfirmDelivery: false,
      isAwaitingPeerConfirmation: false,
      userHasConfirmed: false,
      peerHasConfirmed: false,
      isDelivered: false,
      isPaidDelivery,
      ...baseNoPayment,
      helperText:
        userRole === "carrier"
          ? pickupHandedOverAt ? "Sender confirmed handover. Confirm you received the package to start delivery." : "Waiting for sender to confirm package handover."
          : pickupHandedOverAt ? "Handover confirmed. Waiting for carrier to confirm pickup." : "Confirm handover only after giving the package to the assigned carrier.",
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
        ...baseNoPayment,
        helperText: "Delivery handoff completed. No reward payment required.",
      }
    }

    const normalizedPaymentStatus = paymentStatus || "pending"
    if (normalizedPaymentStatus === "disputed") {
      return {
        stage: "disputed",
        displayStatus: "disputed",
        canMarkInTransit: false,
        canConfirmDelivery: false,
        isAwaitingPeerConfirmation: false,
        userHasConfirmed: true,
        peerHasConfirmed: true,
        isDelivered: true,
        isPaidDelivery: true,
        ...baseNoPayment,
        isDisputed: true,
        helperText: "Payment is under dispute review.",
      }
    }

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
        ...baseNoPayment,
        isSettled: true,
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
        canReceivePayment: userRole === "carrier",
        isAwaitingReceipt: userRole === "requester",
        canConfirmPaymentReceipt: userRole === "carrier",
        isSettled: false,
        isDisputed: false,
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
      canReceivePayment: userRole === "carrier",
      isAwaitingReceipt: false,
      canConfirmPaymentReceipt: false,
      isSettled: false,
      isDisputed: false,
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
        ...baseNoPayment,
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
        ...baseNoPayment,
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
      ...baseNoPayment,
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
    ...baseNoPayment,
    helperText: "",
  }
}

/** Confirms physical handover in the server-authorized participant order. */
export async function confirmCarryPickup(requestId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("confirm_carry_pickup", { p_request_id: requestId })
  if (error) throw new Error(error.message || "Failed to confirm pickup.")
  if (typeof data !== "boolean") throw new Error("Pickup confirmation was not acknowledged.")
  return data
}

export async function markCarryInTransit(requestId: string): Promise<void> {
  if (!await confirmCarryPickup(requestId)) throw new Error("Sender handover is still pending.")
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
