import * as React from "react"
import { ArrowLeft, Receipt } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/context/AuthContext"
import { useRouter } from "@/context/RouterContext"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { PaymentReceiptView } from "@/components/PaymentReceiptView"
import {
  hasCelebratedReceipt,
  markReceiptCelebrated,
  parseUtrReference,
  type PaymentService,
} from "@/utils/paymentResume"

interface LoadedReceipt {
  id: string
  service: PaymentService
  isPayer: boolean
  amount: number
  depositAmount?: number | null
  peerName?: string | null
  utrReference?: string | null
}

function isValidService(value: string | null): value is PaymentService {
  return value === "rent" || value === "ride" || value === "carry"
}

export function ReceiptPage() {
  const { user } = useAuth()
  const { queryParams, navigate } = useRouter()

  const serviceParam = queryParams.get("service")
  const idParam = queryParams.get("id")
  const celebrateParam = queryParams.get("celebrate") === "1"

  const service = isValidService(serviceParam) ? serviceParam : null
  const [receipt, setReceipt] = React.useState<LoadedReceipt | null>(null)
  const [isLoading, setIsLoading] = React.useState(true)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [shouldCelebrate, setShouldCelebrate] = React.useState(false)

  React.useEffect(() => {
    let active = true

    async function loadReceipt() {
      if (!user?.id || !service || !idParam) {
        if (active) {
          setReceipt(null)
          setErrorMessage("Receipt not found.")
          setIsLoading(false)
        }
        return
      }

      try {
        setIsLoading(true)
        setErrorMessage(null)

        if (service === "rent") {
          const { data, error } = await supabase
            .from("rental_requests")
            .select(`
              id, renter_id, total_price, deposit_amount, payment_status, payment_arrangement,
              vehicle:vehicles(title, owner_id, owner:public_profiles!vehicles_owner_id_fkey(full_name)),
              renter:public_profiles!rental_requests_renter_id_fkey(full_name)
            `)
            .eq("id", idParam)
            .maybeSingle()

          if (error) throw error
          const row = data as any
          const isParticipant = row && (row.renter_id === user.id || row.vehicle?.owner_id === user.id)
          if (!row || !isParticipant || row.payment_status !== "settled" || !(Number(row.total_price) > 0)) {
            if (active) {
              setReceipt(null)
              setErrorMessage("Settled receipt is unavailable for this booking.")
            }
            return
          }

          const isPayer = row.renter_id === user.id
          const loaded: LoadedReceipt = {
            id: row.id,
            service: "rent",
            isPayer,
            amount: Number(row.total_price),
            depositAmount: row.deposit_amount ?? null,
            peerName: isPayer
              ? (row.vehicle?.owner?.full_name || "Vehicle Owner")
              : (row.renter?.full_name || "Renter"),
            utrReference: parseUtrReference(row.payment_arrangement),
          }

          if (active) {
            setReceipt(loaded)
            if (celebrateParam && !hasCelebratedReceipt(user.id, "rent", row.id)) {
              markReceiptCelebrated(user.id, "rent", row.id)
              setShouldCelebrate(true)
            } else {
              setShouldCelebrate(false)
            }
          }
          return
        }

        if (service === "ride") {
          const { data, error } = await supabase
            .from("ride_requests")
            .select(`
              id, passenger_id, seats_requested, total_price, payment_status, payment_arrangement,
              ride:rides(driver_id, price_per_seat, driver:public_profiles!rides_driver_id_fkey(full_name)),
              passenger:public_profiles!ride_requests_passenger_id_fkey(full_name)
            `)
            .eq("id", idParam)
            .maybeSingle()

          if (error) throw error
          const row = data as any
          const isParticipant = row && (row.passenger_id === user.id || row.ride?.driver_id === user.id)
          const settledAmount = Number(row?.total_price ?? (row?.ride?.price_per_seat || 0) * (row?.seats_requested || 1))
          if (!row || !isParticipant || row.payment_status !== "settled" || !(settledAmount > 0)) {
            if (active) {
              setReceipt(null)
              setErrorMessage("Settled receipt is unavailable for this ride.")
            }
            return
          }

          const isPayer = row.passenger_id === user.id
          const loaded: LoadedReceipt = {
            id: row.id,
            service: "ride",
            isPayer,
            amount: settledAmount,
            peerName: isPayer
              ? (row.ride?.driver?.full_name || "Driver")
              : (row.passenger?.full_name || "Passenger"),
            utrReference: parseUtrReference(row.payment_arrangement),
          }

          if (active) {
            setReceipt(loaded)
            if (celebrateParam && !hasCelebratedReceipt(user.id, "ride", row.id)) {
              markReceiptCelebrated(user.id, "ride", row.id)
              setShouldCelebrate(true)
            } else {
              setShouldCelebrate(false)
            }
          }
          return
        }

        // Carry
        const { data, error } = await supabase
          .from("carry_requests")
          .select(`
            id, requester_id, reward_amount, payment_status, payment_arrangement,
            requester:public_profiles!carry_requests_requester_id_fkey(full_name),
            offers:carry_offers(carrier_id, status, carrier:public_profiles!carry_offers_carrier_id_fkey(full_name))
          `)
          .eq("id", idParam)
          .maybeSingle()

        if (error) throw error
        const row = data as any
        const acceptedOffer = Array.isArray(row?.offers)
          ? row.offers.find((o: any) => o.status === "accepted") || row.offers[0]
          : null
        const isParticipant = row && (row.requester_id === user.id || acceptedOffer?.carrier_id === user.id)
        const settledAmount = Number(row?.reward_amount)
        if (!row || !isParticipant || row.payment_status !== "settled" || !(settledAmount > 0)) {
          if (active) {
            setReceipt(null)
            setErrorMessage("Settled receipt is unavailable for this delivery.")
          }
          return
        }

        const isPayer = row.requester_id === user.id
        const loaded: LoadedReceipt = {
          id: row.id,
          service: "carry",
          isPayer,
          amount: settledAmount,
          peerName: isPayer
            ? (acceptedOffer?.carrier?.full_name || "Carrier")
            : (row.requester?.full_name || "Sender"),
          utrReference: parseUtrReference(row.payment_arrangement),
        }

        if (active) {
          setReceipt(loaded)
          if (celebrateParam && !hasCelebratedReceipt(user.id, "carry", row.id)) {
            markReceiptCelebrated(user.id, "carry", row.id)
            setShouldCelebrate(true)
          } else {
            setShouldCelebrate(false)
          }
        }
      } catch (err: any) {
        if (active) {
          setReceipt(null)
          setErrorMessage(err?.message || "Failed to load receipt.")
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }

    void loadReceipt()
    return () => {
      active = false
    }
  }, [user?.id, service, idParam, celebrateParam])

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center space-y-5 py-2">
      <div className="flex w-full items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => navigate("/activity")}
          className="gap-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <ArrowLeft className="size-3.5" />
          <span>Back to Activity</span>
        </Button>
        {receipt && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate(`/${receipt.service}`)}
            className="gap-1.5 text-xs cursor-pointer"
          >
            <Receipt className="size-3.5" />
            <span>Open {receipt.service}</span>
          </Button>
        )}
      </div>

      {isLoading ? (
        <Card className="w-full rounded-3xl border border-border/80 bg-card p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 size-16 animate-pulse rounded-full bg-muted/60" />
          <div className="mx-auto mb-2 h-4 w-32 animate-pulse rounded bg-muted/60" />
          <div className="h-44 w-full animate-pulse rounded-2xl bg-muted/40" />
        </Card>
      ) : errorMessage || !receipt ? (
        <Card className="w-full rounded-3xl border border-border/80 bg-card p-6 text-center shadow-sm space-y-3">
          <p className="text-sm font-semibold text-foreground">{errorMessage || "Receipt unavailable"}</p>
          <Button type="button" onClick={() => navigate("/activity")} className="w-full rounded-2xl cursor-pointer">
            Go to Activity
          </Button>
        </Card>
      ) : (
        <Card className="w-full rounded-3xl border border-border/80 bg-card p-5 sm:p-6 shadow-md">
          <PaymentReceiptView
            service={receipt.service}
            isPayer={receipt.isPayer}
            amount={receipt.amount}
            depositAmount={receipt.depositAmount}
            payeeName={receipt.peerName}
            settledAt={null}
            utrReference={receipt.utrReference}
            celebrate={shouldCelebrate}
          />
        </Card>
      )}
    </div>
  )
}
