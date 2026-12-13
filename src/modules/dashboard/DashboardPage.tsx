/** Executive dashboard — KPIs + charts + activity widgets. */
import { useEffect, useMemo, useState } from 'react';
import * as backend from '../../lib/backend';
import { useRoute } from '../../router/router';
import { useStore } from '../../store/AppStore';
import { StatCard } from '../../components/ui/StatCard';
import { BarChart } from '../../components/charts/BarChart';
import { DonutChart } from '../../components/charts/DonutChart';
import { Badge } from '../../components/ui/Badge';
import { money, num, CURRENCY} from '../../lib/format';
import { shortId } from '../../lib/id';
import { partnerName } from '../sales/SalesPage';
import { lastMonths, monthKey, monthName, fmtDate } from '../../lib/dates';

export function DashboardPage() {
  const { data } = useStore();

  const sales = useMemo(() => data.invoices.filter(i => i.kind === 'sale'), [data.invoices]);
  const purchases = useMemo(() => data.invoices.filter(i => i.kind === 'purchase'), [data.invoices]);

  // The browser keeps only the newest invoices, so a figure added up here would
  // be a figure about the window, not about the business. The database answers.
  const [figs, setFigs] = useState<any | null>(null);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setFigs(null); return; }
    backend.dashboardFigures(6).then(r => { if (alive) setFigs(r); }).catch(() => {});
    return () => { alive = false; };
  }, [data.invoices.length]);

  const revenue = figs ? Number(figs.revenue ?? 0) : sales.reduce((s, i) => s + i.total, 0);
  const spend = figs ? Number(figs.spend ?? 0) : purchases.reduce((s, i) => s + i.total, 0);
  const profit = revenue - spend;
  const unpaidCount = figs ? Number(figs.unpaid_count ?? 0) : data.invoices.filter(i => i.status === 'unpaid').length;

  const monthly = useMemo(() => {
    const keys = lastMonths(6);
    if (figs && Array.isArray(figs.monthly)) {
      const byMonth = new Map<string, number>(figs.monthly.map((m: any) => [m.month, Number(m.total ?? 0)]));
      return keys.map(k => ({ label: monthName(k), value: byMonth.get(k) ?? 0 }));
    }
    return keys.map(k => ({
      label: monthName(k),
      value: sales.filter(i => monthKey(i.date) === k).reduce((s, i) => s + i.total, 0),
    }));
  }, [figs, sales]);

  const byCategory = useMemo(() => {
    const m = new Map<string, number>();
    data.products.forEach(p => m.set(p.category, (m.get(p.category) ?? 0) + p.stock));
    return [...m.entries()].map(([label, value]) => ({ label, value }));
  }, [data.products]);

  const lowStock = data.products.filter(p => p.stock <= p.minStock);
  const openTasks = data.tasks.filter(t => t.stage !== 'done');
  const overdue: any[] = useMemo(() => {
    if (figs && Array.isArray(figs.overdue)) {
      return figs.overdue.map((r: any) => ({
        id: r.id, partnerId: r.partner_id, partner: r.partner ?? null, date: r.date, total: Number(r.total ?? 0), days: Number(r.days ?? 0),
      }));
    }
    return sales.filter(i => i.status === 'unpaid' && (Date.now() - new Date(i.date).getTime()) > 14 * 864e5)
      .map(i => ({ ...i, days: Math.floor((Date.now() - new Date(i.date).getTime()) / 864e5) }));
  }, [figs, sales]);
  const [, navigate] = useRoute();
  const isEmpty = !data.products.length && !data.invoices.length && !data.partners.length;

  if (isEmpty) return (
    <div className="card empty-state">
      <div className="es-icon">🗂️</div>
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
    <>
      <div className="kpis">
        <StatCard label="إيرادات المبيعات" value={money(revenue, null)} unit={CURRENCY} />
        {/* a cost is an ordinary cost: it is not a problem, so it stays in ink */}
        <StatCard label="المشتريات" value={money(spend, null)} unit={CURRENCY} />
        <StatCard label="صافي الربح" value={money(profit, null)} tone={profit >= 0 ? 'primary' : 'red'} unit={CURRENCY} />
        <StatCard label="فواتير غير مدفوعة" value={unpaidCount} tone="blue" />
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-head"><h3>المبيعات — آخر 6 أشهر (ج.م)</h3></div>
          <div className="card-body"><BarChart data={monthly} /></div>
        </div>
        <div className="card">
          <div className="card-head"><h3>توزيع المخزون بالتصنيف</h3></div>
          <div className="card-body">
            {byCategory.some(c => c.value > 0)
              ? <DonutChart data={byCategory} />
              : <div className="empty">لا توجد كميات مخزون مسجّلة بعد — تُحسب من حركات المخزون وكمية كل منتج</div>}
          </div>
        </div>
      </div>

      {overdue.length > 0 && (
        <div className="card" style={{ marginTop: 16, border: '1px solid var(--bad)', background: 'var(--bad-fill)' }}>
          <div className="card-head"><h3 style={{ color: 'var(--bad-ink)' }}>فواتير متأخرة عن السداد (أكثر من 14 يوم)</h3><Badge tone="red">{figs ? num(Number(figs.overdue_count ?? overdue.length)) : overdue.length}</Badge></div>
          <div className="card-body">
            {overdue.map(i => (
              <div key={i.id} className="row" style={{ justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--bad)' }}>
                <span>{i.no ? i.no : '#' + shortId(i.id)} — {i.partner ?? partnerName(data, i.partnerId)}</span>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <b>{money(i.total, CURRENCY)}</b>
                  <Badge tone="red">{i.days ?? Math.floor((Date.now() - new Date(i.date).getTime()) / 864e5)} يوم</Badge>
                </span>
              </div>
            ))}
            {figs && Number(figs.overdue_count) > overdue.length && (
              <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 10 }}>
                تُعرض أقدم {num(overdue.length)} فاتورة من {num(Number(figs.overdue_count))} — القائمة الكاملة في فواتير المبيعات
              </div>
            )}
            <button className="btn" style={{ marginTop: 12, border: '1px solid var(--bad)' }} onClick={() => navigate('sales')}>مراجعة فواتير المبيعات</button>
          </div>
        </div>
      )}

      <div className="grid-2 mt">
        <div className="card">
          <div className="card-head"><h3>تنبيهات المخزون</h3><Badge tone={lowStock.length ? 'amber' : 'green'}>{lowStock.length}</Badge></div>
          <div className="card-body">
            {lowStock.length ? lowStock.map(p => (
              <div key={p.id} className="row" style={{ justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--line)' }}>
                <span>{p.name}</span><Badge tone="red">{p.stock} متبقي</Badge>
              </div>
            )) : <div className="empty">المخزون سليم ✓</div>}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h3>مهام جارية</h3><Badge tone="primary">{openTasks.length}</Badge></div>
          <div className="card-body">
            {openTasks.map(t => (
              <div key={t.id} className="row" style={{ justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--line)' }}>
                <span style={{ flex: 1 }}>{t.title}</span>
                <Badge tone={t.priority === 'high' ? 'red' : t.priority === 'medium' ? 'amber' : 'gray'}>{t.priority === 'high' ? 'عالية' : t.priority === 'medium' ? 'متوسطة' : 'منخفضة'}</Badge>
                <span className="mono" style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>{fmtDate(t.due)}</span>
              </div>
            ))}
            {!openTasks.length && <div className="empty">لا مهام جارية</div>}
          </div>
        </div>
      </div>
    </>
  );
}
