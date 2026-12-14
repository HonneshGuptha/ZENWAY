// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"

const mockRemoveChannel = vi.fn().mockResolvedValue("ok")
const mockSubscribe = vi.fn()
const mockOn = vi.fn()
const mockChannel = vi.fn()

vi.mock("@/lib/supabase", () => ({
  supabase: {
    channel: (...args: unknown[]) => mockChannel(...args),
    removeChannel: (...args: unknown[]) => mockRemoveChannel(...args),
  },
}))

function HookHarness(props: {
  enabled: boolean
  topic: string
  onRefresh: () => void
  cleanupScope?: string
}) {
  useRealtimeInvalidation({
    enabled: props.enabled,
    topic: props.topic,
    onRefresh: props.onRefresh,
    cleanupScope: props.cleanupScope ?? "test-scope",
    logLabel: "TestHarness",
  })
  return null
}

describe("useRealtimeInvalidation", () => {
  let container: HTMLDivElement
  let root: Root
  let broadcastHandler: (() => void) | undefined
  let subscribeHandler: ((status: string) => void) | undefined
  const fakeChannel = { topic: "fake" }

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    broadcastHandler = undefined
    subscribeHandler = undefined

    mockRemoveChannel.mockClear()
    mockSubscribe.mockReset().mockImplementation((cb: (status: string) => void) => {
      subscribeHandler = cb
      return fakeChannel
    })
    mockOn.mockReset().mockImplementation((_type: string, _filter: unknown, cb: () => void) => {
      broadcastHandler = cb
      return { subscribe: mockSubscribe }
    })
    mockChannel.mockReset().mockImplementation(() => ({ on: mockOn }))

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  it("does not subscribe when disabled", async () => {
    const onRefresh = vi.fn()
    await act(async () => {
      root.render(<HookHarness enabled={false} topic="rent-browse" onRefresh={onRefresh} />)
    })
    expect(mockChannel).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it("subscribes to a private channel, debounces broadcasts, and cleans up on unmount", async () => {
    const onRefresh = vi.fn()
    await act(async () => {
      root.render(<HookHarness enabled={true} topic="carry-browse" onRefresh={onRefresh} cleanupScope="carry-test" />)
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(mockChannel).toHaveBeenCalledWith("carry-browse", { config: { private: true } })
    expect(mockOn).toHaveBeenCalledWith("broadcast", { event: "changed" }, expect.any(Function))

    act(() => {
      subscribeHandler?.("SUBSCRIBED")
      broadcastHandler?.()
      broadcastHandler?.()
    })

    expect(onRefresh).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(onRefresh).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
    })
    expect(mockRemoveChannel).toHaveBeenCalledWith(fakeChannel)
  })

  it("skips refresh while document is hidden and refreshes when visible again", async () => {
    let hidden = true
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    })

    const onRefresh = vi.fn()
    await act(async () => {
      root.render(<HookHarness enabled={true} topic="activity:user-1" onRefresh={onRefresh} cleanupScope="activity-test" />)
      await Promise.resolve()
    })

    act(() => {
      broadcastHandler?.()
      vi.advanceTimersByTime(250)
    })
    expect(onRefresh).not.toHaveBeenCalled()

    hidden = false
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"))
      vi.advanceTimersByTime(200)
    })
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})
