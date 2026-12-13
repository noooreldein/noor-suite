import { describe, it, expect } from 'vitest';
import { matchLine, matchStatement, parseStatementCsv, lineKey, ruleSentence, type MatchablePayment } from './reconcile';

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

describe('a settled payment is not offered again', () => {
  const paid = [
    { id: 'pay_1', date: '2026-12-10', amount: 18000, reference: 'TRF-100', reconciledAt: '2026-12-11T09:00:00Z', reconciledRef: 'TRF-100' },
    { id: 'pay_2', date: '2026-12-11', amount: 2500 },
  ];

  it('skips a payment already matched to a statement line', () => {
    const line = { id: 'l1', date: '2026-12-10', amount: 18000, description: 'حوالة', reference: 'TRF-100' };
    const out = matchLine(line, paid as any);
    expect(out.kind).toBe('unmatched');
  });

  it('still matches the payment that is open', () => {
    const line = { id: 'l2', date: '2026-12-11', amount: 2500, description: 'شيك', reference: '' };
    expect(matchLine(line, paid as any).kind).toBe('matched');
  });

  it('keeps the same statement line from claiming two payments', () => {
    const lines = [{ id: 'a', date: '2026-12-11', amount: 2500, description: 'شيك' }];
    const two = [{ id: 'p1', date: '2026-12-11', amount: 2500 }, { id: 'p2', date: '2026-12-11', amount: 2500 }];
    const report = matchStatement(lines as any, two as any);
    // two candidates of the same amount is a decision, not a match
    expect(report.matched).toBe(0);
    expect(report.unmatched).toBe(1);
  });
});

describe('the suggestion rule fires on a real statement', () => {
  // the collection was taken ten days before the statement line: too far for the
  // amount+date rule, but the description names the customer and one payment of that
  // amount belongs to them, so it is offered and not applied
  const payments = [{ id: 'pay_9', date: '2026-12-05', amount: 6000, partnerName: 'مكتبة المستقبل' }];
  const line = { id: 'l9', date: '2026-12-15', amount: 6000, description: 'تحويل من مكتبة المستقبل', reference: '' };

  it('offers it as a suggestion naming the payment', () => {
    const out = matchLine(line, payments as any);
    expect(out.kind).toBe('suggested');
    if (out.kind === 'suggested') {
      expect(out.paymentId).toBe('pay_9');
      expect(out.rule).toBe('amount+partner');
    }
  });

  it('never counts a suggestion as matched', () => {
    const report = matchStatement([line] as any, payments as any);
    expect(report.matched).toBe(0);
    expect(report.suggested).toBe(1);
  });
});

describe('the match is written against something traceable', () => {
  it('uses the bank reference when the line has one', () => {
    expect(lineKey({ id: 'x', date: '2026-12-10', amount: 18000, description: '', reference: 'TRF-100' })).toBe('TRF-100');
  });
  it('falls back to the line own facts when it does not', () => {
    expect(lineKey({ id: 'x', date: '2026-12-10', amount: 18000, description: 'حوالة', reference: '' }))
      .toBe('2026-12-10|18000.00|حوالة');
  });
});

describe('the row names the rule that ran, not the rule that usually runs', () => {
  const payments = [
    { id: 'p_ref', date: '2026-12-13', amount: 12000, reference: 'TRF-100' },
    { id: 'p_amt', date: '2026-12-13', amount: 2500 },
    { id: 'p_nam', date: '2026-12-05', amount: 6000, partnerName: 'مكتبة المستقبل' },
  ];

  it('says "reference" only when the reference matched', () => {
    const out = matchLine({ id: 'a', date: '2026-12-13', amount: 12000, description: '', reference: 'TRF-100' }, payments as any);
    expect(out.kind).toBe('matched');
    if (out.kind === 'matched') {
      expect(ruleSentence(out.rule)).toContain('المرجع');
      expect(ruleSentence(out.rule)).not.toContain('التاريخ');
    }
  });

  it('says "amount and date" only when those matched', () => {
    const out = matchLine({ id: 'b', date: '2026-12-14', amount: 2500, description: '' }, payments as any);
    expect(out.kind).toBe('matched');
    if (out.kind === 'matched') {
      expect(ruleSentence(out.rule)).toContain('المبلغ والتاريخ');
      expect(ruleSentence(out.rule)).not.toContain('المرجع');
    }
  });

  it('says "the name in the description" only when the name matched', () => {
    const out = matchLine({ id: 'c', date: '2026-12-28', amount: 6000, description: 'تحويل من مكتبة المستقبل' }, payments as any);
    expect(out.kind).toBe('suggested');
    if (out.kind === 'suggested') {
      expect(ruleSentence(out.rule)).toContain('الاسم');
      expect(ruleSentence(out.rule)).not.toContain('التاريخ');
    }
  });
});

describe('a suggestion is checked against what the invoice still owes', () => {
  it('is not offered when other collections already settled the invoice', () => {
    const settled = [{ id: 'p_x', date: '2026-12-05', amount: 6000, partnerName: 'مكتبة المستقبل', invoiceTotal: 6000, invoiceOtherPaid: 6000 }];
    const out = matchLine({ id: 'l', date: '2026-12-28', amount: 6000, description: 'تحويل من مكتبة المستقبل' }, settled as any);
    expect(out.kind).toBe('unmatched');
    if (out.kind === 'unmatched') expect(out.why).toContain('الفاتورة متسدة');
  });

  it('is offered while the invoice can still take it', () => {
    const open = [{ id: 'p_y', date: '2026-12-05', amount: 6000, partnerName: 'مكتبة المستقبل', invoiceTotal: 18000, invoiceOtherPaid: 12000 }];
    expect(matchLine({ id: 'l2', date: '2026-12-28', amount: 6000, description: 'تحويل من مكتبة المستقبل' }, open as any).kind).toBe('suggested');
  });
});
