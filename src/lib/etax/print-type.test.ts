/**
 * Nothing on a printed invoice is below the type floor.
 *
 * A size that is legible on a 27-inch screen at arm's length is not legible on an A4
 * printout, and the sizes that slipped under this floor were the ones carrying the tax
 * identifiers and the QR caption — the parts a tax inspector reads first. The test reads
 * the real stylesheet rather than a copy of it, so a style added later is covered.
 */
import { describe, expect, it } from 'vitest';
import { INVOICE_STYLES, PRINT_TYPE_FLOOR_PX } from './print';
import { PRINT_STYLES } from '../../lib/print';

const sizes = [...INVOICE_STYLES.matchAll(/font-size:\s*([\d.]+)px/g)].map(m => Number(m[1]));

describe('the printed invoice type floor', () => {
  it('declares sizes at all, so a passing test means the styles were read', () => {
    expect(sizes.length).toBeGreaterThan(5);
  });

  it('sets nothing below the floor', () => {
    const under = sizes.filter(s => s < PRINT_TYPE_FLOOR_PX);
    expect(under, `sizes under ${PRINT_TYPE_FLOOR_PX}px: ${under.join(', ')}`).toEqual([]);
  });

  it('holds the same floor in the plain print documents, not only the tax invoice', () => {
    const plain = [...PRINT_STYLES.matchAll(/font-size:\s*([\d.]+)px/g)].map(m => Number(m[1]));
    expect(plain.length).toBeGreaterThan(2);
    const under = plain.filter(s => s < PRINT_TYPE_FLOOR_PX);
    expect(under, `plain print sizes under ${PRINT_TYPE_FLOOR_PX}px: ${under.join(', ')}`).toEqual([]);
  });

  it('states the floor in points, so the number means something on paper', () => {
    // CSS assumes 96dpi: 1pt = 1.3333px
    const points = PRINT_TYPE_FLOOR_PX / (96 / 72);
    expect(points).toBeGreaterThanOrEqual(7.8);
    expect(points).toBeLessThan(8.1);
  });
});
