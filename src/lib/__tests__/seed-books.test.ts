import { describe, expect, it } from 'vitest';
import { seed } from '../../seed/seed';
import { normalize } from '../db';
import { balanceSheet, trialBalance, CASH_CODES, isBalanced } from '../accounting';

/** The demo is the company a visitor judges the product by, so its books have to
 *  be a company that could exist: every entry balanced, no money account below
 *  zero, and a balance sheet whose two sides agree. The seed used to print total
 *  assets of −46,900 — expenses paid out of a cash box that was never funded. */
const books = normalize(seed() as any);

describe('the demo company keeps books that could be true', () => {
  it('every journal entry balances', () => {
    const journals = books.journals as any[];
    expect(journals.length).toBeGreaterThan(0);
    for (const j of journals) expect(isBalanced(j.lines), `entry ${j.id} is not balanced`).toBe(true);
  });

  it('cash and bank are never negative', () => {
    const tb = trialBalance(books.accounts as any[], books.journals as any[]);
    for (const code of CASH_CODES) {
      const row = tb.rows.find(r => r.code === code);
      if (row) expect(row.closing, `account ${code} is negative`).toBeGreaterThanOrEqual(0);
    }
  });

  it('the balance sheet balances and total assets are positive', () => {
    const bs = balanceSheet(books.accounts as any[], books.journals as any[]);
    expect(Math.abs(bs.diff)).toBeLessThan(0.01);
    expect(bs.totalAssets).toBeGreaterThan(0);
  });

  it('the period has revenue, so a profit figure means something', () => {
    const tb = trialBalance(books.accounts as any[], books.journals as any[]);
    const sales = tb.rows.find(r => r.code === '4101');
    expect(sales?.credit ?? 0).toBeGreaterThan(0);
  });

  it('every seeded invoice carries a number from its own series', () => {
    const invoices = books.invoices as any[];
    const nos = invoices.map(i => i.no);
    expect(nos.every(Boolean)).toBe(true);
    expect(new Set(nos).size).toBe(nos.length);
    for (const inv of invoices) {
      expect(inv.no).toMatch(inv.kind === 'sale' ? /^INV-\d{4}-\d{6}$/ : /^PUR-\d{4}-\d{6}$/);
      expect(inv.no).toContain(String(inv.date).slice(0, 4));
    }
  });

  it('closing stock equals the catalogue the demo shows', () => {
    const tb = trialBalance(books.accounts as any[], books.journals as any[]);
    const stock = tb.rows.find(r => r.code === '1103');
    const catalogue = (books.products as any[]).reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.cost) || 0), 0);
    expect(stock?.closing ?? 0).toBeCloseTo(catalogue, 2);
  });
});
