// One CSV cell. Values that a spreadsheet would read as a formula (starting
// with =, +, -, @, tab or CR) get a leading apostrophe, so they stay text.
// Quoting follows RFC 4180: quote when the value holds a comma, quote or line break.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
