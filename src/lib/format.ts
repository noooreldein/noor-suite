/** General display formatting. */

export function num(n: number): string {
  return Number(n || 0).toLocaleString('en-US');
}

/** A percentage, isolated as one left-to-right run.
 *
 * The sign is neutral, so in an RTL line «50%» and «%50» are both produced by the same
 * string depending on what surrounds it — the same figure reading two ways on one screen.
 * The isolate fixes the order wherever it lands.
 */
export function pct(n: number): string {
  return `${LRI}${Math.round(Number(n) || 0)}%${PDI}`;
}

export function initials(name: string): string {
  const clean = name.replace(/^(د\.|Dr\.|Mr\.|Mrs\.)\s*/i, '').trim();
  return clean ? clean.charAt(0) : '?';
}

export function truncate(s: string, len = 40): string {
  return s.length > len ? s.slice(0, len) + '…' : s;
}

export function pluralAr(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** Dates and times, in one format, with Western digits.
 *
 * The app reads Arabic but prints Western numerals everywhere — screens, printed
 * documents, exports. The reason is not style: a manager reconciles these numbers
 * against a bank statement and an accounting system that both print 15,995, and a screen
 * reading ١٥٬٩٩٥ beside that line makes the work harder for no gain. Arabic-Indic digits
 * remain something a user may type; the parser keeps accepting them.
 */
const AR_LATN = 'ar-EG-u-nu-latn';

export function dateTime(value: string | number | Date): string {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(AR_LATN, { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

export function dateOnly(value: string | number | Date): string {
  const d = new Date(value);
  // zero-padded: a column of 6/12/2026 above 23/11/2026 does not align, and an eye
  // scanning a ledger needs the digits to line up
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString(AR_LATN, { day: '2-digit', month: '2-digit', year: 'numeric' })
    : '—';
}

export function monthYear(value: string | number | Date): string {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(AR_LATN, { month: 'long', year: 'numeric' }) : '—';
}

/** Money, in one format: two decimals and thousands separators, always.
 *  num() is for counts and quantities and keeps whatever decimals the value has,
 *  which is why a total of 38,875,299.9 used to sit beside 38,875,299.90 on the
 *  same screen. Anything that is money goes through here. */
const LRI = '\u2066';   // left-to-right isolate
const PDI = '\u2069';
const MINUS = '\u2212';  // a minus, not a hyphen

/** The currency a figure is in, in one place. */
export const CURRENCY = 'ج.م';

/** Money, with the unit as a required argument.
 *
 * There is no bare variant on purpose: every call site has to say what the figure is in.
 * A screen passes CURRENCY, so the unit is part of the value and a figure that leaves the
 * screen — copied, printed, read aloud — keeps its currency. A printed table or a CSV passes
 * null, because its column heading already names the unit once for the whole column.
 */
export function money(n: number, unit: string | null): string {
  const v = Number(n || 0);
  const digits = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // A negative is wrapped in its own left-to-right run, so the sign stays
  // against the left of the digits. Without the isolate, an RTL line puts a
  // neutral sign at whichever end the bidi algorithm likes, and «46,900.00-»
  // reads as a hyphen or not at all. The sign is U+2212 MINUS, not a hyphen.
  const shown = v < -0.005 ? `${LRI}${MINUS}${digits}${PDI}` : digits;
  return unit ? `${shown} ${unit}` : shown;
}
