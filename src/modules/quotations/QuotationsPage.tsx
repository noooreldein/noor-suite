/** Quotations — staff only, from a service request, with a real tax line.
 *  Rows live in the ported ns_quotations table as columns (see PORTED in
 *  lib/backend.ts), so a quotation is one object with one shape. */
import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { useOrg, activeRole } from '../../org/Org';
import { ROLE_LABEL } from '../../lib/permissions';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { fmtDate } from '../../lib/dates';
import { money } from '../../lib/format';
import * as backend from '../../lib/backend';

const VAT = 14;

/** The status a reader sees. The table used to print the raw enum — `draft`, `sent`,
 *  `approved`, `rejected` in Latin lowercase — in a column of an Arabic table, which tells
 *  the reader in one glance that nobody finished the screen. The purchases table already
 *  reads «مدفوعة» and «غير مدفوعة»; this is the same idea for the same kind of column. */
const QUOTE_STATUS: Record<string, { label: string; tone: 'green' | 'red' | 'gray' | 'amber' }> = {
  draft: { label: 'مسودة', tone: 'gray' },
  sent: { label: 'مُرسل للعميل', tone: 'amber' },
  approved: { label: 'معتمد', tone: 'green' },
  rejected: { label: 'مرفوض', tone: 'red' },
  invoiced: { label: 'تم إصدار فاتورة', tone: 'green' },
};
const statusOf = (s: string) => QUOTE_STATUS[s] ?? { label: s, tone: 'gray' as const };



