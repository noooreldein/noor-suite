/** Workshop — work orders for one customer: spare parts out of stock, labour
 *  lines, and a delivery that becomes the invoice exactly once. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Table } from '../../components/ui/Table';
import { DateField } from '../../components/ui/DateField';
import { money, num, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { bstock, stockAfter } from '../../lib/branches';
import { saleVatLines } from '../../lib/vat';
import { dueDateFor } from '../../lib/receivables';
import {
  woTotals, woStockOut, woCogs, woInvoiceItems, canDeliver, isClosed,
  nextStatus, WO_STATUS_LABEL, WO_STATUS_TONE, type WoStatus,
} from '../../lib/workshop';

export function WorkOrdersPage() {
  const { data, add, update, remove, toast, branch, runOperation, cashBlocked } = useStore();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const cur = data.settings?.currency ?? 'ج.م';
  const vatRate = data.settings?.vatRate ?? 0;

  const orders = useMemo(
    () => [...data.workOrders].sort((a: any, b: any) => (a.number < b.number ? 1 : -1)),
    [data.workOrders]);

  const advance = (wo: any) => {
    const next = nextStatus(wo);
    if (!next) return;
    if (next === 'delivered') return deliver(wo);
    update('workOrders', wo.id, { status: next });
    toast(`أمر التشغيل #${wo.number} → ${WO_STATUS_LABEL[next as WoStatus]}`);
  };

  /** Delivering: the invoice is built from the same lines, the parts leave stock
   *  once, and the journal is posted. Refuses a second delivery outright. */
  const deliver = (wo: any) => {
    if (!canDeliver(wo)) return toast('الأمر مش جاهز للتسليم أو اتسلّم قبل كده', 'err');
    const t = woTotals(wo.parts ?? [], wo.labor ?? [], vatRate);
    const cogs = woCogs(wo.parts ?? [], id => data.products.find((p: any) => p.id === id)?.cost ?? 0);
    // the work order already computes its own net and VAT: posting the gross here was the one
    // sale path in the product that still put VAT into revenue
    const jl = saleVatLines({ net: t.subtotal, vat: t.vat, collected: t.total, method: 'cash', cogs });
    if (cashBlocked(jl)) return;
    const invId = `inv_${Date.now().toString(36)}`;
    const done = runOperation(() => {
      add('invoices', {
        id: invId, kind: 'sale', partnerId: wo.customerId, date: today(), status: 'paid',
        dueDate: dueDateFor(today(), Number(data.partners.find((p: any) => p.id === wo.customerId)?.paymentTerms ?? 14)),
        items: woInvoiceItems(wo.parts ?? [], wo.labor ?? []),
        total: t.total, vat: t.vat, subtotal: t.subtotal, workOrderId: wo.id,
        note: `أمر تشغيل #${wo.number}`, branchId: branch,
      });
      woStockOut(wo.parts ?? []).forEach(({ productId, qty }) => {
        const p = data.products.find((x: any) => x.id === productId);
        if (!p) return;
        update('products', productId, stockAfter(p, branch, -qty));
        add('stockMoves', { type: 'sale', productId, name: p.name, delta: -qty, ref: invId, branch });
      });
      add('journals', { date: today(), note: `أمر تشغيل #${wo.number}`, ref: invId, source: 'sale', lines: jl });
      update('workOrders', wo.id, { status: 'delivered', invoiceId: invId, deliveredAt: new Date().toISOString(), total: t.total, vat: t.vat, subtotal: t.subtotal });
    });
    done.then(r => { if (r.status === 'applied') toast(`تم التسليم وإصدار الفاتورة #${wo.number} بمبلغ ${money(t.total, CURRENCY)} `); });
  };

  return (
    <>
      <div className="toolbar">
        <div className="grow" />
        <Button onClick={() => setEditing('new')}>+ أمر تشغيل</Button>
      </div>

      <div className="card">
        <Table cols={['رقم', 'العميل', 'الوصف', 'الفني', 'التسليم', 'الإجمالي', 'الحالة', '']}
          rows={orders} empty="لا أوامر تشغيل بعد"
          render={(wo: any) => {
            const t = woTotals(wo.parts ?? [], wo.labor ?? [], vatRate);
            const total = wo.invoiceId ? Number(wo.total ?? t.total) : t.total;
            return [
              <b key="n" className="mono">#{wo.number}</b>,
              data.partners.find((p: any) => p.id === wo.customerId)?.name ?? '—',
              <span key="d" style={{ fontSize: 'var(--t-xs)' }}>{wo.description}</span>,
              wo.technician || '—',
              <span key="e" className="mono">{wo.dueDate}</span>,
              <b key="t" className="mono">{money(total, CURRENCY)}</b>,
              <Badge key="s" tone={WO_STATUS_TONE[(wo.status as WoStatus)] ?? 'gray'}>{WO_STATUS_LABEL[(wo.status as WoStatus)] ?? wo.status}</Badge>,
              <div key="x" className="row">
                {/* outline, not the accent fill: this is one row's next step, and a table with
                    three rows in it was painting three primary buttons beside the header's own.
                    The screen's one filled action is «+ أمر تشغيل». */}
                {!isClosed(wo) && <Button size="sm" variant="outline" onClick={() => advance(wo)}>
                  {wo.status === 'ready' ? 'تسليم وإصدار فاتورة' : wo.status === 'new' ? 'بدء العمل' : 'جاهز'}
                </Button>}
                {wo.invoiceId && <Button size="sm" variant="outline" onClick={() => toast(`الفاتورة ${wo.invoiceId}`)}>الفاتورة </Button>}
                {!isClosed(wo) && <Button size="sm" variant="outline" onClick={() => setEditing(wo.id)}>تعديل</Button>}
                <Button size="sm" variant="danger-quiet" onClick={() => setConfirmId(wo.id)}>حذف</Button>
              </div>,
            ];
          }} />
      </div>

      {editing && <WoForm id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {confirmId && (
        <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setConfirmId(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <h3>تأكيد الحذف</h3>
            <p style={{ color: 'var(--soft)' }}>سيتم حذف أمر التشغيل نهائياً. الفاتورة اللي اتولدت منه مش بتتحذف.</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setConfirmId(null)}>إلغاء</Button>
              <Button variant="danger" onClick={() => { remove('workOrders', confirmId); setConfirmId(null); toast('تم الحذف'); }}>حذف</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function WoForm({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, add, update, toast } = useStore();
  const wo = id ? data.workOrders.find((x: any) => x.id === id) : undefined;
  const customers = data.partners.filter((p: any) => p.type === 'customer');
  const [customerId, setCustomerId] = useState(wo?.customerId ?? customers[0]?.id ?? '');
  const [description, setDescription] = useState(wo?.description ?? '');
  const [technician, setTechnician] = useState(wo?.technician ?? '');
  const [dueDate, setDueDate] = useState(wo?.dueDate ?? today());
  const [parts, setParts] = useState<any[]>(wo?.parts ?? []);
  const [labor, setLabor] = useState<any[]>(wo?.labor ?? []);
  const vatRate = data.settings?.vatRate ?? 0;
  const t = woTotals(parts, labor, vatRate);

  const addPart = () => {
    const p = data.products[0];
    setParts(ps => [...ps, { productId: p?.id ?? '', name: p?.name ?? '', qty: 1, price: p?.price ?? 0, cost: p?.cost ?? 0 }]);
  };

  return (
    <Modal title={id ? `تعديل أمر التشغيل #${wo?.number}` : 'أمر تشغيل جديد'} onClose={onClose} width={720}>
      <div className="form-grid">
        <div>
          <label className="field">العميل</label>
          <select value={customerId} onChange={e => setCustomerId(e.target.value)}>
            {customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div><label className="field">الفني المسؤول</label><input value={technician} onChange={e => setTechnician(e.target.value)} /></div>
        <div><label className="field">تاريخ التسليم</label><DateField value={dueDate} onChange={setDueDate} /></div>
        <div><label className="field">الوصف</label><input value={description} onChange={e => setDescription(e.target.value)} placeholder="مثال: صيانة جهاز أشعة" /></div>
      </div>

      <label className="field">قطع الغيار</label>
      {parts.map((l, i) => (
        <div key={i} className="row" style={{ marginTop: 6 }}>
          <select style={{ flex: 2 }} value={l.productId} onChange={e => {
            const p = data.products.find((x: any) => x.id === e.target.value);
            setParts(ps => ps.map((x, xi) => xi === i ? { ...x, productId: e.target.value, name: p?.name ?? '', price: p?.price ?? 0, cost: p?.cost ?? 0 } : x));
          }}>
            {data.products.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input style={{ width: 70 }} type="number" min={1} value={l.qty} onChange={e => setParts(ps => ps.map((x, xi) => xi === i ? { ...x, qty: Number(e.target.value) || 0 } : x))} />
          <input style={{ width: 90 }} type="number" value={l.price} onChange={e => setParts(ps => ps.map((x, xi) => xi === i ? { ...x, price: Number(e.target.value) || 0 } : x))} />
          <span className="mono" style={{ width: 90, textAlign: 'end' }}>{num(l.qty * l.price)}</span>
          <Button size="sm" variant="danger-quiet" onClick={() => setParts(ps => ps.filter((_, xi) => xi !== i))}>حذف</Button>
        </div>
      ))}
      <Button size="sm" variant="outline" className="mt" onClick={addPart}>+ قطعة</Button>

      <label className="field" style={{ marginTop: 12 }}>أجور العمل</label>
      {labor.map((l, i) => (
        <div key={i} className="row" style={{ marginTop: 6 }}>
          <input style={{ flex: 2 }} value={l.desc} onChange={e => setLabor(ls => ls.map((x, xi) => xi === i ? { ...x, desc: e.target.value } : x))} placeholder="وصف العمل" />
          <input style={{ width: 110 }} type="number" value={l.amount} onChange={e => setLabor(ls => ls.map((x, xi) => xi === i ? { ...x, amount: Number(e.target.value) || 0 } : x))} />
          <Button size="sm" variant="danger-quiet" onClick={() => setLabor(ls => ls.filter((_, xi) => xi !== i))}>حذف</Button>
        </div>
      ))}
      <Button size="sm" variant="outline" className="mt" onClick={() => setLabor(ls => [...ls, { desc: '', amount: 0 }])}>+ أجرة</Button>

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 14, fontWeight: 700 }}>
        <span>قطع {money(t.partsTotal, CURRENCY)} + أجور {money(t.laborTotal, CURRENCY)}</span>
        <span className="mono">ضريبة {money(t.vat, CURRENCY)} — الإجمالي {money(t.total, CURRENCY)}</span>
      </div>

      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={() => {
          if (!customerId) return toast('اختر العميل', 'err');
          if (!description.trim()) return toast('اكتب وصف الشغل', 'err');
          if (!parts.length && !labor.length) return toast('أضف قطعة أو أجرة', 'err');
          const payload = {
            customerId, description, technician, dueDate, parts, labor,
            subtotal: t.subtotal, vat: t.vat, total: t.total,
          };
          if (id) update('workOrders', id, payload);
          else add('workOrders', { ...payload, number: `WO-${Date.now().toString(36).slice(-4).toUpperCase()}`, status: 'new' });
          toast('تم حفظ أمر التشغيل'); onClose();
        }}>حفظ</Button>
      </div>
    </Modal>
  );
}
