import type { Ref } from "preact"
import { useEffect } from "preact/hooks"
import { useSignal } from "@preact/signals"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { LoadingSpinner } from "@spy4x/preact-ui/loading-spinner"
import { Notice } from "@spy4x/preact-ui/notice"
import { useFocusOnChange } from "@spy4x/preact-ui/use-focus-on-change"
import { useFocusOnError } from "@spy4x/preact-ui/use-focus-on-error"
import { PickerCalendar } from "../components/PickerCalendar.tsx"
import { gridDay, TimeSlots } from "../components/TimeSlots.tsx"
import { DateCard } from "../components/DateCard.tsx"
import { TimeCard } from "../components/TimeCard.tsx"
import { BookingForm, type FormField } from "../components/BookingForm.tsx"
import { forgetDetails } from "../lib/booking-draft.ts"
import { pickerHref, pickerLinks } from "../lib/picker-links.ts"
import type { BookingField } from "../lib/booking-fields.ts"
import { isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import {
  formatClockAt,
  formatGridHeader,
  formatHostDateIn,
  formatShortDateAt,
  formatSlotDisplay,
} from "../lib/clock.ts"

/*
  BookingFlow — client-driven booking picker.

  Replaces the URL-driven SSR roundtrip from issue #8:
    - Picking a date or slot updates local signals and `pushState`s
      into the URL instead of reloading the page.
    - After a date is picked, slots are re-fetched via
      `GET /api/slots?date=…` so a slot taken by another visitor
      between page loads is reflected.
    - Date/time labels are re-formatted in the visitor's local TZ
      after hydration, so the confirm-button label matches what the
      user expects to see.

  No-JS fallback: when this island is not hydrated, the same SSR
  markup with `<a href>` links still works — the components accept
  `onSelect` callbacks, and when those are absent they render
  `<a href>`.

  Both pages mount it (mig#85): `/` with the default `basePath` "",
  and `/embed` with `basePath` "/embed" and its forced `theme`, so
  every link, pushed address and form action stays under /embed
  (issue #11) and carries `?theme=` (mig#44). /embed's height script
  (lib/height-report-script.ts) observes the wrapper with a
  ResizeObserver, so each step the island renders reports its new
  height without a page load.

  Server-side first paint: the route still passes the same initial
  props (`dates`, `slots`, `selectedDate`, etc.) it always did.
  Fresh 2 renders this island server-side with those initial values,
  so the first paint is the same markup a plain server render gives.
  Hydration then attaches the signal handlers — no SSR markup
  mismatch.

  Why signals (not useState): the Calendar/TimeSlots/DateCard/etc.
  components re-render whenever a signal they read changes, and
  `pushState` is a one-liner side effect. useState would force
  lifting state + prop-drilling; signals keep the components
  presentational and let the orchestrator (this file) own state.
*/

interface DateCell {
  date: string
  slots: number
}

interface SlotCell {
  time: string
  available: boolean
  displayHHMM?: string
  ariaZoneLabel?: string
  offsetNote?: string
  dateNote?: string
}

interface BookingFlowProps {
  dates: DateCell[]
  /** Only the bookable times: the routes and /api/slots leave booked
   *  ones out (mig#126). */
  slots: SlotCell[]
  /** The selected date has times, but all are booked or past, so the
   *  empty day reads "No times left", not "not taking meetings". */
  dayFull?: boolean
  selectedDate: string | null
  selectedSlot: string | null
  monthAnchor: string
  durationMin: number
  hostName: string
  hostTz: string
  error: string | null
  /** The form field `error` is about, from the redirect's `?field=`
   *  (lib/book.ts's errRedirect). Set, the message shows under that
   *  field instead of in the step's notice. */
  errorField?: FormField | null
  /** The visitor's IANA zone, once known from the server-side `tz`
   *  query param (mig#18) — canonicalized the same way /embed does
   *  (routes/index.tsx). `null` when missing or invalid. This is the
   *  island's *initial* display zone, used for every clock and date
   *  it renders before mount; after mount, the browser's own detected
   *  zone (`guestTz` below) takes over, same as before mig#18. Without
   *  this, the pre-mount render (including the no-JS fallback and the
   *  first paint before hydration) always used to fall back to
   *  `hostTz`, even when the visitor arrived with `?tz=` already set —
   *  the standalone time card's date, unlike everything else on the
   *  page, went untested for this, so a change that broke it (e.g.
   *  building the date from noon instead of the slot's own instant)
   *  left every existing test green (mig#18 round 4 review). */
  tz: string | null
  /** "" for the standalone page (default), "/embed" for the iframe
   *  variant (mig#85) — threaded into every link, pushed address and
   *  the form action so the flow never leaves /embed (issue #11). */
  basePath?: string
  /** /embed's forced theme (mig#44), `null` for "auto". Carried on
   *  every link, pushed address and the form's hidden `theme` field. */
  theme?: string | null
  /** The host's own questions on the form (BOOKING_FIELDS, mig#132). */
  bookingFields?: readonly BookingField[]
}

// ─── Client-side time helpers ────────────────────────────────────────
// Use @spy4x/time/tz and lib/clock.ts directly — neither has a
// validation-library dependency, and both are already bundled into the
// client via Calendar's imports.

// "HH:MM, City, UTC±N" in the visitor's TZ, formatted from a
// host-local (date, time) — mig#15: every time shown to a person
// carries its city and offset, not a bare HH:MM. Returns null if the
// formatting fails (rare; the Intl call is permissive).
function formatClockInTz(
  date: string,
  time: string,
  hostTz: string,
  displayTz: string,
): string | null {
  try {
    return formatClockAt(zonedDateTime(date, time, hostTz), displayTz)
  } catch {
    return null
  }
}

// Takes the already-computed visitor-TZ clock string ("11:00, New
// York, UTC-4" — mig#15) so the button shows the visitor's labelled
// time, not a bare host time. Used when displayTz !== hostTz (the
// common case after hydration).
function formatConfirmLabelWithClock(
  date: string,
  time: string,
  hostTz: string,
  displayTz: string,
  visitorClock: string,
): string {
  const dt = zonedDateTime(date, time, hostTz)
  const weekday = new Intl.DateTimeFormat("en-GB", {
    timeZone: displayTz,
    weekday: "short",
  }).format(dt)
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: displayTz,
    day: "numeric",
  }).format(dt)
  const month = new Intl.DateTimeFormat("en-GB", {
    timeZone: displayTz,
    month: "short",
  }).format(dt)
  return `Confirm — ${weekday}, ${day} ${month}, ${visitorClock}`
}

