/**
 * Spreadsheet / CSV Formula Injection Guard (QAT-HIGH-027)
 * Neutralizes cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` (even after
 * leading ASCII whitespace/control characters) so Excel / LibreOffice / Google Sheets
 * never evaluates untrusted user-supplied text as a formula.
 */

const FORMULA_PREFIX_RE = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;

export function neutralizeSpreadsheetCell(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.length === 0) return value;
  // Preserve legitimate negative numeric strings like "-125" or "-45.50" only? No:
  // Excel evaluates "-1+cmd|..." as a formula; numeric values should be passed as numbers.
  if (FORMULA_PREFIX_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function sanitizeSpreadsheetRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = neutralizeSpreadsheetCell(v);
    }
    return out as T;
  });
}

export function escapeCsvCell(value: unknown): string {
  const safe = neutralizeSpreadsheetCell(value);
  return `"${String(safe ?? "").replace(/"/g, '""')}"`;
}
