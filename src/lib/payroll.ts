/** Payroll: a monthly run per employee, advances recovered from the salary,
 *  leave balances, and one balanced journal entry for the whole run. */
import type { JLine } from './accounting';

export interface PayrollLine {
  employeeId: string;
  name: string;
  salary: number;
  allowances: number;
  deductions: number;
  advance: number;
  /** money off for approved unpaid leave */
  unpaid?: number;
  net: number;
}

export const SALARY_ACCOUNT = '5201'; // الرواتب والأجور
export const CASH_ACCOUNT = '1101';

const n = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round2 = (v: number) => Math.round(v * 100) / 100;

/** 'YYYY-MM' for a date or today. */
export function monthOf(date?: string): string {
  const d = date && /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : new Date().toISOString().slice(0, 7);
  return d;
}

export function inMonth(date: string, month: string): boolean {
  return String(date ?? '').slice(0, 7) === month;
}

/** What an employee is owed before advances: salary + allowances − deductions. */
export function grossOf(e: any): number {
  return round2(n(e?.salary) + n(e?.allowances) - n(e?.deductions));
}

/** How much of an open advance this salary can recover — never more than the
 *  salary can carry, so net pay never goes negative. */
export function advanceFor(e: any, openAdvances: any[]): number {
  const open = openAdvances
    .filter(a => a.employeeId === e?.id && n(a.remaining) > 0)
    .reduce((s, a) => s + n(a.remaining), 0);
  return round2(Math.min(open, Math.max(0, grossOf(e))));
}

export function netOf(e: any, advance = 0): number {
  return round2(Math.max(0, grossOf(e) - n(advance)));
}

/** One payroll run over a set of employees. */
export function buildPayroll(employees: any[], openAdvances: any[], opts: { month?: string; leaves?: any[] } = {}): { lines: PayrollLine[]; total: number; gross: number; advances: number; unpaid: number } {
  const month = opts.month ?? monthOf();
  const lines: PayrollLine[] = employees.map(e0 => {
    const e = employeeAt(e0, month);
    const advance = advanceFor(e, openAdvances);
    const unpaid = unpaidDeduction(e, opts.leaves ?? [], month);
    return {
      employeeId: e.id,
      name: e.name ?? '',
      salary: round2(n(e.salary)),
      allowances: round2(n(e.allowances)),
      deductions: round2(n(e.deductions)),
      advance,
      unpaid,
      net: round2(Math.max(0, grossOf(e) - advance - unpaid)),
    };
  });
  return {
    lines,
    total: round2(lines.reduce((s, l) => s + l.net, 0)),
    gross: round2(lines.reduce((s, l) => s + grossOf(l), 0)),
    advances: round2(lines.reduce((s, l) => s + l.advance, 0)),
    unpaid: round2(lines.reduce((s, l) => s + (l.unpaid ?? 0), 0)),
  };
}

/** The single balanced entry a payroll run posts: salary expense against the
 *  cash box (or the bank). Always balanced to the cent. */
export function payrollJournal(lines: PayrollLine[], opts: { cash?: string; date?: string } = {}): JLine[] {
  const total = round2(lines.reduce((s, l) => s + l.net, 0));
  if (total <= 0) return [];
  return [
    { code: SALARY_ACCOUNT, debit: total, credit: 0 },
    { code: opts.cash ?? CASH_ACCOUNT, debit: 0, credit: total },
  ];
}

/** Advance rows still open after a run recovered `paid` for this employee. */
export function advanceSettlement(openAdvances: any[], employeeId: string, paid: number): { id: string; remaining: number }[] {
  let left = round2(paid);
  const out: { id: string; remaining: number }[] = [];
  openAdvances
    .filter(a => a.employeeId === employeeId && n(a.remaining) > 0)
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')))
    .forEach(a => {
      if (left <= 0) return;
      const take = Math.min(n(a.remaining), left);
      left = round2(left - take);
      out.push({ id: a.id, remaining: round2(n(a.remaining) - take) });
    });
  return out;
}

/** Leave balance: the employee's entitlement minus the days of every approved
 *  request. Pending and rejected requests never touch it. */
export function leaveBalance(employee: any, leaves: any[]): number {
  const base = n(employee?.leaveBalance ?? 21);
  const used = leaves
    .filter(l => l.employeeId === employee?.id && l.status === 'approved')
    .reduce((s, l) => s + n(l.days), 0);
  return round2(base - used);
}

/** Days between two dates inclusive, so 1st→3rd is three days. */
export function daysBetween(from: string, to: string): number {
  if (!from || !to) return 0;
  const a = new Date(from + 'T00:00:00').getTime();
  const b = new Date(to + 'T00:00:00').getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
}

export const LEAVE_TYPES = ['سنوي', 'مرضي', 'بدون راتب'] as const;
export type LeaveType = typeof LEAVE_TYPES[number];

/** A salary change with the month it takes effect from. The monthly run for a
 *  month uses the revision in force that month, so a raise entered today does
 *  not rewrite a month that was already paid. */
export interface SalaryRevision { from: string; salary: number; allowances: number; deductions: number }

/** The employee as they stood in `month` ('YYYY-MM'). No history = today's
 *  figures, which is exactly how every existing employee behaves. */
export function employeeAt(e: any, month: string): any {
  const history: SalaryRevision[] = Array.isArray(e?.salaryHistory) ? e.salaryHistory : [];
  const applicable = history
    .filter(r => String(r.from ?? '').slice(0, 7) <= month)
    .sort((a, b) => String(a.from).localeCompare(String(b.from)));
  const rev = applicable[applicable.length - 1];
  if (!rev) return e;
  return { ...e, salary: rev.salary, allowances: rev.allowances, deductions: rev.deductions };
}

/** Approved unpaid leave days in a month — the only leave that costs money. */
export function unpaidLeaveDays(employeeId: string, leaves: any[], month: string): number {
  return round2(leaves
    .filter(l => l.employeeId === employeeId && l.status === 'approved' && l.type === 'بدون راتب'
      && String(l.from ?? '').slice(0, 7) === month)
    .reduce((s, l) => s + n(l.days), 0));
}

/** Money off for unpaid leave: one day is 1/30 of the basic salary. */
export function unpaidDeduction(employee: any, leaves: any[], month: string): number {
  const days = unpaidLeaveDays(employee?.id, leaves, month);
  if (!days) return 0;
  return round2(Math.min(grossOf(employee), days * (n(employee?.salary) / 30)));
}

/** The reversing entry for a payroll run: what left the account comes back,
 *  and the salary expense is credited away. Always balanced. */
export function reversalJournal(run: any): JLine[] {
  const total = round2(n(run?.total));
  if (total <= 0) return [];
  return [
    { code: String(run?.paidFrom ?? CASH_ACCOUNT), debit: total, credit: 0 },
    { code: SALARY_ACCOUNT, debit: 0, credit: total },
  ];
}
