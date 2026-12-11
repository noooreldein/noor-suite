import { describe, it, expect } from 'vitest';
import { buildPayroll, grossOf, advanceFor, netOf, payrollJournal, advanceSettlement, leaveBalance, daysBetween, monthOf, inMonth } from '../payroll';

const staff = [
  { id: 'e1', name: 'أحمد', salary: 5000, allowances: 500, deductions: 0 },
  { id: 'e2', name: 'منى', salary: 8000, allowances: 0, deductions: 250 },
  { id: 'e3', name: 'سيد', salary: 4000, allowances: 300, deductions: 100 },
];
const advances = [{ id: 'a1', employeeId: 'e1', amount: 1000, remaining: 1000, date: '2026-01-02' }];

describe('payroll', () => {
  it('computes gross per employee', () => {
    expect(grossOf(staff[0])).toBe(5500);
    expect(grossOf(staff[1])).toBe(7750);
    expect(grossOf(staff[2])).toBe(4200);
  });

  it('recovers an open advance without letting net go negative', () => {
    expect(advanceFor(staff[0], advances)).toBe(1000);
    expect(netOf(staff[0], 1000)).toBe(4500);
    expect(advanceFor(staff[2], [{ id: 'x', employeeId: 'e3', remaining: 99999 }])).toBe(4200);
    expect(netOf(staff[2], 4200)).toBe(0);
  });

  it('builds a run whose total matches a hand calculation', () => {
    const run = buildPayroll(staff, advances);
    // 5500-1000 + 7750 + 4200
    expect(run.lines.map(l => l.net)).toEqual([4500, 7750, 4200]);
    expect(run.total).toBe(16450);
    expect(run.gross).toBe(17450);
    expect(run.advances).toBe(1000);
  });

  it('posts one balanced entry to salary expense and cash', () => {
    const run = buildPayroll(staff, advances);
    const jl = payrollJournal(run.lines);
    expect(jl).toEqual([{ code: '5201', debit: 16450, credit: 0 }, { code: '1101', debit: 0, credit: 16450 }]);
    const dr = jl.reduce((s, l) => s + l.debit, 0), cr = jl.reduce((s, l) => s + l.credit, 0);
    expect(dr).toBe(cr);
    expect(payrollJournal([{ employeeId: 'x', name: '', salary: 0, allowances: 0, deductions: 0, advance: 0, net: 0 }])).toEqual([]);
  });

  it('settles advances oldest first and keeps what is left', () => {
    const open = [
      { id: 'a2', employeeId: 'e1', remaining: 300, date: '2026-02-01' },
      { id: 'a1', employeeId: 'e1', remaining: 1000, date: '2026-01-02' },
    ];
    expect(advanceSettlement(open, 'e1', 1100)).toEqual([{ id: 'a1', remaining: 0 }, { id: 'a2', remaining: 200 }]);
    expect(advanceSettlement(open, 'e1', 200)).toEqual([{ id: 'a1', remaining: 800 }]);
  });

  it('drops the leave balance only for approved days', () => {
    const e = { id: 'e1', leaveBalance: 21 };
    const leaves = [
      { employeeId: 'e1', days: 3, status: 'approved' },
      { employeeId: 'e1', days: 2, status: 'pending' },
      { employeeId: 'e2', days: 5, status: 'approved' },
    ];
    expect(leaveBalance(e, leaves)).toBe(18);
    expect(leaveBalance({ id: 'e9' }, [])).toBe(21);
  });

  it('counts leave days inclusively', () => {
    expect(daysBetween('2026-01-01', '2026-01-03')).toBe(3);
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(1);
    expect(daysBetween('2026-01-03', '2026-01-01')).toBe(0);
  });

  it('reads a month', () => {
    expect(monthOf('2026-01-15')).toBe('2026-01');
    expect(inMonth('2026-01-31', '2026-01')).toBe(true);
    expect(inMonth('2026-02-01', '2026-01')).toBe(false);
  });
});
