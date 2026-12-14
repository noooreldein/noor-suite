import { describe, it, expect } from 'vitest';
import { seed, seedIsStale, SEED_VERSION } from './seed';
import { MAIN_BRANCH } from '../lib/branches';
import { bucketOf, daysLate } from '../lib/receivables';
import { incomeStatement, DEFAULT_COA } from '../lib/accounting';
import { today, monthKey } from '../lib/dates';
import { sellerTaxId, taxInvoiceGate } from '../lib/etax/issuer';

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
    // a real share of what it sold for: not zero, and not the whole of it. The two project
    // invoices are delivered by a subcontractor, so they carry a cost too — without one a
    // quarter of the revenue had no cost at all and the month read a 75% gross margin.
    expect(cogs).toBeGreaterThan(pl.totalRev * 0.5);
    expect(cogs).toBeLessThan(pl.totalRev);
    // and the overhead is in the month the frame shows, not the one before it
    expect(pl.totalExp - cogs).toBeGreaterThan(0);
    expect(pl.net).toBeLessThan(pl.totalRev * 0.25);
  });

  it('no expense is posted twice: the legacy ledger is empty and the journals hold them', () => {
    expect(d.ledger.length).toBe(0);
    const mk = monthKey(today());
    const util = d.journals.filter((j: any) => j.lines.some((l: any) => l.code === '5203') && monthKey(String(j.date)) === mk);
    expect(util.length, 'one electricity bill, not two').toBe(1);
    // one rent, one payroll and one electricity bill per month the seed covers — charged in
    // a single month, the other five read a profit no overhead had touched
    const perMonth = (code: string) => new Set(d.journals.filter((j: any) => j.lines.some((l: any) => l.code === code))
      .map((j: any) => String(j.date).slice(0, 7))).size;
    const months = new Set(d.journals.map((j: any) => String(j.date).slice(0, 7))).size;
    for (const code of ['5201', '5202', '5203']) expect(perMonth(code), code).toBe(months);
    const countPerMonth = (code: string) => {
      const m: Record<string, number> = {};
      for (const j of d.journals.filter((j: any) => j.lines.some((l: any) => l.code === code))) {
        const k = String(j.date).slice(0, 7); m[k] = (m[k] ?? 0) + 1;
      }
      return Object.values(m);
    };
    for (const code of ['5201', '5202', '5203']) expect(countPerMonth(code).every(n => n === 1), code).toBe(true);
  });

  it('what a document still owes is its total minus what it collected', () => {
    // every document states its own collection. One that does not reads as owing its whole
    // total forever, which is how the frame came to show 204,000 owed on a month that sold
    // 150,400: every paid invoice was counted as unpaid.
    for (const i of d.invoices) expect(typeof i.collected, `${i.id} states what it collected`).toBe('number');
    const mk = monthKey(today());
    const owed = d.invoices
      .filter((i: any) => i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled')
      .reduce((s: number, i: any) => s + Math.max(0, Number(i.total) - Number(i.collected)), 0);
    const monthGross = d.invoices
      .filter((i: any) => i.kind === 'sale' && i.status !== 'cancelled' && monthKey(String(i.date)) === mk)
      .reduce((s: number, i: any) => s + Number(i.total), 0);
    expect(owed).toBeGreaterThan(0);
    // six months of trading accumulate receivables, so the yardstick is months of sales, not
    // one: what it must never do is exceed what the shop has sold at all
    expect(owed).toBeLessThan(monthGross * 3);
    const allGross = d.invoices
      .filter((i: any) => i.kind === 'sale' && i.status !== 'cancelled')
      .reduce((s: number, i: any) => s + Number(i.total), 0);
    expect(owed).toBeLessThan(allGross);
    // and a part-paid document owes the rest, not the whole
    const partial = d.invoices.find((i: any) => i.status === 'partial');
    expect(partial, 'a part-paid invoice, so the remainder is real').toBeTruthy();
    expect(Number(partial.collected)).toBeGreaterThan(0);
    expect(Number(partial.collected)).toBeLessThan(Number(partial.total));
  });

  it('a shift reports the sales it rang, not the sales plus the refund it gave back', () => {
    const shift = d.shifts.find((s: any) => !s.closedAt);
    const mine = d.invoices.filter((i: any) => i.shiftId === shift.id);
    const ret = mine.find((i: any) => i.kind === 'return');
    const rung = mine.filter((i: any) => i.kind === 'sale').reduce((s: number, i: any) => s + Number(i.total), 0);
    const gross = mine.reduce((s: number, i: any) => s + Number(i.total), 0);
    const net = mine.reduce((s: number, i: any) => s + (i.kind === 'return' ? -Number(i.total) : Number(i.total)), 0);
    expect(net).toBe(Math.round((rung - Number(ret.total)) * 100) / 100);
    expect(net).toBeLessThan(gross);
  });

  it('the month buys stock in the same league as the goods it sold', () => {
    const mk = monthKey(today());
    const pl = incomeStatement(DEFAULT_COA as any, d.journals as any, `${mk}-01`, today());
    const cogs = pl.expenses.find((r: any) => r.code === '5101')?.amount ?? 0;
    const inMonth = (i: any) => monthKey(String(i.date)) === mk;
    const delivery = d.invoices.filter((i: any) => inMonth(i) && i.kind === 'sale')
      .reduce((s: number, i: any) => s + (Number(i.deliveryCost) || 0), 0);
    const goodsCogs = cogs - delivery;
    const purchases = d.invoices.filter((i: any) => inMonth(i) && i.kind === 'purchase')
      .reduce((s: number, i: any) => s + Number(i.subtotal), 0);
    // a month that sold 30,000 of goods and bought 4,104 of stock is a month whose shelves
    // refilled themselves
    expect(purchases).toBeGreaterThan(goodsCogs * 0.5);
    expect(purchases).toBeLessThan(goodsCogs * 2);
  });

  it('the quotations are one document shape in every state, with the VAT on the document', () => {
    expect(d.quotations.length).toBeGreaterThanOrEqual(8);
    const states = new Set(d.quotations.map((q: any) => q.status));
    for (const s of ['draft', 'sent', 'approved', 'rejected']) expect([...states]).toContain(s);
    for (const q of d.quotations) {
      const sub = q.items.reduce((s: number, l: any) => s + l.qty * l.price, 0);
      expect(q.subtotal).toBe(sub);
      expect(Math.round((q.subtotal + q.tax_amount) * 100) / 100).toBe(q.total);
      expect(q.tax_rate).toBe(14);
    }
  });

  // The e-invoice is the thread this product is sold on, and the gate that allows it reads one
  // field. A demo whose company has no registration number cannot print a tax invoice at all,
  // so the seed has to carry one or the demo cannot show the feature it is demonstrating.
  it('the demo company can print a tax invoice', () => {
    expect(sellerTaxId(d.settings)).toMatch(/^\d{9}$/);
    expect(taxInvoiceGate(d.settings)).toEqual({ ok: true, reason: '' });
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

/** The demo's shape changes between builds, and a browser keeps yesterday's workspace. The
 *  question this answers is narrow on purpose: is the stored workspace one the demo wrote, and
 *  can this build read it honestly? A workspace someone built themselves must never match, or a
 *  shop's own numbers get replaced by a demo. */
describe('an older demo workspace is stale, a visitor’s own is not', () => {
  it('the seed stamps the version it was written by', () => {
    const d = seed() as any;
    expect(d.meta.seedVersion).toBe(SEED_VERSION);
    expect(typeof d.meta.seededAt).toBe('string');
  });

  it('a workspace from an older demo is stale, including one with no version at all', () => {
    expect(seedIsStale({ seededAt: '2026-12-12T18:00:00.000Z', seedVersion: SEED_VERSION - 1 })).toBe(true);
    // what Saturday's build wrote: seededAt and no seedVersion, which is exactly the workspace
    // that rendered 0.00 sales next to its own list of invoices
    expect(seedIsStale({ seededAt: '2026-12-12T18:00:00.000Z' })).toBe(true);
  });

  it('a workspace this build wrote is not stale, so a reload keeps what the visitor typed', () => {
    expect(seedIsStale({ seededAt: '2026-12-14T10:00:00.000Z', seedVersion: SEED_VERSION })).toBe(false);
    const typed = seed() as any;
    typed.products.push({ id: 'mine', name: 'صنف ضفته أنا', stock: 1 });
    expect(seedIsStale(typed.meta)).toBe(false);
  });

  it('a workspace someone built themselves is never stale', () => {
    expect(seedIsStale({ version: 2 } as any)).toBe(false);
    expect(seedIsStale(null)).toBe(false);
    expect(seedIsStale(undefined)).toBe(false);
  });
});
