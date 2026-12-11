/**
 * Sequential document numbering.
 *
 * ETA ties every document to the taxpayer's internal id, and Egyptian
 * invoicing practice is one unbroken series per branch: a number is never
 * reused and never skipped. The allocator below is pure so it can be tested
 * and so the caller decides where the series state lives.
 */

export interface SerialState {
  /** e.g. MAD-2026-000123 → prefix MAD, year 2026, last 123 */
  prefix: string;
  year: number;
  last: number;
}

export function formatSerial(prefix: string, year: number, n: number, pad = 6): string {
  return `${prefix}-${year}-${String(n).padStart(pad, '0')}`;
}

export function parseSerial(serial: string): SerialState | null {
  const m = /^(.*)-(\d{4})-(\d+)$/.exec(serial);
  if (!m) return null;
  return { prefix: m[1], year: Number(m[2]), last: Number(m[3]) };
}

/**
 * Next number in the series. The counter restarts at 1 with a new year but the
 * year is part of the serial, so the series stays unique and ordered.
 */
export function nextSerial(prefix: string, year: number, state: SerialState | null): SerialState {
  if (!state || state.year !== year) return { prefix, year, last: 1 };
  return { prefix, year, last: state.last + 1 };
}

/** Highest number already used for a year, from the serials that exist. */
export function highestForYear(serials: string[], year: number): SerialState | null {
  let best: SerialState | null = null;
  for (const s of serials) {
    const parsed = parseSerial(s);
    if (!parsed || parsed.year !== year) continue;
    if (!best || parsed.last > best.last) best = parsed;
  }
  return best;
}

/** Allocate the next serial for a document issued at `issuedAt`. */
export function allocate(prefix: string, existing: string[], issuedAt: Date): string {
  const year = issuedAt.getFullYear();
  const state = nextSerial(prefix, year, highestForYear(existing, year));
  return formatSerial(state.prefix, state.year, state.last);
}
