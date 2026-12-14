/** What an invoice is worth, computed from its lines.
 *
 *  The document used to carry its own total and the screens read that field. A stored total is a
 *  number that happened to be right once: edit a line, and the invoice keeps claiming the old
 *  figure with no way for a screen to notice. So the figures are computed on read from the lines
 *  the document actually holds, and a disagreement with the stored field is reported rather than
 *  hidden.
 *
 *  The price on a line is what the customer pays - VAT included - which is what the invoice form
 *  says in its own words, so the split comes out of the gross at the company's rate, exactly as
 *  it did when the document was written. A return stores its lines positive and its money
 *  negative, so the sign comes from the kind.
 *
 *  A row with no lines at all is a legacy document: there is nothing to derive from, so its
 *  stored fields are the only truth it has, and `source` says so.
 */
import { fromGross } from './vat';

const round2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

export interface InvoiceFigures {
  net: number;
  vat: number;
  total: number;
  source: 'lines' | 'stored';
  drift: number;
}

export function figuresFromLines(inv: any, vatRate: number): InvoiceFigures {
  const items = Array.isArray(inv?.items) ? inv.items : [];
  const sign = inv?.kind === 'return' ? -1 : 1;
  const gross = round2(items.reduce((s: number, l: any) => s + (Number(l?.qty) || 0) * (Number(l?.price) || 0), 0) * sign);
  const stored = round2(Number(inv?.total) || 0);
  if (!items.length) {
    const split = fromGross(stored, vatRate);
    return { net: split.net, vat: split.vat, total: stored, source: 'stored', drift: 0 };
  }
  const split = fromGross(gross, vatRate);
  return { net: split.net, vat: split.vat, total: split.total, source: 'lines', drift: round2(stored - split.total) };
}
