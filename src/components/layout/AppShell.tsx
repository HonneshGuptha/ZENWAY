import * as React from "react"
import { Header, type NavTab } from "./Header"
import { MobileNav } from "./MobileNav"
import { MascotNotificationToast } from "@/components/notifications/MascotNotificationToast"
import { BottomDock } from "./BottomDock"
import { useAuth } from "@/context/AuthContext"

interface AppShellProps {
  children?: React.ReactNode
  currentTab?: NavTab
  onTabChange?: (tab: NavTab) => void
}

export function AppShell({
  children,
  currentTab: controlledTab,
  onTabChange: setControlledTab,
}: AppShellProps) {
  const { user, isVerified } = useAuth()
  const [internalTab, setInternalTab] = React.useState<NavTab>("home")
  const currentTab = controlledTab ?? internalTab

  const handleTabChange = (tab: NavTab) => {
    if (setControlledTab) {
      setControlledTab(tab)
    } else {
      setInternalTab(tab)
    }
  }

  return (
    <div className={`bg-background text-foreground flex flex-col font-sans transition-colors duration-200 ${user ? "signature-student-shell" : "signature-guest-shell min-h-screen"}`}>
      {/* Global Header */}
      <Header currentTab={currentTab} onTabChange={handleTabChange} />

      {user && <div className="signature-toast-lane"><MascotNotificationToast inline /></div>}

      {/* Main Content Area: extra bottom clearance + safe-area-inset-bottom ensures final cards scroll above floating dock */}
      <main className={`signature-main flex-1 min-w-0 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 ${user ? "pb-[calc(7.5rem+env(safe-area-inset-bottom))]" : "pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-8"}`}>
        {children}
      </main>

      {/* Post-Login Centered Floating Bottom Glass Dock (Desktop & Mobile) */}
      {user && (
        <BottomDock currentTab={currentTab} onTabChange={handleTabChange} canPrefetch={isVerified} />
      )}

      {/* Guest Mobile Bottom Navigation */}
      {!user && (
        <MobileNav currentTab={currentTab} onTabChange={handleTabChange} />
      )}
    </div>
  )
}