export function QuotationsPage() {
  const { data, append, update, remove, toast } = useStore();
  const { org } = useOrg();
  const role = activeRole();
  // null role is local mode (no workspace loaded), where every other screen is unrestricted:
  // NAV_ROLES says null = unrestricted. Reading it as "not staff" locked the demo's owner out
  // of creating a quotation on the one screen that asked.
  const staff = role === null || role === 'owner' || role === 'manager';
  const roleLabel = role ? ROLE_LABEL[role] : 'بدون مساحة عمل';
  const [open, setOpen] = useState(false);
  const [customer, setCustomer] = useState('');
  const [serviceRequest, setServiceRequest] = useState('');
  const [lines, setLines] = useState<{ name: string; qty: number; price: number }[]>([{ name: '', qty: 1, price: 0 }]);

  const quotes: any[] = (data as any).quotations ?? [];
  const subtotal = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.price) || 0), 0);
  const tax = Math.round(subtotal * VAT) / 100;
  const total = Math.round((subtotal + tax) * 100) / 100;

  const save = async () => {
    const named = lines.filter(l => l.name.trim());
    if (!customer.trim() || !named.length) { toast('العميل والبنود مطلوبين', 'err'); return; }
    if (!org?.id) { toast('لا توجد شركة مفتوحة', 'err'); return; }
    const row = await backend.createQuotation({
      orgId: org.id, customer: customer.trim(), items: named,
      serviceRequest: serviceRequest.trim() || undefined, vat: VAT,
    });
    if (!row) { toast('تعذر إنشاء عرض السعر — الموظفون فقط', 'err'); return; }
    append('quotations' as any, {
      id: row.id, owner_name: row.owner_name, reference: row.reference,
      service_request_id: row.service_request_id, items: row.items,
      subtotal: Number(row.subtotal), tax_rate: Number(row.tax_rate),
      tax_amount: Number(row.tax_amount), total: Number(row.total),
      currency: row.currency, status: row.status, revision: row.revision,
      history: row.history, created_date: row.created_date,
    });
    setOpen(false); setCustomer(''); setServiceRequest(''); setLines([{ name: '', qty: 1, price: 0 }]);
    toast('تم حفظ عرض السعر');
  };

  return (
    <>
      <div className="toolbar">
        <span className="badge b-gray">{quotes.length} عرض سعر</span>
        <div className="grow" />
        {staff
          ? <Button onClick={() => setOpen(true)}>+ عرض سعر</Button>
          : (
            /* A limit that names neither the role that can act nor the role you hold is a wall
               with no door: the page said «الإنشاء للموظفين فقط» to the owner of the company,
               who is staff and still could not create one. */
            <span className="badge b-amber" title="عروض الأسعار ينشئها المالك أو المدير">
              الإنشاء للمالك أو المدير — دورك الحالي: {roleLabel}
            </span>
          )}
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>المرجع</th><th>العميل</th><th>التاريخ</th><th>قبل الضريبة</th><th>الضريبة</th><th>الإجمالي</th><th>الحالة</th><th></th></tr>
          </thead>
          <tbody>
            {quotes.map(q => (
              <tr key={q.id}>
                <td className="mono">{q.reference}</td>
                <td>{q.owner_name}</td>
                <td className="mono">{fmtDate((q.created_date || q.createdAt || '').slice(0, 10))}</td>
                <td className="mono">{money(q.subtotal, null)}</td>
                <td className="mono">{money(q.tax_amount, null)}</td>
                <td className="mono"><b>{money(q.total, null)}</b></td>
                <td><Badge tone={statusOf(q.status).tone}>{statusOf(q.status).label}</Badge></td>
                <td>
                  {staff && q.status === 'draft' && (
                    <Button size="sm" variant="outline" onClick={() => update('quotations' as any, q.id, { status: 'sent' })}>إرسال</Button>
                  )}
                  {/* outline, not a red fill on every row: a destructive action repeated down
                      the page stops reading as destructive and starts reading as decoration */}
                  {staff && <Button size="sm" variant="outline" onClick={() => remove('quotations' as any, q.id)}>حذف</Button>}
                </td>
              </tr>
            ))}
            {!quotes.length && (
              <tr><td colSpan={8} className="empty">
                {staff
                  ? 'مفيش عروض أسعار بعد. أول عرض بيتعمل من «+ عرض سعر» فوق، وبيمشي على العميل بالسعر قبل الضريبة والضريبة مع بعض.'
                  : `مفيش عروض أسعار بعد، وإنشاؤها متاح للمالك أو المدير. دورك الحالي ${roleLabel} — كلّم المالك لو محتاج تنشئ واحد.`}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (
        <Modal title="عرض سعر جديد" onClose={() => setOpen(false)}>
          <label>العميل</label>
          <input value={customer} onChange={e => setCustomer(e.target.value)} placeholder="اسم العميل" />
          <label>طلب الخدمة (اختياري)</label>
          <input value={serviceRequest} onChange={e => setServiceRequest(e.target.value)} placeholder="رقم طلب الخدمة" />
          <label>البنود</label>
          {lines.map((l, i) => (
            <div className="row" key={i} style={{ gap: 6, marginBottom: 6 }}>
              <input style={{ flex: 2 }} value={l.name} placeholder="البند"
                onChange={e => setLines(ls => ls.map((x, k) => k === i ? { ...x, name: e.target.value } : x))} />
              <input style={{ flex: 1 }} type="number" value={l.qty}
                onChange={e => setLines(ls => ls.map((x, k) => k === i ? { ...x, qty: Number(e.target.value) } : x))} />
              <input style={{ flex: 1 }} type="number" value={l.price}
                onChange={e => setLines(ls => ls.map((x, k) => k === i ? { ...x, price: Number(e.target.value) } : x))} />
            </div>
          ))}
          <Button size="sm" variant="outline" onClick={() => setLines(ls => [...ls, { name: '', qty: 1, price: 0 }])}>+ بند</Button>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
            <span>قبل الضريبة: <b className="mono">{subtotal.toLocaleString('en-US')}</b></span>
            <span>ضريبة {VAT}%: <b className="mono">{tax.toLocaleString('en-US')}</b></span>
            <span>الإجمالي: <b className="mono">{total.toLocaleString('en-US')}</b></span>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12, gap: 8 }}>
            <Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button>
            <Button onClick={save}>حفظ</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
