/** CRM — sales pipeline board (inspired by Odoo CRM). */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { StatCard } from '../../components/ui/StatCard';
import { money, num, pct, CURRENCY } from '../../lib/format';
import { LeadFormModal } from './LeadFormModal';
import { today } from '../../lib/dates';
import { Lead } from '../../types/entities';
import { useStore as _us } from '../../store/AppStore';

const waLink = (phone: string, text: string) =>
  `https://wa.me/${phone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(text)}`;

const STAGES: { key: Lead['stage']; label: string; tone: 'gray' | 'blue' | 'amber' | 'green' | 'red' }[] = [
  { key: 'new', label: 'جديد', tone: 'gray' },
  { key: 'contacted', label: 'تم التواصل', tone: 'blue' },
  { key: 'proposal', label: 'عرض سعر', tone: 'amber' },
  { key: 'won', label: 'مغلقة', tone: 'green' },
  { key: 'lost', label: 'خسارة', tone: 'red' },
];

export function CrmPage() {
  const { data, update, remove, toast } = useStore();
  
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const pipelineValue = data.leads.filter(l => !['won', 'lost'].includes(l.stage)).reduce((s, l) => s + l.value, 0);
  const won = data.leads.filter(l => l.stage === 'won');
  const lost = data.leads.filter(l => l.stage === 'lost');
  const closed = won.length + lost.length;
  const due = data.leads
    .filter(l => l.nextFollowUp && l.nextFollowUp <= today() && !['won', 'lost'].includes(l.stage))
    .sort((a, b) => (a.nextFollowUp! < b.nextFollowUp! ? -1 : 1));

  const move = (id: string, dir: 1 | -1) => {
    const lead = data.leads.find(l => l.id === id)!;
    const idx = STAGES.findIndex(s => s.key === lead.stage);
    const next = STAGES[Math.min(STAGES.length - 1, Math.max(0, idx + dir))];
    update('leads', id, { stage: next.key });
  };

  return (
    <>
      <div className="kpis">
        <StatCard label="قيمة الفرص المفتوحة" value={money(pipelineValue, null)} tone="primary" unit={CURRENCY} />
        <StatCard label="فرص مغلقة" value={won.length} />
        <StatCard label="نسبة الإغلاق" value={pct(data.leads.length ? won.length / data.leads.length * 100 : 0)} />
      </div>

      {due.length > 0 && (
        <div className="card" style={{ marginBottom: 14, borderColor: 'var(--warn)' }}>
          <div className="card-head"><h3>⏰ متابعات مستحقة ({due.length})</h3></div>
          <div className="card-body" style={{ display: 'grid', gap: 8 }}>
            {due.map(l => (
              <div key={l.id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <b>{l.name}</b>
                <span className="mono" style={{ color: 'var(--soft)' }}>{l.phone}</span>
                <Badge tone="amber">{Math.max(0, Math.round((Date.now() - new Date(l.nextFollowUp!).getTime()) / 86400000))} يوم تأخير</Badge>
                <span style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>{l.company}</span>
                <div className="grow" />
                <a className="btn btn-sm" target="_blank" rel="noreferrer"
                  href={waLink(l.phone, `مرحباً ${l.name}، معكم ${data.settings?.companyName ?? ''} — نتابع معكم فرصة التعاون، هل من مستجدات؟`)}>واتساب
                </a>
                <Button size="sm" onClick={() => { update('leads', l.id, { lastContact: today(), nextFollowUp: undefined }); toast('تم تسجيل المتابعة'); }}>تمت المتابعة</Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="toolbar">
        <span className="badge b-gray">انقل الفرصة بين المراحل بالسهمين ‹ ›</span>
        <div className="grow" />
        <Button onClick={() => setEditing('new')}>+ فرصة جديدة</Button>
      </div>

      <div className="board-hint">اسحب اللوحة جانبيًا لرؤية بقية المراحل ←</div>
      <div className="kanban">
        {STAGES.map(s => {
          const items = useMemo(() => data.leads.filter(l => l.stage === s.key), [data.leads, s.key]);
          return (
            <div className="card" key={s.key} style={{ background: 'var(--bg)', padding: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <b style={{ fontSize: 'var(--t-xs)' }}>{s.label}</b>
                <Badge tone="gray">{items.length}</Badge>
              </div>
              {items.map(l => (
                <div key={l.id} className="card" style={{ padding: 12, marginBottom: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--t-xs)' }}>{l.name}</div>
                  <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{l.company ?? '—'}</div>
                  {/* the currency goes first, the way the card reads right to left: with the
                      number first the narrow card pushed «ج.م» past its edge and cut it */}
                  <div className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--primary)', margin: '4px 0' }}>{money(l.value, CURRENCY)}</div>
                  <div className="row" style={{ gap: 4 }}>
                    <Button size="sm" variant="outline" disabled={STAGES.findIndex(x => x.key === l.stage) === 0}
                      title="انقل للمرحلة السابقة" aria-label="انقل للمرحلة السابقة" onClick={() => move(l.id, -1)}>‹</Button>
                    <Button size="sm" variant="outline" disabled={STAGES.findIndex(x => x.key === l.stage) === STAGES.length - 1}
                      title="انقل للمرحلة التالية" aria-label="انقل للمرحلة التالية" onClick={() => move(l.id, 1)}>›</Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(l.id)}>تعديل</Button>
                    <Button size="sm" variant="danger" onClick={() => setConfirmId(l.id)}>حذف</Button>
                  </div>
                </div>
              ))}
              {!items.length && <div className="empty" style={{ padding: 14 }}>—</div>}
            </div>
          );
        })}
      </div>
      {editing && <LeadFormModal id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {confirmId && (
        <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setConfirmId(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <h3>حذف الفرصة</h3>
            <p style={{ color: 'var(--soft)' }}>هل أنت متأكد؟</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setConfirmId(null)}>إلغاء</Button>
              <Button variant="danger" onClick={() => { remove('leads', confirmId); setConfirmId(null); toast('تم الحذف'); }}>حذف</Button>
            </div>
          </div>
        </div>
      )}
    
      <div className="card" style={{ marginTop: 14 }}>
        <div className="card-head"><h3>مسار تحويل العملاء</h3>
          <Badge tone="gray">معدل الإغلاق: {pct(closed ? won.length / closed * 100 : 0)}</Badge>
        </div>
        <div className="card-body" style={{ display: 'grid', gap: 6 }}>
          {STAGES.map(s => {
            const n = data.leads.filter(l => l.stage === s.key).length;
            const share = data.leads.length ? Math.round(n / data.leads.length * 100) : 0;
            return (
              <div key={s.key} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span style={{ width: 90, fontSize: 'var(--t-xs)' }}>{s.label}</span>
                <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 'var(--r-1)', height: 18 }}>
                  <div style={{ width: share + '%', height: '100%', borderRadius: 'var(--r-1)',
                    background: s.tone === 'green' ? 'var(--ok)' : s.tone === 'red' ? 'var(--bad)' : s.tone === 'amber' ? 'var(--warn)' : s.tone === 'blue' ? 'var(--primary)' : 'var(--soft)' }} />
                </div>
                <b style={{ width: 70, textAlign: 'left' }}>{n} ({pct(share)})</b>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
