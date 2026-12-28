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
  Package,
  Search,
  Plus,
  ShieldCheck,
  Loader2,
  Star,
  User,
  Truck,
  Send,
  MapPin,
  MessageSquare,
  ShieldAlert,
  Navigation,
  Clock,
  CheckCircle2,
  QrCode,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { deduplicateById } from "@/utils/deduplicate"
import { pageTransitionVariants } from "@/lib/motion"
import { formatReadableDateTime } from "@/utils/formatters"
import { LocationPickerModal } from "@/components/location/LocationPickerModal"
import { resolveCampusLocation } from "@/constants/campus"
import { CampusMap } from "@/components/location/CampusMap"
import { StudentPublicProfileModal } from "@/components/profile/StudentPublicProfileModal"
import { ReportModal } from "@/components/safety/ReportModal"
import { CancellationModal } from "@/components/exchange/CancellationModal"
import { DisputeModal } from "@/components/exchange/DisputeModal"
import { ContactHandoffCard } from "@/components/ContactHandoffCard"
import { StatusBadge } from "@/components/ui/StatusBadge"
import { ServiceWorkspaceHeader, ServiceWorkspaceLink } from "@/components/exchange/ServiceWorkspace"
import { isOperationalService, serviceWorkspaceUrl } from "@/utils/serviceWorkspace"
import { EmptyState } from "@/components/ui/EmptyState"
import { useProfileGuard } from "@/hooks/useProfileGuard"
import { ProfileCompletionModal } from "@/components/profile/ProfileCompletionModal"
import { UPIPaymentModal } from "@/components/UPIPaymentModal"
import {
  clearPendingPaymentIntent,
  getPendingPaymentIntent,
  savePendingPaymentIntent,
} from "@/utils/paymentResume"
import {
  confirmCarryDelivery,
  confirmCarryPaymentReceived,
  evaluateCarryDeliveryState,
  confirmCarryPickup,
  reportCarryPaymentSent,
} from "@/services/carryDeliveryService"

type PackageSize = "envelope" | "small_box" | "backpack" | "medium_box"

interface CarryRequestWithDetails {
  id: string
  requester_id: string
  assigned_carrier_id: string | null
  accepted_offer_id: string | null
  item_title: string
  item_description: string
  item_size: PackageSize
  pickup_location: string
  delivery_location: string
  needed_by: string
  reward_amount: number
  pickup_photo_path: string | null
  status: "open" | "accepted" | "in_transit" | "delivered" | "cancelled"
  pickup_handed_over_at?: string | null
  requester_confirmed_at?: string | null
  carrier_confirmed_at?: string | null
  payment_status?: string | null
  payment_arrangement?: string | null
  updated_at?: string | null
  created_at: string
  requester?: {
    full_name: string | null
    university_name: string | null
    verification_status: string | null
  }
  carrier?: {
    full_name: string | null
    upi_id?: string | null
  } | null
}

interface CarryOfferItem {
  id: string
  request_id: string
  carrier_id: string
  message: string | null
  proposed_delivery_time: string | null
  status: "pending" | "accepted" | "rejected" | "cancelled"
  created_at: string
  request?: {
    item_title: string
    pickup_location: string
    delivery_location: string
    reward_amount: number
    status: string
    requester_id?: string
    assigned_carrier_id?: string | null
    pickup_handed_over_at?: string | null
    requester_confirmed_at?: string | null
    carrier_confirmed_at?: string | null
    payment_status?: string | null
    payment_arrangement?: string | null
    updated_at?: string | null
  }
  carrier?: {
    full_name: string | null
    university_name: string | null
  }
}

