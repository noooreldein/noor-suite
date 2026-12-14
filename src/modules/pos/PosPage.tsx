import { differenceTone } from '../../lib/tone';
import { bstock } from '../../lib/branches';
import { matchBarcode, factorOf, unitLabel } from '../../lib/units';
import type { UnitKey } from '../../lib/units';
/** Point of Sale — barcode-ready grid, cashier shifts, cart panel. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store/AppStore';
import * as backend from '../../lib/backend';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { CartPanel } from './CartPanel';
import { initials, money, num, dateOnly, dateTime, CURRENCY } from '../../lib/format';
import { printHTML } from '../../lib/print';

export function PosPage() {
  const { data, settings, add, update, toast, branch } = useStore();
  // units: a carton barcode adds a carton, the item barcode adds a single unit
  const [q, setQ] = useState('');
  const [cart, setCart] = useState<Record<string, { qty: number; unit: UnitKey }>>({});
  const [code, setCode] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);
  const [shiftModal, setShiftModal] = useState<'open' | 'close' | null>(null);
  const [openingCash, setOpeningCash] = useState(0);
  const [countedCash, setCountedCash] = useState(0);

  const activeShift = data.shifts.find((s: any) => !s.closedAt);

  const products = useMemo(
    () => data.products.filter(p => p.name.includes(q) || p.sku.toLowerCase().includes(q.toLowerCase()) || p.category.includes(q)),
    [data.products, q]
  );

  const addToCart = (id: string, unit: UnitKey = 'base') => setCart(c => {
    const cur = c[id];
    // the same product in a different unit replaces the line: one line per item
    if (cur && cur.unit === unit) return { ...c, [id]: { qty: cur.qty + 1, unit } };
    return { ...c, [id]: { qty: (cur?.qty ?? 0) + 1, unit } };
  });
  const setQty = (id: string, qty: number) => setCart(c => {
    const n = { ...c };
    if (qty <= 0) delete n[id]; else n[id] = { qty, unit: c[id]?.unit ?? 'base' };
    return n;
  });
  const setUnit = (id: string, unit: UnitKey) => setCart(c => ({ ...c, [id]: { qty: c[id]?.qty ?? 1, unit } }));

  const todayKey = new Date().toLocaleDateString('sv');
  const todaySales = useMemo(() => data.invoices.filter(i => i.kind === 'sale' && i.date === todayKey), [data.invoices, todayKey]);
  const todayTotal = todaySales.reduce((s, i) => s + i.total, 0);
  const todayPaid = todaySales.filter(i => i.status === 'paid').reduce((s, i) => s + i.total, 0);

  // barcode / SKU scan (works with keyboard-wedge USB scanners and manual entry)
  const scan = () => {
    const v = code.trim().toLowerCase();
    if (!v) return;
    // a pack barcode (the carton) sells one pack; the item's own barcode sells one base unit
    const hit = matchBarcode(data.products, code.trim())
      ?? (() => { const p = data.products.find(x => x.sku.toLowerCase() === v); return p ? { product: p, unit: 'base' as UnitKey } : null; })();
    setCode('');
    if (!hit) return toast(`لا يوجد صنف بالكود "${v}"`, 'err');
    const p = hit.product;
    const need = factorOf(p, hit.unit);
    if (bstock(p, branch) < need) return toast(`${p.name} — الرصيد في الفرع لا يكفي`, 'err');
    addToCart(p.id, hit.unit);
    toast(`+1 ${unitLabel(p, hit.unit)} ${p.name}`);
    codeRef.current?.focus();
  };

  const zReport = () => {
    const items = new Map<string, number>();
    todaySales.forEach(i => (i.items ?? []).forEach((it: any) => items.set(it.name, (items.get(it.name) ?? 0) + it.qty)));
    const top = [...items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    printHTML('تقرير إغلاق اليوم', `
      <h2 style="margin:0">${settings.companyName}</h2>
      <div style="color:#555">تقرير إغلاق اليوم — ${dateOnly(new Date())}</div>
      <table><tr><td>عدد الفواتير</td><td><b>${todaySales.length}</b></td></tr>
        <tr><td>إجمالي المبيعات</td><td><b>${money(todayTotal, CURRENCY)}</b></td></tr>
        <tr><td>محصّلة (مدفوعة)</td><td><b>${money(todayPaid, CURRENCY)}</b></td></tr>
        <tr><td>آجلة (غير مدفوعة)</td><td><b>${money(todayTotal - todayPaid, CURRENCY)}</b></td></tr></table>
      <h3>الأصناف الأكثر بيعاً</h3>
      <table><tr><th>الصنف</th><th>الكمية</th></tr>
        ${top.map(([n, qy]) => `<tr><td>${n}</td><td>${qy}</td></tr>`).join('') || '<tr><td colspan="2">لا مبيعات اليوم</td></tr>'}</table>
      <p style="margin-top:36px;color:#777">التوقيع: ................</p>`);
  };

  const openShift = () => {
    add('shifts', { openedAt: new Date().toISOString(), openingCash, closedAt: null });
    setShiftModal(null);
    toast('تم فتح الوردية بنجاح');
  };

  const shiftSales = useMemo(() => activeShift ? data.invoices.filter((i: any) => i.shiftId === activeShift.id) : [], [data.invoices, activeShift]);
  // the shift record is permanent, so its totals are counted by the database
  // rather than by whatever the browser happens to hold
  const [remoteShift, setRemoteShift] = useState<{ count: number; total: number; cash: number } | null>(null);
  useEffect(() => {
    let alive = true;
    if (!activeShift || backend.getMode() !== 'cloud') { setRemoteShift(null); return; }
    backend.shiftTotals(activeShift.id).then(t => { if (alive) setRemoteShift(t); }).catch(() => {});
    return () => { alive = false; };
  }, [activeShift?.id, data.invoices.length]);
  const shiftCash = remoteShift ? remoteShift.cash : shiftSales.filter((i: any) => (i.paymentMethod ?? 'cash') === 'cash').reduce((s: number, i: any) => s + (i.collected ?? 0), 0);
  // a return is a document in the shift and its total is positive, so summing the documents
  // reported selling the thing that had just been refunded: eight documents, 11,360 in the
  // shift against 10,510 rung on the same screen. The database nets them now, and so does this.
  const isReturn = (i: any) => i.kind === 'return' || i.kind === 'sale_return';
  const shiftTotal = remoteShift ? remoteShift.total : shiftSales.reduce((s: number, i: any) => s + (isReturn(i) ? -i.total : i.total), 0);
  const shiftCount = remoteShift ? remoteShift.count : shiftSales.length;

  const closeShift = async () => {
    // the server closes the shift: it locks the row, counts the documents and
    // refuses a second close, so the number written into the record is the
    // number the database counted — not the one this screen happened to hold
    const res = backend.getMode() === 'cloud'
      ? await backend.shiftClose(activeShift.id, countedCash)
      : null;
    if (res && res.ok === false) {
      toast(res.code === 'already_closed' ? 'الوردية مقفولة بالفعل — افتح وردية جديدة' : (res.msg ?? 'تعذر إغلاق الوردية'), 'err');
      return;
    }
    const expected = res ? Number(res.expected_cash) : (activeShift?.openingCash ?? 0) + shiftCash;
    const diff = res ? Number(res.diff ?? countedCash - expected) : countedCash - expected;
    const finalCount = res ? Number(res.sales_count) : shiftCount;
    const finalTotal = res ? Number(res.sales_total) : shiftTotal;
    if (!res) {
      update('shifts', activeShift.id, {
        closedAt: new Date().toISOString(), salesCount: finalCount, salesTotal: finalTotal,
        expectedCash: expected, countedCash, diff,
      });
    }
    setShiftModal(null);
    setCountedCash(0);
    toast(diff === 0 ? 'تم إغلاق الوردية — العدّ مطابق ' : `تم إغلاق الوردية — فرق ${money(diff, CURRENCY)}`);
    printHTML('تقرير إغلاق الوردية', `
      <h2 style="margin:0">${settings.companyName}</h2>
      <div style="color:#555">إغلاق وردية — ${dateTime(new Date())}</div>
      <table>
        <tr><td>نقدية بداية الوردية</td><td><b>${money(activeShift?.openingCash ?? 0, CURRENCY)}</b></td></tr>
        <tr><td>عدد فواتير الوردية</td><td><b>${finalCount}</b></td></tr>
        <tr><td>إجمالي مبيعات الوردية</td><td><b>${money(finalTotal, CURRENCY)}</b></td></tr>
        <tr><td>نقدية متوقعة بالدرج</td><td><b>${money(expected, CURRENCY)}</b></td></tr>
        <tr><td>النقدية المعدودة فعلياً</td><td><b>${money(countedCash, CURRENCY)}</b></td></tr>
        <tr><td><b>الفرق</b></td><td><b>${money(diff, CURRENCY)}</b></td></tr>
      </table>
      <p style="margin-top:36px;color:#777">توقيع الكاشير: ................ &nbsp;&nbsp; توقيع المسؤول: ................</p>`);
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 18 }}>
      <div>
        {/* shift bar */}
        <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          {activeShift
            ? <>
                <Badge tone="green">وردية مفتوحة — نقدية البداية {money(activeShift.openingCash, CURRENCY)}</Badge>
                <Badge tone="primary">فواتير الوردية: {shiftSales.length} ({money(shiftTotal, CURRENCY)})</Badge>
                <Button size="sm" variant="outline" onClick={() => setShiftModal('close')}>إغلاق الوردية</Button>
              </>
            : <>
                <Badge tone="amber">لا توجد وردية مفتوحة</Badge>
                <Button size="sm" onClick={() => setShiftModal('open')}>فتح وردية</Button>
              </>}
        </div>

        <div className="row" style={{ gap: 8 }}>
          <input ref={codeRef} style={{ width: 200 }} value={code} placeholder="امسح الباركود ثم Enter..."
            onChange={e => setCode(e.target.value)} onKeyDown={e => e.key === 'Enter' && scan()} autoFocus />
          <input style={{ flex: 1 }} value={q} placeholder="ابحث بالاسم أو الكود..." onChange={e => setQ(e.target.value)} />
          <button className="btn" onClick={zReport} title="تقرير إغلاق اليوم"> إغلاق اليوم</button>
        </div>
        <div style={{ margin: '10px 0', fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>مبيعات اليوم: <b style={{ color: 'var(--primary)' }}>{money(todayTotal, CURRENCY)}</b> ({todaySales.length} فاتورة)
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12, marginTop: 6 }}>
          {products.map(p => (
            <button key={p.id} className="card" style={{ padding: 14, textAlign: 'start', border: '1px solid var(--line)', background: 'var(--card)', color: 'var(--ink)' }}
              disabled={bstock(p, branch) === 0} onClick={() => addToCart(p.id)}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span style={{ width: 34, height: 34, borderRadius: 'var(--r-2)', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>{initials(p.name)}</span>
                {(() => { const bs = bstock(p, branch); return bs === 0 ? <Badge tone="red">نفد في الفرع</Badge> : bs <= p.minStock ? <Badge tone="amber">{bs}</Badge> : <Badge tone="gray">{bs}</Badge>; })()}
              </div>
              <div style={{ fontWeight: 600, fontSize: 'var(--t-xs)', marginTop: 8 }}>{p.name}</div>
              <div className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--primary)' }}>{money(p.price, CURRENCY)}</div>
            </button>
          ))}
          {!products.length && <div className="empty" style={{ gridColumn: '1/-1' }}>لا توجد نتائج</div>}
        </div>
      </div>
      <CartPanel cart={cart} setQty={setQty} setUnit={setUnit} clear={() => setCart({})}
        shiftOpen={!!activeShift} shiftId={activeShift?.id ?? null} />

      {shiftModal === 'open' && (
        <Modal title="فتح وردية كاشير" onClose={() => setShiftModal(null)} width={420}>
          <p style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>افتح وردية قبل بدء البيع — تُسجَّل جميع فواتير نقطة البيع على الوردية.</p>
          <label className="field">النقدية في بداية الوردية (الدرج)</label>
          <input type="number" min={0} value={openingCash} onChange={e => setOpeningCash(Number(e.target.value) || 0)} />
          <div className="modal-actions">
            <Button variant="outline" onClick={() => setShiftModal(null)}>إلغاء</Button>
            <Button onClick={openShift}>فتح الوردية</Button>
          </div>
        </Modal>
      )}
      {shiftModal === 'close' && activeShift && (
        <Modal title="إغلاق الوردية" onClose={() => setShiftModal(null)} width={440}>
          <table style={{ width: '100%', fontSize: 'var(--t-sm)' }}>
            <tr><td>نقدية بداية الوردية</td><td><b>{money(activeShift.openingCash, CURRENCY)}</b></td></tr>
            <tr><td>عدد الفواتير</td><td><b>{shiftSales.length}</b></td></tr>
            <tr><td>إجمالي المبيعات</td><td><b>{money(shiftTotal, CURRENCY)}</b></td></tr>
            <tr><td><b>النقدية المتوقعة بالدرج</b></td><td><b style={{ color: 'var(--primary)' }}>{money((activeShift.openingCash ?? 0) + shiftCash, CURRENCY)}</b></td></tr>
          </table>
          <label className="field">النقدية المعدودة فعلياً</label>
          <input type="number" min={0} value={countedCash} onChange={e => setCountedCash(Number(e.target.value) || 0)} />
          {countedCash > 0 && (
            <p style={{ fontSize: 'var(--t-xs)', marginTop: 8 }}>الفرق: <b style={{ color: differenceTone(countedCash - ((activeShift.openingCash ?? 0) + shiftCash)) }}>
                {money(countedCash - ((activeShift.openingCash ?? 0) + shiftCash), CURRENCY)}</b>
            </p>
          )}
          <div className="modal-actions">
            <Button variant="outline" onClick={() => setShiftModal(null)}>إلغاء</Button>
            <Button onClick={closeShift}>إغلاق + طباعة التقرير</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
