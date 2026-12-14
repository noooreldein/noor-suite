/** A date field that reads day first, in words.
 *
 * The native <input type="date"> prints its own placeholder from the browser's
 * locale — mm/dd/yyyy on an en-US machine — and an Egyptian reading 03/12 cannot
 * tell March from December. This field shows dd/mm/yyyy, says «يوم/شهر/سنة» while
 * it is empty, accepts Arabic-Indic digits as typed input, and hands the rest of
 * the app an ISO date (yyyy-mm-dd) or '' when the field is empty.
 *
 * It never invents a date: text that does not parse leaves the last good value in
 * place and is marked invalid until the user fixes it or clears the field.
 */
import { useEffect, useState } from 'react';

const AR_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;
const toWestern = (s: string) => s.replace(AR_DIGITS, (d) => {
  const c = d.charCodeAt(0);
  return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
});

/** dd/mm/yyyy -> yyyy-mm-dd, or null when it is not a real calendar date. */
export function parseDMY(text: string): string | null {
  const m = toWestern(text.trim()).match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  let y = Number(m[3]);
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** yyyy-mm-dd -> dd/mm/yyyy, or '' when there is no date. */
export function toDMY(iso: string): string {
  const m = (iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

export function DateField({ value, onChange, title, placeholder = 'يوم/شهر/سنة', width = 130 }: {
  value: string;
  onChange: (iso: string) => void;
  title?: string;
  placeholder?: string;
  width?: number;
}) {
  const [text, setText] = useState(() => toDMY(value));
  const [bad, setBad] = useState(false);

  // the value can change from outside (a reset, a reload of the page's filter)
  useEffect(() => { setText(toDMY(value)); setBad(false); }, [value]);

  const type = (raw: string) => {
    setText(raw);
    if (!raw.trim()) { setBad(false); onChange(''); return; }
    const iso = parseDMY(raw);
    if (iso) { setBad(false); onChange(iso); } else setBad(true);
  };

  return (
    <input
      value={text}
      onChange={(e) => type(e.target.value)}
      onBlur={() => { const iso = parseDMY(text); if (text.trim() && !iso) setBad(true); else if (iso) setText(toDMY(iso)); }}
      title={title}
      placeholder={placeholder}
      inputMode="numeric"
      dir="ltr"
      style={{ width, textAlign: 'center', ...(bad ? { borderColor: 'var(--bad)' } : {}) }}
    />
  );
}
