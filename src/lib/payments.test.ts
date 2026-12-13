import { describe, it, expect } from 'vitest';
import { applyPayment, outstanding, statusFor, paymentLines, type Payment } from './payments';
import { CODES } from './accounting';

const at = (amount: number, id = 'p1', invoiceId = 'inv1'): Payment => ({
  id, invoiceId, date: '2026-12-13', amount, method: 'cash', createdAt: '2026-12-13T10:00:00Z',
});
const input = (amount: number, over: Partial<Parameters<typeof applyPayment>[0]> = {}) => ({
  id: 'p_new', invoiceId: 'inv1', date: '2026-12-13', amount, method: 'cash' as const,
  createdAt: '2026-12-13T10:00:00Z', ...over,
});

describe('what an invoice still owes', () => {
  it('is the total before anything is collected', () => {
    expect(outstanding(1000, [], 'inv1')).toBe(1000);
    expect(statusFor(1000, [], 'inv1')).toBe('unpaid');
  });

  it('counts only the payments against this invoice', () => {
    const payments = [at(300), at(500, 'p2', 'other-invoice')];
    expect(outstanding(1000, payments, 'inv1')).toBe(700);
  });

  it('is zero when the payments cover the total', () => {
    expect(outstanding(1000, [at(400), at(600, 'p2')], 'inv1')).toBe(0);
    expect(statusFor(1000, [at(400), at(600, 'p2')], 'inv1')).toBe('paid');
  });

  it('never goes negative when an invoice is over-collected by rounding', () => {
    expect(outstanding(1000, [at(1000.004)], 'inv1')).toBe(0);
  });
});

describe('a payment posts an entry', () => {
  it('debits the drawer for cash and credits the receivable', () => {
    const lines = paymentLines(250, 'cash');
    expect(lines).toEqual([
      { code: CODES.CASH, debit: 250, credit: 0 },
      { code: CODES.RECEIVABLE, debit: 0, credit: 250 },
    ]);
  });

  it('debits the bank for a cheque or a transfer, because that is where it landed', () => {
    expect(paymentLines(250, 'cheque')[0].code).toBe(CODES.BANK);
    expect(paymentLines(250, 'bank')[0].code).toBe(CODES.BANK);
  });

  it('balances, which is the one thing an entry has to do', () => {
    for (const method of ['cash', 'bank', 'cheque'] as const) {
      const lines = paymentLines(99.99, method);
      const debit = lines.reduce((s, l) => s + l.debit, 0);
      const credit = lines.reduce((s, l) => s + l.credit, 0);
      expect(Math.abs(debit - credit)).toBeLessThan(0.005);
    }
  });
});

describe('collecting part of an invoice', () => {
  it('records a partial payment and says so, which is the state the list could not reach', () => {
    const res = applyPayment(input(400), { id: 'inv1', total: 1000 }, []);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.payment.amount).toBe(400);
    expect(res.status).toBe('partial');
    expect(res.outstanding).toBe(600);
    expect(res.lines[0].debit).toBe(400);
  });

  it('settles the invoice when the rest arrives', () => {
    const first = applyPayment(input(400), { id: 'inv1', total: 1000 }, []);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = applyPayment(input(600, { id: 'p2' }), { id: 'inv1', total: 1000 }, [first.payment]);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.status).toBe('paid');
    expect(second.outstanding).toBe(0);
  });
});

describe('what a collection refuses', () => {
  it('refuses nothing as a payment', () => {
    const res = applyPayment(input(0), { id: 'inv1', total: 1000 }, []);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('not_money');
    expect(res.message).toContain('أكبر من صفر');
  });

  it('refuses a negative amount', () => {
    const res = applyPayment(input(-50), { id: 'inv1', total: 1000 }, []);
    expect(res.ok).toBe(false);
  });

  it('refuses more than is owed, and names both figures', () => {
    const res = applyPayment(input(1200), { id: 'inv1', total: 1000 }, [at(200)]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('over');
    expect(res.message).toContain('800.00');
    expect(res.message).toContain('1200.00');
  });

  it('refuses a second collection on a settled invoice', () => {
    const res = applyPayment(input(100), { id: 'inv1', total: 1000 }, [at(1000)]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('settled');
  });

  it('refuses a payment with no date, because the ledger needs the day it happened', () => {
    const res = applyPayment(input(100, { date: '' }), { id: 'inv1', total: 1000 }, []);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('no_date');
  });

  it('accepts the exact amount still owed, down to the cent', () => {
    const res = applyPayment(input(800.01), { id: 'inv1', total: 1000 }, [at(199.99)]);
    expect(res.ok).toBe(true);
  });
});
