/**
 * Matching a bank statement line to a payment.
 *
 * The rules, in order, and they are deliberately few:
 *
 *   1. the reference matches exactly — one payment, no judgement needed;
 *   2. no reference match, but exactly one payment has the same amount within three
 *      days — matched;
 *   3. still nothing, but the description names a partner and exactly one payment of
 *      that amount belongs to them — a suggestion the accountant accepts. Never applied;
 *   4. otherwise unmatched, and it stays visible as unmatched.
 *
 * Two things this refuses to do, because both are how a reconciliation screen teaches an
 * accountant to click through warnings: it never matches on amount alone when two
 * candidates fit, and it never turns a suggestion into a match. A payment can be matched
 * once; a line that cannot be matched is reported as such rather than dropped.
 */

export interface StatementLine {
  id: string;
  date: string;
  /** positive for money in. A statement's own sign convention is the parser's job. */
  amount: number;
  description: string;
  reference?: string;
}

export interface MatchablePayment {
  id: string;
  date: string;
  amount: number;
  reference?: string;
  partnerName?: string;
  /** the invoice this collection settles, so the screen can say what it matched */
  invoiceId?: string;
  /** set once a statement line has been matched to it: a settled payment is not
   *  offered again, which is what made the same line match twice before */
  reconciledAt?: string;
  reconciledRef?: string;
  /** what the invoice was for, and what was already collected against it before this
   *  payment — so a suggestion can be checked against a balance, not only a shape */
  invoiceTotal?: number;
  invoiceOtherPaid?: number;
}

export type MatchOutcome =
  | { kind: 'matched'; paymentId: string; rule: 'reference' | 'amount+date' }
  | { kind: 'suggested'; paymentId: string; rule: 'amount+partner'; why: string }
  | { kind: 'unmatched'; why: string };

const DAY = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 3;
const CENT = 0.005;

const day = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor(t / DAY) : NaN;
};

const sameMoney = (a: number, b: number) => Math.abs(a - b) < CENT;

const norm = (s?: string) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export function matchLine(
  line: StatementLine,
  payments: MatchablePayment[],
  used: Set<string> = new Set(),
): MatchOutcome {
  // a payment already reconciled to a statement line is closed: matching it again
  // would let two lines claim one collection, and the second import would undo the first
  const open = payments.filter((p) => !used.has(p.id) && !p.reconciledAt);

  // 1. the reference the customer quoted
  if (line.reference && norm(line.reference)) {
    const hits = open.filter((p) => norm(p.reference) === norm(line.reference));
    if (hits.length === 1) return { kind: 'matched', paymentId: hits[0].id, rule: 'reference' };
    if (hits.length > 1) {
      return { kind: 'unmatched', why: `المرجع ${line.reference} يطابق ${hits.length} تحصيلات — يحتاج قرار` };
    }
  }

  // 2. the amount, inside a short window, and only when exactly one payment fits
  const lineDay = day(line.date);
  const near = open.filter((p) => sameMoney(p.amount, line.amount) && Math.abs(day(p.date) - lineDay) <= WINDOW_DAYS);
  if (near.length === 1) return { kind: 'matched', paymentId: near[0].id, rule: 'amount+date' };
  if (near.length > 1) {
    return { kind: 'unmatched', why: `${near.length} تحصيلات بنفس المبلغ خلال ${WINDOW_DAYS} أيام — يحتاج قرار` };
  }

  // 3. a name in the description, offered and never applied — and only while the invoice
  //    it belongs to can still take the money. A payment whose invoice was already
  //    settled by other collections is not a candidate for this line, and the row says
  //    so in words rather than going quiet.
  const named = open.filter((p) => p.partnerName && norm(line.description).includes(norm(p.partnerName)) && sameMoney(p.amount, line.amount));
  const settled = named.filter((p) => p.invoiceTotal != null
    && (Number(p.invoiceOtherPaid) || 0) + p.amount > Number(p.invoiceTotal) + CENT);
  const byName = named.filter((p) => !settled.includes(p));
  if (byName.length === 1) {
    return {
      kind: 'suggested',
      paymentId: byName[0].id,
      rule: 'amount+partner',
      why: `الاسم في البيان يطابق تحصيل ${byName[0].partnerName} — اقتراح يحتاج تأكيد`,
    };
  }
  if (!byName.length && settled.length) {
    return { kind: 'unmatched', why: 'الفاتورة متسدة — التحصيل ده مش بيقفل رصيد، فمش معروض كاقتراح' };
  }

  // 4. nothing, and that is an answer
  return { kind: 'unmatched', why: 'مفيش تحصيل مطابق — السطر يفضل غير مطابق' };
}

/** The identity of a statement line, for the record.
 *
 * A match is written against the bank's own reference when the line carries one, and
 * against the line's own facts when it does not — so the payment can always be traced
 * back to the paper it was matched to, six months later, by someone who was not there.
 */
