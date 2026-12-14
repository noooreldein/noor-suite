/** "الترخيص" — what this copy is licensed for: package, days, limits, modules. */
import { useStore } from '../../store/AppStore';
import { useOrg } from '../../org/Org';
import { Badge } from '../../components/ui/Badge';
import { currentLicense, planLabel, productLine, upgradeLink, seatLimit, branchLimit, FEATURE_LABEL } from '../../lib/license';

export function LicenseCard() {
  const { data } = useStore();
  const { members, invites, org } = useOrg();
  const l = currentLicense();

  if (!l) {
    return (
      <div className="card" style={{ maxWidth: 640 }}>
        <div className="card-head"><h3>الترخيص</h3></div>
        <div className="card-body">
          <p style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
            النسخة دي مش متفعّلة من بوابة مدار، فمفيش ترخيص مسجّل على الجهاز ده.
            لو دي نسخة اتباعت لك، اكتب كود التفعيل اللي وصلك من مدار.
          </p>
        </div>
      </div>
    );
  }

  const seats = seatLimit();
  const branches = branchLimit();
  const branchesUsed = data.branches.length + 1;
  const seatsUsed = org ? members.length + invites.filter((i: any) => !i.used).length : 1;
  const left = l.days_remaining;
  const tone = left <= 3 ? 'red' : left <= 7 ? 'amber' : 'green';

  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <div className="card-head">
        <h3>الترخيص والاشتراك</h3>
        <Badge tone={tone as any}>{left} يوم متبقي</Badge>
      </div>
      <div className="card-body">
        <div className="kpis" style={{ marginBottom: 14 }}>
          <div className="kpi">
            <div className="k-label">الباقة</div>
            <div className="k-num" style={{ fontSize: 'var(--t-lg)' }}>{planLabel(l)}</div>
            <div className="k-sub">{productLine(l)}</div>
          </div>
          <div className="kpi">
            <div className="k-label">العميل</div>
            <div className="k-num" style={{ fontSize: 'var(--t-md)' }}>{l.customer.company || l.customer.name || '—'}</div>
            <div className="k-sub">{l.customer.phone || l.customer.email || ''}</div>
          </div>
          <div className="kpi">
            <div className="k-label">صالح حتى</div>
            <div className="k-num" style={{ fontSize: 'var(--t-md)' }}>{l.expires_on}</div>
            <div className="k-sub">بدأ {l.starts_on} · {l.days_total} يوم</div>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', background: 'var(--bg)', padding: '9px 12px', borderRadius: 'var(--r-2)' }}>
            <span style={{ fontSize: 'var(--t-xs)' }}>المستخدمين</span>
            <b>{seats === null ? 'بلا حد' : `${Math.min(seatsUsed, seats)} من ${seats}`}</b>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', background: 'var(--bg)', padding: '9px 12px', borderRadius: 'var(--r-2)' }}>
            <span style={{ fontSize: 'var(--t-xs)' }}>الفروع</span>
            <b>{branches === null ? 'بلا حد' : `${Math.min(branchesUsed, branches)} من ${branches}`}</b>
          </div>
        </div>

        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', marginBottom: 6 }}>الموديولات في الباقة</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {l.plan.features.map(f => <Badge key={f} tone="green">{FEATURE_LABEL[f] ?? f}</Badge>)}
          </div>
        </div>

        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <span style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
            كود التفعيل: <b style={{ direction: 'ltr', display: 'inline-block' }}>{l.code}</b>
          </span>
          <a className="btn btn-primary" href={upgradeLink('تجديد أو ترقية')} target="_blank" rel="noreferrer">
            تجديد / ترقية على واتساب
          </a>
        </div>
      </div>
    </div>
  );
}
