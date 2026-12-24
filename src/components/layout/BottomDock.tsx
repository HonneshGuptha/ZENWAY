import * as React from "react"
import { motion } from "motion/react"
import { Home, KeyRound, Car, Package, Activity } from "lucide-react"
import type { NavTab } from "./Header"
import { prefetchStudentRoute } from "@/lib/studentRouteModules"

interface BottomDockProps {
  currentTab: NavTab
  onTabChange: (tab: NavTab) => void
  canPrefetch?: boolean
}

interface DockItem {
  id: NavTab
  label: string
  icon: React.ElementType
}

const dockItems: DockItem[] = [
  { id: "home", label: "HOME", icon: Home },
  { id: "rent", label: "RENT", icon: KeyRound },
  { id: "ride", label: "RIDE", icon: Car },
  { id: "carry", label: "CARRY", icon: Package },
  { id: "activity", label: "ACTIVITY", icon: Activity },
]

/**
 * BottomDock:
 * Sleek, centered post-login floating bottom glass dock for desktop & mobile.
 * Uses motion/react layoutId="bottomDockActive" for a springy active pill.
 */
export function BottomDock({ currentTab, onTabChange, canPrefetch = false }: BottomDockProps) {
  return (
    <div
      role="navigation"
      aria-label="Student Navigation Dock"
      className="signature-navigation fixed bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[95vw] rounded-full border border-border/80 zen-glass px-2 sm:px-2.5 py-1.5 sm:py-2 shadow-xl flex items-center gap-1 sm:gap-1.5 select-none mb-[env(safe-area-inset-bottom)]"
    >
      {dockItems.map((item) => {
        const Icon = item.icon
        const isActive = currentTab === item.id

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onTabChange(item.id)}
            onMouseEnter={() => prefetchStudentRoute(item.id, canPrefetch && !isActive)}
            onFocus={() => prefetchStudentRoute(item.id, canPrefetch && !isActive)}
            onPointerDown={() => prefetchStudentRoute(item.id, canPrefetch && !isActive)}
            aria-current={isActive ? "page" : undefined}
            aria-label={item.label}
            className={`signature-nav-item relative min-h-[44px] min-w-[44px] justify-center px-3 sm:px-4 py-2 rounded-full text-[11px] font-semibold tracking-[0.1em] uppercase transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring flex items-center gap-1.5 ${
              isActive
                ? "text-primary-foreground font-bold"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/40"
            }`}
          >
            {/* Sliding Active Background Pill */}
            {isActive && (
              <motion.span
                layoutId="bottomDockActive"
                className="absolute inset-0 rounded-full bg-primary shadow-md z-0"
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
              />
            )}

            <Icon className="size-4 relative z-10 shrink-0" />
            <span className="signature-nav-label relative z-10">{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
