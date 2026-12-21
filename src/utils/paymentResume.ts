export type PaymentService = "rent" | "ride" | "carry"

interface PendingPaymentIntent {
  service: PaymentService
  requestId: string
  openedAt: number
}

const INTENT_TTL_MS = 30 * 60 * 1000

function intentKey(userId: string): string {
  return `zenway_active_payment:${userId}`
}

function celebratedKey(userId: string, service: PaymentService, requestId: string): string {
  return `zenway_receipt_celebrated:${userId}:${service}:${requestId}`
}

export function savePendingPaymentIntent(
  userId: string,
  service: PaymentService,
  requestId: string
): void {
  try {
    const payload: PendingPaymentIntent = {
      service,
      requestId,
      openedAt: Date.now(),
    }
    sessionStorage.setItem(intentKey(userId), JSON.stringify(payload))
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function getPendingPaymentIntent(
  userId: string,
  service: PaymentService
): string | null {
  try {
    const raw = sessionStorage.getItem(intentKey(userId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingPaymentIntent>
    if (
      parsed.service !== service ||
      typeof parsed.requestId !== "string" ||
      typeof parsed.openedAt !== "number"
    ) {
      return null
    }
    if (Date.now() - parsed.openedAt > INTENT_TTL_MS) {
      sessionStorage.removeItem(intentKey(userId))
      return null
    }
    return parsed.requestId
  } catch {
    return null
  }
}

export function clearPendingPaymentIntent(
  userId: string,
  service: PaymentService,
  requestId?: string
): void {
  try {
    const raw = sessionStorage.getItem(intentKey(userId))
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<PendingPaymentIntent>
    if (parsed.service !== service) return
    if (requestId && parsed.requestId !== requestId) return
    sessionStorage.removeItem(intentKey(userId))
  } catch {
    // Ignore storage errors
  }
}

export function hasCelebratedReceipt(
  userId: string,
  service: PaymentService,
  requestId: string
): boolean {
  try {
    return localStorage.getItem(celebratedKey(userId, service, requestId)) === "1"
  } catch {
    return false
  }
}

export function markReceiptCelebrated(
  userId: string,
  service: PaymentService,
  requestId: string
): void {
  try {
    localStorage.setItem(celebratedKey(userId, service, requestId), "1")
  } catch {
    // Ignore storage errors
  }
}

export function parseUtrReference(paymentArrangement?: string | null): string | null {
  if (!paymentArrangement) return null
  const prefix = "UPI_REF:"
  if (paymentArrangement.startsWith(prefix)) {
    const ref = paymentArrangement.slice(prefix.length).trim()
    return ref || null
  }
  return null
}
