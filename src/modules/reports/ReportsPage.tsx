/** Reports hub — analytics across all modules. */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Tabs } from '../../components/ui/Tabs';
import { Table } from '../../components/ui/Table';
import { agingReport, statementFor, dueDateFor } from '../../lib/receivables';
import { today } from '../../lib/dates';
import { BarChart } from '../../components/charts/BarChart';
import { incomeStatement } from '../../lib/accounting';
import { LineChart } from '../../components/charts/LineChart';
import { DonutChart } from '../../components/charts/DonutChart';
import { StatCard } from '../../components/ui/StatCard';
import { Badge } from '../../components/ui/Badge';
import { money, num, CURRENCY} from '../../lib/format';
import { lastMonths, monthKey, monthName, fmtDate } from '../../lib/dates';
import { printHTML } from '../../lib/print';
import { Button } from '../../components/ui/Button';
import * as backend from '../../lib/backend';
import { DateField } from '../../components/ui/DateField';

export function ReportsPage() {
  const { data } = useStore();
  const [tab, setTab] = useState('sales');
  const [asOf, setAsOf] = useState(today());
  const [openClient, setOpenClient] = useState<string | null>(null);
  // the aging report reads the payment rows: a customer who paid is not chased because a stored
  // field was never patched
  const owedCtx = useMemo(() => ({ payments: data.payments ?? [], vatRate: data.settings?.vatRate ?? 0 }), [data.payments, data.settings?.vatRate]);
  const localAging = useMemo(() => agingReport(data.invoices, data.partners, asOf, undefined, owedCtx), [data.invoices, data.partners, asOf, owedCtx]);

  // The browser only holds the most recent invoices now, so the ageing report
  // asks the database, which sees all of them. The shape is mapped onto the one
  // the screen already renders.
  const [remoteAging, setRemoteAging] = useState<any | null>(null);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setRemoteAging(null); return; }
    backend.agingReportRemote(asOf).then(r => { if (alive) setRemoteAging(r); }).catch(() => {});
    return () => { alive = false; };
  }, [asOf]);

  const aging = useMemo(() => {
    if (!remoteAging) return localAging;
    const b = remoteAging.buckets ?? {};
    return {
      total: Number(remoteAging.outstanding ?? 0),
      late: (remoteAging.clients ?? []).reduce((s: number, c: any) => s + Number(c.late ?? 0), 0),
      buckets: { d0: Number(b.d0 ?? 0), d31: Number(b.d31 ?? 0), d61: Number(b.d61 ?? 0), d90: Number(b.d90 ?? 0) },
      clients: (remoteAging.clients ?? []).map((c: any) => ({
        partnerId: c.partnerId, partnerName: c.name,
        total: Number(c.total ?? 0), late: Number(c.late ?? 0),
        buckets: { d0: Number(c.buckets?.d0 ?? 0), d31: Number(c.buckets?.d31 ?? 0), d61: Number(c.buckets?.d61 ?? 0), d90: Number(c.buckets?.d90 ?? 0) },
      })),
    } as any;
  }, [remoteAging, localAging]);
  const cur = data.settings?.currency ?? 'ج.م';

  const sales = data.invoices.filter(i => i.kind === 'sale');
  const purchases = data.invoices.filter(i => i.kind === 'purchase');

  const monthlySales = useMemo(() => lastMonths(6).map(k => ({
    label: monthName(k),
    value: sales.filter(i => monthKey(i.date) === k).reduce((s, i) => s + i.total, 0),
  })), [sales]);

  const monthlyPurchases = useMemo(() => lastMonths(6).map(k => ({
    label: monthName(k),
    value: purchases.filter(i => monthKey(i.date) === k).reduce((s, i) => s + i.total, 0),
  })), [purchases]);

  const topProducts = useMemo(() => {
    const m = new Map<string, number>();
    sales.forEach(i => i.items.forEach((it: any) => m.set(it.name, (m.get(it.name) ?? 0) + it.qty)));
    return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 7);
  }, [sales]);

  const profitSeries = useMemo(() => monthlySales.map((s, i) => ({
    label: s.label, value: s.value - monthlyPurchases[i].value,
  })), [monthlySales, monthlyPurchases]);

  // A margin is not a profit, so the page shows both rather than letting one stand in
  // for the other. The net comes from the ledger — ns_net_profit_monthly, the same
  // accounts and lines the income statement and the dashboard's card read — and in the
  // demo from incomeStatement() month by month, which is that same computation.
  const [ledgerNet, setLedgerNet] = useState<{ label: string; value: number }[] | null>(null);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setLedgerNet(null); return; }
    backend.netProfitMonthly(6).then(rows => {
      if (!alive || !rows) return;
      const byMonth = new Map<string, number>(rows.map((r: any) => [r.month, Number(r.net ?? 0)]));
      setLedgerNet(lastMonths(6).map(k => ({ label: monthName(k), value: byMonth.get(k) ?? 0 })));
    }).catch(() => {});
    return () => { alive = false; };
  }, [data.journals.length]);

  const netSeries = useMemo(() => {
    if (ledgerNet) return ledgerNet;
    if (backend.getMode() === 'cloud') return null;
    const keys = lastMonths(6);
    return keys.map(k => {
      const [y, m] = k.split('-').map(Number);
      const first = `${k}-01`;
      const last = `${k}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
      return { label: monthName(k), value: incomeStatement(data.accounts as any, data.journals as any, first, last).net };
    });
  }, [ledgerNet, data.accounts, data.journals]);

  const printSales = () => printHTML('تقرير المبيعات', `
    <h1>تقرير المبيعات — ${data.settings.companyName}</h1>
    <table><thead><tr><th>الشهر</th><th>المبيعات</th><th>المشتريات</th><th>هامش المبيعات</th></tr></thead><tbody>
    ${monthlySales.map((s, i) => `<tr><td>${s.label}</td><td>${money(s.value, CURRENCY)}</td><td>${money(monthlyPurchases[i].value, CURRENCY)}</td><td>${money(s.value - monthlyPurchases[i].value, CURRENCY)}</td></tr>`).join('')}
    </tbody></table>`);

  return (
    <>
      <div className="toolbar">
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'sales', label: 'المبيعات والهامش' },
          { key: 'inventory', label: 'المخزون' },
          { key: 'hr', label: 'الموظفون' },
          { key: 'aging', label: 'أعمار الديون' },
        ]} />
        <div className="grow" />
        <Button variant="outline" onClick={printSales}> طباعة التقرير</Button>
      </div>

      {tab === 'aging' && (
        <>
          <div className="toolbar">
            <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
              <div>
                <label className="field">التقرير بتاريخ</label>
                <DateField value={asOf} onChange={(iso) => setAsOf(iso || today())} />
              </div>
            </div>
            <div className="grow" />
            <Button variant="outline" onClick={() => printHTML('أعمار الديون', `
              <h1>أعمار الديون — ${data.settings.companyName}</h1>
              <div class="muted">بتاريخ ${asOf}</div>
              <table><thead><tr><th>العميل</th><th>الإجمالي</th><th>متأخر</th><th>0-30</th><th>31-60</th><th>61-90</th><th>90+</th></tr></thead><tbody>
              ${aging.clients.map((c: any) => `<tr><td>${c.partnerName}</td><td>${money(c.total, CURRENCY)}</td><td>${money(c.late, CURRENCY)}</td><td>${money(c.buckets.d0, CURRENCY)}</td><td>${money(c.buckets.d31, CURRENCY)}</td><td>${money(c.buckets.d61, CURRENCY)}</td><td>${money(c.buckets.d90, CURRENCY)}</td></tr>`).join('')}
              </tbody><tfoot><tr><th>الإجمالي</th><th>${money(aging.total, CURRENCY)}</th><th></th><th>${money(aging.buckets.d0, CURRENCY)}</th><th>${money(aging.buckets.d31, CURRENCY)}</th><th>${money(aging.buckets.d61, CURRENCY)}</th><th>${money(aging.buckets.d90, CURRENCY)}</th></tr></tfoot></table>`)}> طباعة</Button>
          </div>

          <div className="kpis">
            <StatCard label="0-30 يوم" value={money(aging.buckets.d0, null)} sub={cur} unit={CURRENCY} />
            <StatCard label="31-60 يوم" value={money(aging.buckets.d31, null)} sub={cur} tone="amber" unit={CURRENCY} />
            <StatCard label="61-90 يوم" value={money(aging.buckets.d61, null)} sub={cur} tone="red" unit={CURRENCY} />
            <StatCard label="أكتر من 90" value={money(aging.buckets.d90, null)} sub={cur} tone="red" unit={CURRENCY} />
          </div>

          <div className="card">
            <div className="card-head"><h3>الديون حسب العميل — {money(aging.total, CURRENCY)} {cur}</h3></div>
            <Table cols={['العميل', 'الإجمالي', 'متأخر', '0-30', '31-60', '61-90', '90+', '']}
              rows={aging.clients} empty="مفيش ديون مفتوحة — كل الفواتير مدفوعة"
              render={(c: any) => [
                <b key="n">{c.partnerName}</b>,
                <span key="t" className="mono">{money(c.total, CURRENCY)}</span>,
                <span key="l" className="mono" style={{ color: c.late > 0 ? 'var(--bad)' : undefined }}>{money(c.late, CURRENCY)}</span>,
                <span key="a" className="mono">{money(c.buckets.d0, CURRENCY)}</span>,
                <span key="b" className="mono">{money(c.buckets.d31, CURRENCY)}</span>,
                <span key="c" className="mono">{money(c.buckets.d61, CURRENCY)}</span>,
                <span key="d" className="mono">{money(c.buckets.d90, CURRENCY)}</span>,
                <div key="x" className="row">
                  <Button size="sm" variant="outline" onClick={() => setOpenClient(openClient === c.partnerId ? null : c.partnerId)}>
                    {openClient === c.partnerId ? 'إغلاق' : 'الفواتير'}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => {
                    const st = statementFor(data.invoices, c.partnerId, owedCtx);
                    printHTML('كشف حساب', `
                      <h1>كشف حساب — ${c.partnerName}</h1>
                      <div class="muted">${data.settings.companyName} · بتاريخ ${asOf}</div>
                      <table><thead><tr><th>التاريخ</th><th>الاستحقاق</th><th>القيمة</th><th>المتبقي</th></tr></thead><tbody>
                      ${st.rows.map(r => `<tr><td>${r.date}</td><td>${r.dueDate}</td><td>${money(r.total, CURRENCY)}</td><td>${money(r.outstanding, CURRENCY)}</td></tr>`).join('')}
                      </tbody></table>
                      <div class="tot"><span>الرصيد المستحق</span><span>${money(st.balance, CURRENCY)}</span></div>`);
                  }}>كشف حساب</Button>
                </div>,
              ]} />
            {openClient && (
              <div className="card-body">
                <Table cols={['الفاتورة', 'التاريخ', 'الاستحقاق', 'متأخر بأيام', 'المتبقي']}
                  rows={aging.rows.filter((r: any) => r.partnerId === openClient)}
                  render={(r: any) => [
                    <span key="r" className="mono">{r.ref}</span>,
                    <span key="d" className="mono">{r.date}</span>,
                    <span key="u" className="mono">{r.dueDate}</span>,
                    <span key="l" className="mono" style={{ color: r.daysLate > 0 ? 'var(--bad)' : 'var(--soft)' }}>{r.daysLate}</span>,
                    <b key="o" className="mono">{money(r.outstanding, CURRENCY)}</b>,
                  ]} />
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'sales' && (
        <>
          <div className="kpis">
            <StatCard label="إجمالي المبيعات" value={money(sales.reduce((s, i) => s + i.total, 0), null)} unit={CURRENCY} />
            <StatCard label="إجمالي المشتريات" value={money(purchases.reduce((s, i) => s + i.total, 0), null)} unit={CURRENCY} />
            {/* an average is money: two decimals, like every other figure on the page — num()
                printed it as 28,603.333 beside totals that carry two */}
            <StatCard label="متوسط الفاتورة" value={money(sales.length ? sales.reduce((s, i) => s + i.total, 0) / sales.length : 0, null)} tone="primary" unit={CURRENCY} />
          </div>
          <div className="grid-2">
            <div className="card"><div className="card-head"><h3>المبيعات الشهرية (ج.م)</h3></div><div className="card-body"><BarChart data={monthlySales} /></div></div>
            <div className="card"><div className="card-head"><h3>هامش المبيعات الشهري (مبيعات − مشتريات)</h3></div><div className="card-body"><LineChart data={profitSeries} /></div></div>
          </div>
          {/* the two words side by side, each saying where it comes from, so neither can be
              read as the other: a margin is invoices, the net is the books */}
          <div className="card mt"><div className="card-head"><h3>صافي الربح الشهري (دفتر الأستاذ) — ج.م</h3></div><div className="card-body">
            {netSeries
              ? <>
                  {/* a line shows a trend; the figure has to be readable too */}
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 'var(--t-sm)' }}>آخر شهر مسجّل: <b className="mono">{netSeries[netSeries.length - 1].label}</b></span>
                    <b className="mono" style={{ color: netSeries[netSeries.length - 1].value < -0.005 ? 'var(--bad)' : 'var(--ink)' }}>
                      {money(netSeries[netSeries.length - 1].value, CURRENCY)}
                    </b>
                  </div>
                  <LineChart data={netSeries} />
                </>
              : <div className="empty">صافي الربح الشهري بيتحدّث من دفتر الأستاذ بعد ترقية قاعدة البيانات — الهامش فوق محسوب من الفواتير ومش نفس الرقم.</div>}
            <p className="row-note">الهامش فوق = فواتير بيع ناقص فواتير شراء. الصافي هنا = إيرادات ومصروفات دفتر الأستاذ، المرتبات جوّاها.</p>
          </div></div>
        </>
      )}

      {tab === 'inventory' && (
        <>
          <div className="card"><div className="card-head"><h3>المنتجات الأكثر مبيعاً (قطعة)</h3></div><div className="card-body"><BarChart data={topProducts} /></div></div>
          <div className="grid-2 mt">
            <div className="card"><div className="card-head"><h3>قيمة المخزون حسب التصنيف</h3></div><div className="card-body">
              <DonutChart data={(() => {
                const m = new Map<string, number>();
                data.products.forEach(p => m.set(p.category, (m.get(p.category) ?? 0) + p.stock * p.cost));
                return [...m.entries()].map(([label, value]) => ({ label, value }));
              })()} />
            </div></div>
            <div className="card"><div className="card-head"><h3>حالة المخزون</h3></div><div className="card-body">
              <div className="row" style={{ justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--line)' }}><span>إجمالي المنتجات</span><b>{data.products.length}</b></div>
              <div className="row" style={{ justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--line)' }}><span>تحت حد الطلب</span><Badge tone="amber">{data.products.filter(p => p.stock <= p.minStock).length}</Badge></div>
              <div className="row" style={{ justifyContent: 'space-between', padding: '9px 0' }}><span>نفدت</span><Badge tone="red">{data.products.filter(p => p.stock === 0).length}</Badge></div>
            </div></div>
          </div>
        </>
      )}

      {tab === 'hr' && (
        <div className="card"><div className="card-head"><h3>الرواتب حسب الموظف (ج.م)</h3></div><div className="card-body">
          <BarChart data={data.employees.map(e => ({ label: e.name.split(' ')[0], value: e.salary }))} color="var(--warn)" />
          <div style={{ marginTop: 12 }}>
            {data.employees.map(e => (
              <div key={e.id} className="row" style={{ justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--line)', fontSize: 'var(--t-xs)' }}>
                <span>{e.name} — {e.role}</span>
                <span className="mono">{money(e.salary, CURRENCY)} — تعيين {fmtDate(e.hiredAt)}</span>
              </div>
            ))}
          </div>
        </div></div>
      )}
    </>
  );
}
