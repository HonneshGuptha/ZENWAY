// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ContactHandoffCard } from "@/components/ContactHandoffCard"

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }))
const contact = { full_name: "Synthetic Peer", phone: "9876500000", email: "peer@example.invalid" }
const success = { data: [contact], error: null }

describe("on-demand verified contact handoff", () => {
  let root: Root
  let container: HTMLDivElement
  const card = (viewerId: string | undefined = "viewer-a", requestId = "req-1") => <ContactHandoffCard viewerId={viewerId} service="rental" requestId={requestId} />
  const buttons = () => Array.from(container.querySelectorAll('button'))
  const click = async (name: string) => {
    const button = buttons().find(el => el.textContent?.includes(name))
    expect(button).toBeDefined()
    await act(async () => button?.click())
  }
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    rpc.mockReset().mockResolvedValue(success)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("makes zero contact RPCs when mounting 60 cards, and exactly one when a user reveals one", async () => {
    await act(async () => root.render(<>{Array.from({ length: 60 }, (_, i) => <ContactHandoffCard key={i} viewerId="viewer-a" service="rental" requestId={`req-${i}`} />)}</>))
    expect(rpc).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain(contact.full_name)
    await act(async () => buttons()[12]?.click())
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith("get_accepted_contact", { p_service: "rental", p_request_id: "req-12" })
    expect(container.textContent).toContain(contact.full_name)
    expect(container.querySelector('a[href^="https://wa.me/"]')).not.toBeNull()
  })

  it("removes data on hide and fetches afresh on reopen", async () => {
    await act(async () => root.render(card()))
    await click("Show verified")
    expect(container.textContent).toContain(contact.full_name)
    await click("Hide contact")
    expect(container.textContent).not.toContain(contact.full_name)
    expect(container.querySelector('a[href^="tel:"]')).toBeNull()
    rpc.mockResolvedValue({ data: [], error: null })
    await click("Show verified")
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain("currently unavailable")
    expect(container.textContent).not.toContain(contact.full_name)
  })

  it("does not reveal a late response after hide or viewer change", async () => {
    let resolve!: (value: unknown) => void
    rpc.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    await act(async () => root.render(card()))
    await click("Show verified")
    await click("Hide contact")
    await act(async () => resolve(success))
    expect(container.textContent).not.toContain(contact.full_name)
    rpc.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    await click("Show verified")
    await act(async () => root.render(card("viewer-b")))
    await act(async () => resolve(success))
    expect(container.textContent).not.toContain(contact.full_name)
    expect(container.textContent).toContain("Show verified contact details")
    await act(async () => root.render(<ContactHandoffCard viewerId={undefined} service="rental" requestId="req-1" />))
    expect(container.textContent).toBe("")
  })

  it("honors per-service RPC arguments and retries without exposing raw errors", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "private backend diagnostics" } })
    await act(async () => root.render(<ContactHandoffCard viewerId="viewer-a" service="carry" requestId="carry-1" />))
    await click("Show verified")
    expect(container.textContent).toContain("Please try again")
    expect(container.textContent).not.toContain("private backend diagnostics")
    await click("Try again")
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenLastCalledWith("get_accepted_contact", { p_service: "carry", p_request_id: "carry-1" })
    expect(container.textContent).toContain(contact.full_name)
  })
})
