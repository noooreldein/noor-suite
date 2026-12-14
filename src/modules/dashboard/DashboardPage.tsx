/** The home screen: what this person has to do today.
 *
 *  It used to be a dashboard — four KPI cards, a six-month bar chart, a stock donut, a task
 *  widget and a red overdue banner — which is a poster of the business rather than a place to
 *  work. A shopkeeper opening this between customers needs the three things that are waiting
 *  for them and a way into each one; the figures live in the reports, where they are the
 *  subject rather than the wallpaper.
 *
 *  So: three rows, each a count that opens the list filtered to exactly the set it counted.
 *  Nothing here is a number a person cannot act on, and no number appears twice on the screen
 *  with two different values.
 */
import { useMemo } from 'react';
import { useRoute } from '../../router/router';
import { useStore } from '../../store/AppStore';
import { today } from '../../lib/dates';
import { isOverdue } from '../../lib/invoiceState';
import { money, num, CURRENCY } from '../../lib/format';
import { Reveal } from '../../components/ui/Reveal';
import { CountUp } from '../../components/ui/CountUp';
import { BarChart } from '../../components/charts/BarChart';
import { StatCard } from '../../components/ui/StatCard';
import { incomeStatement, DEFAULT_COA } from '../../lib/accounting';
import { monthBreakEven } from '../../lib/breakeven';
import { invoiceBalance, invoiceStatus } from '../../lib/balance';
import { figuresFromLines } from '../../lib/invoiceMath';
import { lastMonths, monthKey, monthName } from '../../lib/dates';

