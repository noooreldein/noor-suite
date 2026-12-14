import { describe, it, expect } from 'vitest';
import { dueDateFor, daysLate, bucketOf, outstandingOf, agingReport, statementFor } from '../receivables';

const partners = [{ id: 'c1', name: 'مؤسسة النخيل' }, { id: 'c2', name: 'شركة الأمل' }];
const inv = (over: any) => ({ id: 'i' + Math.random().toString(36).slice(2, 6), kind: 'sale', date: '2026-01-01', total: 1000, status: 'unpaid', partnerId: 'c1', ...over });

describe('receivables', () => {
  it('falls due 14 days after issue by default', () => {
    expect(dueDateFor('2026-01-01')).toBe('2026-01-15');
    expect(dueDateFor('2026-01-01', 0)).toBe('2026-01-01');
    expect(dueDateFor('2026-01-01', 30)).toBe('2026-01-31');
    expect(dueDateFor('2026-01-01', -5)).toBe('2026-01-15');
  });

  it('counts days late from the due date', () => {
    expect(daysLate('2026-01-15', '2026-01-15')).toBe(0);
    expect(daysLate('2026-01-15', '2026-01-20')).toBe(5);
    expect(daysLate('2026-01-15', '2026-01-10')).toBe(-5);
  });

  it('puts each lateness in one bucket', () => {
    expect(bucketOf(0)).toBe('d0');
    expect(bucketOf(30)).toBe('d0');
    expect(bucketOf(31)).toBe('d31');
    expect(bucketOf(60)).toBe('d31');
    expect(bucketOf(61)).toBe('d61');
    expect(bucketOf(90)).toBe('d61');
    expect(bucketOf(91)).toBe('d90');
    expect(bucketOf(-3)).toBe('d0');
  });

  it('counts what is still owed, and drops paid and zero invoices', () => {
    expect(outstandingOf({ total: 1000, status: 'unpaid' })).toBe(1000);
    expect(outstandingOf({ total: 1000, status: 'unpaid', collected: 400 })).toBe(600);
    expect(outstandingOf({ total: 1000, status: 'paid' })).toBe(0);
    expect(outstandingOf({ total: 0, status: 'unpaid' })).toBe(0);
    expect(outstandingOf({ total: -50, status: 'returned' })).toBe(0);
  });

  it('buckets a real set of invoices and sums to the ledger balance', () => {
    const invoices = [
      inv({ date: '2026-01-01', total: 4000 }),                       // due 15 Jan
      inv({ id: 'b', date: '2025-12-20', total: 2500, partnerId: 'c2' }), // due 3 Jan
      inv({ id: 'c', date: '2025-11-01', total: 1000, partnerId: 'c2' }), // due 15 Nov
      inv({ id: 'd', date: '2026-01-10', total: 900, status: 'paid' }),   // paid, out
      inv({ id: 'e', date: '2026-01-20', total: 700 }),                   // not due yet
    ];
    const r = agingReport(invoices, partners, '2026-02-20');
    expect(r.total).toBe(8200);
    expect(r.buckets.d0).toBe(700);    // due 3 Feb, 17 days late
    expect(r.buckets.d31).toBe(6500);  // 36 and 48 days late
    expect(r.buckets.d61).toBe(0);
    expect(r.buckets.d90).toBe(1000);  // 97 days late
    expect(r.buckets.d0 + r.buckets.d31 + r.buckets.d61 + r.buckets.d90).toBe(r.total);
    expect(r.rows[0].daysLate).toBe(97);
    expect(r.clients[0].partnerName).toBe('مؤسسة النخيل');
    expect(r.clients.find(c => c.partnerId === 'c2')!.late).toBe(3500);
    expect(r.clients.find(c => c.partnerId === 'c1')!.total).toBe(4700);
  });

  it('builds a customer statement whose balance matches their open invoices', () => {
    const invoices = [inv({ total: 1000 }), inv({ id: 'x', total: 500, collected: 200 }), inv({ id: 'y', total: 300, status: 'paid' })];
    const s = statementFor(invoices, 'c1');
    expect(s.rows).toHaveLength(3);
    expect(s.balance).toBe(1300);
  });
});
