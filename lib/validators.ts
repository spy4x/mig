// Shared arktype validators for booking submission (POST /api/book and
// POST /embed/book).
//
// Field checks run in the same order the old Zod object declared its
// keys (name, email, notes, date, slot, guestTz, website) and stop at
// the first failing field/rule, mirroring `parsed.error.issues[0]` —
// the only issue `lib/book.ts` ever reads. Each per-field arktype
// `.pipe()` below both transforms (trim/lowercase/canonicalize) and
// validates in one pass, the same order Zod's `.trim().min().max()`
// chains ran in. Object-level arktype validation was deliberately not
// used here: composing all seven fields into a single `type({...})`
// does not preserve declaration order in the reported errors (arktype
// sorts by key internally), which would have changed which message a
// visitor sees first when several fields are invalid at once.

import { type } from "arktype"
import { canonicalTimeZone, isValidTimeZone } from "@spy4x/time/tz"
import { parseBareAddress } from "@spy4x/email/address"
import {
  hasHeaderControlCharacters,
  hasTextControlCharacters,
} from "@spy4x/platform/validation/predicates"
import { isCalendarDateTime } from "./clock.ts"
import { answerFieldName, type BookingField } from "./booking-fields.ts"
import type { BookingAnswer } from "./types.ts"
import {
  ANSWER_MISSING,
  answerTooLong,
  EMAIL_INVALID,
  EMAIL_MISSING,
  NAME_MISSING,
  NAME_TOO_LONG,
  TIME_ZONE_UNREADABLE,
} from "./field-messages.ts"

export interface BookingData {
  name: string
  email: string
  notes: string
  date: string
  slot: string
  guestTz?: string
  website: string
}

export interface Issue {
  path: string[]
  message: string
}

export type SafeParseResult =
  | { success: true; data: BookingData }
  | { success: false; error: { issues: Issue[] } }

function fail(
  field: string,
  message: string,
): { success: false; error: { issues: Issue[] } } {
  return { success: false, error: { issues: [{ path: [field], message }] } }
}

function expectString(
  value: unknown,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value === "string") return { ok: true, value }
  if (value === undefined) return { ok: false, message: "Required" }
  const received = value === null ? "null" : typeof value
  return { ok: false, message: `Expected string, received ${received}` }
}

const NameRule = type("string").pipe((s: string, ctx) => {
  const trimmed = s.trim()
  if (trimmed.length < 2) {
    return ctx.reject({ message: NAME_MISSING })
  }
  if (trimmed.length > 100) {
    return ctx.reject({ message: NAME_TOO_LONG })
  }
  if (hasHeaderControlCharacters(trimmed)) {
    return ctx.reject({ message: "Name contains unsupported characters." })
  }
  return trimmed
})

// The address reaches the guest's `To` header, the invitation and the
// owner's mail, so it is the only text of the booker's own that the
// guest's mail carries (mig#108). parseBareAddress refuses a part
// before the `@` over 64 characters, the limit mail servers use
// (mig#113); plus-tags stay, since a guest may really use one.
const EmailRule = type("string").pipe((s: string, ctx) => {
  if (s.trim() === "") return ctx.reject({ message: EMAIL_MISSING })
  const address = parseBareAddress(s)
  if (address === null) return ctx.reject({ message: EMAIL_INVALID })
  return address
})

/** The most characters the booking form's notes may hold. The cancel
 *  reason is cut to the same length (routes/api/cancel.ts). */
export const NOTES_MAX_LENGTH = 500

// A form post sends a textarea's line breaks as "\r\n", so 500 characters
// typed under `maxLength={500}` can arrive longer (mig#179). Each break counts
// once, as the browser counts it, and is stored, mailed and invited as "\n".
const NotesRule = type("string").pipe((raw: string, ctx) => {
  const s = raw.replace(/\r\n?/g, "\n")
  if (s.length > NOTES_MAX_LENGTH) {
    return ctx.reject({ message: "Enter notes of 500 characters or fewer." })
  }
  if (hasTextControlCharacters(s)) {
    return ctx.reject({ message: "Notes contain unsupported characters." })
  }
  return s
})

const DateRule = type("string").pipe((s: string, ctx) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return ctx.reject({ message: "Bad date format." })
  }
  // "2026-02-30" has the right shape but no such day (mig#57).
  if (!isCalendarDateTime(s)) {
    return ctx.reject({ message: "That date does not exist." })
  }
  return s
})

