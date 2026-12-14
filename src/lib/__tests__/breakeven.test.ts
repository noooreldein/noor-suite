import { describe, it, expect } from 'vitest';
import { monthBreakEven, grossMargin, operatingCosts, salesIn } from '../breakeven';
import { DEFAULT_COA, CODES } from '../accounting';

const j = (date: string, code: string, debit: number, credit: number) =>
  ({ date, note: '', source: 'sale', lines: [{ code, debit, credit }] });

describe('breakeven', () => {
  it('needs the month\'s costs divided by the measured gross margin', () => {
    const journals = [
      // margin window: 1000 of sales at 600 of goods -> 40%
      j('2026-11-20', CODES.SALES, 0, 600),
      j('2026-11-20', CODES.COGS, 360, 0),
      j('2026-11-25', CODES.SALES, 0, 400),
      j('2026-11-25', CODES.COGS, 240, 0),
      // the month's operating costs, which is what has to be covered
      j('2026-12-02', '5202', 300, 0),
      j('2026-12-03', '5201', 100, 0),
      // what the month has sold so far
      j('2026-12-05', CODES.SALES, 0, 250),
      j('2026-12-05', CODES.COGS, 150, 0),
    ];
    const be = monthBreakEven(DEFAULT_COA, journals, '2026-12-01', '2026-12-31', '2026-12-14');
    expect(be.costs).toBe(400);
    expect(be.margin.ratio).toBeCloseTo(0.4, 6);
    expect(be.requiredSales).toBe(1000);
    expect(be.monthSales).toBe(250);
    expect(be.gap).toBe(750);
    expect(be.daysLeft).toBe(18);
    expect(be.perDay).toBeCloseTo(41.67, 2);
    expect(be.covered).toBe(false);
  });

  it('says the month is covered when sales pass the requirement', () => {
    const journals = [
      j('2026-12-02', '5202', 300, 0),
      j('2026-12-05', CODES.SALES, 0, 1200),
      j('2026-12-05', CODES.COGS, 600, 0),
    ];
    const be = monthBreakEven(DEFAULT_COA, journals, '2026-12-01', '2026-12-31', '2026-12-14');
    expect(be.margin.ratio).toBeCloseTo(0.5, 6);
    expect(be.requiredSales).toBe(600);
    expect(be.gap).toBe(-600);
    expect(be.covered).toBe(true);
    expect(be.perDay).toBe(0);
  });

  it('refuses a number when there is no sale to measure a margin from', () => {
    const journals = [j('2026-12-02', '5202', 300, 0)];
    const be = monthBreakEven(DEFAULT_COA, journals, '2026-12-01', '2026-12-31', '2026-12-14');
    expect(be.margin.ratio).toBeNull();
    expect(be.requiredSales).toBeNull();
    expect(be.gap).toBeNull();
    expect(be.covered).toBe(false);
  });

  it('refuses a number when the goods cost more than they sold for', () => {
    const journals = [
      j('2026-12-02', '5202', 300, 0),
      j('2026-12-05', CODES.SALES, 0, 100),
      j('2026-12-05', CODES.COGS, 150, 0),
    ];
    const be = monthBreakEven(DEFAULT_COA, journals, '2026-12-01', '2026-12-31', '2026-12-14');
    expect(be.margin.ratio).toBeCloseTo(-0.5, 6);
    expect(be.requiredSales).toBeNull();
    expect(be.covered).toBe(false);
  });

  it('leaves cost of sales out of the costs to cover, and out of nothing else', () => {
    const journals = [
      j('2026-12-02', CODES.COGS, 500, 0),
      j('2026-12-02', '5202', 300, 0),
    ];
    expect(operatingCosts(DEFAULT_COA, journals, '2026-12-01', '2026-12-31')).toBe(300);
  });

  it('measures the margin over the trailing window, not the calendar month', () => {
    const journals = [
      j('2026-10-01', CODES.SALES, 0, 1000),  // inside the 90 days ending 2026-12-14
      j('2026-10-01', CODES.COGS, 500, 0),
    ];
    const m = grossMargin(DEFAULT_COA, journals, '2026-12-14', 90);
    expect(m.sales).toBe(1000);
    expect(m.ratio).toBeCloseTo(0.5, 6);
    expect(m.from).toBe('2026-09-15');
  });

  it('falls back to the whole ledger when the window holds no sale, and says which', () => {
    const journals = [
      j('2026-01-10', CODES.SALES, 0, 800),
      j('2026-01-10', CODES.COGS, 400, 0),
    ];
    const m = grossMargin(DEFAULT_COA, journals, '2026-12-14', 90);
    expect(m.from).toBe('');
    expect(m.ratio).toBeCloseTo(0.5, 6);
  });

  it('reads net sales as credit minus debit, so a return reduces the month', () => {
    const journals = [
      j('2026-12-05', CODES.SALES, 0, 500),
      j('2026-12-06', CODES.SALES, 200, 0),
    ];
    expect(salesIn(journals, '2026-12-01', '2026-12-31')).toBe(300);
  });
});
