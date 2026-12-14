import { describe, expect, it } from 'vitest';
import { normaliseTaxId, taxIdError, formatTaxId, taxIdFieldValue } from './taxId';

describe('the tax registration number', () => {
  it('accepts nine digits', () => {
    expect(normaliseTaxId('123456789')).toBe('123456789');
  });

  it('accepts the dashes people type and normalises them away', () => {
    expect(normaliseTaxId('123-456-789')).toBe('123456789');
    expect(normaliseTaxId(' 123 456 789 ')).toBe('123456789');
  });

  it('accepts Arabic-Indic digits typed on an Arabic keyboard', () => {
    expect(normaliseTaxId('١٢٣٤٥٦٧٨٩')).toBe('123456789');
  });

  it('refuses anything that is not nine digits, and says what a valid one is', () => {
    expect(normaliseTaxId('123-45')).toBeNull();
    expect(normaliseTaxId('1234567890')).toBeNull();
    expect(normaliseTaxId('ABC123456')).toBeNull();
    expect(taxIdError('123-45')).toContain('٩ أرقام');
  });

  it('says nothing when the field is empty — a number is not always required', () => {
    expect(taxIdError('')).toBe('');
    expect(taxIdError('   ')).toBe('');
  });

  it('prints a stored number in the form people read', () => {
    expect(formatTaxId('123456789')).toBe('123-456-789');
  });

  // The field is the one place the number is typed. Formatting it on every keystroke fights the
  // typist and drops characters; never formatting it leaves a field that does not match the
  // example in its own placeholder. So: digits while it has focus, the dashed form when it
  // does not.
  it('shows digits while the field is focused and the dashed form when it is not', () => {
    expect(taxIdFieldValue('123456789', true)).toBe('123456789');
    expect(taxIdFieldValue('123456789', false)).toBe('123-456-789');
    expect(taxIdFieldValue('123-456-789', false)).toBe('123-456-789');
    expect(taxIdFieldValue('', false)).toBe('');
    // half-typed text is left exactly as it was typed, so the error can point at it
    expect(taxIdFieldValue('123-45', false)).toBe('123-45');
  });
});
