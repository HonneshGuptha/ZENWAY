import { describe, expect, it } from "vitest"
import { validateHostedEnvironment } from "../../config/deploymentEnvironment"
const staging = "https://uzazqbxexdawcumrwfbm.supabase.co"
const production = "https://laqkpxmxwtjqjcmucygt.supabase.co"
const fakePublishable = "sb_publishable_syntheticfixture"
const jwt = (role: string, ref: string) => "header." + Buffer.from(JSON.stringify({role,ref})).toString("base64url") + ".signature"
describe("Hosted build environment boundary", () => {
  it("allows the correct target with a public key", () => {
    expect(() => validateHostedEnvironment("preview", staging, fakePublishable)).not.toThrow()
    expect(() => validateHostedEnvironment("production", production, fakePublishable)).not.toThrow()
    expect(() => validateHostedEnvironment("preview", staging, jwt("anon", "uzazqbxexdawcumrwfbm"))).not.toThrow()
  })
  it("fails closed for cross-environment, absent or placeholder URLs", () => {
    for (const url of [undefined, "https://placeholder.supabase.co", production, staging + "/rest", staging + "?foo=bar"]) {
      expect(() => validateHostedEnvironment("preview", url, fakePublishable)).toThrow()
    }
    expect(() => validateHostedEnvironment("production", staging, fakePublishable)).toThrow()
    expect(() => validateHostedEnvironment(undefined, staging, fakePublishable)).toThrow()
  })
  it("rejects privileged, placeholder or mismatched legacy keys without echoing credentials", () => {
    for (const key of [undefined, "placeholder-anon-key", "sb_secret_synthetic", jwt("service_role", "uzazqbxexdawcumrwfbm"), jwt("anon","laqkpxmxwtjqjcmucygt")]) {
      expect(() => validateHostedEnvironment("preview", staging, key)).toThrow()
    }
  })
})
