// mig#178 — the booking picker's slot loading and history sync, driven
// with a fake fetch whose responses resolve in whatever order a test
// picks. BookingFlow.tsx only wires these to its handlers.

import { assert, assertEquals, assertFalse } from "@std/assert"
import { signal } from "@preact/signals"
import {
  createSlotsLoader,
  followHistory,
  parsePickerParams,
  type PickerSelection,
  type PickerSlots,
} from "./picker-state.ts"

interface Slot {
  time: string
  available: boolean
}

interface PendingFetch {
  url: string
  signal: AbortSignal | undefined
  respond: (body: unknown, status?: number) => void
  fail: () => void
}

/** A fetch whose calls wait until the test answers them, ignoring abort
 *  so a test can check the loader's own guard against a late answer. */
function fakeFetch() {
  const calls: PendingFetch[] = []
  const fn = (input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({
        url: String(input),
        signal: init?.signal ?? undefined,
        respond: (body, status = 200) =>
          resolve(new Response(JSON.stringify(body), { status })),
        fail: () => reject(new TypeError("network down")),
      })
    })
  return { fn: fn as typeof fetch, calls }
}

function slotsState(
  date: string | null,
  slots: Slot[] = [],
): PickerSlots<Slot> {
  return {
    slots: signal(slots),
    slotsDate: signal(date),
    dayFull: signal(false),
    loading: signal(false),
    fetchError: signal<string | null>(null),
  }
}

function selection(
  date: string | null,
  slot: string | null = null,
): PickerSelection {
  return { date: signal(date), slot: signal(slot), month: signal("2027-01-01") }
}

/** Lets pending promise callbacks run. */
const settle = () => new Promise((r) => setTimeout(r, 0))

const A = "2027-01-04"
const B = "2027-01-05"
const A_SLOTS = [{ time: "09:00", available: true }]
const B_SLOTS = [{ time: "14:00", available: true }]

Deno.test("a late answer for an earlier date never replaces the later date's slots", async () => {
  const f = fakeFetch()
  const state = slotsState(null)
  const loader = createSlotsLoader(state, f.fn)
  void loader.load(A)
  void loader.load(B)
  f.calls[1].respond({ slots: B_SLOTS })
  await settle()
  f.calls[0].respond({ slots: A_SLOTS, full: true })
  await settle()
  assertEquals(state.slots.value, B_SLOTS)
  assertEquals(state.slotsDate.value, B)
  assertFalse(state.dayFull.value)
  assertFalse(state.loading.value)
})

Deno.test("a late failure for an earlier date never shows an error on the later date", async () => {
  const f = fakeFetch()
  const state = slotsState(null)
  const loader = createSlotsLoader(state, f.fn)
  void loader.load(A)
  void loader.load(B)
  f.calls[1].respond({ slots: B_SLOTS })
  await settle()
  f.calls[0].fail()
  await settle()
  assertEquals(state.fetchError.value, null)
  assertEquals(state.slots.value, B_SLOTS)
})

Deno.test("a newer load aborts the request still in flight", () => {
  const f = fakeFetch()
  const loader = createSlotsLoader(slotsState(null), f.fn)
  void loader.load(A)
  void loader.load(B)
  assert(f.calls[0].signal?.aborted, "the first request is aborted")
  assertFalse(f.calls[1].signal?.aborted)
})

Deno.test("loading another date drops the old date's slots, so a failure shows none", async () => {
  const f = fakeFetch()
  const state = slotsState(A, A_SLOTS)
  const loader = createSlotsLoader(state, f.fn)
  void loader.load(B)
  f.calls[0].respond({}, 500)
  await settle()
  assertEquals(state.slots.value, [])
  assertEquals(
    state.fetchError.value,
    "Could not load times. Please try again.",
  )
})

Deno.test("reset clears the spinner and the error, and ignores the answer still coming", async () => {
  const f = fakeFetch()
  const state = slotsState(null)
  const loader = createSlotsLoader(state, f.fn)
  state.fetchError.value = "Network error. Please try again."
  void loader.load(A)
  assert(state.loading.value)
  loader.reset()
  assertFalse(state.loading.value)
  assertEquals(state.fetchError.value, null)
  assertEquals(state.slotsDate.value, null)
  assert(f.calls[0].signal?.aborted, "the request is aborted")
  f.calls[0].respond({ slots: A_SLOTS })
  await settle()
  assertEquals(state.slots.value, [])
  assertFalse(state.loading.value)
})

