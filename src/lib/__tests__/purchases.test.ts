import { describe, it, expect } from 'vitest';
import { poLimitOf, poNeedsApproval, poStatusFor, PO_APPROVAL_STATUS, receiptStatus, outstandingOf, supplierPrices } from '../purchases';

describe('purchase approval by amount', () => {
  it('treats a missing or zero limit as "no approval step" — every existing company', () => {
    expect(poLimitOf(undefined)).toBe(0);
    expect(poLimitOf({})).toBe(0);
    expect(poLimitOf({ poApprovalLimit: 0 })).toBe(0);
    expect(poLimitOf({ poApprovalLimit: -50 })).toBe(0);
    expect(poLimitOf({ poApprovalLimit: 'abc' })).toBe(0);
    expect(poNeedsApproval(999999, 0)).toBe(false);
  });

  it('passes an order at or below the limit', () => {
    expect(poNeedsApproval(500, 500)).toBe(false);
    expect(poNeedsApproval(499.99, 500)).toBe(false);
    expect(poStatusFor(500, 500)).toBe('ordered');
  });

  it('holds an order above the limit for approval', () => {
    expect(poNeedsApproval(500.01, 500)).toBe(true);
    expect(poStatusFor(1200, 500)).toBe(PO_APPROVAL_STATUS);
  });

  it('re-evaluates a saved order against the current limit, but never reopens a received one', () => {
    expect(poStatusFor(1200, 500, 'ordered')).toBe(PO_APPROVAL_STATUS);
    expect(poStatusFor(100, 500, PO_APPROVAL_STATUS)).toBe('ordered');
    expect(poStatusFor(1200, 500, 'received')).toBe('received');
    expect(poStatusFor(1200, 500, 'cancelled')).toBe('cancelled');
  });
});

describe('an order is received by its lines', () => {
  it('reads ordered while nothing has arrived', () => {
    expect(receiptStatus([{ qty: 10 }])).toBe('ordered');
  });
  it('reads partially received when some of a line arrived', () => {
    expect(receiptStatus([{ qty: 10, receivedQty: 4 }])).toBe('partially_received');
  });
  it('reads received only when every line is complete', () => {
    expect(receiptStatus([{ qty: 10, receivedQty: 10 }, { qty: 5, receivedQty: 5 }])).toBe('received');
    expect(receiptStatus([{ qty: 10, receivedQty: 10 }, { qty: 5, receivedQty: 2 }])).toBe('partially_received');
  });
  it('says what is still outstanding, never a negative', () => {
    expect(outstandingOf({ qty: 10, receivedQty: 4 })).toBe(6);
    expect(outstandingOf({ qty: 10, receivedQty: 10 })).toBe(0);
    expect(outstandingOf({ qty: 10, receivedQty: 12 })).toBe(0);
  });
});

describe('the supplier comparison compares the same unit', () => {
  const partners = [{ id: 's1', name: 'مورد الكرتونة' }, { id: 's2', name: 'مورد القطعة' }];
  const invoices = [
    { kind: 'purchase', partnerId: 's1', date: '2026-12-01', items: [{ productId: 'p1', price: 240, factor: 12 }] },
    { kind: 'purchase', partnerId: 's2', date: '2026-12-02', items: [{ productId: 'p1', price: 25, factor: 1 }] },
  ];

  it('divides a carton price by its factor before comparing', () => {
    const rows = supplierPrices(invoices, partners, 'p1');
    // 240 a carton of 12 is 20 a piece, which beats 25 a piece
    expect(rows[0].supplierId).toBe('s1');
    expect(rows[0].avg).toBeCloseTo(20, 2);
    expect(rows[1].avg).toBeCloseTo(25, 2);
  });

  it('ignores a sale invoice and a line with no price', () => {
    const rows = supplierPrices([
      { kind: 'sale', partnerId: 's1', date: '2026-12-03', items: [{ productId: 'p1', price: 99, factor: 1 }] },
      { kind: 'purchase', partnerId: 's2', date: '2026-12-04', items: [{ productId: 'p1', price: 0, factor: 1 }] },
    ], partners, 'p1');
    expect(rows).toEqual([]);
  });
});
