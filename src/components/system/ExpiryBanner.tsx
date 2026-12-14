/**
 * The in-app renewal warning.
 *
 * The point is that a renewal never arrives as a surprise: the customer sees it
 * inside their own copy, a week before, and again on the last day — with the
 * licence code already in the message so asking to renew is one tap.
 *
 * A copy with no injected licence (vite dev, tests, a self-hosted install with
 * no gate) shows nothing: there is no subscription to warn about.
 */
import { currentLicense, renewLink, productName, SUPPORT_WHATSAPP } from '../../lib/license';

const RENEW_DAYS = 7;

function dateAr(iso: string): string {
  const p = String(iso || '').split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(iso || '');
}

export function ExpiryBanner() {
  const l = currentLicense();
  if (!l) return null;
  const days = Number(l.days_remaining);
  if (!Number.isFinite(days) || days > RENEW_DAYS) return null;

  const lastDay = days <= 1;
  const tomorrow = days === 2;
  const tone = lastDay
    ? { bg: 'var(--bad-fill)', border: 'var(--bad)', ink: 'var(--bad-ink)', btn: 'var(--bad-ink)' }
    : { bg: 'var(--warn-fill)', border: 'var(--warn)', ink: 'var(--warn-ink)', btn: 'var(--warn-ink)' };

  const when = lastDay
    ? (productName(l.product) ? `النهاردة آخر يوم في اشتراك ${productName(l.product)}` : 'النهاردة آخر يوم في اشتراكك')
    : tomorrow
      ? 'باقي يوم واحد على آخر يوم في الاشتراك'
      : `باقي ${days} أيام على آخر يوم في الاشتراك (${dateAr(l.expires_on)})`;

  return (
    <div
      style={{
        background: tone.bg, border: `1px solid ${tone.border}`, color: tone.ink,
        borderRadius: 'var(--r-2)', padding: '10px 14px', fontSize: 'var(--t-xs)', display: 'flex',
        gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12,
      }}
      role="status"
    >
      <span style={{ flex: 1 }}>
        <b>{when}</b>
        {' — '}
        {lastDay
          ? 'بعد كده النسخة بتقف لحد ما يتجدد الاشتراك. بياناتك كلها محفوظة ومش هتتمسح.'
          : 'الاشتراك بيتجدد من غير أي حاجة تتوقف، وبنفس بياناتك.'}
        {' '}
        <span style={{ opacity: 0.85 }}>كود الترخيص: <span dir="ltr" style={{ unicodeBidi: 'isolate', whiteSpace: 'nowrap' }}>{l.code}</span></span>
      </span>
      <span className="expiry-actions">
      <a
        className="btn btn-sm"
        href={renewLink()}
        target="_blank"
        rel="noreferrer"
        style={{ background: tone.btn, color: 'var(--card)', border: 'none', whiteSpace: 'nowrap' }}
      >
        جدّد الاشتراك
      </a>
      <a
        className="btn btn-sm"
        href={`https://wa.me/${SUPPORT_WHATSAPP}`}
        target="_blank"
        rel="noreferrer"
        style={{ background: 'transparent', color: tone.ink, border: `1px solid ${tone.border}`, whiteSpace: 'nowrap' }}
      >
        كلّم الدعم
      </a>
      </span>
    </div>
  );
}
