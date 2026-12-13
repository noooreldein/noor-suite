/** Screens shown when the current package does not include a module. */
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { currentLicense, planLabel, upgradeLink, FEATURE_LABEL, MODULE_FEATURE, PRODUCT_LABEL } from '../../lib/license';

export function ModuleLock({ route, title }: { route: string; title: string }) {
  const l = currentLicense();
  const feature = MODULE_FEATURE[route] ?? null;
  const moduleName = (feature && FEATURE_LABEL[feature]) || title;
  return (
    <div className="card" style={{ maxWidth: 620, margin: '24px auto' }}>
      <div className="card-body" style={{ textAlign: 'center', padding: '34px 26px' }}>
        <div style={{ fontSize: 'var(--t-3xl)', lineHeight: 1 }}>🔒</div>
        <h3 style={{ margin: '12px 0 6px', fontSize: 'var(--t-lg)' }}>{moduleName} مش جوه باقتك</h3>
        <p style={{ color: 'var(--soft)', fontSize: 'var(--t-sm)', margin: '0 auto 6px', maxWidth: 440 }}>
          الباقة الحالية <b>{planLabel(l)}</b> {l ? `لـ ${PRODUCT_LABEL[l.product] ?? l.product}` : ''} مش بتشمل موديول {moduleName}.
          لو محتاجه، الترقية بتفتحه فورًا وبنفس بياناتك — مفيش أي حاجة هتضيع.
        </p>
        {l && (
          <div className="row" style={{ justifyContent: 'center', gap: 8, margin: '10px 0 16px' }}>
            <Badge tone="primary">{planLabel(l)}</Badge>
            <Badge tone="green">متبقي {l.days_remaining} يوم</Badge>
            <Badge tone="amber">{l.plan.features.length} موديول</Badge>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
          <a className="btn btn-primary" href={upgradeLink(`فتح موديول ${moduleName}`)} target="_blank" rel="noreferrer">
            ترقية الباقة على واتساب
          </a>
          <Button variant="outline" onClick={() => { location.hash = '/settings'; }}>عرض باقتي</Button>
        </div>
      </div>
    </div>
  );
}

export function LimitBanner({ children, cta = true }: { children: React.ReactNode; cta?: boolean }) {
  return (
    <div style={{
      background: 'var(--warn-fill)', border: '1px solid var(--warn)', color: 'var(--warn-ink)',
      borderRadius: 'var(--r-2)', padding: '10px 12px', fontSize: 'var(--t-xs)', display: 'flex',
      gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12,
    }}>
      <span style={{ flex: 1 }}>{children}</span>
      {cta && (
        <a className="btn btn-sm" href={upgradeLink('ترقية الباقة')} target="_blank" rel="noreferrer"
           style={{ background: 'var(--warn-ink)', color: 'var(--primary-ink)', border: 'none' }}>ترقية</a>
      )}
    </div>
  );
}
