import { bstock, stockAfter } from '../../lib/branches';
/** POS cart + checkout flow — multi-payment, shift-bound, stock-move logged. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { nextInvoiceNo } from '../../lib/invoiceNumber';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { total as calcTotal } from '../../lib/money';
import { money, num, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { saleVatLines, fromGross } from '../../lib/vat';
import { dueDateFor } from '../../lib/receivables';
import { packOf, factorOf, priceOf, unitLabel, baseUnitName, toBaseQty, maxSellable } from '../../lib/units';
import type { UnitKey } from '../../lib/units';
import { printHTML } from '../../lib/print';

const METHODS = [
  { key: 'cash', label: 'نقدي' },
  { key: 'card', label: 'بطاقة' },
  { key: 'credit', label: 'آجل' },
] as const;

export function CartPanel({ cart, setQty, setUnit, clear, shiftOpen, shiftId }: {
  cart: Record<string, { qty: number; unit: UnitKey }>;
  setQty: (id: string, qty: number) => void;
  setUnit: (id: string, unit: UnitKey) => void;
  clear: () => void;
  shiftOpen: boolean;
  shiftId: string | null;
}) {
  const { data, add, update, toast, branch, runOperation, cashBlocked } = useStore();
  const [checkout, setCheckout] = useState(false);
  const [partnerId, setPartnerId] = useState('');
  const [discount, setDiscount] = useState(0);
  const [method, setMethod] = useState<'cash' | 'card' | 'credit'>('cash');
  const [collected, setCollected] = useState<number | ''>('');

  // stock is held in base units; a line may be priced and counted in a pack
  const lines = useMemo(() => Object.entries(cart).map(([pid, l]) => {
    const p = data.products.find(x => x.id === pid)!;
    const factor = factorOf(p, l.unit);
    const stockBase = bstock(p, branch);
    const pack = packOf(p);
    return {
      pid, name: p.name, qty: l.qty, unit: l.unit, factor, stockBase,
      price: priceOf(p, l.unit), unitName: unitLabel(p, l.unit),
      baseName: baseUnitName(p), packName: pack?.name ?? '',
      hasPack: !!pack, max: maxSellable(stockBase, factor),
    };
  }), [cart, data.products, branch]);

  const gross = calcTotal(lines);
  const net = Math.max(0, gross - discount);
  const paidNow = collected === '' ? (method === 'credit' ? 0 : net) : Number(collected);
  const change = Math.max(0, paidNow - net);

  const finish = () => {
    if (!lines.length) return;
    const items = lines.map(l => ({
      productId: l.pid, name: l.name, qty: l.qty, price: l.price,
      unit: l.unitName, factor: l.factor, baseQty: toBaseQty(l.qty, l.factor),
    }));
    const status = method === 'credit'
      ? (paidNow > 0 ? 'partial' : 'unpaid')
      : (paidNow >= net ? 'paid' : paidNow > 0 ? 'partial' : 'unpaid');
    const cogs = lines.reduce((sum, l) => {
      const p = data.products.find(x => x.id === l.pid);
      return sum + toBaseQty(l.qty, l.factor) * (p?.cost ?? 0);
    }, 0);
    const split = fromGross(net, Number(data.settings?.vatRate ?? 0));
    const jl = saleVatLines({ net: split.net, vat: split.vat, collected: Math.min(paidNow, split.total), method, cogs });
    if (cashBlocked(jl)) return;
    const done = runOperation(() => {
      const invId = add('invoices', {
      no: nextInvoiceNo(data.invoices, 'sale', new Date().getFullYear()),
      kind: 'sale' as const,
      partnerId: partnerId || data.partners.find(p => p.type === 'customer')?.id || '',
      date: today(),
      items,
      subtotal: split.net,
      vat: split.vat,
      total: split.total,
      status,
      dueDate: dueDateFor(today(), Number(data.partners.find((p: any) => p.id === (partnerId || ''))?.paymentTerms ?? 14)),
      paymentMethod: method,
      collected: method === 'credit' ? paidNow : Math.min(paidNow, net),
      shiftId: shiftId,
      branchId: branch,
    });
    lines.forEach(l => {
      const p = data.products.find(x => x.id === l.pid)!;
      const out = toBaseQty(l.qty, l.factor);
      update('products', l.pid, stockAfter(p, branch, -out));
      add('stockMoves', { type: 'sale', productId: l.pid, name: l.name, delta: -out, ref: invId, branch: branch });
    });
    add('journals', { date: today(), note: `فاتورة نقطة بيع (${METHODS.find(m => m.key === method)?.label})`, ref: invId, source: 'pos', lines: jl });
    });
    setCheckout(false);
    clear();
    done.then(r => { if (r.status === 'applied') toast(status === 'paid' ? 'تم إتمام البيع ' : status === 'partial' ? 'تم البيع — دفعة جزئية مسجلة ' : 'تم البيع آجل — مسجل على العميل'); });
    printHTML('إيصال بيع', `
      <h1>${data.settings.companyName}</h1><div class="muted">إيصال نقطة بيع</div>
      <table><tbody>${items.map(i => `<tr><td>${i.name} ×${i.qty} ${i.unit ?? ''}</td><td>${num(i.qty * i.price)}</td></tr>`).join('')}</tbody></table>
      <div class="tot"><span>الإجمالي</span><span>${money(net, CURRENCY)}</span></div>
      <div class="tot"><span>طريقة الدفع</span><span>${METHODS.find(m => m.key === method)?.label}</span></div>
      ${method !== 'credit' ? `<div class="tot"><span>المحصل</span><span>${money(Math.min(paidNow, net), CURRENCY)}</span></div>
      ${change > 0 ? `<div class="tot"><span>الباقي للعميل</span><span>${money(change, CURRENCY)}</span></div>` : ''}` : ''}
      <p class="muted">شكراً لزيارتكم </p>`);
  };

  return (
    <div className="card" style={{ alignSelf: 'start', position: 'sticky', top: 80 }}>
      <div className="card-head"><h3>سلة البيع</h3><span className="badge b-primary">{lines.length} صنف</span></div>
      <div className="card-body">
        {!shiftOpen && <div className="empty" style={{ color: 'var(--warn)' }}>افتح وردية أولاً لتتمكن من البيع</div>}
        {!lines.length && <div className="empty">السلة فاضغة — امسح باركود أو اضغط على منتج</div>}
        {lines.map(l => (
          <div key={l.pid} className="row" style={{ marginBottom: 10 }}>
            <span style={{ flex: 1, fontSize: 'var(--t-xs)' }}>{l.name}</span>
            {l.hasPack && (
              <select style={{ width: 76 }} value={l.unit} onChange={e => setUnit(l.pid, e.target.value as UnitKey)}>
                <option value="base">{l.baseName}</option>
                <option value="pack">{l.packName}</option>
              </select>
            )}
            <input type="number" style={{ width: 62 }} value={l.qty} min={1} max={l.max}
              onChange={e => setQty(l.pid, Math.min(Number(e.target.value) || 0, l.max))} />
            <span className="mono" style={{ width: 70, textAlign: 'end', fontSize: 'var(--t-xs)' }}>{num(l.qty * l.price)}</span>
            <button className="btn btn-sm btn-danger-quiet" onClick={() => setQty(l.pid, 0)}>حذف</button>
          </div>
        ))}
        {lines.length > 0 && <>
          <div className="row" style={{ justifyContent: 'space-between', fontWeight: 700, borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 6 }}>
            <span>الإجمالي</span><span className="mono">{money(net, CURRENCY)}</span>
          </div>
          <Button className="mt" style={{ width: '100%', justifyContent: 'center' }} disabled={!shiftOpen} onClick={() => setCheckout(true)}>إتمام البيع </Button>
        </>}
      </div>
      {checkout && (
        <Modal title="إتمام البيع" onClose={() => setCheckout(false)} width={440}>
          <label className="field">العميل</label>
          <select value={partnerId} onChange={e => setPartnerId(e.target.value)}>
            <option value="">عميل نقدي</option>
            {data.partners.filter(p => p.type === 'customer').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label className="field">خصم (ج.م)</label>
          <input type="number" min={0} value={discount} onChange={e => setDiscount(Number(e.target.value) || 0)} />
          <label className="field">طريقة الدفع</label>
          <div className="row" style={{ gap: 6 }}>
            {METHODS.map(m => (
              <button key={m.key} className={`chip ${method === m.key ? 'on' : ''}`} onClick={() => { setMethod(m.key); setCollected(''); }}>{m.label}</button>
            ))}
          </div>
          {method !== 'credit' && <>
            <label className="field">المبلغ المحصل (ج.م)</label>
            <input type="number" min={0} value={collected === '' ? net : collected} onChange={e => setCollected(e.target.value === '' ? '' : Number(e.target.value))} />
            {change > 0 && <p style={{ fontSize: 'var(--t-xs)', marginTop: 6 }}>الباقي للعميل: <b>{money(change, CURRENCY)}</b></p>}
          </>}
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 14, fontWeight: 700 }}>
            <span>المطلوب</span><span className="mono">{money(net, CURRENCY)}</span>
          </div>
          <div className="modal-actions">
            <Button variant="outline" onClick={() => setCheckout(false)}>إلغاء</Button>
            <Button onClick={finish}>تأكيد + طباعة</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
