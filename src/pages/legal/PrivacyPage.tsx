import { motion } from "motion/react"
import { useRouter } from "@/context/RouterContext"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Shield, ArrowLeft } from "lucide-react"
import { pageTransitionVariants } from "@/lib/motion"

export function PrivacyPage() {
  const { navigate } = useRouter()

  return (
    <motion.div
      variants={pageTransitionVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="max-w-4xl mx-auto space-y-6 pt-4 pb-12"
    >
      <div className="flex items-center justify-between pb-3 border-b border-border/80">
        <div className="flex items-center gap-2">
          <Shield className="size-6 text-emerald-600 dark:text-emerald-400" />
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Privacy Policy & Data Security
          </h1>
        </div>
        <Button variant="ghost" size="sm" onClick={() => navigate("/")} className="gap-1.5 text-xs cursor-pointer">
          <ArrowLeft className="size-3.5" />
          <span>Back to Campus</span>
        </Button>
      </div>

      <Card className="border-border/80 shadow-xs">
        <CardContent className="p-5 sm:p-8 space-y-6 text-sm text-muted-foreground leading-relaxed">
          <section className="space-y-2">
            <h2 className="text-sm font-bold text-foreground">1. Student ID & Credential Privacy</h2>
            <p>
              Student identity, driving licence and vehicle compliance documents are uploaded to private Supabase Storage buckets for verification. Access is limited to the submitting account where permitted and authorized administrators reviewing the relevant submission. Public listings do not include private document files.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-foreground">2. Communication & Contact Revelation</h2>
            <p>
              The student directory is restricted to authenticated permitted viewers. Phone and email handoff details are fetched for authorized, currently verified participants after a request is accepted. The app uses database authorization, not public contact listings. Some completed exchanges retain authorized contact access for coordination; UPI details are available to eligible participants for outstanding settlement. WhatsApp, calling and email open external apps only when selected.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-foreground">3. Location Information & Maps</h2>
            <p>
              Pickup and drop-off locations support map and route displays using OpenStreetMap and OSRM. During an eligible rental, the renter can explicitly choose Start Sharing, subject to the browser location permission. The feature stores the latest position, accuracy and update time, not a route history. The authorized booking owner can view the latest fix while the sharing window remains valid. Stop Sharing, cancellation, return confirmation, the scheduled end, or stale updates end access; expired records are removed by the location service cleanup. The app does not start background GPS when a renter has not opted in.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-foreground">4. Row Level Security (RLS)</h2>
            <p>
              Database row-level policies, restricted views, and server procedures enforce access to profiles, bookings, payments and verification data. ZENWAY uses Supabase for authentication, database, storage and realtime services, and Vercel for web hosting.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-foreground">5. Account and Privacy Questions</h2>
            <p>Use the support page to ask about your data, request a correction or raise a privacy concern. Do not include passwords, licence numbers or document images in ordinary email. Support may need to verify the account before addressing a request.</p>
            <Button variant="outline" size="sm" onClick={() => navigate("/contact")}>Contact ZENWAY Support</Button>
          </section>
        </CardContent>
      </Card>
    </motion.div>
  )
}
