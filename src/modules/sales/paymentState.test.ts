import { describe, expect, it } from 'vitest';
import { paymentState } from '../../lib/invoiceState';

describe('an unpaid invoice is not a problem until it is due', () => {
  const today = '2026-12-14';

  it('is plain when it is not due yet', () => {
    expect(paymentState({ status: 'unpaid', dueDate: '2026-12-28' }, today)).toEqual({ label: 'غير مدفوعة', tone: 'gray' });
  });

  it('is amber once it needs chasing', () => {
    const s = paymentState({ status: 'unpaid', dueDate: '2026-12-16' }, today);
    expect(s.tone).toBe('amber');
    expect(s.label).toContain('تستحق');
  });

  it('is red only after the due date', () => {
    const s = paymentState({ status: 'unpaid', dueDate: '2026-12-10' }, today);
    expect(s.tone).toBe('red');
    expect(s.label).toContain('فات ميعادها');
  });

  it('says nothing loud about a paid invoice', () => {
    expect(paymentState({ status: 'paid', dueDate: '2026-12-01' }, today).tone).toBe('gray');
  });

  it('does not invent a due date when the row has none', () => {
    expect(paymentState({ status: 'unpaid' }, today)).toEqual({ label: 'غير مدفوعة', tone: 'gray' });
  });
});
