import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { matchesPickupLocation } from "@/constants/campus"

describe("Staging QA follow-up", () => {
  it("matches explicitly named Peenya locations without inventing gate coordinates", () => {
    expect(matchesPickupLocation("Peenya Campus Block", "MSRUAS Peenya")).toBe(true)
    expect(matchesPickupLocation("MSRUAS Peenya RTC Campus", "MSRUAS Peenya")).toBe(true)
    expect(matchesPickupLocation("Gate 1", "MSRUAS Peenya")).toBe(false)
    expect(matchesPickupLocation("MSRUAS Main Gate (New BEL Road)", "MSRUAS Peenya")).toBe(false)
    expect(matchesPickupLocation("Gate 1", "gate")).toBe(true)
  })

  it("keeps the mobile navigation in a separate non-overlay row", () => {
    const dock = readFileSync("src/components/layout/BottomDock.tsx", "utf8")
    const css = readFileSync("src/signature.css", "utf8")
    expect(dock).not.toContain("signature-navigation fixed")
    expect(css).toContain("grid-template-rows:auto auto minmax(0,1fr) auto")
    expect(css).toContain("contain:paint")
  })

  it("keeps audit functions private and the logging path free of notifications and raw location data", () => {
    const sql = readFileSync("supabase/migrations/20261225094049_service_lifecycle_audit.sql", "utf8")
    expect(sql).toContain("REVOKE ALL ON SCHEMA zenway_audit FROM PUBLIC, anon, authenticated")
    expect(sql).toContain("SERVICE_SETTLED")
    expect(sql).toContain("SERVICE_PAYMENT_REPORTED")
    expect(sql).toContain("NEW.share_token IS NOT DISTINCT FROM OLD.share_token")
    expect(sql).not.toMatch(/INSERT INTO public\.notifications|NEW\.latitude|NEW\.longitude/)
  })
})
