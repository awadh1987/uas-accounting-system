import * as XLSX from "xlsx";

/**
 * QAT-HIGH-032: Browser- and server-safe hardening wrapper around `xlsx@0.18.5`.
 * Mitigates:
 * - GHSA-4r6h-8v6p-xvw6 (Prototype Pollution): strips __proto__/constructor/prototype keys
 *   and copies cells into null-safe plain objects.
 * - GHSA-5pgg-2g8v-p4x9 (ReDoS): enforces max 2 MB buffer size, magic-byte validation,
 *   `cellFormula: false`, `cellHTML: false`, `cellNF: false`, `dense: true`, max 5,000 rows,
 *   max 50 columns, and max 2,000 chars per cell.
 */
const MAX_SPREADSHEET_BYTES = 2 * 1024 * 1024;
const MAX_SHEETS = 10;
const MAX_ROWS = 5000;
const MAX_COLS = 50;
const MAX_CELL_CHARS = 2000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function containsXmlEntityDeclaration(bytes: Uint8Array): boolean {
  const sample = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 4096)))
    .toString("latin1")
    .toUpperCase();
  return sample.includes("<!ENTITY") || sample.includes("<!DOCTYPE");
}

function isAllowedSpreadsheetBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  // ZIP / XLSX (PK\x03\x04)
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return true;
  }
  // OLE2 / XLS (D0 CF 11 E0)
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return true;
  }
  // CSV / TSV plain text check (no null bytes in first 256 bytes)
  const sampleLen = Math.min(bytes.length, 256);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0x00) return false;
  }
  return true;
}

export function sanitizeSpreadsheetRow(raw: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = Object.create(null);
  let colCount = 0;
  for (const key of Object.keys(raw)) {
    if (colCount >= MAX_COLS) break;
    const safeKey = String(key).trim().slice(0, 120);
    if (!safeKey || FORBIDDEN_KEYS.has(safeKey.toLowerCase())) continue;
    const val = raw[key];
    if (typeof val === "string") {
      clean[safeKey] = val.slice(0, MAX_CELL_CHARS);
    } else if (typeof val === "number" || typeof val === "boolean" || val === null) {
      clean[safeKey] = val;
    } else if (val !== undefined) {
      clean[safeKey] = String(val).slice(0, MAX_CELL_CHARS);
    }
    colCount++;
  }
  return clean;
}

export function safeReadSpreadsheetWorkbook(input: Uint8Array | ArrayBuffer): XLSX.WorkBook {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_SPREADSHEET_BYTES) {
    throw new Error("SPREADSHEET_TOO_LARGE: Max allowed file size is 2 MB.");
  }
  if (!isAllowedSpreadsheetBytes(bytes)) {
    throw new Error("SPREADSHEET_INVALID_FORMAT: Unsupported or corrupted spreadsheet file.");
  }
  if (containsXmlEntityDeclaration(bytes)) {
    throw new Error("SPREADSHEET_XXE_REJECTED: XML DTD/ENTITY declarations are not permitted.");
  }
  const wb = XLSX.read(bytes, {
    type: "array",
    cellFormula: false,
    cellHTML: false,
    cellNF: false,
    cellStyles: false,
    dense: true,
    sheetRows: MAX_ROWS + 1,
  });
  if (wb.SheetNames.length > MAX_SHEETS) {
    throw new Error(`SPREADSHEET_TOO_MANY_SHEETS: Max allowed sheets is ${MAX_SHEETS}.`);
  }
  return wb;
}

export function safeParseSpreadsheetRows(
  input: Uint8Array | ArrayBuffer
): Array<Record<string, unknown>> {
  const wb = safeReadSpreadsheetWorkbook(input);
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = wb.Sheets[firstSheetName];
  if (!sheet) return [];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
    raw: true,
  });
  return rawRows.slice(0, MAX_ROWS).map((r) => sanitizeSpreadsheetRow(r));
}
