/** Payroll — one monthly run, advances recovered from the salary, leave
 *  balances, and an Arabic payslip per employee. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Table } from '../../components/ui/Table';
import { DateField } from '../../components/ui/DateField';
import { money, num, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { printHTML } from '../../lib/print';
import { useOrg } from '../../org/Org';
import { canDo, MANAGER_UP } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import {
  buildPayroll, advanceSettlement, leaveBalance, daysBetween, monthOf,
  LEAVE_TYPES, SALARY_ACCOUNT, reversalJournal,
} from '../../lib/payroll';

export function PayrollPanel() {
  const { data, add, update, toast, cashBlocked } = useStore();
  const { org } = useOrg();
  const allowed = canDo((org?.role ?? null) as Role | null, MANAGER_UP);
  const cur = data.settings?.currency ?? 'ج.م';

  const [month, setMonth] = useState(monthOf());
  // paid now from cash or bank, or accrued as a liability when the month is
  // run before the money leaves (the usual case for a small business)
  const [payFrom, setPayFrom] = useState<'1101' | '1102' | '2101'>('1101');
  const [advForm, setAdvForm] = useState<{ employeeId: string; amount: number } | null>(null);
  const [leaveForm, setLeaveForm] = useState<{ employeeId: string; type: string; from: string; to: string } | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);

  const openAdvances = useMemo(() => data.advances.filter((a: any) => Number(a.remaining) > 0), [data.advances]);
  const run = useMemo(
    () => buildPayroll(data.employees, openAdvances, { month, leaves: data.leaves }),
    [data.employees, openAdvances, month, data.leaves]);
  // a cancelled month can be run again; a live one cannot be run twice
  const existing = data.payrollRuns.find((r: any) => r.month === month && !r.cancelledAt);

  const payslip = (line: any, monthLabel: string) => {
    printHTML('قسيمة راتب', `
      <h1>${data.settings?.companyName ?? ''}</h1>
      <div class="muted">قسيمة راتب — شهر ${monthLabel}</div>
      <table><tbody>
        <tr><td>الاسم</td><td>${line.name}</td></tr>
        <tr><td>الراتب الأساسي</td><td>${money(line.salary, CURRENCY)} ${cur}</td></tr>
        <tr><td>البدلات</td><td>${money(line.allowances, CURRENCY)} ${cur}</td></tr>
        <tr><td>خصم ثابت</td><td>${money(line.deductions, CURRENCY)} ${cur}</td></tr>
        <tr><td>سداد سلفة</td><td>${money(line.advance, CURRENCY)} ${cur}</td></tr>
        <tr><td><b>الصافي</b></td><td><b>${money(line.net, CURRENCY)} ${cur}</b></td></tr>
      </tbody></table>`);
  };

  const doRun = () => {
    if (!allowed) return toast('المرتبات للمالك أو المدير فقط', 'err');
    if (!run.lines.length) return toast('لا يوجد موظفون', 'err');
    if (existing) return toast('مرتب الشهر ده اتشغّل قبل كده', 'err');
    const jl = [{ code: SALARY_ACCOUNT, debit: run.total, credit: 0 }, { code: payFrom, debit: 0, credit: run.total }];
    if (cashBlocked(jl)) return;
    add('payrollRuns', {
      month, date: today(), lines: run.lines, total: run.total, gross: run.gross, advances: run.advances,
      paidFrom: payFrom, journalAccount: SALARY_ACCOUNT,
    });
    add('journals', { date: today(), note: `مرتبات شهر ${month}`, source: 'manual', lines: jl });
    // recover the advances this run carried
    run.lines.filter(l => l.advance > 0).forEach(l => {
      advanceSettlement(openAdvances, l.employeeId, l.advance).forEach(s => update('advances', s.id, { remaining: s.remaining }));
    });
    toast(`تم تشغيل مرتب ${month} — الصافي ${money(run.total, CURRENCY)} ${cur} ✓`);
  };

  /** Undo a posted month: a mirror-image entry puts the money back, the run is
   *  marked cancelled (never deleted), the month becomes runnable again, and the
   *  cancellation is written to the activity log. A cancelled run cannot be
   *  cancelled twice. */
  const cancelRun = (r: any) => {
    if (!allowed) return toast('إلغاء المرتب للمالك أو المدير فقط', 'err');
    if (r.cancelledAt) return toast('الشهر ده ملغي بالفعل', 'err');
    const jl = reversalJournal(r);
    add('journals', { date: today(), note: `إلغاء مرتبات شهر ${r.month}`, source: 'manual', ref: r.id, lines: jl });
    update('payrollRuns', r.id, { cancelledAt: new Date().toISOString(), cancelledBy: org?.role ?? 'owner', reversalRef: r.id });
    add('activity', {
      kind: 'payroll.cancel', ref: r.id, month: r.month, total: r.total,
      by: org?.role ?? 'owner', at: new Date().toISOString(),
      text: `إلغاء مرتبات شهر ${r.month} بمبلغ ${money(r.total, CURRENCY)} ${cur}`,
    });
    // give back whatever the run had recovered from advances
    (r.lines ?? []).filter((l: any) => Number(l.advance) > 0).forEach((l: any) => {
      const rows = data.advances.filter((a: any) => a.employeeId === l.employeeId);
      const open = rows.reduce((m: any, a: any) => (Number(a.remaining) > Number(m.remaining) ? a : m), rows[0] ?? null);
      if (open) update('advances', open.id, { remaining: Number(open.remaining) + Number(l.advance) });
    });
    setCancelId(null);
    toast(`تم إلغاء مرتب ${r.month} — القيد العكسي اتسجل ✓`);
  };

  if (!allowed) {
    return <div className="card"><div className="card-body"><p>المرتبات والسلف للمالك أو المدير فقط.</p></div></div>;
  }

  return (
    <>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="card-head"><h3>تشغيل مرتب شهر</h3></div>
        <div className="card-body">
          <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 10 }}>
            <div>
              <label className="field">الشهر</label>
              <input type="month" value={month} onChange={e => setMonth(e.target.value || monthOf())} />
            </div>
            <div>
              <label className="field">الدفع من</label>
              <select value={payFrom} onChange={e => setPayFrom(e.target.value as any)}>
                <option value="1101">الصندوق (نقدية)</option>
                <option value="1102">البنك</option>
                <option value="2101">استحقاق (يتسجل كمستحق على الشركة)</option>
              </select>
            </div>
            <Button onClick={doRun} disabled={!!existing}>{existing ? 'تم تشغيل الشهر ✓' : 'تشغيل المرتب'}</Button>
            <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>
              الصافي {money(run.total, CURRENCY)} {cur} — منها سلف {money(run.advances, CURRENCY)} {cur}
            </div>
          </div>
          <Table cols={['الموظف', 'الأساسي', 'بدلات', 'خصم', 'سلفة', 'بدون راتب', 'الصافي', '']} rows={run.lines} empty="لا موظفين"
            render={(l: any) => [
              <b key="n">{l.name}</b>,
              <span key="s" className="mono">{money(l.salary, CURRENCY)}</span>,
              <span key="a" className="mono">{money(l.allowances, CURRENCY)}</span>,
              <span key="d" className="mono">{money(l.deductions, CURRENCY)}</span>,
              <span key="v" className="mono">{money(l.advance, CURRENCY)}</span>,
              <span key="u" className="mono">{money(l.unpaid ?? 0, CURRENCY)}</span>,
              <b key="t" className="mono">{money(l.net, CURRENCY)}</b>,
              <Button key="p" size="sm" variant="outline" onClick={() => payslip(l, month)}>قسيمة</Button>,
            ]} />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <div className="card-head"><h3>أشهر اتصرفت</h3></div>
        <div className="card-body">
          <Table cols={['الشهر', 'الصافي', 'الحالة', '']} rows={[...data.payrollRuns].sort((a: any, b: any) => (a.month < b.month ? 1 : -1))} empty="لا مرتبات اتصرفت بعد"
            render={(r: any) => [
              <b key="m" className="mono">{r.month}</b>,
              <span key="t" className="mono">{money(r.total, CURRENCY)}</span>,
              r.cancelledAt ? <Badge key="s" tone="red">ملغي</Badge> : <Badge key="s" tone="green">مصروف ✓</Badge>,
              r.cancelledAt
                ? <span key="x" className="muted" style={{ fontSize: 'var(--t-xs)' }}>اتلغى — الشهر متاح للتشغيل تاني</span>
                : <Button key="x" size="sm" variant="danger" onClick={() => setCancelId(r.id)}>إلغاء الشهر</Button>,
            ]} />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <div className="card-head"><h3>السلف</h3><Button size="sm" onClick={() => setAdvForm({ employeeId: data.employees[0]?.id ?? '', amount: 0 })}>+ سلفة</Button></div>
        <div className="card-body">
          <Table cols={['الموظف', 'التاريخ', 'المبلغ', 'المتبقي', '']} rows={[...data.advances].sort((a: any, b: any) => (a.date < b.date ? 1 : -1))} empty="لا سلف"
            render={(a: any) => [
              data.employees.find((e: any) => e.id === a.employeeId)?.name ?? '—',
              <span key="d" className="mono">{a.date}</span>,
              <span key="m" className="mono">{money(a.amount, CURRENCY)}</span>,
              Number(a.remaining) > 0
                ? <Badge key="r" tone="amber">متبقي {money(a.remaining, CURRENCY)}</Badge>
                : <Badge key="r" tone="green">مسددة ✓</Badge>,
              <span key="x" />,
            ]} />
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>الإجازات</h3><Button size="sm" onClick={() => setLeaveForm({ employeeId: data.employees[0]?.id ?? '', type: LEAVE_TYPES[0], from: today(), to: today() })}>+ طلب إجازة</Button></div>
        <div className="card-body">
          <Table cols={['الموظف', 'النوع', 'من', 'إلى', 'أيام', 'الحالة', 'الرصيد', '']} rows={[...data.leaves].sort((a: any, b: any) => (a.from < b.from ? 1 : -1))} empty="لا طلبات إجازة"
            render={(l: any) => {
              const emp = data.employees.find((e: any) => e.id === l.employeeId);
              return [
                emp?.name ?? '—',
                l.type,
                <span key="f" className="mono">{l.from}</span>,
                <span key="t" className="mono">{l.to}</span>,
                <span key="d" className="mono">{l.days}</span>,
                l.status === 'approved' ? <Badge key="s" tone="green">معتمدة ✓</Badge>
                  : l.status === 'rejected' ? <Badge key="s" tone="red">مرفوضة</Badge>
                  : <Badge key="s" tone="amber">بانتظار الموافقة</Badge>,
                <span key="b" className="mono">{emp ? leaveBalance(emp, data.leaves) : '—'}</span>,
                l.status === 'pending'
                  ? <div key="a" className="row">
                      <Button size="sm" onClick={() => { update('leaves', l.id, { status: 'approved', approvedAt: new Date().toISOString() }); toast('تم اعتماد الإجازة ✓'); }}>موافقة</Button>
                      <Button size="sm" variant="danger" onClick={() => update('leaves', l.id, { status: 'rejected' })}>رفض</Button>
                    </div>
                  : <span key="a" />,
              ];
            }} />
        </div>
      </div>

      {cancelId && (() => {
        const r = data.payrollRuns.find((x: any) => x.id === cancelId);
        return (
          <Modal title={`إلغاء مرتب ${r?.month ?? ''}`} onClose={() => setCancelId(null)} width={460}>
            <p>هيتسجل قيد عكسي بمبلغ {money(r?.total ?? 0, CURRENCY)} {cur}، والشهر يرجع قابل للتشغيل تاني. الأمر ده بيتسجل في سجل النشاط.</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setCancelId(null)}>رجوع</Button>
              <Button variant="danger" onClick={() => r && cancelRun(r)}>تأكيد الإلغاء</Button>
            </div>
          </Modal>
        );
      })()}

      {advForm && (
        <Modal title="سلفة جديدة" onClose={() => setAdvForm(null)} width={420}>
          <label className="field">الموظف</label>
          <select value={advForm.employeeId} onChange={e => setAdvForm({ ...advForm, employeeId: e.target.value })}>
            {data.employees.map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <label className="field">المبلغ</label>
          <input type="number" value={advForm.amount || ''} onChange={e => setAdvForm({ ...advForm, amount: Number(e.target.value) || 0 })} />
          <div className="modal-actions">
            <Button variant="outline" onClick={() => setAdvForm(null)}>إلغاء</Button>
            <Button onClick={() => {
              if (!advForm.amount || advForm.amount <= 0) return toast('أدخل مبلغ صحيح', 'err');
              add('advances', { employeeId: advForm.employeeId, amount: advForm.amount, remaining: advForm.amount, date: today() });
              add('journals', { date: today(), note: 'سلفة موظف', source: 'manual', lines: [
                { code: '1105', debit: advForm.amount, credit: 0 }, { code: payFrom, debit: 0, credit: advForm.amount },
              ] });
              toast('تم تسجيل السلفة ✓'); setAdvForm(null);
            }}>حفظ</Button>
          </div>
        </Modal>
      )}

      {leaveForm && (
        <Modal title="طلب إجازة" onClose={() => setLeaveForm(null)} width={420}>
          <label className="field">الموظف</label>
          <select value={leaveForm.employeeId} onChange={e => setLeaveForm({ ...leaveForm, employeeId: e.target.value })}>
            {data.employees.map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <label className="field">النوع</label>
          <select value={leaveForm.type} onChange={e => setLeaveForm({ ...leaveForm, type: e.target.value })}>
            {LEAVE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <div className="form-grid">
            <div><label className="field">من</label><DateField value={leaveForm.from} onChange={(iso) => setLeaveForm({ ...leaveForm, from: iso })} /></div>
            <div><label className="field">إلى</label><DateField value={leaveForm.to} onChange={(iso) => setLeaveForm({ ...leaveForm, to: iso })} /></div>
          </div>
          <p className="muted" style={{ fontSize: 'var(--t-xs)' }}>الأيام: {daysBetween(leaveForm.from, leaveForm.to)}</p>
          <div className="modal-actions">
            <Button variant="outline" onClick={() => setLeaveForm(null)}>إلغاء</Button>
            <Button onClick={() => {
              const days = daysBetween(leaveForm.from, leaveForm.to);
              if (!days) return toast('تاريخ غير صحيح', 'err');
              add('leaves', { ...leaveForm, days, status: 'pending', requestedAt: new Date().toISOString() });
              toast('تم إرسال الطلب للموافقة ✓'); setLeaveForm(null);
            }}>إرسال</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
