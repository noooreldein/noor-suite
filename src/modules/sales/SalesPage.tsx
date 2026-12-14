/** Sales & Purchases invoices list (shared, kind-driven). */
import { useEffect, useMemo, useState } from 'react';
import { paymentState, isOverdue, isStillOwed, SALE_STATES } from '../../lib/invoiceState';
import { invoiceStatus } from '../../lib/balance';
import { useStore } from '../../store/AppStore';
import { fromGross } from '../../lib/vat';
import { figuresFromLines } from '../../lib/invoiceMath';
import { Button } from '../../components/ui/Button';
import * as backend from '../../lib/backend';
import { Badge } from '../../components/ui/Badge';
import { SearchBox } from '../../components/ui/SearchBox';
import { FilterSheet } from '../../components/ui/FilterSheet';
import { Table } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import { StatCard } from '../../components/ui/StatCard';
import { money, num, CURRENCY } from '../../lib/format';
import { shortId } from '../../lib/id';
import { enqueue, markAttempt, removeQueued, loadQueue, isStuck, MAX_ATTEMPTS, type QueuedStockDoc } from '../../lib/stockQueue';
import { download, toCSV } from '../../lib/csv';
import { printHTML } from '../../lib/print';
import { fmtDate, today } from '../../lib/dates';
import { InvoiceFormModal } from './InvoiceFormModal';
import { ReturnModal } from './ReturnModal';
import { CollectModal } from './CollectModal';
import { RecordHistory } from '../../components/RecordHistory';
import { RowMenu, type RowAction } from '../../components/ui/RowMenu';
import { taxInvoiceGate } from '../../lib/etax/issuer';

/** The three figures a printed invoice shows, taken from the document itself.
 *
 * The paper used to compute VAT on top of the invoice total while the record treated
 * that total as what the customer paid, so a 64,000 invoice printed 72,960 due. The
 * document's own subtotal and VAT are the source now; only a row written before the
 * columns existed falls back to splitting its total.
 */
/** What the status cell says, and how loudly.
 *  Plain until the invoice is due, amber once it is worth chasing, red only when the due date
 *  has passed — otherwise every fresh invoice arrives in the problem colour and the colour
 *  stops meaning anything. */

/* The figures come from the document's own lines now, not from the total field it was saved
   with: a stored total cannot notice that a line changed underneath it. `drift` is what the
   stored field claims minus what the lines give, and the row says so when it is not zero instead
   of quietly printing one of the two. */
function figuresOf(inv: any, rate: number) {
  const f = figuresFromLines(inv, rate);
  return { net: f.net, vat: f.vat, total: f.total, drift: f.drift, legacy: f.source === 'stored' };
}

