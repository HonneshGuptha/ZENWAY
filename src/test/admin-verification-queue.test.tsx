// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AdminVerificationsPage } from "@/pages/admin/AdminVerificationsPage"

const mock = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), invalidate: null as null | (() => void),
  pending: [] as { name: string; status?: string; resolve: (value: unknown) => void }[],
}))
vi.mock("@/hooks/useRealtimeInvalidation", () => ({
  useRealtimeInvalidation: (options: { topic: string; enabled: boolean; onRefresh: () => void }) => {
    if (options.enabled && options.topic === "admin-verification-queue") mock.invalidate = options.onRefresh
  },
}))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: mock.rpc, from: mock.from } }))
vi.mock("@/components/admin/AdminShell", () => ({ AdminShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }))
vi.mock("motion/react", () => ({ motion: { div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div> } }))

let container: HTMLDivElement, root: Root
function request(name: string, status?: string) {
  return new Promise(resolve => mock.pending.push({name, status, resolve}))
}
const row = (name: string, status = "pending") => ({
  id: name, full_name: name, email: "synthetic@example.invalid", user_id: name,
  status, student_id_number: "QA", id_document_path: "fake/path", document_type: "student_id", created_at: "2026-12-24T00:00:00Z",
})
async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent?.trim() === label || b.textContent?.trim().startsWith(label))
  expect(button, label).toBeTruthy()
  await act(async () => button!.click())
}
async function settle(index: number, data: unknown, error: unknown = null) {
  await act(async () => { mock.pending[index].resolve({data,error}) })
}
beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mock.pending.length = 0
  mock.rpc.mockReset().mockImplementation((name: string, args?: {p_status?: string}) => request(name, args?.p_status))
  mock.from.mockReset().mockImplementation((name: string) => ({select:()=>({neq:()=>({order:()=>request(name)})})}))
  container=document.createElement("div"); document.body.append(container); root=createRoot(container)
  await act(async () => { root.render(<AdminVerificationsPage/>) })
})
afterEach(() => { act(() => root.unmount()); container.remove() })

it("does not fall back to a student-visible table on an admin RPC denial; retry renders authoritative rows", async () => {
  expect(mock.pending[0].name).toBe("get_admin_verifications")
  await settle(0, null, {message:"Access Denied"})
  expect(mock.from).not.toHaveBeenCalled()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Verification queue unavailable")
  expect(container.textContent).not.toContain("All student ID submissions have been reviewed")
  await click("Retry")
  await settle(1,[row("Synthetic Pending")])
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain("Synthetic Pending")
})
it("ignores out-of-order filter responses and does not leave old cards actionable after a failed refresh", async () => {
  await click("approved")
  expect(mock.pending[1].status).toBe("approved")
  await settle(1,[row("Synthetic Approved","approved")])
  await settle(0,[row("Late Pending")])
  expect(container.textContent).toContain("Synthetic Approved")
  expect(container.textContent).not.toContain("Late Pending")
  await click("Refresh")
  expect(container.textContent).not.toContain("Synthetic Approved")
  await settle(2,null,{message:"Network error"})
  expect(container.textContent).toContain("Verification queue unavailable")
  expect(container.textContent).not.toContain("Synthetic Approved")
})
it("expiry monitoring waits for both sources and never presents partial data as a successful empty queue", async () => {
  await click("Expiry Monitoring")
  expect(mock.pending.slice(1).map(x=>x.name)).toEqual(["get_admin_vehicle_verifications","renter_driving_licences"])
  await settle(1,[])
  expect(container.textContent).toContain("Loading vehicle and licence expiries")
  expect(container.textContent).not.toContain("No vehicles currently under legacy")
  await settle(2,null,{message:"Network error"})
  expect(container.textContent).toContain("Verification queue unavailable")
  expect(container.textContent).not.toContain("No vehicles currently under legacy")
  await click("Retry")
  await settle(3,[])
  await settle(4,[])
  expect(mock.pending[5].name).toBe("check_admin_session")
  await settle(5,true)
  expect(container.textContent).toContain("No vehicles currently under legacy")
  await settle(0,[row("Old Student Request")])
  expect(container.textContent).not.toContain("Old Student Request")
})

it("never presents RLS-filtered licence rows as the admin queue after elevation expires", async () => {
  await click("Renter Driving Licences")
  await settle(1,[])
  expect(mock.pending[2].name).toBe("check_admin_session")
  await settle(2,false)
  expect(container.textContent).toContain("Verification queue unavailable")
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
})

it("moves externally approved records out of pending and retrieves them in Approved", async () => {
  await settle(0, [row("Remote Decision")])
  expect(container.textContent).toContain("Remote Decision")
  expect(mock.invalidate).not.toBeNull()
  await act(async () => mock.invalidate?.())
  expect(mock.pending[1].status).toBe("pending")
  expect(container.textContent).not.toContain("Remote Decision")
  await settle(1, [])
  expect(container.textContent).not.toContain("Remote Decision")
  await click("approved")
  expect(mock.pending[2].status).toBe("approved")
  await settle(2, [row("Remote Decision", "approved")])
  expect(container.textContent).toContain("Remote Decision")
})
