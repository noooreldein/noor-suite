/** Sales & Purchases invoices list (shared, kind-driven). */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { fromGross } from '../../lib/vat';
import { Button } from '../../components/ui/Button';
import * as backend from '../../lib/backend';
import { Badge } from '../../components/ui/Badge';
import { SearchBox } from '../../components/ui/SearchBox';
import { Table } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import { StatCard } from '../../components/ui/StatCard';
import { money, num } from '../../lib/format';
import { shortId } from '../../lib/id';
import { download, toCSV } from '../../lib/csv';
import { printHTML } from '../../lib/print';
import { fmtDate } from '../../lib/dates';
import { InvoiceFormModal } from './InvoiceFormModal';
import { ReturnModal } from './ReturnModal';
import { CollectModal } from './CollectModal';
import { taxInvoiceGate } from '../../lib/etax/issuer';

/** The three figures a printed invoice shows, taken from the document itself.
 *
 * The paper used to compute VAT on top of the invoice total while the record treated
 * that total as what the customer paid, so a 64,000 invoice printed 72,960 due. The
 * document's own subtotal and VAT are the source now; only a row written before the
 * columns existed falls back to splitting its total.
 */
function figuresOf(inv: any, rate: number): { net: number; vat: number; total: number; legacy: boolean } {
  const total = Number(inv.total) || 0;
  if (inv.subtotal != null && inv.vat != null && Math.abs(Number(inv.subtotal) + Number(inv.vat) - total) < 0.005) {
    return { net: Number(inv.subtotal), vat: Number(inv.vat), total, legacy: false };
  }
  const split = fromGross(total, rate);
  return { ...split, legacy: true };
}

