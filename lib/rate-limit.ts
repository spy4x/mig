// The booking rate limiter main.ts wires into every request.

import {
  createMemoryRateLimiter,
  type MemoryRateLimiter,
} from "@spy4x/platform/rate-limit/memory"

/**
 * The most distinct clients one 5-minute window may hold. Each bucket keeps at most
 * `RATE_LIMIT_PER_5MIN` timestamps, so 10,000 of them stay within a few megabytes, and a
 * single host's booking page sees far fewer distinct clients in 5 minutes. When full, a new
 * client is refused until a bucket falls idle; a client already being limited is never evicted.
 */
export const RATE_LIMIT_MAX_BUCKETS = 10_000

/** One bucket per client address (an IPv6 client's whole /64), `limit` bookings per 5 minutes. */
export function createBookingRateLimiter(limit: number): MemoryRateLimiter {
  return createMemoryRateLimiter({
    windowMs: 5 * 60 * 1000,
    limit,
    maxBuckets: RATE_LIMIT_MAX_BUCKETS,
  })
}
