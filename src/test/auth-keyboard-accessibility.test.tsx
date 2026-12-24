// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LoginPage } from "@/pages/auth/LoginPage"
import { RegisterPage } from "@/pages/auth/RegisterPage"
import { ForgotPasswordPage } from "@/pages/auth/ForgotPasswordPage"

const { navigate, signIn } = vi.hoisted(() => ({
  navigate: vi.fn(),
  signIn: vi.fn(),
}))
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: null, signIn }),
}))
vi.mock("@/context/RouterContext", () => ({
  useRouter: () => ({ navigate, queryParams: new URLSearchParams() }),
}))
vi.mock("@/lib/supabase", () => ({ supabase: {} }))

describe("Authentication keyboard and password-manager accessibility", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    navigate.mockClear()
    signIn.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("puts credentials before recovery in the natural tab sequence", async () => {
    await act(async () => root.render(<LoginPage />))
    const controls = Array.from(container.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      "form input, form button",
    )).filter((element) => !element.disabled && element.tabIndex >= 0)
    expect(controls.slice(0, 5).map((element) =>
      element.id || element.getAttribute("aria-label") || element.textContent?.trim()
    )).toEqual(["login-email", "login-password", "Show password", "Forgot password?", "Sign In"])
    expect(container.querySelector('[aria-current="page"]')?.tagName).toBe("SPAN")
    expect(container.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull()
    expect(container.querySelector("#login-email")?.getAttribute("autocomplete")).toBe("username")
    const password = container.querySelector<HTMLInputElement>("#login-password")!
    expect(password.name).toBe("password")
    expect(password.autocomplete).toBe("current-password")
    expect(password.type).toBe("password")
    const reveal = container.querySelector<HTMLButtonElement>('[aria-controls="login-password"]')!
    await act(async () => reveal.click())
    expect(password.type).toBe("text")
    expect(reveal.getAttribute("aria-label")).toBe("Hide password")
    await act(async () => reveal.click())
    expect(password.type).toBe("password")
    await act(async () => controls[3].click())
    expect(navigate).toHaveBeenCalledWith("/forgot-password")
    expect(signIn).not.toHaveBeenCalled()
  })

  it("preserves registration password confirmation and identifies both fields for autofill", async () => {
    await act(async () => root.render(<RegisterPage />))
    expect(container.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe("Create Account")
    expect(container.querySelector("#reg-email")?.getAttribute("autocomplete")).toBe("username")
    for (const id of ["reg-password", "reg-confirm-password"]) {
      const input = container.querySelector<HTMLInputElement>(`#${id}`)!
      expect(input.type).toBe("password")
      expect(input.required).toBe(true)
      expect(input.autocomplete).toBe("new-password")
      expect(input.name).not.toBe("")
    }
  })

  it("identifies the recovery email for autofill", async () => {
    await act(async () => root.render(<ForgotPasswordPage />))
    const email = container.querySelector<HTMLInputElement>("#forgot-email")!
    expect(email.type).toBe("email")
    expect(email.autocomplete).toBe("username")
    expect(email.name).toBe("email")
  })
})
