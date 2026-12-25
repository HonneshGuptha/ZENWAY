import { describe, it, expect, vi } from "vitest"
import { rentalHandoverState } from "@/services/rentalHandoverService"
import { isRentalLocationEligible } from "@/services/rentalLocationService"
vi.mock("@/lib/supabase", () => ({supabase:{}}))
const start=Date.parse("2026-12-25T10:00:00Z"), end=start+3600000
const booking={ id:"synthetic",status:"accepted",handover_required:true, start_time:new Date(start).toISOString(),end_time:new Date(end).toISOString(),renter_pickup_at:null as string | null }
describe("RENT verified handover",()=>{
  it("gates both steps by scheduled time and prior renter receipt",()=>{
    expect(rentalHandoverState(booking,"renter",start-1)?.canConfirm).toBe(false)
    expect(rentalHandoverState(booking,"renter",start)?.canConfirm).toBe(true)
    expect(rentalHandoverState(booking,"owner",start)?.canConfirm).toBe(false)
    const received={...booking,renter_pickup_at:new Date(start).toISOString()}
    expect(rentalHandoverState(received,"renter",start)?.canConfirm).toBe(false)
    expect(rentalHandoverState(received,"owner",start)?.canConfirm).toBe(true)
    expect(rentalHandoverState(received,"owner",end)?.canConfirm).toBe(false)
  })
  it("does not enable new-booking GPS before verified active status; preserves legacy",()=>{
    expect(isRentalLocationEligible(booking,start)).toBe(false)
    const received = {...booking,renter_pickup_at:new Date(start).toISOString()}
    expect(isRentalLocationEligible(received,start)).toBe(false)
    expect(isRentalLocationEligible({...booking,status:"active"},start)).toBe(true)
    expect(isRentalLocationEligible({...booking,status:"active"},end)).toBe(false)
    expect(isRentalLocationEligible({...booking,handover_required:false},start)).toBe(true)
  })
})
