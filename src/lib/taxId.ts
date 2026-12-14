/**
 * An Egyptian tax registration number: nine digits.
 *
 * The field used to take anything, and whatever was typed printed on a tax invoice as if it
 * were a registration. A document that looks valid and is not is worse than one that says
 * the number is missing, so the rule is enforced where the number is entered and the
 * reason is shown when it is refused.
 *
 * People type the dashes they see on the card (123-456-789), and Arabic-Indic digits from
 * an Arabic keyboard. Both are accepted and normalised to nine digits; anything that is not
 * nine digits is refused with a sentence that says what a valid one looks like.
 */
const AR_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;

const toWestern = (s: string) => s.replace(AR_DIGITS, (d) => {
  const c = d.charCodeAt(0);
  return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
});

/** Nine digits, or null when the input is not a registration number. */
export function normaliseTaxId(raw: string): string | null {
  const digits = toWestern(String(raw ?? '')).replace(/[\s\-–—.]/g, '');
  if (!/^\d{9}$/.test(digits)) return null;
  return digits;
}

/** The sentence to show when it is refused. Empty when the value is fine or blank. */
export function taxIdError(raw: string): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  return normaliseTaxId(value) ? '' : 'الرقم الضريبي ٩ أرقام — اكتبه بالأرقام فقط، والشرطات مقبولة';
}

/** What the tax field shows: the raw digits while it has focus, the dashed form when it does
 *  not. Formatting on every keystroke would fight the typist - the number arrives in one piece,
 *  and the field settles on the same example the placeholder showed. */
export function taxIdFieldValue(raw: string, focused: boolean): string {
  return focused ? String(raw ?? '') : formatTaxId(String(raw ?? ''));
}

/** Display form: 123-456-789. Used when showing a stored number, never for storing it. */
export function formatTaxId(value: string): string {
  const n = normaliseTaxId(value);
  return n ? `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}` : String(value ?? '');
}
