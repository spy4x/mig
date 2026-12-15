/*
  The booking picker's slot loading and history sync (mig#178), kept out
  of islands/BookingFlow.tsx so they run in a unit test with a fake
  fetch. The island creates one loader per mount and wires it to its
  handlers.

  Each load gets a new token and aborts the one before it. An answer
  whose token is no longer the latest is dropped, even if its request
  ignored the abort, so a slow answer for an earlier date never shows
  its times or its error under a later one. `slotsDate` names the date
  the shown slots belong to, so a handler can tell when they are
  another day's and load the right ones.
*/

import type { Signal } from "@preact/signals"
import { EARLIEST_DATE, isCalendarDateTime } from "./clock.ts"

/** The picker's slot signals, owned by the island. */
export interface PickerSlots<T> {
  slots: Signal<T[]>
  /** The date `slots` belong to; `null` when none are loaded. */
  slotsDate: Signal<string | null>
  dayFull: Signal<boolean>
  loading: Signal<boolean>
  fetchError: Signal<string | null>
}

/** The picker's selection signals, owned by the island. */
export interface PickerSelection {
  date: Signal<string | null>
  slot: Signal<string | null>
  month: Signal<string>
}

export interface SlotsLoader {
  /** Fetches `date`'s slots, replacing any load still in flight. */
  load(date: string): Promise<void>
  /** Loads `date`'s slots unless they are shown or on their way. */
  ensure(date: string): Promise<void>
  /** Drops any load in flight and clears the slots, spinner and error. */
  reset(): void
}

/** A loader writing into `state`, fetching `/api/slots` with `fetchFn`. */
export function createSlotsLoader<T>(
  state: PickerSlots<T>,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): SlotsLoader {
  let token = 0
  let controller: AbortController | null = null
  let pendingDate: string | null = null

  function stop(): void {
    token++
    controller?.abort()
    controller = null
    pendingDate = null
  }

  async function load(date: string): Promise<void> {
    stop()
    const mine = token
    const ctrl = new AbortController()
    controller = ctrl
    pendingDate = date
    const current = () => mine === token
    // Another day's slots must not show beside this day's error.
    if (state.slotsDate.value !== date) {
      state.slots.value = []
      state.slotsDate.value = null
      state.dayFull.value = false
    }
    state.loading.value = true
    state.fetchError.value = null
    try {
      const r = await fetchFn(`/api/slots?date=${encodeURIComponent(date)}`, {
        headers: { accept: "application/json" },
        signal: ctrl.signal,
      })
      if (!current()) return
      if (!r.ok) {
        state.fetchError.value = "Could not load times. Please try again."
        return
      }
      const body = await r.json() as { slots?: T[]; full?: boolean }
      if (!current()) return
      state.slots.value = Array.isArray(body.slots) ? body.slots : []
      state.dayFull.value = body.full === true
      state.slotsDate.value = date
    } catch {
      if (!current()) return
      state.fetchError.value = "Network error. Please try again."
    } finally {
      if (current()) {
        state.loading.value = false
        controller = null
        pendingDate = null
      }
    }
  }

  function ensure(date: string): Promise<void> {
    if (state.slotsDate.value === date || pendingDate === date) {
      return Promise.resolve()
    }
    return load(date)
  }

  function reset(): void {
    stop()
    state.slots.value = []
    state.slotsDate.value = null
    state.dayFull.value = false
    state.loading.value = false
    state.fetchError.value = null
  }

  return { load, ensure, reset }
}

/** A picker address's `date`, `slot` and `month`, each `null` unless it
 *  names a real calendar date (on or after EARLIEST_DATE, as the server
 *  requires) or time of day. A slot without a date is dropped too. */
export function parsePickerParams(search: string | URLSearchParams): {
  date: string | null
  slot: string | null
  month: string | null
} {
  const q = new URLSearchParams(search)
  const date = calendarDate(q.get("date"))
  const s = q.get("slot")
  const slot =
    date && s && /^\d{2}:\d{2}$/.test(s) && isCalendarDateTime(date, s)
      ? s
      : null
  return { date, slot, month: calendarDate(q.get("month")) }
}

function calendarDate(d: string | null): string | null {
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= EARLIEST_DATE &&
      isCalendarDateTime(d)
    ? d
    : null
}

/** Syncs the picker to the address Back or Forward landed on: a date
 *  without a time refreshes its times, a date with a time loads them
 *  only when the shown ones are another day's (for TimeCard's Change),
 *  and no date cancels any load and clears the times. */
export function followHistory(
  href: string,
  sel: PickerSelection,
  loader: SlotsLoader,
): void {
  const p = parsePickerParams(new URL(href).search)
  sel.date.value = p.date
  sel.slot.value = p.slot
  if (p.month) sel.month.value = p.month
  if (!p.date) loader.reset()
  else if (!p.slot) void loader.load(p.date)
  else void loader.ensure(p.date)
}