export function SalesPage({ kind }: { kind: 'sale' | 'purchase' }) {
  const { data, update, add, toast, appendMany } = useStore();
  // A list can be opened at a filter: the home screen's «فاتها ميعادها» number has to land on
  // exactly the set it counted, or the number and the list disagree the moment someone clicks.
  const [tab, setTab] = useState(() => {
    const want = sessionStorage.getItem('ns_sales_tab') ?? 'all';
    sessionStorage.removeItem('ns_sales_tab');
    return want;
  });
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [retId, setRetId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [printing, setPrinting] = useState<string | null>(null);
  const [collectId, setCollectId] = useState<string | null>(null);
  // collections that could not reach the server, kept with the id they were born with so a
  // replay is the same payment and the server answers it as a duplicate
  const [queued, setQueued] = useState<QueuedStockDoc[]>(() => loadQueue().filter(e => e.kind === 'payment'));
  // the reason a print was refused, shown in the row it was refused from — once, when the
  // person presses, rather than as a sentence repeated on every row in advance
  const [refusedPrint, setRefusedPrint] = useState<{ id: string; reason: string } | null>(null);
  // on a phone the first columns have to be the ones a person scans for: what it is, who it
  // is for, what it is worth, and whether it needs chasing. The date and the line count are
  // behind the swipe.
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 560px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 560px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
  return () => mq.removeEventListener('change', on);
  }, []);

  const [loadingMore, setLoadingMore] = useState(false);
  // A read that failed is not an empty list: the rows on screen are the last ones that arrived,
  // and saying so is the difference between «your filter matched nothing» and «we could not ask».
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  // Saved views: a filter someone uses every morning should be one press, not four. Stored per
  // list in this browser, because a view is a working habit, not a company record.
  const [views, setViews] = useState<{ name: string; tab: string; q: string }[]>(() => {
    try { return JSON.parse(localStorage.getItem('ns_views_sales') ?? '[]'); } catch { return []; }
  });
  const saveView = () => {
    const name = window.prompt('اسم العرض', tab === 'all' ? 'كل الفواتير' : tab);
    if (!name) return;
    const next = [...views.filter(v => v.name !== name), { name, tab, q }];
    setViews(next);
    localStorage.setItem('ns_views_sales', JSON.stringify(next));
  };
  useEffect(() => {
    const failed = backend.getLoadFailures().includes('invoices');
    setLoadFailed(failed ? 'تعذّر تحميل الفواتير من الخادم' : null);
  }, []);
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
    (tab === 'all' ? true
      : tab === 'overdue' ? isOverdue(i, today())
      : tab === 'return' ? i.kind === 'return'
      : (i.kind !== 'return' && i.status === tab)) &&
    (q === '' || partnerName(data, i.partnerId).includes(q) || i.id.includes(q))
  ), [all, tab, q, data]);

  const sum = all.reduce((s, i) => s + i.total, 0);
  // everything that still owes money: a part-paid invoice owes the rest, and a card about
  // money that leaves it out is a card that undercounts the debt
  const owed = all.filter(i => isStillOwed(i));
  // the same function the rows use, so the card and the list cannot disagree about one date
  // the same set the home screen counts: one function decides what «فاتها ميعادها» means
  const overdue = all.filter(i => isOverdue(i, today()));

  const taxGate = taxInvoiceGate(data.settings as any);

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
      `الإجمالي قبل الضريبة: ${money(fig.net, CURRENCY)}`,
      `الضريبة (${st?.vatRate ?? 0}%): ${money(fig.vat, CURRENCY)}`,
      `*الإجمالي: ${money(fig.total, CURRENCY)} ${st?.currency ?? ''}*`,
      inv.status === 'unpaid' ? '\nالحالة: غير مدفوعة — برجاء السداد' : '\nالحالة: مدفوعة',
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
    if (!gate.ok) { setRefusedPrint({ id, reason: gate.reason }); return; }
    setRefusedPrint(null);
    const fig = figuresOf(inv, st?.vatRate ?? 0);
    const partner = (data.partners ?? []).find((x: any) => x.id === inv.partnerId);
    printHTML('فاتورة', `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0d5a6b;padding-bottom:14px">
        <div>
          <h1 style="margin:0">${st?.companyName ?? ''}</h1>
          ${(() => { const id = st?.etax?.issuer?.id ?? (st as any)?.taxId ?? ''; return id
            ? `<div class="muted">الرقم الضريبي: ${id}</div>`
            : `<div class="muted" style="color:#b45309">الرقم الضريبي: غير مُسجَّل — أضفه من الإعدادات، فاتورة ضريبية بلا رقم ضريبي للبائع مش مستند سليم</div>`; })()}
        </div>
        <div style="text-align:left">
          <div style="font-size: var(--t-xl);font-weight:800;color:#0d5a6b">${kind === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'}</div>
          <div class="mono muted" style="font-size: var(--t-xs)">${inv.no ?? 'بدون رقم'}</div>
          <div class="muted">${fmtDate(inv.date)}</div>
        </div>
      </div>
      <table style="margin-top:16px;border:none"><tr>
        <td style="border:none;padding:4px 0"><b>${kind === 'sale' ? 'العميل' : 'المورد'}:</b> ${partnerName(data, inv.partnerId)}${partner ? `<div class="muted">${[partner.taxId ? `الرقم الضريبي: ${partner.taxId}` : 'الرقم الضريبي: غير مُسجَّل', partner.address ?? ''].filter(Boolean).join(' — ')}</div>` : ''}</td>
        <td style="border:none;padding:4px 0;text-align:left"><b>الحالة:</b> <span style="color:${inv.status === 'paid' ? '#059669' : '#dc2626'};font-weight:700">${inv.status === 'paid' ? 'مدفوعة ' : 'غير مدفوعة'}</span></td>
      </tr></table>
      <table><thead><tr><th>م</th><th>الصنف</th><th>الكمية</th><th>سعر الوحدة (شامل الضريبة)</th><th>الإجمالي (شامل الضريبة)</th></tr></thead>
      <tbody>${inv.items.map((it: any, i: number) => `<tr><td>${i + 1}</td><td>${it.name}</td><td>${it.qty}</td><td>${money(it.price, CURRENCY)}</td><td>${money(it.qty * it.price, CURRENCY)}</td></tr>`).join('')}</tbody></table>
      <div style="display:flex;justify-content:flex-end;margin-top:16px">
        <table style="width:280px;border:none">
          <tr><td style="border:none;padding:4px 0">الإجمالي قبل الضريبة (${st?.currency ?? ''})</td><td style="border:none;padding:4px 0;text-align:left" class="mono">${money(fig.net, CURRENCY)}</td></tr>
          <tr><td style="border:none;padding:4px 0">ضريبة (${st?.vatRate ?? 0}%) (${st?.currency ?? ''})</td><td style="border:none;padding:4px 0;text-align:left" class="mono">${money(fig.vat, CURRENCY)}</td></tr>
          <tr style="font-weight:800;font-size: var(--t-md)"><td style="border:none;border-top:2px solid #0d5a6b;padding:8px 0;color:#0d5a6b">${inv.status === 'paid' ? 'الإجمالي' : 'الإجمالي المستحق'} (${st?.currency ?? ''})</td><td style="border:none;border-top:2px solid #0d5a6b;padding:8px 0;text-align:left" class="mono">${money(fig.total, CURRENCY)}</td></tr>
        </table>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:48px">
        <div style="border-top:1px solid #999;padding-top:6px;width:180px;text-align:center;font-size: var(--t-xs)" class="muted">توقيع المستلم</div>
        <div style="border-top:1px solid #999;padding-top:6px;width:180px;text-align:center;font-size: var(--t-xs)" class="muted">الختم والاعتماد</div>
      </div>`, '');
    setPrinting(null);
  };

  /** Send a queued collection again: the same payment id, so a collection that already landed
   *  answers as a duplicate instead of collecting twice. */
  const replay = async (entry: QueuedStockDoc) => {
    const payment = entry.doc.payment;
    const lines = entry.doc.lines ?? [];
    const saved = await backend.savePayment(payment, lines);
    if (!saved.ok) {
      setQueued(markAttempt(entry.id, 'الخادم رفض التحصيل تاني'));
      return toast('لسه مرفوض — التحصيل فضل محفوظ بسببه', 'err');
    }
    setQueued(removeQueued(entry.id));
    const inv = data.invoices.find((x: any) => x.id === payment.invoiceId);
    if (inv) update('invoices', inv.id, {
      collected: saved.collected ?? (Number(inv.collected) || 0) + payment.amount,
      status: saved.status ?? inv.status,
    });
    toast(saved.duplicate ? 'التحصيل كان اتسجل — مفيش حاجة اتضاعفت' : 'التحصيل وصل — الخادم سجله مرة واحدة');
  };

  // one list of actions, used by the button row and by the phone menu: two renderings,
  // one definition, so they cannot drift apart
  const rowActions = (i: any): (RowAction & { primary?: boolean; muted?: boolean })[] => [
    ...(i.status !== 'paid' && i.kind !== 'return'
      // outline, like every row action: the page's fill belongs to «+ فاتورة». Two filled
      // petrol buttons in a column stop meaning "this is the action" and start meaning nothing.
      ? [{ label: 'تحصيل', onClick: () => setCollectId(i.id) }] : []),
    { label: 'طباعة', onClick: () => doPrint(i.id), muted: !taxGate.ok,
      title: taxGate.ok ? 'طباعة الفاتورة' : taxGate.reason },
    { label: 'واتساب', onClick: () => doShare(i.id), title: 'مشاركة عبر واتساب' },
    { label: 'سجل', onClick: () => setHistoryId(i.id), title: 'سجل المستند' },
    ...(kind === 'sale' && i.kind !== 'return'
      ? [{ label: 'مرتجع', onClick: () => setRetId(i.id), dangerous: true }] : []),
  ];

  return (
    <>
      {queued.length > 0 && (
        <div className="card" style={{ padding: 12, marginBottom: 12, border: '1px solid var(--warn)', background: 'var(--warn-fill)' }}>
          <b style={{ fontSize: 'var(--t-sm)', color: 'var(--warn-ink)' }}>{queued.length} تحصيل لم يصل للخادم</b>
          <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', marginTop: 2 }}>محفوظ بنفس رقم التحصيل، فلما يتعاد مش هيتحسب مرتين. اللي فشل {MAX_ATTEMPTS} مرات بيتقفل ويفضل هنا بسببه لحد ما حد يراجعه.
          </div>
          {queued.map(q => {
            const pay = q.doc?.payment ?? {};
            const inv = data.invoices.find((x: any) => x.id === pay.invoiceId);
            return (
              <div key={q.id} className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--t-xs)', marginTop: 4 }}>
                <span>
                  <b>{money(pay.amount ?? 0, CURRENCY)}</b>على فاتورة{' '}
                  <b className="mono">{inv?.no ?? shortId(pay.invoiceId ?? '')}</b>
                  {' — '}{partnerName(data, inv?.partnerId ?? pay.partnerId)}
                </span>
                <span>محاولات: {q.attempts}{isStuck(q) ? ' · متوقف' : ''}</span>
                <span style={{ color: 'var(--soft)' }}>{q.lastError ?? ''}</span>
                <button className="btn btn-ghost btn-sm" onClick={() => replay(q)}>إعادة المحاولة</button>
              </div>
            );
          })}
        </div>
      )}

      <div className="kpis">
        {/* a total is a fact, not emphasis: it stays in ink */}
        <StatCard label={kind === 'sale' ? 'إجمالي الفواتير شامل الضريبة' : 'إجمالي المشتريات شامل الضريبة'} value={money(sum, null)} unit={CURRENCY} />
        <StatCard label="عدد الفواتير" value={all.length} />
        {/* the card reads the same function the rows read, and says which number it is:
            «1 غير مدفوعة» while nothing is late, «1 فات ميعادها» when something is. One
            invoice, one reading, whichever surface you look at. */}
        <StatCard label={overdue.length ? 'فات ميعادها' : 'لسه متحصلش'}
          value={overdue.length || owed.length}
          sub={overdue.length ? `من ${owed.length} لسه متحصلش` : undefined}
          // amber while it is only money owed and needs chasing, red once something is past
          // due: the same two tones the dashboard uses, so one product cannot say «needs
          // chasing» in two colours
          tone={overdue.length ? 'red' : owed.length ? 'amber' : undefined} />
      </div>

      <div className="toolbar">
        {/* Below the breakpoint these render inside a sheet; the create button stays in
            the row, because that is the action a phone user came to this screen for. */}
        <FilterSheet count={tab === "all" ? 0 : 1}>
        {/* Every state the list can hold has a chip, so the counts add up to «الكل» and no row
            is reachable only by scrolling. «فاتها ميعادها» is a view over these, not a state of
            its own, so it is offered beside them and counted separately. */}
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'all', label: `الكل (${all.length})` },
          ...SALE_STATES.map(st => ({
            key: st.key as string,
            label: `${st.label} (${all.filter(i => st.key === 'return' ? i.kind === 'return' : (i.kind !== 'return' && i.status === st.key)).length})`,
          })),
          { key: 'overdue', label: `فاتها ميعادها (${overdue.length})` },
        ]} />
        <SearchBox value={q} onChange={setQ} />
        <Button variant="outline" onClick={saveView}>حفظ العرض</Button>
        {views.map(v => (
          <button key={v.name} className={`chip ${v.tab === tab && v.q === q ? 'on' : ''}`}
            onClick={() => { setTab(v.tab); setQ(v.q); }}>{v.name}</button>
        ))}
        <Button variant="outline" onClick={() => download(`${kind}s.csv`, toCSV(all.map((i: any) => ({ id: i.no ?? shortId(i.id), date: i.date, partner: partnerName(data, i.partnerId), total: i.total, status: i.status }))))}>CSV</Button>
        <Button variant="outline" disabled={loadingMore} onClick={loadOlder}>{loadingMore ? '…' : 'فواتير أقدم'}</Button>
        </FilterSheet>
        <Button onClick={() => setCreating(true)}>+ فاتورة</Button>
      </div>

      <div className="card">
        <Table cols={narrow
          ? ['الجهة', 'الإجمالي', 'الحالة', '']
          : ['الرقم', 'الجهة', 'التاريخ', 'الإجمالي', 'الحالة', '']}
          widths={narrow ? ['40%', '24%', '20%', '16%'] : undefined} rows={rows}
          error={loadFailed ? { msg: loadFailed, onRetry: () => location.reload() } : null}
          empty={q ? `مفيش فاتورة تطابق «${q}». جرّب جزء من اسم العميل أو رقم الفاتورة.` : tab === 'overdue' ? 'مفيش فاتورة فاتها ميعادها — كل المستحق لسه في وقته.' : 'مفيش فواتير في الشركة دي لسه. أول فاتورة بتتضاف من «+ فاتورة».'}
          storageKey="sales"
          density
          // the total of what is on screen, not of the page: a footer that sums the visible
          // rows and calls it the total is a wrong number with a confident font
          footer={narrow
            ? [<b key="t">الإجمالي</b>, <b key="v" className="mono">{money(rows.reduce((s2, i) => s2 + figuresOf(i, data.settings?.vatRate ?? 0).total, 0), CURRENCY)}</b>, '', '']
            : ['', <b key="t">الإجمالي</b>, '', <b key="v" className="mono">{money(rows.reduce((s2, i) => s2 + figuresOf(i, data.settings?.vatRate ?? 0).total, 0), CURRENCY)}</b>, '', '']}
          noteFor={(i: any) => {
            if (!refusedPrint || refusedPrint.id !== i.id) return null;
            return (
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 'var(--t-xs)', color: 'var(--warn-ink)' }}>{refusedPrint.reason}</span>
                <button className="btn btn-ghost btn-sm" onClick={() => setRefusedPrint(null)}>إغلاق</button>
              </div>
            );
          }}
          render={i => [
            ...(narrow ? [
              // on a phone the row is one thing: who it is for, with the document's own
              // number under the name, then what it is worth and whether it needs chasing
              <span key="id" style={{ display: 'block' }}>
                <b>{partnerName(data, i.partnerId)}</b>
                <span className="mono" style={{ display: 'block', fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{i.no ?? shortId(i.id)}</span>
              </span>,
            ] : [
              <span key="id" className="mono">{i.no ?? shortId(i.id)}</span>,
              <b key="p">{partnerName(data, i.partnerId)}</b>,
            ]),
            ...(narrow ? [] : [
              <span key="d" className="mono">{fmtDate(i.date)}</span>,
            ]),
            // the document's worth, from its lines; a row whose stored total disagrees says so
            // in its title rather than printing the field it was saved with
            <b key="t" className="mono" title={Math.abs(figuresOf(i, data.settings?.vatRate ?? 0).drift) > 0.005
              ? `الفاتورة محفوظة بإجمالي ${money(Number(i.total) || 0, CURRENCY)} والبنود بتقول ${money(figuresOf(i, data.settings?.vatRate ?? 0).total, CURRENCY)} — البنود هي المصدر`
              : undefined}>{money(figuresOf(i, data.settings?.vatRate ?? 0).total, CURRENCY)}</b>,
            (() => {
              if (i.kind === 'return') return <Badge key="s" tone="amber">مرتجع</Badge>;
              // paid is where an invoice is supposed to end up, so it is plain ink: colour
              // marks a problem, and being paid is not one
              if (i.status === 'paid') return <Badge key="s" tone="gray">مدفوعة</Badge>;
              // An invoice issued last week and not yet paid is normal, not a problem. Colour
              // marks a problem and nothing else: plain until it is due, amber once it needs
              // chasing, red only after the due date has passed.
              // the badge reads the state the payment rows describe, not the stored field
              const d = paymentState({ ...i, status: invoiceStatus(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).status }, today());
              // the long label («غير مدفوعة — فات ميعادها») is a sentence and a 78px column
              // turns it into three lines; on a phone the same state is one word, and the
              // chip row above is where the full sentence lives
              const short = d.tone === 'red' ? 'متأخرة' : d.tone === 'amber' ? 'تستحق' : d.label;
              return <Badge key="s" tone={d.tone}>{narrow ? short : d.label}</Badge>;
            })(),
            // the actions are one list: a row of buttons where there is room, one «⋯»
            // menu on a phone, where a row of five is either clipped or behind a swipe
            // that nobody reads as a control
            <div key="a" className="row actions-cell" style={{ gap: 4, flexWrap: 'nowrap' }}>
              {/* Two actions and a menu, at every width. Five buttons per row is most of a
                  1366 laptop's width and reads as a toolbar rather than a row: the two things
                  a person does from this list stay visible, and the rest are one press away. */}
              {/* On a phone the row has room for the menu and nothing else: two 34px buttons
                  plus a menu is 150px of a 390px screen, and the pinned cell then sat on top of
                  the row's own total — the figure the row exists to show was the one thing the
                  actions covered. One menu on a phone; the two named actions from 561px up. */}
              {(narrow ? [] : rowActions(i).filter(a => a.primary || a.label === 'طباعة')).map(a => (
                <Button key={a.label} size="sm" variant={a.primary ? undefined : 'outline'}
                  disabled={a.disabled} title={a.title} onClick={a.onClick}
                  style={a.muted ? { opacity: 0.45, borderStyle: 'dashed' } : undefined}>{a.label}</Button>
              ))}
              <RowMenu actions={narrow ? rowActions(i) : rowActions(i).filter(a => !a.primary && a.label !== 'طباعة')}
                // Two lines, no separator: the number on one, the name under it. A «·» between
                // a Latin document number and an Arabic name is the first thing to wrap, and
                // it left the dot hanging at the end of the first line with «م.» under it,
                // which reads as a stray half currency symbol. A separator only earns its
                // place when both sides stay on one line, and at 168px they do not.
                heading={<>
                  <bdi>{i.no ?? shortId(i.id)}</bdi>
                  {partnerName(data, i.partnerId) ? <div><bdi>{partnerName(data, i.partnerId)}</bdi></div> : null}
                </>} />
            </div>,
          ]} />
      </div>
      {creating && <InvoiceFormModal kind={kind} onClose={() => setCreating(false)} />}
      {retId && <ReturnModal invoiceId={retId} onClose={() => setRetId(null)} />}
      {historyId && (
        <RecordHistory recordId={historyId} title="المستند"
          onClose={() => setHistoryId(null)} />
      )}
      {collectId && (() => {
        const inv = data.invoices.find((x: any) => x.id === collectId);
        if (!inv) return null;
        const forInvoice = (data.payments ?? []).filter((p: any) => p.invoiceId === inv.id);
        return (
          <CollectModal
            invoice={{ id: inv.id, no: inv.no, total: inv.total, partnerId: inv.partnerId }}
            payments={forInvoice}
            onClose={() => setCollectId(null)}
            onCollect={async ({ payment, lines, status, outstanding: left }) => {
              // the server writes the payment, its entry and the invoice's collected amount in
              // one call, against the invoice's own balance under a lock; nothing is applied
              // here until it has accepted, so a refusal cannot leave a screen showing money
              // the ledger never heard about
              const saved = await backend.savePayment(payment, lines);
              if (!saved.ok) {
                setQueued(enqueue({ id: payment.id, kind: 'payment', orderId: inv.id, doc: { payment, lines } }));
                setQueued(markAttempt(payment.id, 'الخادم رفض التحصيل'));
                return { ok: false, message: 'الخادم رفض التحصيل — غالباً المتبقي اتغير على جهاز تاني. مفيش حاجة اتسجلت هنا.' };
              }
              setQueued(removeQueued(payment.id));
              const after = saved.collected ?? (Number(inv.collected) || 0) + payment.amount;
              const st = saved.status ?? status;
              const rest = saved.outstanding ?? Math.max(0, (Number(inv.total) || 0) - after);
              add('payments', payment);
              add('journals', {
                date: payment.date,
                note: `تحصيل فاتورة ${inv.no ?? '#' + shortId(inv.id)}`,
                ref: inv.id,
                source: 'payment',
                lines,
              });
              update('invoices', inv.id, { status: st, collected: after });
              toast(saved.duplicate
                ? 'التحصيل ده كان اتسجل قبل كده — مفيش حاجة اتضاعفت'
                : rest > 0 ? `تم تسجيل ${money(payment.amount, CURRENCY)} — المتبقي ${money(rest, CURRENCY)}` : 'تم تسجيل التحصيل — الفاتورة مسددة');
              return { ok: true };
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
