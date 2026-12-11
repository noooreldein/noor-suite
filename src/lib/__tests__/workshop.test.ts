import { describe, it, expect } from 'vitest';
import { woTotals, woStockOut, woCogs, woInvoiceItems, canDeliver, isClosed, nextStatus } from '../workshop';

const parts = [
  { productId: 'p1', name: 'فلتر', qty: 2, price: 100, cost: 60 },
  { productId: 'p2', name: 'زيت', qty: 1, price: 250, cost: 180 },
];
const labor = [{ desc: 'أجرة فك وتركيب', amount: 150 }];

describe('work orders', () => {
  it('adds parts and labour, then VAT on the whole', () => {
    const t = woTotals(parts, labor, 14);
    expect(t.partsTotal).toBe(450);
    expect(t.laborTotal).toBe(150);
    expect(t.subtotal).toBe(600);
    expect(t.vat).toBe(84);
    expect(t.total).toBe(684);
  });

  it('takes the parts out of stock once, in base units', () => {
    expect(woStockOut(parts)).toEqual([{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 1 }]);
    // two cartons of the same item collapse into one movement of 24 pieces
    const cartons = [
      { productId: 'p1', name: 'فلتر', qty: 1, price: 1200, factor: 12 },
      { productId: 'p1', name: 'فلتر', qty: 1, price: 1200, factor: 12 },
    ];
    expect(woStockOut(cartons)).toEqual([{ productId: 'p1', qty: 24 }]);
  });

  it('costs the parts for the journal', () => {
    expect(woCogs(parts, () => 0)).toBe(300);
    expect(woCogs([{ productId: 'p9', name: 'x', qty: 2, price: 10 }], () => 7)).toBe(14);
  });

  it('turns parts and labour into invoice lines', () => {
    const items = woInvoiceItems(parts, labor);
    expect(items).toHaveLength(3);
    expect(items[2]).toMatchObject({ name: 'أجرة فك وتركيب', qty: 1, price: 150, labor: true });
    expect(items[0]).toMatchObject({ productId: 'p1', qty: 2, price: 100, baseQty: 2 });
  });

  it('delivers once, and only from «جاهز»', () => {
    expect(canDeliver({ status: 'ready' })).toBe(true);
    expect(canDeliver({ status: 'ready', invoiceId: 'inv1' })).toBe(false);
    expect(canDeliver({ status: 'in_progress' })).toBe(false);
    expect(canDeliver(null)).toBe(false);
  });

  it('walks new → شغال → جاهز → مسلَّم and stops', () => {
    expect(nextStatus({ status: 'new' })).toBe('in_progress');
    expect(nextStatus({ status: 'in_progress' })).toBe('ready');
    expect(nextStatus({ status: 'ready' })).toBe('delivered');
    expect(nextStatus({ status: 'delivered' })).toBeNull();
    expect(isClosed({ status: 'delivered' })).toBe(true);
    expect(isClosed({ status: 'cancelled' })).toBe(true);
    expect(isClosed({ status: 'ready' })).toBe(false);
  });
});
