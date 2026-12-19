import React from "react"
import { motion, useReducedMotion } from "motion/react"
import { CheckCircle2, Receipt, Sparkles } from "lucide-react"
import { ZenwayMascot } from "@/components/ui/ZenwayMascot"
import { cn } from "@/lib/utils"
import { formatReadableDateTime } from "@/utils/formatters"

export interface PaymentReceiptViewProps {
  service?: "rent" | "ride" | "carry"
  amount: number
  depositAmount?: number | null
  payeeName?: string | null
  settledAt?: string | null
  utrReference?: string | null
  celebrate?: boolean
  className?: string
}

const SERVICE_LABELS: Record<"rent" | "ride" | "carry", string> = {
  rent: "RENT",
  ride: "RIDE",
  carry: "CARRY",
}

export const PaymentReceiptView: React.FC<PaymentReceiptViewProps> = ({
  service = "rent",
  amount,
  depositAmount,
  payeeName,
  settledAt,
  utrReference,
  celebrate = false,
  className,
}) => {
  const prefersReducedMotion = useReducedMotion()
  const animateCelebration = celebrate && !prefersReducedMotion
  const numericDeposit = depositAmount == null ? 0 : Number(depositAmount)
  const hasSeparateDeposit = service === "rent" && !isNaN(numericDeposit) && numericDeposit > 0
  const formattedDate = settledAt ? formatReadableDateTime(settledAt) : "Confirmed just now"

  return (
    <div className={cn("flex w-full flex-col items-center text-center", className)}>
      {/* Happy Puppy Mascot */}
      <motion.div
        initial={animateCelebration ? { scale: 0.8, y: 8, opacity: 0 } : false}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        transition={{ duration: animateCelebration ? 0.35 : 0, ease: "easeOut" }}
        className="relative mb-2 flex items-center justify-center"
      >
        <motion.div
          animate={
            animateCelebration
              ? { y: [0, -6, 0, -3, 0], rotate: [0, -2, 2, -1, 0] }
              : undefined
          }
          transition={animateCelebration ? { duration: 0.9, ease: "easeInOut" } : undefined}
        >
          <ZenwayMascot pose="idle" size={88} />
        </motion.div>
        {celebrate && (
          <motion.span
            initial={animateCelebration ? { scale: 0, opacity: 0 } : false}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: animateCelebration ? 0.15 : 0, duration: animateCelebration ? 0.25 : 0 }}
            className="absolute -right-2 -top-1 inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300"
          >
            <Sparkles className="size-3" />
            <span>Settled</span>
          </motion.span>
        )}
      </motion.div>

      <div className="mb-1 inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="size-4" />
        <span className="text-xs font-bold uppercase tracking-wider">Payment complete</span>
      </div>

      {/* Receipt Printer Slot + Slide-out Card */}
      <div className="mt-2 w-full">
        <div
          aria-hidden="true"
          className="mx-auto h-2.5 w-[92%] rounded-full border border-border/80 bg-muted/90 shadow-inner"
        />
        <div className="-mt-1 overflow-hidden px-1 pt-0.5">
          <motion.div
            initial={animateCelebration ? { y: -44, opacity: 0 } : false}
            animate={{ y: 0, opacity: 1 }}
            transition={{
              duration: animateCelebration ? 0.45 : 0,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="relative w-full rounded-b-2xl rounded-t-md border border-t-0 border-border/80 bg-background p-4 text-left shadow-sm"
          >
            <div className="mb-3 flex items-center justify-between border-b border-dashed border-border pb-2.5">
              <div className="flex items-center gap-1.5">
                <Receipt className="size-3.5 text-primary" />
                <span className="text-xs font-bold tracking-wide text-foreground">
                  ZENWAY {SERVICE_LABELS[service]} RECEIPT
                </span>
              </div>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                Settled
              </span>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Settled Amount</span>
                <span className="font-mono text-base font-extrabold text-foreground">
                  ₹{Number(amount).toFixed(2).replace(/\.00$/, "")}
                </span>
              </div>
              {hasSeparateDeposit && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">Security Deposit (handover)</span>
                  <span className="font-mono font-medium text-foreground">₹{numericDeposit}</span>
                </div>
              )}
              {payeeName && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Peer</span>
                  <span className="max-w-[180px] truncate font-medium text-foreground">{payeeName}</span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Date</span>
                <span className="font-mono text-[11px] text-foreground">{formattedDate}</span>
              </div>
              {utrReference && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">UPI Ref</span>
                  <span className="max-w-[170px] truncate font-mono text-[11px] text-foreground">
                    {utrReference}
                  </span>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  )
}
