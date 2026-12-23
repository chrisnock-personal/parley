// One CSV cell for a download the console builds. Values a spreadsheet would
// read as a formula (starting with =, +, -, @, tab or CR) get a leading
// apostrophe so they stay text. Quoting follows RFC 4180. Same rule as the
// backend's services/csvCell.ts; keep the two in step.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