const SlotRule = type("string").pipe((s: string, ctx) => {
  if (!/^\d{2}:\d{2}$/.test(s)) {
    return ctx.reject({ message: "Bad time format." })
  }
  // "24:00" or "10:60" has the right shape but no such time (mig#57).
  if (!isCalendarDateTime("2000-01-01", s)) {
    return ctx.reject({ message: "That time does not exist." })
  }
  return s
})

// The browser fills this hidden field, so the visitor cannot fix it by
// hand: an over-long value is just another zone mig cannot read.
const GuestTzRule = type("string").pipe((s: string, ctx) => {
  const trimmed = s.trim()
  if (trimmed.length > 100 || !isValidTimeZone(trimmed)) {
    return ctx.reject({ message: TIME_ZONE_UNREADABLE })
  }
  return canonicalTimeZone(trimmed)
})

// mig#132: an answer to one of the host's questions. It reaches the
// owner's mail, invite and ntfy push, so a line break (which a browser's
// one-line input never sends) becomes a space and any other control
// character is refused. Checked by length after trimming, the way the
// form's `maxlength` counts what the guest typed.
function answerRule(field: BookingField) {
  return type("string").pipe((s: string, ctx) => {
    const answer = s.replace(/[\r\n\t]+/g, " ").trim()
    if (field.required && answer === "") {
      return ctx.reject({ message: ANSWER_MISSING })
    }
    if (answer.length > field.maxLength) {
      return ctx.reject({ message: answerTooLong(field.maxLength) })
    }
    if (hasHeaderControlCharacters(answer)) {
      return ctx.reject({ message: "Answer contains unsupported characters." })
    }
    return answer
  })
}

export type AnswersResult =
  | { success: true; answers: BookingAnswer[] }
  | { success: false; error: { issues: Issue[] } }

/** The guest's answers to `fields`, read from `raw` by each field's form
 *  name (`answer-1`, …), empty ones left out; or the first one refused,
 *  named by its form field. A missing field counts as empty. */
export function parseAnswers(
  fields: readonly BookingField[],
  raw: (name: string) => unknown,
): AnswersResult {
  const answers: BookingAnswer[] = []
  for (const [index, field] of fields.entries()) {
    const name = answerFieldName(index)
    const value = raw(name) ?? ""
    const input = expectString(value)
    if (!input.ok) return fail(name, input.message)
    const answer = runRule(answerRule(field), input.value)
    if (!answer.ok) return fail(name, answer.message)
    if (answer.value !== "") {
      answers.push({ label: field.label, answer: answer.value })
    }
  }
  return { success: true, answers }
}

function runRule(
  rule: (input: string) => unknown,
  input: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const out = rule(input)
  if (out instanceof type.errors) return { ok: false, message: out.summary }
  return { ok: true, value: out as string }
}

export const BookingSchema = {
  safeParse(raw: Record<string, unknown>): SafeParseResult {
    const nameIn = expectString(raw.name)
    if (!nameIn.ok) return fail("name", nameIn.message)
    const name = runRule(NameRule, nameIn.value)
    if (!name.ok) return fail("name", name.message)

    const emailIn = expectString(raw.email)
    if (!emailIn.ok) return fail("email", emailIn.message)
    const email = runRule(EmailRule, emailIn.value)
    if (!email.ok) return fail("email", email.message)

    const notesIn = expectString(raw.notes)
    if (!notesIn.ok) return fail("notes", notesIn.message)
    const notes = runRule(NotesRule, notesIn.value)
    if (!notes.ok) return fail("notes", notes.message)

    const dateIn = expectString(raw.date)
    if (!dateIn.ok) return fail("date", dateIn.message)
    const date = runRule(DateRule, dateIn.value)
    if (!date.ok) return fail("date", date.message)

    const slotIn = expectString(raw.slot)
    if (!slotIn.ok) return fail("slot", slotIn.message)
    const slot = runRule(SlotRule, slotIn.value)
    if (!slot.ok) return fail("slot", slot.message)

    let guestTz: string | undefined
    if (raw.guestTz !== undefined) {
      const guestTzIn = expectString(raw.guestTz)
      if (!guestTzIn.ok) return fail("guestTz", guestTzIn.message)
      const parsedGuestTz = runRule(GuestTzRule, guestTzIn.value)
      if (!parsedGuestTz.ok) return fail("guestTz", parsedGuestTz.message)
      guestTz = parsedGuestTz.value
    }

    // Honeypot — must always be present, no other check.
    const websiteIn = expectString(raw.website)
    if (!websiteIn.ok) return fail("website", websiteIn.message)

    return {
      success: true,
      data: {
        name: name.value,
        email: email.value,
        notes: notes.value,
        date: date.value,
        slot: slot.value,
        guestTz,
        website: websiteIn.value,
      },
    }
  },
}
