import { describe, expect, it } from 'vitest';
import { vatOf, fromNet, fromGross, saleVatLines, purchaseVatLines, purchaseReturnVatLines, vatDue, vatPositionSentence } from './vat';
import { CODES, isBalanced } from './accounting';

describe('the three figures of a document', () => {
  it('adds 14% to a net price and rounds to the piastre', () => {
    expect(fromNet(1000, 14)).toEqual({ net: 1000, vat: 140, total: 1140 });
    expect(fromNet(3810, 14)).toEqual({ net: 3810, vat: 533.4, total: 4343.4 });
  });

  it('takes VAT out of a price that already includes it', () => {
    expect(fromGross(1140, 14)).toEqual({ net: 1000, vat: 140, total: 1140 });
    const split = fromGross(4343.4, 14);
    expect(split.net + split.vat).toBeCloseTo(4343.4, 2);
  });

  it('treats a zero rate as no VAT rather than as a missing figure', () => {
    expect(vatOf(1000, 0)).toBe(0);
    expect(fromNet(1000, 0)).toEqual({ net: 1000, vat: 0, total: 1000 });
    expect(fromGross(1000, 0)).toEqual({ net: 1000, vat: 0, total: 1000 });
  });
});

describe('a sale posts revenue at net and VAT to the authority', () => {
  const lines = saleVatLines({ net: 1000, vat: 140, collected: 1140, method: 'cash', cogs: 700 });

  it('balances', () => expect(isBalanced(lines)).toBe(true));

  it('never credits revenue with the VAT', () => {
    const sales = lines.filter(l => l.code === CODES.SALES);
    expect(sales.reduce((s, l) => s + l.credit, 0)).toBe(1000);
  });

  it('carries the VAT on its own line', () => {
    const vat = lines.find(l => l.code === CODES.OUTPUT_VAT);
    expect(vat?.credit).toBe(140);
  });

  it('leaves the unpaid part on receivables', () => {
    const partial = saleVatLines({ net: 1000, vat: 140, collected: 500, method: 'cash', cogs: 0 });
    expect(partial.find(l => l.code === CODES.RECEIVABLE)?.debit).toBe(640);
    expect(isBalanced(partial)).toBe(true);
  });
});

describe('a purchase posts inventory at net and VAT as something to claim', () => {
  const lines = purchaseVatLines({ net: 1000, vat: 140, paid: 0 });

  it('balances', () => expect(isBalanced(lines)).toBe(true));

  it('debits inventory with the net only', () => {
    expect(lines.find(l => l.code === CODES.INVENTORY)?.debit).toBe(1000);
  });

  it('puts the VAT in the input account, not into the cost of the goods', () => {
    expect(lines.find(l => l.code === CODES.INPUT_VAT)?.debit).toBe(140);
  });
});

describe('what is owed to the authority', () => {
  it('is output VAT less input VAT', () => {
    const mv = new Map([
      [CODES.OUTPUT_VAT, { debit: 0, credit: 1400 }],
      [CODES.INPUT_VAT, { debit: 560, credit: 0 }],
    ]);
    expect(vatDue(mv)).toEqual({ output: 1400, input: 560, due: 840 });
  });

  it('reports a negative as a credit to carry, not as a refund', () => {
    const mv = new Map([
      [CODES.OUTPUT_VAT, { debit: 0, credit: 100 }],
      [CODES.INPUT_VAT, { debit: 250, credit: 0 }],
    ]);
    expect(vatDue(mv).due).toBe(-150);
  });
});

describe('the wording of the position', () => {
  it('says what is due when there is something due', () => {
    expect(vatPositionSentence({ output: 1400, input: 560, due: 840 })).toEqual({ text: 'مستحق للمصلحة 840.00 ج.م', tone: 'due' });
  });

  it('calls a negative a credit carried forward, and never a refund', () => {
    const s = vatPositionSentence({ output: 100, input: 250, due: -150 });
    expect(s.tone).toBe('carry');
    expect(s.text).toContain('رصيد دائن مرحّل');
    expect(s.text).not.toContain('مسترد');
    expect(s.text).not.toContain('استرداد');
  });
});

describe('a purchase return gives back the goods, the VAT and the debt', () => {
  const lines = purchaseReturnVatLines({ net: 1000, vat: 140, cashRefunded: false });

  it('balances', () => expect(isBalanced(lines)).toBe(true));

  it('takes the net out of inventory and the VAT back off what we claimed', () => {
    expect(lines.find(l => l.code === CODES.INVENTORY)?.credit).toBe(1000);
    expect(lines.find(l => l.code === CODES.INPUT_VAT)?.credit).toBe(140);
  });

  it('reduces what we owe the supplier by the gross', () => {
    expect(lines.find(l => l.code === CODES.PAYABLE)?.debit).toBe(1140);
  });

  it('pays cash instead of reducing the payable when the supplier refunds', () => {
    const refunded = purchaseReturnVatLines({ net: 1000, vat: 140, cashRefunded: true });
    expect(refunded.find(l => l.code === CODES.CASH)?.debit).toBe(1140);
    expect(refunded.find(l => l.code === CODES.PAYABLE)).toBeUndefined();
  });
});
