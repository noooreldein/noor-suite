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
import { money, CURRENCY } from '../../lib/format';
import { Reveal } from '../../components/ui/Reveal';
import { CountUp } from '../../components/ui/CountUp';

export function DashboardPage() {
  const { data } = useStore();
  const [, navigate] = useRoute();

  const isEmpty = !data.products.length && !data.invoices.length && !data.partners.length;

  // Every count comes from a shared predicate, because the same set is counted here and shown
  // there: home said 9 overdue while the list showed 8 when the two screens each decided for
  // themselves what the word meant.
  const overdue = useMemo(
    () => (data.invoices ?? []).filter((i: any) => isOverdue(i, today())),
    [data.invoices]);
  const dueToday = useMemo(
    () => (data.invoices ?? []).filter((i: any) =>
      i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled' && String(i.dueDate) === today()),
    [data.invoices]);
  const lowStock = useMemo(
    () => (data.products ?? []).filter((p: any) => Number(p.stock) <= Number(p.minStock)),
    [data.products]);

  const overdueTotal = overdue.reduce((t: number, i: any) => t + Number(i.total || 0), 0);
  const dueTodayTotal = dueToday.reduce((t: number, i: any) => t + Number(i.total || 0), 0);
  const oldestDays = overdue.reduce((d: number, i: any) => {
    const days = Math.floor((Date.parse(today()) - Date.parse(String(i.dueDate))) / 86400000);
    return Math.max(d, days);
  }, 0);

  if (isEmpty) return (
    <div className="card empty-state">
      <div className="es-icon"></div>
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
    <div className="card work-today">
      <div className="card-head"><h3>أعمل إيه دلوقتي</h3></div>
      {/* The entrance waits for the rows: `when` is true only once the workspace has data,
          which is the difference between a reveal and a flash of nothing. */}
      <Reveal when={!isEmpty} className="card-body">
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
  );
}
