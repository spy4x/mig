// Dates for tests that need a slot mig still offers. A literal date
// lands in the past one day and its slots stop rendering as bookable,
// so these are computed from whenever the suite runs. Test-only: no
// production module imports this file.

import { addDays, dayOfWeek, isoDateInTz } from "@spy4x/time/tz"

/** The strictly next weekday after `isoDate` in `tz`, skipping
 *  Saturday and Sunday. */
export function nextWeekday(isoDate: string, tz: string): string {
  let d = addDays(isoDate, 1, tz)
  while (dayOfWeek(d, tz) === "SAT" || dayOfWeek(d, tz) === "SUN") {
    d = addDays(d, 1, tz)
  }
  return d
}

/** A weekday at least `daysAhead` days out in `tz`, so it clears the
 *  minimum notice and lands inside MON-FRI availability whichever day
 *  the suite runs on. `now` fixes "today" for a test of this helper. Near
 *  a month end the result falls in the next month, so a page that shows
 *  it must open that month (mig#155). */
export function futureWeekday(
  daysAhead: number,
  tz: string,
  now: Date = new Date(),
): string {
  let d = addDays(isoDateInTz(now, tz), daysAhead, tz)
  while (dayOfWeek(d, tz) === "SAT" || dayOfWeek(d, tz) === "SUN") {
    d = addDays(d, 1, tz)
  }
  return d
}
