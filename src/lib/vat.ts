/**
 * VAT as its own account, on both sides.
 *
 * Before this, `saleLines` credited revenue with the whole document total and
 * `purchaseLines` debited inventory with the whole supplier total. The invoice printed
 * VAT, the e-invoice record carried it, and the ledger never separated it: no output VAT,
 * no input VAT, so the books could not answer «قد إيه ض.ق.م مستحق» and every margin was
 * off by the VAT it had swallowed. In Egypt that makes the product unusable for a
 * registered business, whatever else works.
 *
 * The rule this file owns:
 *   * a document has a net, a VAT and a total, and the total is net + VAT and nothing else;
 *   * output VAT is a liability the company holds for the authority, never revenue;
 *   * input VAT is an asset it can claim, never part of the cost of the goods;
 *   * the VAT due is output minus input, and it is computed here rather than by whichever
 *     screen happens to be open.
 */
import type { JLine } from './accounting';
import { CODES } from './accounting';
import { money, CURRENCY } from './format';

const CENT = 0.005;

/** VAT on a net amount, rounded to the piastre the way a tax invoice is. */
export function vatOf(net: number, rate: number): number {
  const n = Number(net) || 0;
  const r = Number(rate) || 0;
  if (n === 0 || r === 0) return 0;
  return Math.round(n * r) / 100;
}

/** The three figures of a document whose price was quoted net. */
export function fromNet(net: number, rate: number): { net: number; vat: number; total: number } {
  const n = Math.round((Number(net) || 0) * 100) / 100;
  const vat = vatOf(n, rate);
  return { net: n, vat, total: Math.round((n + vat) * 100) / 100 };
}

/** The same three, when the price on the paper already includes VAT. */
export function fromGross(gross: number, rate: number): { net: number; vat: number; total: number } {
  const total = Math.round((Number(gross) || 0) * 100) / 100;
  const r = Number(rate) || 0;
  if (r === 0) return { net: total, vat: 0, total };
  const net = Math.round((total / (1 + r / 100)) * 100) / 100;
  return { net, vat: Math.round((total - net) * 100) / 100, total };
}

/** A sale: revenue at net, VAT to the authority, the rest to cash/bank/receivables.
 *
 *  `cogsAccount` is where the cost of the sale came out of. Goods come out of inventory; a
 *  project delivered by a subcontractor comes out of cash, and crediting inventory for it
 *  would empty the stock account of goods that never moved. */
export function saleVatLines(doc: { net: number; vat: number; collected: number; method: 'cash' | 'card' | 'credit' | string; cogs?: number; cogsAccount?: string }): JLine[] {
  const lines: JLine[] = [{ code: CODES.SALES, debit: 0, credit: doc.net }];
  if (doc.vat > CENT) lines.push({ code: CODES.OUTPUT_VAT, debit: 0, credit: doc.vat });
  const total = doc.net + doc.vat;
  const paid = Math.min(Math.max(0, doc.collected), total);
  if (paid > CENT) lines.push({ code: doc.method === 'card' ? CODES.BANK : CODES.CASH, debit: paid, credit: 0 });
  const due = Math.max(0, total - paid);
  if (due > CENT) lines.push({ code: CODES.RECEIVABLE, debit: due, credit: 0 });
  const cogs = Number(doc.cogs) || 0;
  if (cogs > CENT) {
    lines.push({ code: CODES.COGS, debit: cogs, credit: 0 });
    lines.push({ code: doc.cogsAccount ?? CODES.INVENTORY, debit: 0, credit: cogs });
  }
  return lines;
}

