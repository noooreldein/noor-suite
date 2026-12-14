/** Client 360 — unified profile: purchases, outstanding, contact, WhatsApp follow-up. */
import { useEffect, useState } from 'react';
import { useStore } from '../../store/AppStore';
import * as backend from '../../lib/backend';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { money, num, CURRENCY } from '../../lib/format';
import { Partner } from '../../types/entities';
import { today } from '../../lib/dates';
import { invoiceStatus } from '../../lib/balance';


export function Client360Modal({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useStore();
  const p = data.partners.find(x => x.id === id) as Partner | undefined;
  if (!p) return null;

  const sales = data.invoices.filter(i => i.partnerId === id && i.kind === 'sale')
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const purchases = data.invoices.filter(i => i.partnerId === id && i.kind === 'purchase');

  // the browser holds a window of invoices, so the customer's totals come from
  // the database; the list below is the recent part of them
  const [totals, setTotals] = useState<any | null>(null);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setTotals(null); return; }
    backend.partnerTotals(id).then(t => { if (alive) setTotals(t); }).catch(() => {});
    return () => { alive = false; };
  }, [id]);

  const totalSales = totals ? Number(totals.sales_total ?? 0) : sales.reduce((s, i) => s + i.total, 0);
  const outstanding = totals ? Number(totals.outstanding ?? 0) : sales
    .filter(i => invoiceStatus(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).status === 'unpaid')
    .reduce((s, i) => s + i.total, 0);
  const salesCount = totals ? Number(totals.sales_count ?? 0) : sales.length;
  // the reminder quotes the most recent unpaid invoice the browser can see; the
  // total in the message itself comes from the database
  const unpaid = sales.filter(i => invoiceStatus(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).status === 'unpaid');
  const lastUnpaidDate = unpaid[0]?.date ?? totals?.last_sale ?? today();
  const purchasesCount = totals ? Number(totals.purchases_count ?? 0) : purchases.length;
  const lastPurchase = totals?.last_sale ?? sales[0]?.date;

  const wa = (text: string) =>
    `https://wa.me/${p!.phone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(text)}`;

  return (
    <Modal title={`ملف ${p.type === 'customer' ? 'العميل' : 'المورد'}: ${p.name}`} onClose={onClose} width={720}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <Badge tone="blue">إجمالي المبيعات: {money(totalSales, CURRENCY)}</Badge>
        <Badge tone={outstanding > 0 ? 'red' : 'green'}>مستحق: {money(outstanding, CURRENCY)}</Badge>
        <Badge>{num(salesCount)} فاتورة</Badge>
        {purchasesCount > 0 && <Badge tone="amber">{num(purchasesCount)} فاتورة شراء</Badge>}
        {lastPurchase && <Badge>آخر شراء: {lastPurchase}</Badge>}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14, fontSize: 'var(--t-xs)' }}>
        <span className="mono">{p.phone}</span>
        {p.email && <span style={{ color: 'var(--soft)' }}>{p.email}</span>}
        {p.address && <span style={{ color: 'var(--soft)' }}>{p.address}</span>}
        <div className="grow" />
        <a className="btn btn-sm" target="_blank" rel="noreferrer"
          href={wa(p.type === 'customer'
            ? `مرحباً ${p.name}، معاك ${data.settings?.companyName ?? ''} — بنحب نتابع معاك، في حاجة تقدر نساعدك فيها؟`
            : `مرحباً ${p.name}، معاك ${data.settings?.companyName ?? ''} — بخصوص التوريدات، عندنا استفسار.`)}>متابعة واتساب
        </a>
        {outstanding > 0 && (
          <a className="btn btn-sm btn-outline" target="_blank" rel="noreferrer"
            href={wa(`مرحباً ${p.name}، نود تذكيركم بوجود فاتورة مستحقة بقيمة ${money(outstanding, CURRENCY)} ${data.settings?.currency ?? ''} بتاريخ ${lastUnpaidDate}. شكراً لتعاونكم.`)}>تذكير بمستحقات
          </a>
        )}
      </div>

      {p.notes && <div style={{ background: 'var(--bg)', borderRadius: 'var(--r-2)', padding: 10, marginBottom: 12, fontSize: 'var(--t-xs)' }}>{p.notes}</div>}

      <h4 style={{ margin: '0 0 8px' }}>تاريخ الفواتير</h4>
      <div className="card-body" style={{ maxHeight: 260, overflow: 'auto', padding: 0 }}>
        <table className="tbl">
          <thead><tr><th>التاريخ</th><th>النوع</th><th>الإجمالي</th><th>الحالة</th></tr></thead>
          <tbody>
            {[...sales, ...purchases].sort((a, b) => (a.date < b.date ? 1 : -1)).map(i => (
              <tr key={i.id}>
                <td className="mono">{i.date}</td>
                <td>{i.kind === 'sale' ? 'بيع' : 'شراء'}</td>
                <td><b>{money(i.total, CURRENCY)}</b></td>
                <td>{(() => {
                  // the state the payment rows describe, not the field the collection path wrote:
                  // the same badge as the sales list, for the same document
                  const st = invoiceStatus(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).status;
                  return <Badge tone={st === 'paid' ? 'green' : st === 'unpaid' ? 'red' : 'gray'}>
                    {st === 'paid' ? 'مدفوعة' : st === 'unpaid' ? 'غير مدفوعة' : st === 'cancelled' ? 'ملغاة' : st === 'returned' ? 'مرتجع' : 'جزئي'}</Badge>;
                })()}</td>
              </tr>
            ))}
            {!sales.length && !purchases.length && <tr><td colSpan={4} style={{ color: 'var(--soft)' }}>لا فواتير بعد</td></tr>}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
