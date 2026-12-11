// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { canAdd, featureIncluded, moduleAllowed, upgradeLink } from '../license';

const licence = (seats: number | null, branches: number | null, features: string[]) => ({
  code: 'MS-TEST-TEST-TEST',
  product: 'madar-suite',
  plan: { id: 'suite-basic', name_ar: 'أساسي', price: 1200, currency: 'EGP', limits: { seats, branches, projects: null }, features },
  customer: { name: 'عميل', company: 'شركة' },
  starts_on: '2026-12-11', expires_on: '2027-01-09', days_total: 30, days_remaining: 30,
});

beforeEach(() => {
  (window as any).__MADAR_LICENSE__ = licence(5, 1, ['pos', 'inventory', 'invoices', 'partners', 'reports']);
});

describe('package limits', () => {
  it('allows seats while there is room', () => {
    expect(canAdd('seats', 4).ok).toBe(true);
  });

  it('refuses the sixth user on a five-user package, with an Arabic message and an upgrade path', () => {
    const gate = canAdd('seats', 5);
    expect(gate.ok).toBe(false);
    expect(gate.message).toContain('أساسي');
    expect(gate.message).toContain('5');
    expect(gate.message).toContain('واتساب');
    expect(upgradeLink('مستخدم زيادة')).toContain('wa.me/201094708407');
  });

  it('refuses a second branch on a one-branch package', () => {
    expect(canAdd('branches', 1).ok).toBe(false);
  });

  it('treats null as unlimited', () => {
    (window as any).__MADAR_LICENSE__ = licence(null, null, ['pos']);
    expect(canAdd('seats', 999).ok).toBe(true);
    expect(canAdd('branches', 999).ok).toBe(true);
  });
});

describe('module locks', () => {
  it('opens modules the package includes', () => {
    expect(moduleAllowed('pos')).toBe(true);
    expect(moduleAllowed('accounting')).toBe(false);
    expect(featureIncluded('hr')).toBe(false);
  });

  it('keeps dashboard, settings and team open on every package', () => {
    expect(moduleAllowed('dashboard')).toBe(true);
    expect(moduleAllowed('settings')).toBe(true);
    expect(moduleAllowed('team')).toBe(true);
  });

  it('stays open when there is no license (dev, tests)', () => {
    (window as any).__MADAR_LICENSE__ = undefined;
    expect(moduleAllowed('accounting')).toBe(true);
    expect(canAdd('seats', 500).ok).toBe(true);
  });
});
