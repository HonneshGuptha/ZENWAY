export const SUPPORT_EMAIL = "zenway.campusmobility@gmail.com"

/** Construct an email draft; does not send or store the user's message. */
export function buildSupportMailto(subject: string, message: string) {
  const title = subject.trim().replace(/[\r\n]+/g, " ")
  const body = message.trim()
  if (!title || !body) return null
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
}
