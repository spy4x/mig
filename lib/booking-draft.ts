// The details a guest typed, kept for one browser tab so a form the
// server sends back (the time was taken a moment before Confirm, or it
// refused one field) opens filled in again (mig#126). They stay out of
// the redirect's address on purpose (lib/book.test.ts, "a refused
// field's value never rides on the redirect"), so the tab's
// sessionStorage holds them instead. Without JavaScript nothing is
// kept. Every storage call can throw (blocked site data, a sandboxed
// frame), and a failure only means the guest types again.

const KEY = "mig:booking-details"

/** The fields a guest types; the honeypot and the hidden fields are not. */
const TYPED_FIELD = /^(name|email|notes|answer-\d+)$/

/** Keeps the typed fields of `form` for this tab. */
export function saveDetails(form: FormData): void {
  const details: Record<string, string> = {}
  for (const [key, value] of form) {
    if (TYPED_FIELD.test(key) && typeof value === "string" && value) {
      details[key] = value
    }
  }
  try {
    globalThis.sessionStorage.setItem(KEY, JSON.stringify(details))
  } catch {
    // Nothing kept; the guest types again.
  }
}

/** The fields `saveDetails` kept, `{}` when none. */
export function loadDetails(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      globalThis.sessionStorage.getItem(KEY) ?? "{}",
    )
    if (typeof parsed !== "object" || parsed === null) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(([key, value]) =>
        TYPED_FIELD.test(key) && typeof value === "string"
      ),
    )
  } catch {
    return {}
  }
}

/** Drops the kept fields: a page opened without a server error is a
 *  fresh start. */
export function forgetDetails(): void {
  try {
    globalThis.sessionStorage.removeItem(KEY)
  } catch {
    // Nothing to drop.
  }
}
