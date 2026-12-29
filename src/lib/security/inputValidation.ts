/**
 * Shared Safe Input Validation Helpers (QAT-MED-014)
 */

export function parseSafeDate(raw: string | null | undefined): { valid: true; date: Date | null } | { valid: false; error: string } {
  if (!raw || !String(raw).trim()) {
    return { valid: true, date: null };
  }
  const clean = String(raw).trim();
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    return { valid: false, error: `تاريخ غير صالح / Invalid date: ${clean.slice(0, 40)}` };
  }
  return { valid: true, date: parsed };
}

export function clampPageLimit(raw: unknown, defaultLimit = 50, maxLimit = 200): number {
  const n = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n <= 0) return defaultLimit;
  return Math.min(n, maxLimit);
}

export function isValidPositiveAmount(raw: unknown): boolean {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0;
}
