// Shared POST /api/book and POST /embed/book handler logic.
//
// Both routes call `handleBookingSubmit` with the base path they were
// hit on ("" for /api/book, "/embed" for /embed/book). `basePath` is
// always a compile-time constant the route file passes — never taken
// from the request — so a booking started under /embed can only ever
// redirect back under /embed, and a standalone booking only under "/".
// That's what keeps a host's `frame-ancestors` allow-list scoped to
// /embed meaningful (issue #11).

import type { Context } from "fresh"
import type { State } from "./utils.ts"
import { newOpaqueToken } from "@spy4x/platform/tokens"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  sendBookingCorrectionEmail,
  sendGuestBookingEmail,
  sendOwnerBookingEmail,
} from "./email.ts"
import { notifyBookingEmailFailed, notifyBookingSucceeded } from "./notify.ts"
import {
  addBookingToCalendar,
  CalendarOutcome,
  removeBookingFromCalendar,
} from "./calendar.ts"
import { clientIp, humanRetry } from "@spy4x/platform/rate-limit/client-ip"
import { EARLIEST_DATE } from "./clock.ts"
import {
  isDateOpen,
  offeredSlots,
  overlapsActiveBooking,
} from "./availability.ts"
import { err, ok, type Result } from "./types.ts"
import { BookingSchema, parseAnswers } from "./validators.ts"
import { answerFieldIndex } from "./booking-fields.ts"
import { isHoneypotFilled } from "@spy4x/platform/validation/predicates"
import {
  BodyReadTimeoutError,
  parseBoundedFormData,
  PayloadTooLargeError,
} from "@spy4x/net/bounded-body"

/** "" → "/", "/embed" → "/embed" — where a failed submission redirects
 *  back to (the picker root). */
function formPath(basePath: string): string {
  return basePath === "" ? "/" : basePath
}

// mig#18: a redirect field's raw form value, truncated to a sane
// length. `date` and `tz` never legitimately exceed a few dozen
// characters (an ISO date, an IANA zone name) — this is purely a cap
// against carrying an attacker-sized value into a `Location` header
// before BookingSchema's own validation ever gets a chance to reject
// it outright.
const MAX_REDIRECT_FIELD_LEN = 100

export function capRedirectField(
  value: string | undefined,
): string | undefined {
  return value !== undefined && value.length > MAX_REDIRECT_FIELD_LEN
    ? value.slice(0, MAX_REDIRECT_FIELD_LEN)
    : value
}

// The booking form is a handful of short fields plus notes of at most
// 500 characters. Even 500 four-byte characters, percent-encoded, stay
// under 6 KB, so 64 KiB leaves room for any real submission while an
// oversized body is refused before it is buffered.
export const MAX_BOOKING_BODY_BYTES = 64 * 1024

// How long a booking body may go without sending a byte before the
// read gives up with 408, so a slow client cannot hold a request open.
export const BOOKING_BODY_TIMEOUT_MS = 10_000

/** The body types a form post may have (mig#126). */
const FORM_CONTENT_TYPE =
  /^\s*(application\/x-www-form-urlencoded|multipart\/form-data)\s*(;|$)/i

/**
 * The request's form, read with `MAX_BOOKING_BODY_BYTES` as the cap and
 * `timeoutMs` as the stall budget, or the response that refuses it: 415
 * for a missing or non-form Content-Type, 400 for a body that is not the
 * form its Content-Type claims, 413 for a body over the cap, 408 for one
 * that stalls. Every route that reads a form from a stranger reads it
 * through this, so none of them buffers a body of any size (mig#73,
 * mig#113) or answers a client's mistake with 500 (mig#126).
 */
export async function readBoundedForm(
  req: Request,
  timeoutMs: number = BOOKING_BODY_TIMEOUT_MS,
): Promise<Result<FormData, Response>> {
  if (!FORM_CONTENT_TYPE.test(req.headers.get("content-type") ?? "")) {
    return err(
      new Response("Send the form as a form post.", { status: 415 }),
    )
  }
  try {
    return ok(
      await parseBoundedFormData(req, {
        maxBytes: MAX_BOOKING_BODY_BYTES,
        timeoutMs,
      }),
    )
  } catch (e) {
    if (e instanceof PayloadTooLargeError) {
      return err(new Response("Request body too large.", { status: 413 }))
    }
    if (e instanceof BodyReadTimeoutError) {
      return err(new Response("Request body timed out.", { status: 408 }))
    }
    // A multipart body without its boundary, or one cut short.
    if (e instanceof TypeError) {
      return err(new Response("The form could not be read.", { status: 400 }))
    }
    throw e
  }
}

