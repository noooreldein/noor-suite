import { describe, it, expect } from 'vitest';
import { matchLine, matchStatement, parseStatementCsv, type MatchablePayment } from './reconcile';

const pay = (over: Partial<MatchablePayment> = {}): MatchablePayment => ({
  id: 'p1', date: '2026-12-10', amount: 1000, reference: 'TRF-1', partnerName: 'مؤسسة الدلتا', ...over,
});
const line = (over = {}) => ({ id: 'l1', date: '2026-12-10', amount: 1000, description: '', ...over });

describe('rule 1 — the reference the customer quoted', () => {
  it('matches on an exact reference, case and spacing ignored', () => {
    const out = matchLine(line({ reference: ' trf-1 ' }), [pay()]);
    expect(out).toEqual({ kind: 'matched', paymentId: 'p1', rule: 'reference' });
  });

  it('refuses to pick when two payments carry the same reference', () => {
    const out = matchLine(line({ reference: 'TRF-1' }), [pay(), pay({ id: 'p2' })]);
    expect(out.kind).toBe('unmatched');
    if (out.kind !== 'unmatched') return;
    expect(out.why).toContain('2');
  });
});

describe('rule 2 — amount inside a short window', () => {
  it('matches when exactly one payment has the amount within three days', () => {
    const out = matchLine(line({ date: '2026-12-12' }), [pay()]);
    expect(out).toEqual({ kind: 'matched', paymentId: 'p1', rule: 'amount+date' });
  });

  it('does not match outside the window', () => {
    const out = matchLine(line({ date: '2026-12-20' }), [pay()]);
    expect(out.kind).toBe('unmatched');
  });

  it('refuses to guess between two payments of the same amount', () => {
    const out = matchLine(line(), [pay(), pay({ id: 'p2', date: '2026-12-11', reference: 'X' })]);
    expect(out.kind).toBe('unmatched');
    if (out.kind !== 'unmatched') return;
    expect(out.why).toContain('2');
  });
});

describe('rule 3 — a name in the description is a suggestion, never a match', () => {
  it('suggests when the amount and the partner both fit but the date does not', () => {
    const out = matchLine(line({ date: '2026-11-01', description: 'حوالة من مؤسسة الدلتا' }), [pay()]);
    expect(out.kind).toBe('suggested');
    if (out.kind !== 'suggested') return;
    expect(out.paymentId).toBe('p1');
    expect(out.rule).toBe('amount+partner');
  });

  it('suggests nothing when two payments of that partner fit', () => {
    const out = matchLine(line({ date: '2026-11-01', description: 'مؤسسة الدلتا' }), [pay(), pay({ id: 'p2', reference: 'TRF-2' })]);
    expect(out.kind).toBe('unmatched');
  });
});

describe('rule 4 — unmatched is an answer', () => {
  it('says so when nothing fits', () => {
    const out = matchLine(line({ amount: 777 }), [pay()]);
    expect(out.kind).toBe('unmatched');
    if (out.kind !== 'unmatched') return;
    expect(out.why).toContain('غير مطابق');
  });
});

describe('a whole statement', () => {
  it('uses each payment once', () => {
    const payments = [pay()];
    const report = matchStatement([line({ id: 'a' }), line({ id: 'b' })], payments);
    expect(report.matched).toBe(1);
    expect(report.unmatched).toBe(1);
  });

  it('counts what it did and what it did not', () => {
    const payments = [pay(), pay({ id: 'p2', amount: 500, reference: 'TRF-2', date: '2026-12-01' })];
    const report = matchStatement(
      [line({ id: 'a' }), line({ id: 'b', amount: 500, date: '2026-11-01', description: 'مؤسسة الدلتا' }), line({ id: 'c', amount: 99 })],
      payments,
    );
    expect(report.matched).toBe(1);
    expect(report.suggested).toBe(1);
    expect(report.unmatched).toBe(1);
  });
});

describe('reading a bank CSV', () => {
  it('reads the columns by name, in English or Arabic', () => {
    const csv = 'Date,Amount,Description,Reference\n2026-12-10,1000,حوالة,TRF-1\n2026-12-11,250,شيك,CHQ-9\n';
    const { lines, skipped } = parseStatementCsv(csv);
    expect(skipped).toHaveLength(0);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ date: '2026-12-10', amount: 1000, reference: 'TRF-1' });
  });

  it('reads a day-first date and strips currency symbols', () => {
    const csv = 'التاريخ,المبلغ,البيان\n10/12/2026,"1,000.00 ج.م",حوالة\n';
    const { lines } = parseStatementCsv(csv);
    expect(lines[0]).toMatchObject({ date: '2026-12-10', amount: 1000 });
  });

  it('reports a row it cannot read instead of dropping it', () => {
    const csv = 'Date,Amount,Description\n2026-12-10,1000,ok\nnot-a-date,500,bad\n';
    const { lines, skipped } = parseStatementCsv(csv);
    expect(lines).toHaveLength(1);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].why).toContain('تاريخ');
  });

  it('says so when the header has no date or amount column', () => {
    const { lines, skipped } = parseStatementCsv('Foo,Bar\n1,2\n');
    expect(lines).toHaveLength(0);
    expect(skipped[0].why).toContain('تاريخ');
  });

  it('says so when the file is empty', () => {
    const { skipped } = parseStatementCsv('   ');
    expect(skipped[0].why).toContain('فاضي');
  });
});
