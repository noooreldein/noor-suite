/** Business intelligence — forecasts, stock needs, margins & data assistant. */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { StatCard } from '../../components/ui/StatCard';
import { Badge } from '../../components/ui/Badge';
import { BarChart } from '../../components/charts/BarChart';
import { LineChart } from '../../components/charts/LineChart';
import { money, num, CURRENCY} from '../../lib/format';
import { lastMonths, monthKey, monthName, today } from '../../lib/dates';
import { figuresFromLines } from '../../lib/invoiceMath';

const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);

export function BiPage() {
  const { data } = useStore();
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);

  const sales = data.invoices.filter(i => i.kind === 'sale');

  /* ===== cash-flow forecast: avg revenue + outstanding vs expected purchases ===== */
  const monthlyAvg = useMemo(() => {
    const months = lastMonths(6);
    const totals = months.map(m =>
      sales.filter(i => monthKey(i.date) === m).reduce((s, i) => s + i.total, 0));
    const active = totals.filter(t => t > 0);
    return active.length ? active.reduce((s, t) => s + t, 0) / active.length : 0;
  }, [sales]);

  const outstanding = sales.filter(i => i.status === 'unpaid').reduce((s, i) => s + i.total, 0);
  const purchasesMonthly = useMemo(() => {
    const months = lastMonths(6);
    const totals = months.map(m =>
      data.invoices.filter(i => i.kind === 'purchase' && monthKey(i.date) === m)
        .reduce((s, i) => s + i.total, 0));
    const active = totals.filter(t => t > 0);
    return active.length ? active.reduce((s, t) => s + t, 0) / active.length : 0;
  }, [data.invoices]);
  const netFlow = monthlyAvg - purchasesMonthly;

  // The six months behind the projection are the months the business actually had. They used to
  // be `value: 0` - six placeholder points under a card that computed a real six-month mean from
  // the same invoices - so the line sat on the axis and then climbed out of nowhere on the one
  // screen named for insight. Net of VAT and net of returns, the same figure the dashboard's
  // chart uses, because VAT collected is the authority's money and not the shop's.
  const monthNet = (m: string) => data.invoices
    .filter((i: any) => (i.kind === 'sale' || i.kind === 'return' || i.kind === 'purchase')
      && i.status !== 'cancelled' && monthKey(i.date) === m)
    .reduce((s: number, i: any) => s + (i.kind === 'purchase' ? -1 : 1) * figuresFromLines(i, data.settings?.vatRate ?? 0).net, 0);

  // The projection is a least-squares trend over the six real months, not the same average
  // repeated three times: a constant slope drawn from one number is not a forecast, it is the
  // average wearing a forecast's clothes. With six points the fit is a slope and an intercept,
  // which is honest about being a straight line and at least follows the direction the business
  // is actually going.
  const forecastSeries = useMemo(() => {
    const months = lastMonths(6);
    const net = months.map(m => monthNet(m));
    let cum = 0;
    const history = months.map((m, i) => { cum += net[i]; return { label: monthName(m), value: Math.round(cum * 100) / 100 }; });
    const n = net.length;
    const meanX = (n - 1) / 2;
    const meanY = net.reduce((s, v) => s + v, 0) / n;
    const denom = net.reduce((s, _, i) => s + (i - meanX) ** 2, 0);
    const slope = denom ? net.reduce((s, v, i) => s + (i - meanX) * (v - meanY), 0) / denom : 0;
    const at = (i: number) => meanY + slope * (i - meanX);
    return history.concat(
      [1, 2, 3].map(k => {
        cum += at(n - 1 + k);
        return { label: `توقع شهر ${k}`, value: Math.round(cum * 100) / 100 };
      }));
  }, [data.invoices, data.settings?.vatRate]);

  /* ===== stock needs: monthly sold per product vs stock + minStock ===== */
  const soldPerProduct = useMemo(() => {
    const map = new Map<string, { name: string; sold: number; months: number }>();
    sales.forEach(inv => (inv.items ?? []).forEach((it: any) => {
      const r = map.get(it.productId) ?? { name: it.name, sold: 0, months: 0 };
      r.sold += it.qty; r.months++;
      map.set(it.productId, r);
    }));
    return map;
  }, [sales]);

  const stockNeeds = useMemo(() => data.products.map(p => {
    const s = soldPerProduct.get(p.id);
    const monthsOfData = Math.max(1, new Set(sales.map(i => monthKey(i.date))).size);
    const monthlySold = s ? s.sold / monthsOfData : 0;
    const cover = monthlySold ? p.stock / monthlySold : Infinity;
    return { p, monthlySold, reorder: cover < 1.5 || p.stock <= p.minStock, cover };
  }).filter(r => r.reorder).sort((a, b) => a.cover - b.cover), [data.products, soldPerProduct, sales]);

  /* ===== most profitable products + margin drops ===== */
  const profitability = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; profit: number; revenue: number; firstPrice: number; lastPrice: number }>();
    sales.forEach(inv => (inv.items ?? []).forEach((it: any) => {
      const prod = data.products.find(p => p.id === it.productId);
      const margin = it.price - (prod?.cost ?? 0);
      const r = map.get(it.productId) ?? { name: it.name, qty: 0, profit: 0, revenue: 0, firstPrice: it.price, lastPrice: it.price };
      r.qty += it.qty; r.profit += margin * it.qty; r.revenue += it.price * it.qty;
      r.lastPrice = it.price;
      map.set(it.productId, r);
    }));
    return [...map.values()].sort((a, b) => b.profit - a.profit);
  }, [sales, data.products]);

  const marginDrops = profitability.filter(r => r.lastPrice < r.firstPrice);

  /* ===== late payers ===== */
  const latePayers = useMemo(() => {
    const map = new Map<string, { name: string; amount: number; oldest: number; count: number }>();
    sales.filter(i => i.status === 'unpaid').forEach(i => {
      const name = data.partners.find(p => p.id === i.partnerId)?.name ?? 'غير معروف';
      const age = daysBetween(i.date, today());
      const r = map.get(i.partnerId) ?? { name, amount: 0, oldest: age, count: 0 };
      r.amount += i.total; r.count++;
      if (age > r.oldest) r.oldest = age;
      map.set(i.partnerId, r);
    });
    return [...map.values()].sort((a, b) => b.oldest - a.oldest);
  }, [sales, data.partners]);

  /* ===== smart assistant (rule-based over real data) ===== */
  const ask = () => {
    const s = q.trim();
    // pressing «اسأل» with an empty box did nothing at all. A control that answers silence
    // reads as broken; the answer here is the instruction, in the same place answers appear.
    if (!s) return setAnswer('اكتب سؤالك الأول — مثلاً «أكثر منتج مبيعاً؟» أو «من المتأخر في السداد؟»');
    let a = 'لم أفهم السؤال — جرّب: "أكثر منتج مبيعاً؟"أو "من المتأخر في السداد؟"أو "ما توقعات الشهر القادم؟"';
    const has = (...words: string[]) => words.some(w => s.includes(w));
    if (has('مبيعاً', 'مبيعا', 'الأكثر', 'اكتر', 'أكثر', 'مبيعات', 'مبيع')) {
      const top = profitability[0];
      a = top ? `أكثر منتج مبيعاً هامشاً: ${top.name} — بيع ${top.qty} وحدة بهامش ${money(top.profit, CURRENCY)}.` : 'لا توجد مبيعات مسجلة بعد.';
    } else if (has('متأخر', 'مديون', 'مستحق', 'السداد', 'ديون', 'تحصيل')) {
      a = latePayers.length
        ? latePayers.slice(0, 3).map(r => `${r.name}: ${money(r.amount, CURRENCY)} متأخرة بمقدار ${r.oldest} يوم`).join(' — ')
        : 'لا توجد مستحقات متأخرة — جميع الفواتير مسددة.';
    } else if (has('توقع', 'الشهر', 'قادم', 'الجاي', 'مستقبل')) {
      a = `متوسط مبيعاتك الشهري ${money(monthlyAvg, CURRENCY)} والمشتريات ${money(purchasesMonthly, CURRENCY)} — الفرق المتوقع ${netFlow >= 0 ? '+' : ''}${money(netFlow, CURRENCY)} شهرياً، إضافة إلى مستحقات قيمتها ${money(outstanding, CURRENCY)} إذا تم تحصيلها.`;
    } else if (has('هتخلص', 'مخزون', 'مخازن', 'ينتهي', 'نواقص', 'تنفد', 'نفد', 'ناقص')) {
      a = stockNeeds.length
        ? `${stockNeeds.length} منتج يحتاج إعادة طلب: ${stockNeeds.slice(0, 3).map(r => `${r.p.name} (${r.p.stock} ${r.p.unit})`).join('،')}`
        : 'المخزون في حالة جيدة — لا نواقص متوقعة.';
    } else if (has('ربح', 'هامش')) {
      a = profitability.slice(0, 3).map(r => `${r.name}: هامش ${money(r.profit, CURRENCY)}`).join(' — ') || 'لا توجد بيانات هامش بعد.';
    }
    setAnswer(a);
  };

  return (
    <>
      <div className="kpis">
        <StatCard label="متوسط المبيعات الشهري" value={money(monthlyAvg, null)} tone="primary" unit={CURRENCY} />
        <StatCard label="التدفق الصافي المتوقع" value={`${netFlow >= 0 ? '+' : ''}${money(netFlow, null)}`} sub="شهرياً" tone={netFlow >= 0 ? 'green' : 'red'} unit={CURRENCY} />
        <StatCard label="مستحقات لم تُحصل" value={money(outstanding, null)} tone="amber" unit={CURRENCY} />
        <StatCard label="منتجات تحتاج إعادة طلب" value={stockNeeds.length} tone={stockNeeds.length ? 'red' : 'green'} />
      </div>

      <div className="toolbar">
        <span className="badge b-gray">توقعات مبينة على آخر 6 أشهر من بياناتك</span>
      </div>

      {/* assistant */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><h3> اسأل بياناتك</h3></div>
        <div className="card-body">
          <div className="row" style={{ gap: 8 }}>
            <input style={{ flex: 1 }} value={q} onChange={e => setQ(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && ask()}
              placeholder='اكتب سؤالاً مثل: أكثر منتج مبيعاً؟ — من المتأخر في السداد؟ — ما توقعات الشهر القادم؟' />
            <button className="btn" onClick={ask}>اسأل</button>
          </div>
          {answer && <div style={{ marginTop: 10, background: 'var(--bg)', borderRadius: 'var(--r-2)', padding: 12 }}>
            <b>{answer}</b>
          </div>}
        </div>
      </div>

      <div className="grid-2">
        <div className="card"><div className="card-head"><h3>توقع التدفق النقدي التراكمي</h3></div>
          <div className="card-body"><LineChart data={forecastSeries} dashedFrom={5} dashedLabel="تقدير — امتداد خطي لمتوسط صافي الفواتير" /></div></div>
        <div className="card"><div className="card-head"><h3>هامش الربح بالمنتج (أعلى 8) — ج.م</h3></div>
          <div className="card-body"><BarChart data={profitability.slice(0, 8).map(r => ({ label: r.name, value: r.profit }))} /></div></div>
      </div>

      <div className="grid-2">
        <div className="card" style={{ marginTop: 14 }}>
          <div className="card-head"><h3> احتياجات المخزون</h3><Badge tone={stockNeeds.length ? 'red' : 'green'}>{stockNeeds.length} صنف</Badge></div>
          <div className="card-body" style={{ display: 'grid', gap: 8 }}>
            {stockNeeds.length ? stockNeeds.map(r => (
              <div key={r.p.id} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <b>{r.p.name}</b>
                <span style={{ color: 'var(--soft)' }}>متاح: {r.p.stock} {r.p.unit}</span>
                <Badge tone={r.cover < 1 ? 'red' : 'amber'}>
                  {r.cover === Infinity ? 'لا مبيعات مسجلة' : `يكفي ~${r.cover.toFixed(1)} شهر`}
                </Badge>
                <span style={{ color: 'var(--soft)' }}>مبيعات: {r.monthlySold.toFixed(1)}/شهر</span>
              </div>
            )) : <span style={{ color: 'var(--soft)' }}>كل المنتجات فوق حد الأمان </span>}
          </div>
        </div>

        <div className="card" style={{ marginTop: 14 }}>
          <div className="card-head"><h3>⏳ متأخرو السداد</h3><Badge tone={latePayers.length ? 'amber' : 'green'}>{latePayers.length} عميل</Badge></div>
          <div className="card-body" style={{ display: 'grid', gap: 8 }}>
            {latePayers.length ? latePayers.map(r => (
              <div key={r.name} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <b>{r.name}</b>
                <span>{money(r.amount, CURRENCY)}</span>
                <Badge tone={r.oldest > 30 ? 'red' : r.oldest > 14 ? 'amber' : 'gray'}>{r.oldest} يوم ({r.count} فاتورة)</Badge>
              </div>
            )) : <span style={{ color: 'var(--soft)' }}>لا توجد متأخرات </span>}
            {marginDrops.length > 0 && (
              <div style={{ marginTop: 8, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                <b style={{ color: 'var(--bad)' }}>هبوط هامش ربح:</b>
                {marginDrops.map(r => <div key={r.name} style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{r.name}: من {money(r.firstPrice, CURRENCY)} إلى {money(r.lastPrice, CURRENCY)}</div>)}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
