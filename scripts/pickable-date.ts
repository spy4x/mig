// The date the browser scripts book: the first fully bookable weekday
// after today, read from the picker's month grid. Near a month end the
// month the grid shows first has none left (mig#153), so the search
// moves to the next month through the grid's own "Next month" control
// (a button with JavaScript, a link without) and looks again.
//
// Shared by scripts/embed-check.ts and scripts/screenshots.ts. Both fix
// the browser's zone to Europe/Berlin, so "today" is Berlin's.

/** The Playwright surface this helper drives; both scripts' types fit it. */
interface Locator {
  click(): Promise<void>
  first(): Locator
  count(): Promise<number>
  nth(index: number): Locator
  getAttribute(name: string): Promise<string | null>
  waitFor(opts?: { state?: string; timeout?: number }): Promise<void>
}

interface Scope {
  locator(selector: string): Locator
}

/** A day cell with every one of the placeholder day's 16 slots free. */
const FULL_DAY = `[data-calendar-date][aria-label$=" — 16 available"]`

/** Today in Berlin as YYYY-MM-DD. */
export function berlinToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" })
    .format(now)
}

/** The month after the one `date` (YYYY-MM-DD) falls in, as YYYY-MM. */
export function nextMonthOf(date: string): string {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, "0")}`
}

/**
 * Reads the shown month's bookable dates and returns the first one
 * after `today`. When there is none, asks for the next month and reads
 * again, at most `months` months in all, then throws.
 */
export async function firstDateAfter(
  today: string,
  readMonth: () => Promise<string[]>,
  nextMonth: () => Promise<void>,
  months = 2,
): Promise<string> {
  for (let shown = 1; shown <= months; shown++) {
    const date = (await readMonth()).find((d) => d > today)
    if (date) return date
    if (shown < months) await nextMonth()
  }
  throw new Error(
    `the calendar shows no fully bookable weekday after ${today} in ${months} months`,
  )
}

/**
 * The first fully bookable weekday after today in the picker on `page`,
 * moving the grid to later months when the shown one has none. `scope`
 * is a selector prefix for the grid's container.
 */
export function pickableDate(
  page: Scope,
  { scope = ``, today = berlinToday() }: { scope?: string; today?: string } =
    {},
): Promise<string> {
  const anyDay = page.locator(`${scope} [data-calendar-date]`)
  return firstDateAfter(
    today,
    async () => {
      await anyDay.first().waitFor()
      const cells = page.locator(`${scope} ${FULL_DAY}`)
      const dates: string[] = []
      for (let i = 0; i < (await cells.count()); i++) {
        const date = await cells.nth(i).getAttribute(`data-calendar-date`)
        if (date) dates.push(date)
      }
      return dates
    },
    async () => {
      const shown = await anyDay.first().getAttribute(`data-calendar-date`)
      if (!shown) throw new Error(`the calendar shows no day`)
      await page.locator(
        `${scope} :is(a, button)[aria-label^="Next month"]`,
      ).click()
      await page.locator(
        `${scope} [data-calendar-date^="${nextMonthOf(shown)}-"]`,
      ).first().waitFor()
    },
  )
}