export function SalesPage({ kind }: { kind: 'sale' | 'purchase' }) {
  const { data, update, add, toast, appendMany } = useStore();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [retId, setRetId] = useState<string | null>(null);
  const [printing, setPrinting] = useState<string | null>(null);
  const [collectId, setCollectId] = useState<string | null>(null);

  const [loadingMore, setLoadingMore] = useState(false);
  const all = useMemo(() => data.invoices.filter(i => kind === 'sale' ? (i.kind === 'sale' || i.kind === 'return') : i.kind === kind), [data.invoices, kind]);

  /** The list holds the newest page. This asks the server for the one before it. */
  const loadOlder = async () => {
    setLoadingMore(true);
    const page = await backend.invoicesPage(data.invoices.length, 100);
    setLoadingMore(false);
    if (!page.length) { toast('لا فواتير أقدم'); return; }
    appendMany('invoices', page);
  };
  const rows = useMemo(() => all.filter(i =>
    (tab === 'all' || i.status === tab) &&
    (q === '' || partnerName(data, i.partnerId).includes(q) || i.id.includes(q))
  ), [all, tab, q, data]);

  const sum = all.reduce((s, i) => s + i.total, 0);
  const unpaid = all.filter(i => i.status === 'unpaid');

  const doShare = (id: string) => {
    const inv = data.invoices.find(i => i.id === id)!;
    const st = data.settings;
    const p = data.partners.find(x => x.id === inv.partnerId);
    const fig = figuresOf(inv, st?.vatRate ?? 0);
    const partner = (data.partners ?? []).find((x: any) => x.id === inv.partnerId);
    const lines = [
      `*${st?.companyName ?? ''}*`,
      `${kind === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} ${inv.no ?? '#' + shortId(inv.id)} — ${fmtDate(inv.date)}`,
      `${kind === 'sale' ? 'العميل' : 'المورد'}: ${partnerName(data, inv.partnerId)}`,
      '',
      ...inv.items.map((it: any) => `- ${it.name} × ${it.qty} = ${num(it.qty * it.price)}`),
      '',
      `الإجمالي قبل الضريبة: ${money(fig.net)}`,
      `الضريبة (${st?.vatRate ?? 0}%): ${money(fig.vat)}`,
      `*الإجمالي: ${money(fig.total)} ${st?.currency ?? ''}*`,
      inv.status === 'unpaid' ? '\nالحالة: غير مدفوعة — برجاء السداد' : '\nالحالة: مدفوعة ✓',
    ].join('\n');
    const url = p?.phone
      ? `https://wa.me/2${String(p.phone).replace(/\D/g, '')}?text=${encodeURIComponent(lines)}`
      : `https://wa.me/?text=${encodeURIComponent(lines)}`;
    window.open(url, '_blank');
  };

  const doPrint = (id: string) => {
    const inv = data.invoices.find(i => i.id === id)!;
    const st = data.settings;
    // a document that calls itself a tax invoice without the seller's registration is the
    // lie, not the missing field: it does not print at all
    const gate = taxInvoiceGate(st as any);
    if (!gate.ok) return toast(gate.reason, 'err');
    const fig = figuresOf(inv, st?.vatRate ?? 0);
    const partner = (data.partners ?? []).find((x: any) => x.id === inv.partnerId);
    printHTML('فاتورة', `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #4f46e5;padding-bottom:14px">
        <div>
          <h1 style="margin:0">${st?.companyName ?? ''}</h1>
          ${(() => { const id = st?.etax?.issuer?.id ?? (st as any)?.taxId ?? ''; return id
            ? `<div class="muted">الرقم الضريبي: ${id}</div>`
            : `<div class="muted" style="color:#b45309">الرقم الضريبي: غير مُسجَّل — أضفه من الإعدادات، فاتورة ضريبية بلا رقم ضريبي للبائع مش مستند سليم</div>`; })()}
        </div>
        <div style="text-align:left">
          <div style="font-size: var(--t-xl);font-weight:800;color:#4f46e5">${kind === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'}</div>
          <div class="mono muted" style="font-size: var(--t-xs)">${inv.no ?? 'بدون رقم'}</div>
          <div class="muted">${fmtDate(inv.date)}</div>
        </div>
      </div>
      <table style="margin-top:16px;border:none"><tr>
        <td style="border:none;padding:4px 0"><b>${kind === 'sale' ? 'العميل' : 'المورد'}:</b> ${partnerName(data, inv.partnerId)}${partner ? `<div class="muted">${[partner.taxId ? `الرقم الضريبي: ${partner.taxId}` : 'الرقم الضريبي: غير مُسجَّل', partner.address ?? ''].filter(Boolean).join(' — ')}</div>` : ''}</td>
        <td style="border:none;padding:4px 0;text-align:left"><b>الحالة:</b> <span style="color:${inv.status === 'paid' ? '#059669' : '#dc2626'};font-weight:700">${inv.status === 'paid' ? 'مدفوعة ✓' : 'غير مدفوعة'}</span></td>
      </tr></table>
      <table><thead><tr><th>م</th><th>الصنف</th><th>الكمية</th><th>سعر الوحدة (شامل الضريبة)</th><th>الإجمالي (شامل الضريبة)</th></tr></thead>
      <tbody>${inv.items.map((it: any, i: number) => `<tr><td>${i + 1}</td><td>${it.name}</td><td>${it.qty}</td><td>${money(it.price)}</td><td>${money(it.qty * it.price)}</td></tr>`).join('')}</tbody></table>
      <div style="display:flex;justify-content:flex-end;margin-top:16px">
        <table style="width:280px;border:none">
          <tr><td style="border:none;padding:4px 0">الإجمالي قبل الضريبة (${st?.currency ?? ''})</td><td style="border:none;padding:4px 0;text-align:left" class="mono">${money(fig.net)}</td></tr>
          <tr><td style="border:none;padding:4px 0">ضريبة (${st?.vatRate ?? 0}%) (${st?.currency ?? ''})</td><td style="border:none;padding:4px 0;text-align:left" class="mono">${money(fig.vat)}</td></tr>
          <tr style="font-weight:800;font-size: var(--t-md)"><td style="border:none;border-top:2px solid #4f46e5;padding:8px 0;color:#4f46e5">${inv.status === 'paid' ? 'الإجمالي' : 'الإجمالي المستحق'} (${st?.currency ?? ''})</td><td style="border:none;border-top:2px solid #4f46e5;padding:8px 0;text-align:left" class="mono">${money(fig.total)}</td></tr>
        </table>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:48px">
        <div style="border-top:1px solid #999;padding-top:6px;width:180px;text-align:center;font-size: var(--t-xs)" class="muted">توقيع المستلم</div>
        <div style="border-top:1px solid #999;padding-top:6px;width:180px;text-align:center;font-size: var(--t-xs)" class="muted">الختم والاعتماد</div>
      </div>`, '');
    setPrinting(null);
  };

  return (
    <>
      <div className="kpis">
        <StatCard label={kind === 'sale' ? 'إجمالي المبيعات' : 'إجمالي المشتريات'} value={money(sum)} sub="جنيه" tone="primary" />
        <StatCard label="عدد الفواتير" value={all.length} />
        <StatCard label="غير مدفوعة" value={unpaid.length} tone={unpaid.length ? 'red' : 'green'} />
      </div>

      <div className="toolbar">
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'all', label: `الكل (${all.length})` },
          { key: 'paid', label: `مدفوعة (${all.filter(i => i.status === 'paid').length})` },
          { key: 'unpaid', label: `غير مدفوعة (${unpaid.length})` },
        ]} />
        <SearchBox value={q} onChange={setQ} />
        <Button variant="outline" onClick={() => download(`${kind}s.csv`, toCSV(all.map((i: any) => ({ id: i.no ?? shortId(i.id), date: i.date, partner: partnerName(data, i.partnerId), total: i.total, status: i.status }))))}>CSV</Button>
        <Button variant="outline" disabled={loadingMore} onClick={loadOlder}>{loadingMore ? '…' : 'فواتير أقدم'}</Button>
        <Button onClick={() => setCreating(true)}>+ فاتورة</Button>
      </div>

      <div className="card">
        <Table cols={['الرقم', 'الجهة', 'التاريخ', 'الأصناف', 'الإجمالي', 'الحالة', '']} rows={rows}
          render={i => [
            <span key="id" className="mono">{i.no ?? shortId(i.id)}</span>,
            <b key="p">{partnerName(data, i.partnerId)}</b>,
            <span key="d" className="mono">{fmtDate(i.date)}</span>,
            <span key="c">{i.items.length}</span>,
            <b key="t" className="mono">{money(i.total)}</b>,
            <Badge key="s" tone={i.kind === 'return' ? 'amber' : i.status === 'paid' ? 'green' : i.status === 'partial' ? 'amber' : 'red'}>{i.kind === 'return' ? 'مرتجع' : i.status === 'paid' ? 'مدفوعة' : i.status === 'partial' ? 'جزئي' : 'غير مدفوعة'}</Badge>,
            <div key="a" className="row">
              {i.status !== 'paid' && i.kind !== 'return' && <Button size="sm" onClick={() => setCollectId(i.id)}>تحصيل</Button>}
              {kind === 'sale' && i.kind !== 'return' && <Button size="sm" variant="outline" onClick={() => setRetId(i.id)}>مرتجع</Button>}
              <Button size="sm" variant="outline" onClick={() => doPrint(i.id)}>طباعة</Button>
              <Button size="sm" variant="outline" title="مشاركة عبر واتساب" onClick={() => doShare(i.id)}>واتساب</Button>
            </div>,
          ]} />
      </div>
      {creating && <InvoiceFormModal kind={kind} onClose={() => setCreating(false)} />}
      {retId && <ReturnModal invoiceId={retId} onClose={() => setRetId(null)} />}
      {collectId && (() => {
        const inv = data.invoices.find((x: any) => x.id === collectId);
        if (!inv) return null;
        const forInvoice = (data.payments ?? []).filter((p: any) => p.invoiceId === inv.id);
        return (
          <CollectModal
            invoice={{ id: inv.id, no: inv.no, total: inv.total, partnerId: inv.partnerId }}
            payments={forInvoice}
            onClose={() => setCollectId(null)}
            onCollect={({ payment, lines, status, outstanding: left }) => {
              // the payment and its entry are written here, in one place, so the ledger
              // cannot be told a different story than the invoice
              add('payments', payment);
              add('journals', {
                date: payment.date,
                note: `تحصيل فاتورة ${inv.no ?? '#' + shortId(inv.id)}`,
                ref: inv.id,
                source: 'payment',
                lines,
              });
              update('invoices', inv.id, { status, collected: (Number(inv.collected) || 0) + payment.amount });
              toast(left > 0 ? `تم تسجيل ${money(payment.amount)} — المتبقي ${money(left)}` : 'تم تسجيل التحصيل — الفاتورة مسددة');
            }}
          />
        );
      })()}
    </>
  );
}

export function partnerName(data: any, id: string): string {
  return data.partners.find((p: any) => p.id === id)?.name ?? '—';
}
