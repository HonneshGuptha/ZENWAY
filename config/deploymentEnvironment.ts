// Only the public Supabase project identifiers are stored in source control.
// No runtime credentials are embedded here.
const expectedHost = {
  preview: "uzazqbxexdawcumrwfbm.supabase.co",
  production: "laqkpxmxwtjqjcmucygt.supabase.co",
} as const

export function validateHostedEnvironment(target: string | undefined, url: string | undefined, key: string | undefined) {
  if (target !== "preview" && target !== "production") {
    throw new Error("Hosted ZENWAY build requires an explicit preview or production environment.")
  }
  let parsed: URL
  try { parsed = new URL(url ?? "") } catch {
    throw new Error("Hosted ZENWAY build requires VITE_SUPABASE_URL.")
  }
  if (parsed.origin !== `https://${expectedHost[target]}` || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error(`Hosted ZENWAY ${target} build points to the wrong Supabase project.`)
  }
  if (!key) throw new Error("Hosted ZENWAY build requires a public Supabase key.")
  if (key.startsWith("sb_publishable_") && key.length > "sb_publishable_".length + 8) return
  // This inspects a JWT claim only to reject a misconfigured privileged client key;
  // it does not authenticate the JWT or replace Supabase authorization.
  try {
    const parts = key.split(".")
    if (parts.length !== 3) throw new Error()
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    if (payload.role === "anon" && (!payload.ref || payload.ref === expectedHost[target].split(".")[0])) return
  } catch { /* reject below without printing any credential */ }
  throw new Error("Hosted ZENWAY build must use a public anon or publishable key for its target.")
}
