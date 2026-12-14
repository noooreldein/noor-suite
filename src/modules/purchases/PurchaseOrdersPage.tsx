import { stockAfter } from '../../lib/branches';
import * as backend from '../../lib/backend';
import { enqueue, markAttempt, removeQueued, loadQueue, isStuck, MAX_ATTEMPTS, type QueuedStockDoc } from '../../lib/stockQueue';
import { today, fmtDate } from '../../lib/dates';
/** Procurement — purchase orders + supplier price comparison. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Tabs } from '../../components/ui/Tabs';
import { SearchBox } from '../../components/ui/SearchBox';
import { Table } from '../../components/ui/Table';
import { money, num, CURRENCY } from '../../lib/format';
import { shortId } from '../../lib/id';
import { PurchaseOrder } from '../../types/entities';

import { purchaseVatLines, purchaseReturnVatLines, fromGross } from '../../lib/vat';
import { poLimitOf, poStatusFor, PO_APPROVAL_STATUS, PO_APPROVER_ROLES, receiptStatus, outstandingOf, supplierPrices } from '../../lib/purchases';
import { packOf, factorOf, unitLabel, toBaseQty, baseUnitName } from '../../lib/units';
import type { UnitKey } from '../../lib/units';
import { useOrg } from '../../org/Org';
import { canDo } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import { DateField } from '../../components/ui/DateField';

/** Has this order posted? Received orders have an invoice, stock moves and a journal entry;
 *  cancelled ones were written off on purpose. Neither may be edited or deleted afterwards. */
const locked = (po: any): boolean => po?.status === 'received' || po?.status === 'partially_received' || po?.status === 'cancelled';

const STATUS: Record<string, { label: string; tone: 'gray' | 'blue' | 'green' | 'red' | 'amber' }> = {
  draft: { label: 'مسودة', tone: 'gray' },
  [PO_APPROVAL_STATUS]: { label: 'بانتظار موافقة', tone: 'amber' },
  ordered: { label: 'تم الطلب', tone: 'blue' },
  received: { label: 'مُستلَم', tone: 'green' },
  partially_received: { label: 'مستلَم جزئياً', tone: 'amber' },
  cancelled: { label: 'ملغي', tone: 'red' },
};

