// The booking rate limiter main.ts wires into every request.

import { parseIp } from "@spy4x/net/ip"
import { clientIpBucket } from "@spy4x/platform/rate-limit/client-ip"
import {
  createMemoryRateLimiter,
  type MemoryRateLimiter,
} from "@spy4x/platform/rate-limit/memory"
import { systemNow } from "@spy4x/platform/universal/time"

const WINDOW_MS = 5 * 60 * 1000

/**
 * The most distinct clients one 5-minute window may hold, in each of the two tables (per client,
 * and per IPv6 /48). Each bucket keeps at most `RATE_LIMIT_PER_5MIN` timestamps (ten times that
 * in the /48 table), so at the default of 1 both tables together stay within a few megabytes, and
 * a single host's booking page sees far fewer distinct clients in 5 minutes. When a table is full,
 * a new client is refused until a bucket falls idle; a client already being limited is never
 * evicted.
 */
export const RATE_LIMIT_MAX_BUCKETS = 10_000

/** An IPv6 /48 may book this many times `RATE_LIMIT_PER_5MIN` per 5 minutes. */
export const IPV6_48_LIMIT_FACTOR = 10

/** What a booking limiter's `check` answers; the same shape as `MemoryRateLimiter`'s. */
export type BookingRateLimitResult = ReturnType<MemoryRateLimiter["check"]>

/** The booking limiter `State.rateLimiter` holds: it takes the client's address as it came. */
export interface BookingRateLimiter {
  check(ip: string, now?: number): BookingRateLimitResult
}

/** The /48 an IPv6 address lies in, as `2001:db8:1::/48`; `null` for anything else. */
function ipv6Prefix48(ip: string): string | null {
  const parsed = parseIp(ip)
  if (parsed === null || parsed.version !== 6) return null
  const b = parsed.bytes
  const group = (i: number) => ((b[i] << 8) | b[i + 1]).toString(16)
  return `${group(0)}:${group(2)}:${group(4)}::/48`
}

/**
 * `limit` bookings per 5 minutes per client address (an IPv6 client's whole /64), and
 * `limit * IPV6_48_LIMIT_FACTOR` per IPv6 /48 on top. One /48 holds 65,536 /64s, so without the
 * second limit a single allocation could rotate through /64s, fill the client table and lock new
 * visitors out. The /48 is checked first: a refusal there touches the client table not at all, and
 * a refusal by the client's own limit is refunded to its /48, so one visitor retrying cannot use
 * up the neighbours' budget. IPv4 addresses are never grouped.
 */
export function createBookingRateLimiter(
  limit: number,
): BookingRateLimiter & { readonly size: number } {
  const perClient = createMemoryRateLimiter({
    windowMs: WINDOW_MS,
    limit,
    maxBuckets: RATE_LIMIT_MAX_BUCKETS,
  })
  const per48 = createMemoryRateLimiter({
    windowMs: WINDOW_MS,
    limit: limit * IPV6_48_LIMIT_FACTOR,
    maxBuckets: RATE_LIMIT_MAX_BUCKETS,
  })
  return {
    /** Buckets in the per-client table. */
    get size() {
      return perClient.size
    },
    check(ip, now = systemNow()) {
      const prefix = ipv6Prefix48(ip)
      const wide = prefix === null ? null : per48.check(prefix, now)
      if (wide !== null && !wide.allowed) return wide
      const narrow = perClient.check(clientIpBucket(ip), now)
      if (!narrow.allowed && prefix !== null && wide?.allowed) {
        per48.refund(prefix, wide.at)
      }
      return narrow
    },
  }
}