/** A purchase: inventory at net, VAT as an asset to claim, the rest to cash/payables. */
export function purchaseVatLines(doc: { net: number; vat: number; paid: number }): JLine[] {
  const lines: JLine[] = [{ code: CODES.INVENTORY, debit: doc.net, credit: 0 }];
  if (doc.vat > CENT) lines.push({ code: CODES.INPUT_VAT, debit: doc.vat, credit: 0 });
  const total = doc.net + doc.vat;
  const paid = Math.min(Math.max(0, doc.paid), total);
  if (paid > CENT) lines.push({ code: CODES.CASH, debit: 0, credit: paid });
  const due = Math.max(0, total - paid);
  if (due > CENT) lines.push({ code: CODES.PAYABLE, debit: 0, credit: due });
  return lines;
}

/** What is owed to the authority for a period: output VAT less input VAT.
 *  A negative answer is a credit carried forward, not a refund assumed. */
export function vatDue(mv: Map<string, { debit: number; credit: number }>): { output: number; input: number; due: number } {
  const out = mv.get(CODES.OUTPUT_VAT) ?? { debit: 0, credit: 0 };
  const inp = mv.get(CODES.INPUT_VAT) ?? { debit: 0, credit: 0 };
  const output = Math.round((out.credit - out.debit) * 100) / 100;
  const input = Math.round((inp.debit - inp.credit) * 100) / 100;
  return { output, input, due: Math.round((output - input) * 100) / 100 };
}

/** How the period's VAT position is worded on screen.
 *
 * A negative is a credit carried forward, never a refund: in Egypt a refund is the rare
 * case and a carry-forward is the ordinary one, so the screen never says «مسترد». The
 * sentence lives here rather than in the component so a test can hold it to that.
 */
export function vatPositionSentence(v: { output: number; input: number; due: number }): { text: string; tone: 'due' | 'carry' | 'nil' } {
  // money(), not toFixed: this sentence lands beside figures that carry separators and a
  // currency, and «مستحق للمصلحة 259807.91» next to «2,157,350.89 ج.م» reads as two different
  // apps. One formatter, one shape, wherever a number is shown to a person.
  if (v.due > CENT) return { text: `مستحق للمصلحة ${money(v.due, CURRENCY)}`, tone: 'due' };
  if (v.due < -CENT) return { text: `رصيد دائن مرحّل ${money(Math.abs(v.due), CURRENCY)} — يترحّل للفترة القادمة`, tone: 'carry' };
  return { text: 'الرصيد صفر', tone: 'nil' };
}

/** A return reverses both sides: the net comes back out of revenue, the VAT comes back
 *  out of what the company owes the authority, and the customer is refunded or credited
 *  with the gross. Amounts are positive here; the caller decides the document's sign. */
export function returnVatLines(doc: { net: number; vat: number; cashRefunded: boolean; cogs?: number }): JLine[] {
  const lines: JLine[] = [
    { code: CODES.SALES, debit: doc.net, credit: 0 },
    ...(doc.vat > CENT ? [{ code: CODES.OUTPUT_VAT, debit: doc.vat, credit: 0 }] : []),
    { code: doc.cashRefunded ? CODES.CASH : CODES.RECEIVABLE, debit: 0, credit: doc.net + doc.vat },
  ];
  const cogs = Number(doc.cogs) || 0;
  if (cogs > CENT) {
    lines.push({ code: CODES.INVENTORY, debit: cogs, credit: 0 });
    lines.push({ code: CODES.COGS, debit: 0, credit: cogs });
  }
  return lines;
}

/** A purchase return: the goods go back, the net leaves inventory, the VAT we claimed comes
 *  back off the input account, and what we still owe the supplier drops by the gross. */
export function purchaseReturnVatLines(doc: { net: number; vat: number; cashRefunded: boolean }): JLine[] {
  const lines: JLine[] = [
    { code: CODES.INVENTORY, debit: 0, credit: doc.net },
    ...(doc.vat > CENT ? [{ code: CODES.INPUT_VAT, debit: 0, credit: doc.vat }] : []),
    { code: doc.cashRefunded ? CODES.CASH : CODES.PAYABLE, debit: doc.net + doc.vat, credit: 0 },
  ];
  return lines;
}
