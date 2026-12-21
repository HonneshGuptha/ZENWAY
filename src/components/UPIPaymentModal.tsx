import React from "react"
import QRCode from "react-qr-code"
import { motion } from "motion/react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { PaymentReceiptView } from "@/components/PaymentReceiptView"
import {
  hasCelebratedReceipt,
  markReceiptCelebrated,
  parseUtrReference,
  type PaymentService,
} from "@/utils/paymentResume"
import {
  AlertCircle,
  CheckCircle2,
  QrCode,
  Banknote,
  Wallet,
  ExternalLink,
  ShieldCheck,
  Send,
  Loader2,
  ChevronDown,
  Copy,
  Check,
  Smartphone,
} from "lucide-react"

export interface UPIPaymentModalProps {
  isOpen: boolean
  onClose: () => void
  userId?: string | null
  payeeUpi?: string | null
  payeeName?: string | null
  amount?: number | null
  depositAmount?: number | null
  txId?: string | null
  service?: PaymentService
  isPayer?: boolean
  paymentStatus?: string | null
  settledAt?: string | null
  paymentArrangement?: string | null
  onOpenUpiApp?: () => void
  onReportPaid?: (utr?: string) => Promise<void>
  onConfirmReceived?: () => Promise<void>
  onSettledRedirect?: () => void
}

