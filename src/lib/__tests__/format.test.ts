import { describe, expect, it } from 'vitest';
import { money, dateOnly, CURRENCY } from '../format';
import { parseDMY, toDMY } from '../../components/ui/DateField';

describe('money', () => {
  it('prints two decimals and thousands separators, with its unit', () => {
    expect(money(46900, CURRENCY)).toBe('46,900.00 ج.م');
    expect(money(0, CURRENCY)).toBe('0.00 ج.م');
    expect(money(1234.5, CURRENCY)).toBe('1,234.50 ج.م');
  });

  it('prints no unit when the column heading already names it', () => {
    // a printed table and a CSV name the currency once, in the heading
    expect(money(46900, null)).toBe('46,900.00');
    expect(money(-46900, null)).toBe('\u2066\u221246,900.00\u2069');
  });

  it('holds a negative in its own left-to-right run, with a real minus', () => {
    // U+2066 … U+2069 around U+2212 and the digits: an RTL line cannot push the
    // sign to the end of the number and it cannot be read as a hyphen
    expect(money(-46900, CURRENCY)).toBe('\u2066\u221246,900.00\u2069 ج.م');
    expect(money(-46900, CURRENCY)).not.toContain('46,900.00-');
    expect(money(-0.004, CURRENCY)).toBe('0.00 ج.م');   // a rounding crumb is not a negative
  });
});

describe('dates', () => {
  it('prints Western digits, not Arabic-Indic', () => {
    expect(dateOnly('2026-12-13')).toMatch(/2026/);
    expect(dateOnly('2026-12-13')).not.toMatch(/[\u0660-\u0669]/);
  });
});

describe('the date field reads day first', () => {
  it('parses dd/mm/yyyy and two-digit years', () => {
    expect(parseDMY('03/12/2026')).toBe('2026-12-03');
    expect(parseDMY('3/12/26')).toBe('2026-12-03');
    expect(parseDMY('13-12-2026')).toBe('2026-12-13');
  });

  it('accepts Arabic-Indic digits typed by the user', () => {
    expect(parseDMY('١٣/١٢/٢٠٢٦')).toBe('2026-12-13');
  });

  it('refuses a date that does not exist instead of inventing one', () => {
    expect(parseDMY('31/02/2026')).toBeNull();
    expect(parseDMY('2026-12-13')).toBeNull();
    expect(parseDMY('')).toBeNull();
  });

  it('round-trips an ISO date for display', () => {
    expect(toDMY('2026-12-13')).toBe('13/12/2026');
    expect(toDMY('')).toBe('');
  });
});
