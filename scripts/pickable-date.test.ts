import { assertEquals, assertRejects } from "@std/assert"
import { berlinToday, firstDateAfter, nextMonthOf } from "./pickable-date.ts"

/** A fake grid: one list of full days per month, advanced by nextMonth. */
function grid(months: string[][]) {
  let shown = 0
  return {
    read: () => Promise.resolve(months[shown]),
    next: () => {
      shown++
      return Promise.resolve()
    },
    shown: () => shown,
  }
}

Deno.test("firstDateAfter picks a later day in the shown month without moving", async () => {
  const g = grid([[`2026-11-25`, `2026-11-26`, `2026-11-27`], [`2026-12-01`]])
  assertEquals(await firstDateAfter(`2026-11-25`, g.read, g.next), `2026-11-26`)
  assertEquals(g.shown(), 0)
})

Deno.test("firstDateAfter moves to the next month on the last weekday of a month", async () => {
  // 2026-11-30 is a Monday: November has no full weekday after it.
  const g = grid([[`2026-11-26`, `2026-11-27`], [`2026-12-01`, `2026-12-02`]])
  assertEquals(await firstDateAfter(`2026-11-30`, g.read, g.next), `2026-12-01`)
  assertEquals(g.shown(), 1)
})

Deno.test("firstDateAfter moves on when the shown month has no full day at all", async () => {
  const g = grid([[], [`2026-12-01`]])
  assertEquals(await firstDateAfter(`2026-11-30`, g.read, g.next), `2026-12-01`)
})

Deno.test("firstDateAfter throws after the allowed months come up empty", async () => {
  const g = grid([[], [], [`2027-01-04`]])
  await assertRejects(
    () => firstDateAfter(`2026-11-30`, g.read, g.next),
    Error,
    `in 2 months`,
  )
  assertEquals(g.shown(), 1)
})

Deno.test("nextMonthOf rolls December over into January", () => {
  assertEquals(nextMonthOf(`2026-11-30`), `2026-12`)
  assertEquals(nextMonthOf(`2026-12-31`), `2027-01`)
  assertEquals(nextMonthOf(`2026-09-01`), `2026-10`)
})

Deno.test("berlinToday is Berlin's date, not UTC's", () => {
  // 23:30 UTC on 30 November is already 1 December in Berlin.
  assertEquals(berlinToday(new Date(`2026-11-30T23:30:00Z`)), `2026-12-01`)
})
