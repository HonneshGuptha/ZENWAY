import * as React from "react"
import { useAuth } from "@/context/AuthContext"
import { useRouter } from "@/context/RouterContext"
import { MascotLoader } from "@/components/ui/MascotLoader"

interface RouteGuardProps {
  children: React.ReactNode
}

export function RouteGuard({ children }: RouteGuardProps) {
  const { user, profile, profileError, isLoading, isVerified, isPending, isUnverified, isSuspended, isAdmin, adminAccessKeyVerified, refreshProfile } = useAuth()
  const { currentPath, navigate } = useRouter()

  const isExchangeRoute =
    currentPath === "/rent" ||
    currentPath === "/ride" ||
    currentPath === "/carry"

  const isAdminRoute = currentPath.startsWith("/admin")
  const isAdminLoginRoute = currentPath === "/admin/login"

  const isProtectedUserRoute =
    currentPath === "/activity" ||
    currentPath === "/receipt" ||
    currentPath === "/profile" ||
    currentPath === "/verify-student" ||
    currentPath === "/verification-status"

  React.useEffect(() => {
    if (isLoading) return

    // 1. Admin login route handling
    if (isAdminLoginRoute) {
      if (user && isAdmin && adminAccessKeyVerified) {
        navigate("/admin/dashboard", { replace: true })
      }
      return
    }

    // 2. Admin portal routes (e.g. /admin/dashboard, /admin/registrations, etc.)
    if (isAdminRoute) {
      if (!user || !isAdmin || !adminAccessKeyVerified) {
        console.warn("[RouteGuard] Unauthorized attempt to access admin portal.")
        navigate("/admin/login", { replace: true })
        return
      }
      return
    }

    // 3. If logged out and trying to access any protected user or exchange route, redirect to /login
    if (!user && (isExchangeRoute || isProtectedUserRoute)) {
      navigate(`/login?redirect=${encodeURIComponent(currentPath)}`, { replace: true })
      return
    }

    // 4. If logged in and on regular auth page (login/register/forgot-password)
    if (user && (currentPath === "/login" || currentPath === "/register" || currentPath === "/forgot-password")) {
      // Allow LoginPage to finish its smooth MascotLoader transition if currently active
      try {
        if (sessionStorage.getItem("zenway_auth_transition") === "true") {
          return
        }
      } catch {
        // Ignore storage errors in restricted contexts
      }

      if (isAdmin) {
        navigate(adminAccessKeyVerified ? "/admin/dashboard" : "/admin/login", { replace: true })
        return
      }

      const redirectTarget = new URLSearchParams(window.location.search).get("redirect") || "/"
      navigate(redirectTarget, { replace: true })
      return
    }

    // 5. If logged in but attempting an exchange route without being verified
    if (user && isExchangeRoute) {
      if (profileError && !profile) {
        return
      }
      if (isSuspended) {
        navigate("/verification-status", { replace: true })
      } else if (isUnverified) {
        navigate("/verify-student", { replace: true })
      } else if (isPending) {
        navigate("/verification-status", { replace: true })
      }
    }
  }, [
    user,
    profile,
    profileError,
    isLoading,
    currentPath,
    isExchangeRoute,
    isProtectedUserRoute,
    isAdminRoute,
    isAdminLoginRoute,
    isVerified,
    isPending,
    isUnverified,
    isSuspended,
    isAdmin,
    adminAccessKeyVerified,
    navigate,
  ])

  // Initial loading state with smooth MascotLoader (No fake delay, unmounts instantly)
  if (isLoading) {
    return <MascotLoader message="Restoring Campus Session..." fullscreen={true} />
  }

  // Synchronous render guards: prevent protected components from mounting before authorization/redirect completes
  if (isAdminRoute && !isAdminLoginRoute && (!user || !isAdmin || !adminAccessKeyVerified)) {
    return <MascotLoader message="Verifying Admin Access..." fullscreen={true} />
  }

  if (isAdminLoginRoute && user && isAdmin && adminAccessKeyVerified) {
    return <MascotLoader message="Opening Admin Portal..." fullscreen={true} />
  }

  if (!user && (isExchangeRoute || isProtectedUserRoute)) {
    return <MascotLoader message="Redirecting to Sign In..." fullscreen={true} />
  }

  if (user && isExchangeRoute && profileError && !profile) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-background text-foreground">
        <div className="max-w-md w-full rounded-xl border p-6 text-center space-y-4">
          <h2 className="text-lg font-semibold">Unable to verify your campus profile</h2>
          <p className="text-sm text-muted-foreground">
            We could not load your verification status right now. Please try again.
          </p>
          <button
            type="button"
            onClick={() => void refreshProfile()}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (user && isExchangeRoute && !isVerified) {
    return <MascotLoader message="Verifying Campus Access..." fullscreen={true} />
  }

  return <>{children}</>
}
