import { assertEquals } from "@std/assert"
import {
  createBookingRateLimiter,
  IPV6_48_LIMIT_FACTOR,
  RATE_LIMIT_MAX_BUCKETS,
} from "./rate-limit.ts"

const FIVE_MINUTES = 5 * 60 * 1000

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

// mig#185: the window is 5 minutes, not less. A shorter window would let a
// client book again before the documented 5 minutes are up.
Deno.test("mig#177: the booking rate limiter allows RATE_LIMIT_PER_5MIN per key per 5 minutes", () => {
  const limiter = createBookingRateLimiter(2)
  const now = 1_000_000
  assertEquals(limiter.check("a", now).allowed, true)
  assertEquals(limiter.check("a", now).allowed, true)
  assertEquals(limiter.check("a", now).allowed, false)
  assertEquals(limiter.check("a", now + FIVE_MINUTES - 1).allowed, false)
  assertEquals(limiter.check("a", now + FIVE_MINUTES).allowed, true)
})

// mig#185: one IPv6 /48 holds 65,536 /64s. Rotating through them must hit
// the /48 limit long before the /64 table fills, and a refusal by the /48
// limit must not add a /64 bucket.
Deno.test("mig#185: rotating /64s inside one /48 hits the /48 limit and stops growing the table", () => {
  const limiter = createBookingRateLimiter(1)
  const now = 1_000_000
  const addr = (i: number) => `2001:db8:1:${i.toString(16)}::1`
  const wideLimit = IPV6_48_LIMIT_FACTOR * 1
  for (let i = 0; i < wideLimit; i++) {
    assertEquals(limiter.check(addr(i), now).allowed, true, `/64 number ${i}`)
  }
  const sizeAtLimit = limiter.size
  assertEquals(sizeAtLimit, wideLimit)
  for (let i = wideLimit; i < wideLimit + 1_000; i++) {
    assertEquals(limiter.check(addr(i), now).allowed, false, `/64 number ${i}`)
  }
  assertEquals(limiter.size, sizeAtLimit)

  // Another /48 is a different client.
  assertEquals(limiter.check("2001:db8:2::1", now).allowed, true)
  // The /48 frees up after the window.
  assertEquals(limiter.check(addr(wideLimit), now + FIVE_MINUTES).allowed, true)
})

// mig#185: a /64 that keeps retrying after its own limit must not use up the
// budget of its whole /48, or one visitor would lock out the neighbours.
Deno.test("mig#185: a /64 refused by its own limit does not spend its /48's budget", () => {
  const limiter = createBookingRateLimiter(1)
  const now = 1_000_000
  assertEquals(limiter.check("2001:db8:1:1::1", now).allowed, true)
  for (let i = 0; i < IPV6_48_LIMIT_FACTOR * 3; i++) {
    assertEquals(limiter.check("2001:db8:1:1::2", now).allowed, false)
  }
  for (let i = 2; i <= IPV6_48_LIMIT_FACTOR; i++) {
    assertEquals(
      limiter.check(`2001:db8:1:${i}::1`, now).allowed,
      true,
      `/64 number ${i}`,
    )
  }
})

// mig#185: IPv4 has no /48. Many IPv4 addresses that would share a /48 if
// grouped like IPv6 each keep their own limit.
Deno.test("mig#185: IPv4 addresses are never grouped by a coarser prefix", () => {
  const limiter = createBookingRateLimiter(1)
  const now = 1_000_000
  for (let i = 0; i < IPV6_48_LIMIT_FACTOR * 5; i++) {
    assertEquals(
      limiter.check(`198.51.100.${i}`, now).allowed,
      true,
      `198.51.100.${i}`,
    )
  }
})

// The /64 table is keyed on the whole /64, so two addresses in one /64 share
// one limit.
Deno.test("mig#177: two addresses in one IPv6 /64 share one limit", () => {
  const limiter = createBookingRateLimiter(1)
  const now = 1_000_000
  assertEquals(limiter.check("2001:db8:1:1::1", now).allowed, true)
  assertEquals(limiter.check("2001:db8:1:1::2", now).allowed, false)
})
