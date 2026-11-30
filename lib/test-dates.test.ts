import { assertEquals } from "@std/assert"
import { futureWeekday } from "./test-dates.ts"

// Monday 2026-11-30, noon in Berlin: the last weekday of November.
const MONTH_END = new Date(`2026-11-30T11:00:00Z`)

Deno.test("futureWeekday from the last weekday of a month lands in the next month", () => {
  assertEquals(futureWeekday(2, `Europe/Berlin`, MONTH_END), `2026-12-02`)
})

Deno.test("futureWeekday skips a weekend", () => {
  // Thursday 2026-11-26 + 2 days is Saturday, so Monday follows.
  assertEquals(
    futureWeekday(2, `Europe/Berlin`, new Date(`2026-11-26T11:00:00Z`)),
    `2026-11-30`,
  )
})
