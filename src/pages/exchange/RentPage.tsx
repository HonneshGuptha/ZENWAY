import { matchesPickupLocation } from "@/constants/campus"
import * as React from "react"
import { motion } from "motion/react"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/context/AuthContext"
import { useRouter } from "@/context/RouterContext"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  KeyRound,
  Bike,
  Zap,
  Car,
  Search,
  Plus,
  MapPin,
  Clock,
  Calendar,
  ShieldCheck,
  Loader2,
  Star,
  User,
  MessageSquare,
  ShieldAlert,
  QrCode,
  AlertCircle,
  CheckCircle2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { deduplicateById } from "@/utils/deduplicate"
import { calculateRentalPricing } from "../../utils/rentalPricing"
import { formatReadableDateTime } from "@/utils/formatters"
import { canRelistRental, isRentalAvailabilityExpired, rentalWindowError, toLocalDateTimeInput } from "@/utils/rentalAvailability"
import { relistRentalVehicle } from "@/services/rentalRelistService"
import { RelistVehicleDialog } from "@/components/exchange/RelistVehicleDialog"
import { pageTransitionVariants } from "@/lib/motion"
import { LocationPickerModal } from "@/components/location/LocationPickerModal"
import { RentalHandoverPanel } from "@/components/exchange/RentalHandoverPanel"
import { confirmRentalHandover } from "@/services/rentalHandoverService"
import { RentalLiveLocation } from "@/components/location/RentalLiveLocation"
import { RentalLicenceHandoff } from "@/components/exchange/RentalLicenceHandoff"
import { StudentPublicProfileModal } from "@/components/profile/StudentPublicProfileModal"
import { useProfileGuard } from "@/hooks/useProfileGuard"
import { ProfileCompletionModal } from "@/components/profile/ProfileCompletionModal"
import { ReportModal } from "@/components/safety/ReportModal"
import { CancellationModal } from "@/components/exchange/CancellationModal"
import { DisputeModal } from "@/components/exchange/DisputeModal"
import { UPIPaymentModal } from "@/components/UPIPaymentModal"
import {
  clearPendingPaymentIntent,
  getPendingPaymentIntent,
  savePendingPaymentIntent,
} from "@/utils/paymentResume"
import { ContactHandoffCard } from "@/components/ContactHandoffCard"
import { StatusBadge } from "@/components/ui/StatusBadge"
import { ServiceWorkspaceHeader, ServiceWorkspaceLink } from "@/components/exchange/ServiceWorkspace"
import { isOperationalService, serviceWorkspaceUrl } from "@/utils/serviceWorkspace"
import { EmptyState } from "@/components/ui/EmptyState"
import {
  getVehicleBookingBlocker,
  type EligibilityResult,
} from "@/utils/renterEligibility"
import { createRentalBookingWithEligibility } from "@/services/rentalBookingService"
import {
  confirmRentalCompletion,
  confirmRentalPaymentReceived,
  evaluateRentalBookingState,
  reportRentalPaymentSent,
} from "@/services/rentalCompletionService"

type VehicleType = "bicycle" | "e_scooter" | "car" | "motorcycle"

interface VehicleWithDetails {
  id: string
  owner_id: string
  title: string
  type: VehicleType
  brand_model: string | null
  hourly_rate: number | null
  daily_rate: number | null
  deposit_amount: number
  pickup_location: string
  description: string
  status: "available" | "paused" | "archived"
  available_from?: string | null
  available_until?: string | null
  created_at: string
  document_verification_status: string
  grandfather_expires_at: string | null
  ev_speed_class?: "low_speed_exempt" | "high_speed_registered" | null
  ev_exemption_verified?: boolean
  transmission_type?: "gearless" | "geared" | null
  owner?: {
    full_name: string | null
    university_name: string | null
    verification_status: string | null
  }
  primary_image?: string | null
}

interface RentalRequestItem {
  id: string
  vehicle_id: string
  renter_id: string
  owner_id: string
  start_time: string
  end_time: string
  total_price: number
  deposit_amount: number
  status: "pending" | "accepted" | "rejected" | "active" | "completed" | "cancelled"
  payment_status?: "pending" | "reported_paid" | "settled" | "disputed" | null
  payment_arrangement?: string | null
  updated_at?: string | null
  handover_required?: boolean
  renter_pickup_at?: string | null
  renter_confirmed_at?: string | null
  owner_confirmed_at?: string | null
  created_at: string
  vehicle?: {
    title: string
    type: VehicleType
    ev_speed_class?: string | null
    ev_exemption_verified?: boolean | null
    transmission_type?: string | null
    hourly_rate: number | null
    pickup_location: string
    owner_id?: string
    owner?: {
      full_name?: string | null
      upi_id?: string | null
    } | null
  }
  renter?: {
    full_name: string | null
    university_name: string | null
    upi_id?: string | null
  }
}

