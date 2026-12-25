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
    handover_required: false, renter_pickup_at: null as string | null,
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
      or:()=>query,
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

it("opens a fresh relist form without directly changing the listing and submits only confirmed dates", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true)
  auth.user={id:"owner"};auth.profile={id:"owner",full_name:"QA Owner"};state.role="owner";state.query=new URLSearchParams("")
  state.rpc.mockReset().mockResolvedValue({data:true,error:null})
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host)
  const click=async(label:string)=>{
    const button=Array.from(document.querySelectorAll("button")).find(b=>b.textContent?.trim()===label)
    expect(button,label).toBeTruthy()
    await act(async()=>button!.click())
  }
  const change=async(id:string,value:string)=>{
    const input=document.getElementById(id) as HTMLInputElement
    expect(input).toBeTruthy()
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value)
      input.dispatchEvent(new Event("input",{bubbles:true}))
      input.dispatchEvent(new Event("change",{bubbles:true}))
    })
  }
  try {
    await act(async()=>root.render(<RentPage/>))
    await click("My Vehicles")
    await click("Relist")
    expect(document.body.textContent).toContain("Relist QA Bicycle")
    expect(state.rpc.mock.calls.some(([name])=>name==="relist_rental_vehicle")).toBe(false)
    expect((document.getElementById("relist-start") as HTMLInputElement).value).toBe("")
    const button=Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Confirm relist")
    expect(button?.disabled).toBe(true)
    const local=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)
    const start=local(new Date(Date.now()+3600000)),end=local(new Date(Date.now()+7200000))
    await change("relist-start",start);await change("relist-end",end)
    expect(button?.disabled).toBe(false)
    await click("Confirm relist")
    expect(state.rpc).toHaveBeenCalledWith("relist_rental_vehicle",{p_vehicle_id:"vehicle-1",p_available_from:new Date(start).toISOString(),p_available_until:new Date(end).toISOString()})
    expect(document.getElementById("relist-start")).toBeNull()
  } finally {act(()=>root.unmount());host.remove();vi.unstubAllGlobals()}
})


it("renders fresh handover before completion and starts only after both participant actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const previous = {...state.booking}
  const host = document.createElement("div"); document.body.append(host)
  let root = createRoot(host)
  state.query = new URLSearchParams("booking=booking-1")
  state.role = "renter"; auth.user = {id:"renter"}; auth.profile = {id:"renter",full_name:"QA Renter"}
  Object.assign(state.booking, { status:"accepted", handover_required:true, renter_pickup_at:null, owner_confirmed_at:null, renter_confirmed_at:null, payment_status:"pending", start_time:new Date(Date.now()-60_000).toISOString(), end_time:new Date(Date.now()+3_600_000).toISOString() })
  state.rpc.mockClear()
  state.rpc.mockImplementation(async (name:string) => {
    if (name !== "confirm_rental_handover") return {data:null,error:null}
    if (state.role === "renter") {state.booking.renter_pickup_at = new Date().toISOString();return {data:false,error:null}}
    if (!state.booking.renter_pickup_at) return {data:null,error:{message:"Receipt required"}}
    state.booking.status="active";return {data:true,error:null}
  })
  const render = async()=>act(async()=>{root.render(<RentPage/>);await Promise.resolve()})
  const click = async (label:string)=>{const button=[...host.querySelectorAll("button")].find(b=>b.textContent?.includes(label));expect(button,label).toBeTruthy();await act(async()=>{button!.click();await Promise.resolve()})}
  try {
    await render()
    expect(host.textContent).not.toContain("Confirm Completion")
    expect(host.textContent).toContain("Confirm vehicle received")
    await click("Confirm vehicle received")
    expect(host.textContent).toContain("Waiting for owner to start")
    expect(state.rpc).toHaveBeenCalledWith("confirm_rental_handover",{p_request_id:"booking-1"})
    expect(host.textContent).not.toContain("Confirm Completion")
    act(()=>root.unmount());state.role="owner";auth.user={id:"owner"};auth.profile={id:"owner",full_name:"QA Owner"};root=createRoot(host)
    await render()
    expect(host.textContent).toContain("Confirm handover & start rental")
    await click("Confirm handover & start rental")
    expect(host.textContent).toContain("Confirm Completion")
    expect(host.textContent).not.toContain("Confirm handover & start rental")
  } finally {
    act(()=>root.unmount());host.remove();Object.assign(state.booking,previous);vi.unstubAllGlobals()
  }
})
