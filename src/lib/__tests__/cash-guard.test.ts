import { describe, it, expect } from 'vitest';
import { cashIssue, DEFAULT_COA, type Journal } from '../accounting';

const accounts = DEFAULT_COA.map(a => ({ ...a }));
const j = (lines: { code: string; debit: number; credit: number }[], date = '2026-01-01'): Journal =>
  ({ date, note: 'test', source: 'manual', lines });

describe('cash guard — cash (1101) and bank (1102) may not go below zero', () => {
  it('blocks an expense larger than the cash balance', () => {
    const journals = [j([{ code: '1101', debit: 100, credit: 0 }, { code: '3101', debit: 0, credit: 100 }])];
    const issue = cashIssue(accounts, journals, [{ code: '5204', debit: 150, credit: 0 }, { code: '1101', debit: 0, credit: 150 }]);
    expect(issue).not.toBeNull();
    expect(issue!.code).toBe('1101');
    expect(issue!.available).toBe(100);
    expect(issue!.needed).toBe(150);
  });

  it('allows an entry that spends the cash down to exactly zero', () => {
    const journals = [j([{ code: '1101', debit: 100, credit: 0 }, { code: '3101', debit: 0, credit: 100 }])];
    expect(cashIssue(accounts, journals, [{ code: '5204', debit: 100, credit: 0 }, { code: '1101', debit: 0, credit: 100 }])).toBeNull();
  });

  it('guards the bank account too', () => {
    const issue = cashIssue(accounts, [], [{ code: '2101', debit: 500, credit: 0 }, { code: '1102', debit: 0, credit: 500 }]);
    expect(issue?.code).toBe('1102');
  });

  it('counts the entry itself, not only past journals', () => {
    const journals = [j([{ code: '1101', debit: 50, credit: 0 }, { code: '3101', debit: 0, credit: 50 }])];
    const lines = [{ code: '1101', debit: 0, credit: 40 }, { code: '5204', debit: 40, credit: 0 },
                   { code: '1101', debit: 0, credit: 20 }, { code: '5204', debit: 20, credit: 0 }];
    expect(cashIssue(accounts, journals, lines)?.needed).toBe(60);
  });

  it('lets money in, and leaves non-cash entries alone', () => {
    expect(cashIssue(accounts, [], [{ code: '1101', debit: 300, credit: 0 }, { code: '3101', debit: 0, credit: 300 }])).toBeNull();
    expect(cashIssue(accounts, [], [{ code: '1201', debit: 900, credit: 0 }, { code: '2101', debit: 0, credit: 900 }])).toBeNull();
  });
});
