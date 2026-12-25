import { ArrowLeft, ArrowRight, CheckCircle2, Clock, CreditCard, Navigation } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { serviceStage, type ServiceLifecycle, type ServiceKind } from "@/utils/serviceWorkspace"

const names = { rent: "Rental", ride: "Ride", carry: "Delivery" }
const labels = { requested: "Request pending", confirmed: "Booking confirmed", in_service: "Service in progress", payment: "Settlement pending", closed: "Service closed" }

export function ServiceWorkspaceHeader({ service, record, title, role, onBack, onHistory }: {
  service: ServiceKind; record?: ServiceLifecycle; title?: string; role?: string; onBack: () => void; onHistory: () => void
}) {
  const stage = record ? serviceStage(record) : null
  const steps = [
    { label: "Booking", icon: Clock },
    { label: "Service", icon: Navigation },
    { label: "Payment", icon: CreditCard },
    { label: "Closed", icon: CheckCircle2 },
  ]
  const activeStep = stage === "closed" ? 3 : stage === "payment" ? 2 : stage === "in_service" ? 1 : 0
  const cancelled = record?.status === "cancelled" || record?.status === "rejected"
  return (
    <section className="space-y-4">
      <Button variant="ghost" onClick={stage === "closed" ? onHistory : onBack} className="gap-2 px-0">
        <ArrowLeft className="size-4" /> {stage === "closed" ? "Back to Activity" : `Back to my ${service === "carry" ? "deliveries" : service === "rent" ? "rentals" : "rides"}`}
      </Button>
      <div className="rounded-2xl border border-border bg-card p-5 sm:p-7 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">{names[service]} workspace {role ? `· ${role}` : ""}</p>
          <h1 className="text-2xl sm:text-3xl font-semibold mt-1">{title || `${names[service]} booking`}</h1>
          {stage && <p className="mt-2 text-sm text-muted-foreground">{cancelled ? "Booking ended" : record?.paymentStatus === "disputed" ? "Payment disputed" : labels[stage]}</p>}
        </div>
        {stage && !cancelled && (
          <ol aria-label="Service progress" className="grid grid-cols-4 gap-2">
            {steps.map(({ label, icon: Icon }, index) => <li key={label} aria-current={index === activeStep ? "step" : undefined} className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] sm:text-xs text-center ${index === activeStep ? "border-primary bg-primary/10 text-foreground font-semibold" : index < activeStep ? "border-border text-foreground" : "border-border/50 text-muted-foreground"}`}>
              <Icon className="size-4" />{label}
            </li>)}
          </ol>
        )}
        {stage === "payment" && <p className="text-sm text-muted-foreground">The service is complete. Finish settlement here; this booking stays in your current services until payment is resolved.</p>}
        {stage === "closed" && <Button variant="outline" onClick={onHistory}>View Activity history</Button>}
      </div>
    </section>
  )
}

export function ServiceWorkspaceLink({ title, subtitle, record, onOpen }: { title: string; subtitle?: string; record: ServiceLifecycle; onOpen: () => void }) {
  const stage = serviceStage(record)
  return <Card className="p-4 flex flex-col gap-3">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0"><h3 className="font-semibold text-sm">{title}</h3>{subtitle && <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>}</div>
      <span className="text-xs font-semibold shrink-0 text-primary">{record.paymentStatus === "disputed" ? "Disputed" : labels[stage]}</span>
    </div>
    <Button onClick={onOpen} className="w-full justify-between min-h-11">Open service <ArrowRight className="size-4" /></Button>
  </Card>
}
