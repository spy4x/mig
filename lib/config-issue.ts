// Startup error lines for mig's environment. @spy4x/server's `loadConfig`
// reports each failing variable as `{ name, reason }` with no value in it.
// Its reason for a custom check, a union of literals or a URL is only
// "has an invalid value", and an operator needs to know what is accepted,
// so these variables keep a message chosen by hand here (mig#42). A fixed
// string is never built from the value, so it can list accepted values
// without risking a leak.
import type { ConfigIssue } from "@spy4x/server/config"
import {
  ANSWER_MAX_LENGTH_LIMIT,
  LABEL_MAX_LENGTH,
  MAX_BOOKING_FIELDS,
} from "./booking-fields.ts"

// Looked up with `Object.hasOwn`, not `in`: `name` comes from the
// library's cross-field label or a variable name, and `in` would walk the
// prototype chain for a name like `"toString"`.
const FIXED_MESSAGES: Record<string, string> = {
  HIDE_BRANDING: "must be true, false, 1, 0, yes, no or empty",
  SMTP_ALLOW_PLAINTEXT: "must be true, false, 1, 0, yes, no or empty",
  TRUSTED_PROXY_HEADER:
    "must be cf-connecting-ip, x-forwarded-for, x-real-ip or empty",
  THEME: 'must be "auto", "dark" or "light"',
  HOST_EMAIL: "must be a valid email address",
  MEETING_URL: "must be a URL string",
  PUBLIC_URL: "must be a URL string",
  GITHUB_URL: "must be a URL string",
  CANCEL_SECRET:
    "must be at least 32 printable ASCII characters, not counting spaces at either end",
  SMTP_FROM: "must be an address or Name <address>, with no control characters",
  CALDAV_CALENDAR_URL:
    "must be an https:// URL (http:// only on localhost), with no username or password in it",
  CALDAV_USERNAME: "must not contain a colon",
  BOOKING_FIELDS:
    `must be a JSON list of at most ${MAX_BOOKING_FIELDS} {"label": "...", "required": true or false, "maxLength": 1 to ${ANSWER_MAX_LENGTH_LIMIT}} objects, each label 1 to ${LABEL_MAX_LENGTH} characters on one line`,
}

/** Renders the issues of a `ConfigError` as startup-log lines, one per
 *  variable, naming the variable and never its value. A variable that is
 *  missing keeps the library's "is missing"; one listed in
 *  `FIXED_MESSAGES` that is present but rejected gets its fixed message. */
export function formatConfigIssues(issues: readonly ConfigIssue[]): string {
  return issues
    .map(({ name, reason }) =>
      reason !== "is missing" && Object.hasOwn(FIXED_MESSAGES, name)
        ? `  ${name}: ${FIXED_MESSAGES[name]}`
        : `  ${name}: ${reason}`
    )
    .join("\n")
}
