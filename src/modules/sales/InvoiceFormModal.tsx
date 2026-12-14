import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { nextInvoiceNo } from '../../lib/invoiceNumber';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { money, num, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { saleVatLines, purchaseVatLines, fromGross } from '../../lib/vat';
import { total as calcTotal } from '../../lib/money';
import { bstock, stockAfter } from '../../lib/branches';
import { dueDateFor } from '../../lib/receivables';
import { packOf, factorOf, priceOf, unitLabel, baseUnitName, toBaseQty, maxSellable } from '../../lib/units';
import type { UnitKey } from '../../lib/units';
import { DateField } from '../../components/ui/DateField';

/** Line-item invoice builder with live stock validation. */
export function InvoiceFormModal({ kind, onClose }: { kind: 'sale' | 'purchase'; onClose: () => void }) {
  const { data, add, update, toast, branch, runOperation, cashBlocked } = useStore();
  const partners = data.partners.filter((p: any) => p.type === (kind === 'sale' ? 'customer' : 'supplier'));
  const products = data.products;

  const [partnerId, setPartnerId] = useState(partners[0]?.id ?? '');
  const [date, setDate] = useState(today());
  const [status, setStatus] = useState<'paid' | 'unpaid'>('paid');
  const [lines, setLines] = useState<{ productId: string; qty: number; unit?: UnitKey }[]>([]);

  const addLine = () => setLines(l => [...l, { productId: products[0]?.id ?? '', qty: 1, unit: 'base' }]);
  const setLine = (i: number, patch: any) => setLines(l => l.map((x, xi) => xi === i ? { ...x, ...patch } : x));

  const resolved = lines.map(l => {
    const p = data.products.find((x: any) => x.id === l.productId)!;
    const unit: UnitKey = l.unit === 'pack' ? 'pack' : 'base';
    const factor = factorOf(p, unit);
    // sale: the unit's own price; purchase: the base cost × how many base units it holds
    const price = kind === 'sale' ? priceOf(p, unit) : (Number(p?.cost) || 0) * factor;
    return {
      ...l, unit, factor, price, name: p?.name ?? '', unitName: unitLabel(p, unit),
      packName: packOf(p)?.name ?? '', baseName: baseUnitName(p), hasPack: !!packOf(p),
      baseQty: toBaseQty(l.qty, factor), stock: maxSellable(bstock(p, branch), factor),
    };
  });
  const total = calcTotal(resolved);

  const submit = () => {
    if (!resolved.length) return toast('أضف صنفاً واحداً على الأقل', 'err');
    if (!partnerId) return toast('اختر الجهة', 'err');
    // A sale cannot go past what the branch holds. The quantity used to be typed
    // freely: the stock was clamped to zero silently while the invoice kept the
    // number, so an invoice for 999 units went out against 35 in stock and the
    // movement log recorded -999 units that were never there.
    if (kind === 'sale') {
      const short = resolved.find(r => r.qty <= 0 || r.qty > r.stock);
      if (short) return toast(`الكمية أكبر من المتاح: ${short.name} — المتاح ${num(short.stock)}`, 'err');
    }
    const cogs = kind === 'sale'
      ? resolved.reduce((sum, r) => {
          const prod = data.products.find((x: any) => x.id === r.productId);
          return sum + r.baseQty * (prod?.cost ?? 0);
        }, 0)
      : 0;
    // The document carries net and VAT apart, and its total is net + VAT and nothing
    // else. The price typed on the line is what the customer pays, so the split comes
    // out of the gross at the company's own rate.
    const money = fromGross(total, Number(data.settings?.vatRate ?? 0));
    const jl = kind === 'sale'
      ? saleVatLines({ net: money.net, vat: money.vat, collected: status === 'paid' ? money.total : 0, method: status === 'paid' ? 'cash' : 'credit', cogs })
      : purchaseVatLines({ net: money.net, vat: money.vat, paid: status === 'paid' ? money.total : 0 });
    if (cashBlocked(jl)) return;
    const done = runOperation(() => {
      const invId = add('invoices', {
      no: nextInvoiceNo(data.invoices, kind, Number(String(date).slice(0, 4)) || new Date().getFullYear()),
      kind, partnerId, date, status, branchId: kind === 'sale' ? branch : undefined,
      // a sale on credit falls due 14 days after issue unless the customer has
      // their own terms (the aging report counts from this date)
      dueDate: kind === 'sale' ? dueDateFor(date, Number(data.partners.find((x: any) => x.id === partnerId)?.paymentTerms ?? 14)) : undefined,
      items: resolved.map(r => ({
        productId: r.productId, name: r.name, qty: r.qty, price: r.price,
        unit: r.unitName, factor: r.factor, baseQty: r.baseQty,
      })),
      subtotal: money.net,
      vat: money.vat,
      total: money.total,
    });
    if (kind === 'sale') {
      resolved.forEach(r => {
        const p = data.products.find((x: any) => x.id === r.productId)!;
        update('products', r.productId, stockAfter(p, branch, -r.baseQty));
        add('stockMoves', { type: 'sale', productId: r.productId, name: r.name, delta: -r.baseQty, ref: invId, branch });
      });
    } else {
      resolved.forEach(r => {
        const p = data.products.find((x: any) => x.id === r.productId)!;
        update('products', r.productId, stockAfter(p, branch, r.baseQty));
        add('stockMoves', { type: 'purchase', productId: r.productId, name: r.name, delta: r.baseQty, ref: invId, branch });
      });
    }
    add('journals', kind === 'sale'
      ? { date, note: 'فاتورة مبيعات', ref: invId, source: 'sale', lines: jl }
      : { date, note: 'فاتورة مشتريات', ref: invId, source: 'purchase', lines: jl });
    });
    done.then(r => { if (r.status === 'applied') toast('تم إصدار الفاتورة'); });
    onClose();
  };

  return (
    <Modal title={kind === 'sale' ? 'فاتورة مبيعات جديدة' : 'فاتورة مشتريات جديدة'} onClose={onClose} width={640}>
      <div className="form-grid">
        <div>
          <label className="field">الجهة</label>
          <select value={partnerId} onChange={e => setPartnerId(e.target.value)}>
            {partners.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className="field">التاريخ</label>
          <DateField value={date} onChange={setDate} />
        </div>
      </div>

      <label className="field">الأصناف</label>
      {resolved.map((l, i) => (
        <div key={i} className="row" style={{ marginTop: 6 }}>
          <select style={{ flex: 2 }} value={l.productId} onChange={e => setLine(i, { productId: e.target.value })}>
            {products.map((p: any) => <option key={p.id} value={p.id}>{p.name} — {money(kind === 'sale' ? p.price : p.cost, CURRENCY)}</option>)}
          </select>
          {l.hasPack && (
            <select style={{ width: 82 }} value={l.unit} onChange={e => setLine(i, { unit: e.target.value as UnitKey })}>
              <option value="base">{l.baseName}</option>
              <option value="pack">{l.packName}</option>
            </select>
          )}
          <input style={{ width: 80 }} type="number" min={1} max={l.stock} value={l.qty}
            onChange={e => setLine(i, { qty: kind === 'sale' ? Math.min(Number(e.target.value) || 0, l.stock) : (Number(e.target.value) || 0) })} />
          <span className="mono" style={{ width: 90, textAlign: 'end' }}>{num(l.qty * l.price)}</span>
          <Button size="sm" variant="danger-quiet" onClick={() => setLines(ls => ls.filter((_, li) => li !== i))}>حذف</Button>
        </div>
      ))}
      <Button size="sm" variant="outline" className="mt" onClick={addLine}>+ صنف</Button>

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 16, fontWeight: 700, fontSize: 'var(--t-md)' }}>
        <span>الإجمالي</span><span className="mono" style={{ color: 'var(--primary)' }}>{money(total, CURRENCY)}</span>
      </div>
      <div className="modal-actions">
        <select style={{ width: 130 }} value={status} onChange={e => setStatus(e.target.value as any)}>
          <option value="paid">مدفوعة</option>
          <option value="unpaid">غير مدفوعة</option>
        </select>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={submit}>إصدار الفاتورة</Button>
      </div>
    </Modal>
  );
}
