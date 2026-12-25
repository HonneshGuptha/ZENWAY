import type { RentalLocationFix } from "@/services/rentalLocationService"

export type LocationShareState = "idle" | "starting" | "sharing" | "stopping" | "error"

interface SessionOptions {
  capture: () => Promise<RentalLocationFix>
  publish: (token: string, start: boolean, fix: RentalLocationFix) => Promise<boolean>
  revoke: (token: string) => Promise<boolean>
  canShare: () => boolean
  createToken: () => string
  onState: (state: LocationShareState, message: string) => void
  delayMs?: number
  serviceLabel?: string
  recipientLabel?: string
}

/** A single explicit share session. Stop is serialized behind any in-flight publish. */
export function createRentalLocationSession(options: SessionOptions) {
  let token: string | null = null
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let publishPending: Promise<boolean> | null = null
  let stopping: Promise<void> | null = null
  let disposed = false
  const state = (next: LocationShareState, message: string) => {
    if (!disposed) options.onState(next, message)
  }

  function stop(reason = ""): Promise<void> {
    if (stopping) return stopping
    generation++
    clearTimeout(timer)
    const oldToken = token
    token = null
    if (!oldToken) return Promise.resolve()
    state("stopping", "Stopping location sharing…")
    const pending = publishPending
    stopping = (async () => {
      let revoked = false
      try {
        // Wait for a possible late start to finish before revoking that exact token.
        await pending?.catch(() => false)
        revoked = await options.revoke(oldToken)
      } catch {
        // Fail closed locally. The server hides an unrefreshed fix after 90 seconds.
      }
      state(revoked ? (reason ? "error" : "idle") : "error", revoked
        ? (reason || "Location sharing stopped.")
        : "Updates stopped on this device. Server acknowledgement unavailable; the last fix normally expires within 90 seconds.")
    })().finally(() => { stopping = null })
    return stopping
  }

  async function tick(id: number, activeToken: string, first: boolean) {
    if (id !== generation || disposed) return
    if (!options.canShare()) { void stop(`Sharing paused because this ${options.serviceLabel ?? "rental"} is no longer available or the page is hidden.`); return }
    try {
      const fix = await options.capture()
      if (id !== generation || disposed) return
      if (!options.canShare()) { void stop("Sharing paused. Start again in the foreground."); return }
      const pending = options.publish(activeToken, first, fix)
      publishPending = pending
      let accepted: boolean
      try { accepted = await pending } finally {
        if (publishPending === pending) publishPending = null
      }
      if (id !== generation || disposed) return
      if (!accepted) { void stop(`Location sharing was not accepted. Check the ${options.serviceLabel ?? "rental"} status and try again.`); return }
      state("sharing", `Sharing with your ${options.recipientLabel ?? "booking owner"} only.`)
      timer = setTimeout(() => { void tick(id, activeToken, false) }, options.delayMs ?? 20_000)
    } catch (error) {
      if (id !== generation || disposed) return
      void stop(error instanceof Error ? error.message : "Location update failed. Try again.")
    }
  }

  function start() {
    if (disposed || token || stopping || !options.canShare()) return
    try {
      token = options.createToken()
      state("starting", "Waiting for a fresh location and server confirmation…")
      void tick(++generation, token, true)
    } catch {
      token = null
      state("error", "Secure location sharing is unavailable on this device.")
    }
  }

  function dispose() {
    disposed = true
    void stop()
  }

  return { start, stop, dispose }
}
