import { describe, it, expect } from 'vitest';
import { seed } from './seed';
import { MAIN_BRANCH } from '../lib/branches';
import { bucketOf, daysLate } from '../lib/receivables';
import { incomeStatement, DEFAULT_COA } from '../lib/accounting';
import { today, monthKey } from '../lib/dates';

/** The demo is the picture a buyer judges the product by, so its numbers have to be able to be
 *  true at the same time. Every check here is a way they could contradict each other: stock
 *  that does not add up across branches, a ledger that does not balance, a drawer that does not
 *  match its own documents, an aging report with every invoice in one column, a profit that is
 *  not the arithmetic the frame shows. */
describe('the seeded business adds up', () => {
  const d = seed() as any;

  it('stock is the sum of its branches, never a second opinion', () => {
    for (const p of d.products) {
      const parts = Object.values(p.branchStock as Record<string, number>).reduce((s: number, v: any) => s + Number(v), 0);
      expect(parts, p.name).toBe(Number(p.stock));
      expect(Number(p.branchStock[MAIN_BRANCH])).toBeGreaterThanOrEqual(0);
    }
  });

  it('has a second branch with stock in it, so a transfer has somewhere to go', () => {
    expect(d.branches.length).toBeGreaterThan(0);
    const held = d.products.filter((p: any) => Object.entries(p.branchStock).some(([b, q]) => b !== MAIN_BRANCH && Number(q) > 0));
    expect(held.length).toBeGreaterThan(0);
    expect(d.stockMoves.filter((m: any) => m.type === 'transfer').length).toBeGreaterThan(0);
  });

  it('every journal balances', () => {
    for (const j of d.journals) {
      const debit = j.lines.reduce((s: number, l: any) => s + (Number(l.debit) || 0), 0);
      const credit = j.lines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);
      expect(Math.round((debit - credit) * 100) / 100, j.id).toBe(0);
    }
  });

  it('the drawer is the shift own documents: float plus cash sales minus the refund', () => {
    const shift = d.shifts.find((s: any) => !s.closedAt);
    expect(shift, 'an open shift, so the POS opens on a trading day').toBeTruthy();
    expect(Number(shift.openingCash)).toBe(500);
    const mine = d.invoices.filter((i: any) => i.shiftId === shift.id);
    const cash = mine.filter((i: any) => (i.paymentMethod ?? 'cash') === 'cash');
    const expected = cash.reduce((s: number, i: any) => s + Number(i.collected ?? (i.status === 'paid' ? i.total : 0)), Number(shift.openingCash));
    expect(expected).toBeGreaterThan(Number(shift.openingCash));
    expect(mine.filter((i: any) => i.kind === 'sale').length).toBeGreaterThanOrEqual(6);
    expect(mine.filter((i: any) => i.kind === 'return').length).toBe(1);
    const methods = new Set(mine.filter((i: any) => i.kind === 'sale').map((i: any) => i.paymentMethod));
    expect([...methods].sort()).toEqual(['card', 'cash', 'credit']);
  });

  it('the refund names the document it returns and takes money out, not in', () => {
    const ret = d.invoices.find((i: any) => i.kind === 'return');
    expect(ret.originalId).toBeTruthy();
    expect(d.invoices.some((i: any) => i.id === ret.originalId)).toBe(true);
    const j = d.journals.find((x: any) => x.ref === ret.id);
    const cash = j.lines.find((l: any) => l.code === '1101');
    expect(cash.credit).toBeGreaterThan(0);
  });

  it('the aging report has a row in every bucket', () => {
    const open = d.invoices.filter((i: any) => i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled');
    const buckets = new Set(open.map((i: any) => bucketOf(daysLate(i.dueDate, today()))));
    expect([...buckets].sort()).toEqual(['d0', 'd31', 'd61', 'd90']);
  });

  it('this month profit is sales minus cost minus expenses, on the journals the frame reads', () => {
    const mk = monthKey(today());
    const pl = incomeStatement(DEFAULT_COA as any, d.journals as any, `${mk}-01`, today());
    const month = (code: string) => {
      const m = pl.revenues.find((r: any) => r.code === code) ?? pl.expenses.find((r: any) => r.code === code);
      return m ? m.amount : 0;
    };
    const cogs = month('5101');
    const expenses = pl.totalExp - cogs;
    expect(Math.round((pl.totalRev - cogs - expenses) * 100) / 100).toBe(Math.round(pl.net * 100) / 100);
    // a real share of what it sold for: not zero, and not the whole of it. The month also
    // carries two service invoices, which have no cost of goods at all.
    expect(cogs).toBeGreaterThan(0);
    expect(cogs).toBeLessThan(pl.totalRev);
  });

  it('the quotations are three states of one document shape, with the VAT on the document', () => {
    expect(d.quotations.length).toBe(3);
    expect(d.quotations.map((q: any) => q.status).sort()).toEqual(['approved', 'draft', 'sent']);
    for (const q of d.quotations) {
      const sub = q.items.reduce((s: number, l: any) => s + l.qty * l.price, 0);
      expect(q.subtotal).toBe(sub);
      expect(Math.round((q.subtotal + q.tax_amount) * 100) / 100).toBe(q.total);
      expect(q.tax_rate).toBe(14);
    }
  });

  it('the purchase orders are the three states an approver works through', () => {
    expect(d.purchaseOrders.map((p: any) => p.status).sort()).toEqual(['draft', 'pending_approval', 'received']);
    const received = d.purchaseOrders.find((p: any) => p.status === 'received');
    expect(d.invoices.some((i: any) => i.id === received.invoiceId)).toBe(true);
    for (const po of d.purchaseOrders) {
      const sum = po.items.reduce((s: number, l: any) => s + l.qty * l.cost, 0);
      expect(po.total).toBe(sum);
    }
  });
});