export const UPIPaymentModal: React.FC<UPIPaymentModalProps> = ({
  isOpen,
  onClose,
  userId,
  payeeUpi,
  payeeName = "Student Peer",
  amount,
  depositAmount,
  txId,
  service = "rent",
  isPayer = false,
  paymentStatus,
  settledAt,
  paymentArrangement,
  onOpenUpiApp,
  onReportPaid,
  onConfirmReceived,
  onSettledRedirect,
}) => {
  const dialogRef = React.useRef<HTMLDivElement>(null)
  const [utrRef, setUtrRef] = React.useState("")
  const [isSubmittingReport, setIsSubmittingReport] = React.useState(false)
  const [isConfirmingReceipt, setIsConfirmingReceipt] = React.useState(false)
  const [hasReportedInModal, setHasReportedInModal] = React.useState(false)
  const [showQrOnPayer, setShowQrOnPayer] = React.useState(false)
  const [hasLaunchedUpi, setHasLaunchedUpi] = React.useState(false)
  const [copiedUpi, setCopiedUpi] = React.useState(false)
  const [shouldCelebrate, setShouldCelebrate] = React.useState(false)

  const numericAmount = amount == null ? 0 : Number(amount)
  const numericDeposit = depositAmount == null ? 0 : Number(depositAmount)
  const hasSeparateDeposit = service === "rent" && !isNaN(numericDeposit) && numericDeposit > 0
  const isZeroAmount = isNaN(numericAmount) || numericAmount <= 0
  const cleanUpi = payeeUpi ? payeeUpi.trim() : ""
  const isUpiMissing = !cleanUpi
  const isSettled = paymentStatus === "settled"
  const isReported = hasReportedInModal || paymentStatus === "reported_paid"
  const isDisputed = paymentStatus === "disputed"

  const onSettledRedirectRef = React.useRef(onSettledRedirect)
  React.useEffect(() => {
    onSettledRedirectRef.current = onSettledRedirect
  }, [onSettledRedirect])

  const prevLiveStatusRef = React.useRef<string | null | undefined>(paymentStatus)
  React.useEffect(() => {
    const prev = prevLiveStatusRef.current
    prevLiveStatusRef.current = paymentStatus
    if (
      onSettledRedirectRef.current &&
      isOpen &&
      !isZeroAmount &&
      txId &&
      paymentStatus === "settled" &&
      prev !== "settled"
    ) {
      onSettledRedirectRef.current()
    }
  }, [isOpen, isZeroAmount, txId, paymentStatus])

  // Trigger the celebration only once on the first live transition into settled for a paid transaction
  const [prevPaymentStatus, setPrevPaymentStatus] = React.useState<string | null | undefined>(paymentStatus)
  if (paymentStatus !== prevPaymentStatus) {
    setPrevPaymentStatus(paymentStatus)
    if (!onSettledRedirect && isOpen && !isZeroAmount && txId && paymentStatus === "settled" && prevPaymentStatus !== "settled") {
      const uid = userId || "anon"
      if (!hasCelebratedReceipt(uid, service, txId)) {
        markReceiptCelebrated(uid, service, txId)
        setShouldCelebrate(true)
      }
    }
  }

  const handleClose = () => {
    setUtrRef("")
    setHasReportedInModal(false)
    setShowQrOnPayer(false)
    setHasLaunchedUpi(false)
    setCopiedUpi(false)
    setShouldCelebrate(false)
    onClose()
  }

  const upiString = `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent((payeeName || "ZENWAY").trim())}&am=${Number(numericAmount).toFixed(2)}&cu=INR`

  const handleCopyUpi = async () => {
    if (!cleanUpi || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(cleanUpi)
      setCopiedUpi(true)
      window.setTimeout(() => setCopiedUpi(false), 2000)
    } catch {
      // Clipboard write may be blocked in restricted contexts
    }
  }

  const handleReportPaidClick = async () => {
    if (!onReportPaid || isSubmittingReport || isReported || isSettled || isDisputed) return
    try {
      setIsSubmittingReport(true)
      await onReportPaid(utrRef.trim() || undefined)
      setHasReportedInModal(true)
    } finally {
      setIsSubmittingReport(false)
    }
  }

  const handleConfirmReceiptClick = async () => {
    if (!onConfirmReceived || isConfirmingReceipt || isSettled || isDisputed) return
    try {
      setIsConfirmingReceipt(true)
      await onConfirmReceived()
    } finally {
      setIsConfirmingReceipt(false)
    }
  }

  const modalTitle = isSettled ? "Payment complete" : isPayer ? "Pay with UPI" : "Receive payment"
  const parsedUtr = parseUtrReference(paymentArrangement) || (utrRef.trim() || null)

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        ref={dialogRef}
        initialFocus={dialogRef}
        finalFocus
        className="flex max-h-[calc(100dvh-2rem)] flex-col items-center gap-0 overflow-y-auto rounded-3xl bg-card p-6 text-center text-card-foreground sm:p-7"
      >
        <DialogTitle className="sr-only">{modalTitle}</DialogTitle>

        {!isSettled && (
          <div className="relative mb-3 flex size-14 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/20 via-emerald-500/10 to-transparent shadow-md">
            <div className="flex size-9 items-center justify-center rounded-xl bg-background/90 shadow-xs backdrop-blur-xs">
              <Wallet className="size-5 stroke-[2.2] text-emerald-600 dark:text-emerald-400" />
            </div>
          </div>
        )}

        {/* EDGE CASE 1: Zero Amount (Free Exchange) */}
        {isZeroAmount ? (
          <div className="my-2 flex w-full flex-col items-center">
            <div className="mb-2 flex size-12 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="size-6" />
            </div>
            <h2 className="mb-1 text-3xl font-extrabold text-foreground">₹0</h2>
            <p className="mb-4 text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
              Free Student Exchange
            </p>
            <div className="mb-5 w-full rounded-2xl border border-border/60 bg-muted/40 p-4 text-center text-xs text-muted-foreground">
              This exchange is free. No payment required.
            </div>
          </div>
        ) : isDisputed ? (
          /* EDGE CASE 2: Disputed */
          <div className="my-2 flex w-full flex-col items-center">
            <div className="mb-2 flex size-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <AlertCircle className="size-6" />
            </div>
            <h2 className="mb-1 text-3xl font-extrabold text-foreground">₹{numericAmount}</h2>
            <p className="mb-4 text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
              Payment Disputed
            </p>
            <div className="mb-5 w-full rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4 text-center text-xs font-medium text-amber-700 dark:text-amber-300">
              Payment actions are paused while this transaction is under dispute review.
            </div>
          </div>
        ) : isSettled ? (
          /* SETTLED: Happy Puppy Mascot + Payment Complete + Receipt Slide-out */
          <div className="mb-4 w-full">
            <PaymentReceiptView
              service={service}
              isPayer={isPayer}
              amount={numericAmount}
              depositAmount={depositAmount}
              payeeName={payeeName}
              settledAt={settledAt}
              utrReference={parsedUtr}
              celebrate={shouldCelebrate}
            />
          </div>
        ) : isUpiMissing ? (
          /* EDGE CASE 3: Missing UPI ID */
          <div className="my-2 flex w-full flex-col items-center">
            <div className="mb-2 flex size-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Banknote className="size-6" />
            </div>
            <h2 className="mb-1 text-3xl font-extrabold text-foreground">₹{numericAmount}</h2>
            <p className="mb-4 text-xs text-muted-foreground">
              {isPayer ? "Cash Settlement" : "UPI ID Required for QR"}
            </p>
            <div className="mb-4 w-full rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4 text-center text-xs font-medium text-amber-700 dark:text-amber-300">
              {isPayer
                ? "Peer has not linked a UPI ID. Please settle in cash at meetup."
                : "Link your UPI ID on your Profile to show a payment QR, or settle in cash at meetup."}
            </div>
            {isPayer && onReportPaid && (
              <div className="mb-3 w-full space-y-2 rounded-2xl border border-border/80 bg-card p-3 text-left">
                <button
                  type="button"
                  onClick={handleReportPaidClick}
                  disabled={isReported || isSubmittingReport}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:opacity-50"
                >
                  {isSubmittingReport ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : isReported ? (
                    <CheckCircle2 className="size-3.5 text-white" />
                  ) : (
                    <Send className="size-3" />
                  )}
                  <span>{isReported ? "Awaiting confirmation" : "I've paid"}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* STANDARD CASE: Valid Amount & Linked UPI */
          <div className="flex w-full flex-col items-center">
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <QrCode className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{isPayer ? "Pay with UPI" : "Show QR to Receive Payment"}</span>
            </div>
            <h2 className="mb-1 text-3xl font-extrabold text-foreground">
              ₹{numericAmount}
            </h2>
            {hasSeparateDeposit && (
              <p className="mb-2 text-[11px] font-medium text-muted-foreground">
                Refundable security deposit ₹{numericDeposit} is settled separately at handover.
              </p>
            )}

            {/* Payee Details */}
            <div className="mb-3 w-full space-y-1.5 rounded-2xl border border-border/60 bg-muted/40 p-3 text-left text-xs">
              <div className="flex items-center justify-between text-muted-foreground">
                <span>Recipient:</span>
                <span className="max-w-[170px] truncate font-semibold text-foreground">{payeeName}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span>UPI ID:</span>
                <div className="flex items-center gap-1.5">
                  <span className="max-w-[150px] truncate font-mono text-[11px] text-foreground">{cleanUpi}</span>
                  <button
                    type="button"
                    onClick={handleCopyUpi}
                    aria-label="Copy UPI ID"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground hover:bg-muted"
                  >
                    {copiedUpi ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
                    <span>{copiedUpi ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            </div>

            {isPayer ? (
              isReported ? (
                <div className="mb-3 flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="size-4 shrink-0" />
                  <span>Awaiting confirmation from {payeeName}</span>
                </div>
              ) : (
                <>
                  {/* Primary Payer Action: Pay with UPI */}
                  <a
                    href={upiString}
                    onClick={() => {
                      setHasLaunchedUpi(true)
                      onOpenUpiApp?.()
                    }}
                    className="mb-2.5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Wallet className="size-4" />
                    <span>Pay with UPI</span>
                    <ExternalLink className="size-3.5" />
                  </a>

                  {hasLaunchedUpi && (
                    <p className="mb-2.5 w-full rounded-xl border border-border/70 bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
                      If no UPI app opened on this device, expand &ldquo;Pay from another device&rdquo; below or copy the UPI ID.
                    </p>
                  )}

                  {/* Secondary Payer Option: Pay from another device (QR) */}
                  <div className="mb-3 w-full rounded-2xl border border-border/70 bg-muted/30">
                    <button
                      type="button"
                      aria-expanded={showQrOnPayer}
                      onClick={() => setShowQrOnPayer((prev) => !prev)}
                      className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-xs font-semibold text-foreground"
                    >
                      <span className="flex items-center gap-1.5">
                        <Smartphone className="size-3.5 text-muted-foreground" />
                        <span>Pay from another device</span>
                      </span>
                      <ChevronDown
                        className={`size-4 text-muted-foreground transition-transform ${showQrOnPayer ? "rotate-180" : ""}`}
                      />
                    </button>
                    {showQrOnPayer && (
                      <div className="flex flex-col items-center border-t border-border/50 px-3 pb-3 pt-3">
                        <div className="mb-1.5 flex items-center justify-center rounded-2xl border border-border/70 bg-white p-3 shadow-sm">
                          <QRCode key={upiString} value={upiString} size={168} />
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Scan with GPay, PhonePe, or Paytm on another phone
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )
            ) : (
              /* Provider Mode: Show QR directly */
              <div className="mb-3 flex w-full flex-col items-center">
                <div className="mb-2 flex items-center justify-center rounded-2xl border border-border/70 bg-white p-3 shadow-md">
                  <QRCode key={upiString} value={upiString} size={180} />
                </div>
                <p className="text-xs text-muted-foreground">
                  Ask your peer to scan this QR with any UPI app
                </p>
              </div>
            )}

            {/* Essential non-proof notice */}
            {!(isPayer && isReported) && (
              <div className="mb-3 w-full rounded-xl border border-amber-500/20 bg-amber-500/10 p-2.5 text-left">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <p className="text-[11px] font-medium leading-relaxed text-amber-700 dark:text-amber-300">
                    {isPayer
                      ? "Opening a UPI app or scanning a QR does not mark payment settled. Tap \"I've paid\" after transferring."
                      : "Showing this QR does not verify payment. Confirm receipt only after checking your UPI app."}
                  </p>
                </div>
              </div>
            )}

            {/* Payer Action: Explicit I've paid */}
            {isPayer && onReportPaid && !isReported && (
              <div className="mb-3 w-full space-y-2 rounded-2xl border border-border/80 bg-card p-3 text-left">
                <span className="text-xs font-semibold text-foreground">Completed your transfer?</span>
                <input
                  type="text"
                  placeholder="UPI Ref / UTR (optional)"
                  value={utrRef}
                  onChange={(e) => setUtrRef(e.target.value)}
                  disabled={isSubmittingReport}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 outline-none focus:ring-1 focus:ring-primary"
                />
                <button
                  type="button"
                  onClick={handleReportPaidClick}
                  disabled={isSubmittingReport}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {isSubmittingReport ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Send className="size-3" />
                  )}
                  <span>I&apos;ve paid</span>
                </button>
              </div>
            )}

            {/* Provider Action: Confirm receipt (only after payer reported payment) */}
            {!isPayer && paymentStatus === "reported_paid" && onConfirmReceived && (
              <div className="mb-3 w-full rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-left">
                <p className="mb-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                  Peer reported sending ₹{numericAmount}. Verify in your UPI app before confirming.
                </p>
                <button
                  type="button"
                  onClick={handleConfirmReceiptClick}
                  disabled={isConfirmingReceipt}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:opacity-50"
                >
                  {isConfirmingReceipt ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-3.5" />
                  )}
                  <span>Confirm receipt</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Secondary Close Button */}
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={handleClose}
          type="button"
          className="mt-1 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-border bg-secondary px-4 py-2.5 text-sm font-semibold text-secondary-foreground transition-all hover:bg-secondary/80 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ShieldCheck className="size-4" />
          <span>Close</span>
        </motion.button>
      </DialogContent>
    </Dialog>
  )
}

export default UPIPaymentModal
