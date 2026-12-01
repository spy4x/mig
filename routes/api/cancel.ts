// POST /api/cancel — cancel a booking. Form fields: id, token, reason.

import { define } from "../../lib/utils.ts"
import { cancelTokenHolder } from "../../lib/cancel-token.ts"
import { capRedirectField, readBoundedForm } from "../../lib/book.ts"
import { sendCancellationEmails } from "../../lib/email.ts"
import { notifyBookingCancelled } from "../../lib/notify.ts"
import { removeBookingFromCalendar } from "../../lib/calendar.ts"
import { NOTES_MAX_LENGTH } from "../../lib/validators.ts"
import type { Booking } from "../../lib/types.ts"

/** What the guest reads on the error page when the cancel cannot be
 *  saved. The booking stays active, so a retry can still cancel it. */
const CANCEL_SAVE_FAILED =
  "We couldn't cancel your booking, so it is still active. Please try again in a moment."

/** The reason as it is stored and mailed to the owner: trimmed and cut
 *  to the length the booking form's notes may have. The form's own
 *  `maxlength` is only a browser's promise, so a longer reason is cut
 *  here rather than refused: the cancellation still goes through
 *  (mig#108). A cut never leaves half of a surrogate pair behind. */
function boundedReason(raw: string): string {
  return raw.trim().slice(0, NOTES_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()
}

/** An address on mig's own origin with `params` set one by one, so a
 *  `#` or `&` in a value stays inside that value. `id` and `token` are
 *  cut to the booking route's redirect-field length, so a long value
 *  never makes a long `Location` header (mig#113). */
function redirectTo(
  publicUrl: string,
  path: string,
  params: Record<string, string>,
): Response {
  const url = new URL(path, publicUrl)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, capRedirectField(value) ?? "")
  }
  return Response.redirect(url.toString(), 303)
}

export const handler = define.handlers({
  async POST(ctx) {
    const cfg = ctx.state.config
    // A stranger can post here, so the body is read with the booking
    // route's cap and deadline before anything else (mig#113).
    const read = await readBoundedForm(ctx.req)
    if (!read.ok) return read.error
    const form = read.value
    const id = String(form.get("id") ?? "")
    const token = String(form.get("token") ?? "")
    const reason = boundedReason(String(form.get("reason") ?? ""))

    if (!id || !token) {
      return redirectTo(cfg.publicUrl, "/cancel", { err: "missing" })
    }
    const back = () => redirectTo(cfg.publicUrl, "/cancel", { id, token })

    const booking = ctx.state.bookings.get(id)
    if (!booking) return back()
    // The owner's mail carries its own token, so the token says who is
    // cancelling. A booking stored before mig#113 has only the guest's.
    const cancelledBy = await cancelTokenHolder(
      booking,
      token,
      cfg.cancelSecret,
    )
    if (!cancelledBy || booking.status === "cancelled") return back()
    const cancelledAt = new Date().toISOString()

    // mutate()'s draft is a shallow copy, so the record is replaced by a
    // changed copy, never changed in place: in place would change the
    // in-memory record even when the write fails (mig#143).
    let before: Booking | undefined
    try {
      await ctx.state.bookings.mutate((draft) => {
        const i = draft.findIndex((x) => x.id === id)
        // Checked again under the mutex: a second cancel that passed the
        // check above while the first was saving keeps the first one's
        // record and sends nothing (mig#126).
        if (i === -1 || draft[i].status === "cancelled") return
        before = draft[i]
        draft[i] = {
          ...before,
          status: "cancelled",
          cancelledAt,
          cancelledBy,
          cancelledReason: reason || undefined,
        }
      })
    } catch (e) {
      // The write failed, so the file still holds the active booking.
      // mutate() assigns its in-memory array before it awaits the write,
      // so memory says cancelled: put the active record back, the way
      // lib/book.ts undoes a booking whose save failed. That second
      // mutate() assigns before it writes too, so memory is right even
      // if its own write fails, and the file never held the cancel.
      console.error("mig: cancel persist FAILED; booking=" + id, e)
      if (before) {
        const original = before
        try {
          await ctx.state.bookings.mutate((draft) => {
            const i = draft.findIndex((x) => x.id === id)
            if (i !== -1) draft[i] = original
          })
        } catch (rollbackErr) {
          console.error(
            "mig: cancel rollback write FAILED; booking=" + id +
              " is active in memory and on disk",
            rollbackErr,
          )
        }
      }
      // Thrown, so the guest gets the normal error page with a 500
      // (routes/_500.tsx shows this message), not "Already cancelled".
      throw new Error(CANCEL_SAVE_FAILED)
    }

    // Another request cancelled it first: the page says so.
    if (!before) return back()

    // Re-fetch to get the freshly-mutated record
    const updated = ctx.state.bookings.get(id)
    if (!updated) {
      return redirectTo(cfg.publicUrl, "/", { err: "cancel" })
    }

    const sent = await sendCancellationEmails(
      cfg,
      updated,
      cancelledBy,
      reason,
    )
    if (!sent.ok) {
      console.error("mig: cancellation email failed:", sent.error)
    }

    // mig#139: take the event out of the owner's calendar. A failure is
    // logged and pushed by lib/calendar.ts and never stops the cancel.
    await removeBookingFromCalendar(cfg, updated)

    // NTFY push for the cancellation (subject to NTFY_MODE).
    await notifyBookingCancelled(cfg, updated, cancelledBy, reason)

    return redirectTo(cfg.publicUrl, "/confirmed", {
      id,
      token,
      cancelled: "1",
    })
  },
})
