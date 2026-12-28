import { ShieldCheck } from "lucide-react"
import { determineRequiredCategory, type VehicleForEligibility } from "@/utils/renterEligibility"

interface RentalLicenceHandoffProps {
  vehicle: VehicleForEligibility | null | undefined
  role: "owner" | "renter"
}

/** Handover guidance only: never overrides the authoritative booking gate. */
export function RentalLicenceHandoff({ vehicle, role }: RentalLicenceHandoffProps) {
  if (!vehicle) return null
  const { requiredCategory } = determineRequiredCategory(vehicle)
  if (requiredCategory === "EXEMPT") return null
  const category = requiredCategory === "MCWOG_OR_MCWG" ? "MCWOG or MCWG" : requiredCategory
  const unresolved = requiredCategory === "UNRESOLVED"
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-foreground">
      <ShieldCheck className="size-4 shrink-0 text-amber-700 dark:text-amber-300 mt-0.5" aria-hidden />
      <div className="space-y-1">
        <p className="font-semibold">Licence check at handover</p>
        <p className="leading-relaxed">
          {unresolved
            ? "This vehicle’s licence classification needs review. Contact support before handing over or using the vehicle."
            : role === "owner"
              ? `Before handing over the keys, ask the renter to show their valid driving licence with the required ${category} category. If details do not match, do not hand over; use the booking’s support or dispute options.`
              : `Bring your valid driving licence with the required ${category} category to show the owner at handover. If it is no longer valid, do not take the vehicle.`}
        </p>
        {!unresolved && <p className="text-muted-foreground">Do not send licence document copies through chat.</p>}
      </div>
    </div>
  )
}