// ─── URL helpers ─────────────────────────────────────────────────────

export default function BookingFlow(props: BookingFlowProps) {
  const hostTz = props.hostTz
  const basePath = props.basePath ?? ""

  // Signal-based state. Each signal is read inline below — Preact
  // re-renders the component when any signal changes.
  const date = useSignal<string | null>(props.selectedDate)
  const slot = useSignal<string | null>(props.selectedSlot)
  const month = useSignal<string>(props.monthAnchor)
  const slots = useSignal<SlotCell[]>(props.slots)
  const dayFull = useSignal(props.dayFull ?? false)
  const loading = useSignal(false)
  const fetchError = useSignal<string | null>(null)
  // Visitor timezone — read once on mount. Used to re-format the
  // date/time labels in the visitor's local TZ.
  const guestTz = useSignal<string>("")
  // True once the island has mounted. Used to gate visitor-TZ
  // re-formatting (so SSR markup keeps the route's labels for
  // crawlers + no-JS clients — the same labels the server render has).
  const mounted = useSignal(false)
  // Inline error from server-side validation (?err=…). Mirrors the
  // SSR error prop, but dismissible so a stale error doesn't haunt
  // the visitor after they edit the form.
  const serverError = useSignal<string | null>(props.error)
  // Counts every pick and clear. Focus follows this, not the step
  // number: going back to the step the page opened on is a change too,
  // and useFocusOnChange ignores a return to the mounted value.
  const stepChanges = useSignal(0)

  useEffect(() => {
    mounted.value = true
    // Only a page the server sent back with an error fills the form
    // with the details this tab sent last (mig#126).
    if (!props.error) forgetDetails()
    try {
      guestTz.value = Intl.DateTimeFormat().resolvedOptions().timeZone
    } catch {
      // Empty fallback — server-side stays host-local.
    }
    // Hydration moves the server's nodes, which drops the focus that
    // autofocus gave a step heading or a field. Put it back when nothing
    // else took it. A frame that never had focus (/embed) is left alone.
    if (document.hasFocus() && document.activeElement === document.body) {
      document.querySelector<HTMLElement>("#main [autofocus]")?.focus()
    }
  }, [])

  // ─── Effects ──────────────────────────────────────────────────────

  // Browser back/forward → sync signals from URL. popstate fires after
  // the URL changes; we re-parse searchParams and update state. We
  // do NOT call pushState here — that would create a loop.
  useEffect(() => {
    function onPop() {
      const u = new URL(globalThis.location.href)
      const d = u.searchParams.get("date")
      const s = u.searchParams.get("slot")
      const m = u.searchParams.get("month")
      date.value = d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null
      slot.value = s && /^\d{2}:\d{2}$/.test(s) ? s : null
      if (m && /^\d{4}-\d{2}-\d{2}$/.test(m)) month.value = m
      // Re-fetch slots for the (possibly new) date so the grid is
      // accurate after back-navigation.
      if (date.value && !slot.value) void fetchSlots(date.value)
      else if (!date.value) slots.value = []
    }
    globalThis.addEventListener("popstate", onPop)
    return () => globalThis.removeEventListener("popstate", onPop)
  }, [])

  // ─── Fetch /api/slots ────────────────────────────────────────────

  // Request token: increments on every fetch call. The handler
  // compares its captured token against the current one before
  // committing results — if a newer fetch has been kicked off, the
  // older response is discarded. Without this, rapid date picks
  // (A then B with A responding slower than B) leave `slots.value`
  // showing A's slots while `date.value === B`. Server-side validation
  // catches any actual booking attempt, but the UX is misleading.
  let slotsReqToken = 0

  async function fetchSlots(forDate: string): Promise<void> {
    const myToken = ++slotsReqToken
    loading.value = true
    fetchError.value = null
    try {
      const r = await fetch(`/api/slots?date=${encodeURIComponent(forDate)}`, {
        headers: { accept: "application/json" },
      })
      if (myToken !== slotsReqToken) return // superseded
      if (!r.ok) {
        fetchError.value = "Could not load times. Please try again."
        return
      }
      const body = await r.json() as { slots?: SlotCell[]; full?: boolean }
      if (myToken !== slotsReqToken) return // superseded between ok + json
      slots.value = Array.isArray(body.slots) ? body.slots : []
      dayFull.value = body.full === true
    } catch {
      if (myToken !== slotsReqToken) return
      fetchError.value = "Network error. Please try again."
    } finally {
      if (myToken === slotsReqToken) loading.value = false
    }
  }

  // ─── URL sync ────────────────────────────────────────────────────

  function pushUrl(next: {
    date: string | null
    slot?: string | null
    month?: string
  }): void {
    // `links` (declared further down, closed over here — pushUrl is
    // only ever called from a handler, after the initial render has
    // already set it) binds the same `tz` this island's children
    // render into their `<a href>`s (`links.tz` below) to the address
    // pushed here (`links.pushAddress`), via lib/picker-links.ts's
    // pickerLinks. No test calls pushUrl itself (a server render
    // never does — its handlers only exist after client-side
    // hydration), so an edit here that drops `tz` — building the
    // address by hand, or binding `links` from `pickerLinks(null)` —
    // stays green; see pickerPushAddress's doc comment in
    // lib/picker-links.ts for the full picture of what is and isn't
    // caught.
    const url = links.pushAddress(next)
    if (globalThis.location.pathname + globalThis.location.search !== url) {
      globalThis.history.pushState({}, "", url)
    }
  }

  // ─── Handlers ────────────────────────────────────────────────────

  function onSelectDate(d: string): void {
    if (date.value === d) return
    date.value = d
    slot.value = null
    serverError.value = null
    stepChanges.value++
    pushUrl({ date: d })
    void fetchSlots(d)
  }

  function onSelectMonth(m: string): void {
    if (month.value === m) return
    month.value = m
    pushUrl({ date: date.value, slot: slot.value, month: m })
  }

  function onSelectSlot(d: string, s: string): void {
    date.value = d
    slot.value = s
    serverError.value = null
    stepChanges.value++
    pushUrl({ date: d, slot: s })
    // Scroll the booking form into view smoothly. setTimeout gives
    // the new section a tick to render before we measure.
    globalThis.setTimeout(() => {
      document.getElementById("step-details")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    }, 30)
  }

  function clearDate(): void {
    date.value = null
    slot.value = null
    slots.value = []
    serverError.value = null
    stepChanges.value++
    pushUrl({ date: null, slot: null })
  }

  function clearSlot(): void {
    slot.value = null
    serverError.value = null
    stepChanges.value++
    pushUrl({ date: date.value, slot: null })
  }

  // ─── Derived labels (visitor TZ after hydration) ────────────────

  // The zone every clock and date on this island renders in before
  // mount (mig#18) — the server-validated `tz` query param
  // (routes/index.tsx, same validation as /embed) when the visitor
  // arrived with one, host zone otherwise. Before mig#18 this was
  // always `hostTz`, so a visitor sharing a `?tz=` link (or a no-JS
  // client) saw the host's time even though the server itself knew
  // better.
  const initialDisplayTz = props.tz ?? hostTz
  const displayTz = (mounted.value && guestTz.value)
    ? guestTz.value
    : initialDisplayTz

  // The zone reflected in every `<a href>` this island's children
  // render for the no-JS / pre-hydration fallback, and in the URL
  // `pushUrl` writes once interactive (mig#18). `null` omits the
  // `?tz=` param entirely — e.g. a visitor with no query param and no
  // detected zone yet never carries a redundant one around, matching
  // /embed. Once the browser's own zone is detected, links switch to
  // carrying that instead of the query param they arrived with.
  const linkTz: string | null = (mounted.value && guestTz.value)
    ? guestTz.value
    : props.tz

  // Shared by every `<a href>` below (`links.tz`) and by `pushUrl`
  // (`links.pushAddress`) — see lib/picker-links.ts's pickerLinks doc
  // comment for why binding `linkTz` once here, instead of passing it
  // separately to each, is the point.
  const links = pickerLinks(linkTz, basePath, props.theme ?? null)

  // The selected slot's own date, from its exact instant, not noon of
  // the host day (mig#15 review) — feeds TimeCard specifically.
  // `dateLabel` below (the picked day, see gridDay) still feeds DateCard,
  // which shows the *picked day*, not a specific time.
  const slotDateLabel: string | null = date.value && slot.value
    ? formatHostDateIn(date.value, slot.value, hostTz, displayTz)
    : null

  // Slot clock in visitor TZ ("11:00, New York, UTC-4" — mig#15). The
  // slot grid is rendered in host TZ (HH:MM strings are host-local by
  // definition), but once the user picks one, we display the labelled
  // visitor clock on the confirm button + TimeCard.
  const slotLabelVisitorTz: string | null = date.value && slot.value
    ? formatClockInTz(date.value, slot.value, hostTz, displayTz)
    : null

  const confirmLabel: string | null = date.value && slot.value
    ? formatConfirmLabelWithClock(
      date.value,
      slot.value,
      hostTz,
      displayTz,
      slotLabelVisitorTz ?? slot.value,
    )
    : null

  // Every slot's instant, host-local `time` + `hostTz` (mig#48 review)
  // — cheap even pre-mount (`zonedDateTime` needs no visitor zone),
  // and the basis for both the display order and the grid header
  // below.
  //
  // Booked times are left out here, before anything is derived from
  // them: the grid shows only times a visitor can pick, and the header
  // and the picked day come from those times alone.
  const slotsWithInstant = date.value
    ? slots.value.filter((s) => s.available).map((s) => ({
      ...s,
      instant: zonedDateTime(date.value!, s.time, hostTz),
    }))
    : []

  // Display order: pre-mount this is `slots.value`'s own order (the
  // route's host-chronological push order, unchanged); post-mount,
  // sorted by instant, same as routes/embed/index.tsx — a slot whose
  // visitor-local date wraps into the previous or next day then
  // renders in true chronological order instead of relying on
  // server-order coincidence. `formatGridHeader` (mig#48 review) takes
  // the FIRST of this array — the first slot actually shown — not an
  // arbitrary anchor like noon of the host day, which can label the
  // header with an offset no visible slot has.
  const orderedSlots = (mounted.value && date.value)
    ? [...slotsWithInstant].sort((a, b) =>
      a.instant.getTime() - b.instant.getTime()
    )
    : slotsWithInstant

  const header = formatGridHeader(
    orderedSlots.map((s) => s.instant),
    displayTz,
  )
  const gridZoneLabel = header?.label ?? null

  // The picked day as the visitor sees it (mig#50, see gridDay): the
  // clicked date when a slot falls on it in the display zone, else the
  // first slot's day. While a fetch is loading, the slots still belong
  // to the previous date, so none are passed and the clicked date is
  // named.
  const day = date.value
    ? gridDay(
      loading.value ? [] : orderedSlots.map((s) => s.instant),
      date.value,
      displayTz,
    )
    : null
  const dateLabel: string | null = day?.long ?? null

  // Re-derive every slot's visitor-TZ HH:MM + own offset for display
  // (mig#15, mig#48). Before mount the route's own `displayHHMM` is
  // used, or TimeSlots falls back to the host-local `time` (the
  // authoritative value the server books against — never swapped).
  // After hydration Preact diffs the text node and updates in place;
  // the surrounding DOM structure stays identical.
  const slotsForDisplay = (mounted.value && date.value)
    ? orderedSlots.map((s) => {
      const visitorDate = isoDateInTz(s.instant, displayTz)
      const display = formatSlotDisplay(s.instant, displayTz, header!.offset)
      return {
        ...s,
        displayHHMM: display.hhmm,
        ariaZoneLabel: display.ariaZoneLabel,
        offsetNote: display.offsetNote,
        dateNote: visitorDate !== day!.date
          ? formatShortDateAt(s.instant, displayTz)
          : undefined,
      }
    }).map(({ instant: _instant, ...s }) => s)
    : slots.value.filter((s) => s.available)

  // ─── Render ──────────────────────────────────────────────────────

  const hasDate = !!date.value
  const hasSlot = !!slot.value

  // Error banner: serverError (from ?err=… redirect) OR fetchError
  // (slots fetch failed). Both shown inline so the user knows the
  // picker is in a degraded state.
  // A message about one form field shows under that field instead
  // (BookingForm), and only while the form it came back to is showing.
  const fieldError = serverError.value && props.errorField
    ? { field: props.errorField, message: serverError.value }
    : null
  const error = fieldError
    ? fetchError.value
    : serverError.value ?? fetchError.value
  // After each pick or clear, focus moves to the heading of the step now
  // showing, so a screen reader announces where the visitor is.
  const stepHeading = useFocusOnChange<HTMLHeadingElement>(stepChanges.value)
  // A failed booking or slot fetch lands focus on its message, so a
  // keyboard or screen reader visitor hears it at once (mig#119). Its
  // effect runs after the heading's, so an error wins.
  const errorBox = useFocusOnError<HTMLDivElement>(error)
  // The message sits at the top of the step the visitor is on: above the
  // times after a slot conflict, above the form after a refused form.
  const errorStep = !date.value ? 1 : !slot.value ? 2 : 3
  // Without JavaScript, a page that opens on step 2 or 3 starts with focus
  // on that step's heading (autofocus), unless a field error puts it on
  // the field. The island leaves the attribute where the server put it;
  // a browser applies autofocus once per page load.
  const openingStep = !props.selectedDate ? 0 : !props.selectedSlot ? 2 : 3
  const autofocusStep = openingStep === 3 && props.errorField && props.error
    ? 0
    : openingStep
  const headingProps = (step: number) => ({
    headingRef: step === errorStep ? stepHeading : undefined,
    autofocus: step === autofocusStep,
  })
  const notice = error && (
    <div ref={errorBox} tabIndex={-1} class="mb-3 outline-hidden">
      <Notice tone="danger" urgent>{error}</Notice>
    </div>
  )

  // Gate the interactive handlers on mounted.value. On the SSR pass
  // (and in any pre-hydration render) mounted is false, so Calendar
  // / TimeSlots / DateCard / TimeCard render their <a href="…">
  // fallbacks — no-JS users can still navigate the picker via the
  // URL. After hydration we re-render with the handlers attached,
  // which swaps <a> → <button>. The DOM swap happens once, on mount,
  // and is invisible to the user (the SSR + hydrated JSX only differ
  // by element type, not by position or content).
  const interactive = mounted.value

  return (
    <div class="space-y-8">
      {/* Step 1 — date */}
      <section aria-labelledby="step-date">
        <StepHeader
          step={1}
          label={hasDate ? "Date" : "Choose a date"}
          {...headingProps(1)}
        />
        <div class="mt-3">
          {errorStep === 1 && notice}
          {hasDate
            ? (
              <DateCard
                date={date.value!}
                dateLabel={dateLabel ?? date.value!}
                onClear={interactive ? clearDate : undefined}
                basePath={links.basePath}
                tz={links.tz}
                theme={links.theme}
              />
            )
            : (
              <PickerCalendar
                monthAnchor={month.value}
                minDate={minDate(props.dates, hostTz)}
                maxDate={maxDate(props.dates, hostTz)}
                slotsByDate={slotsByDate(props.dates)}
                selectedDate={null}
                hostTz={hostTz}
                onSelectDate={interactive ? onSelectDate : undefined}
                onSelectMonth={interactive ? onSelectMonth : undefined}
                tz={links.tz}
                theme={links.theme}
              />
            )}
        </div>
      </section>

      {/* Step 2 — time (only after date picked) */}
      {hasDate && (
        <section aria-labelledby="step-time">
          <StepHeader
            step={2}
            label={hasSlot ? "Time" : "Choose a time"}
            {...headingProps(2)}
          />
          <div class="mt-3">
            {errorStep === 2 && notice}
            {hasSlot
              ? (
                <TimeCard
                  date={date.value!}
                  slot={slot.value!}
                  dateLabel={slotDateLabel ?? dateLabel ?? date.value!}
                  displaySlot={slotLabelVisitorTz ?? undefined}
                  onClear={interactive ? clearSlot : undefined}
                  basePath={links.basePath}
                  tz={links.tz}
                  theme={links.theme}
                />
              )
              : loading.value
              ? <LoadingSpinner label="Loading times…" />
              : slots.value.some((s) => s.available)
              ? (
                <TimeSlots
                  date={date.value!}
                  dateLabel={dateLabel ?? date.value!}
                  slots={slotsForDisplay}
                  selectedSlot={null}
                  onSelectSlot={interactive ? onSelectSlot : undefined}
                  basePath={links.basePath}
                  tz={links.tz}
                  zoneLabel={gridZoneLabel}
                  theme={links.theme}
                />
              )
              // A failed fetch shows only its notice: no times loaded
              // says nothing about the host's day (mig#126).
              : fetchError.value
              ? null
              : (
                <Card>
                  <EmptyState
                    inset
                    title={emptyDayTitle(
                      dayFull.value,
                      props.hostName,
                      dateLabel ?? date.value!,
                    )}
                    action={interactive
                      ? (
                        <Button
                          variant="outline"
                          onClick={clearDate}
                          class="min-h-11 sm:min-h-9"
                        >
                          Choose another date
                        </Button>
                      )
                      : (
                        <Button
                          variant="outline"
                          href={pickerHref(
                            links.basePath,
                            undefined,
                            links.tz,
                            links.theme,
                          )}
                          // Fresh would mark this link to the page's
                          // own path as current (mig#50).
                          aria-current="false"
                          class="min-h-11 sm:min-h-9"
                        >
                          Choose another date
                        </Button>
                      )}
                  />
                </Card>
              )}
          </div>
        </section>
      )}

      {/* Step 3 — booking form (only after date+slot picked) */}
      {hasDate && hasSlot && (
        <section aria-labelledby="step-details">
          <StepHeader step={3} label="Your details" {...headingProps(3)} />
          <div class="mt-3">
            {errorStep === 3 && notice}
            <BookingForm
              date={date.value!}
              slot={slot.value!}
              dateLabel={dateLabel ?? date.value!}
              durationMin={props.durationMin}
              hostName={props.hostName}
              error={null}
              fieldError={fieldError}
              confirmLabel={confirmLabel ?? `Confirm — ${slot.value}`}
              basePath={links.basePath}
              guestTz={links.tz}
              theme={links.theme}
              bookingFields={props.bookingFields}
              restoreDetails={!!props.error}
            />
          </div>
        </section>
      )}
    </div>
  )
}

