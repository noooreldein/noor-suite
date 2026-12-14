/** Sales return flow — restock items, log moves, negative invoice. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { nextInvoiceNo } from '../../lib/invoiceNumber';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { money, num, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { returnVatLines, fromGross } from '../../lib/vat';
import { stockAfter, MAIN_BRANCH } from '../../lib/branches';
import { lineBaseQty } from '../../lib/units';
import { partnerName } from './SalesPage';

export function ReturnModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const { data, add, update, toast, runOperation, cashBlocked } = useStore();
  const inv = data.invoices.find((i: any) => i.id === invoiceId);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');

  const priorReturns = useMemo(
    () => data.invoices.filter((i: any) => i.kind === 'return' && i.originalId === invoiceId),
    [data.invoices, invoiceId]
  );
  if (!inv) return null;

  const returnedQty = (pid: string) => priorReturns.reduce(
    (s: number, r: any) => s + (r.items?.find((it: any) => it.productId === pid)?.qty ?? 0), 0);
  const lines = (inv.items ?? []).map((it: any) => ({ ...it, max: Math.max(0, it.qty - returnedQty(it.productId)), q: qtys[it.productId] ?? 0 }));
  const total = lines.reduce((s: number, l: any) => s + l.q * l.price, 0);

  const submit = () => {
    const picked = lines.filter((l: any) => l.q > 0);
    if (!picked.length) return toast('حدد الكميات المرتجعة', 'err');
    const cogs = picked.reduce((sum: number, l: any) => {
      const prod = data.products.find((x: any) => x.id === l.productId);
      return sum + lineBaseQty({ qty: l.q, factor: l.factor }) * (prod?.cost ?? 0);
    }, 0);
    // a return reverses both sides: the net comes out of revenue, the VAT out of what is
    // owed to the authority, and the customer is credited with the gross
    const split = fromGross(total, Number(data.settings?.vatRate ?? 0));
    const jl = returnVatLines({ net: split.net, vat: split.vat, cashRefunded: false, cogs });
    if (cashBlocked(jl)) return;
    const done = runOperation(() => {
      const retId = add('invoices', {
      no: nextInvoiceNo(data.invoices, 'return', new Date().getFullYear()),
      kind: 'return', originalId: invoiceId, partnerId: inv.partnerId, date: today(),
      items: picked.map((l: any) => ({ productId: l.productId, name: l.name, qty: l.q, price: l.price })),
      subtotal: -split.net, vat: -split.vat, total: -split.total, status: 'returned', note: reason || 'مرتجع مبيعات',
    });
    picked.forEach((l: any) => {
      const p = data.products.find((x: any) => x.id === l.productId);
      const back = lineBaseQty({ qty: l.q, factor: l.factor });
      if (p) update('products', l.productId, stockAfter(p, inv.branchId || MAIN_BRANCH, back));
      add('stockMoves', { type: 'return', productId: l.productId, name: l.name, delta: back, ref: retId, branch: inv.branchId || MAIN_BRANCH });
    });
    add('journals', { date: today(), note: 'مرتجع مبيعات', ref: retId, source: 'return', lines: jl });
    });
    done.then(r => { if (r.status === 'applied') toast(`تم تسجيل المرتجع (${money(total, CURRENCY)}) والكميات رجعت للمخزون`); });
    onClose();
  };

  return (
    <Modal title="مرتجع مبيعات" onClose={onClose} width={520}>
      {/* the document it belongs to, and who gets the credit: a return is money moving
          away from the sale, so the dialog names what it is undoing before it undoes it */}
      <div style={{ background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--r-2)', padding: '8px 10px', marginBottom: 10, fontSize: 'var(--t-sm)' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span>الفاتورة <b className="mono">{inv.no ?? inv.id}</b></span>
          <b>{partnerName(data, inv.partnerId)}</b>
        </div>
        <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 2 }}>إجمالي الفاتورة {money(inv.total, CURRENCY)} · اترجّع منها قبل كده {money(priorReturns.reduce((s: number, r: any) => s + (r.total ?? 0), 0), CURRENCY)}
        </div>
      </div>
      <table style={{ width: '100%', fontSize: 'var(--t-sm)' }}>
        <thead><tr><th style={{ textAlign: 'start' }}>الصنف</th><th>سعر</th><th>متاح للإرجاع</th><th>كمية المرتجع</th></tr></thead>
        <tbody>
          {lines.map((l: any) => (
            <tr key={l.productId}>
              <td>{l.name}</td>
              <td className="mono">{money(l.price, CURRENCY)}</td>
              <td style={{ textAlign: 'center' }}>{l.max}</td>
              <td style={{ textAlign: 'center' }}>
                {/* empty until someone types: a 0 sitting there reads as a decided value
                    and has to be selected before it can be replaced */}
                <input type="number" style={{ width: 70 }} min={0} max={l.max} placeholder="الكمية"
                  value={qtys[l.productId] === undefined ? '' : qtys[l.productId]}
                  disabled={l.max === 0}
                  onChange={e => setQtys(q => ({ ...q, [l.productId]: Math.min(Number(e.target.value) || 0, l.max) }))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <label className="field">السبب (اختياري)</label>
      <input value={reason} placeholder="مثال: صنف تالف / العميل غيّر رأيه" onChange={e => setReason(e.target.value)} />
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 14, fontWeight: 700 }}>
        <span>قيمة المرتجع</span><span className="mono">{money(total, CURRENCY)}</span>
      </div>
      <p className="muted" style={{ fontSize: 'var(--t-xs)', margin: '4px 0 0' }}>بيتسجل مستند مرتجع بيقلّل اللي على العميل — مش كاش خارج من الدرج. لو رجّعت له فلوس، سجّلها كمصروف من المحاسبة.
      </p>
      {/* money leaving: the safe choice is the filled button, the action that moves the
          balance is the outline one */}
      <div className="modal-actions">
        <Button onClick={onClose}>إلغاء</Button>
        <Button variant="outline" onClick={submit} disabled={total <= 0}>تسجيل المرتجع</Button>
      </div>
    </Modal>
  );
}