export function lineKey(line: StatementLine): string {
  const ref = (line.reference ?? '').trim();
  if (ref) return ref;
  return `${line.date}|${Number(line.amount || 0).toFixed(2)}|${(line.description ?? '').trim()}`;
}

/** What a rule is called on screen, in one place.
 *
 * The row used to describe the rule that usually fires rather than the one that ran, so a
 * line matched by amount and date was labelled «المرجع مطابق» and a suggestion by name was
 * labelled «المبلغ والتاريخ». The label is derived from the rule the matcher returned, and
 * a test asserts each sentence names its own rule and no other.
 */
export const RULE_SENTENCE: Record<string, string> = {
  reference: 'المرجع مطابق',
  'amount+date': 'المبلغ والتاريخ مطابقان',
  'amount+partner': 'الاسم في البيان والمبلغ مطابقان',
};

export function ruleSentence(rule: string): string {
  return RULE_SENTENCE[rule] ?? rule;
}

export interface MatchReport {
  results: { line: StatementLine; outcome: MatchOutcome }[];
  matched: number;
  suggested: number;
  unmatched: number;
  usedPayments: string[];
}

/** Match a whole statement. A payment can only be matched once, in line order. */
export function matchStatement(lines: StatementLine[], payments: MatchablePayment[]): MatchReport {
  const used = new Set<string>();
  const results = lines.map((line) => {
    const outcome = matchLine(line, payments, used);
    if (outcome.kind === 'matched') used.add(outcome.paymentId);
    return { line, outcome };
  });
  const matched = results.filter((r) => r.outcome.kind === 'matched').length;
  const suggested = results.filter((r) => r.outcome.kind === 'suggested').length;
  return {
    results,
    matched,
    suggested,
    unmatched: results.length - matched - suggested,
    usedPayments: [...used],
  };
}

/* ------------------------------------------------------------------ parsing */

export interface ParseResult {
  lines: StatementLine[];
  skipped: { row: string; why: string }[];
}

const DATE_KEYS = ['date', 'value date', 'التاريخ', 'تاريخ'];
const AMOUNT_KEYS = ['amount', 'credit', 'المبلغ', 'مبلغ', 'قيمة'];
const DESC_KEYS = ['description', 'details', 'narrative', 'البيان', 'الوصف', 'تفاصيل'];
const REF_KEYS = ['reference', 'ref', 'المرجع', 'مرجع'];

const splitRow = (row: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '"') {
      if (quoted && row[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
};

const findCol = (header: string[], keys: string[]): number =>
  header.findIndex((h) => keys.includes(norm(h)));

const toAmount = (raw: string): number => {
  // the first numeric token, so "1,000.00 ج.م" reads as 1000 and the dots in the
  // currency's own abbreviation do not become part of the number
  const m = raw.match(/-?\d[\d.,]*/);
  if (!m) return NaN;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
};

const toIso = (raw: string): string => {
  const t = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const [, d, mo, y] = m;
    const year = y.length === 2 ? `20${y}` : y;
    return `${year}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return '';
};

/**
 * Read a bank's CSV. Rows that cannot be read are reported rather than dropped: a
 * statement that silently loses four lines reconciles to a wrong figure and nobody can
 * tell which four.
 */
export function parseStatementCsv(text: string): ParseResult {
  const rows = text.replace(/\r\n/g, '\n').split('\n').filter((r) => r.trim().length);
  if (!rows.length) return { lines: [], skipped: [{ row: '', why: 'الملف فاضي' }] };
  const header = splitRow(rows[0]);
  const di = findCol(header, DATE_KEYS);
  const ai = findCol(header, AMOUNT_KEYS);
  const si = findCol(header, DESC_KEYS);
  const ri = findCol(header, REF_KEYS);
  if (di < 0 || ai < 0) {
    return { lines: [], skipped: [{ row: rows[0], why: 'مفيش عمود تاريخ أو مبلغ في العناوين' }] };
  }
  const lines: StatementLine[] = [];
  const skipped: { row: string; why: string }[] = [];
  rows.slice(1).forEach((row, i) => {
    const cells = splitRow(row);
    const date = toIso(cells[di] ?? '');
    const amount = toAmount(cells[ai] ?? '');
    if (!date) { skipped.push({ row, why: `سطر ${i + 2}: تاريخ غير مفهوم` }); return; }
    if (!Number.isFinite(amount) || amount === 0) { skipped.push({ row, why: `سطر ${i + 2}: مبلغ غير مفهوم` }); return; }
    lines.push({
      id: `stmt_${i + 2}`,
      date,
      amount: Math.abs(amount),
      description: si >= 0 ? (cells[si] ?? '') : '',
      reference: ri >= 0 ? (cells[ri] ?? '') || undefined : undefined,
    });
  });
  return { lines, skipped };
}
