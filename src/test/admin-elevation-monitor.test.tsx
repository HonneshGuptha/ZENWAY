// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ADMIN_RECHECK_MS, useAdminElevationMonitor } from "@/hooks/useAdminElevationMonitor"
const rpc = vi.hoisted(() => vi.fn())
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }))
let root: Root, container: HTMLDivElement
const lost = vi.fn()
function Monitor({ subject }: {subject: string | null}) {
  useAdminElevationMonitor(subject, lost)
  return null
}
async function render(subject: string | null) { await act(async () => root.render(<Monitor subject={subject}/>)) }
async function focus() { await act(async () => { window.dispatchEvent(new Event("focus")) }) }
beforeEach(() => {
  ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT=true
  vi.useFakeTimers();rpc.mockReset();lost.mockReset()
  container=document.createElement("div");document.body.append(container);root=createRoot(container)
})
afterEach(() => { act(()=>root.unmount());container.remove();vi.useRealTimers() })
it("never polls for students or unauthenticated sessions", async()=>{
  await render(null);await focus();await act(async()=>vi.advanceTimersByTimeAsync(ADMIN_RECHECK_MS*2));expect(rpc).not.toHaveBeenCalled()
})
it("checks on focus and at the interval; false elevation immediately closes the local admin gate",async()=>{
  rpc.mockResolvedValueOnce({data:true,error:null}).mockResolvedValueOnce({data:false,error:null})
  await render("admin-a");await focus();expect(lost).not.toHaveBeenCalled()
  await act(async()=>vi.advanceTimersByTimeAsync(ADMIN_RECHECK_MS));expect(lost).toHaveBeenCalledOnce()
  expect(rpc.mock.calls.every(c=>c[0]==="check_admin_session")).toBe(true)
})
it("deduplicates in-flight checks and ignores a late denial from a previous account",async()=>{
  let resolve!: (x:unknown)=>void
  rpc.mockImplementationOnce(()=>new Promise(r=>resolve=r))
  await render("admin-a");await focus();await focus();expect(rpc).toHaveBeenCalledTimes(1)
  await render("admin-b");await act(async()=>resolve({data:false,error:null}));expect(lost).not.toHaveBeenCalled()
  rpc.mockResolvedValueOnce({data:true,error:null});await focus();expect(rpc).toHaveBeenCalledTimes(2);expect(lost).not.toHaveBeenCalled()
})
it("fails closed on errors or a hung request rather than retaining private data indefinitely",async()=>{
  rpc.mockImplementationOnce(()=>new Promise(()=>{}))
  await render("admin-a");await focus();await act(async()=>vi.advanceTimersByTimeAsync(10_000));expect(lost).toHaveBeenCalledOnce()
  await render(null);await render("admin-b");rpc.mockRejectedValueOnce(new Error("offline"));await focus();expect(lost).toHaveBeenCalledTimes(2)
})