Deno.test("reset clears the error a failed load left", async () => {
  const f = fakeFetch()
  const state = slotsState(null)
  const loader = createSlotsLoader(state, f.fn)
  void loader.load(A)
  f.calls[0].fail()
  await settle()
  assertEquals(state.fetchError.value, "Network error. Please try again.")
  loader.reset()
  assertEquals(state.fetchError.value, null)
})

Deno.test("ensure loads a date whose slots are missing, and skips one already loaded", () => {
  const f = fakeFetch()
  const loader = createSlotsLoader(slotsState(A, A_SLOTS), f.fn)
  void loader.ensure(A)
  assertEquals(f.calls.length, 0)
  void loader.ensure(B)
  void loader.ensure(B)
  assertEquals(f.calls.map((c) => c.url), [`/api/slots?date=${B}`])
})

Deno.test("Back to a date with a slot loads that date's slots for Change", async () => {
  // The visitor saw B's times, then went Back to ?date=A&slot=09:00.
  const f = fakeFetch()
  const state = slotsState(B, B_SLOTS)
  const loader = createSlotsLoader(state, f.fn)
  const sel = selection(B)
  followHistory(`https://mig.example.com/?date=${A}&slot=09:00`, sel, loader)
  assertEquals(sel.date.value, A)
  assertEquals(sel.slot.value, "09:00")
  assertEquals(f.calls.map((c) => c.url), [`/api/slots?date=${A}`])
  f.calls[0].respond({ slots: A_SLOTS })
  await settle()
  assertEquals(state.slots.value, A_SLOTS)
  assertEquals(state.slotsDate.value, A)
})

Deno.test("Back to a date without a slot refreshes its times", () => {
  const f = fakeFetch()
  const loader = createSlotsLoader(slotsState(A, A_SLOTS), f.fn)
  followHistory(
    `https://mig.example.com/?date=${A}`,
    selection(A, "09:00"),
    loader,
  )
  assertEquals(f.calls.map((c) => c.url), [`/api/slots?date=${A}`])
})

Deno.test("Back to the calendar cancels a load and clears the slots", () => {
  const f = fakeFetch()
  const state = slotsState(A, A_SLOTS)
  const loader = createSlotsLoader(state, f.fn)
  void loader.load(B)
  const sel = selection(B)
  followHistory("https://mig.example.com/", sel, loader)
  assertEquals(sel.date.value, null)
  assertEquals(state.slots.value, [])
  assertFalse(state.loading.value)
  assert(f.calls[0].signal?.aborted)
})

Deno.test("an impossible date in the address is refused, not thrown on", () => {
  const f = fakeFetch()
  const loader = createSlotsLoader(slotsState(null), f.fn)
  const sel = selection(A, "09:00")
  followHistory(
    "https://mig.example.com/?date=2026-02-30&slot=09:00&month=2026-02-31",
    sel,
    loader,
  )
  assertEquals(sel.date.value, null)
  assertEquals(sel.slot.value, null)
  assertEquals(sel.month.value, "2027-01-01")
  assertEquals(f.calls.length, 0)
})

Deno.test("parsePickerParams keeps real dates and times, refuses impossible or too early ones", () => {
  assertEquals(
    parsePickerParams("?date=2027-01-04&slot=09:30&month=2027-01-01"),
    {
      date: "2027-01-04",
      slot: "09:30",
      month: "2027-01-01",
    },
  )
  for (
    const bad of ["2026-02-30", "2027-13-01", "1979-12-31", "2027-1-4", "x"]
  ) {
    assertEquals(parsePickerParams(`?date=${bad}&month=${bad}`).date, null, bad)
    assertEquals(parsePickerParams(`?month=${bad}`).month, null, bad)
  }
  for (const bad of ["24:00", "09:60", "9:00"]) {
    assertEquals(
      parsePickerParams(`?date=2027-01-04&slot=${bad}`).slot,
      null,
      bad,
    )
  }
  // A time without a date is meaningless.
  assertEquals(parsePickerParams("?slot=09:00").slot, null)
})
