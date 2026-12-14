import { describe, expect, it } from 'vitest';
import {
  allowedServiceKeys,
  linesFromRecommendation,
  quoteReference,
  quoteTotals,
  quotableServices,
  resolveRecommended,
  servicePrice,
  suggestKey,
  validateService,
  type ServiceRow,
} from './catalogue';

const row = (over: Partial<ServiceRow>): ServiceRow => ({
  id: over.key ?? 'x', key: 'x', name_ar: 'خدمة', active: true, ...over,
});

const catalogue: ServiceRow[] = [
  row({ id: '1', key: 'landing_page', name_ar: 'صفحة هبوط', unit: 'مشروع', price: 12000, billing: 'one_time', order: 1 }),
  row({ id: '2', key: 'social_retainer', name_ar: 'إدارة تواصل', unit: 'شهر', price: 4500, billing: 'monthly', order: 2 }),
  row({ id: '3', key: 'old_audit', name_ar: 'تدقيق قديم', active: false, price: 3000, order: 3 }),
  row({ id: '4', key: 'brand_book', name_ar: 'دليل الهوية', price_from: 8000, order: 4 }),
];

describe('the catalogue', () => {
  it('never offers a stopped service', () => {
    const keys = allowedServiceKeys(catalogue);
    expect(keys).toContain('landing_page');
    expect(keys).not.toContain('old_audit');
    expect(keys).toHaveLength(3);
  });

  it('prices from `price`, and falls back to the "from" figure', () => {
    expect(servicePrice(catalogue[0])).toBe(12000);
    expect(servicePrice(catalogue[3])).toBe(8000);
    expect(servicePrice(row({ key: 'free', price: null, price_from: null }))).toBe(0);
  });

  it('resolves a recommendation to the row it names and drops a key it does not know', () => {
    const resolved = resolveRecommended(catalogue, ['social_retainer', 'made_up', 'old_audit']);
    expect(resolved.map((r) => r.key)).toEqual(['social_retainer']);
  });

  it('builds quotation lines with the unit and billing of each service', () => {
    const lines = linesFromRecommendation(catalogue, ['landing_page', 'social_retainer']);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ name: 'صفحة هبوط', qty: 1, price: 12000, unit: 'مشروع', service_key: 'landing_page' });
    expect(lines[1]).toMatchObject({ price: 4500, unit: 'شهر', billing: 'monthly' });
  });

  it('adds the tax line the same way the Suite does', () => {
    const totals = quoteTotals(linesFromRecommendation(catalogue, ['landing_page', 'social_retainer']), 14);
    expect(totals.subtotal).toBe(16500);
    expect(totals.taxAmount).toBe(2310);
    expect(totals.total).toBe(18810);
  });

  it('rounds a fractional line rather than carrying float noise', () => {
    const totals = quoteTotals([{ name: 'x', qty: 3, price: 33.33 }], 14);
    expect(totals.subtotal).toBe(99.99);
    expect(totals.taxAmount).toBe(14);
    expect(totals.total).toBe(113.99);
  });

  it('sorts by the catalogue order', () => {
    expect(quotableServices(catalogue).map((r) => r.key)).toEqual(['landing_page', 'social_retainer', 'brand_book']);
  });

  it('refuses a row the engine could not refer to', () => {
    expect(validateService({ key: '', name_ar: 'x' }).ok).toBe(false);
    expect(validateService({ key: 'Bad Key', name_ar: 'x' }).ok).toBe(false);
    expect(validateService({ key: 'ok_key', name_ar: '' }).ok).toBe(false);
    expect(validateService({ key: 'ok_key', name_ar: 'x', price: -1 }).ok).toBe(false);
    expect(validateService({ key: 'ok_key', name_ar: 'x', price: 100 }).ok).toBe(true);
  });

  it('suggests a key that is free', () => {
    const key = suggestKey('صفحة هبوط', ['service_1']);
    expect(key).toMatch(/^[a-z0-9_]+$/);
    expect(suggestKey('صفحة هبوط', [])).not.toBe('');
  });

  it('mints a reference in the Suite’s shape', () => {
    expect(quoteReference('qtn_abc123')).toMatch(/^QTN-[A-Z0-9]{1,6}$/);
    expect(quoteReference('')).toBe('QTN-000000');
  });
});
