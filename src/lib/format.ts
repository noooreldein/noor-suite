/** General display formatting. */

export function num(n: number): string {
  return Number(n || 0).toLocaleString('en-US');
}

export function pct(n: number): string {
  return `${Math.round(n)}%`;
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
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(AR_LATN, { dateStyle: 'short' }) : '—';
}

export function monthYear(value: string | number | Date): string {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(AR_LATN, { month: 'long', year: 'numeric' }) : '—';
}

/** Money, in one format: two decimals and thousands separators, always.
 *  num() is for counts and quantities and keeps whatever decimals the value has,
 *  which is why a total of 38,875,299.9 used to sit beside 38,875,299.90 on the
 *  same screen. Anything that is money goes through here. */
export function money(n: number): string {
  return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
