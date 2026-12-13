/** One record's own history — the rows whose ref is this record, and nothing wider.
 *
 *  The audience rule is the query's: it filters by the record's own id and inherits the
 *  record's scope, so whoever can see the record can see its history and nobody else can.
 *  There is no company-wide feed here on purpose (docs/merge/product-gaps.md).
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store/AppStore';
import * as backend from '../lib/backend';
import { money, CURRENCY } from '../lib/format';

const KIND_LABEL: Record<string, string> = {
  collection: 'تحصيل',
  'invoice.cancelled': 'إلغاء فاتورة',
  'invoice.created': 'إصدار فاتورة',
  'payroll.cancelled': 'إلغاء مرتب',
};

export function RecordHistory({ recordId, title, onClose }: { recordId: string; title: string; onClose: () => void }) {
  const { data } = useStore();
  const [rows, setRows] = useState<any[] | null>(null);

  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setRows(null); return; }
    backend.activityForRecord(recordId).then(r => { if (alive) setRows(r); }).catch(() => {});
    return () => { alive = false; };
  }, [recordId]);

  // the demo keeps its rows in the collection; the filter is the same one
  const local = (data as any).activity?.filter((a: any) => a.ref === recordId) ?? [];
  const list = rows ?? local;
  const shown = [...list].sort((a: any, b: any) => String(b.at ?? '').localeCompare(String(a.at ?? '')));

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>سجل {title}</h3>
          <button className="btn btn-outline btn-sm" onClick={onClose}>إغلاق</button>
        </div>
        {shown.length === 0 ? (
          <p className="muted" style={{ fontSize: 'var(--t-sm)' }}>
            مفيش حركات مسجّلة على السجل ده لحد الآن. السجل بيتكتب لما يحصل فعل على المستند نفسه — تحصيل، إلغاء، تعديل.
          </p>
        ) : (
          <div>
            {shown.map((a: any) => (
              <div key={a.id} className="row" style={{ justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 'var(--t-sm)' }}>{KIND_LABEL[a.kind] ?? a.kind ?? 'حركة'}</div>
                  <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
                    {String(a.at ?? '').slice(0, 16).replace('T', ' ')} · {a.actor || a.by || 'مستخدم'}
                  </div>
                </div>
                {a.total != null && <b className="mono" style={{ fontSize: 'var(--t-sm)' }}>{money(Number(a.total), CURRENCY)}</b>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
