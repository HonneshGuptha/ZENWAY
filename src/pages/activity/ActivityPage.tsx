import * as React from "react"
import { motion } from "motion/react"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/context/AuthContext"
import { useRouter } from "@/context/RouterContext"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { StatusBadge } from "@/components/ui/StatusBadge"
import { isOperationalService, serviceWorkspaceUrl } from "@/utils/serviceWorkspace"
import { EmptyState } from "@/components/ui/EmptyState"
import {
  Activity,
  KeyRound,
  Car,
  Package,
  Clock,
  RefreshCw,
  Loader2,
  ArrowRight,
  Receipt,
} from "lucide-react"
import { toast } from "sonner"
import { pageTransitionVariants } from "@/lib/motion"

interface UnifiedActivityItem {
  id: string
  service: "rent" | "ride" | "carry"
  bookingId?: string
  role: "customer" | "provider"
  title: string
  subtitle: string
  status: string
  paymentStatus?: string | null
  paymentArrangement?: string | null
  settledAt?: string | null
  depositAmount?: number | null
  peerName?: string | null
  amount: number | null
  timestamp: string
  rawItem: any
}

export function ActivityPage() {
  const { user, isVerified } = useAuth()
  const userId = user?.id
  const { navigate } = useRouter()

  const [activeService, setActiveService] = React.useState<"all" | "rent" | "ride" | "carry">("all")
  const [activeRole, setActiveRole] = React.useState<"all" | "customer" | "provider">("all")
  const [activities, setActivities] = React.useState<UnifiedActivityItem[]>([])
  const [isLoading, setIsLoading] = React.useState(true)
  const [fetchError, setFetchError] = React.useState<string | null>(null)

  const activityFeedRequest = React.useRef(0)
  const fetchAllActivities = React.useCallback(async (background = false) => {
    if (!user) return
    const request = ++activityFeedRequest.current
    try {
      const list: UnifiedActivityItem[] = []

      // Run independent service queries concurrently (2 hops max instead of 8 sequential)
      const [
        rentCustomerRes,
        myVehiclesRes,
        ridePassengerRes,
        ridesDriverRes,
        carryCustomerRes,
        carryCarrierRes,
      ] = await Promise.all([
        supabase
          .from("rental_requests")
          .select(`
            id, start_time, end_time, total_price, deposit_amount, status, payment_status, payment_arrangement, created_at, updated_at,
            vehicle:vehicles(title, pickup_location)
          `)
          .eq("renter_id", user.id),
        supabase
          .from("vehicles")
          .select("id")
          .eq("owner_id", user.id),
        supabase
          .from("ride_requests")
          .select(`
            id, seats_requested, total_price, status, payment_status, payment_arrangement, created_at, updated_at,
            ride:rides(origin_name, destination_name, price_per_seat)
          `)
          .eq("passenger_id", user.id),
        supabase
          .from("rides")
          .select("id, origin_name, destination_name, departure_time, price_per_seat, status, created_at")
          .eq("driver_id", user.id),
        supabase
          .from("carry_requests")
          .select("id, item_title, pickup_location, delivery_location, reward_amount, status, payment_status, payment_arrangement, created_at, updated_at")
          .eq("requester_id", user.id),
        supabase
          .from("carry_offers")
          .select(`
            id, request_id, status, created_at,
            request:carry_requests!carry_offers_request_id_fkey(item_title, pickup_location, delivery_location, reward_amount, status, payment_status, payment_arrangement, updated_at)
          `)
          .eq("carrier_id", user.id),
      ])

      if (rentCustomerRes.error) throw rentCustomerRes.error
      if (myVehiclesRes.error) throw myVehiclesRes.error
      if (ridePassengerRes.error) throw ridePassengerRes.error
      if (ridesDriverRes.error) throw ridesDriverRes.error
      if (carryCustomerRes.error) throw carryCustomerRes.error
      if (carryCarrierRes.error) throw carryCarrierRes.error

      const myVehIds = (myVehiclesRes.data || []).map((v) => v.id)
      const ridesAsDriver = ridesDriverRes.data
      const driverRideIds = (ridesAsDriver || []).map((r) => r.id)

      const [rentOwnerRes, driverBookingsRes] = await Promise.all([
        myVehIds.length > 0
          ? supabase
              .from("rental_requests")
              .select(`
                id, start_time, end_time, total_price, deposit_amount, status, payment_status, payment_arrangement, created_at, updated_at,
                vehicle:vehicles(title, pickup_location),
                renter:public_profiles!rental_requests_renter_id_fkey(full_name)
              `)
              .in("vehicle_id", myVehIds)
          : Promise.resolve({ data: null, error: null }),
        driverRideIds.length > 0
          ? supabase
              .from("ride_requests")
              .select(`id, ride_id, seats_requested, total_price, status, payment_status, payment_arrangement, created_at, updated_at,
                ride:rides(origin_name, destination_name, price_per_seat),
                passenger:public_profiles!ride_requests_passenger_id_fkey(full_name)`)
              .in("ride_id", driverRideIds)
          : Promise.resolve({ data: null, error: null }),
      ])

      if (rentOwnerRes.error) throw rentOwnerRes.error
      if (driverBookingsRes.error) throw driverBookingsRes.error

      // 1. RENT: as renter
      if (rentCustomerRes.data) {
        rentCustomerRes.data.forEach((r: any) => {
          list.push({
            id: r.id,
            service: "rent",
            role: "customer",
            title: r.vehicle?.title || "Vehicle Rental",
            subtitle: `Pickup: ${r.vehicle?.pickup_location || "Campus"}`,
            status: r.status,
            paymentStatus: r.payment_status,
            paymentArrangement: r.payment_arrangement,
            settledAt: null,
            depositAmount: r.deposit_amount,
            amount: r.total_price,
            timestamp: r.created_at,
            rawItem: r,
          })
        })
      }

      // 2. RENT: as owner
      if (rentOwnerRes.data) {
        rentOwnerRes.data.forEach((r: any) => {
          list.push({
            id: r.id,
            service: "rent",
            role: "provider",
            title: `${r.vehicle?.title || "Vehicle"} (Rented by ${r.renter?.full_name || "Student"})`,
            subtitle: `Pickup: ${r.vehicle?.pickup_location || "Campus"}`,
            status: r.status,
            paymentStatus: r.payment_status,
            paymentArrangement: r.payment_arrangement,
            settledAt: null,
            depositAmount: r.deposit_amount,
            peerName: r.renter?.full_name || "Student",
            amount: r.total_price,
            timestamp: r.created_at,
            rawItem: r,
          })
        })
      }

      // 3. RIDE: as passenger
      if (ridePassengerRes.data) {
        ridePassengerRes.data.forEach((r: any) => {
          list.push({
            id: r.id,
            service: "ride",
            role: "customer",
            title: `${r.ride?.origin_name} → ${r.ride?.destination_name}`,
            subtitle: `${r.seats_requested} seat(s) requested`,
            status: r.status,
            paymentStatus: r.payment_status,
            paymentArrangement: r.payment_arrangement,
            settledAt: null,
            amount: r.total_price ?? (r.payment_status === "settled" ? null : (r.ride?.price_per_seat || 0) * r.seats_requested),
            timestamp: r.created_at,
            rawItem: r,
          })
        })
      }

      // 4. RIDE: as driver — passenger bookings, not unrelated listing IDs.
      for (const r of driverBookingsRes.data || []) {
        const ride = ridesAsDriver?.find((item) => item.id === r.ride_id)
        list.push({
          id: r.id,
          service: "ride",
          role: "provider",
          title: `${ride?.origin_name || "Campus"} → ${ride?.destination_name || "Campus"} (Driver)`,
          subtitle: `${r.seats_requested} seat(s) · ${r.passenger?.full_name || "Passenger"}`,
          status: r.status,
          paymentStatus: r.payment_status,
          paymentArrangement: r.payment_arrangement,
          amount: r.total_price ?? (ride ? ride.price_per_seat * r.seats_requested : null),
          timestamp: r.created_at,
          rawItem: r,
        })
      }

      // 5. CARRY: as requester
      if (carryCustomerRes.data) {
        carryCustomerRes.data.forEach((c: any) => {
          list.push({
            id: c.id,
            service: "carry",
            role: "customer",
            title: c.item_title,
            subtitle: `${c.pickup_location} → ${c.delivery_location}`,
            status: c.status,
            paymentStatus: c.payment_status,
            paymentArrangement: c.payment_arrangement,
            settledAt: null,
            amount: c.reward_amount,
            timestamp: c.created_at,
            rawItem: c,
          })
        })
      }

      // 6. CARRY: as carrier
      if (carryCarrierRes.data) {
        carryCarrierRes.data.forEach((c: any) => {
          const effectiveStatus =
            c.status === "accepted" && c.request?.status ? c.request.status : c.status
          list.push({
            id: c.id,
            bookingId: c.request_id,
            service: "carry",
            role: "provider",
            title: `${c.request?.item_title || "Item Delivery"} (Carrier Offer)`,
            subtitle: c.request
              ? `${c.request.pickup_location} → ${c.request.delivery_location}`
              : "Delivery details unavailable",
            status: effectiveStatus,
            paymentStatus: c.status === "accepted" ? c.request?.payment_status : null,
            paymentArrangement: c.status === "accepted" ? c.request?.payment_arrangement : null,
            settledAt: null,
            amount: c.request?.reward_amount ?? null,
            timestamp: c.created_at,
            rawItem: c,
          })
        })
      }

      // Sort by newest first
      list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      if (request !== activityFeedRequest.current) return
      setActivities(list)
      setFetchError(null)
    } catch (err: any) {
      if (request !== activityFeedRequest.current) return
      console.error("[ActivityPage] Fetch error:", err)
      if (background) return
      setFetchError(err.message || "Failed to load activity history.")
      toast.error(err.message || "Failed to load activity.")
    } finally {
      if (request === activityFeedRequest.current) setIsLoading(false)
    }
  }, [user])

  React.useEffect(() => {
    let ignore = false
    const run = async () => {
      if (!ignore) {
        await fetchAllActivities()
      }
    }
    void run()
    return () => {
      ignore = true
    }
  }, [fetchAllActivities])

  useRealtimeInvalidation({
    enabled: Boolean(userId && isVerified),
    topic: `activity:${userId ?? ""}`,
    onRefresh: () => fetchAllActivities(true),
    cleanupScope: "activity",
    logLabel: "ActivityPage",
  })

  const closedActivities = activities.filter(item => !isOperationalService({ status: item.status, paymentStatus: item.paymentStatus, amount: item.amount }))
  const filteredList = closedActivities.filter((item) => {
    const matchesService = activeService === "all" || item.service === activeService
    const matchesRole = activeRole === "all" || item.role === activeRole
    return matchesService && matchesRole
  })

  return (
    <motion.div
      variants={pageTransitionVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="max-w-4xl mx-auto space-y-6 pt-2 pb-28 sm:pb-32 px-4 sm:px-6"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-primary/20 bg-primary/10 text-primary text-[11px] font-semibold">
            <Activity className="size-3.5" />
            <span>Campus Mobility Hub</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground mt-1">
            My Exchange Activity
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Closed bookings and settled receipts. Current services are available in Rent, Ride and Carry.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void fetchAllActivities()}
          disabled={isLoading}
          className="gap-2 cursor-pointer"
        >
          <RefreshCw className={`size-3.5 ${isLoading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </Button>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Service Filter */}
        <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
          {[
            { id: "all", label: "All Services" },
            { id: "rent", label: "RENT", icon: KeyRound },
            { id: "ride", label: "RIDE", icon: Car },
            { id: "carry", label: "CARRY", icon: Package },
          ].map((tab) => {
            const Icon = tab.icon
            const isActive = activeService === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveService(tab.id as any)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  isActive
                    ? "bg-card text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {Icon && <Icon className="size-3" />}
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        {/* Role Filter */}
        <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
          {[
            { id: "all", label: "All Roles" },
            { id: "customer", label: "My Bookings" },
            { id: "provider", label: "My Listings" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveRole(tab.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                activeRole === tab.id
                  ? "bg-card text-foreground shadow-xs font-bold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Activities Feed */}
      {isLoading ? (
        <div className="min-h-[30vh] flex flex-col items-center justify-center space-y-3">
          <Loader2 className="size-7 text-primary animate-spin" />
          <span className="text-xs text-muted-foreground font-mono">Loading activity history...</span>
        </div>
      ) : fetchError ? (
        <EmptyState
          variant="error"
          title="Failed to load exchange activity"
          description={fetchError}
          actionLabel="Try Again"
          onAction={() => void fetchAllActivities()}
        />
      ) : closedActivities.length === 0 ? (
        <EmptyState
          variant="no-data"
          title="No exchange activity yet"
          description="Finished and settled services will appear here. Continue active bookings in Rent, Ride or Carry."
          actionLabel="Explore Vehicles"
          onAction={() => navigate("/rent")}
          secondaryActionLabel="Browse Rides"
          onSecondaryAction={() => navigate("/ride")}
        />
      ) : filteredList.length === 0 ? (
        <EmptyState
          variant="filtered-empty"
          title="No activity matches your filters"
          description={`No exchange records found for service "${activeService}" with role "${activeRole}".`}
          actionLabel="Clear Filters"
          onAction={() => {
            setActiveService("all")
            setActiveRole("all")
          }}
        />
      ) : (
        <div className="space-y-3">
          {filteredList.map((item) => {
            const Icon =
              item.service === "rent"
                ? KeyRound
                : item.service === "ride"
                ? Car
                : Package

            return (
              <Card key={`${item.service}-${item.id}`} className="border-border/80 shadow-xs hover:border-primary/40 transition-colors">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div
                      className={`p-2.5 rounded-xl shrink-0 mt-0.5 ${
                        item.service === "rent"
                          ? "bg-primary/10 text-primary"
                          : item.service === "ride"
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "bg-accent/10 text-accent"
                      }`}
                    >
                      <Icon className="size-4" />
                    </div>

                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-foreground">
                          {item.title}
                        </span>
                        <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border/50">
                          {item.service}
                        </span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                            item.role === "customer"
                              ? "bg-secondary/60 text-secondary-foreground border-border/60"
                              : "bg-primary/10 text-primary border-primary/20"
                          }`}
                        >
                          {item.role === "customer" ? "My Booking" : "My Listing"}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">{item.subtitle}</p>
                      <div className="flex items-center gap-3 text-[11px] text-muted-foreground font-mono pt-1">
                        <span className="flex items-center gap-1">
                          <Clock className="size-3" />
                          <span>
                            {new Date(item.timestamp).toLocaleDateString([], {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </span>
                        {item.amount != null && item.amount > 0 && (
                          <span className="font-semibold text-foreground font-mono bg-muted/50 px-1.5 py-0.5 rounded text-[11px]">
                            ₹{item.amount}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 pt-2 sm:pt-0 border-t sm:border-0 border-border/40 flex-wrap">
                    <StatusBadge status={item.status} showIcon />
                    {item.paymentStatus === "settled" && item.amount != null && item.amount > 0 && (
                      <>
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                          Settled
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate(`/receipt?service=${item.service}&id=${encodeURIComponent(item.bookingId || item.id)}`)}
                          className="text-xs h-8 gap-1.5 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/10 cursor-pointer"
                        >
                          <Receipt className="size-3.5" />
                          <span>View receipt</span>
                        </Button>
                      </>
                    )}

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => navigate(serviceWorkspaceUrl(item.service, item.bookingId || item.id))}
                      className="text-xs h-9 min-h-[44px] sm:min-h-[36px] px-3 gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <span>View</span>
                      <ArrowRight className="size-3" />
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </motion.div>
  )
}