/** Knobs for `handleBookingSubmit`; the routes pass none. */
export interface BookingSubmitOptions {
  /** Stall budget for reading the body, in milliseconds. Tests pass a
   *  short one; the default is `BOOKING_BODY_TIMEOUT_MS`. */
  bodyTimeoutMs?: number
}

/** The peer's IP address, or `undefined` for a transport without one
 *  (a Unix socket). */
function socketHostname(addr: Deno.Addr): string | undefined {
  return "hostname" in addr ? addr.hostname : undefined
}

/** The `/cancel` page's address for one booking and one raw token. */
function cancelLink(publicUrl: string, id: string, token: string): string {
  const url = new URL("/cancel", publicUrl)
  url.searchParams.set("id", id)
  url.searchParams.set("token", token)
  return url.toString()
}

export async function handleBookingSubmit(
  ctx: Context<State>,
  basePath: string,
  options: BookingSubmitOptions = {},
): Promise<Response> {
  const cfg = ctx.state.config
  const bookingFields = cfg.bookingFields ?? []
  // mig#59: only the header TRUSTED_PROXY_HEADER names is read, and the
  // socket address is the fallback. With the setting unset, no header is
  // read, so a client connecting directly cannot pick its own bucket by
  // sending CF-Connecting-IP, X-Forwarded-For or X-Real-IP, and two
  // clients without those headers no longer share one "0.0.0.0" bucket.
  const ip = clientIp(
    ctx.req,
    socketHostname(ctx.info.remoteAddr),
    cfg.trustedProxyHeader ?? false,
  )

  function errRedirect(
    message: string,
    state?: { date?: string; slot?: string; tz?: string; theme?: string },
    field?: string,
  ): Response {
    const params = new URLSearchParams({ err: message })
    // The form shows a message about one of its fields under that field.
    if (
      field === "name" || field === "email" || field === "notes" ||
      (field !== undefined &&
        answerFieldIndex(field, bookingFields.length) !== null)
    ) {
      params.set("field", field)
    }
    if (state?.date) params.set("date", state.date)
    if (state?.slot) params.set("slot", state.slot)
    if (state?.tz) params.set("tz", state.tz)
    if (state?.theme) params.set("theme", state.theme)
    return Response.redirect(
      new URL(`${formPath(basePath)}?${params.toString()}`, cfg.publicUrl)
        .toString(),
      303,
    )
  }

  // Read the form before the rate-limit check, so a rate-limited
  // submission still redirects with the visitor's picked date and
  // zone (mig#18) — dropping both sent them back to the date picker
  // from scratch. `slot` is deliberately left off that one redirect
  // below: a rate-limited request never got far enough to confirm the
  // slot is still free, unlike the failure modes below that already
  // checked it moments earlier.
  const read = await readBoundedForm(ctx.req, options.bodyTimeoutMs)
  if (!read.ok) return read.error
  const form = read.value
  // Raw, unvalidated — used only to carry state back on a failed
  // redirect (mig#15 review). `date` and `tz` always ride along: the
  // route re-validates both on the way back in, so passing the raw
  // values through here never bypasses that. `slot` only comes along
  // for a failure that leaves the slot itself still meaningful to
  // retry (bad form input, or the confirmation email failing to send
  // — the slot is still free either way); every other failure means
  // the slot itself is gone or was never valid, so keeping it would
  // land the visitor back on the confirm step for a slot they can't
  // actually book, and resubmitting would send another false
  // confirmation (mig#15 round 2 — see each call site below).
  //
  // mig#18: these come straight off the wire, before BookingSchema's
  // own length limits run (a request that fails validation redirects
  // with them as sent) — an attacker sending a
  // 200,000-character `date` or `tz` would otherwise ride, uncapped,
  // straight into the redirect's `Location` header. Capped here, not
  // just left to the redirect target's own route to re-reject, so the
  // header itself never grows past a form value's worth of junk.
  // theme (mig#44): same raw-passthrough, capped-length treatment as
  // date/tz — /embed's BookingForm only ever sends "light" or "dark"
  // (never "auto", which renders no hidden field at all), and
  // routes/embed/index.tsx re-validates whatever comes back through
  // lib/theme.ts's parseThemeParam, falling back to "auto" for
  // anything else — so passing the raw value through here never
  // bypasses that.
  const redirectDateTz = {
    date: capRedirectField(String(form.get("date") || "") || undefined),
    tz: capRedirectField(String(form.get("guestTz") || "") || undefined),
    theme: capRedirectField(String(form.get("theme") || "") || undefined),
  }
  const redirectState = {
    ...redirectDateTz,
    slot: capRedirectField(String(form.get("slot") || "") || undefined),
  }

  const parsed = BookingSchema.safeParse({
    name: form.get("name"),
    email: form.get("email"),
    notes: form.get("notes") ?? "",
    date: form.get("date"),
    slot: form.get("slot"),
    guestTz: form.get("guestTz") || undefined,
    // No default: the form always renders the field, so a post without it
    // came from a bot that never loaded the page, and validation refuses it.
    website: form.get("website"),
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return errRedirect(
      issue?.message ?? "Invalid form data.",
      redirectState,
      issue?.path[0],
    )
  }
  const input = parsed.data
  // mig#132: the host's own questions, checked after the built-in fields
  // so the form's messages follow its order.
  const answers = parseAnswers(bookingFields, (name) => form.get(name))
  if (!answers.success) {
    const issue = answers.error.issues[0]
    return errRedirect(issue.message, redirectState, issue.path[0])
  }

  // Rate limit per client address; an IPv6 client owns a whole /64, so it
  // counts as one (mig#177), and its /48 has a coarser limit too (mig#185).
  // Checked after validation, so a typo does not use up the visitor's only
  // attempt in the window (mig#179): a refused form books, mails and stores
  // nothing, and checking it costs no more than reading the bounded body
  // above. Checked before the honeypot, so a bot still uses up its attempts
  // and cannot tell a fake success from a rate limit by trying again.
  const limit = ctx.state.rateLimiter.check(ip)
  if (!limit.allowed) {
    return errRedirect(
      `Too many attempts. Try again in ${humanRetry(limit.retryAfterMs)}.`,
      redirectDateTz,
    )
  }

  // Honeypot — silently accept and pretend to succeed (no booking).
  // Any value counts as filled, whitespace included: a bot that types
  // " " is still a bot.
  if (isHoneypotFilled(input.website)) {
    // Redirect to confirmed with a fake id; no email sent, no booking created.
    // Bots think they succeeded and go away.
    const fakeUrl = new URL(`${basePath}/confirmed`, cfg.publicUrl)
    fakeUrl.searchParams.set("id", "fake")
    fakeUrl.searchParams.set("token", "fake")
    if (redirectDateTz.theme) {
      fakeUrl.searchParams.set("theme", redirectDateTz.theme)
    }
    return Response.redirect(fakeUrl.toString(), 303)
  }

  // The slot must be one the booking page offers for this date: on the
  // grid, on an open date inside the horizon, and outside the minimum
  // notice (mig#113). Whether another booking holds it is checked under
  // the mutex below. This and every other availability/conflict/persist
  // failure below drops `slot` — it's no longer a valid pick, so keeping
  // it would land the visitor back on the confirm step for a slot they
  // can't book (mig#15 round 2).
  //
  // The validator checked the calendar. Before EARLIEST_DATE the host's
  // zone may not resolve the slot to the minute — Phoenix ran on a local
  // mean time until noon on 1883-11-18 — and the zone math below would
  // throw (mig#57).
  const now = new Date()
  if (input.date < EARLIEST_DATE || !isDateOpen(cfg, input.date, now)) {
    return errRedirect(
      "That date is not available for booking.",
      redirectDateTz,
    )
  }
  // A time off the grid, outside the day's hours or inside a
  // spring-forward gap (mig#57) is not among the offered slots.
  const offered = offeredSlots(cfg, input.date, [], now).find((s) =>
    s.time === input.slot
  )
  if (!offered) {
    return errRedirect(
      "That time is outside availability hours.",
      redirectDateTz,
    )
  }
  if (!offered.available) {
    return errRedirect("That time is no longer available.", redirectDateTz)
  }

  // Transactional booking flow: save first, then send (mig#19). A
  // saved booking with no email can still be undone — both catch
  // blocks below delete it again with a second mutate() (one for a
  // save that half-failed, one for a send that failed outright), and
  // the guest is none the wiser. An email that went out for a booking
  // that was never saved cannot be undone: there is no "unsend" for a
  // "Booking confirmed" message that already carries a calendar
  // invite, and the visitor is left holding a confirmation for a
  // meeting the host never agreed to. The conflict check — the only
  // place two concurrent requests for the same slot actually collide
  // — therefore has to run before any mail goes out, not after. The
  // previous order (email, then persist) got this backwards: the
  // loser of the race still had its email sent before the conflict
  // was ever detected.
  const { raw: tokenRaw, hash: tokenHash } = await newOpaqueToken(
    cfg.cancelSecret,
  )
  // The owner's mail carries its own cancel link, so a cancellation
  // through it is recorded as the owner's (mig#113).
  const { raw: ownerTokenRaw, hash: ownerTokenHash } = await newOpaqueToken(
    cfg.cancelSecret,
  )
  const bookingId = uuidV7()
  const booking = {
    id: bookingId,
    createdAt: new Date().toISOString(),
    date: input.date,
    time: input.slot,
    hostTz: cfg.hostTz,
    durationMin: cfg.slotDurationMin,
    guestTz: input.guestTz,
    guestName: input.name.trim(),
    guestEmail: input.email.trim().toLowerCase(),
    notes: input.notes.trim() || undefined,
    // Left out with no answers, so a booking without BOOKING_FIELDS is
    // stored exactly as before.
    ...(answers.answers.length > 0 ? { answers: answers.answers } : {}),
    cancelTokenHash: tokenHash,
    ownerCancelTokenHash: ownerTokenHash,
    status: "active" as const,
  }

  // Phase 1: persist under the mutex, conflict check inside the same
  // mutation. Whichever concurrent request reaches this first wins
  // the slot; the loser finds out here, before it has sent anything.
  try {
    const result = await ctx.state.bookings.mutate((draft) => {
      // Any overlap, not only the same start: a longer booking, one made
      // under another SLOT_DURATION_MIN, or one across a DST change
      // (mig#176).
      if (overlapsActiveBooking(offered.instant, cfg.slotDurationMin, draft)) {
        return { ok: false as const }
      }
      draft.push(booking)
      return { ok: true as const }
    })
    if (!result.ok) {
      // Someone else's request took the slot first. No email was
      // ever sent for this one, so there's nothing to warn the guest
      // about beyond the slot being gone.
      return errRedirect(
        "That time was just booked by someone else. Please pick another time.",
        redirectDateTz,
      )
    }
  } catch (e) {
    // The save itself failed — but BookingsStore.mutate() assigns
    // `this.bookings = draft` *before* it awaits persist() (see
    // lib/bookings.ts), so the booking pushed above is already
    // sitting in the in-memory array even though the write to disk
    // just threw. Left alone, the slot would show as booked, a retry
    // would be told "just booked by someone else", nobody would ever
    // get an email or a notification, and the next unrelated write
    // would flush this orphan to disk. Undo the in-memory push with a
    // second mutate() — the same shape as the rollback below — before
    // telling the guest anything. That second mutate() assigns before
    // it writes too, so the removal holds even if this write also
    // fails.
    console.error("mig: persist FAILED; booking=" + bookingId, e)
    try {
      await ctx.state.bookings.mutate((draft) => {
        const idx = draft.findIndex((b) => b.id === bookingId)
        if (idx !== -1) draft.splice(idx, 1)
      })
    } catch (rollbackErr) {
      // mutate() assigns `this.bookings = draft` *before* it awaits
      // persist(), so the in-memory removal above always lands even
      // when this second write also fails — only the on-disk copy can
      // still hold the booking here.
      console.error(
        "mig: rollback FAILED after persist failed; booking=" +
          bookingId + " may still be on disk",
        rollbackErr,
      )
    }
    return errRedirect(
      "We couldn't save your booking. Please try again in a moment.",
      redirectDateTz,
    )
  }

  // Phase 2: the booking is saved — send the emails, owner first
  // (lib/email.ts). A failed send here undoes the save instead of
  // leaving a booking on disk with no confirmation and no working
  // cancel link. `ownerEmailSucceeded` records whether the owner's
  // "New booking" email actually went out before a later failure, so
  // the failure branch below knows whether it needs to correct that
  // email rather than just roll the booking back silently.
  const cancelUrl = cancelLink(cfg.publicUrl, bookingId, tokenRaw)
  const ownerCancelUrl = cancelLink(cfg.publicUrl, bookingId, ownerTokenRaw)
  // mig#139: the event goes into the owner's calendar before the owner's
  // email, so that email can say when it did not. A calendar failure
  // never stops the booking (lib/calendar.ts).
  const calendar = await addBookingToCalendar(cfg, booking, ownerCancelUrl)
  const ownerSent = await sendOwnerBookingEmail(
    cfg,
    booking,
    ownerCancelUrl,
    { calendarFailed: calendar === CalendarOutcome.Failed },
  )
  const ownerEmailSucceeded = ownerSent.ok
  const sent = ownerSent.ok
    ? await sendGuestBookingEmail(cfg, booking, cancelUrl)
    : ownerSent
  if (!sent.ok) {
    const msg = sent.error
    console.error("mig: email send failed; rolling back booking:", msg)
    let rolledBack = true
    try {
      await ctx.state.bookings.mutate((draft) => {
        const idx = draft.findIndex((b) => b.id === bookingId)
        if (idx !== -1) draft.splice(idx, 1)
      })
    } catch (rollbackErr) {
      rolledBack = false
      // The booking is now stuck on disk — log loudly so the host can
      // clean it up by hand; still redirect the guest with the same
      // message, since they genuinely never got a confirmation. The
      // log says whether the owner's email went out before the guest's
      // one failed (ownerEmailSucceeded, set above), since that used
      // to always say "no email sent", which is false whenever it did.
      console.error(
        "mig: rollback FAILED after email send failed; booking=" +
          bookingId + " may still be on disk; owner email " +
          (ownerEmailSucceeded ? "was sent" : "was not sent"),
        rollbackErr,
      )
    }
    // Optional NTFY push so the host gets a heads-up outside the
    // email channel. Sent after the rollback above, not before: its
    // wording depends on whether the rollback actually removed the
    // booking, and that's only known once the rollback has run — a
    // push sent earlier would always claim "removed, slot free again"
    // even on the rare run where the rollback write itself also
    // fails. Awaited, not fire-and-forget: notify() in lib/notify.ts
    // already logs its own failures and bounds its retries to a few
    // seconds, so awaiting it adds latency but no new failure mode.
    await notifyBookingEmailFailed(cfg, booking, msg, { rolledBack })
    // The guest never got a confirmation, so the meeting is off whether
    // or not the rollback's own write held: take its event back out of
    // the owner's calendar too.
    if (calendar === CalendarOutcome.Done) {
      await removeBookingFromCalendar(cfg, booking)
    }
    // mig#19 review round 3: the owner's "New booking" email (and
    // calendar invite) already went out above — correct it, since the
    // NTFY push just above is optional and off unless NTFY_* is
    // configured. No correction when the owner send itself was the
    // one that failed: in that case nobody got anything to correct.
    if (ownerEmailSucceeded) {
      const corrected = await sendBookingCorrectionEmail(cfg, booking, {
        rolledBack,
      })
      if (!corrected.ok) {
        console.error(
          "mig: correction email FAILED after rollback; booking=" +
            bookingId +
            "; host still has a stale 'New booking' email and invite",
          corrected.error,
        )
      }
    }
    // review follow-up: this message used to say "we couldn't send
    // your confirmation email", which names the visitor's own email
    // as the culprit even when it was the *owner's* send that failed
    // (the guest's never even ran) — the visitor has no way to know
    // which recipient's send actually failed, so the message must not
    // guess. Neutral wording covers both failure modes identically.
    return errRedirect(
      "Something went wrong, so the booking was not created. Please try again in a moment.",
      redirectState,
    )
  }

  // Booking persisted and email sent — fire the success notification
  // (subject to NTFY_MODE in lib/notify.ts).
  await notifyBookingSucceeded(cfg, booking)

  const successUrl = new URL(`${basePath}/confirmed`, cfg.publicUrl)
  successUrl.searchParams.set("id", bookingId)
  successUrl.searchParams.set("token", tokenRaw)
  if (redirectDateTz.theme) {
    successUrl.searchParams.set("theme", redirectDateTz.theme)
  }
  return Response.redirect(successUrl.toString(), 303)
}
