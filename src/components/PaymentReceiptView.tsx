import React from "react"
import { motion, useReducedMotion } from "motion/react"
import { CheckCircle2, Sparkles } from "lucide-react"
import { ZenwayMascot } from "@/components/ui/ZenwayMascot"
import { cn } from "@/lib/utils"
import { formatReadableDateTime } from "@/utils/formatters"

export interface PaymentReceiptViewProps {
  service?: "rent" | "ride" | "carry"
  isPayer?: boolean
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

const STEPPED_FEED_Y = ["0%", "-92%", "-70%", "-70%", "-42%", "-42%", "-16%", "-16%", "0%"]
const STEPPED_FEED_TIMES = [0, 0.01, 0.24, 0.32, 0.54, 0.62, 0.82, 0.89, 1]

const SERRATED_TOOTH_COUNT = 40
const SERRATED_PATH = (() => {
  const width = 400
  const height = 6
  const step = width / (SERRATED_TOOTH_COUNT * 2)
  let d = `M 0 0 L ${width} 0 L ${width} ${height}`
  for (let i = SERRATED_TOOTH_COUNT * 2 - 1; i >= 0; i -= 1) {
    const x = (i * step).toFixed(2)
    const y = i % 2 === 0 ? height : 0
    d += ` L ${x} ${y}`
  }
  return `${d} Z`
})()

export const PaymentReceiptView: React.FC<PaymentReceiptViewProps> = ({
  service = "rent",
  isPayer = true,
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
  const formattedDate = settledAt ? formatReadableDateTime(settledAt) : null
  const receiptTitle = isPayer ? "Paid Receipt" : "Received Receipt"
  const totalLabel = isPayer ? "TOTAL PAID" : "TOTAL RECEIVED"
  const formattedAmount = Number(amount).toFixed(2).replace(/\.00$/, "")

  return (
    <div className={cn("flex w-full flex-col items-center text-center", className)}>
      {/* Approved Standing Zen Mascot */}
      <motion.div
        initial={animateCelebration ? { scale: 0.86, y: 8, opacity: 0 } : false}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        transition={{ duration: animateCelebration ? 0.3 : 0, ease: "easeOut" }}
        className="relative mb-2 flex items-center justify-center"
      >
        <motion.div
          animate={
            animateCelebration
              ? { y: [0, -5, 0, -2, 0], rotate: [0, -1.5, 1.5, -0.5, 0] }
              : undefined
          }
          transition={animateCelebration ? { duration: 0.85, ease: "easeInOut" } : undefined}
        >
          <ZenwayMascot pose="standing" size={88} />
        </motion.div>
        {celebrate && (
          <motion.span
            initial={animateCelebration ? { scale: 0, opacity: 0 } : false}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: animateCelebration ? 0.12 : 0, duration: animateCelebration ? 0.22 : 0 }}
            className="absolute -right-2 -top-1 inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300"
          >
            <Sparkles className="size-3" />
            <span>Settled</span>
          </motion.span>
        )}
      </motion.div>

      <div className="mb-2 inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="size-4" />
        <span className="text-xs font-bold uppercase tracking-wider">Payment complete</span>
      </div>

      {/* Thermal Printer Slot + Slide-out Serrated Receipt */}
      <div className="w-full">
        <div
          aria-hidden="true"
          className="relative z-20 mx-auto flex h-3.5 w-[94%] items-center justify-center rounded-full border border-border/90 bg-[#141413] px-3 shadow-inner dark:bg-[#09090B]"
        >
          <div className="h-1.5 w-full rounded-full bg-black/80 shadow-[inset_0_2px_4px_rgba(0,0,0,0.9)]" />
        </div>

        <div className="relative -mt-1.5 overflow-hidden px-2.5 pt-0.5 pb-2">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-3 top-0 z-10 h-2 bg-black/25 blur-[4px]"
          />

          <motion.div
            initial={animateCelebration ? { y: "-92%", opacity: 0.4 } : false}
            animate={
              animateCelebration
                ? { y: STEPPED_FEED_Y, opacity: 1 }
                : { y: "0%", opacity: 1 }
            }
            transition={
              animateCelebration
                ? {
                    y: {
                      duration: 0.95,
                      ease: "linear",
                      times: STEPPED_FEED_TIMES,
                    },
                    opacity: { duration: 0.16, ease: "easeOut" },
                  }
                : { duration: 0 }
            }
            className="relative w-full drop-shadow-[0_10px_18px_rgba(20,20,19,0.16)]"
          >
            <article className="w-full rounded-t-sm border-x border-t border-black/10 bg-[#FAF6EE] px-4 pt-4 pb-3.5 text-left font-mono text-[#141413]">
              {/* Receipt Header with Official ZENWAY Mark */}
              <div className="mb-3 flex items-center justify-between gap-2 border-b border-dashed border-black/20 pb-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <svg
                    viewBox="0 0 40 40"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                    className="size-5 shrink-0"
                  >
                    <path d="M6 8H22L17 14.5H6V8Z" fill="#141413" />
                    <path d="M25.5 8H34L20 25.5H34V32H6L25.5 8Z" fill="#141413" />
                    <circle cx="8.5" cy="21" r="3" fill="#EA2E00" />
                  </svg>
                  <div className="min-w-0">
                    <div className="truncate text-[11px] font-bold tracking-wider text-[#141413]">
                      ZENWAY {SERVICE_LABELS[service]}
                    </div>
                    <div className="truncate text-[10px] uppercase tracking-wide text-[#57534E]">
                      {receiptTitle}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-[#9DBDB8] bg-[#9DBDB8]/30 px-2 py-0.5 text-[10px] font-bold uppercase text-[#141413]">
                  Settled
                </span>
              </div>

              {/* Settlement Breakdown */}
              <div className="space-y-1.5 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#57534E]">
                    {totalLabel}
                  </span>
                  <span className="text-base font-extrabold tabular-nums text-[#141413]">
                    ₹{formattedAmount}
                  </span>
                </div>

                {hasSeparateDeposit && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#57534E]">Security Deposit (handover)</span>
                    <span className="font-semibold tabular-nums text-[#141413]">
                      ₹{numericDeposit}
                    </span>
                  </div>
                )}

                {payeeName && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#57534E]">Peer</span>
                    <span className="max-w-[175px] truncate font-semibold text-[#141413]">
                      {payeeName}
                    </span>
                  </div>
                )}

                {formattedDate && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#57534E]">Date</span>
                    <span className="tabular-nums text-[#141413]">{formattedDate}</span>
                  </div>
                )}

                {utrReference && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#57534E]">UPI Ref</span>
                    <span className="max-w-[170px] truncate text-[#141413]">
                      {utrReference}
                    </span>
                  </div>
                )}
              </div>
            </article>

            {/* 40-tooth SVG Serrated Paper Edge */}
            <svg
              aria-hidden="true"
              className="block h-[6px] w-full"
              viewBox="0 0 400 6"
              preserveAspectRatio="none"
            >
              <path d={SERRATED_PATH} fill="#FAF6EE" />
            </svg>
          </motion.div>
        </div>
      </div>
    </div>
  )
}
