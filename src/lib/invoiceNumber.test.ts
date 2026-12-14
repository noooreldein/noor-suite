import { describe, it, expect } from 'vitest';
import { nextInvoiceNo, backfillNumbers, prefixFor, seriesKey } from './invoiceNumber';

describe('the shape of a number', () => {
  it('is the same shape the database assigns: prefix, year, six digits', () => {
    expect(nextInvoiceNo([], 'sale', 2026)).toBe('INV-2026-000001');
    expect(nextInvoiceNo([], 'purchase', 2026)).toBe('PUR-2026-000001');
    expect(nextInvoiceNo([], 'return', 2026)).toBe('RET-2026-000001');
  });

  it('keeps a series per kind and per year', () => {
    const invoices = [{ no: 'INV-2026-000007' }];
    expect(nextInvoiceNo(invoices, 'sale', 2026)).toBe('INV-2026-000008');
    expect(nextInvoiceNo(invoices, 'sale', 2027)).toBe('INV-2027-000001');
    expect(nextInvoiceNo(invoices, 'purchase', 2026)).toBe('PUR-2026-000001');
  });

  it('never reuses a number, even when the highest one was deleted from the list', () => {
    // a gap in the middle does not matter; only the highest held number does
    expect(nextInvoiceNo([{ no: 'INV-2026-000001' }, { no: 'INV-2026-000009' }], 'sale', 2026)).toBe('INV-2026-000010');
  });

  it('ignores numbers from another series', () => {
    expect(nextInvoiceNo([{ no: 'PUR-2026-000050' }], 'sale', 2026)).toBe('INV-2026-000001');
  });
});

describe('assigning numbers to rows that never had one', () => {
  it('numbers them in order and keeps the kind and year of each', () => {
    const { changed, invoices } = backfillNumbers<{ id: string; kind: string; date: string; no?: string }>([
      { id: 'a', kind: 'sale', date: '2026-11-25' },
      { id: 'b', kind: 'sale', date: '2026-12-01' },
      { id: 'c', kind: 'purchase', date: '2026-12-02' },
    ]);
    expect(changed).toBe(true);
    expect(invoices.map((i) => i.no)).toEqual(['INV-2026-000001', 'INV-2026-000002', 'PUR-2026-000001']);
  });

  it('does not touch a row that already has a number', () => {
    const { changed, invoices } = backfillNumbers<{ id: string; kind: string; date: string; no?: string }>([{ id: 'a', kind: 'sale', date: '2026-01-01', no: 'INV-2026-000042' }]);
    expect(changed).toBe(false);
    expect(invoices[0].no).toBe('INV-2026-000042');
  });

  it('starts above the highest number already held', () => {
    const { invoices } = backfillNumbers([
      { id: 'a', kind: 'sale', date: '2026-01-01', no: 'INV-2026-000042' },
      { id: 'b', kind: 'sale', date: '2026-02-01' },
    ]);
    expect(invoices[1].no).toBe('INV-2026-000043');
  });

  it('cannot produce a duplicate inside one pass', () => {
    const { invoices } = backfillNumbers<{ id: string; kind: string; date: string; no?: string }>([
      { id: 'a', kind: 'sale', date: '2026-01-01' },
      { id: 'b', kind: 'sale', date: '2026-01-02' },
      { id: 'c', kind: 'sale', date: '2026-01-03' },
    ]);
    const numbers = invoices.map((i) => i.no);
    expect(new Set(numbers).size).toBe(3);
  });
});

describe('naming', () => {
  it('uses the same prefixes as the database function', () => {
    expect(prefixFor('sale')).toBe('INV-');
    expect(prefixFor('purchase')).toBe('PUR-');
    expect(prefixFor('return')).toBe('RET-');
    expect(prefixFor('anything-else')).toBe('DOC-');
    expect(seriesKey('sale', 2026)).toBe('INV-2026-');
  });
});
