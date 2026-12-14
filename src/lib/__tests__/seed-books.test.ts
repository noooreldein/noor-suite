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
      // each document kind has its own series, and a return is a document with its own
      const pattern = inv.kind === 'sale' ? /^INV-\d{4}-\d{6}$/
        : inv.kind === 'return' ? /^RET-\d{4}-\d{6}$/
        : /^PUR-\d{4}-\d{6}$/;
      expect(inv.no).toMatch(pattern);
      expect(inv.no).toContain(String(inv.date).slice(0, 4));
    }
  });

  /* The gate for the VAT split. Before this, every invoice posted its gross total: revenue
     was what the customer paid, output VAT never moved, and the accounting page said so in
     words. A test that only checks revenue is positive would have passed through all of it. */
  it('posts VAT as its own account on both sides, not inside revenue and cost', () => {
    const tb = trialBalance(books.accounts as any[], books.journals as any[]);
    const out = tb.rows.find(r => r.code === '2102');
    const inp = tb.rows.find(r => r.code === '1106');
    const sales = (books.invoices as any[]).filter(i => i.kind === 'sale' && i.status !== 'cancelled');
    const purchases = (books.invoices as any[]).filter(i => i.kind === 'purchase' && i.status !== 'cancelled');
    // a return reverses both sides of the document it returns, so it comes off the same
    // accounts the sale put them on: output VAT down, revenue down, stock back
    const returns = (books.invoices as any[]).filter(i => i.kind === 'return');
    const sum = (rows: any[], k: string) => Math.round(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0) * 100) / 100;
    // output VAT is what the sales documents charged, to the piastre
    expect(Math.round(((out?.credit ?? 0) - (out?.debit ?? 0)) * 100) / 100).toBeCloseTo(sum(sales, 'vat') - sum(returns, 'vat'), 2);
    // input VAT is what the purchase documents charged
    expect(Math.round(((inp?.debit ?? 0) - (inp?.credit ?? 0)) * 100) / 100).toBeCloseTo(sum(purchases, 'vat'), 2);
    // and revenue is the net, not the gross: the two differ by exactly the VAT charged
    const revenue = Math.round(((tb.rows.find(r => r.code === '4101')?.credit ?? 0)
      - (tb.rows.find(r => r.code === '4101')?.debit ?? 0)) * 100) / 100;
    expect(revenue).toBeCloseTo(sum(sales, 'subtotal') - sum(returns, 'subtotal'), 2);
    expect(revenue).toBeLessThan(sum(sales, 'total'));
  });

  it('closing stock equals the catalogue the demo shows', () => {
    const tb = trialBalance(books.accounts as any[], books.journals as any[]);
    const stock = tb.rows.find(r => r.code === '1103');
    const catalogue = (books.products as any[]).reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.cost) || 0), 0);
    expect(stock?.closing ?? 0).toBeCloseTo(catalogue, 2);
  });
});

describe('the demo data has the states a real book has', () => {
  it('carries paid, open, part-paid and cancelled invoices', () => {
    const statuses = new Set((books.invoices as any[]).map(i => i.status));
    for (const s of ['paid', 'unpaid', 'partial', 'cancelled']) expect(statuses.has(s), `no ${s} invoice in the demo`).toBe(true);
  });

  it('has an invoice whose due date has passed and is still open', () => {
    const today = new Date().toISOString().slice(0, 10);
    const overdue = (books.invoices as any[]).filter(i =>
      i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled' && String(i.dueDate ?? '') < today);
    expect(overdue.length).toBeGreaterThan(0);
  });

  it('has more rows than one page of a list, so the list is a real list', () => {
    const sales = (books.invoices as any[]).filter(i => i.kind === 'sale');
    expect(sales.length).toBeGreaterThan(25);
    const partners = (books.partners as any[]);
    expect(partners.length).toBeGreaterThanOrEqual(15);
  });

  it('names no placeholder company or person', () => {
    const text = JSON.stringify(books).toLowerCase();
    for (const tell of ['john doe', 'jane doe', 'acme', 'lorem', 'example.com', 'test test']) {
      expect(text.includes(tell), `the demo contains «${tell}»`).toBe(false);
    }
  });

  it('keeps two items below their reorder point, so the warning list is not empty', () => {
    const low = (books.products as any[]).filter(p => Number(p.stock) <= Number(p.minStock));
    expect(low.length).toBeGreaterThanOrEqual(2);
  });
});
