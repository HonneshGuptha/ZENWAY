export type ServiceKind = "rent" | "ride" | "carry"
export type ServiceStage = "requested" | "confirmed" | "in_service" | "payment" | "closed"

export interface ServiceLifecycle {
  status?: string | null
  paymentStatus?: string | null
  amount?: number | null
  started?: boolean
}

/** Physical completion is NOT financial closure. Unknown amounts fail closed. */
export function serviceStage({ status, paymentStatus, amount, started }: ServiceLifecycle): ServiceStage {
  if (paymentStatus === "disputed") return "payment"
  if (status === "cancelled" || status === "rejected") return "closed"
  if (status === "completed" || status === "delivered") {
    return paymentStatus === "settled" || (amount != null && Number(amount) === 0 && paymentStatus !== "reported_paid")
      ? "closed" : "payment"
  }
  if (status === "active" || status === "in_transit" || status === "in_progress") return "in_service"
  if (status === "accepted") return started ? "in_service" : "confirmed"
  return "requested"
}

export function isOperationalService(record: ServiceLifecycle) {
  return serviceStage(record) !== "closed"
}

export function serviceWorkspaceUrl(service: ServiceKind, bookingId: string) {
  return `/${service}?booking=${encodeURIComponent(bookingId)}`
}

export function notificationWorkspaceUrl(type: string, data: Record<string, unknown> | null | undefined): string | null {
  // Payment and mutual-completion events use generic notification types with a
  // service-specific request ID. Route these to the participant's workspace too.
  const service = type.startsWith("rental_") || data?.rental_request_id ? "rent"
    : type.startsWith("ride_") || data?.ride_request_id ? "ride"
    : type.startsWith("carry_") || data?.carry_request_id ? "carry" : null
  if (!service) return null
  const key = service === "rent" ? "rental_request_id" : service === "ride" ? "ride_request_id" : "carry_request_id"
  const id = data?.[key] ?? data?.request_id
  return typeof id === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
    ? serviceWorkspaceUrl(service, id) : `/${service}?view=manage`
}
