/** What a customer still owes on one document, from the payments recorded against it.
 *
 *  The dashboard used to compute this as total minus collected: two stored fields subtracted. That
 *  is not a balance, it is a number that happened to be right once - add a payment row and nothing
 *  moves. The balance comes from the payment rows now, and the document's total comes from its own
 *  lines.
 *
 *  A row with no payments recorded is a legacy document: there is nothing to count, so its stored
 *  collected figure is the only truth it has, and `source` says so rather than pretending the two
 *  are the same kind of fact.
 */
import { outstanding, statusFor, type Payment } from './payments';
import { figuresFromLines } from './invoiceMath';

export interface InvoiceBalance {
  total: number;
  paid: number;
  owed: number;
  source: 'payments' | 'stored';
}

export function invoiceBalance(inv: any, payments: Payment[], vatRate: number): InvoiceBalance {
  const total = figuresFromLines(inv, vatRate).total;
  const rows = (payments ?? []).filter((p) => p.invoiceId === inv?.id);
  if (rows.length) {
    const owed = outstanding(total, payments, inv.id);
    return { total, paid: Math.round((total - owed) * 100) / 100, owed, source: 'payments' };
  }
  const collected = Number(inv?.collected) || 0;
  return { total, paid: collected, owed: Math.max(0, Math.round((total - collected) * 100) / 100), source: 'stored' };
}

/** The state a document is in, from the payments recorded against it.
 *
 *  status is a stored field that the collection path writes. An invoice reading «مدفوعة» with no
 *  payment row behind it is the worst thing on the screen for someone about to sell this, and
 *  lib/payments.ts already had statusFor() to answer the question from the rows. Cancelled and
 *  returned documents keep their stored state: those are decisions, not arithmetic.
 */
export function invoiceStatus(
  inv: any, payments: Payment[], vatRate: number,
): { status: 'paid' | 'partial' | 'unpaid' | 'cancelled' | 'returned'; source: 'payments' | 'stored' } {
  // Cancelled and returned are decisions somebody made, not arithmetic over payments: an
  // invoice that was voided stays voided even if a payment row was later recorded against it,
  // and a return is a document whose kind is the fact. Do not "fix" these two by deriving them
  // from the payments; there is nothing in a payment row that can tell you a sale was cancelled.
  if (inv?.status === 'cancelled') return { status: 'cancelled', source: 'stored' };
  if (inv?.kind === 'return' || inv?.status === 'returned') return { status: 'returned', source: 'stored' };
  const rows = (payments ?? []).filter((p) => p.invoiceId === inv?.id);
  if (!rows.length) return { status: (inv?.status ?? 'unpaid') as 'paid' | 'partial' | 'unpaid', source: 'stored' };
  const total = figuresFromLines(inv, vatRate).total;
  return { status: statusFor(total, payments, inv.id), source: 'payments' };
}
