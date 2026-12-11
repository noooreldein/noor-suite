/** Reminders — what the scheduler wrote, with the two things a person needs to
 *  do with one: put it off, or close it. Nothing is deleted: the row keeps who
 *  it was about and when it was dealt with. */
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { fmtDate } from '../../lib/dates';

const KIND_AR: Record<string, string> = { due_soon: 'مستحقة قريبًا', overdue: 'متأخرة' };

export function RemindersPage() {
  const { data, update, toast } = useStore();
  const rows: any[] = ((data as any).reminders ?? []).filter((r: any) => !r.done_at);
  const invoices: any[] = data.invoices ?? [];
  const customerOf = (invoiceId: string) => {
    const inv = invoices.find(i => i.id === invoiceId);
    const partner = inv && data.partners.find(p => p.id === inv.partnerId);
    return partner?.name ?? inv?.id ?? '—';
  };
  const today = new Date().toISOString().slice(0, 10);
  const live = rows.filter(r => !r.snoozed_until || r.snoozed_until <= today);

  const snooze = (id: string, days: number) => {
    const until = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    update('reminders' as any, id, { snoozed_until: until });
    toast(`تم التأجيل إلى ${until}`);
  };

  return (
    <>
      <div className="toolbar">
        <span className="badge b-gray">{live.length} تذكير</span>
        <div className="grow" />
      </div>
      <div className="card">
        <table className="table">
          <thead>
            <tr><th>العميل</th><th>النوع</th><th>الاستحقاق</th><th>كتب في</th><th>مؤجل إلى</th><th></th></tr>
          </thead>
          <tbody>
            {live.map(r => (
              <tr key={r.id}>
                <td>{customerOf(r.invoice_id)}</td>
                <td><Badge tone={r.kind === 'overdue' ? 'red' : 'amber'}>{KIND_AR[r.kind] ?? r.kind}</Badge></td>
                <td className="mono">{fmtDate(r.due_date)}</td>
                <td className="mono">{fmtDate(r.run_for)}</td>
                <td className="mono">{r.snoozed_until ? fmtDate(r.snoozed_until) : '—'}</td>
                <td>
                  <Button size="sm" variant="outline" onClick={() => snooze(r.id, 7)}>تأجيل ٧ أيام</Button>
                  <Button size="sm" variant="outline" onClick={() => update('reminders' as any, r.id, { done_at: new Date().toISOString() })}>تم</Button>
                </td>
              </tr>
            ))}
            {!live.length && <tr><td colSpan={6} className="empty">لا تذكيرات</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
