// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UPIPaymentModal } from "@/components/UPIPaymentModal"
import { PaymentReceiptView } from "@/components/PaymentReceiptView"
import {
  clearPendingPaymentIntent,
  getPendingPaymentIntent,
  hasCelebratedReceipt,
  parseUtrReference,
  savePendingPaymentIntent,
} from "@/utils/paymentResume"
import { evaluateRentalBookingState } from "@/services/rentalCompletionService"
import { evaluateRideBookingState } from "@/services/rideCompletionService"
import { evaluateCarryDeliveryState } from "@/services/carryDeliveryService"

describe("Batch 1: Shared Payment UX", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it("renders Pay with UPI as primary payer action with exact amount (excluding Rent deposit) and secondary QR toggle", async () => {
    const onReportPaid = vi.fn().mockResolvedValue(undefined)

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          payeeUpi="owner@okhdfcbank"
          payeeName="Asha Rao"
          amount={250}
          depositAmount={500}
          service="rent"
          isPayer={true}
          paymentStatus="pending"
          onReportPaid={onReportPaid}
        />
      )
    })

    const payLink = document.body.querySelector('a[href^="upi://pay?"]') as HTMLAnchorElement | null
    expect(payLink).not.toBeNull()
    expect(payLink?.textContent).toContain("Pay with UPI")
    expect(payLink?.getAttribute("href")).toContain("pa=owner%40okhdfcbank")
    expect(payLink?.getAttribute("href")).toContain("am=250.00")
    expect(payLink?.getAttribute("href")).not.toContain("500.00")
    expect(payLink?.getAttribute("href")).not.toContain("750.00")
    expect(document.body.textContent).toContain("Refundable security deposit ₹500 is settled separately at handover.")

    // QR is collapsed initially under "Pay from another device"
    expect(document.body.querySelector("svg[viewBox]")?.closest("div")?.textContent).not.toContain("Scan with GPay")
    const toggleBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Pay from another device")
    )
    expect(toggleBtn).toBeDefined()
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false")

    // Clicking Pay with UPI alone does not report payment
    await act(async () => {
      payLink?.click()
    })
    expect(onReportPaid).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("If no UPI app opened on this device")

    // Expanding QR reveals scan prompt
    await act(async () => {
      toggleBtn?.click()
    })
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true")
    expect(document.body.textContent).toContain("Scan with GPay, PhonePe, or Paytm on another phone")

    // Explicit "I've paid" triggers report callback once
    const paidBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("I've paid")
    ) as HTMLButtonElement | undefined
    expect(paidBtn).toBeDefined()
    await act(async () => {
      paidBtn?.click()
    })
    expect(onReportPaid).toHaveBeenCalledTimes(1)
  })

  it("renders Show QR for provider and gates Confirm receipt strictly on reported_paid", async () => {
    const onConfirmReceived = vi.fn().mockResolvedValue(undefined)

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          payeeUpi="driver@ybl"
          payeeName="Karthik"
          amount={120}
          service="ride"
          isPayer={false}
          paymentStatus="pending"
          onConfirmReceived={onConfirmReceived}
        />
      )
    })

    expect(document.body.textContent).toContain("Show QR to Receive Payment")
    expect(document.body.textContent).toContain("Ask your peer to scan this QR with any UPI app")
    const pendingConfirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Confirm receipt")
    )
    expect(pendingConfirmBtn).toBeUndefined()

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          payeeUpi="driver@ybl"
          payeeName="Karthik"
          amount={120}
          service="ride"
          isPayer={false}
          paymentStatus="reported_paid"
          onConfirmReceived={onConfirmReceived}
        />
      )
    })

    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Confirm receipt")
    ) as HTMLButtonElement | undefined
    expect(confirmBtn).toBeDefined()
    await act(async () => {
      confirmBtn?.click()
    })
    expect(onConfirmReceived).toHaveBeenCalledTimes(1)
  })

  it("handles free, missing UPI, disputed, and settled modal states safely", async () => {
    await act(async () => {
      root.render(
        <UPIPaymentModal isOpen={true} onClose={() => {}} amount={0} isPayer={true} />
      )
    })
    expect(document.body.textContent).toContain("Free Student Exchange")

    await act(async () => {
      root.render(
        <UPIPaymentModal isOpen={true} onClose={() => {}} amount={100} payeeUpi={null} isPayer={false} />
      )
    })
    expect(document.body.textContent).toContain("UPI ID Required for QR")

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          amount={100}
          payeeUpi="peer@upi"
          paymentStatus="disputed"
          isPayer={true}
        />
      )
    })
    expect(document.body.textContent).toContain("Payment Disputed")

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          amount={100}
          payeeUpi="peer@upi"
          paymentStatus="settled"
          isPayer={false}
        />
      )
    })
    expect(document.body.textContent).toContain("Settled")
  })

  it("evaluates provider receive, settled, and disputed states consistently across Rent, Ride, and Carry", () => {
    const rentPendingOwner = evaluateRentalBookingState({
      status: "completed",
      renterConfirmedAt: "2026-12-19T01:00:00Z",
      ownerConfirmedAt: "2026-12-19T01:01:00Z",
      paymentStatus: "pending",
      totalPrice: 200,
      userRole: "owner",
    })
    expect(rentPendingOwner.canReceivePayment).toBe(true)
    expect(rentPendingOwner.canConfirmPaymentReceipt).toBe(false)

    const rentDisputedRenter = evaluateRentalBookingState({
      status: "completed",
      renterConfirmedAt: "2026-12-19T01:00:00Z",
      ownerConfirmedAt: "2026-12-19T01:01:00Z",
      paymentStatus: "disputed",
      totalPrice: 200,
      userRole: "renter",
    })
    expect(rentDisputedRenter.isDisputed).toBe(true)
    expect(rentDisputedRenter.canOpenUPI).toBe(false)

    const rideSettledDriver = evaluateRideBookingState({
      status: "completed",
      passengerConfirmedAt: "2026-12-19T01:00:00Z",
      driverConfirmedAt: "2026-12-19T01:01:00Z",
      paymentStatus: "settled",
      totalPrice: 80,
      userRole: "driver",
    })
    expect(rideSettledDriver.isSettled).toBe(true)
    expect(rideSettledDriver.canReceivePayment).toBe(false)
    expect(rideSettledDriver.statusBadgeText).toBe("Settled")

    const carryDisputedCarrier = evaluateCarryDeliveryState({
      requestStatus: "delivered",
      offerStatus: "accepted",
      requesterConfirmedAt: "2026-12-19T01:00:00Z",
      carrierConfirmedAt: "2026-12-19T01:01:00Z",
      paymentStatus: "disputed",
      rewardAmount: 50,
      userRole: "carrier",
    })
    expect(carryDisputedCarrier.isDisputed).toBe(true)
    expect(carryDisputedCarrier.canReceivePayment).toBe(false)
    expect(carryDisputedCarrier.canConfirmPaymentReceipt).toBe(false)
  })

  it("celebrates receipt once on live transition to settled and never replays on reopen", async () => {
    localStorage.clear()
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-live-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          depositAmount={500}
          service="rent"
          isPayer={true}
          paymentStatus="reported_paid"
        />
      )
    })
    expect(document.body.textContent).toContain("Awaiting confirmation")
    expect(hasCelebratedReceipt("user-1", "rent", "tx-live-1")).toBe(false)

    // Live update arrives while modal remains open
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-live-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          depositAmount={500}
          service="rent"
          isPayer={true}
          paymentStatus="settled"
          paymentArrangement="UPI_REF:UTR999"
        />
      )
    })
    expect(document.body.textContent).toContain("Payment complete")
    expect(document.body.textContent).toContain("ZENWAY RENT")
    expect(document.body.textContent).toContain("Paid Receipt")
    expect(document.body.textContent).toContain("TOTAL PAID")
    expect(document.body.textContent).toContain("Security Deposit (handover)")
    expect(document.body.textContent).toContain("UTR999")
    expect(document.body.textContent).not.toContain("Confirmed just now")
    expect(document.body.textContent).not.toContain("owner@upi")
    expect(hasCelebratedReceipt("user-1", "rent", "tx-live-1")).toBe(true)

    // Reopening the modal on settled must not trigger a repeated celebration
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={false}
          onClose={() => {}}
          userId="user-1"
          txId="tx-live-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          depositAmount={500}
          service="rent"
          isPayer={true}
          paymentStatus="settled"
        />
      )
    })
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-live-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          depositAmount={500}
          service="rent"
          isPayer={true}
          paymentStatus="settled"
        />
      )
    })
    expect(document.body.textContent).toContain("Payment complete")
    expect(document.body.textContent).toContain("Paid Receipt")
  })

  it("renders Paid vs Received receipts across Rent, Ride, and Carry without leaking UPI IDs or fake dates", async () => {
    await act(async () => {
      root.render(
        <PaymentReceiptView
          service="ride"
          isPayer={false}
          amount={120}
          payeeName="Rohan"
          settledAt={null}
          celebrate={false}
        />
      )
    })
    expect(document.body.textContent).toContain("ZENWAY RIDE")
    expect(document.body.textContent).toContain("Received Receipt")
    expect(document.body.textContent).toContain("TOTAL RECEIVED")
    expect(document.body.textContent).toContain("₹120")
    expect(document.body.textContent).not.toContain("Confirmed just now")
    expect(document.body.textContent).not.toContain("Date")

    await act(async () => {
      root.render(
        <PaymentReceiptView
          service="carry"
          isPayer={true}
          amount={75}
          payeeName="Meera"
          settledAt="2026-12-19T06:00:00Z"
          celebrate={false}
        />
      )
    })
    expect(document.body.textContent).toContain("ZENWAY CARRY")
    expect(document.body.textContent).toContain("Paid Receipt")
    expect(document.body.textContent).toContain("TOTAL PAID")
    expect(document.body.textContent).toContain("Date")
  })

  it("triggers onSettledRedirect only on live transition to settled, never on UPI return or reported_paid", async () => {
    const onSettledRedirect = vi.fn()
    const onReportPaid = vi.fn().mockResolvedValue(undefined)

    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-redirect-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          service="rent"
          isPayer={true}
          paymentStatus="pending"
          onReportPaid={onReportPaid}
          onSettledRedirect={onSettledRedirect}
        />
      )
    })

    // Clicking "Pay with UPI" and returning does not redirect
    const payLink = document.body.querySelector('a[href^="upi://pay?"]') as HTMLAnchorElement | null
    await act(async () => {
      payLink?.click()
    })
    expect(onSettledRedirect).not.toHaveBeenCalled()

    // Transition to reported_paid ("I've paid") does not redirect
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-redirect-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          service="rent"
          isPayer={true}
          paymentStatus="reported_paid"
          onReportPaid={onReportPaid}
          onSettledRedirect={onSettledRedirect}
        />
      )
    })
    expect(onSettledRedirect).not.toHaveBeenCalled()

    // Realtime transition to settled triggers redirect exactly once
    await act(async () => {
      root.render(
        <UPIPaymentModal
          isOpen={true}
          onClose={() => {}}
          userId="user-1"
          txId="tx-redirect-1"
          payeeUpi="owner@upi"
          payeeName="Asha Rao"
          amount={250}
          service="rent"
          isPayer={true}
          paymentStatus="settled"
          onReportPaid={onReportPaid}
          onSettledRedirect={onSettledRedirect}
        />
      )
    })
    expect(onSettledRedirect).toHaveBeenCalledTimes(1)
  })

  it("scopes pending payment resume intents by user and service and parses UTR references", () => {
    sessionStorage.clear()
    savePendingPaymentIntent("u1", "ride", "req-1")
    expect(getPendingPaymentIntent("u1", "ride")).toBe("req-1")
    expect(getPendingPaymentIntent("u1", "rent")).toBeNull()
    expect(getPendingPaymentIntent("u2", "ride")).toBeNull()

    clearPendingPaymentIntent("u1", "ride", "req-1")
    expect(getPendingPaymentIntent("u1", "ride")).toBeNull()
    expect(parseUtrReference("UPI_REF:1234567890")).toBe("1234567890")
    expect(parseUtrReference(null)).toBeNull()
  })
})
