import * as React from "react"

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
}

let deferredPromptGlobal: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()
let initialized = false

function notifyListeners() {
  listeners.forEach((fn) => fn())
}

function initPwaListeners() {
  if (initialized || typeof window === "undefined") return
  initialized = true

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault()
    deferredPromptGlobal = event as BeforeInstallPromptEvent
    notifyListeners()
  })

  window.addEventListener("appinstalled", () => {
    deferredPromptGlobal = null
    notifyListeners()
  })
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false
  const standaloneMedia =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches
  const iosStandalone = Boolean(
    (navigator as Navigator & { standalone?: boolean }).standalone
  )
  return standaloneMedia || iosStandalone
}

export function isIosSafariDevice(): boolean {
  if (typeof navigator === "undefined") return false
  const ua = navigator.userAgent || ""
  const isIos = /iPhone|iPad|iPod/i.test(ua)
  const isWebKit = /WebKit/i.test(ua)
  const isCriOS = /CriOS|FxiOS|EdgiOS/i.test(ua)
  return isIos && isWebKit && !isCriOS
}

export function usePwaInstall() {
  initPwaListeners()

  const [, setTick] = React.useState(0)
  const [isInstalled, setIsInstalled] = React.useState(() => isStandaloneMode())

  React.useEffect(() => {
    const onChange = () => {
      setIsInstalled(isStandaloneMode())
      setTick((t) => t + 1)
    }
    listeners.add(onChange)

    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(display-mode: standalone)")
        : null
    mql?.addEventListener?.("change", onChange)

    return () => {
      listeners.delete(onChange)
      mql?.removeEventListener?.("change", onChange)
    }
  }, [])

  const canPromptInstall = Boolean(deferredPromptGlobal) && !isInstalled
  const isIos = isIosSafariDevice()

  const triggerInstall = React.useCallback(async (): Promise<"accepted" | "dismissed" | "unavailable"> => {
    if (!deferredPromptGlobal) return "unavailable"
    await deferredPromptGlobal.prompt()
    const choice = await deferredPromptGlobal.userChoice
    if (choice.outcome === "accepted") {
      deferredPromptGlobal = null
      setIsInstalled(true)
    }
    notifyListeners()
    return choice.outcome
  }, [])

  return {
    isInstalled,
    canPromptInstall,
    isIos,
    triggerInstall,
  }
}
