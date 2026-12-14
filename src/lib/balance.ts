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
import { outstanding, type Payment } from './payments';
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
