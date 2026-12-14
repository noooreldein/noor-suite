/** What a sales row's status cell says, and how loudly.
 *
 *  One function, because two screens ask the same question: the sales list paints the badge
 *  and the home screen counts the invoices that need chasing, and a home screen that counts a
 *  different set from the one the list shows is a number nobody can act on.
 *
 *  Plain until the invoice is due, amber once it is worth chasing, red only when the due date
 *  has passed — otherwise every fresh invoice arrives in the problem colour and the colour
 *  stops meaning anything. */
import { fmtDate } from './dates';

export function paymentState(inv: any, todayIso: string): { label: string; tone: 'gray' | 'amber' | 'red' } {
  if (inv?.status === 'paid') return { label: 'مدفوعة', tone: 'gray' };
  const label = inv?.status === 'partial' ? 'جزئي' : 'غير مدفوعة';
  const due = String(inv?.dueDate ?? '');
  if (!due) return { label, tone: 'gray' };
  if (due < todayIso) return { label: `${label} — فات ميعادها`, tone: 'red' };
  const days = Math.round((Date.parse(due) - Date.parse(todayIso)) / 86400000);
  if (days <= 3) return { label: `${label} — تستحق ${fmtDate(due)}`, tone: 'amber' };
  return { label, tone: 'gray' };
}

/** The invoices that are past their date and still open: the set the home screen counts and
 *  the set the list shows when it is opened on «فاتها ميعادها». */
export function isOverdue(inv: any, todayIso: string): boolean {
  return inv?.kind === 'sale' && inv?.status !== 'paid' && inv?.status !== 'cancelled'
    && !!inv?.dueDate && String(inv.dueDate) < todayIso;
}

/** Money still owed on a document: not settled and not cancelled, which includes a part-paid
 *  one. This is the money question, and it is not the same set as the «غير مدفوعة» chip: the
 *  chip is one state of a row, this is everything that still owes money. They were the same
 *  function once, so the chip said 9 and the card above it said 10 while both used the same
 *  word — one word, one set, so the card says «لسه متحصلش» and the chip keeps «غير مدفوعة». */
export function isStillOwed(inv: any): boolean {
  return inv?.status !== 'paid' && inv?.status !== 'cancelled' && inv?.kind !== 'return';
}

/** The state a row is in, as the chip row names it: exactly unpaid, not part-paid. */
export function isUnpaid(inv: any): boolean {
  return inv?.status === 'unpaid' && inv?.kind !== 'return';
}

/** The states a sales row can be in, in the order the chip row shows them. Every one the data
 *  can produce has a chip, so the chips add up to the list and a person can reach every row
 *  by filtering rather than by scrolling. */
export const SALE_STATES = [
  { key: 'paid', label: 'مدفوعة' },
  { key: 'unpaid', label: 'غير مدفوعة' },
  { key: 'partial', label: 'جزئية' },
  { key: 'cancelled', label: 'ملغاة' },
  { key: 'return', label: 'مرتجعة' },
] as const;