export function PurchaseOrdersPage() {
  const { data, add, update, remove, toast, branch, runOperation, cashBlocked, patchMany } = useStore();
  const { org } = useOrg();
  const [tab, setTab] = useState('orders');
  // the company's approval limit: 0 means orders go out as before
  const limitRow = data.companySettings?.[0];
  const limit = poLimitOf(limitRow);
  const [limitDraft, setLimitDraft] = useState<string | null>(null);
  // unset is empty: a 0 in a money field reads as "a limit of zero" no matter what the
  // sentence under it says
  const limitShown = limitDraft ?? (limit > 0 ? String(limit) : '');
  const canApprove = canDo((org?.role ?? null) as Role | null, PO_APPROVER_ROLES as Role[]);
  const saveLimit = () => {
    const v = Math.max(0, Math.round(Number(limitShown) || 0));
    if (!String(limitShown).trim()) { setLimitDraft(null); return toast('اكتب قيمة الحد، أو سيبها فاضية يعني مفيش موافقة مطلوبة'); }
    if (limitRow) update('companySettings', limitRow.id, { poApprovalLimit: v });
    else add('companySettings', { poApprovalLimit: v });
    setLimitDraft(null);
    toast(v > 0 ? `حد الموافقة على المشتريات: ${money(v, CURRENCY)}` : 'أوامر الشراء بقت بتمشي بدون موافقة');
  };
  // draft -> ordered, unless the total is above the limit
  const send = (po: any) => {
    const next = poStatusFor(po.total, limit, 'draft');
    update('purchaseOrders', po.id, { status: next });
    toast(next === PO_APPROVAL_STATUS
      ? `الأمر فوق حد الموافقة (${money(limit, CURRENCY)}) — راح للمدير للموافقة`
      : 'تم إرسال الأمر للمورد');
  };
  const approve = async (po: any) => {
    if (!canApprove) return toast('الموافقة على المشتريات للمدير أو المالك فقط', 'err');
    // An approval that cannot name the person who gave it is not an approval: a role string
    // can never answer «who signed this». No user, no approval.
    const user = await backend.getUser().catch(() => null);
    if (!user?.id) {
      return toast('الموافقة محتاجة مستخدم مسجّل — النسخة التجريبية بدون حساب', 'err');
    }
    update('purchaseOrders', po.id, {
      status: 'ordered',
      approvedById: user.id,
      approvedByName: (user as any).email ?? user.id,
      approvedAt: new Date().toISOString(),
    });
    toast('تمت الموافقة على أمر الشراء');
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [cmpProduct, setCmpProduct] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const suppliers = data.partners.filter(p => p.type === 'supplier');
  const orders = [...data.purchaseOrders].sort((a, b) => (a.date < b.date ? 1 : -1));

  const [receiving, setReceiving] = useState<any | null>(null);
  // A result that is on the screen before the server has agreed is a claim, not a record.
  // While the call is in flight the row says it is saving; if the call fails nothing local is
  // applied and the row says why, so the screen never states something the database refused.
  const [savingId, setSavingId] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<Record<string, string>>({});
  // the document a write is about, kept so a retry sends the SAME id: the server is
  // idempotent on it, which is what makes retrying safe when the first call may have landed
  const [pendingWrite, setPendingWrite] = useState<Record<string, { kind: 'receive' | 'return'; docId: string; lines: { index: number; qty: number }[] }>>({});
  // documents that could not reach the server, kept with the id they were born with so a
  // replay after a reload is the same call and the server answers it as a duplicate
  const [queued, setQueued] = useState<QueuedStockDoc[]>(() => loadQueue());

  /** Send a queued document again — the same id it was born with, so the server answers a
   *  document that already landed as a duplicate instead of moving the stock twice. After a
   *  success the orders are re-read from the server, because the server, not this tab, holds
   *  the received quantities. */
  const replay = async (entry: QueuedStockDoc) => {
    setSavingId(entry.orderId);
    const res = entry.kind === 'receipt'
      ? await backend.saveReceipt(entry.doc as any)
      : await backend.savePurchaseReturn(entry.doc as any);
    setSavingId(null);
    if (!res.ok) {
      setQueued(markAttempt(entry.id, 'الخادم رفض المستند تاني'));
      return toast('لسه مرفوض — المستند فضل محفوظ بسببه', 'err');
    }
    setQueued(removeQueued(entry.id));
    const orders = await backend.loadPurchaseOrders();
    if (orders) patchMany('purchaseOrders', orders);
    toast('المستند وصل — الخادم سجله مرة واحدة');
  };

  const receive = async (po: any, receivedLines: { index: number; qty: number }[]) => {
    const taken = receivedLines.filter(l => l.qty > 0);
    if (!taken.length) return toast('مفيش كمية مستلمة — سجّل اللي وصل فعلاً', 'err');
    const gross = taken.reduce((sum, l) => sum + l.qty * (Number(po.items[l.index]?.cost) || 0), 0);
    const money = fromGross(gross, Number(data.settings?.vatRate ?? 0));
    // no cash check here: a receipt on credit moves inventory and payables only, so a
    // cash guard over these lines could never fire. A guard that cannot fail is worse
    // than none — it reads as protection and is decoration.
    const jl = purchaseVatLines({ net: money.net, vat: money.vat, paid: 0 });

    const prior = pendingWrite[po.id];
    const docId = prior?.kind === 'receive' ? prior.docId : `rcv_${Date.now().toString(36)}`;
    setPendingWrite(w => ({ ...w, [po.id]: { kind: 'receive', docId, lines: receivedLines } }));
    const receipt = {
      id: docId, orderId: po.id, date: today(),
      receivedByName: org?.role ?? '',
      lines: taken.map(l => ({ orderLineId: String(po.items[l.index].id ?? po.items[l.index].productId), qty: l.qty })),
    };
    if (backend.getMode() === 'cloud') {
      setSavingId(po.id);
      setWriteError(w => { const n = { ...w }; delete n[po.id]; return n; });
      const res = await backend.saveReceipt(receipt);
      setSavingId(null);
      if (!res.ok) {
        // nothing local was applied, so the row still shows what the server holds; the
        // document waits in the queue with the id it was born with
        setQueued(enqueue({ id: receipt.id, kind: 'receipt', orderId: po.id, doc: receipt }));
        setQueued(markAttempt(receipt.id, 'الخادم رفض الاستلام'));
        setWriteError(w => ({ ...w, [po.id]: 'الخادم رفض الاستلام — مفيش حاجة اتغيرت. جرّب تاني أو راجع الكميات.' }));
        return;
      }
      setQueued(removeQueued(receipt.id));
    }
    setPendingWrite(w => { const n = { ...w }; delete n[po.id]; return n; });

    const done = runOperation(() => {
      const rcvId = add('invoices', {
      kind: 'purchase', partnerId: po.supplierId, date: today(),
      // the invoice is raised on what arrived, never on what was ordered
      items: taken.map(l => {
        const i = po.items[l.index];
        return {
          productId: i.productId, name: i.name, qty: l.qty, price: i.cost,
          unit: i.unit, factor: i.factor, baseQty: toBaseQty(l.qty, Number(i.factor) || 1),
        };
      }),
      subtotal: money.net, vat: money.vat, total: money.total, status: 'unpaid', note: `أمر شراء #${po.number}`,
    });
    taken.forEach(l => {
      const it = po.items[l.index];
      const prod = data.products.find((p: any) => p.id === it.productId);
      const into = toBaseQty(l.qty, Number(it.factor) || 1);
      if (prod) update('products', it.productId, stockAfter(prod, branch, into));
      add('stockMoves', { type: 'purchase', productId: it.productId, name: it.name, delta: into, ref: rcvId, branch });
    });
    add('journals', { date: today(), note: `استلام أمر شراء #${po.number}`, ref: rcvId, source: 'purchase', lines: jl });
    // the line carries what arrived; the order's status follows from the lines
    const items = po.items.map((it: any, i: number) => {
      const got = taken.find(l => l.index === i);
      return got ? { ...it, receivedQty: (Number(it.receivedQty) || 0) + got.qty } : it;
    });
    // the receipt is its own record; the server already wrote it above, and this is the local
    // copy of the same facts
    add('activity' as any, { kind: 'purchase_receipt', orderId: po.id, receipt });
    update('purchaseOrders', po.id, { items, status: receiptStatus(items) });
    });
    done.then(r => { if (r.status === 'applied') toast(`تم استلام ${receiptStatus(po.items.map((it: any, i: number) => {
      const got = taken.find(l => l.index === i);
      return got ? { ...it, receivedQty: (Number(it.receivedQty) || 0) + got.qty } : it;
    })) === 'received' ? 'الأمر بالكامل' : 'الجزء اللي وصل'} — المخزون اتحدث`); });
  };

  const [returning, setReturning] = useState<any | null>(null);

  /** A purchase return against a received order: the goods go back, and the entry says so.
   *  Nothing is erased — the order keeps what it received minus what came back, and the
   *  return is its own document with its own entry. */
  const returnToSupplier = async (po: any, back: { index: number; qty: number }[]) => {
    const taken = back.filter(l => l.qty > 0);
    if (!taken.length) return toast('حدد الكميات الراجعة', 'err');
    const gross = taken.reduce((sum, l) => sum + l.qty * (Number(po.items[l.index]?.cost) || 0), 0);
    const split = fromGross(gross, Number(data.settings?.vatRate ?? 0));
    const jl = purchaseReturnVatLines({ net: split.net, vat: split.vat, cashRefunded: false });
    const priorRet = pendingWrite[po.id];
    const retIdDoc = priorRet?.kind === 'return' ? priorRet.docId : `prt_${Date.now().toString(36)}`;
    setPendingWrite(w => ({ ...w, [po.id]: { kind: 'return', docId: retIdDoc, lines: back } }));
    const retDoc = {
      id: retIdDoc, orderId: po.id, date: today(), returnedByName: org?.role ?? '',
      lines: taken.map(l => ({ orderLineId: String(po.items[l.index].id ?? po.items[l.index].productId), qty: l.qty })),
    };
    if (backend.getMode() === 'cloud') {
      setSavingId(po.id);
      setWriteError(w => { const n = { ...w }; delete n[po.id]; return n; });
      const res = await backend.savePurchaseReturn(retDoc);
      setSavingId(null);
      if (!res.ok) {
        setQueued(enqueue({ id: retDoc.id, kind: 'return', orderId: po.id, doc: retDoc }));
        setQueued(markAttempt(retDoc.id, 'الخادم رفض المرتجع'));
        setWriteError(w => ({ ...w, [po.id]: 'الخادم رفض المرتجع — غالباً الكمية المستلمة اتغيرت على جهاز تاني. مفيش حاجة اتغيرت هنا.' }));
        return;
      }
      setQueued(removeQueued(retDoc.id));
    }
    setPendingWrite(w => { const n = { ...w }; delete n[po.id]; return n; });

    const done = runOperation(() => {
      const retId = add('invoices', {
        kind: 'purchase_return', partnerId: po.supplierId, date: today(),
        items: taken.map(l => {
          const it = po.items[l.index];
          return { productId: it.productId, name: it.name, qty: l.qty, price: it.cost, unit: it.unit, factor: it.factor, baseQty: toBaseQty(l.qty, Number(it.factor) || 1) };
        }),
        subtotal: -split.net, vat: -split.vat, total: -split.total,
        status: 'returned', note: `مرتجع أمر شراء #${po.number}`,
      });
      taken.forEach(l => {
        const it = po.items[l.index];
        const prod = data.products.find((x: any) => x.id === it.productId);
        const out = toBaseQty(l.qty, Number(it.factor) || 1);
        if (prod) update('products', it.productId, stockAfter(prod, branch, -out));
        add('stockMoves', { type: 'return', productId: it.productId, name: it.name, delta: -out, ref: retId, branch });
      });
      add('journals', { date: today(), note: `مرتجع مشتريات — أمر #${po.number}`, ref: retId, source: 'return', lines: jl });
      const items = po.items.map((it: any, i: number) => {
        const got = taken.find(l => l.index === i);
        return got ? { ...it, receivedQty: Math.max(0, (Number(it.receivedQty) || 0) - got.qty) } : it;
      });
      update('purchaseOrders', po.id, {
        items,
        status: receiptStatus(items),
        returns: [...(po.returns ?? []), { date: today(), ref: retId, lines: taken.map(l => ({ name: po.items[l.index].name, qty: l.qty })) }],
      });
    });
    done.then(r => { if (r.status === 'applied') toast('تم تسجيل المرتجع — الكميات رجعت من المخزون والقيد اتسجل'); });
  };

  // supplier price comparison for a product (from past purchase invoices)
  // the comparison lives in src/lib/purchases.ts, where a test can hold it to comparing the
  // same unit — a carton of 12 against a piece is not a price comparison
  const comparison = useMemo(
    () => (cmpProduct ? supplierPrices(data.invoices as any[], data.partners as any[], cmpProduct) : []),
    [cmpProduct, data.invoices, data.partners]);

  const cmpProd = data.products.find(p => p.id === cmpProduct);

  return (
    <>
      <div className="toolbar">
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'orders', label: `طلبات الشراء (${data.purchaseOrders.length})` },
          { key: 'compare', label: 'مقارنة الموردين' },
        ]} />
        <div className="grow" />
        {tab === 'orders' && <Button onClick={() => setEditing('new')}>+ أمر شراء جديد</Button>}
      </div>

      {tab === 'orders' && (
        <div className="card" style={{ marginBottom: 12 }}>
          <div className="card-head"><h3>موافقة المشتريات</h3></div>
          <div className="card-body">
            <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 260 }}>
                <label className="field">أعلى قيمة تمرّ بدون موافقة ({data.settings?.currency ?? 'ج.م'})</label>
                <input type="number" min={0} value={limitShown} disabled={!canApprove} placeholder="مفيش حد — كل الأوامر بتمشي"
                  onChange={e => setLimitDraft(e.target.value)} />
              </div>
              {canApprove && <Button variant="outline" onClick={saveLimit}>تطبيق الحد</Button>}
              <div className="muted" style={{ fontSize: 'var(--t-xs)', flex: 1, minWidth: 220 }}>
                {limit > 0
                  ? `فوق ${money(limit, CURRENCY)} الأمر مايتحولش للمورد غير لما المدير أو المالك يوافق عليه.`
                  : 'الحد مش متحدد: مفيش موافقة مطلوبة على أي أمر شراء. حدّد قيمة فوق الصفر لو عايز موافقة على الأوامر الكبيرة.'}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'orders' && queued.length > 0 && (
        <div className="card" style={{ padding: 12, marginBottom: 12, border: '1px solid var(--warn)', background: 'var(--warn-fill)' }}>
          <b style={{ fontSize: 'var(--t-sm)', color: 'var(--warn-ink)' }}>{queued.length} مستند مخزون لم يصل للخادم</b>
          <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', marginTop: 2 }}>محفوظ بنفس رقم المستند، فلما يتعاد مش هيتسجل مرتين. اللي فشل {MAX_ATTEMPTS} مرات بيتقفل ويفضل هنا بسببه لحد ما حد يراجعه.
          </div>
          {queued.map(q => {
            // the row names the document the way the person knows it — the order, the
            // supplier and the money — and keeps the internal id only as the key underneath
            const po = data.purchaseOrders.find((x: any) => x.id === q.orderId);
            const value = (q.doc?.lines ?? []).reduce((sum: number, l: any) => {
              const it = po?.items?.find((i: any) => String(i.id) === String(l.orderLineId));
              return sum + (Number(it?.cost) || 0) * (Number(l.qty) || 0);
            }, 0);
            return (
              <div key={q.id} className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--t-xs)', marginTop: 4 }}>
                <span>
                  {q.kind === 'receipt' ? 'استلام' : 'مرتجع'} على أمر{' '}
                  <b className="mono">{po?.number ?? shortId(q.orderId)}</b>
                  {po && <> — {data.partners.find((p: any) => p.id === po.supplierId)?.name ?? 'مورد غير معروف'}</>}
                  {value > 0 && <> · <b>{money(value, CURRENCY)}</b></>}
                </span>
                <span>محاولات: {q.attempts}{isStuck(q) ? ' · متوقف' : ''}</span>
                <span style={{ color: 'var(--soft)' }}>{q.lastError ?? ''}</span>
                <button className="btn btn-ghost btn-sm" disabled={savingId === q.orderId} onClick={() => replay(q)}>
                  {savingId === q.orderId ? 'جاري الإرسال…' : 'إعادة المحاولة'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'orders' && (
        <div className="card">
          <Table cols={['رقم', 'المورد', 'التاريخ', 'الاستلام المتوقع', 'الإجمالي', 'الحالة', '']}
            rows={orders} empty="لا أوامر شراء بعد"
            render={po => {
              const late = po.status === 'ordered' && po.expectedDate < today();
              return [
                <b key="n" className="mono" dir="ltr" style={{ unicodeBidi: 'isolate' }}>#{po.number}</b>,
                data.partners.find(p => p.id === po.supplierId)?.name ?? '—',
                <span key="d" className="mono">{fmtDate(po.date)}</span>,
                <span key="e" className="mono" style={late ? { color: 'var(--bad)', fontWeight: 700 } : undefined}>
                  {fmtDate(po.expectedDate)}{late ? ' ' : ''}
                </span>,
                <b key="t">{money(po.total, CURRENCY)}<div className="muted" style={{ fontSize: 'var(--t-xs)', fontWeight: 400 }}>إجمالي الأمر</div></b>,
                <span key="s">
                  <Badge tone={(STATUS[po.status] ?? STATUS.draft).tone}>{(STATUS[po.status] ?? STATUS.draft).label}</Badge>
                  {/* per line: what was ordered, what arrived, what is still owed — the
                      outstanding number is the only one a person can act on */}
                  <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 2 }}>
                    {(po.items ?? []).map((it: any) => `${it.name}: ${Number(it.receivedQty) || 0}/${it.qty} · متبقي ${outstandingOf(it)}`).join(' · ')}
                  </div>
                </span>,
                <div key="x" className="row">
                  {(po.status === 'ordered' || po.status === 'partially_received') && (
                    <Button size="sm" disabled={savingId === po.id} onClick={() => setReceiving(po)}>{po.status === 'partially_received' ? 'استلام الباقي' : 'استلام'}</Button>
                  )}
                  {po.status === 'draft' && <Button size="sm" variant="outline" onClick={() => send(po)}>إرسال</Button>}
                  {po.status === PO_APPROVAL_STATUS && canApprove && <Button size="sm" onClick={() => approve(po)}>موافقة</Button>}
                  {po.status === PO_APPROVAL_STATUS && !canApprove && <span key="w" className="muted" style={{ fontSize: 'var(--t-xs)' }}>بانتظار المدير</span>}
                  {/* An order that has posted — received or cancelled — is a document, not a
                      draft: its invoice, its stock moves and its entry already exist. Editing
                      the order afterwards leaves the paperwork disagreeing with the books, and
                      deleting it leaves stock and a payable with nothing to explain them. A
                      correction is a return or an adjustment that posts its own entry. */}
                  {!locked(po) && <>
                    <Button size="sm" variant="outline" onClick={() => setEditing(po.id)}>تعديل</Button>
                    <Button size="sm" variant="danger-quiet" onClick={() => setConfirmId(po.id)}>حذف</Button>
                  </>}
                  {(po.status === 'received' || po.status === 'partially_received') && (
                    <Button size="sm" variant="outline" disabled={savingId === po.id} onClick={() => setReturning(po)}>مرتجع</Button>
                  )}
                  {savingId === po.id && <span className="muted" style={{ fontSize: 'var(--t-xs)' }}>جاري الحفظ على الخادم…</span>}
                  {writeError[po.id] && (
                    <span className="row" style={{ gap: 6 }}>
                      <span style={{ color: 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>{writeError[po.id]}</span>
                      {pendingWrite[po.id] && (
                        <Button size="sm" variant="outline" disabled={savingId === po.id}
                          onClick={() => {
                            const w = pendingWrite[po.id];
                            // the same document id goes back: a call that timed out is not a call
                            // that failed, and the server answers a repeat as a duplicate
                            if (w.kind === 'receive') receive(po, w.lines); else returnToSupplier(po, w.lines);
                          }}>إعادة المحاولة</Button>
                      )}
                    </span>
                  )}
                  {locked(po) && (
                    <span className="muted" style={{ fontSize: 'var(--t-xs)' }}>
                      {po.status === 'partially_received'
                        ? 'الكميات مقفولة بعد الترحيل — الباقي يتستلم، والتصحيح بمرتجع أو تسوية'
                        : 'الكميات مقفولة بعد الترحيل — التصحيح بمرتجع أو تسوية'}
                    </span>
                  )}
                </div>,
              ];
            }} />
        </div>
      )}

      {tab === 'compare' && (
        <div className="card">
          <div className="card-head"><h3>مقارنة أسعار الموردين</h3></div>
          <div className="card-body">
            <div className="form-grid" style={{ marginBottom: 12 }}>
              <div>
                <label className="field">اختر منتج للمقارنة</label>
                <select value={cmpProduct} onChange={e => setCmpProduct(e.target.value)}>
                  <option value="">—</option>
                  {data.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              {cmpProd && <div><label className="field">سعر التكلفة الحالي</label><b>{money(cmpProd.cost ?? cmpProd.price, CURRENCY)}</b></div>}
            </div>
            {cmpProduct && (
              comparison.length ? (
                <Table cols={['المورد', 'آخر سعر للوحدة الأساسية', 'متوسط السعر', 'مرات التوريد', 'آخر توريد', '']}
                  rows={comparison}
                  render={(r, i) => [
                    <b key="s">{r.supplier}</b>,
                    <b key="l">{money(r.last, CURRENCY)}</b>,
                    <span key="a">{money(r.avg, CURRENCY)}</span>,
                    <span key="t">{r.times}</span>,
                    <span key="d" className="mono">{r.lastDate}</span>,
                    i === 0 ? <Badge key="b" tone="green">الأقل سعراً </Badge> : <span key="b" />,
                  ]} />
              ) : <p style={{ color: 'var(--soft)' }}>لا مشتريات سابقة لهذا المنتج بعد.</p>
            )}
          </div>
        </div>
      )}

      {returning && <ReturnModal po={returning} onClose={() => setReturning(null)} onReturn={(lines) => { const po = returning; setReturning(null); returnToSupplier(po, lines); }} />}

      {receiving && <ReceiveModal po={receiving} onClose={() => setReceiving(null)} onReceive={(lines) => { const po = receiving; setReceiving(null); receive(po, lines); }} />}

      {editing && <POFormModal id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {confirmId && (
        <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setConfirmId(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <h3>تأكيد الحذف</h3>
            <p style={{ color: 'var(--soft)' }}>سيتم حذف أمر الشراء نهائياً.</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setConfirmId(null)}>إلغاء</Button>
              <Button variant="danger" onClick={() => { remove('purchaseOrders', confirmId); setConfirmId(null); toast('تم الحذف'); }}>حذف</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function POFormModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, add, update, toast } = useStore();
  const po = id ? data.purchaseOrders.find(x => x.id === id) : undefined;
  const suppliers = data.partners.filter(p => p.type === 'supplier');
  const [supplierId, setSupplierId] = useState(po?.supplierId ?? suppliers[0]?.id ?? '');
  const [expectedDate, setExpectedDate] = useState(po?.expectedDate ?? today());
  const [notes, setNotes] = useState(po?.notes ?? '');
  const [lines, setLines] = useState<{ productId: string; qty: number; cost: number; unit?: UnitKey }[]>(
    (po?.items ?? []).map((i: any) => ({ productId: i.productId, qty: i.qty, cost: i.cost, unit: i.factor > 1 ? 'pack' as UnitKey : 'base' as UnitKey })) ?? []
  );
  const total = lines.reduce((s, l) => s + l.qty * l.cost, 0);
  const limit = poLimitOf(data.companySettings?.[0]);

  const addLine = () => setLines(ls => [...ls, { productId: data.products[0]?.id ?? '', qty: 1, cost: data.products[0]?.cost ?? data.products[0]?.price ?? 0, unit: 'base' as UnitKey }]);
  const setLine = (i: number, patch: any) => setLines(ls => ls.map((l, x) => x === i ? { ...l, ...patch } : l));

  return (
    <Modal title={id ? `تعديل أمر الشراء #${po!.number}` : 'أمر شراء جديد'} onClose={onClose} width={680}>
      <div className="form-grid" style={{ marginBottom: 10 }}>
        <div>
          <label className="field">المورد</label>
          <select value={supplierId} onChange={e => setSupplierId(e.target.value)}>
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div><label className="field">الاستلام المتوقع</label><DateField value={expectedDate} onChange={setExpectedDate} /></div>
      </div>

      <div className="card-body" style={{ padding: 0, maxHeight: 240, overflow: 'auto' }}>
        <table className="tbl">
          <thead><tr><th>المنتج</th><th>الكمية</th><th>سعر التكلفة</th><th>الإجمالي</th><th></th></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select value={l.productId} onChange={e => {
                    const p = data.products.find(x => x.id === e.target.value);
                    setLine(i, { productId: e.target.value, unit: 'base', cost: p?.cost ?? p?.price ?? 0 });
                  }}>
                    {data.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </td>
                <td>
                  {packOf(data.products.find(p => p.id === l.productId)) && (
                    <select style={{ width: 82 }} value={l.unit ?? 'base'} onChange={e => {
                      const unit = e.target.value as UnitKey;
                      const prod = data.products.find(p => p.id === l.productId);
                      setLine(i, { unit, cost: (Number(prod?.cost) || 0) * factorOf(prod, unit) });
                    }}>
                      <option value="base">{baseUnitName(data.products.find(p => p.id === l.productId))}</option>
                      <option value="pack">{packOf(data.products.find(p => p.id === l.productId))!.name}</option>
                    </select>
                  )}
                </td>
                <td><input type="number" min={1} value={l.qty} style={{ width: 70 }} onChange={e => setLine(i, { qty: Number(e.target.value) || 0 })} /></td>
                <td><input type="number" value={l.cost} style={{ width: 90 }} onChange={e => setLine(i, { cost: Number(e.target.value) || 0 })} /></td>
                <td><b>{num(l.qty * l.cost)}</b></td>
                <td><Button size="sm" variant="danger-quiet" onClick={() => setLines(ls => ls.filter((_, x) => x !== i))}>حذف</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ justifyContent: 'space-between', margin: '10px 0' }}>
        <Button size="sm" variant="outline" onClick={addLine}>+ صنف</Button>
        <b>الإجمالي: {money(total, CURRENCY)}</b>
      </div>
      <div style={{ marginBottom: 10 }}><label className="field">ملاحظات</label><input value={notes} onChange={e => setNotes(e.target.value)} /></div>

      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={() => {
          if (!supplierId) return toast('اختر المورد أولاً', 'err');
          if (!lines.length) return toast('أضف صنفاً واحداً على الأقل', 'err');
          const items = lines.map(l => {
            const prod = data.products.find(p => p.id === l.productId);
            const unit: UnitKey = l.unit === 'pack' ? 'pack' : 'base';
            return {
              productId: l.productId,
              name: prod?.name ?? '',
              qty: l.qty, cost: l.cost, unit: unitLabel(prod, unit),
              factor: factorOf(prod, unit), baseQty: toBaseQty(l.qty, factorOf(prod, unit)),
            };
          });
          const payload = {
            number: po?.number ?? `PO-${Date.now().toString(36).slice(-4).toUpperCase()}`,
            supplierId, date: po?.date ?? today(), expectedDate,
            // a new order is a draft: it becomes ordered, or waits for approval, when someone
            // sends it. Saving it used to send it to the supplier in the same act.
            status: po ? poStatusFor(total, limit, po.status) : 'draft',
            items, total, notes,
          };
          id ? update('purchaseOrders', id, payload) : add('purchaseOrders', payload);
          toast(payload.status === PO_APPROVAL_STATUS
            ? `الأمر فوق حد الموافقة (${money(limit, CURRENCY)}) — محتاج موافقة المدير قبل ما يروح للمورد`
            : 'تم حفظ أمر الشراء');
          onClose();
        }}>حفظ</Button>
      </div>
    </Modal>
  );
}

/** What arrived, line by line. The default is what is still outstanding, because a delivery
 *  that arrives in full is the ordinary case and typing every number again is how a screen
 *  teaches people to press through it. */
function ReceiveModal({ po, onClose, onReceive }: { po: any; onClose: () => void; onReceive: (lines: { index: number; qty: number }[]) => void }) {
  const [qty, setQty] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    (po.items ?? []).forEach((it: any, i: number) => { init[i] = String(outstandingOf(it)); });
    return init;
  });
  const rows = (po.items ?? []).map((it: any, i: number) => ({ it, i, outstanding: outstandingOf(it), typed: Number(qty[i]) || 0 }));
  const over = rows.find((r: any) => r.typed > r.outstanding);
  const nothing = rows.every((r: any) => r.typed <= 0);

  return (
    <Modal title={`استلام أمر الشراء #${po.number}`} onClose={onClose} width={620}>
      <p style={{ fontSize: 'var(--t-sm)', color: 'var(--soft)' }}>سجّل اللي وصل فعلاً. الفاتورة والمخزون بيتسجلوا على الكمية المستلمة، والباقي يفضل مفتوح على الأمر.
      </p>
      <table style={{ width: '100%', fontSize: 'var(--t-sm)' }}>
        <thead><tr><th>الصنف</th><th>المطلوب</th><th>وصل قبل كده</th><th>متبقي</th><th style={{ width: 110 }}>وصل الآن</th></tr></thead>
        <tbody>
          {rows.map((r: any) => (
            <tr key={r.i}>
              <td>{r.it.name}</td>
              <td className="mono">{r.it.qty}</td>
              <td className="mono">{Number(r.it.receivedQty) || 0}</td>
              <td className="mono">{r.outstanding}</td>
              <td>
                <input type="number" min={0} max={r.outstanding} value={qty[r.i] ?? ''}
                  onChange={e => setQty({ ...qty, [r.i]: e.target.value })} style={{ width: 90 }} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {over && <p style={{ color: 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>الكمية أكبر من المتبقي: {over.it.name} — المتبقي {over.outstanding}</p>}
      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button disabled={!!over || nothing} onClick={() => onReceive(rows.map((r: any) => ({ index: r.i, qty: r.typed })))}>تسجيل الاستلام</Button>
      </div>
    </Modal>
  );
}

/** What goes back to the supplier, line by line, never more than arrived. */
function ReturnModal({ po, onClose, onReturn }: { po: any; onClose: () => void; onReturn: (lines: { index: number; qty: number }[]) => void }) {
  const [qty, setQty] = useState<Record<number, string>>({});
  const rows = (po.items ?? []).map((it: any, i: number) => {
    const received = Number(it.receivedQty) || 0;
    return { it, i, received, typed: Number(qty[i]) || 0 };
  });
  const over = rows.find((r: any) => r.typed > r.received);
  const nothing = rows.every((r: any) => r.typed <= 0);

  return (
    <Modal title={`مرتجع من أمر الشراء #${po.number}`} onClose={onClose} width={620}>
      <p style={{ fontSize: 'var(--t-sm)', color: 'var(--soft)' }}>اللي رجع للمورد بيتسجل كمستند مرتجع بقيده — الأمر بيفضل زي ما هو ناقص الكمية اللي رجعت.
      </p>
      <table style={{ width: '100%', fontSize: 'var(--t-sm)' }}>
        <thead><tr><th>الصنف</th><th>المستلم</th><th style={{ width: 110 }}>يرجع</th></tr></thead>
        <tbody>
          {rows.map((r: any) => (
            <tr key={r.i}>
              <td>{r.it.name}</td>
              <td className="mono">{r.received}</td>
              <td><input type="number" min={0} max={r.received} value={qty[r.i] ?? ''} style={{ width: 90 }}
                onChange={e => setQty({ ...qty, [r.i]: e.target.value })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {over && <p style={{ color: 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>أكبر من المستلم: {over.it.name} — المستلم {over.received}</p>}
      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button disabled={!!over || nothing} onClick={() => onReturn(rows.map((r: any) => ({ index: r.i, qty: r.typed })))}>تسجيل المرتجع</Button>
      </div>
    </Modal>
  );
}
