/** What the month has to sell to cover its own costs.
 *
 *  This is the one number in the product that needs three modules at once and therefore cannot be
 *  worked out by reading a screen: the sales ledger knows what was invoiced, inventory knows what
 *  the goods sold had cost (posted as 5101 at the moment of sale), and the expense accounts know
 *  what the month has already committed to rent, salaries, utilities and the rest. A shopkeeper
 *  can see revenue and can see expenses; the revenue that makes the month break even is arithmetic
 *  over all three that nobody does in their head.
 *
 *  Two deliberate choices, both about not inventing anything:
 *    - the gross margin is MEASURED over the trailing 90 days rather than assumed. One month of a
 *      small business swings with a single large invoice, and a margin taken from it would make the
 *      break-even figure wrong in the direction that matters (too low reads as "we are fine").
 *    - "cost to cover" is the month's operating expense accounts, excluding cost of sales, which is
 *      already inside the margin. Nothing is classified as fixed or variable: an account either is
 *      cost of sales or it is not.
 */
import { movements, CODES, type Acct, type Journal } from './accounting';
import { addDays } from './dates';

const n = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round2 = (v: number) => Math.round(v * 100) / 100;
const DAY = 86400000;

export interface MarginWindow {
  /** First day the margin was measured from; '' means the whole ledger. */
  from: string;
  to: string;
  sales: number;
  cogs: number;
  /** null when there is no sale in the window: a margin of zero would be a claim, not a fact. */
  ratio: number | null;
}

export interface BreakEven {
  monthStart: string;
  asOf: string;
  monthEnd: string;
  /** Operating expense accounts in the month, cost of sales excluded. */
  costs: number;
  margin: MarginWindow;
  /** Revenue that covers `costs` at `margin.ratio`; null when the margin cannot be measured. */
  requiredSales: number | null;
  /** Net sales posted this month, up to `asOf`. */
  monthSales: number;
  /** requiredSales - monthSales. Negative means the month already covers itself. */
  gap: number | null;
  /** Days from asOf to the end of the month, inclusive. */
  daysLeft: number;
  /** What the remaining gap asks for per remaining day. 0 when covered or unknowable. */
  perDay: number;
  covered: boolean;
}

/** Net sales (credit minus debit) posted to the sales account in a period. */
export function salesIn(journals: Journal[], from: string, to: string): number {
  const m = movements(journals, from, to).get(CODES.SALES);
  return round2(n(m?.credit) - n(m?.debit));
}

/** Cost of the goods sold in a period: debit minus credit on the cost-of-sales account. */
export function cogsIn(journals: Journal[], from: string, to: string): number {
  const m = movements(journals, from, to).get(CODES.COGS);
  return round2(n(m?.debit) - n(m?.credit));
}

/** Operating costs in a period: every expense account except cost of sales. */
export function operatingCosts(accounts: Acct[], journals: Journal[], from: string, to: string): number {
  const mv = movements(journals, from, to);
  return round2(accounts
    .filter(a => !a.isGroup && a.type === 'expense' && a.code !== CODES.COGS)
    .reduce((s, a) => {
      const m = mv.get(a.code);
      return s + n(m?.debit) - n(m?.credit);
    }, 0));
}

/** The gross margin over the trailing window, falling back to the whole ledger when the window
 *  holds no sale. `ratio` stays null when there is nothing to measure - the caller must say so
 *  rather than print a number built on an invented margin. */
export function grossMargin(accounts: Acct[], journals: Journal[], asOf: string, days = 90): MarginWindow {
  const to = asOf;
  let from = addDays(asOf, -days);
  let sales = salesIn(journals, from, to);
  let cogs = cogsIn(journals, from, to);
  if (sales <= 0) {
    from = '';
    sales = salesIn(journals, '', to);
    cogs = cogsIn(journals, '', to);
  }
  const ratio = sales > 0 ? (sales - cogs) / sales : null;
  return { from, to, sales, cogs, ratio };
}

/** The month's break-even, as of a day inside it. */
export function monthBreakEven(
  accounts: Acct[],
  journals: Journal[],
  monthStart: string,
  monthEnd: string,
  asOf: string,
  marginDays = 90,
): BreakEven {
  const costs = operatingCosts(accounts, journals, monthStart, monthEnd);
  const margin = grossMargin(accounts, journals, asOf, marginDays);
  const monthSales = salesIn(journals, monthStart, asOf);
  // A margin at or below zero cannot produce a break-even figure: dividing by it gives a negative
  // requirement, which reads as "you need to sell nothing". That is a different problem, and the
  // caller is told the number is unknowable rather than handed a zero.
  const requiredSales = margin.ratio !== null && margin.ratio > 0 ? round2(costs / margin.ratio) : null;
  const gap = requiredSales === null ? null : round2(requiredSales - monthSales);
  const daysLeft = Math.max(0, Math.round((Date.parse(monthEnd) - Date.parse(asOf)) / DAY) + 1);
  const perDay = gap !== null && gap > 0 && daysLeft > 0 ? round2(gap / daysLeft) : 0;
  return {
    monthStart, asOf, monthEnd, costs, margin, requiredSales, monthSales, gap,
    daysLeft, perDay,
    covered: gap !== null && gap <= 0,
  };
}
