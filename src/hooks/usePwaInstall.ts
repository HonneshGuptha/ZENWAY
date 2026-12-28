import * as React from "react"

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
}

export type InstallPlatform = "ios-safari" | "android-chromium" | "android-other" | "desktop"

const INSTALLED_STORAGE_KEY = "zenway:pwa-installed"

let deferredPromptGlobal: BeforeInstallPromptEvent | null = null
let installedInSessionGlobal = false
const listeners = new Set<() => void>()
let initialized = false

function notifyListeners() {
  listeners.forEach((fn) => fn())
}

function readPersistedInstalled(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(INSTALLED_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

function writePersistedInstalled(installed: boolean) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    if (installed) window.localStorage.setItem(INSTALLED_STORAGE_KEY, "1")
    else window.localStorage.removeItem(INSTALLED_STORAGE_KEY)
  } catch {
    // Storage may be restricted in private browsing
  }
}

function initPwaListeners() {
  if (initialized || typeof window === "undefined") return
  initialized = true

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault()
    deferredPromptGlobal = event as BeforeInstallPromptEvent
    installedInSessionGlobal = false
    writePersistedInstalled(false)
    notifyListeners()
  })

  window.addEventListener("appinstalled", () => {
    deferredPromptGlobal = null
    installedInSessionGlobal = true
    writePersistedInstalled(true)
    notifyListeners()
  })
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false
  const hasMatchMedia = typeof window.matchMedia === "function"
  const displayModeStandalone =
    hasMatchMedia &&
    (window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      window.matchMedia("(display-mode: window-controls-overlay)").matches)
  const iosStandalone = Boolean(
    (navigator as Navigator & { standalone?: boolean }).standalone
  )
  const androidAppReferrer =
    typeof document !== "undefined" &&
    typeof document.referrer === "string" &&
    document.referrer.startsWith("android-app://")
  return Boolean(displayModeStandalone || iosStandalone || androidAppReferrer)
}

export function isIosSafariDevice(): boolean {
  if (typeof navigator === "undefined") return false
  const ua = navigator.userAgent || ""
  const isIos = /iPhone|iPad|iPod/i.test(ua)
  const isWebKit = /WebKit/i.test(ua)
  const isCriOS = /CriOS|FxiOS|EdgiOS/i.test(ua)
  return isIos && isWebKit && !isCriOS
}

export function getInstallPlatform(): InstallPlatform {
  if (isIosSafariDevice()) return "ios-safari"
  if (typeof navigator === "undefined") return "desktop"
  const ua = navigator.userAgent || ""
  if (/Android/i.test(ua)) {
    const isChromium = /Chrome|Chromium|EdgA|Brave/i.test(ua) && !/SamsungBrowser|Firefox|FxiOS/i.test(ua)
    return isChromium ? "android-chromium" : "android-other"
  }
  return "desktop"
}

export function getInstallFallbackInstruction(platform: InstallPlatform): string {
  switch (platform) {
    case "ios-safari":
      return "Tap Share → Add to Home Screen"
    case "android-chromium":
      return "Tap browser menu (⋮) → Install app or Add to Home screen, then confirm in your browser's dialog."
    case "android-other":
      return "Open your browser menu → Add to Home screen (or open in Chrome or Brave to install)."
    default:
      return "Open in Chrome, Edge, or Brave and use the address-bar install icon or menu → Install ZENWAY."
  }
}

export function _resetPwaInstallForTests() {
  deferredPromptGlobal = null
  installedInSessionGlobal = false
  writePersistedInstalled(false)
  notifyListeners()
}

export function usePwaInstall() {
  initPwaListeners()

  const [, setTick] = React.useState(0)
  const [isStandalone, setIsStandalone] = React.useState(() => isStandaloneMode())

  React.useEffect(() => {
    const onChange = () => {
      setIsStandalone(isStandaloneMode())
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

  const isInstalled = installedInSessionGlobal || isStandalone || readPersistedInstalled()
  const canPromptInstall = Boolean(deferredPromptGlobal) && !isInstalled
  const isIos = isIosSafariDevice()
  const installPlatform = getInstallPlatform()
  const isInstallAvailable = !isInstalled && (canPromptInstall || isIos)

  const triggerInstall = React.useCallback(async (): Promise<"accepted" | "dismissed" | "unavailable"> => {
    const promptEvent = deferredPromptGlobal
    if (!promptEvent) return "unavailable"
    deferredPromptGlobal = null
    notifyListeners()
    await promptEvent.prompt()
    const choice = await promptEvent.userChoice
    if (choice.outcome === "accepted") {
      installedInSessionGlobal = true
      writePersistedInstalled(true)
    }
    notifyListeners()
    return choice.outcome
  }, [])

  return {
    isInstalled,
    canPromptInstall,
    isIos,
    installPlatform,
    isInstallAvailable,
    triggerInstall,
  }
}
