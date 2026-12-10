/** Minimal RFC 4180 CSV helpers (no external dependency). */

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(values: unknown[]): string {
  return values.map(csvEscape).join(',') + '\r\n';
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  if (rows.length === 0) return columns ? csvRow(columns) : '';
  const cols = columns ?? Object.keys(rows[0]);
  return csvRow(cols) + rows.map((r) => csvRow(cols.map((c) => r[c]))).join('');
}
