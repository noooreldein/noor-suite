import { describe, it, expect } from 'vitest';
import { packOf, factorOf, priceOf, toBaseQty, lineBaseQty, maxSellable, matchBarcode, unitLabel } from '../units';

const carton = { id: 'p1', name: 'باراسيتامول', unit: 'قطعة', price: 2, cost: 1, barcode: '100',
  packUnit: { name: 'كرتونة', factor: 12, price: 20, barcode: '900' } };
const plain = { id: 'p2', name: 'شاش', unit: 'علبة', price: 5, cost: 3 };

describe('units of measure', () => {
  it('leaves a product with no pack exactly as it was', () => {
    expect(packOf(plain)).toBeNull();
    expect(factorOf(plain)).toBe(1);
    expect(factorOf(plain, 'pack')).toBe(1);
    expect(priceOf(plain)).toBe(5);
    expect(unitLabel(plain)).toBe('علبة');
  });

  it('converts a pack to base units', () => {
    expect(packOf(carton)?.factor).toBe(12);
    expect(toBaseQty(5, 12)).toBe(60);   // 5 cartons = 60 pieces
    expect(toBaseQty(1, 12)).toBe(12);
    expect(factorOf(carton, 'pack')).toBe(12);
  });

  it('prices each unit, and never lets an unpriced pack fall back to the piece price', () => {
    expect(priceOf(carton)).toBe(2);
    expect(priceOf(carton, 'pack')).toBe(20);
    expect(priceOf({ ...carton, packUnit: { name: 'كرتونة', factor: 12 } }, 'pack')).toBe(24);
  });

  it('reads old lines with no unit data as base quantities', () => {
    expect(lineBaseQty({ qty: 3 })).toBe(3);
    expect(lineBaseQty({ qty: 3, factor: 1 })).toBe(3);
    expect(lineBaseQty({ qty: 1, factor: 12, baseQty: 12 })).toBe(12);
  });

  it('limits a sale to what the branch can actually give', () => {
    expect(maxSellable(57, 12)).toBe(4);
    expect(maxSellable(11, 12)).toBe(0);
    expect(maxSellable(5, 1)).toBe(5);
  });

  it('scans a carton barcode as a pack and the item barcode as single units', () => {
    expect(matchBarcode([plain, carton], '900')).toEqual({ product: carton, unit: 'pack' });
    expect(matchBarcode([plain, carton], '100')).toEqual({ product: carton, unit: 'base' });
    expect(matchBarcode([plain, carton], 'nope')).toBeNull();
  });

  it('ignores a broken pack instead of dividing by zero', () => {
    expect(packOf({ packUnit: { name: 'كرتونة', factor: 0 } })).toBeNull();
    expect(packOf({ packUnit: { name: '', factor: 12 } })).toBeNull();
    expect(toBaseQty(3, 0)).toBe(3);
  });
});