// ─── Static helpers (local to this file) ─────────────────────────────

function slotsByDate(dates: DateCell[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const d of dates) out[d.date] = d.slots
  return out
}

function minDate(dates: DateCell[], hostTz: string): string {
  let min = ""
  for (const d of dates) if (!min || d.date < min) min = d.date
  // Fallback should never hit (getCandidateDates always returns ≥1
  // entry), but use host-TZ today if it ever does — UTC would be
  // off-by-one near midnight in the host's TZ.
  return min || isoDateInTz(new Date(), hostTz)
}

function maxDate(dates: DateCell[], hostTz: string): string {
  let max = ""
  for (const d of dates) if (!max || d.date > max) max = d.date
  return max || isoDateInTz(new Date(), hostTz)
}

/** The empty day's title: a day with times, all taken, or a day the host
 *  does not work at all (a weekday off, a blocked date, past the horizon). */
function emptyDayTitle(
  hasTimes: boolean,
  hostName: string,
  dayLabel: string,
): string {
  return hasTimes
    ? `No times left on ${dayLabel}`
    : `${hostName} isn't taking meetings on ${dayLabel}`
}

// A step's number and title. The number is neutral: the brand colour is
// kept for the one primary action and the picked day (design-language.md).
// The title takes focus after a step change (`tabIndex` -1), without a
// ring: a heading is not a control.
function StepHeader({ step, label, headingRef, autofocus }: {
  step: number
  label: string
  headingRef?: Ref<HTMLHeadingElement>
  autofocus?: boolean
}) {
  return (
    <div class="flex items-center gap-2">
      <span
        aria-hidden="true"
        class="inline-flex size-6 items-center justify-center rounded-full border border-control text-xs font-medium text-muted tabular-nums"
      >
        {step}
      </span>
      <h2
        ref={headingRef}
        id={`step-${step === 1 ? "date" : step === 2 ? "time" : "details"}`}
        tabIndex={-1}
        autofocus={autofocus || undefined}
        class="scroll-mt-20 text-base font-medium text-foreground outline-hidden"
      >
        {label}
      </h2>
    </div>
  )
}
