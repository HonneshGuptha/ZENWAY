// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { RentPage } from "@/pages/exchange/RentPage"

const state = vi.hoisted(() => ({
  role: "renter",
  booking: {
    id: "booking-1", vehicle_id: "vehicle-1", renter_id: "renter", owner_id: "owner",
    status: "active", payment_status: "pending", total_price: 120, deposit_amount: 0,
    start_time: "2026-12-25T01:00:00Z", end_time: "2026-12-27T01:00:00Z",
    created_at: "2026-12-25T01:00:00Z", renter_confirmed_at: null as string | null, owner_confirmed_at: "2026-12-25T01:00:00Z",
    vehicle: {title: "QA Bicycle", type:"bicycle", pickup_location:"Peenya", owner_id:"owner", owner:{full_name:"QA Owner",upi_id:"qa@upi"}},
    renter: {full_name:"QA Renter", university_name:"Campus"},
  },
  query: new URLSearchParams("booking=booking-1"),
  navigate: vi.fn(),
  refresh: null as null | (()=>void | Promise<void>),
  rpc: vi.fn(),
}))
const auth = vi.hoisted(() => ({user:{id:"renter"}, profile:{id:"renter", full_name:"QA Renter"}, isVerified:true, isProfileComplete:true, missingProfileFields:[]}))
vi.mock("@/context/AuthContext", () => ({useAuth:()=>auth}))
vi.mock("@/context/RouterContext", () => ({useRouter:()=>({navigate:state.navigate,queryParams:state.query})}))
vi.mock("@/hooks/useRealtimeInvalidation", () => ({useRealtimeInvalidation:({onRefresh}:{onRefresh:()=>void|Promise<void>})=>{state.refresh=onRefresh}}))
vi.mock("@/lib/supabase",()=>({supabase:{
  rpc:state.rpc,
  from:(table:string)=>{
    let field="", value=""
    const query = {
      select:()=>query,
      eq:(f:string,v:string)=>{field=f;value=v;return query},
      in:()=>{field="vehicle_id";return query},
      order:async()=>({data:table==="vehicles" ? (field==="owner_id" && value==="owner" ? [{id:"vehicle-1",title:"QA Bicycle",status:"paused"}] : []) : table==="rental_requests" && (field==="renter_id" && value==="renter" || field==="vehicle_id" && state.role==="owner") ? [{...state.booking}] : [],error:null}),
    }
    return query
  }
}}))
vi.mock("@/components/location/LocationPickerModal",()=>({LocationPickerModal:()=>null}))
vi.mock("@/components/location/RentalLiveLocation",()=>({RentalLiveLocation:()=> <div>Live location panel</div>}))
vi.mock("@/components/ContactHandoffCard",()=>({ContactHandoffCard:()=>null}))
vi.mock("@/components/profile/StudentPublicProfileModal",()=>({StudentPublicProfileModal:()=>null}))
vi.mock("@/components/profile/ProfileCompletionModal",()=>({ProfileCompletionModal:()=>null}))
vi.mock("@/components/safety/ReportModal",()=>({ReportModal:()=>null}))
vi.mock("@/components/exchange/CancellationModal",()=>({CancellationModal:()=>null}))
vi.mock("@/components/exchange/DisputeModal",()=>({DisputeModal:()=>null}))
vi.mock("@/components/UPIPaymentModal",()=>({UPIPaymentModal:({isOpen,onReportPaid}:{isOpen:boolean,onReportPaid:()=>Promise<void>})=>isOpen?<button onClick={()=>void onReportPaid()}>Test report payment</button>:null}))

it("keeps actual renter and owner rental views on the same booking through completion and payment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true)
  const host = document.createElement("div")
  document.body.append(host)
  let root = createRoot(host)
  const render = async()=>act(async()=>{root.render(<RentPage/>); await Promise.resolve()})
  const click = async(label:string)=>{const button=[...host.querySelectorAll("button")].find(b=>b.textContent?.includes(label));expect(button,label).toBeTruthy();await act(async()=>{button!.click();await Promise.resolve()})}
  state.rpc.mockImplementation(async(name:string)=>{
    if(name==="confirm_mutual_completion"){state.booking.status="completed";state.booking.renter_confirmed_at="now";return {data:{fully_completed:true},error:null}}
    if(name==="report_payment_sent"){state.booking.payment_status="reported_paid";return {data:true,error:null}}
    if(name==="confirm_payment_received"){state.booking.payment_status="settled";return {data:true,error:null}}
    return {data:null,error:null}
  })
  try {
    await render()
    expect(host.textContent).toContain("QA Bicycle")
    expect(host.textContent).toContain("Live location panel")
    await click("Confirm Completion & Finalize")
    expect(host.textContent).toContain("Settlement pending")
    expect(host.textContent).not.toContain("Live location panel")
    expect(host.textContent).not.toContain("View Activity history")
    expect(state.navigate).not.toHaveBeenCalled()
    await click("Pay with UPI")
    await click("Test report payment")
    expect(host.textContent).toContain("Awaiting Owner Receipt")
    expect(state.navigate).not.toHaveBeenCalled()
    // Leaving the screen does not orphan an unsettled service in history.
    act(()=>root.unmount())
    state.query=new URLSearchParams("view=manage")
    sessionStorage.clear()
    root=createRoot(host)
    await render()
    expect(host.textContent).toContain("QA Bicycle")
    expect(host.textContent).toContain("Settlement pending")
    await click("Open service")
    expect(state.navigate).toHaveBeenLastCalledWith("/rent?booking=booking-1")
    state.navigate.mockClear()
    // Same booking under provider's independently rendered account.
    act(()=>root.unmount())
    state.query=new URLSearchParams("booking=booking-1")
    auth.user={id:"owner"};auth.profile={id:"owner",full_name:"QA Owner"};state.role="owner"
    root=createRoot(host)
    await render()
    expect(host.textContent).toContain("Settlement pending")
    await click("Confirm receipt")
    expect(host.textContent).toContain("View Activity history")
    expect(host.textContent).toContain("Service closed")
    expect(state.navigate).not.toHaveBeenCalled()
  } finally {
    act(()=>root.unmount()); host.remove(); vi.unstubAllGlobals()
  }
})
