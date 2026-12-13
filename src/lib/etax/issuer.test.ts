import { describe, expect, it } from 'vitest';
import { sellerTaxId, taxInvoiceGate } from './issuer';

describe('a tax invoice needs the seller registration', () => {
  it('reads the number from the company settings', () => {
    expect(sellerTaxId({ taxId: '123456789' })).toBe('123456789');
  });

  it('falls back to the e-invoice issuer, where it used to live', () => {
    expect(sellerTaxId({ etax: { issuer: { id: '987654321' } } })).toBe('987654321');
  });

  it('refuses to print without one, and says what to do', () => {
    const gate = taxInvoiceGate({});
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain('الرقم الضريبي');
    expect(gate.reason).toContain('الإعدادات');
  });

  it('allows it when the number is recorded', () => {
    expect(taxInvoiceGate({ taxId: '123456789' })).toEqual({ ok: true, reason: '' });
  });
});
