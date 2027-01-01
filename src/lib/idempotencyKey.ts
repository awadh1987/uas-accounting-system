/**
 * Generates a unique client-side idempotency key (`X-Idempotency-Key`) for
 * mutating financial, stock, and settlement requests so rapid double-taps
 * or flaky mobile retries cannot duplicate ledger entries or documents.
 */
export function makeClientIdempotencyKey(prefix: string): string {
  const safePrefix = String(prefix || "mut")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 24);
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${safePrefix}-${crypto.randomUUID()}`;
  }
  return `${safePrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