export function DashboardPage() {
  const { data, reseed, toast } = useStore();
  const [, navigate] = useRoute();

  const isEmpty = !data.products.length && !data.invoices.length && !data.partners.length;

  // Every count comes from a shared predicate, because the same set is counted here and shown
  // there: home said 9 overdue while the list showed 8 when the two screens each decided for
  // themselves what the word meant.
  const overdue = useMemo(
    () => (data.invoices ?? [])
      .map((i: any) => ({ ...i, status: invoiceStatus(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).status }))
      .filter((i: any) => isOverdue(i, today())),
    [data.invoices]);
  const dueToday = useMemo(
    () => (data.invoices ?? []).filter((i: any) =>
      i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled' && String(i.dueDate) === today()),
    [data.invoices]);
  const lowStock = useMemo(
    () => (data.products ?? []).filter((p: any) => Number(p.stock) <= Number(p.minStock)),
    [data.products]);

  // What a document still owes, not what it was for. A part-paid invoice in the overdue list
  // was counted at its whole total, so six overdue invoices read 65,450 beside a receivables
  // card that said 54,818: the two numbers describe the same customers and could not both
  // be right.
  /* What a document still owes, from the payment rows recorded against it - not the difference
     of two stored fields. A payment is a thing that happened, so it is a row, and a balance that
     ignores the rows is a number that was right once. A legacy document with no rows keeps its
     stored collected figure and says so. */
  const remaining = (i: any) => invoiceBalance(i, (data.payments ?? []) as any, data.settings?.vatRate ?? 0).owed;
  const overdueTotal = overdue.reduce((t: number, i: any) => t + remaining(i), 0);
  const dueTodayTotal = dueToday.reduce((t: number, i: any) => t + remaining(i), 0);
  // The month the KPI row is about, and the six months behind the chart. Both read the same
  // invoices the reports page reads, so the dashboard and the reports cannot disagree about a
  // month's sales: if they did, the buyer's second click would contradict the first screen.
  const thisMonth = monthKey(today());
  // A cancelled document is not a sale and not a purchase: it posts nothing, so counting it
  // here made the KPI read 16 invoices where the ledger had 15, and the gross behind the net
  // revenue one document too high.
  const monthSales = (data.invoices ?? []).filter((i: any) => i.kind === 'sale' && i.status !== 'cancelled' && monthKey(String(i.date)) === thisMonth);
  const monthPurchases = (data.invoices ?? []).filter((i: any) => i.kind === 'purchase' && i.status !== 'cancelled' && monthKey(String(i.date)) === thisMonth);
  const salesTotal = monthSales.reduce((s: number, i: any) => s + Number(i.total || 0), 0);
  const purchaseTotal = monthPurchases.reduce((s: number, i: any) => s + Number(i.total || 0), 0);
  const pl = useMemo(
    () => incomeStatement(DEFAULT_COA, (data.journals ?? []) as any, `${thisMonth}-01`, today()),
    [data.journals, thisMonth]);
  // What the month has to sell to cover its own costs. Sales, the cost of what was sold and the
  // month's expenses live in three modules; this is the one figure that needs all three, and the
  // one a shopkeeper cannot do in their head. The margin it divides by is measured, not assumed,
  // and when there is nothing to measure the card says so instead of printing a number.
  const be = useMemo(() => {
    const [y, m] = thisMonth.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return monthBreakEven(
      DEFAULT_COA as any,
      (data.journals ?? []) as any,
      `${thisMonth}-01`,
      `${thisMonth}-${String(lastDay).padStart(2, '0')}`,
      today(),
    );
  }, [data.journals, thisMonth]);
  const outstanding = (data.invoices ?? [])
    .filter((i: any) => i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled')
    .reduce((s: number, i: any) => s + remaining(i), 0);
  const openTasks = (data.tasks ?? []).filter((t: any) => t.stage !== 'done' && t.status !== 'done');
  const cogsRow = pl.expenses.find((r: any) => r.code === '5101');
  const cogs = cogsRow ? cogsRow.amount : 0;
  const expenses = Math.round((pl.totalExp - cogs) * 100) / 100;
  const monthlySales = useMemo(() => lastMonths(6).map(k => ({
    label: monthName(k),
    // net of VAT, and net of the returns, so the bar for this month equals the sales card
    // beside it instead of sitting 14% above it with a refund counted as a sale
    // Net of VAT and net of returns, from the same function the sales row uses: the chart and the
    // row beside it describe the same invoices, so they read one derivation rather than two sums
    // that happen to agree today.
    value: (data.invoices ?? [])
      .filter((i: any) => (i.kind === 'sale' || i.kind === 'return') && i.status !== 'cancelled' && monthKey(String(i.date)) === k)
      .reduce((s: number, i: any) => s + figuresFromLines(i, data.settings?.vatRate ?? 0).net, 0),
  })), [data.invoices]);

  const oldestDays = overdue.reduce((d: number, i: any) => {
    const days = Math.floor((Date.parse(today()) - Date.parse(String(i.dueDate))) / 86400000);
    return Math.max(d, days);
  }, 0);

  if (isEmpty) return (
    <div className="card empty-state first-run">
      {/* An empty workspace is the first screen a new customer sees, so the mark has to be a
          drawing and not an empty box. One monochrome outline at one stroke width, inheriting the
          soft ink: no second colour, no icon language. */}
      <div className="es-icon" aria-hidden="true">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 9.5 5.7 4h12.6L20 9.5" />
          <path d="M4.6 9.5V19a1 1 0 0 0 1 1h12.8a1 1 0 0 0 1-1V9.5" />
          <path d="M4 9.5a2.4 2.4 0 0 0 4.8 0 2.4 2.4 0 0 0 4.8 0 2.4 2.4 0 0 0 4.8 0" />
          <path d="M9.6 20v-5.2h4.8V20" />
        </svg>
      </div>
      <h3>نظامك جاهز — ابدأ أول خطوة</h3>
      <p>أضف منتجاتك وعملاءك وأصدر أول فاتورة — تُنشأ جميع التقارير تلقائياً من بياناتك الفعلية.</p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        <button className="btn btn-primary" onClick={() => navigate('inventory')}>إضافة منتجات</button>
        <button className="btn" style={{ border: '1px solid var(--line)' }} onClick={() => navigate('partners')}>إضافة عملاء وموردين</button>
        <button className="btn" style={{ border: '1px solid var(--line)' }} onClick={() => navigate('pos')}>تجربة نقطة البيع</button>
      </div>
    </div>
  );

  return (
    <div className="dash">
    <div className="card work-today">
      <div className="card-head"><h3>أعمل إيه دلوقتي</h3></div>
      {/* The entrance waits for the rows: `when` is true only once the workspace has data,
          which is the difference between a reveal and a flash of nothing. */}
      <Reveal when={!isEmpty} className="card-body">
        {/* The one figure on this screen that needs three modules at once: what was invoiced, what
            the goods sold had cost, and what the month has committed to rent, salaries and the rest.
            It is first because it is the only row here that changes what the reader does with the
            rest of the month, not what they do this afternoon. */}
        <button className="work-row" onClick={() => navigate('accounting')}>
          <span className="work-what">
            <b>تعادل الشهر</b>
            <span className="work-sub">{be.requiredSales === null
              ? 'مفيش مبيعات كفاية لحساب هامش الربح — الرقم مش معروف، مش صفر'
              : be.covered
                ? `الشهر غطّى مصاريفه وفوق التعادل ${money(-(be.gap ?? 0), null)} · فاضل ${be.daysLeft} يوم · هامش ${Math.round((be.margin.ratio ?? 0) * 100)}%`
                : `باع ${money(be.monthSales, null)} · فاضل ${money(be.gap ?? 0, null)} على ${be.daysLeft} يوم، يعني ${money(be.perDay, null)} في اليوم · هامش ${Math.round((be.margin.ratio ?? 0) * 100)}%`}</span>
          </span>
          <span className="work-num mono">{be.requiredSales === null ? '—' : be.daysLeft}</span>
          <span className="work-amount mono">{be.requiredSales === null ? '—' : money(be.requiredSales, CURRENCY)}</span>
        </button>

        <button className="work-row" onClick={() => { sessionStorage.setItem('ns_sales_tab', 'overdue'); navigate('sales'); }}>
          <span className="work-what">
            <b>فواتير فاتها ميعادها</b>
            <span className="work-sub">{overdue.length ? `أقدمها متأخرة ${oldestDays} يوم` : 'مفيش فاتورة متأخرة'}</span>
          </span>
          <span className="work-num mono"><CountUp value={overdue.length} /></span>
          <span className="work-amount mono">{money(overdueTotal, CURRENCY)}</span>
        </button>

        <button className="work-row" onClick={() => { sessionStorage.setItem('ns_sales_tab', 'unpaid'); navigate('sales'); }}>
          <span className="work-what">
            <b>فواتير مستحقة النهاردة</b>
            <span className="work-sub">{dueToday.length ? 'سلّمها قبل قفل اليوم' : 'مفيش مستحق النهاردة'}</span>
          </span>
          <span className="work-num mono"><CountUp value={dueToday.length} /></span>
          <span className="work-amount mono">{money(dueTodayTotal, CURRENCY)}</span>
        </button>

        <button className="work-row" onClick={() => { sessionStorage.setItem('ns_inv_low', '1'); navigate('inventory'); }}>
          <span className="work-what">
            <b>أصناف تحت حد الطلب</b>
            <span className="work-sub">{lowStock.length ? lowStock.slice(0, 2).map((p: any) => p.name).join(' · ') : 'المخزون فوق الحدود'}</span>
          </span>
          <span className="work-num mono"><CountUp value={lowStock.length} /></span>
          <span className="work-amount" />
        </button>
      </Reveal>
      {/* The figures are not gone, they have a home: a line, not a card wall. */}
      <div className="card-foot">
        <button className="link-btn" onClick={() => navigate('reports')}>الأرقام كلها — المبيعات والمصروفات وصافي الربح — في التقارير</button>
      </div>
    </div>

    {/* Under the queue: the month in four numbers, the six months behind it, what is being
        worked on, and what is running out. Same invoices and same ledger the reports page
        reads, so no figure here can disagree with the screen it opens. */}
    <Reveal when={!isEmpty} className="dash-kpis">
      {/* Ink is colour too. A good month of sales is not work to do, and neither is a profit
          that happens to be positive: only the two cards a reader must act on carry a hue —
          money owed to them, and a loss. Everything else is ordinary ink, so a coloured
          figure always means "this one is your job". */}
      <StatCard label="مبيعات الشهر" value={money(pl.totalRev, null)} sub={`${monthSales.length} فاتورة، صافي بدون ض.ق.م`} />
      <StatCard label="تكلفة المبيعات" value={money(cogs, null)} sub="بضاعة خرجت من المخزن" />
      <StatCard label="مصروفات الشهر" value={money(expenses, null)} sub="إيجار ورواتب ومرافق" />
      <StatCard label="صافي الربح" value={money(pl.net, null)}
        sub={pl.net < 0 ? 'خسارة الشهر ده' : 'بعد التكلفة والمصروفات'} tone={pl.net < 0 ? 'red' : undefined} />
      <StatCard label="مستحق على العملاء" value={money(outstanding, null)} sub="رصيد تراكمي، مش مبيعات الشهر" tone="amber" />
    </Reveal>

    {/* Said once, on the page that shows the figures: a first-run visitor is looking at the
        demo's numbers, not at a business. A demo that admits it is a demo reads as confident; one
        that lets a visitor believe 382,526.32 is theirs reads as a trick. */}
    {data.settings?.seededDemo && (
      <p className="seed-note">
        الأرقام اللي فوق بيانات تجريبية جاهزة، مش شغل شركتك — وأي حاجة تضيفها بتتحفظ على جهازك وتفضل موجودة بعد ما تعمل ريفريش.{' '}
        {/* The reset sits where the demo admits what it is, because that is the sentence a
            visitor reads before deciding whether to type anything: the next person on this
            browser should not inherit this one's mess, and a demo nobody can put back is a
            demo that gets worse every time it is shown. */}
        <button
          className="link-btn"
          onClick={() => {
            if (!confirm('إعادة تعيين الديمو؟ اللي على الجهاز هيتشال وترجع بيانات تجريبية جديدة من الأول.')) return;
            reseed();
            toast('اتعملت إعادة تعيين — البيانات التجريبية جديدة من الأول');
          }}
        >إعادة تعيين الديمو</button>
      </p>
    )}

    <div className="dash-two">
      <div className="card">
        <div className="card-head"><h3>المبيعات آخر ٦ شهور</h3></div>
        <div className="card-body">
          <BarChart data={monthlySales} height={190} />
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h3>أصناف تحت حد الطلب</h3></div>
        <div className="card-body">
          {lowStock.length === 0
            ? <p className="muted">المخزون فوق الحدود.</p>
            : lowStock.slice(0, 5).map((p: any) => (
                <button key={p.id} className="work-row" onClick={() => { sessionStorage.setItem('ns_inv_low', '1'); navigate('inventory'); }}>
                  <span className="work-what">
                    <b>{p.name}</b>
                    <span className="work-sub">المتاح {num(p.stock)} · حد الطلب {num(p.minStock)}</span>
                  </span>
                  <span className="work-num mono">{num(p.stock)}</span>
                </button>
              ))}
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h3>شغل مفتوح</h3></div>
        <div className="card-body">
          {openTasks.length === 0
            ? <p className="muted">مفيش مهام مفتوحة.</p>
            : openTasks.slice(0, 5).map((t: any) => (
                <button key={t.id} className="work-row" onClick={() => navigate('projects')}>
                  <span className="work-what">
                    <b>{t.title}</b>
                    <span className="work-sub">{t.assignee || 'بدون مسؤول'}{t.due ? ` · مستحقة ${t.due}` : ''}</span>
                  </span>
                </button>
              ))}
        </div>
      </div>
    </div>

    </div>
  );
}
