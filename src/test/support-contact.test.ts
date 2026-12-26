import { describe, expect, it } from "vitest"
import { buildSupportMailto, SUPPORT_EMAIL } from "@/lib/supportContact"
describe("support draft", () => {
  it("uses the existing support address and safely encodes fields", () => {
    expect(buildSupportMailto("QA & bcc=x", "A?\nB#")).toBe(`mailto:${SUPPORT_EMAIL}?subject=QA%20%26%20bcc%3Dx&body=A%3F%0AB%23`)
  })
  it("does not allow newline injection into title or blank draft", () => {
    expect(buildSupportMailto("Hello\r\nBcc: x", " test ")).toContain("subject=Hello%20Bcc%3A%20x&body=test")
    expect(buildSupportMailto(" ", "test")).toBeNull()
    expect(buildSupportMailto("test", " ")).toBeNull()
  })
})
