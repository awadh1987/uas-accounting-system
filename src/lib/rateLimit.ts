import type { NextRequest } from "next/server";

interface RateBucket {
  timestamps: number[];
}

const RATE_BUCKETS = new Map<string, RateBucket>();

/**
 * Extracts the trusted client IP behind Nginx reverse proxy.
 * Prefers `x-real-ip` (authoritatively overwritten to `$remote_addr` by Nginx),
 * otherwise falls back to the rightmost entry of `x-forwarded-for` (never the
 * attacker-spoofable leftmost entry).
 */
export function extractTrustedClientIp(req?: NextRequest | Request | null): string {
  if (!req) return "unknown";
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  const xff = req.headers.get("x-forwarded-for")?.trim();
  if (xff) {
    const parts = xff
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }
  return "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * In-memory sliding-window rate limiter with bounded bucket pruning.
 */
export function checkSlidingWindowRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now()
): RateLimitResult {
  const safeMax = Math.max(1, Math.floor(maxRequests));
  const safeWindow = Math.max(1000, Math.floor(windowMs));

  const existing = RATE_BUCKETS.get(bucketKey);
  const recent = existing
    ? existing.timestamps.filter((t) => nowMs - t < safeWindow)
    : [];

  if (recent.length >= safeMax) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((safeWindow - (nowMs - oldest)) / 1000));
    RATE_BUCKETS.set(bucketKey, { timestamps: recent });
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  recent.push(nowMs);
  RATE_BUCKETS.set(bucketKey, { timestamps: recent });

  if (RATE_BUCKETS.size > 4000) {
    for (const [k, b] of RATE_BUCKETS.entries()) {
      if (b.timestamps.length === 0 || b.timestamps.every((t) => nowMs - t >= safeWindow)) {
        RATE_BUCKETS.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, safeMax - recent.length),
    retryAfterSec: 0,
  };
}

export function resetRateLimitBucketsForTests(): void {
  RATE_BUCKETS.clear();
}