export function CarryPage() {
  const { user, profile, isVerified } = useAuth()
  const userId = user?.id
  const { navigate, queryParams } = useRouter()
  const focusedBookingId = queryParams.get("booking")

  const [activeTab, setActiveTab] = React.useState<"browse" | "requester" | "carrier">(() => queryParams.get("view") === "carrier" ? "carrier" : ["manage","requester"].includes(queryParams.get("view") || "") ? "requester" : "browse")
  const [requests, setRequests] = React.useState<CarryRequestWithDetails[]>([])
  const [incomingOffers, setIncomingOffers] = React.useState<CarryOfferItem[]>([])
  const [mySentOffers, setMySentOffers] = React.useState<CarryOfferItem[]>([])
  const [myRequests, setMyRequests] = React.useState<CarryRequestWithDetails[]>([])
  const lifecycle = (req: CarryRequestWithDetails) => ({status: req.status, paymentStatus: req.payment_status, amount: req.reward_amount})
  const offerLifecycle = (offer: CarryOfferItem) => ({
    status: offer.status === "accepted" ? offer.request?.status || offer.status : offer.status,
    paymentStatus: offer.status === "accepted" ? offer.request?.payment_status : null,
    amount: offer.request?.reward_amount,
  })
  const openService = (id: string) => navigate(serviceWorkspaceUrl("carry", id))
  const focusedRequest = myRequests.find(req => req.id === focusedBookingId && req.requester_id === userId)
  const focusedOffer = mySentOffers.find(offer => offer.request_id === focusedBookingId && offer.carrier_id === userId)
  const visibleRequests = myRequests.filter(req => req.requester_id === userId && (focusedBookingId ? req.id === focusedBookingId : isOperationalService(lifecycle(req))))
  const visibleOffers = mySentOffers.filter(offer => offer.carrier_id === userId && (focusedBookingId ? offer.request_id === focusedBookingId : isOperationalService(offerLifecycle(offer))))
  const visibleIncoming = incomingOffers.filter(offer => offer.status === "pending" && visibleRequests.some(req => req.id === offer.request_id && req.status === "open"))
  const displayedTab = focusedBookingId ? "detail" : activeTab
  const [isLoading, setIsLoading] = React.useState(true)
  const [fetchError, setFetchError] = React.useState<string | null>(null)
  const [actionLoadingId, setActionLoadingId] = React.useState<string | null>(null)
  const isSubmittingRequestRef = React.useRef(false)
  const isSubmittingOfferRef = React.useRef(false)
  const actionLoadingIdRef = React.useRef<string | null>(null)
  const isSubmittingReviewRef = React.useRef(false)

  // Filters
  const [selectedSize, setSelectedSize] = React.useState<string>("all")
  const [searchQuery, setSearchQuery] = React.useState("")

  // Create Request Modal
  const [isCreateModalOpen, setIsCreateModalOpen] = React.useState(false)
  const [isSubmittingRequest, setIsSubmittingRequest] = React.useState(false)
  const [newTitle, setNewTitle] = React.useState("")
  const [newSize, setNewSize] = React.useState<PackageSize>("small_box")
  const [newPickup, setNewPickup] = React.useState("")
  const [newDelivery, setNewDelivery] = React.useState("")
  const [newFee, setNewFee] = React.useState("50")
  const [newDeadline, setNewDeadline] = React.useState("")
  const [newDescription, setNewDescription] = React.useState("")
  const [photoFile, setPhotoFile] = React.useState<File | null>(null)
  const profileGuard = useProfileGuard()

  // Offer Modal
  const [offeringRequest, setOfferingRequest] = React.useState<CarryRequestWithDetails | null>(null)
  const [offerMessage, setOfferMessage] = React.useState("")
  const [offerEta, setOfferEta] = React.useState("")
  const [isSubmittingOffer, setIsSubmittingOffer] = React.useState(false)

  // Review Modal
  const [reviewDelivery, setReviewDelivery] = React.useState<CarryRequestWithDetails | null>(null)
  const [reviewRating, setReviewRating] = React.useState(5)
  const [reviewComment, setReviewComment] = React.useState("")
  const [isSubmittingReview, setIsSubmittingReview] = React.useState(false)

  // Location & Route Map & Profiles
  const [locationPickerTarget, setLocationPickerTarget] = React.useState<"pickup" | "delivery" | null>(null)
  const [viewProfileStudentId, setViewProfileStudentId] = React.useState<string | null>(null)
  const [reportTarget, setReportTarget] = React.useState<{ id: string; title: string; type: "user" | "carry" } | null>(null)
  const [routePreviewCarry, setRoutePreviewCarry] = React.useState<CarryRequestWithDetails | null>(null)
  const routePickup = React.useMemo(() => resolveCampusLocation(routePreviewCarry?.pickup_location), [routePreviewCarry?.pickup_location])
  const routeDestination = React.useMemo(() => resolveCampusLocation(routePreviewCarry?.delivery_location), [routePreviewCarry?.delivery_location])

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
  const [upiPaymentData, setUpiPaymentData] = React.useState<{
    amount: number
    txId: string
    requestId?: string
    payeeName?: string
    payeeUpi?: string | null
    isPayer?: boolean
    paymentStatus?: string | null
  }>({
    amount: 0,
    txId: "",
    payeeName: "Carrier",
    payeeUpi: null,
    isPayer: false,
    paymentStatus: null,
  })

  // Fetch Open Carry Requests
  const carryFeedRequest = React.useRef(0)
  const fetchCarryRequests = React.useCallback(async (background = false) => {
    const request = ++carryFeedRequest.current
    try {
      const { data, error } = await supabase
        .from("carry_requests")
        .select(`
          id, requester_id, assigned_carrier_id, accepted_offer_id, item_title,
          item_description, item_size, pickup_location, delivery_location,
          needed_by, reward_amount, pickup_photo_path, status, created_at,
          requester:public_profiles!carry_requests_requester_id_fkey(full_name, university_name, verification_status)
        `)
        .eq("status", "open")
        .order("created_at", { ascending: false })

      if (error) throw error

      const formatted: CarryRequestWithDetails[] = (data || []).map((c: any) => ({
        ...c,
        requester: Array.isArray(c.requester) ? c.requester[0] : c.requester,
      }))

      if (request !== carryFeedRequest.current) return
      setRequests(deduplicateById(formatted))
      setFetchError(null)
    } catch (err: any) {
      if (request !== carryFeedRequest.current) return
      console.error("[CarryPage] Fetch requests error:", err)
      if (background) return
      setFetchError(err.message || "Failed to load carry requests.")
      toast.error(err.message || "Failed to load carry requests.")
    } finally {
      if (request === carryFeedRequest.current) setIsLoading(false)
    }
  }, [])

  // Fetch User's Carry Requests & Offers (Concurrent Execution)
  const fetchUserCarryData = React.useCallback(async () => {
    if (!user) return
    try {
      // Concurrently query my created transport requests and sent carrier offers
      const [myReqsRes, sentOffersRes] = await Promise.all([
        supabase
          .from("carry_requests")
          .select(`
            id, requester_id, assigned_carrier_id, accepted_offer_id, item_title,
            item_description, item_size, pickup_location, delivery_location,
            needed_by, reward_amount, pickup_photo_path, status,
            pickup_handed_over_at, requester_confirmed_at, carrier_confirmed_at, payment_status, payment_arrangement, created_at, updated_at,
            carrier:public_profiles!carry_requests_assigned_carrier_id_fkey(full_name, upi_id)
          `)
          .eq("requester_id", user.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("carry_offers")
          .select(`
            id, request_id, carrier_id, message, proposed_delivery_time, status, created_at,
            request:carry_requests!carry_offers_request_id_fkey(
              item_title, pickup_location, delivery_location, reward_amount, status,
              requester_id, assigned_carrier_id, pickup_handed_over_at, requester_confirmed_at, carrier_confirmed_at, payment_status, payment_arrangement, updated_at
            ),
            carrier:public_profiles!carry_offers_carrier_id_fkey(full_name, university_name)
          `)
          .eq("carrier_id", user.id)
          .order("created_at", { ascending: false }),
      ])

      const myReqs = myReqsRes.data || []
      setMyRequests(deduplicateById(myReqs as CarryRequestWithDetails[]))
      setMySentOffers(deduplicateById((sentOffersRes.data || []) as any))

      // Incoming offers on my requests
      const myReqIds = myReqs.map((r) => r.id)
      if (myReqIds.length > 0) {
        const { data: offersData } = await supabase
          .from("carry_offers")
          .select(`
            id, request_id, carrier_id, message, proposed_delivery_time, status, created_at,
            request:carry_requests!carry_offers_request_id_fkey(item_title, pickup_location, delivery_location, reward_amount, status, requester_id),
            carrier:public_profiles!carry_offers_carrier_id_fkey(full_name, university_name)
          `)
          .in("request_id", myReqIds)
          .order("created_at", { ascending: false })

        setIncomingOffers(deduplicateById((offersData || []) as any))
      } else {
        setIncomingOffers([])
      }
    } catch (err: any) {
      console.error("[CarryPage] Fetch user carry error:", err)
    }
  }, [user])

  React.useEffect(() => {
    let ignore = false
    const run = async () => {
      if (!ignore) {
        await Promise.all([
          fetchCarryRequests(),
          user ? fetchUserCarryData() : Promise.resolve(),
        ])
      }
    }
    void run()
    return () => {
      ignore = true
    }
  }, [fetchCarryRequests, fetchUserCarryData, user])

  useRealtimeInvalidation({
    enabled: Boolean(userId && isVerified),
    topic: displayedTab === "browse" ? "carry-browse" : `carry-manage:${userId ?? ""}`,
    onRefresh: displayedTab === "browse" ? () => fetchCarryRequests(true) : fetchUserCarryData,
    cleanupScope: "carry",
    logLabel: "CarryPage",
  })

  // Create Request Handler with Profile Completeness Protection
  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    profileGuard.requireCompleteProfile(() => proceedCreateRequest(), "Package Delivery Request")
  }

  const proceedCreateRequest = async () => {
    if (isSubmittingRequestRef.current || isSubmittingRequest) return
    if (!user) return
    if (!isVerified) {
      toast.error("Student ID verification required before requesting item deliveries.")
      return
    }
    if (!newTitle.trim() || !newPickup.trim() || !newDelivery.trim()) {
      toast.error("Title, pickup, and delivery locations are required.")
      return
    }

    try {
      isSubmittingRequestRef.current = true
      setIsSubmittingRequest(true)
      let photoPath: string | null = null

      // Upload item photo if selected
      if (photoFile) {
        const ext = photoFile.name.split(".").pop() || "jpg"
        photoPath = `${user.id}/carry_${Date.now()}.${ext}`
        const { error: uploadErr } = await supabase.storage
          .from("carry-photos")
          .upload(photoPath, photoFile, { contentType: photoFile.type, upsert: true })

        if (uploadErr) {
          console.warn("[CarryPage] Photo upload fallback:", uploadErr)
          photoPath = null
        }
      }

      const { error: insertErr } = await supabase.from("carry_requests").insert({
        requester_id: user.id,
        item_title: newTitle.trim(),
        item_description: newDescription.trim() || "Peer item transport",
        item_size: newSize,
        pickup_location: newPickup.trim(),
        delivery_location: newDelivery.trim(),
        needed_by: newDeadline ? new Date(newDeadline).toISOString() : new Date(Date.now() + 86400000).toISOString(),
        reward_amount: parseFloat(newFee) || 0,
        pickup_photo_path: photoPath,
        status: "open",
      })

      if (insertErr) throw insertErr

      toast.success("Delivery request posted! Campus peers can now offer to carry.")
      setIsCreateModalOpen(false)
      setNewTitle("")
      setNewPickup("")
      setNewDelivery("")
      setNewFee("50")
      setNewDeadline("")
      setNewDescription("")
      setPhotoFile(null)
      await fetchCarryRequests()
      await fetchUserCarryData()
    } catch (err: any) {
      console.error("[CarryPage] Create request error:", err)
      toast.error(err.message || "Failed to create delivery request.")
    } finally {
      isSubmittingRequestRef.current = false
      setIsSubmittingRequest(false)
    }
  }

  // Submit Carrier Offer Handler with Profile Completeness Protection
  const handleConfirmOffer = async (e: React.FormEvent) => {
    e.preventDefault()
    profileGuard.requireCompleteProfile(() => proceedConfirmOffer(), "Carrier Delivery Offer")
  }

  const proceedConfirmOffer = async () => {
    if (isSubmittingOfferRef.current || isSubmittingOffer) return
    if (!user || !offeringRequest) return
    if (!isVerified) {
      toast.error("Student ID verification required before offering to carry.")
      return
    }

    try {
      isSubmittingOfferRef.current = true
      setIsSubmittingOffer(true)
      const { error } = await supabase.from("carry_offers").insert({
        request_id: offeringRequest.id,
        carrier_id: user.id,
        message: offerMessage.trim() || null,
        proposed_delivery_time: offerEta ? new Date(offerEta).toISOString() : null,
        status: "pending",
      })

      if (error) throw error

      toast.success("Offer submitted! The requester will review your proposal.")
      openService(offeringRequest.id)
      setOfferingRequest(null)
      setOfferMessage("")
      setOfferEta("")
      await fetchUserCarryData()
      setActiveTab("carrier")
    } catch (err: any) {
      console.error("[CarryPage] Submit offer error:", err)
      toast.error(err.message || "Failed to submit offer.")
    } finally {
      isSubmittingOfferRef.current = false
      setIsSubmittingOffer(false)
    }
  }

  // Accept Offer Handler with Profile Completeness Protection
  const handleAcceptOffer = async (offerId: string) => {
    profileGuard.requireCompleteProfile(() => proceedAcceptOffer(offerId), "Accepting Carry Offer")
  }

  const proceedAcceptOffer = async (offerId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = offerId
      setActionLoadingId(offerId)
      const { error } = await supabase.rpc("accept_carry_offer", {
        p_offer_id: offerId,
      })
      if (error) throw error
      toast.success("Offer accepted! Carrier has been assigned.")
      const requestId = incomingOffers.find(offer => offer.id === offerId)?.request_id
      if (requestId) openService(requestId)
      await fetchUserCarryData()
      await fetchCarryRequests()
    } catch (err: any) {
      console.error("[CarryPage] Accept offer error:", err)
      toast.error(err.message || "Failed to accept offer.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Sender handover, then assigned-carrier pickup; server locks and authorizes the transition.
  const handleConfirmPickup = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const inTransit = await confirmCarryPickup(requestId)
      toast.success(inTransit ? "Pickup confirmed. Package is in transit." : "Handover confirmed. Waiting for carrier.")
      await fetchUserCarryData()
    } catch (err: any) {
      console.error("[CarryPage] In-transit error:", err)
      toast.error(err.message || "Failed to update status.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Mutual Delivery Confirmation via confirm_mutual_completion RPC
  const handleConfirmDelivery = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      const res = await confirmCarryDelivery(requestId)
      if (res.fully_completed) {
        toast.success("Delivery confirmed and marked as delivered!")
      } else {
        toast.success("Delivery confirmed! Waiting for your peer to confirm.")
      }
      await fetchUserCarryData()
    } catch (err: any) {
      console.error("[CarryPage] Confirm delivery error:", err)
      toast.error(err.message || "Failed to confirm delivery.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  // Requester Action - Open UPI Modal after mutual delivery completion
  const handleOpenRequesterUPI = (req: CarryRequestWithDetails) => {
    const rewardAmount = Number(req.reward_amount ?? 0)
    if (user?.id) {
      savePendingPaymentIntent(user.id, "carry", req.id)
    }
    setUpiPaymentData({
      amount: rewardAmount,
      txId: req.id,
      requestId: req.id,
      payeeName: req.carrier?.full_name || "Assigned Carrier",
      payeeUpi: req.carrier?.upi_id || null,
      isPayer: true,
      paymentStatus: req.payment_status || "pending",
    })
    setShowUPI(true)
  }

  // Carrier Action - Open Receive Payment QR Modal
  const handleOpenCarrierUPI = (offer: CarryOfferItem) => {
    const rewardAmount = Number(offer.request?.reward_amount ?? 0)
    setUpiPaymentData({
      amount: rewardAmount,
      txId: offer.request_id,
      requestId: offer.request_id,
      payeeName: profile?.full_name || "Assigned Carrier",
      payeeUpi: profile?.upi_id || null,
      isPayer: false,
      paymentStatus: offer.request?.payment_status || "pending",
    })
    setShowUPI(true)
  }

  // Requester Action - Report Payment Sent
  const handleReportPaid = async (utr?: string) => {
    if (!upiPaymentData.requestId) return
    await reportCarryPaymentSent(upiPaymentData.requestId, utr)
    toast.success("Payment reported sent! Carrier will verify and confirm receipt.")
    await fetchUserCarryData()
  }

  // Carrier Action - Confirm Payment Received
  const handleConfirmPaymentReceived = async (requestId: string) => {
    if (actionLoadingIdRef.current) return
    try {
      actionLoadingIdRef.current = requestId
      setActionLoadingId(requestId)
      await confirmCarryPaymentReceived(requestId)
      setUpiPaymentData((prev) =>
        prev.requestId === requestId ? { ...prev, paymentStatus: "settled" } : prev
      )
      toast.success("Payment confirmed as received! Delivery finalized.")
      await fetchUserCarryData()
    } catch (err: any) {
      console.error("[CarryPage] Confirm payment received error:", err)
      toast.error(err.message || "Failed to confirm payment receipt.")
    } finally {
      actionLoadingIdRef.current = null
      setActionLoadingId(null)
    }
  }

  const activeCarryPaymentState = React.useMemo(() => {
    if (!upiPaymentData.requestId) return null
    const reqMatch = myRequests.find((r) => r.id === upiPaymentData.requestId)
    if (reqMatch) {
      return {
        paymentStatus: reqMatch.payment_status,
        settledAt: null,
        paymentArrangement: reqMatch.payment_arrangement,
        payeeUpi: reqMatch.carrier?.upi_id ?? null,
      }
    }
    const offerMatch = mySentOffers.find((o) => o.request_id === upiPaymentData.requestId)?.request
    if (offerMatch) {
      return {
        paymentStatus: offerMatch.payment_status,
        settledAt: null,
        paymentArrangement: offerMatch.payment_arrangement,
        payeeUpi: null,
      }
    }
    return null
  }, [myRequests, mySentOffers, upiPaymentData.requestId])

  const hasCheckedPaymentResumeRef = React.useRef(false)
  React.useEffect(() => {
    if (hasCheckedPaymentResumeRef.current || showUPI || !user?.id || !isVerified || isLoading) return
    const pendingId = getPendingPaymentIntent(user.id, "carry")
    if (!pendingId) {
      hasCheckedPaymentResumeRef.current = true
      return
    }
    if (focusedBookingId && pendingId !== focusedBookingId) return
    const match = myRequests.find((r) => r.id === pendingId)
    if (match && match.status === "delivered" && Number(match.reward_amount ?? 0) > 0 && (match.payment_status === "pending" || match.payment_status === "reported_paid" || !match.payment_status)) {
      hasCheckedPaymentResumeRef.current = true
      queueMicrotask(() => {
        navigate(serviceWorkspaceUrl("carry", match.id), { replace: true })
        handleOpenRequesterUPI(match)
      })
    } else if (myRequests.length > 0) {
      clearPendingPaymentIntent(user.id, "carry", pendingId)
      hasCheckedPaymentResumeRef.current = true
    }
  }, [isLoading, isVerified, myRequests, showUPI, user?.id, navigate, focusedBookingId])

  // Submit Review
  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmittingReviewRef.current || isSubmittingReview) return
    if (!user || !reviewDelivery) return

    try {
      isSubmittingReviewRef.current = true
      setIsSubmittingReview(true)
      const targetId = reviewDelivery.assigned_carrier_id || reviewDelivery.requester_id
      const { error } = await supabase.from("reviews").insert({
        reviewer_id: user.id,
        reviewee_id: targetId,
        exchange_type: "carry",
        carry_request_id: reviewDelivery.id,
        rating: reviewRating,
        comment: reviewComment.trim() || null,
      })
      if (error) throw error

      toast.success("Delivery feedback submitted!")
      setReviewDelivery(null)
      setReviewComment("")
      setReviewRating(5)
    } catch (err: any) {
      console.error("[CarryPage] Review submit error:", err)
      toast.error(err.message || "Failed to submit review.")
    } finally {
      isSubmittingReviewRef.current = false
      setIsSubmittingReview(false)
    }
  }

  const filteredRequests = requests.filter((r) => {
    const matchesSize = selectedSize === "all" || r.item_size === selectedSize
    const q = searchQuery.toLowerCase().trim()
    const matchesSearch =
      !q ||
      r.item_title.toLowerCase().includes(q) ||
      r.pickup_location.toLowerCase().includes(q) ||
      r.delivery_location.toLowerCase().includes(q)
    return matchesSize && matchesSearch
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
      {focusedBookingId ? <ServiceWorkspaceHeader service="carry" record={focusedRequest ? lifecycle(focusedRequest) : focusedOffer ? offerLifecycle(focusedOffer) : undefined} title={focusedRequest?.item_title || focusedOffer?.request?.item_title} role={focusedRequest ? "Requester" : focusedOffer ? "Carrier" : undefined} onBack={() => {const tab = focusedRequest ? "requester" : "carrier"; setActiveTab(tab); navigate("/carry?view=" + tab)}} onHistory={() => navigate("/activity")} /> : <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-primary/20 bg-primary/10 text-primary text-[11px] font-semibold">
            <Package className="size-3.5" />
            <span>Peer Deliveries & Campus Transport</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground mt-1">
            CARRY — Peer Item Transport
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Get textbooks, dorm packages, lab equipment, and food delivered across campus by students already headed that way.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <Button
              onClick={() => setIsCreateModalOpen(true)}
              className="gap-1.5 text-xs font-semibold cursor-pointer shadow-xs"
            >
              <Plus className="size-4" />
              <span>Request Delivery</span>
            </Button>
          )}
        </div>
      </div>}

      {/* Tab Controls */}
      {!focusedBookingId && <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="grid grid-cols-3 gap-1 bg-muted/60 p-1 rounded-xl w-full sm:w-auto min-w-0">
            {([["browse", "Browse"], ...(user ? [["requester", "My Requests"], ["carrier", "My Deliveries"]] : [])] as const).map(([tab, label]) => (
              <button key={tab} type="button" aria-pressed={activeTab === tab}
                onClick={() => setActiveTab(tab as "browse" | "requester" | "carrier")}
                className={`min-w-0 px-1.5 sm:px-4 min-h-11 rounded-lg text-[11px] sm:text-xs font-semibold leading-tight text-center transition-colors ${activeTab === tab ? "bg-card shadow-xs text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {label}
              </button>
            ))}
          </div>

        {displayedTab === "browse" && (
          <div className="relative w-full sm:w-64">
            <Input
              type="search"
              placeholder="Search pickup or item..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8.5 h-9 text-xs"
            />
            <Search className="size-3.5 text-muted-foreground absolute left-2.5 top-2.5 pointer-events-none" />
          </div>
        )}
      </div>}

      {/* BROWSE TAB */}
      {displayedTab === "browse" && (
        <div className="space-y-4">
          {/* Size Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {[
              { id: "all", label: "All Sizes" },
              { id: "envelope", label: "Envelope / Document" },
              { id: "small_box", label: "Small Box" },
              { id: "backpack", label: "Backpack / Gear" },
              { id: "medium_box", label: "Medium Box" },
            ].map((size) => {
              const isSelected = selectedSize === size.id
              return (
                <button
                  key={size.id}
                  type="button"
                  onClick={() => setSelectedSize(size.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors cursor-pointer border ${
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground font-semibold"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {size.label}
                </button>
              )
            })}
          </div>

          {isLoading ? (
            <div className="min-h-[30vh] flex flex-col items-center justify-center space-y-3">
              <Loader2 className="size-7 text-primary animate-spin" />
              <span className="text-xs text-muted-foreground font-mono">Loading delivery requests...</span>
            </div>
          ) : fetchError ? (
            <EmptyState mascotPose="carry"
              variant="error"
              title="Failed to load delivery requests"
              description={fetchError}
              actionLabel="Try Again"
              onAction={() => void fetchCarryRequests()}
            />
          ) : requests.length === 0 ? (
            <EmptyState mascotPose="carry"
              variant="no-data"
              title="No open delivery requests"
              description="No classmates have posted package delivery requests yet. Need a book, charger, or package moved across campus? Post your request!"
              actionLabel={user ? "Post Delivery Request" : undefined}
              onAction={user ? () => setIsCreateModalOpen(true) : undefined}
              className={user ? "lg:pb-32" : ""}
            />
          ) : filteredRequests.length === 0 ? (
            <EmptyState mascotPose="carry"
              variant="filtered-empty"
              title="No package requests match your filters"
              description={`No delivery requests match "${searchQuery || selectedSize}". Try clearing your search query or selecting "All Sizes".`}
              actionLabel="Clear Filters"
              onAction={() => {
                setSearchQuery("")
                setSelectedSize("all")
              }}
            />
          ) : (
            <div className={`grid gap-5 ${filteredRequests.length === 1 ? 'grid-cols-1 max-w-md' : filteredRequests.length === 2 ? 'grid-cols-1 md:grid-cols-2 max-w-3xl' : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'}`}>
              {filteredRequests.map((req) => {
                const isRequester = user?.id === req.requester_id
                return (
                  <Card key={req.id} className="min-w-0 border-border/80 flex flex-col justify-between overflow-hidden shadow-xs hover:border-primary/40 transition-all">
                    <CardHeader className="p-4 pb-2 min-w-0">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <CardTitle className="min-w-0 flex-1 text-base font-semibold truncate text-foreground">
                          {req.item_title}
                        </CardTitle>
                        <Badge className="shrink-0 whitespace-nowrap text-[10px] capitalize font-bold">
                          {req.item_size.replace(/_/g, " ")}
                        </Badge>
                      </div>
                      <CardDescription className="text-xs line-clamp-1 break-words">
                        {req.item_description || "Peer delivery request"}
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="p-4 pt-1 space-y-2 text-xs">
                      {/* Reward fee */}
                      <div className="flex items-baseline justify-between pt-1">
                        <div>
                          <span className="text-lg font-bold font-mono text-foreground">₹{req.reward_amount}</span>
                          <span className="text-[11px] text-muted-foreground font-medium"> peer reward</span>
                        </div>
                        {req.needed_by ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-700 dark:text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                            <Clock className="size-2.5" />
                            <span>Needed by {new Date(req.needed_by).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground font-mono">Flexible timing</span>
                        )}
                      </div>

                      {/* Route */}
                      <div className="space-y-1.5 bg-muted/40 p-2.5 rounded-xl border border-border/60 text-[11px]">
                        <div className="flex items-center gap-1.5 text-muted-foreground truncate">
                          <MapPin className="size-3 text-primary shrink-0" />
                          <span className="font-semibold text-foreground shrink-0">Pickup:</span>
                          <span className="truncate">{req.pickup_location}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-muted-foreground truncate">
                          <Navigation className="size-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span className="font-semibold text-foreground shrink-0">Drop-off:</span>
                          <span className="truncate">{req.delivery_location}</span>
                        </div>
                      </div>

                      {req.needed_by && (
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono">
                          <Clock className="size-3 text-primary shrink-0" />
                          <span>Needed by: {formatReadableDateTime(req.needed_by)}</span>
                        </div>
                      )}

                      {/* Requester Info & Profile */}
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t border-border/50">
                        <button
                          type="button"
                          onClick={() => setViewProfileStudentId(req.requester_id)}
                          className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer text-left"
                          title="View student profile & reputation"
                        >
                          <User className="size-3" />
                          <span className="font-medium underline-offset-2 hover:underline">{req.requester?.full_name || "Campus Student"}</span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          {req.requester?.verification_status === "verified" && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                              <ShieldCheck className="size-3" />
                              <span>Verified</span>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setReportTarget({ id: req.id, title: req.item_title, type: "carry" })}
                            className="text-muted-foreground/70 hover:text-destructive transition-colors cursor-pointer p-0.5"
                            title="Report this delivery request"
                          >
                            <ShieldAlert className="size-3" />
                          </button>
                        </div>
                      </div>
                    </CardContent>

                    <CardFooter className="p-4 pt-2 border-t border-border/60 flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setRoutePreviewCarry(req)}
                        className="text-xs h-8 cursor-pointer gap-1 text-muted-foreground hover:text-foreground"
                        title="View Delivery Route Map"
                      >
                        <Navigation className="size-3" />
                        <span>Map</span>
                      </Button>

                      {isRequester ? (
                        <span className="text-xs text-muted-foreground italic flex-1 text-center py-1">
                          Your transport request
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => setOfferingRequest(req)}
                          className="flex-1 text-xs font-semibold cursor-pointer shadow-xs gap-1.5"
                        >
                          <Truck className="size-3.5" />
                          <span>Offer to Carry</span>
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

      {/* MANAGE TAB */}
      {displayedTab !== "browse" && (
        <div className="space-y-8">
          {/* Requester: My Requests & Incoming Offers */}
          {(focusedBookingId ? !!focusedRequest : activeTab === "requester") && <div className="space-y-4">
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Package className="size-4 text-primary" />
              <span>Deliveries You Requested</span>
            </h2>

            {visibleRequests.length === 0 ? (
              <EmptyState mascotPose="carry"
                variant="no-data"
                title="No delivery requests posted"
                description="Need textbooks, lab gear, or dorm items transported across campus? Post a delivery request for nearby peers."
                actionLabel="Request Peer Delivery"
                onAction={() => setIsCreateModalOpen(true)}
              />
            ) : (
              <div className={focusedBookingId ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 md:grid-cols-2 gap-4"}>
                {visibleRequests.map((req) => {
                  if (!focusedBookingId && req.status !== "open") return <ServiceWorkspaceLink key={req.id} title={req.item_title} subtitle={`${req.pickup_location} → ${req.delivery_location} · ₹${req.reward_amount}`} record={lifecycle(req)} onOpen={() => openService(req.id)} />
                  const evalState = evaluateCarryDeliveryState({
                    requestStatus: req.status,
                    pickupHandedOverAt: req.pickup_handed_over_at,
                    requesterConfirmedAt: req.requester_confirmed_at,
                    carrierConfirmedAt: req.carrier_confirmed_at,
                    paymentStatus: req.payment_status,
                    rewardAmount: req.reward_amount,
                    userRole: "requester",
                  })

                  return (
                  <Card key={req.id} className="border-border/80">
                    <CardHeader className="p-4 pb-2">
                      <div className="flex items-start justify-between">
                        <div>
                          <CardTitle className="text-sm font-semibold">{req.item_title}</CardTitle>
                          <CardDescription className="text-xs">
                            {req.pickup_location} → {req.delivery_location}
                          </CardDescription>
                        </div>
                        <StatusBadge status={evalState.displayStatus} showIcon />
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-1 space-y-1.5 text-xs text-muted-foreground">
                      <p>Reward fee: <span className="font-semibold text-foreground">₹{req.reward_amount}</span></p>
                      <p>Package size: <span className="capitalize">{req.item_size.replace(/_/g, " ")}</span></p>
                      {(req.status === "accepted" || req.status === "in_transit" || req.status === "delivered") && evalState.helperText && (
                        <p className="text-[11px] text-foreground/80 font-medium pt-0.5">{evalState.helperText}</p>
                      )}
                      {(req.status === "accepted" || req.status === "in_transit" || req.status === "delivered") && (
                        <ContactHandoffCard
                          viewerId={isVerified ? userId : undefined}
                          service="carry"
                          requestId={req.id}
                        />
                      )}
                    </CardContent>
                    <CardFooter className="p-4 pt-2 border-t border-border/60 flex items-center justify-end gap-2 flex-wrap">
                      {req.status === "open" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setCancelModalState({
                            isOpen: true,
                            requestId: req.id,
                            title: `Transport: ${req.item_title}`,
                          })}
                          className="text-xs h-8 text-destructive cursor-pointer hover:bg-destructive/10"
                        >
                          Cancel Request
                        </Button>
                      )}
                      {req.status === "accepted" && (
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                            {req.pickup_handed_over_at ? "Waiting for carrier confirmation" : "Awaiting package handover"}
                          </Badge>
                          {isVerified && !req.pickup_handed_over_at && (
                            <Button size="sm" disabled={actionLoadingId === req.id} onClick={() => handleConfirmPickup(req.id)}>
                              Confirm package handover
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDisputeModalState({
                              isOpen: true,
                              transactionId: req.id,
                              respondentId: req.assigned_carrier_id || "",
                              title: `Package: ${req.item_title}`,
                            })}
                            className="text-xs h-8 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10 gap-1.5 cursor-pointer"
                          >
                            <ShieldAlert className="size-3.5" />
                            <span>File Dispute</span>
                          </Button>
                        </div>
                      )}
                      {req.status === "in_transit" && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canConfirmDelivery && (
                            <Button
                              size="sm"
                              disabled={actionLoadingId === req.id}
                              onClick={() => handleConfirmDelivery(req.id)}
                              className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                            >
                              {actionLoadingId === req.id && <Loader2 className="size-3 animate-spin" />}
                              <span>Confirm Delivery</span>
                            </Button>
                          )}
                          {evalState.isAwaitingPeerConfirmation && (
                            <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                              Confirmed — Waiting for Carrier
                            </Badge>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDisputeModalState({
                              isOpen: true,
                              transactionId: req.id,
                              respondentId: req.assigned_carrier_id || "",
                              title: `Package: ${req.item_title}`,
                            })}
                            className="text-xs h-8 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10 gap-1.5 cursor-pointer"
                          >
                            <ShieldAlert className="size-3.5" />
                            <span>File Dispute</span>
                          </Button>
                        </div>
                      )}
                      {req.status === "delivered" && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {evalState.canOpenUPI && (
                            <Button
                              size="sm"
                              onClick={() => handleOpenRequesterUPI(req)}
                              className="text-xs h-8 gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white"
                            >
                              <QrCode className="size-3.5" />
                              <span>Pay with UPI</span>
                            </Button>
                          )}
                          {evalState.isAwaitingReceipt && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                              <CheckCircle2 className="size-3 text-emerald-600" />
                              <span>Payment Reported • Awaiting Carrier Receipt</span>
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
                            onClick={() => setReviewDelivery(req)}
                            className="text-xs h-8 gap-1.5 cursor-pointer"
                          >
                            <Star className="size-3.5 text-amber-500 fill-amber-500" />
                            <span>Rate Carrier</span>
                          </Button>
                        </div>
                      )}
                    </CardFooter>
                  </Card>
                  )
                })}
              </div>
            )}

            {/* Incoming Carrier Offers */}
            {visibleIncoming.length > 0 && (
              <div className="pt-2 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Carrier Offers on Your Requests</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {visibleIncoming.map((offer) => (
                    <Card key={offer.id} className="border-border/80 p-3 flex flex-col justify-between">
                      <div className="space-y-1 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-foreground">
                            Carrier: {offer.carrier?.full_name}
                          </span>
                          <StatusBadge status={offer.status} showIcon />
                        </div>
                        <p className="text-muted-foreground text-[11px]">
                          Item: {offer.request?.item_title}
                        </p>
                        {offer.message && <p className="italic text-muted-foreground text-[11px]">"{offer.message}"</p>}
                      </div>

                      {offer.status === "pending" && (
                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60 mt-2">
                          <Button
                            size="sm"
                            disabled={actionLoadingId === offer.id}
                            onClick={() => handleAcceptOffer(offer.id)}
                            className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === offer.id && <Loader2 className="size-3 animate-spin" />}
                            <span>Accept Carrier</span>
                          </Button>
                        </div>
                      )}
                    </Card>
                  ))}
                </div>
              </div>
            )}
          </div>}

          {/* Carrier: My Sent Offers */}
          {(focusedBookingId ? !!focusedOffer : activeTab === "carrier") && <div className="space-y-4">
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Truck className="size-4 text-primary" />
              <span>Deliveries You Offered to Carry</span>
            </h2>

            {visibleOffers.length === 0 ? (
              <EmptyState mascotPose="carry"
                variant="no-data"
                title="No delivery offers submitted"
                description="Heading across campus? Check open delivery requests and earn rewards by carrying items along your route."
                actionLabel="Browse Campus Requests"
                onAction={() => setActiveTab("browse")}
              />
            ) : (
              <div className={focusedBookingId ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 md:grid-cols-2 gap-4"}>
                {visibleOffers.map((offer) => {
                  if (!focusedBookingId) return <ServiceWorkspaceLink key={offer.id} title={offer.request?.item_title || "Delivery"} subtitle={`${offer.request?.pickup_location || "Campus"} → ${offer.request?.delivery_location || "Campus"}`} record={offerLifecycle(offer)} onOpen={() => openService(offer.request_id)} />
                  const evalState = evaluateCarryDeliveryState({
                    requestStatus: offer.request?.status,
                    offerStatus: offer.status,
                    pickupHandedOverAt: offer.request?.pickup_handed_over_at,
                    requesterConfirmedAt: offer.request?.requester_confirmed_at,
                    carrierConfirmedAt: offer.request?.carrier_confirmed_at,
                    paymentStatus: offer.request?.payment_status,
                    rewardAmount: offer.request?.reward_amount,
                    userRole: "carrier",
                  })

                  return (
                  <Card key={offer.id} className="border-border/80">
                    <CardHeader className="p-4 pb-2">
                      <div className="flex items-start justify-between">
                        <div>
                          <CardTitle className="text-sm font-semibold">
                            {offer.request?.item_title ?? "Delivery offer"}
                          </CardTitle>
                          <CardDescription className="text-xs">
                            {offer.request
                              ? `${offer.request.pickup_location} → ${offer.request.delivery_location}`
                              : "Delivery details unavailable"}
                          </CardDescription>
                        </div>
                        <StatusBadge status={evalState.displayStatus} showIcon />
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-1 space-y-1.5 text-xs text-muted-foreground">
                      {offer.request?.reward_amount != null && (
                        <p>Fee reward: <span className="font-semibold text-foreground">₹{offer.request.reward_amount}</span></p>
                      )}
                      {offer.message && <p className="italic text-[11px]">"{offer.message}"</p>}
                      {offer.status === "accepted" && evalState.helperText && (
                        <p className="text-[11px] text-foreground/80 font-medium pt-0.5">{evalState.helperText}</p>
                      )}
                      {offer.status === "accepted" && (
                        <ContactHandoffCard
                          viewerId={isVerified ? userId : undefined}
                          service="carry"
                          requestId={offer.request_id}
                        />
                      )}
                    </CardContent>
                    {offer.status === "accepted" && (
                      <CardFooter className="p-4 pt-2 border-t border-border/60 flex items-center justify-end gap-2 flex-wrap">
                        {isVerified && evalState.canMarkInTransit && (
                          <Button
                            size="sm"
                            disabled={actionLoadingId === offer.request_id}
                            onClick={() => handleConfirmPickup(offer.request_id)}
                            className="text-xs h-7 cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === offer.request_id && <Loader2 className="size-3 animate-spin" />}
                            <span>Confirm pickup & start delivery</span>
                          </Button>
                        )}
                        {evalState.canConfirmDelivery && (
                          <Button
                            size="sm"
                            disabled={actionLoadingId === offer.request_id}
                            onClick={() => handleConfirmDelivery(offer.request_id)}
                            className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === offer.request_id && <Loader2 className="size-3 animate-spin" />}
                            <span>Confirm Delivery</span>
                          </Button>
                        )}
                        {evalState.isAwaitingPeerConfirmation && (
                          <Badge variant="outline" className="text-[11px] border-amber-500/30 text-amber-700 dark:text-amber-300 bg-amber-500/10">
                            Confirmed — Waiting for Requester
                          </Badge>
                        )}
                        {evalState.canReceivePayment && offer.request && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleOpenCarrierUPI(offer)}
                            className="text-xs h-7 gap-1 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10 cursor-pointer"
                          >
                            <QrCode className="size-3" />
                            <span>Receive payment</span>
                          </Button>
                        )}
                        {evalState.canConfirmPaymentReceipt && (
                          <Button
                            size="sm"
                            disabled={actionLoadingId === offer.request_id}
                            onClick={() => handleConfirmPaymentReceived(offer.request_id)}
                            className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer gap-1.5"
                          >
                            {actionLoadingId === offer.request_id && <Loader2 className="size-3 animate-spin" />}
                            <CheckCircle2 className="size-3" />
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
                          onClick={() => setViewProfileStudentId(offer.request?.requester_id || null)}
                          className="text-xs h-7 gap-1 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10 cursor-pointer"
                        >
                          <MessageSquare className="size-3" />
                          <span>Contact Requester (WhatsApp)</span>
                        </Button>
                      </CardFooter>
                    )}
                  </Card>
                  )
                })}
              </div>
            )}
          </div>}
          {focusedBookingId && !focusedRequest && !focusedOffer && <EmptyState mascotPose="carry" variant="no-data" title={isLoading ? "Loading booking…" : "Booking unavailable"} description="Only authorized participants can open this workspace." actionLabel="Back to deliveries" onAction={() => {setActiveTab("browse"); navigate("/carry")}} />}
        </div>
      )}

      {/* Create Delivery Modal */}
      <Dialog open={isCreateModalOpen} onOpenChange={setIsCreateModalOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col p-0 overflow-hidden sm:rounded-2xl">
          <DialogHeader className="p-4 sm:p-5 border-b border-border/60 shrink-0">
            <DialogTitle className="text-base font-semibold">Request Peer Delivery</DialogTitle>
            <DialogDescription className="text-xs">
              Post an item that needs to be transported between campus locations.
            </DialogDescription>
          </DialogHeader>

          {!isVerified ? (
            <div className="p-6">
              <EmptyState mascotPose="carry"
                variant="unverified"
                title="Student Verification Required"
                description="To prevent package loss and ensure campus trust, only verified students can request or carry peer packages. Upload your student ID to verify."
                actionLabel="Verify Student ID"
                onAction={() => {
                  setIsCreateModalOpen(false)
                  navigate("/verify-student")
                }}
              />
            </div>
          ) : (
            <form onSubmit={handleCreateRequest} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3.5 text-xs">
                <div className="space-y-1">
                  <Label htmlFor="c-title" className="text-xs font-semibold">Item Title *</Label>
                  <Input
                    id="c-title"
                    placeholder="e.g. Organic Chemistry Textbook & Notes"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    disabled={isSubmittingRequest}
                    className="h-9 text-xs"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="c-size" className="text-xs font-semibold">Package Size *</Label>
                    <select
                      id="c-size"
                      value={newSize}
                      onChange={(e) => setNewSize(e.target.value as any)}
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
                    >
                      <option value="envelope">Envelope / Doc</option>
                      <option value="small_box">Small Box</option>
                      <option value="backpack">Backpack / Bag</option>
                      <option value="medium_box">Medium Box</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="c-fee" className="text-xs font-semibold">Reward Fee (₹) *</Label>
                      <span className="text-[10px] text-muted-foreground font-mono">Peer UPI</span>
                    </div>
                    <Input
                      id="c-fee"
                      type="number"
                      placeholder="₹50"
                      value={newFee}
                      onChange={(e) => setNewFee(e.target.value)}
                      disabled={isSubmittingRequest}
                      className="h-9 text-xs font-mono"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="c-pickup" className="text-xs font-semibold">Pickup Location *</Label>
                    <button
                      type="button"
                      onClick={() => setLocationPickerTarget("pickup")}
                      className="text-[11px] text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <MapPin className="size-3" />
                      <span>Choose on Map</span>
                    </button>
                  </div>
                  <Input
                    id="c-pickup"
                    placeholder="e.g. MSRUAS Central Library / Science Block"
                    value={newPickup}
                    onChange={(e) => setNewPickup(e.target.value)}
                    disabled={isSubmittingRequest}
                    className="h-9 text-xs"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="c-delivery" className="text-xs font-semibold">Delivery Destination *</Label>
                    <button
                      type="button"
                      onClick={() => setLocationPickerTarget("delivery")}
                      className="text-[11px] text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <MapPin className="size-3" />
                      <span>Choose on Map</span>
                    </button>
                  </div>
                  <Input
                    id="c-delivery"
                    placeholder="e.g. West Campus Dorm Block B Lobby"
                    value={newDelivery}
                    onChange={(e) => setNewDelivery(e.target.value)}
                    disabled={isSubmittingRequest}
                    className="h-9 text-xs"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="c-deadline" className="text-xs font-semibold">Delivery Deadline (Optional)</Label>
                  <Input
                    id="c-deadline"
                    type="datetime-local"
                    value={newDeadline}
                    onChange={(e) => setNewDeadline(e.target.value)}
                    disabled={isSubmittingRequest}
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="c-photo" className="text-xs font-semibold">Item Photo (Optional)</Label>
                    <span className="text-[10px] text-muted-foreground font-mono">JPG, PNG, WEBP • Max 5MB</span>
                  </div>
                  {photoFile ? (
                    <div className="flex items-center gap-2.5 p-2 rounded-lg bg-muted/50 border border-border/80">
                      <div className="size-10 rounded-md bg-muted overflow-hidden shrink-0 border border-border">
                        <img
                          src={URL.createObjectURL(photoFile)}
                          alt="Package preview"
                          className="size-full object-cover"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-foreground truncate">{photoFile.name}</p>
                        <p className="text-[10px] text-muted-foreground font-mono">
                          {(photoFile.size / 1024 / 1024).toFixed(2)} MB
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPhotoFile(null)}
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive cursor-pointer"
                      >
                        <X className="size-3.5" />
                        <span className="sr-only">Remove photo</span>
                      </Button>
                    </div>
                  ) : (
                    <Input
                      id="c-photo"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
                      disabled={isSubmittingRequest}
                      className="h-9 text-xs cursor-pointer"
                    />
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="c-desc" className="text-xs font-semibold">Notes for Carrier (Optional)</Label>
                  <Textarea
                    id="c-desc"
                    placeholder="Handle with care. Call when reaching lobby."
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    disabled={isSubmittingRequest}
                    className="text-xs min-h-[60px]"
                  />
                </div>
              </div>

              <DialogFooter className="p-4 border-t border-border/60 bg-muted/20 shrink-0 flex flex-row items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsCreateModalOpen(false)}
                  disabled={isSubmittingRequest}
                  className="cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmittingRequest}
                  className="gap-1.5 cursor-pointer font-semibold"
                >
                  {isSubmittingRequest ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                  <span>Post Request</span>
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Offer to Carry Modal */}
      <Dialog open={!!offeringRequest} onOpenChange={(open) => !open && setOfferingRequest(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Offer to Carry</DialogTitle>
            <DialogDescription className="text-xs">
              Offer to transport {offeringRequest?.item_title}.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmOffer} className="space-y-3 py-2 text-xs">
            <div className="p-2.5 rounded-lg bg-muted text-xs space-y-1">
              <p className="font-semibold text-foreground">{offeringRequest?.item_title}</p>
              <p className="text-muted-foreground">
                Route: {offeringRequest?.pickup_location} → {offeringRequest?.delivery_location}
              </p>
              <p className="font-mono text-primary font-bold">
                Reward: ₹{offeringRequest?.reward_amount}
              </p>
            </div>

            <div className="space-y-1">
              <Label htmlFor="o-eta" className="text-xs">Estimated Delivery Time</Label>
              <Input
                id="o-eta"
                type="datetime-local"
                value={offerEta}
                onChange={(e) => setOfferEta(e.target.value)}
                disabled={isSubmittingOffer}
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="o-msg" className="text-xs">Message / Route Plan</Label>
              <Textarea
                id="o-msg"
                placeholder="I am walking from Science block to West dorms right now and can drop this off on my way!"
                value={offerMessage}
                onChange={(e) => setOfferMessage(e.target.value)}
                disabled={isSubmittingOffer}
                className="text-xs min-h-[60px]"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOfferingRequest(null)}
                disabled={isSubmittingOffer}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isSubmittingOffer}
                className="gap-1.5 cursor-pointer"
              >
                {isSubmittingOffer ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                <span>Send Offer</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Review Modal */}
      <Dialog open={!!reviewDelivery} onOpenChange={(open) => !open && setReviewDelivery(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Rate Delivery Experience</DialogTitle>
            <DialogDescription className="text-xs">
              Provide feedback for the completed transport of {reviewDelivery?.item_title}.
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
                      star <= reviewRating ? "text-amber-500 fill-amber-500" : "text-muted-foreground/40"
                    }`}
                  />
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <Label htmlFor="cr-comment" className="text-xs">Feedback</Label>
              <Textarea
                id="cr-comment"
                placeholder="Prompt delivery and careful handling!"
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
                onClick={() => setReviewDelivery(null)}
                disabled={isSubmittingReview}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isSubmittingReview}>
                {isSubmittingReview ? <Loader2 className="size-3.5 animate-spin" /> : <span>Submit Feedback</span>}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Map Location Picker */}
      <LocationPickerModal
        isOpen={!!locationPickerTarget}
        onClose={() => setLocationPickerTarget(null)}
        initialLocationName={locationPickerTarget === "pickup" ? newPickup : newDelivery}
        onSelect={(loc) => {
          if (locationPickerTarget === "pickup") {
            setNewPickup(loc.name)
          } else if (locationPickerTarget === "delivery") {
            setNewDelivery(loc.name)
          }
        }}
        title={locationPickerTarget === "pickup" ? "Select Campus Pickup Point" : "Select Campus Drop-off Point"}
      />

      {/* Delivery Route Preview Modal */}
      <Dialog open={!!routePreviewCarry} onOpenChange={(open) => !open && setRoutePreviewCarry(null)}>
        <DialogContent className="max-w-lg p-0 overflow-hidden sm:rounded-2xl">
          <DialogHeader className="p-4 pb-2 border-b border-border/80">
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <Navigation className="size-4 text-accent" />
              <span>Package Transit Route Map</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              {routePreviewCarry?.pickup_location} → {routePreviewCarry?.delivery_location}
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 space-y-3">
            {routePickup && routeDestination ? (
              <CampusMap height="280px" selectedLocation={routePickup} destinationLocation={routeDestination} showRoute />
            ) : (
              <p role="status" className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
                Route map unavailable: one or both locations are saved as text rather than a map pin or known landmark.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-primary/5 border border-primary/20">
                <span className="text-[10px] text-muted-foreground uppercase font-mono block">Pickup:</span>
                <span className="font-semibold text-foreground truncate block">{routePreviewCarry?.pickup_location}</span>
              </div>
              <div className="p-2.5 rounded-lg bg-emerald-500/5 border border-emerald-500/20">
                <span className="text-[10px] text-muted-foreground uppercase font-mono block">Delivery Destination:</span>
                <span className="font-semibold text-foreground truncate block">{routePreviewCarry?.delivery_location}</span>
              </div>
            </div>
          </div>

          <DialogFooter className="p-4 pt-2 border-t border-border/80">
            <Button size="sm" variant="outline" onClick={() => setRoutePreviewCarry(null)} className="text-xs">
              Close Route
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
          service="carry"
          requestId={cancelModalState.requestId}
          title={cancelModalState.title}
          onSuccess={async () => {
            setCancelModalState({ isOpen: false, requestId: "", title: "" })
            await fetchUserCarryData()
            await fetchCarryRequests()
          }}
        />
      )}

      {/* Transaction Dispute Modal */}
      {disputeModalState.isOpen && (
        <DisputeModal
          isOpen={disputeModalState.isOpen}
          onClose={() => setDisputeModalState({ isOpen: false, transactionId: "", respondentId: "", title: "" })}
          service="carry"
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
        key={upiPaymentData.txId || "carry-upi"}
        isOpen={showUPI}
        onClose={() => {
          setShowUPI(false)
          if (user?.id) clearPendingPaymentIntent(user.id, "carry", upiPaymentData.requestId)
        }}
        userId={user?.id}
        payeeUpi={activeCarryPaymentState && upiPaymentData.isPayer ? (activeCarryPaymentState.payeeUpi ?? upiPaymentData.payeeUpi ?? null) : (upiPaymentData.payeeUpi || null)}
        payeeName={upiPaymentData.payeeName || "Assigned Carrier"}
        amount={upiPaymentData.amount}
        txId={upiPaymentData.txId}
        service="carry"
        isPayer={upiPaymentData.isPayer}
        paymentStatus={activeCarryPaymentState?.paymentStatus ?? upiPaymentData.paymentStatus}
        settledAt={activeCarryPaymentState?.settledAt}
        paymentArrangement={activeCarryPaymentState?.paymentArrangement}
        onOpenUpiApp={() => {
          if (user?.id && upiPaymentData.requestId) {
            savePendingPaymentIntent(user.id, "carry", upiPaymentData.requestId)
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
          if (user?.id) clearPendingPaymentIntent(user.id, "carry", targetId)
          if (targetId) {
            navigate(`/receipt?service=carry&id=${encodeURIComponent(targetId)}&celebrate=1`)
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
