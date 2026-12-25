import { describe, expect, it, vi } from "vitest"
import { canRelistRental, isRentalAvailabilityExpired, rentalWindowError, validateRelistWindow, toLocalDateTimeInput } from "@/utils/rentalAvailability"
import { relistRentalVehicle } from "@/services/rentalRelistService"

const mock = vi.hoisted(() => ({rpc:vi.fn()}))
vi.mock("@/lib/supabase",()=>({supabase:{rpc:mock.rpc}}))

describe("fresh rental availability",()=>{
  const now = Date.parse("2026-12-25T10:00:00Z")
  const window = {available_from:"2026-12-25T11:00:00Z",available_until:"2026-12-25T15:00:00Z"}
  it("requires both fresh ordered times, permits documented minute precision",()=>{
    expect(validateRelistWindow("","",now)).not.toBeNull()
    expect(validateRelistWindow("2026-12-25T09:58:00Z",window.available_until,now)).not.toBeNull()
    expect(validateRelistWindow(window.available_until,window.available_from,now)).not.toBeNull()
    expect(validateRelistWindow("2026-12-25T09:59:30Z",window.available_until,now)).toBeNull()
    expect(validateRelistWindow(window.available_from,window.available_until,now)).toBeNull()
  })
  it("allows exact bounds, blocks early/late reservations and fails closed for expired or broken windows",()=>{
    expect(rentalWindowError(window,new Date(window.available_from),new Date(window.available_until),now)).toBeNull()
    expect(rentalWindowError(window,new Date(now),new Date(window.available_until),now)).not.toBeNull()
    expect(rentalWindowError(window,new Date(window.available_from),new Date("2026-12-25T15:01:00Z"),now)).not.toBeNull()
    expect(isRentalAvailabilityExpired(window,Date.parse(window.available_until))).toBe(true)
    expect(isRentalAvailabilityExpired({available_from:window.available_from},now)).toBe(true)
    expect(isRentalAvailabilityExpired({},now)).toBe(false)
    expect(rentalWindowError({},new Date(now),new Date(now+3600000),now)).toBeNull()
    expect(canRelistRental({...window,status:"available"},now)).toBe(false)
    expect(canRelistRental({...window,status:"available"},Date.parse(window.available_until))).toBe(true)
    expect(canRelistRental({status:"paused"},now)).toBe(true)
    expect(canRelistRental({status:"archived"},now)).toBe(false)
  })
  it("uses server RPC only after validation; sends UTC instants and surfaces server rejection",async()=>{
    vi.useFakeTimers().setSystemTime(now)
    try {
      mock.rpc.mockReset().mockResolvedValue({data:true,error:null})
      await expect(relistRentalVehicle("v","","")).rejects.toThrow("Choose")
      expect(mock.rpc).not.toHaveBeenCalled()
      const start=toLocalDateTimeInput(window.available_from),end=toLocalDateTimeInput(window.available_until)
      await relistRentalVehicle("v",start,end)
      expect(mock.rpc).toHaveBeenCalledWith("relist_rental_vehicle",{p_vehicle_id:"v",p_available_from:window.available_from.replace("Z",".000Z"),p_available_until:window.available_until.replace("Z",".000Z")})
      mock.rpc.mockResolvedValueOnce({data:null,error:{message:"Vehicle cannot be relisted while an accepted or active rental remains."}})
      await expect(relistRentalVehicle("v",start,end)).rejects.toThrow("accepted or active")
    } finally {vi.useRealTimers()}
  })
})
