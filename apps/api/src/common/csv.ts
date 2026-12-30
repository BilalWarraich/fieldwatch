/**
 * CSV helpers (RFC 4180). Cells that a spreadsheet would treat as a formula are
 * prefixed with a quote, so an observation titled "=HYPERLINK(...)" can't run
 * anything when someone opens the export in Excel or Sheets.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}
