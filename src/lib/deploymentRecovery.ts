/** Browsers cannot retry a failed dynamic import reliably without loading a fresh app shell. */
export function isModuleLoadError(error: Error | null): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading chunk \S+ failed/i.test(error?.message || "")
}
