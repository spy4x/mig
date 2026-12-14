import { assertEquals } from "@std/assert"
import {
  createBookingRateLimiter,
  RATE_LIMIT_MAX_BUCKETS,
} from "./rate-limit.ts"

// mig#177: without a cap, every new address (or /64) adds a bucket that
// lives until the sweep, so a flood of fresh keys grows memory unbounded.
Deno.test("mig#177: the booking rate limiter holds at most RATE_LIMIT_MAX_BUCKETS buckets", () => {
  const limiter = createBookingRateLimiter(1)
  const now = 1_000_000
  for (let i = 0; i < RATE_LIMIT_MAX_BUCKETS; i++) {
    assertEquals(limiter.check(`key-${i}`, now).allowed, true)
  }
  assertEquals(limiter.size, RATE_LIMIT_MAX_BUCKETS)

  assertEquals(limiter.check("one-too-many", now).allowed, false)
  assertEquals(limiter.size, RATE_LIMIT_MAX_BUCKETS)
})

Deno.test("mig#177: the booking rate limiter allows RATE_LIMIT_PER_5MIN per key per 5 minutes", () => {
  const limiter = createBookingRateLimiter(2)
  const now = 1_000_000
  assertEquals(limiter.check("a", now).allowed, true)
  assertEquals(limiter.check("a", now).allowed, true)
  assertEquals(limiter.check("a", now).allowed, false)
  assertEquals(limiter.check("a", now + 5 * 60 * 1000).allowed, true)
})
