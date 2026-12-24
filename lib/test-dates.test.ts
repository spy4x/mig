import { assertEquals } from "@std/assert"
import { futureWeekday, nextWeekday } from "./test-dates.ts"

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

Deno.test("nextWeekday returns the next weekday and skips weekends", () => {
  // Friday 2026-12-25 -> Monday 2026-12-28.
  assertEquals(nextWeekday("2026-12-25", "Asia/Ho_Chi_Minh"), "2026-12-28")
  // Saturday 2026-12-26 -> Monday 2026-12-28.
  assertEquals(nextWeekday("2026-12-26", "Asia/Ho_Chi_Minh"), "2026-12-28")
  // Monday 2026-12-28 -> Tuesday 2026-12-29.
  assertEquals(nextWeekday("2026-12-28", "Asia/Ho_Chi_Minh"), "2026-12-29")
})

Deno.test("nextWeekday after futureWeekday(2) stays strictly later on a Thursday", () => {
  // Thursday 2026-12-24 in Ho Chi Minh: futureWeekday(2) and (3) both land on Monday.
  const thursday = new Date("2026-12-24T05:00:00Z")
  const first = futureWeekday(2, "Asia/Ho_Chi_Minh", thursday)
  const second = nextWeekday(first, "Asia/Ho_Chi_Minh")
  assertEquals(first, "2026-12-28")
  assertEquals(second, "2026-12-29")
})
