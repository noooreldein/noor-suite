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
