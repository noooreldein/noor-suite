/**
 * Collecting money against an invoice is a document, not a status.
 *
 * What was here before: `update('invoices', id, { status: 'paid' })`. No amount, no
 * date, no method, no receipt and no journal entry, so cash received never reached the
 * ledger, the bank never agreed with the books, and the ageing report was a list of
 * opinions. The list also drew a «جزئي» badge for a state nothing in the product could
 * produce.
 *
 * A payment is now a row with a date, a method, an amount and a reference, and it posts
 * its own entry: the account the money arrived in is debited, the receivable it settles
 * is credited. The invoice's status is derived from its payments rather than set, so it
 * cannot disagree with them.
 */
import type { JLine } from './accounting';
import { CODES } from './accounting';

export type PaymentMethod = 'cash' | 'bank' | 'cheque';

export interface Payment {
  id: string;
  invoiceId: string;
  partnerId?: string;
  /** the day the money arrived, not the day it was typed */
  date: string;
  amount: number;
  method: PaymentMethod;
  /** cheque number, transfer reference, or the drawer it came out of */
  reference?: string;
  /** who took the money — a collection without a name is a collection nobody owns */
  takenBy?: string;
  note?: string;
  createdAt: string;
  /** when the bank statement line was matched to this payment — set once, by hand */
  reconciledAt?: string;
  /** the bank's own reference for that line: the link back to the paper */
  reconciledRef?: string;
}

export interface PaymentInput {
  invoiceId: string;
  partnerId?: string;
  date: string;
  amount: number;
  method: PaymentMethod;
  reference?: string;
  takenBy?: string;
  note?: string;
  id: string;
  createdAt: string;
}

export type InvoiceStatus = 'paid' | 'partial' | 'unpaid';

const CENT = 0.005;

/** What is still owed on an invoice, given everything recorded against it. */
export function outstanding(invoiceTotal: number, payments: Payment[], invoiceId: string): number {
  const paid = payments
    .filter((p) => p.invoiceId === invoiceId)
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  return Math.max(0, Math.round((invoiceTotal - paid) * 100) / 100);
}

/** Derived, never stored independently: an invoice is paid when its payments say so. */
export function statusFor(invoiceTotal: number, payments: Payment[], invoiceId: string): InvoiceStatus {
  const left = outstanding(invoiceTotal, payments, invoiceId);
  if (left <= CENT) return 'paid';
  const paid = payments.some((p) => p.invoiceId === invoiceId && p.amount > CENT);
  return paid ? 'partial' : 'unpaid';
}

/**
 * The entry a collection posts: money in on one side, the receivable it settles on the
 * other. A cheque is money in the bank on the day it is received; whether it clears is
 * the bank's business and the reconciliation's problem, not the invoice's.
 */
export function paymentLines(amount: number, method: PaymentMethod): JLine[] {
  const account = method === 'cash' ? CODES.CASH : CODES.BANK;
  return [
    { code: account, debit: amount, credit: 0 },
    { code: CODES.RECEIVABLE, debit: 0, credit: amount },
  ];
}

export type ApplyResult =
  | { ok: true; payment: Payment; lines: JLine[]; status: InvoiceStatus; outstanding: number }
  | { ok: false; code: 'not_money' | 'over' | 'settled' | 'no_date'; message: string };

/**
 * Apply a collection to an invoice. Every refusal names the figure that caused it,
 * because "invalid amount" tells the person at the desk nothing they can act on.
 */
export function applyPayment(
  input: PaymentInput,
  invoice: { id: string; total: number },
  payments: Payment[],
): ApplyResult {
  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (!(amount > 0)) {
    return { ok: false, code: 'not_money', message: 'المبلغ لازم يكون أكبر من صفر' };
  }
  if (!input.date) {
    return { ok: false, code: 'no_date', message: 'التاريخ مطلوب — يوم استلام المبلغ' };
  }
  const left = outstanding(invoice.total, payments, invoice.id);
  if (left <= CENT) {
    return { ok: false, code: 'settled', message: 'الفاتورة مسددة بالكامل — مفيش مبلغ مستحق' };
  }
  if (amount - left > CENT) {
    return {
      ok: false,
      code: 'over',
      message: `المبلغ أكبر من المستحق: المستحق ${left.toFixed(2)} والمُدخل ${amount.toFixed(2)}`,
    };
  }
  const payment: Payment = {
    id: input.id,
    invoiceId: invoice.id,
    partnerId: input.partnerId,
    date: input.date,
    amount,
    method: input.method,
    reference: input.reference,
    takenBy: input.takenBy,
    note: input.note,
    createdAt: input.createdAt,
  };
  const next = [...payments, payment];
  return {
    ok: true,
    payment,
    lines: paymentLines(amount, input.method),
    status: statusFor(invoice.total, next, invoice.id),
    outstanding: outstanding(invoice.total, next, invoice.id),
  };
}
