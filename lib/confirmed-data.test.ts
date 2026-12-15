// mig#186 — a confirmation link shows the meeting length the booking was
// made with, not whatever SLOT_DURATION_MIN says today.

import { assertEquals } from "@std/assert"
import type { Context } from "fresh"
import { newOpaqueToken } from "@spy4x/platform/tokens"
import { loadConfirmedData } from "./confirmed-data.ts"
import type { Booking, Config } from "./types.ts"
import type { State } from "./utils.ts"

const SECRET = "fake-cancel-secret-only-for-tests-0123456789"

async function load(durationMin: number | undefined, slotDurationMin: number) {
  const { raw, hash } = await newOpaqueToken(SECRET)
  const booking: Booking = {
    id: "0199f2a0-0000-7000-8000-000000000001",
    createdAt: "2026-10-23T10:00:00.000Z",
    date: "2026-10-30",
    time: "10:00",
    hostTz: "Europe/Berlin",
    guestName: "Sam Guest",
    guestEmail: "sam@example.org",
    cancelTokenHash: hash,
    status: "active",
    ...(durationMin === undefined ? {} : { durationMin }),
  }
  const ctx = {
    req: new Request(
      `http://localhost/confirmed?id=${booking.id}&token=${raw}`,
    ),
    state: {
      config: { cancelSecret: SECRET, slotDurationMin } as Config,
      bookings: {
        get: (id: string) => id === booking.id ? booking : undefined,
      },
    },
  } as unknown as Context<State>
  return await loadConfirmedData(ctx)
}

Deno.test("a booking keeps its stored duration after SLOT_DURATION_MIN changes", async () => {
  const data = await load(30, 60)
  assertEquals(data.state, "ok")
  assertEquals(data.booking?.durationMin, 30)
})

Deno.test("a booking stored without a duration shows today's SLOT_DURATION_MIN", async () => {
  const data = await load(undefined, 45)
  assertEquals(data.state, "ok")
  assertEquals(data.booking?.durationMin, 45)
})