export function RentPage() {
  const { user, profile, isVerified } = useAuth()
  const userId = user?.id
  const { navigate, queryParams } = useRouter()
  const focusedBookingId = queryParams.get("booking")

  const [activeTab, setActiveTab] = React.useState<"browse" | "owner" | "renter">(queryParams.get("view") === "manage" ? "renter" : "browse")
  const [bookingClock, setBookingClock] = React.useState(Date.now)
  const [vehicles, setVehicles] = React.useState<VehicleWithDetails[]>([])
  const [ownedVehicles, setOwnedVehicles] = React.useState<Pick<VehicleWithDetails, "id" | "title" | "status" | "available_from" | "available_until">[]>([])
  const [relistVehicle, setRelistVehicle] = React.useState<{id: string; title: string} | null>(null)
  const [incomingRequests, setIncomingRequests] = React.useState<RentalRequestItem[]>([])
  const [mySentRequests, setMySentRequests] = React.useState<RentalRequestItem[]>([])
  const lifecycle = (req: RentalRequestItem) => ({ status: req.status, paymentStatus: req.payment_status, amount: req.total_price })
  const openService = (id: string) => navigate(serviceWorkspaceUrl("rent", id))
  const focused = incomingRequests.find(req => req.id === focusedBookingId && req.owner_id === userId) || mySentRequests.find(req => req.id === focusedBookingId && req.renter_id === userId)
  const focusedOwner = focused?.owner_id === userId
  const visibleIncoming = incomingRequests.filter(req => req.owner_id === userId && (focusedBookingId ? req.id === focusedBookingId : isOperationalService(lifecycle(req))))
  const visibleSent = mySentRequests.filter(req => req.renter_id === userId && (focusedBookingId ? req.id === focusedBookingId : isOperationalService(lifecycle(req))))
  const displayedTab = focusedBookingId ? "detail" : activeTab
  const [isLoading, setIsLoading] = React.useState(true)
  const [fetchError, setFetchError] = React.useState<string | null>(null)
  const [actionLoadingId, setActionLoadingId] = React.useState<string | null>(null)
  const isSubmittingListingRef = React.useRef(false)
  const isSubmittingBookingRef = React.useRef(false)
  const actionLoadingIdRef = React.useRef<string | null>(null)
  const isSubmittingReviewRef = React.useRef(false)

  // Filters
  const [selectedType, setSelectedType] = React.useState<string>("all")
  const [searchQuery, setSearchQuery] = React.useState("")

  // List Vehicle Modal
  const [isListModalOpen, setIsListModalOpen] = React.useState(false)
  const [isSubmittingListing, setIsSubmittingListing] = React.useState(false)
  const [newTitle, setNewTitle] = React.useState("")
  const [newType, setNewType] = React.useState<VehicleType>("bicycle")
  const [newBrand, setNewBrand] = React.useState("")
  const [newHourlyRate, setNewHourlyRate] = React.useState("")
  const [newDailyRate, setNewDailyRate] = React.useState("")
  const [newDeposit, setNewDeposit] = React.useState("0")
  const [newLocation, setNewLocation] = React.useState("")
  const [newDescription, setNewDescription] = React.useState("")
  const [imageFile, setImageFile] = React.useState<File | null>(null)

  // Booking Modal
  const [bookingVehicle, setBookingVehicle] = React.useState<VehicleWithDetails | null>(null)
  const [startDate, setStartDate] = React.useState("")
  const [endDate, setEndDate] = React.useState("")
  const [isSubmittingBooking, setIsSubmittingBooking] = React.useState(false)
  const [bookingEligibilityError, setBookingEligibilityError] = React.useState<EligibilityResult | null>(null)

  const bookingWindowError = bookingVehicle && (isRentalAvailabilityExpired(bookingVehicle, bookingClock) || (startDate && endDate))
    ? rentalWindowError(bookingVehicle, new Date(startDate), new Date(endDate), bookingClock) : null

  React.useEffect(() => {
    const tick = () => setBookingClock(Date.now())
    const timer = window.setInterval(tick, 10_000)
    window.addEventListener("focus", tick)
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick) }
  }, [])

  const bookingEstimate = React.useMemo(() => {
    return calculateRentalPricing({
      startDate,
      endDate,
      hourlyRate: bookingVehicle?.hourly_rate,
      dailyRate: bookingVehicle?.daily_rate,
      depositAmount: bookingVehicle?.deposit_amount,
    })
  }, [startDate, endDate, bookingVehicle])

  // Review Modal
  const [reviewBooking, setReviewBooking] = React.useState<RentalRequestItem | null>(null)
  const [reviewRating, setReviewRating] = React.useState(5)
  const [reviewComment, setReviewComment] = React.useState("")
  const [isSubmittingReview, setIsSubmittingReview] = React.useState(false)

  // Location & Profile Modals
  const [isLocationPickerOpen, setIsLocationPickerOpen] = React.useState(false)
  const [viewProfileStudentId, setViewProfileStudentId] = React.useState<string | null>(null)
  const [reportTarget, setReportTarget] = React.useState<{ id: string; title: string; type: "user" | "vehicle" } | null>(null)

  // Cancellation & Dispute Modals
  const [cancelModalState, setCancelModalState] = React.useState<{ isOpen: boolean; requestId: string; title: string }>({
    isOpen: false,
    requestId: "",
    title: "",
  })
  const [disputeModalState, setDisputeModalState] = React.useState<{ isOpen: boolean; transactionId: string; respondentId: string; title: string }>({
    isOpen: false,
    transactionId: "",
    respondentId: "",
    title: "",
  })

  // UPI Payment Modal
  const [showUPI, setShowUPI] = React.useState(false)
  const profileGuard = useProfileGuard()
  const [upiPaymentData, setUpiPaymentData] = React.useState<{
    amount: number
    depositAmount?: number
    txId: string
    requestId?: string
    payeeName?: string
    payeeUpi?: string | null
    isPayer?: boolean
    paymentStatus?: string | null
  }>({
    amount: 0,
    depositAmount: 0,
    txId: "",
    payeeName: "Student Peer",
    payeeUpi: null,
    isPayer: false,
    paymentStatus: null,
  })

  // Fetch Available Vehicles
  const rentFeedRequest = React.useRef(0)
  const fetchVehicles = React.useCallback(async (background = false) => {
    const request = ++rentFeedRequest.current
    try {
      const { data: vehicleData, error: vErr } = await supabase
        .from("vehicles")
        .select(`
          id, owner_id, title, type, brand_model, hourly_rate, daily_rate,
          deposit_amount, pickup_location, description, status, created_at, available_from, available_until,
          document_verification_status, grandfather_expires_at,
          ev_speed_class, ev_exemption_verified, transmission_type,
          owner:public_profiles!vehicles_owner_id_fkey(full_name, university_name, verification_status)
        `)
        .eq("status", "available")
        .or(`available_until.is.null,available_until.gt.${new Date().toISOString()}`)
        .order("created_at", { ascending: false })

      if (vErr) throw vErr

      // Fetch primary images
      const vehicleIds = (vehicleData || []).map((v) => v.id)
      const imageMap: Record<string, string> = {}
      if (vehicleIds.length > 0) {
        const { data: imgData } = await supabase
          .from("vehicle_images")
          .select("vehicle_id, image_path")
          .in("vehicle_id", vehicleIds)
          .eq("is_primary", true)

        if (imgData) {
          imgData.forEach((img) => {
            const pubUrl = supabase.storage
              .from("vehicle-images")
              .getPublicUrl(img.image_path).data?.publicUrl
            if (pubUrl) {
              imageMap[img.vehicle_id] = pubUrl
            }
          })
        }
      }

      const formatted: VehicleWithDetails[] = (vehicleData || []).map((v: any) => ({
        ...v,
        owner: Array.isArray(v.owner) ? v.owner[0] : v.owner,
        primary_image: imageMap[v.id] || null,
      }))

      if (request !== rentFeedRequest.current) return
      setVehicles(deduplicateById(formatted))
      setFetchError(null)
    } catch (err: any) {
      if (request !== rentFeedRequest.current) return
      console.error("[RentPage] Fetch vehicles error:", err)
      if (background) return
      setFetchError(err.message || "Failed to load vehicle listings.")
      toast.error(err.message || "Failed to load vehicle listings.")
    } finally {
      if (request === rentFeedRequest.current) setIsLoading(false)
    }
  }, [])

  // Fetch User's Rentals & Requests (Concurrent Execution)
  const fetchUserRentals = React.useCallback(async () => {
    if (!user) return
    try {
      // Concurrently query my vehicles and sent requests
      const [myVehiclesRes, sentDataRes] = await Promise.all([
        supabase
          .from("vehicles")
          .select("id, title, status, available_from, available_until")
          .eq("owner_id", user.id)
          .order("title"),
        supabase
          .from("rental_requests")
          .select(`
            id, vehicle_id, renter_id, owner_id, start_time, end_time, total_price, deposit_amount,
            status, handover_required, renter_pickup_at, payment_status, payment_arrangement, renter_confirmed_at, owner_confirmed_at, created_at, updated_at,
            vehicle:vehicles(title, type, ev_speed_class, ev_exemption_verified, transmission_type, hourly_rate, pickup_location, owner_id, owner:public_profiles!vehicles_owner_id_fkey(full_name, upi_id)),
            renter:public_profiles!rental_requests_renter_id_fkey(full_name, university_name, upi_id)
          `)
          .eq("renter_id", user.id)
          .order("created_at", { ascending: false }),
      ])

      setBookingClock(Date.now())
      setMySentRequests(deduplicateById((sentDataRes.data || []) as any))

      if (myVehiclesRes.error) throw myVehiclesRes.error
      const myVehicles = myVehiclesRes.data || []
      setOwnedVehicles(myVehicles)
      const myVehicleIds = myVehicles.map((v) => v.id)
      if (myVehicleIds.length > 0) {
        const { data: incomingData } = await supabase
          .from("rental_requests")
          .select(`
            id, vehicle_id, renter_id, owner_id, start_time, end_time, total_price, deposit_amount,
            status, handover_required, renter_pickup_at, payment_status, payment_arrangement, renter_confirmed_at, owner_confirmed_at, created_at, updated_at,
            vehicle:vehicles(title, type, ev_speed_class, ev_exemption_verified, transmission_type, hourly_rate, pickup_location, owner_id, owner:public_profiles!vehicles_owner_id_fkey(full_name, upi_id)),
            renter:public_profiles!rental_requests_renter_id_fkey(full_name, university_name, upi_id)
          `)
          .in("vehicle_id", myVehicleIds)
          .order("created_at", { ascending: false })

        setIncomingRequests(deduplicateById((incomingData || []) as any))
      } else {
        setIncomingRequests([])
      }
    } catch (err: any) {
      console.error("[RentPage] Fetch requests error:", err)
    }
  }, [user])

  React.useEffect(() => {
    let ignore = false
    const run = async () => {
      if (!ignore) {
        await Promise.all([
          fetchVehicles(),
          user ? fetchUserRentals() : Promise.resolve(),
        ])
      }
    }
    void run()
    return () => {
      ignore = true
    }
  }, [fetchVehicles, fetchUserRentals, user])

  useRealtimeInvalidation({
    enabled: Boolean(userId && isVerified),
    topic: displayedTab === "browse" ? "rent-browse" : `rent-manage:${userId ?? ""}`,
    onRefresh: displayedTab === "browse" ? () => fetchVehicles(true) : fetchUserRentals,
    cleanupScope: "rent",
    logLabel: "RentPage",
  })

  // Handle Listing Creation with Profile Completeness Protection
  const handleCreateListing = async (e: React.FormEvent) => {
    e.preventDefault()
    profileGuard.requireCompleteProfile(() => proceedCreateListing(), "Vehicle Rental Listing")
  }

  const proceedCreateListing = async () => {
    if (isSubmittingListingRef.current || isSubmittingListing) return

    if (!user) {
      toast.error("Please sign in to list a vehicle.")
      return
    }
    if (!isVerified) {
      toast.error("Student ID verification required before listing vehicles.")
      return
    }
    if (!newTitle.trim() || !newLocation.trim()) {
      toast.error("Title and pickup location are required.")
      return
    }

    // Client-side image validation before network execution
    if (imageFile) {
      const allowedMimes = ["image/jpeg", "image/png", "image/webp"]
      if (!allowedMimes.includes(imageFile.type)) {
        toast.error("Invalid image format. Only JPG, PNG, and WEBP formats are accepted.")
        return
      }
      const maxSizeBytes = 8 * 1024 * 1024 // 8 MB limit matching storage policy
      if (imageFile.size > maxSizeBytes) {
        toast.error("Vehicle image exceeds the 8 MB file size limit.")
        return
      }
    }

    try {
      isSubmittingListingRef.current = true
      setIsSubmittingListing(true)
      const hourly = newHourlyRate ? parseFloat(newHourlyRate) : null
      const daily = newDailyRate ? parseFloat(newDailyRate) : null
      const deposit = newDeposit ? parseFloat(newDeposit) : 0

      // 1. Insert vehicle
      const { data: createdVehicle, error: vErr } = await supabase
        .from("vehicles")
        .insert({
          owner_id: user.id,
          title: newTitle.trim(),
          type: newType,
          brand_model: newBrand.trim() || null,
          hourly_rate: hourly,
          daily_rate: daily,
          deposit_amount: deposit,
          pickup_location: newLocation.trim(),
          description: newDescription.trim() || "Student campus vehicle available for rent.",
          status: "available",
        })
        .select("id")
        .single()

      if (vErr) throw vErr

      // 2. Upload image if provided with safe cleanup on failure
      if (imageFile && createdVehicle) {
        const ext = imageFile.name.split(".").pop() || "jpg"
        const storagePath = `${createdVehicle.id}/photo_${Date.now()}.${ext}`

        const { error: uploadErr } = await supabase.storage
          .from("vehicle-images")
          .upload(storagePath, imageFile, {
            contentType: imageFile.type,
            upsert: true,
          })

        if (uploadErr) {
          // Explicit cleanup: Delete partially created vehicle record so an incomplete listing is never saved
          console.error("[RentPage] Image upload failed, cleaning up orphan vehicle listing:", uploadErr)
          await supabase.from("vehicles").delete().eq("id", createdVehicle.id)
          throw new Error(`Failed to upload vehicle photo: ${uploadErr.message}. Listing creation was cancelled.`)
        }

        const { error: imgRecordErr } = await supabase.from("vehicle_images").insert({
          vehicle_id: createdVehicle.id,
          image_path: storagePath,
          is_primary: true,
        })

        if (imgRecordErr) {
          console.error("[RentPage] Image record insertion failed, cleaning up:", imgRecordErr)
          await supabase.storage.from("vehicle-images").remove([storagePath])
          await supabase.from("vehicles").delete().eq("id", createdVehicle.id)
          throw new Error(`Failed to link vehicle photo: ${imgRecordErr.message}. Listing creation was cancelled.`)
        }
      }

      toast.success("Vehicle listed successfully!")
      setIsListModalOpen(false)
      // Reset form
      setNewTitle("")
      setNewBrand("")
      setNewHourlyRate("")
      setNewDailyRate("")
      setNewDeposit("0")
      setNewLocation("")
      setNewDescription("")
      setImageFile(null)
      await fetchVehicles()
    } catch (err: any) {
      console.error("[RentPage] Create listing error:", err)
      toast.error(err.message || "Failed to create vehicle listing.")
    } finally {
      isSubmittingListingRef.current = false
      setIsSubmittingListing(false)
    }
  }

  // Handle Booking Submit with Profile Completeness Protection
  const handleConfirmBooking = async (e: React.FormEvent) => {
    e.preventDefault()
    profileGuard.requireCompleteProfile(() => proceedConfirmBooking(), "Vehicle Rental Reservation")
  }

  const proceedConfirmBooking = async () => {
    // Acquire synchronous submission lock BEFORE ANY asynchronous operation
    if (isSubmittingBookingRef.current || isSubmittingBooking) return
    isSubmittingBookingRef.current = true
    setIsSubmittingBooking(true)

    try {
      // Client profile completeness protection
      if (!user || !bookingVehicle) return
      if (!isVerified) {
        toast.error("Student ID verification required before reserving vehicles.")
        return
      }

      if (!startDate || !endDate) {
        toast.error("Please select start and end reservation times.")
        return
      }

      const start = new Date(startDate)
      const end = new Date(endDate)

      const pricing = calculateRentalPricing({
        startDate,
        endDate,
        hourlyRate: bookingVehicle.hourly_rate,
        dailyRate: bookingVehicle.daily_rate,
        depositAmount: bookingVehicle.deposit_amount,
      })

      if (!pricing.isValid) {
        toast.error(pricing.validationError || "Invalid reservation schedule.")
        return
      }

      const windowError = rentalWindowError(bookingVehicle, start, end)
      if (windowError) { toast.error(windowError); return }

      const bookingResult = await createRentalBookingWithEligibility({
        userId: user.id,
        vehicle: bookingVehicle,
        startTime: start,
        endTime: end,
      })
      if (!bookingResult.submitted) {
        const { eligibility } = bookingResult
        setBookingEligibilityError(eligibility)
        const canManageInProfile =
          eligibility.reason !== "LOOKUP_FAILED" &&
          eligibility.reason !== "UNRESOLVED_REQUIREMENT"

        if (canManageInProfile) {
          toast.error(eligibility.message, {
            action: {
              label: "Go to Profile",
              onClick: () => navigate("/profile")
            },
            duration: 8000
          })
        } else {
          toast.error(eligibility.message)
        }
        return
      }

      setBookingEligibilityError(null)

      toast.success("Rental request submitted! Awaiting owner confirmation.")
      setBookingVehicle(null)
      setStartDate("")
      setEndDate("")
      await fetchUserRentals()
      if (bookingResult.bookingId) openService(bookingResult.bookingId)
      else setActiveTab("renter")
    } catch (rpcErr: unknown) {
      console.error("[RentPage] Booking request error:", rpcErr)
      const message = rpcErr instanceof Error ? rpcErr.message : "Failed to submit booking request."
      toast.error(message)
    } finally {
      // Release submission lock and loading state in ALL paths
      isSubmittingBookingRef.current = false
      setIsSubmittingBooking(false)
    }
  }

  // Owner Action: Accept Request with Profile Completeness Protection
  const handleAcceptRequest = async (requestId: string) => {
    profileGuard.requireCompleteProfile(() => proceedAcceptRequest(requestId), "Accepting Rental Request")
  }

  const proceedAcceptRequest = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const { error } = await supabase.rpc("accept_rental_request", {
        p_request_id: requestId,
      })
      if (error) throw error
      toast.success("Rental request accepted! Conflicting requests auto-resolved.")
      setIncomingRequests((prev) =>
        prev.map((req) => (req.id === requestId ? { ...req, status: "accepted" } : req))
      )
      openService(requestId)
      await fetchUserRentals()
      await fetchVehicles()
    } catch (err: any) {
      console.error("[RentPage] Accept request error:", err)
      toast.error(err.message || "Failed to accept rental request.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  const handleRelistVehicle = async (vehicleId: string, start: string, end: string) => {
    if (!userId || !isVerified || actionLoadingIdRef.current) return
    actionLoadingIdRef.current = vehicleId
    setActionLoadingId(vehicleId)
    try {
      await relistRentalVehicle(vehicleId, start, end)
      setRelistVehicle(null)
      toast.success("Vehicle relisted for the selected availability.")
      await Promise.all([fetchUserRentals(), fetchVehicles()])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not relist the vehicle.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Owner Action: Reject Request
  const handleRejectRequest = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const { error } = await supabase
        .from("rental_requests")
        .update({ status: "rejected" })
        .eq("id", requestId)
      if (error) throw error
      toast.success("Rental request rejected.")
      setIncomingRequests((prev) => prev.filter((req) => req.id !== requestId))
      await fetchUserRentals()
    } catch (err: any) {
      console.error("[RentPage] Reject error:", err)
      toast.error(err.message || "Failed to reject request.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  const handleConfirmHandover = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const active = await confirmRentalHandover(requestId)
      toast.success(active ? "Handover verified. Rental started." : "Receipt confirmed. Waiting for owner.")
      await fetchUserRentals()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Handover failed.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Phase B3: Mutual Completion Confirmation (Renter or Owner)
  const handleConfirmCompletion = async (requestId: string, role: "renter" | "owner") => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const res = await confirmRentalCompletion(requestId)
      if (res.fully_completed) {
        toast.success("Rental completed! Both owner and renter have confirmed completion.")
      } else {
        toast.success(
          role === "owner"
            ? "Return confirmed! Awaiting renter confirmation to finalize rental."
            : "Completion confirmed! Awaiting owner confirmation to finalize rental."
        )
      }
      await Promise.all([fetchUserRentals(), fetchVehicles()])
    } catch (err: any) {
      console.error("[RentPage] Confirm completion error:", err)
      toast.error(err.message || "Failed to confirm rental completion.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Phase B3: Renter Action - Open UPI Modal after completion
  const handleOpenRenterUPI = (req: RentalRequestItem) => {
    const bookedAmount = Number(req.total_price ?? 0)
    if (user?.id) {
      savePendingPaymentIntent(user.id, "rent", req.id)
    }
    setUpiPaymentData({
      amount: bookedAmount,
      depositAmount: Number(req.deposit_amount ?? 0),
      txId: req.id,
      requestId: req.id,
      payeeName: req.vehicle?.owner?.full_name || "Vehicle Owner",
      payeeUpi: req.vehicle?.owner?.upi_id || null,
      isPayer: true,
      paymentStatus: req.payment_status || "pending",
    })
    setShowUPI(true)
  }

  // Owner Action - Open Receive Payment QR Modal
  const handleOpenOwnerUPI = (req: RentalRequestItem) => {
    const bookedAmount = Number(req.total_price ?? 0)
    setUpiPaymentData({
      amount: bookedAmount,
      depositAmount: Number(req.deposit_amount ?? 0),
      txId: req.id,
      requestId: req.id,
      payeeName: profile?.full_name || "Vehicle Owner",
      payeeUpi: profile?.upi_id || null,
      isPayer: false,
      paymentStatus: req.payment_status || "pending",
    })
    setShowUPI(true)
  }

  // Phase B3: Renter Action - Report Payment Sent
  const handleReportPaid = async (utr?: string) => {
    if (!upiPaymentData.requestId) return
    await reportRentalPaymentSent(upiPaymentData.requestId, utr)
    toast.success("Payment reported sent! Owner will verify and confirm receipt.")
    await fetchUserRentals()
  }

  // Phase B3: Owner Action - Confirm Payment Received
  const handleConfirmPaymentReceived = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      await confirmRentalPaymentReceived(requestId)
      setUpiPaymentData((prev) =>
        prev.requestId === requestId ? { ...prev, paymentStatus: "settled" } : prev
      )
      toast.success("Payment confirmed as received! Rental finalized.")
      await fetchUserRentals()
    } catch (err: any) {
      console.error("[RentPage] Confirm payment received error:", err)
      toast.error(err.message || "Failed to confirm payment receipt.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  const activeRentPaymentTx = React.useMemo(() => {
    if (!upiPaymentData.requestId) return null
    return (
      mySentRequests.find((r) => r.id === upiPaymentData.requestId) ||
      incomingRequests.find((r) => r.id === upiPaymentData.requestId) ||
      null
    )
  }, [incomingRequests, mySentRequests, upiPaymentData.requestId])

  const hasCheckedPaymentResumeRef = React.useRef(false)
  React.useEffect(() => {
    if (hasCheckedPaymentResumeRef.current || showUPI || !user?.id || !isVerified || isLoading) return
    const pendingId = getPendingPaymentIntent(user.id, "rent")
    if (!pendingId) {
      hasCheckedPaymentResumeRef.current = true
      return
    }
    if (focusedBookingId && pendingId !== focusedBookingId) return
    const match = mySentRequests.find((r) => r.id === pendingId)
    if (match && match.status === "completed" && Number(match.total_price ?? 0) > 0 && (match.payment_status === "pending" || match.payment_status === "reported_paid" || !match.payment_status)) {
      hasCheckedPaymentResumeRef.current = true
      queueMicrotask(() => {
        navigate(`/rent?booking=${encodeURIComponent(match.id)}`, { replace: true })
        handleOpenRenterUPI(match)
      })
    } else if (mySentRequests.length > 0) {
      clearPendingPaymentIntent(user.id, "rent", pendingId)
      hasCheckedPaymentResumeRef.current = true
    }
  }, [isLoading, isVerified, mySentRequests, showUPI, user?.id, navigate, focusedBookingId])

  // Submit Review
  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmittingReviewRef.current || isSubmittingReview) return
    if (!user || !reviewBooking) return

    try {
      isSubmittingReviewRef.current = true
      setIsSubmittingReview(true)
      const revieweeId = reviewBooking.renter_id === user.id ? reviewBooking.owner_id : reviewBooking.renter_id
      const { error } = await supabase.from("reviews").insert({
        reviewer_id: user.id,
        reviewee_id: revieweeId,
        exchange_type: "rent",
        rental_request_id: reviewBooking.id,
        rating: reviewRating,
        comment: reviewComment.trim() || null,
      })
      if (error) throw error

      toast.success("Rating and feedback submitted!")
      setReviewBooking(null)
      setReviewComment("")
      setReviewRating(5)
    } catch (err: any) {
      console.error("[RentPage] Review submit error:", err)
      toast.error(err.message || "Failed to submit review.")
    } finally {
      isSubmittingReviewRef.current = false
      setIsSubmittingReview(false)
    }
  }

  const filteredVehicles = vehicles.filter((v) => {
    const matchesType = selectedType === "all" || v.type === selectedType
    const q = searchQuery.toLowerCase().trim()
    const matchesSearch =
      !q ||
      v.title.toLowerCase().includes(q) ||
      matchesPickupLocation(v.pickup_location, q) ||
      v.brand_model?.toLowerCase().includes(q)
    return !isRentalAvailabilityExpired(v, bookingClock) && matchesType && matchesSearch
  })

  return (
    <motion.div
      variants={pageTransitionVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="max-w-6xl mx-auto space-y-6 pt-2 pb-28 sm:pb-32 px-4 sm:px-6"
    >
      {/* Header Banner */}
      {focusedBookingId ? <ServiceWorkspaceHeader service="rent" record={focused && lifecycle(focused)} title={focused?.vehicle?.title} role={focused ? (focusedOwner ? "Owner" : "Renter") : undefined} onBack={() => { setActiveTab(focusedOwner ? "owner" : "renter"); navigate("/rent") }} onHistory={() => navigate("/activity")} /> : <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-primary/20 bg-primary/10 text-primary text-[11px] font-semibold">
            <KeyRound className="size-3.5" />
            <span>Campus Micro-Mobility & Vehicle Rentals</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground mt-1">
            RENT — Peer Vehicle Sharing
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Rent verified student bicycles, campus e-scooters, and shared cars on university grounds.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user && !focusedBookingId && (
            <Button
              onClick={() => setIsListModalOpen(true)}
              className="gap-1.5 text-xs font-semibold cursor-pointer shadow-xs"
            >
              <Plus className="size-4" />
              <span>List Vehicle</span>
            </Button>
          )}
        </div>
      </div>}

      {/* Main Tab Controls */}
      {!focusedBookingId && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="grid grid-cols-3 gap-1 bg-muted/60 p-1 rounded-xl">
            {([
              ["browse", "Browse"],
              ...(user ? [["owner", "My Vehicles"], ["renter", "My Rentals"]] : []),
            ] as const).map(([tab, label]) => (
              <button key={tab} type="button" aria-pressed={activeTab === tab}
                onClick={() => setActiveTab(tab as "browse" | "owner" | "renter")}
                className={`px-2 sm:px-4 min-h-11 rounded-lg text-xs font-semibold transition-colors ${activeTab === tab ? "bg-card shadow-xs text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {label}
              </button>
            ))}
          </div>
          {activeTab === "browse" && (
            <div className="relative w-full sm:w-64">
              <Input type="search" placeholder="Search by vehicle or location..." value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)} className="pl-8.5 h-10 text-xs" />
              <Search className="size-3.5 text-muted-foreground absolute left-2.5 top-3 pointer-events-none" />
            </div>
          )}
        </div>
      )}

      {/* BROWSE TAB CONTENT */}
      {displayedTab === "browse" && (
        <div className="space-y-4">
          {/* Type Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {[
              { id: "all", label: "All Types" },
              { id: "bicycle", label: "Bicycles", icon: Bike },
              { id: "e_scooter", label: "E-Scooters", icon: Zap },
              { id: "motorcycle", label: "Motorcycles", icon: Bike },
              { id: "car", label: "Cars", icon: Car },
            ].map((type) => {
              const Icon = type.icon
              const isSelected = selectedType === type.id
              return (
                <button
                  key={type.id}
                  type="button"
                  onClick={() => setSelectedType(type.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors cursor-pointer border ${
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground font-semibold"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {Icon && <Icon className="size-3" />}
                  <span>{type.label}</span>
                </button>
              )
            })}
          </div>

          {isLoading ? (
            <div className="min-h-[30vh] flex flex-col items-center justify-center space-y-3">
              <Loader2 className="size-7 text-primary animate-spin" />
              <span className="text-xs text-muted-foreground font-mono">Loading available vehicles...</span>
            </div>
          ) : fetchError ? (
            <EmptyState mascotPose="rent"
              variant="error"
              title="Failed to load vehicles"
              description={fetchError}
              actionLabel="Try Again"
              onAction={() => void fetchVehicles()}
            />
          ) : vehicles.length === 0 ? (
            <EmptyState mascotPose="rent"
              variant="no-data"
              title="No student vehicles listed yet"
              description="No active bicycles or scooters are listed on campus right now. Be the first classmate to list one and earn!"
              actionLabel={user ? "List Your Vehicle" : undefined}
              onAction={user ? () => setIsListModalOpen(true) : undefined}
            />
          ) : filteredVehicles.length === 0 ? (
            <EmptyState mascotPose="rent"
              variant="filtered-empty"
              title="No vehicles match your filter"
              description={`No available vehicles match "${searchQuery || selectedType}". Try adjusting your search query or selecting "All Vehicles".`}
              actionLabel="Clear Filters"
              onAction={() => {
                setSearchQuery("")
                setSelectedType("all")
              }}
            />
          ) : (
            <div className={`grid gap-5 ${filteredVehicles.length === 1 ? 'grid-cols-1 max-w-md' : filteredVehicles.length === 2 ? 'grid-cols-1 md:grid-cols-2 max-w-3xl' : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'}`}>
              {filteredVehicles.map((vehicle) => {
                const isOwner = user?.id === vehicle.owner_id
                const vehicleBlocker = getVehicleBookingBlocker(vehicle)
                return (
                  <Card key={vehicle.id} className="border-border/80 flex flex-col justify-between overflow-hidden shadow-xs hover:border-primary/40 transition-all">
                    {/* Vehicle Photo or Compact Styled Category Header */}
                    <div className="relative overflow-hidden border-b border-border/60">
                      {vehicle.primary_image ? (
                        <div className="h-44 w-full bg-muted/40 relative overflow-hidden">
                          <img
                            src={vehicle.primary_image}
                            alt={vehicle.title}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover transition-transform duration-300 hover:scale-105"
                          />
                        </div>
                      ) : (
                        /* Sleek Compact Styled Header Block */
                        <div className="h-28 w-full bg-gradient-to-br from-card via-secondary/50 to-[var(--accent-primary)]/10 relative flex items-center justify-center overflow-hidden">
                          {/* Subtle Dot-grid Pattern */}
                          <div
                            aria-hidden="true"
                            className="absolute inset-0 opacity-15 pointer-events-none"
                            style={{
                              backgroundImage: `radial-gradient(circle at 1px 1px, var(--color-foreground) 1px, transparent 0)`,
                              backgroundSize: "14px 14px",
                            }}
                          />

                          {/* Floating Category Icon Badge */}
                          <div className="relative z-10 size-11 rounded-2xl bg-background/90 border border-border/80 shadow-xs flex items-center justify-center text-primary">
                            {vehicle.type === "bicycle" ? (
                              <Bike className="size-5" />
                            ) : vehicle.type === "e_scooter" ? (
                              <Zap className="size-5" />
                            ) : (
                              <Car className="size-5" />
                            )}
                          </div>
                        </div>
                      )}

                      <Badge className="absolute top-2.5 right-2.5 text-[10px] capitalize font-bold shadow-xs backdrop-blur-xs">
                        {vehicle.type.replace(/_/g, " ")}
                      </Badge>
                    </div>

                    <CardHeader className="p-4 pb-2">
                      <CardTitle className="text-base font-semibold truncate text-foreground">
                        {vehicle.title}
                      </CardTitle>
                      {vehicle.brand_model && (
                        <CardDescription className="text-xs text-muted-foreground">
                          {vehicle.brand_model}
                        </CardDescription>
                      )}
                    </CardHeader>

                    <CardContent className="p-4 pt-1 space-y-2.5 text-xs">
                      {/* Price & Deposit */}
                      <div className="flex items-baseline justify-between pt-1">
                        <div>
                          <span className="text-lg font-bold font-mono text-foreground">
                            ₹{vehicle.hourly_rate || vehicle.daily_rate || 50}
                          </span>
                          <span className="text-[11px] text-muted-foreground font-medium">
                            {vehicle.hourly_rate ? "/hour" : "/day"}
                          </span>
                          {vehicle.hourly_rate && vehicle.daily_rate && (
                            <span className="text-[10px] text-muted-foreground font-mono ml-1.5">
                              (₹{vehicle.daily_rate}/day)
                            </span>
                          )}
                        </div>
                        {vehicle.deposit_amount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                            <ShieldCheck className="size-3 text-emerald-600 dark:text-emerald-400" />
                            <span>Deposit: ₹{vehicle.deposit_amount}</span>
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">Zero deposit</span>
                        )}
                      </div>

                      {/* Location & Availability */}
                      <div className="flex items-center justify-between text-muted-foreground text-[11px]">
                        <div className="flex items-center gap-1.5 truncate">
                          <MapPin className="size-3.5 text-primary shrink-0" />
                          <span className="truncate">{vehicle.pickup_location}</span>
                        </div>
                        {vehicleBlocker ? (
                          <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300 ml-1 text-right">
                            Booking unavailable
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium shrink-0 ml-1">
                            <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            {vehicle.available_from && Date.parse(vehicle.available_from) > bookingClock ? "Scheduled" : "Available"}
                          </span>
                        )}
                      </div>

                      {vehicle.available_from && vehicle.available_until && <p className="text-[11px] text-muted-foreground">
                        Availability: {formatReadableDateTime(vehicle.available_from)} – {formatReadableDateTime(vehicle.available_until)}
                      </p>}

                      {/* Owner Info & Profile Link */}
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t border-border/50">
                        <button
                          type="button"
                          onClick={() => setViewProfileStudentId(vehicle.owner_id)}
                          className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer text-left"
                          title="View student profile & reviews"
                        >
                          <User className="size-3" />
                          <span className="font-medium underline-offset-2 hover:underline">
                            {vehicle.owner?.full_name || "Campus Student"}
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          {vehicle.owner?.verification_status === "verified" && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                              <ShieldCheck className="size-3" />
                              <span>Verified</span>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setReportTarget({ id: vehicle.id, title: vehicle.title, type: "vehicle" })}
                            className="text-muted-foreground/70 hover:text-destructive transition-colors cursor-pointer p-0.5"
                            title="Report this listing"
                          >
                            <ShieldAlert className="size-3" />
                          </button>
                        </div>
                      </div>
                    </CardContent>

                    <CardFooter className="p-4 pt-2 border-t border-border/60">
                      {vehicleBlocker ? (
                        <p className="text-xs text-muted-foreground leading-relaxed w-full">
                          {isOwner && <span className="font-medium block text-foreground">Your vehicle listing</span>}
                          {vehicleBlocker.message}
                        </p>
                      ) : isOwner ? (
                        <span className="text-xs text-muted-foreground italic w-full text-center py-1">
                          Your vehicle listing
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => {
                            setBookingEligibilityError(null)
                            setStartDate("")
                            setEndDate("")
                            setBookingVehicle(vehicle)
                          }}
                          className="w-full text-xs font-semibold cursor-pointer shadow-xs gap-1.5"
                        >
                          <KeyRound className="size-3.5" />
                          <span>Reserve Vehicle</span>
                        </Button>
                      )}
                    </CardFooter>
                  </Card>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* MANAGE TAB CONTENT */}
      {displayedTab !== "browse" && (
        <div className="space-y-8">
          {displayedTab === "owner" && ownedVehicles.some(vehicle => vehicle.status !== "archived") && (
            <section className="space-y-3" aria-label="My listed vehicles">
              <h2 className="text-base font-semibold">My Listings</h2>
              <p className="text-sm text-muted-foreground">Relist a vehicle when you are ready to take new requests.</p>
              {ownedVehicles.filter((vehicle) => vehicle.status !== "archived").map((vehicle) => (
                <div key={vehicle.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <span className="text-sm font-medium">{vehicle.title}</span>
                    {vehicle.available_from && vehicle.available_until && <p className="text-xs text-muted-foreground">
                      {formatReadableDateTime(vehicle.available_from)} – {formatReadableDateTime(vehicle.available_until)}
                    </p>}
                    {ownedVehicles.some(other => other.id !== vehicle.id && other.title === vehicle.title) && (
                      <p className="text-xs text-muted-foreground font-mono">Listing ID: {vehicle.id.slice(0, 8)}</p>
                    )}
                  </div>
                  {canRelistRental(vehicle, bookingClock) ? <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={actionLoadingId !== null}
                    onClick={() => setRelistVehicle({ id: vehicle.id, title: vehicle.title })}
                  >
                    {isRentalAvailabilityExpired(vehicle, bookingClock) ? "Relist expired" : "Relist"}
                  </Button> : <Badge variant="outline">Listed</Badge>}
                </div>
              ))}
            </section>
          )}

          {/* Incoming Requests on My Vehicles */}
          {(displayedTab === "owner" || (displayedTab === "detail" && visibleIncoming.length > 0)) && <div className="space-y-4">
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              <span>{focusedBookingId ? "Rental details and actions" : "Incoming Rental Requests (My Vehicles)"}</span>
            </h2>

            {visibleIncoming.length === 0 ? (
              <EmptyState mascotPose="rent"
                variant="no-data"
                title="No incoming rental requests"
                description="When classmates request to rent your listed vehicles, their requests will appear here for review and confirmation."
                actionLabel="List Another Vehicle"
                onAction={() => setIsListModalOpen(true)}
              />
            ) : (
              <div className={focusedBookingId ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 md:grid-cols-2 gap-4"}>
                {visibleIncoming.map((req) => {
                  if (!focusedBookingId && req.status !== "pending") return <ServiceWorkspaceLink key={req.id} title={req.vehicle?.title || "Rental"} subtitle={`Renter: ${req.renter?.full_name || "Student"} · ₹${req.total_price}`} record={lifecycle(req)} onOpen={() => openService(req.id)} />
                  const listing = ownedVehicles.find(vehicle => vehicle.id === req.vehicle_id)
                  const listingPaused = !!listing && (listing.status !== "available" || isRentalAvailabilityExpired(listing, bookingClock))
                  const outsideWindow = listing && req.status === "pending" && rentalWindowError(listing, new Date(req.start_time), new Date(req.end_time), bookingClock)
                  const bookedAmount = Number(req.total_price ?? 0)
                  const evalState = evaluateRentalBookingState({
                    status: req.status,
                    handoverRequired: req.handover_required,
                    renterConfirmedAt: req.renter_confirmed_at,
                    ownerConfirmedAt: req.owner_confirmed_at,
                    paymentStatus: req.payment_status,
                    totalPrice: bookedAmount,
                    userRole: "owner",
                  })

                  return (
                  <Card key={req.id} className="border-border/80">
                    <CardHeader className="p-4 pb-2">
                      <div className="flex items-start justify-between">
                        <div>
                          <CardTitle className="text-sm font-semibold">{req.vehicle?.title}</CardTitle>
                          <CardDescription className="text-xs">
                            Renter: {req.renter?.full_name || "Student"} ({req.renter?.university_name || "Campus"})
                          </CardDescription>
                        </div>
                        <StatusBadge status={evalState.isSettled ? "settled" : evalState.isDisputed ? "disputed" : evalState.isAwaitingReceipt ? "reported_paid" : evalState.isFullyCompleted && bookedAmount > 0 ? "pending" : req.status} customLabel={evalState.isFullyCompleted && bookedAmount > 0 && !evalState.isSettled && !evalState.isDisputed && !evalState.isAwaitingReceipt ? "Payment pending" : undefined} showIcon />
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-1 space-y-1.5 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1 font-mono text-[11px]">
                        <Clock className="size-3" />
                        <span>{formatReadableDateTime(req.start_time)} → {formatReadableDateTime(req.end_time)}</span>
                      </div>
                      <p className="font-semibold text-foreground">Total: ₹{bookedAmount}</p>
                      {isVerified && userId === req.owner_id && (req.status === "pending" || req.status === "accepted" || req.status === "active") &&
                        !req.renter_confirmed_at && !req.owner_confirmed_at && Date.parse(req.end_time) > bookingClock && (
                        <RentalLicenceHandoff vehicle={req.vehicle} role="owner" />
                      )}
                      {(req.status === "accepted" || req.status === "active" || evalState.isFullyCompleted) && (
                        <ContactHandoffCard
                          viewerId={isVerified ? userId : undefined}
                          service="rental"
                          requestId={req.id}
                          fallbackName={req.renter?.full_name}
                        />
                      )}
                      {isVerified && userId === req.owner_id && (req.status === "accepted" || req.status === "active") && (
                        <>
                          <RentalHandoverPanel booking={req} role="owner" now={bookingClock} busy={actionLoadingId === req.id}
                            onConfirm={() => handleConfirmHandover(req.id)}
                            onCancel={() => setCancelModalState({ isOpen: true, requestId: req.id, title: req.vehicle?.title || "Rental Booking" })}
                            onDispute={() => setDisputeModalState({ isOpen: true, transactionId: req.id, respondentId: req.renter_id, title: req.vehicle?.title || "Rental Booking" })} />
                          <RentalLiveLocation booking={req} role="owner" userId={userId} />
                        </>
                      )}
                      {evalState.helperText && (
                        <div className="text-[11px] text-muted-foreground font-medium pt-1">
                          {evalState.helperText}
                        </div>
                      )}
                    </CardContent>
                    <CardFooter className="p-4 pt-2 border-t border-border/60 flex items-center justify-end gap-2 flex-wrap">
                      {req.status === "pending" && (
                        <>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={actionLoadingId === req.id}
                            onClick={() => handleRejectRequest(req.id)}
                            className="text-xs h-8 cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                            <span>Reject</span>
                          </Button>
                          <Button
                            size="sm"
                            disabled={actionLoadingId === req.id || listingPaused || !!outsideWindow}
                            onClick={() => handleAcceptRequest(req.id)}
                            className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                            <span>{listingPaused ? "Relist to accept" : outsideWindow ? "Outside availability" : "Accept Request"}</span>
                          </Button>
                        </>
                      )}
                      {(req.status === "accepted" || req.status === "active") && !evalState.isFullyCompleted && evalState.stage !== "accepted_awaiting_handover" && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canConfirmCompletion ? (
                            <Button
                              size="sm"
                              disabled={actionLoadingId === req.id}
                              onClick={() => handleConfirmCompletion(req.id, "owner")}
                              className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                            >
                              {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                              <CheckCircle2 className="size-3.5" />
                              <span>{req.renter_confirmed_at ? "Confirm Return & Complete" : "Confirm Completion"}</span>
                            </Button>
                          ) : (
                            <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                              Completion Confirmed • Awaiting Renter
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setViewProfileStudentId(req.renter_id)}
                            className="text-xs h-8 gap-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                          >
                            <MessageSquare className="size-3.5" />
                            <span>Contact Renter</span>
                          </Button>
                        </div>
                      )}
                      {evalState.isFullyCompleted && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canReceivePayment && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleOpenOwnerUPI(req)}
                              className="text-xs h-8 gap-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                            >
                              <QrCode className="size-3.5" />
                              <span>Receive payment</span>
                            </Button>
                          )}
                          {evalState.canConfirmPaymentReceipt && (
                            <Button
                              size="sm"
                              disabled={actionLoadingId === req.id}
                              onClick={() => handleConfirmPaymentReceived(req.id)}
                              className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                            >
                              {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                              <CheckCircle2 className="size-3.5" />
                              <span>Confirm receipt</span>
                            </Button>
                          )}
                          {evalState.isSettled && (
                            <Badge variant="outline" className="text-[11px] border-emerald-500/30 text-emerald-700 dark:text-emerald-300 bg-emerald-500/10">
                              Settled
                            </Badge>
                          )}
                          {evalState.isDisputed && (
                            <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                              Disputed
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setViewProfileStudentId(req.renter_id)}
                            className="text-xs h-8 gap-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                          >
                            <MessageSquare className="size-3.5" />
                            <span>Contact Renter</span>
                          </Button>
                        </div>
                      )}
                    </CardFooter>
                  </Card>
                  )
                })}
              </div>
            )}
          </div>}

          {/* My Sent Requests */}
          {(displayedTab === "renter" || (displayedTab === "detail" && visibleSent.length > 0)) && <div className="space-y-4">
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Calendar className="size-4 text-primary" />
              <span>{focusedBookingId ? "Rental details and actions" : "My Vehicle Reservations"}</span>
            </h2>

            {visibleSent.length === 0 ? (
              <EmptyState mascotPose="rent"
                variant="no-data"
                title="No active reservations"
                description="You haven't requested any vehicles yet. Find bicycles, e-scooters, and motorcycles available on your campus."
                actionLabel="Browse Campus Vehicles"
                onAction={() => setActiveTab("browse")}
              />
            ) : (
              <div className={focusedBookingId ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 md:grid-cols-2 gap-4"}>
                {visibleSent.map((req) => {
                  if (!focusedBookingId) return <ServiceWorkspaceLink key={req.id} title={req.vehicle?.title || "Rental"} subtitle={`Pickup: ${req.vehicle?.pickup_location || "Campus"} · ₹${req.total_price}`} record={lifecycle(req)} onOpen={() => openService(req.id)} />
                  const bookedAmount = Number(req.total_price ?? 0)
                  const evalState = evaluateRentalBookingState({
                    status: req.status,
                    handoverRequired: req.handover_required,
                    renterConfirmedAt: req.renter_confirmed_at,
                    ownerConfirmedAt: req.owner_confirmed_at,
                    paymentStatus: req.payment_status,
                    totalPrice: bookedAmount,
                    userRole: "renter",
                  })

                  return (
                  <Card key={req.id} className="border-border/80">
                    <CardHeader className="p-4 pb-2">
                      <div className="flex items-start justify-between">
                        <div>
                          <CardTitle className="text-sm font-semibold">{req.vehicle?.title}</CardTitle>
                          <CardDescription className="text-xs flex items-center gap-1 mt-0.5">
                            <MapPin className="size-3" />
                            <span>{req.vehicle?.pickup_location}</span>
                          </CardDescription>
                        </div>
                        <StatusBadge status={evalState.isSettled ? "settled" : evalState.isDisputed ? "disputed" : evalState.isAwaitingReceipt ? "reported_paid" : evalState.isFullyCompleted && bookedAmount > 0 ? "pending" : req.status} customLabel={evalState.isFullyCompleted && bookedAmount > 0 && !evalState.isSettled && !evalState.isDisputed && !evalState.isAwaitingReceipt ? "Payment pending" : undefined} showIcon />
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-1 space-y-1.5 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1 font-mono text-[11px]">
                        <Clock className="size-3" />
                        <span>{formatReadableDateTime(req.start_time)} → {formatReadableDateTime(req.end_time)}</span>
                      </div>
                      <p className="font-semibold text-foreground">Estimated Amount: ₹{bookedAmount}</p>
                      {isVerified && userId === req.renter_id && (req.status === "accepted" || req.status === "active") &&
                        !req.renter_confirmed_at && !req.owner_confirmed_at && Date.parse(req.end_time) > bookingClock && (
                        <RentalLicenceHandoff vehicle={req.vehicle} role="renter" />
                      )}
                      {(req.status === "accepted" || req.status === "active" || evalState.isFullyCompleted) && (
                        <ContactHandoffCard
                          viewerId={isVerified ? userId : undefined}
                          service="rental"
                          requestId={req.id}
                          fallbackName={req.vehicle?.owner?.full_name}
                        />
                      )}
                      {isVerified && userId === req.renter_id && (req.status === "accepted" || req.status === "active") && (
                        <>
                          <RentalHandoverPanel booking={req} role="renter" now={bookingClock} busy={actionLoadingId === req.id}
                            onConfirm={() => handleConfirmHandover(req.id)}
                            onCancel={() => setCancelModalState({ isOpen: true, requestId: req.id, title: req.vehicle?.title || "Rental Booking" })}
                            onDispute={() => setDisputeModalState({ isOpen: true, transactionId: req.id, respondentId: req.owner_id, title: req.vehicle?.title || "Rental Booking" })} />
                          <RentalLiveLocation booking={req} role="renter" userId={userId} />
                        </>
                      )}
                      {evalState.helperText && (
                        <div className="text-[11px] text-muted-foreground font-medium pt-1">
                          {evalState.helperText}
                        </div>
                      )}
                    </CardContent>
                    <CardFooter className="p-4 pt-2 border-t border-border/60 flex items-center justify-end gap-2 flex-wrap">
                      {req.status === "pending" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setCancelModalState({ isOpen: true, requestId: req.id, title: req.vehicle?.title || "Rental Booking" })}
                          className="text-xs h-8 text-destructive cursor-pointer hover:bg-destructive/10"
                        >
                          Cancel Request
                        </Button>
                      )}
                      {(req.status === "accepted" || req.status === "active") && !evalState.isFullyCompleted && evalState.stage !== "accepted_awaiting_handover" && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canConfirmCompletion ? (
                            <Button
                              size="sm"
                              disabled={actionLoadingId === req.id}
                              onClick={() => handleConfirmCompletion(req.id, "renter")}
                              className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                            >
                              {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                              <CheckCircle2 className="size-3.5" />
                              <span>{req.owner_confirmed_at ? "Confirm Completion & Finalize" : "Confirm Completion"}</span>
                            </Button>
                          ) : (
                            <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                              Completion Confirmed • Awaiting Owner
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setViewProfileStudentId(req.owner_id)}
                            className="text-xs h-8 gap-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                          >
                            <MessageSquare className="size-3.5" />
                            <span>Contact Owner (WhatsApp)</span>
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDisputeModalState({
                              isOpen: true,
                              transactionId: req.id,
                              respondentId: req.owner_id,
                              title: req.vehicle?.title || "Rental Booking"
                            })}
                            className="text-xs h-8 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10 gap-1.5 cursor-pointer"
                          >
                            <ShieldAlert className="size-3.5" />
                            <span>File Dispute</span>
                          </Button>
                        </div>
                      )}
                      {evalState.isFullyCompleted && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canOpenUPI && (
                            <Button
                              size="sm"
                              onClick={() => handleOpenRenterUPI(req)}
                              className="text-xs h-8 gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white"
                            >
                              <QrCode className="size-3.5" />
                              <span>Pay with UPI</span>
                            </Button>
                          )}
                          {evalState.isAwaitingReceipt && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                              <CheckCircle2 className="size-3 text-emerald-600" />
                              <span>Payment Reported • Awaiting Owner Receipt</span>
                            </span>
                          )}
                          {evalState.isSettled && (
                            <Badge variant="outline" className="text-[11px] border-emerald-500/30 text-emerald-700 dark:text-emerald-300 bg-emerald-500/10">
                              Settled
                            </Badge>
                          )}
                          {evalState.isDisputed && (
                            <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                              Disputed
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setViewProfileStudentId(req.owner_id)}
                            className="text-xs h-8 gap-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                          >
                            <MessageSquare className="size-3.5" />
                            <span>Contact Owner (WhatsApp)</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setReviewBooking(req)}
                            className="text-xs h-8 gap-1.5 cursor-pointer"
                          >
                            <Star className="size-3.5 text-amber-500 fill-amber-500" />
                            <span>Leave Review</span>
                          </Button>
                        </div>
                      )}
                    </CardFooter>
                  </Card>
                  )
                })}
              </div>
            )}
          </div>}
          {displayedTab === "detail" && visibleIncoming.length === 0 && visibleSent.length === 0 && (
            <EmptyState mascotPose="rent" variant="no-data" title={isLoading ? "Loading booking…" : "Booking unavailable"} description="Only bookings associated with your account can be opened." actionLabel="Back to rentals" onAction={() => navigate("/rent?view=manage")} />
          )}
          {displayedTab !== "detail" && <Button variant="ghost" onClick={() => navigate("/activity")}>View booking history in Activity</Button>}
        </div>
      )}

      {/* List Vehicle Modal */}
      <Dialog open={isListModalOpen} onOpenChange={setIsListModalOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col p-0 overflow-hidden sm:rounded-2xl">
          <DialogHeader className="p-4 sm:p-5 border-b border-border/60 shrink-0">
            <DialogTitle className="text-base font-semibold">List a Student Vehicle</DialogTitle>
            <DialogDescription className="text-xs">
              Offer your bicycle, campus e-scooter, or car for peer rental.
            </DialogDescription>
          </DialogHeader>

          {!isVerified ? (
            <div className="p-6">
              <EmptyState mascotPose="rent"
                variant="unverified"
                title="Student Verification Required"
                description="To ensure safety and community trust on campus, only verified students can list vehicles. Upload your college ID to unlock listing privileges."
                actionLabel="Verify Student ID"
                onAction={() => {
                  setIsListModalOpen(false)
                  navigate("/verify-student")
                }}
              />
            </div>
          ) : (
            <form onSubmit={handleCreateListing} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3.5 text-xs">
                <div className="space-y-1">
                  <Label htmlFor="v-title" className="text-xs font-semibold">Listing Title *</Label>
                  <Input
                    id="v-title"
                    placeholder="e.g. Trek Mountain Bike 21-Speed"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    disabled={isSubmittingListing}
                    className="h-9 text-xs"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="v-type" className="text-xs font-semibold">Vehicle Type *</Label>
                    <select
                      id="v-type"
                      value={newType}
                      onChange={(e) => setNewType(e.target.value as any)}
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
                    >
                      <option value="bicycle">Bicycle</option>
                      <option value="e_scooter">E-Scooter</option>
                      <option value="motorcycle">Motorcycle</option>
                      <option value="car">Car</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="v-brand" className="text-xs font-semibold">Brand & Model</Label>
                    <Input
                      id="v-brand"
                      placeholder="e.g. Hero Sprint Pro"
                      value={newBrand}
                      onChange={(e) => setNewBrand(e.target.value)}
                      disabled={isSubmittingListing}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="v-hourly" className="text-xs font-semibold">Hourly Rate (₹) *</Label>
                    <Input
                      id="v-hourly"
                      type="number"
                      placeholder="₹30"
                      value={newHourlyRate}
                      onChange={(e) => setNewHourlyRate(e.target.value)}
                      disabled={isSubmittingListing}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="v-daily" className="text-xs font-semibold">Daily Rate (₹)</Label>
                    <Input
                      id="v-daily"
                      type="number"
                      placeholder="₹150"
                      value={newDailyRate}
                      onChange={(e) => setNewDailyRate(e.target.value)}
                      disabled={isSubmittingListing}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="v-deposit" className="text-xs font-semibold">Deposit (₹)</Label>
                    <Input
                      id="v-deposit"
                      type="number"
                      placeholder="₹100"
                      value={newDeposit}
                      onChange={(e) => setNewDeposit(e.target.value)}
                      disabled={isSubmittingListing}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="v-location" className="text-xs font-semibold">Pickup Location on Campus *</Label>
                    <button
                      type="button"
                      onClick={() => setIsLocationPickerOpen(true)}
                      className="text-[11px] text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <MapPin className="size-3" />
                      <span>Choose on Map</span>
                    </button>
                  </div>
                  <Input
                    id="v-location"
                    placeholder="e.g. MSRUAS Main Gate / West Campus Hostels"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    disabled={isSubmittingListing}
                    className="h-9 text-xs"
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="v-photo" className="text-xs font-semibold">Vehicle Photo (Optional)</Label>
                    <span className="text-[10px] text-muted-foreground font-mono">JPG, PNG, WEBP • Max 5MB</span>
                  </div>
                  {imageFile ? (
                    <div className="flex items-center gap-2.5 p-2 rounded-lg bg-muted/50 border border-border/80">
                      <div className="size-10 rounded-md bg-muted overflow-hidden shrink-0 border border-border">
                        <img
                          src={URL.createObjectURL(imageFile)}
                          alt="Vehicle preview"
                          className="size-full object-cover"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-foreground truncate">{imageFile.name}</p>
                        <p className="text-[10px] text-muted-foreground font-mono">
                          {(imageFile.size / 1024 / 1024).toFixed(2)} MB
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setImageFile(null)}
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive cursor-pointer"
                      >
                        <X className="size-3.5" />
                        <span className="sr-only">Remove photo</span>
                      </Button>
                    </div>
                  ) : (
                    <Input
                      id="v-photo"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => setImageFile(e.target.files?.[0] || null)}
                      disabled={isSubmittingListing}
                      className="h-9 text-xs cursor-pointer"
                    />
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="v-desc" className="text-xs font-semibold">Description & Condition</Label>
                  <Textarea
                    id="v-desc"
                    placeholder="Includes helmet and bike lock. Return with full battery charge."
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    disabled={isSubmittingListing}
                    className="text-xs min-h-[60px]"
                  />
                </div>
              </div>

              <DialogFooter className="p-4 border-t border-border/60 bg-muted/20 shrink-0 flex flex-row items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsListModalOpen(false)}
                  disabled={isSubmittingListing}
                  className="cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmittingListing}
                  className="gap-1.5 cursor-pointer font-semibold"
                >
                  {isSubmittingListing ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                  <span>Publish Listing</span>
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Booking Modal */}
      <Dialog
        open={!!bookingVehicle}
        onOpenChange={(open) => {
          if (!open) {
            setBookingVehicle(null)
            setBookingEligibilityError(null)
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Reserve {bookingVehicle?.title}</DialogTitle>
            <DialogDescription className="text-xs">
              Select your reservation window. The owner will review and confirm your booking.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmBooking} className="space-y-3 py-2 text-xs">
            <div className="p-2.5 rounded-lg bg-muted text-xs space-y-1">
              <p className="font-semibold text-foreground">{bookingVehicle?.title}</p>
              <p className="text-muted-foreground flex items-center gap-1">
                <MapPin className="size-3" />
                <span>{bookingVehicle?.pickup_location}</span>
              </p>
              <p className="font-mono text-primary font-bold">
                Rate: ₹
                {bookingVehicle?.hourly_rate
                  ? `${bookingVehicle.hourly_rate}/hr`
                  : `${bookingVehicle?.daily_rate}/day (₹${bookingEstimate.effectiveHourlyRate}/hr)`}
              </p>
            </div>

            {!!bookingVehicle && !getVehicleBookingBlocker(bookingVehicle) && <RentalLicenceHandoff vehicle={bookingVehicle} role="renter" />}

            {bookingEligibilityError && (
              <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-xs space-y-2">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="size-4 shrink-0 text-destructive mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">Licence Verification Required</p>
                    <p className="leading-relaxed">{bookingEligibilityError.message}</p>
                  </div>
                </div>
                {bookingEligibilityError.reason !== "LOOKUP_FAILED" &&
                  bookingEligibilityError.reason !== "UNRESOLVED_REQUIREMENT" && (
                    <div className="flex justify-end pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setBookingVehicle(null)
                          setBookingEligibilityError(null)
                          navigate("/profile")
                        }}
                        className="text-xs h-7 border-destructive/40 text-destructive hover:bg-destructive/15 cursor-pointer font-medium"
                      >
                        Go to Profile to Manage Licence
                      </Button>
                    </div>
                  )}
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="b-start" className="text-xs">Start Date & Time</Label>
              <Input
                id="b-start"
                type="datetime-local"
                min={bookingVehicle?.available_from ? toLocalDateTimeInput(bookingVehicle.available_from) : undefined}
                max={bookingVehicle?.available_until ? toLocalDateTimeInput(bookingVehicle.available_until) : undefined}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                disabled={isSubmittingBooking}
                className="h-9 text-xs"
                required
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="b-end" className="text-xs">End Date & Time</Label>
              <Input
                id="b-end"
                type="datetime-local"
                min={startDate || (bookingVehicle?.available_from ? toLocalDateTimeInput(bookingVehicle.available_from) : undefined)}
                max={bookingVehicle?.available_until ? toLocalDateTimeInput(bookingVehicle.available_until) : undefined}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                disabled={isSubmittingBooking}
                className="h-9 text-xs"
                required
              />
            </div>

            {bookingVehicle?.available_from && bookingVehicle.available_until && <p className="text-xs text-muted-foreground">
              Owner's availability: {formatReadableDateTime(bookingVehicle.available_from)} – {formatReadableDateTime(bookingVehicle.available_until)}
            </p>}
            {bookingWindowError && <p role="alert" className="text-xs text-destructive">{bookingWindowError}</p>}
            {bookingEstimate.validationError && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{bookingEstimate.validationError}</span>
              </div>
            )}

            {bookingEstimate.isValid && (
              <div className="p-3 rounded-xl bg-muted/60 border border-border/80 space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Estimated Duration:</span>
                  <span className="font-mono font-medium text-foreground">
                    {bookingEstimate.durationHours} hr{bookingEstimate.durationHours > 1 ? "s" : ""}
                    {bookingEstimate.durationHours >= 24 ? ` (${(bookingEstimate.durationHours / 24).toFixed(1)} days)` : ""}
                  </span>
                </div>
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>
                    Rental Subtotal ({bookingEstimate.durationHours} hr × ₹{bookingEstimate.effectiveHourlyRate}/hr):
                  </span>
                  <span className="font-mono font-semibold text-foreground">₹{bookingEstimate.rentalSubtotal}</span>
                </div>
                {bookingEstimate.depositAmount > 0 && (
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <ShieldCheck className="size-3 text-emerald-600 dark:text-emerald-400" />
                      Refundable Deposit:
                    </span>
                    <span className="font-mono text-foreground">₹{bookingEstimate.depositAmount}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-foreground font-bold pt-1.5 border-t border-border/60">
                  <div className="space-y-0.5">
                    <span>Estimated Total at Meetup:</span>
                    <p className="text-[10px] text-muted-foreground font-normal">
                      Direct peer UPI settlement at handover (estimate only)
                    </p>
                  </div>
                  <span className="font-mono text-primary text-sm font-bold">₹{bookingEstimate.totalEstimate}</span>
                </div>
              </div>
            )}

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setBookingVehicle(null)}
                disabled={isSubmittingBooking}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isSubmittingBooking || !bookingEstimate.isValid || !!bookingWindowError}
                className="gap-1.5 cursor-pointer"
              >
                {isSubmittingBooking ? <Loader2 className="size-3.5 animate-spin" /> : <KeyRound className="size-3.5" />}
                <span>Send Booking Request</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {relistVehicle && <RelistVehicleDialog key={relistVehicle.id} vehicle={relistVehicle} busy={actionLoadingId === relistVehicle.id}
        onClose={() => setRelistVehicle(null)} onRelist={handleRelistVehicle} />}

      {/* Review Modal */}
      <Dialog open={!!reviewBooking} onOpenChange={(open) => !open && setReviewBooking(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Rate Your Rental Experience</DialogTitle>
            <DialogDescription className="text-xs">
              Provide peer feedback for {reviewBooking?.vehicle?.title}.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitReview} className="space-y-3 py-2 text-xs">
            <div className="flex items-center justify-center gap-2 py-2">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setReviewRating(star)}
                  className="cursor-pointer transition-transform hover:scale-110"
                >
                  <Star
                    className={`size-6 ${
                      star <= reviewRating
                        ? "text-amber-500 fill-amber-500"
                        : "text-muted-foreground/40"
                    }`}
                  />
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <Label htmlFor="r-comment" className="text-xs">Feedback / Comment</Label>
              <Textarea
                id="r-comment"
                placeholder="Vehicle was in excellent condition, smooth handoff!"
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                disabled={isSubmittingReview}
                className="text-xs min-h-[70px]"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReviewBooking(null)}
                disabled={isSubmittingReview}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isSubmittingReview}
              >
                {isSubmittingReview ? <Loader2 className="size-3.5 animate-spin" /> : <span>Submit Rating</span>}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Map Location Picker Modal */}
      <LocationPickerModal
        isOpen={isLocationPickerOpen}
        onClose={() => setIsLocationPickerOpen(false)}
        initialLocationName={newLocation}
        onSelect={(loc) => setNewLocation(loc.name)}
        title="Select Campus Pickup Location"
      />

      {/* Student Public Profile Modal */}
      {viewProfileStudentId && (
        <StudentPublicProfileModal
          isOpen={!!viewProfileStudentId}
          onClose={() => setViewProfileStudentId(null)}
          studentId={viewProfileStudentId}
          hasAcceptedBooking={true}
        />
      )}

      {/* Safety Report Modal */}
      {reportTarget && (
        <ReportModal
          isOpen={!!reportTarget}
          onClose={() => setReportTarget(null)}
          targetType={reportTarget.type}
          targetId={reportTarget.id}
          targetTitle={reportTarget.title}
        />
      )}

      {/* Structured Cancellation Modal */}
      {cancelModalState.isOpen && (
        <CancellationModal
          isOpen={cancelModalState.isOpen}
          onClose={() => setCancelModalState({ isOpen: false, requestId: "", title: "" })}
          service="rent"
          requestId={cancelModalState.requestId}
          title={cancelModalState.title}
          onSuccess={async () => {
            const cancelledId = cancelModalState.requestId
            setCancelModalState({ isOpen: false, requestId: "", title: "" })
            setMySentRequests((prev) => prev.filter((req) => req.id !== cancelledId))
            setIncomingRequests((prev) => prev.filter((req) => req.id !== cancelledId))
            await fetchUserRentals()
            await fetchVehicles()
          }}
        />
      )}

      {/* Transaction Dispute Modal */}
      {disputeModalState.isOpen && (
        <DisputeModal
          isOpen={disputeModalState.isOpen}
          onClose={() => setDisputeModalState({ isOpen: false, transactionId: "", respondentId: "", title: "" })}
          service="rent"
          transactionId={disputeModalState.transactionId}
          respondentId={disputeModalState.respondentId}
          transactionTitle={disputeModalState.title}
          onSuccess={() => {
            setDisputeModalState({ isOpen: false, transactionId: "", respondentId: "", title: "" })
          }}
        />
      )}

      {/* UPI Payment Modal */}
      <UPIPaymentModal
        key={upiPaymentData.txId || "rent-upi"}
        isOpen={showUPI}
        onClose={() => {
          setShowUPI(false)
          if (user?.id) clearPendingPaymentIntent(user.id, "rent", upiPaymentData.requestId)
        }}
        userId={user?.id}
        payeeUpi={activeRentPaymentTx && upiPaymentData.isPayer ? (activeRentPaymentTx.vehicle?.owner?.upi_id ?? upiPaymentData.payeeUpi ?? null) : (upiPaymentData.payeeUpi || null)}
        payeeName={upiPaymentData.payeeName || "Student Peer"}
        amount={upiPaymentData.amount}
        depositAmount={upiPaymentData.depositAmount}
        txId={upiPaymentData.txId}
        service="rent"
        isPayer={upiPaymentData.isPayer}
        paymentStatus={activeRentPaymentTx?.payment_status ?? upiPaymentData.paymentStatus}
        paymentArrangement={activeRentPaymentTx?.payment_arrangement}
        onOpenUpiApp={() => {
          if (user?.id && upiPaymentData.requestId) {
            savePendingPaymentIntent(user.id, "rent", upiPaymentData.requestId)
          }
        }}
        onReportPaid={handleReportPaid}
        onConfirmReceived={
          upiPaymentData.requestId
            ? () => handleConfirmPaymentReceived(upiPaymentData.requestId!)
            : undefined
        }
        onSettledRedirect={() => {
          const targetId = upiPaymentData.requestId
          setShowUPI(false)
          if (user?.id) clearPendingPaymentIntent(user.id, "rent", targetId)
          if (targetId) {
            navigate(`/receipt?service=rent&id=${encodeURIComponent(targetId)}&celebrate=1`)
          }
        }}
      />

      {/* Incomplete Profile Completion Modal (Zero Data Loss) */}
      <ProfileCompletionModal
        isOpen={profileGuard.isModalOpen}
        onClose={profileGuard.handleModalClose}
        onSuccess={profileGuard.handleModalSuccess}
        serviceName={profileGuard.serviceContext}
      />
    </motion.div>
  )
}
