// GET /api/slots — the date check and the slot list, for mig#57.

import { assertEquals } from "@std/assert"
import type { Context } from "fresh"
import type { State } from "../../lib/utils.ts"
import type { Config } from "../../lib/types.ts"
import { BookingsStore } from "../../lib/bookings.ts"
import { MemoryRateLimiter } from "@spy4x/platform/rate-limit/memory"
import { parseWeeklyAvailability } from "../../lib/availability.ts"
import { handler } from "./slots.ts"
import { tempDataFile } from "../../lib/test-temp.ts"
import { addDays, isoDateInTz } from "@spy4x/time/tz"

function fakeConfig(): Config {
  return {
    hostName: "Jane Doe",
    hostEmail: "jane@example.com",
    hostTz: "Europe/Berlin",
    meetingUrl: "https://meet.example.com/room",
    publicUrl: "https://mig.example.com",
    weeklyAvailability: parseWeeklyAvailability("SUN 01:00-04:00"),
    slotDurationMin: 30,
    minNoticeHours: 0,
    // 2027-03-28, the date the gap test asks for, lies past a short
    // horizon, and a date past the horizon offers nothing (mig#113).
    bookingHorizonDays: 3650,
    blockedDates: new Set<string>(),
    rateLimitPer5Min: 10,
    theme: "auto",
    smtp: {
      host: "smtp.example.com",
      port: 587,
      user: "jane@example.com",
      pass: "not-a-real-secret",
      from: "Bookings <book@example.com>",
    },
    cancelSecret: "fake-cancel-secret-only-for-tests",
    port: 8080,
    dataPath: "/tmp/mig-slots-test-unused.json",
    hideBranding: false,
    githubUrl: "https://github.com/spy4x/mig",
    version: "test",
  }
}

async function getSlots(
  date: string,
  hostTz = "Europe/Berlin",
): Promise<Response> {
  await using file = await tempDataFile()
  const path = file.path
  const bookings = new BookingsStore({ filePath: path })
  await bookings.init()
  const ctx = {
    req: new Request(`http://localhost/api/slots?date=${date}`),
    state: {
      config: { ...fakeConfig(), hostTz },
      bookings,
      rateLimiter: new MemoryRateLimiter({ windowMs: 300_000, limit: 10 }),
    },
  } as unknown as Context<State>
  return await handler.GET!(ctx) as Response
}

// @spy4x/time/tz's zonedDateTime throws on "2026-02-30" where mig's own
// copy rolled it over into 2 March, so the route refuses it up front.
Deno.test("mig#57: /api/slots answers 400 for a date that is not on the calendar", async () => {
  const res = await getSlots("2026-02-30")

  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: "bad date" })
})

// Berlin's clocks jump from 02:00 to 03:00 on 2027-03-28, a Sunday.
Deno.test("mig#57: /api/slots lists no slot inside the spring-forward gap", async () => {
  const res = await getSlots("2027-03-28")
  const body = await res.json() as { slots: { time: string }[] }

  assertEquals(body.slots.map((s) => s.time), [
    "01:00",
    "01:30",
    "03:00",
    "03:30",
  ])
})

// mig#57: Phoenix ran on UTC-7:28:18 until noon on 1883-11-18, a
// Sunday. Noon resolves, the 01:00-04:00 slots do not, and
// @spy4x/time/tz's zonedDateTime throws for them, so a check of noon
// alone let this date through to a 500. Every date before 1980 is 400.
Deno.test("mig#57: /api/slots answers 400 for a date before 1980", async () => {
  const phoenix = await getSlots("1883-11-18", "America/Phoenix")
  const lastBefore = await getSlots("1979-12-31")
  const first = await getSlots("1980-01-01")

  assertEquals(phoenix.status, 400)
  assertEquals(await phoenix.json(), { error: "bad date" })
  assertEquals(lastBefore.status, 400)
  assertEquals(await lastBefore.json(), { error: "bad date" })
  assertEquals(first.status, 200)
  assertEquals(await first.json(), {
    date: "1980-01-01",
    slots: [],
    full: false,
  })
})

// mig#126: the list carried booked times as `available: false`, so
// anyone could read when the host was busy, which the picker hides.
Deno.test("/api/slots lists only bookable times, and calls a day with none left full", async () => {
  await using file = await tempDataFile()
  const bookings = new BookingsStore({ filePath: file.path })
  await bookings.init()
  const config = {
    ...fakeConfig(),
    weeklyAvailability: parseWeeklyAvailability("MON-SUN 09:00-10:00"),
    bookingHorizonDays: 14,
  }
  const today = isoDateInTz(new Date(), "Europe/Berlin")
  const date = addDays(today, 3, "Europe/Berlin")
  const book = (time: string) =>
    bookings.mutate((draft) => {
      draft.push({
        id: `booked-${time}`,
        createdAt: new Date().toISOString(),
        date,
        time,
        hostTz: "Europe/Berlin",
        guestName: "Someone Else",
        guestEmail: "else@example.com",
        cancelTokenHash: "h",
        status: "active",
      })
    })
  const get = async () =>
    await (await handler.GET!(
      {
        req: new Request(`http://localhost/api/slots?date=${date}`),
        state: {
          config,
          bookings,
          rateLimiter: new MemoryRateLimiter({ windowMs: 300_000, limit: 10 }),
        },
      } as unknown as Context<State>,
    ) as Response).json()

  await book("09:00")
  assertEquals(await get(), {
    date,
    slots: [{ time: "09:30", available: true }],
    full: false,
  })
  await book("09:30")
  assertEquals(await get(), { date, slots: [], full: true })
})

// mig#113: the list ignored the booking horizon, so a date far past it
// still listed bookable slots.
Deno.test("mig#113: /api/slots lists no slot for a date past the booking horizon", async () => {
  await using file = await tempDataFile()
  const bookings = new BookingsStore({ filePath: file.path })
  await bookings.init()
  const config = {
    ...fakeConfig(),
    weeklyAvailability: parseWeeklyAvailability("MON-SUN 09:00-17:00"),
    bookingHorizonDays: 14,
  }
  const slotsFor = async (date: string) => {
    const res = await handler.GET!(
      {
        req: new Request(`http://localhost/api/slots?date=${date}`),
        state: {
          config,
          bookings,
          rateLimiter: new MemoryRateLimiter({ windowMs: 300_000, limit: 10 }),
        },
      } as unknown as Context<State>,
    ) as Response
    return (await res.json() as { slots: unknown[] }).slots.length
  }
  const today = isoDateInTz(new Date(), "Europe/Berlin")

  assertEquals(await slotsFor(addDays(today, 14, "Europe/Berlin")), 16)
  assertEquals(await slotsFor(addDays(today, 15, "Europe/Berlin")), 0)
  assertEquals(await slotsFor("2099-06-01"), 0)
})
