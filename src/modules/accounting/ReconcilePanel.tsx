/**
 * Bank reconciliation: paste a statement, see what it matches.
 *
 * The screen shows the four rules at work and nothing else: a line is either matched to
 * one payment, offered as a suggestion the accountant must confirm, or left unmatched
 * with the reason. It never applies a suggestion and never drops a line — an import that
 * silently loses four lines reconciles to a wrong figure and nobody can say which four.
 */
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { money } from '../../lib/format';
import { parseStatementCsv, matchStatement, type MatchOutcome } from '../../lib/reconcile';
import { useStore } from '../../store/AppStore';

const label = (o: MatchOutcome): { text: string; tone: 'ok' | 'warn' | 'bad' } => {
  if (o.kind === 'matched') return { text: o.rule === 'reference' ? 'مطابق بالمرجع' : 'مطابق بالمبلغ والتاريخ', tone: 'ok' };
  if (o.kind === 'suggested') return { text: 'اقتراح — يحتاج تأكيد', tone: 'warn' };
  return { text: o.why, tone: 'bad' };
};

const SAMPLE = `Date,Amount,Description,Reference
2026-12-10,18000,حوالة من مؤسسة الدلتا,TRF-100
2026-12-11,2500,شيك مورد,CHQ-777
`;

export function ReconcilePanel() {
  const { data } = useStore();
  const [csv, setCsv] = useState(SAMPLE);
  const [run, setRun] = useState(false);

  const payments = useMemo(
    () => (data.payments ?? []).map((p: any) => ({
      id: p.id,
      date: p.date,
      amount: Number(p.amount) || 0,
      reference: p.reference,
      partnerName: (data.partners ?? []).find((x: any) => x.id === p.partnerId)?.name,
    })),
    [data.payments, data.partners],
  );

  const parsed = useMemo(() => (run ? parseStatementCsv(csv) : null), [run, csv]);
  const report = useMemo(() => (parsed ? matchStatement(parsed.lines, payments) : null), [parsed, payments]);

  return (
    <div>
      <div className="card" style={{ padding: 14, marginBottom: 14 }}>
        <label className="field">كشف البنك (CSV — التاريخ، المبلغ، البيان، المرجع)</label>
        <textarea value={csv} onChange={(e) => { setCsv(e.target.value); setRun(false); }} rows={6} style={{ fontFamily: 'var(--mono)' }} />
        <div className="row" style={{ marginTop: 10 }}>
          <Button onClick={() => setRun(true)}>تحليل الكشف</Button>
          {report && <span style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>
            {report.matched} مطابق · {report.suggested} اقتراح · {report.unmatched} غير مطابق
          </span>}
        </div>
      </div>

      {parsed && parsed.skipped.length > 0 && (
        <div className="card" style={{ padding: 12, marginBottom: 12, border: '1px solid var(--warn)', background: 'var(--warn-fill)' }}>
          <b style={{ fontSize: 'var(--t-sm)' }}>{parsed.skipped.length} سطر لم يُقرأ — لم يُسقَط بصمت:</b>
          {parsed.skipped.map((s, i) => <div key={i} style={{ fontSize: 'var(--t-xs)', color: 'var(--warn-ink)' }}>{s.why}</div>)}
        </div>
      )}

      {report && report.results.length > 0 && (
        <div className="card">
          <table>
            <thead>
              <tr><th>التاريخ</th><th>المبلغ</th><th>البيان</th><th>المرجع</th><th>النتيجة</th></tr>
            </thead>
            <tbody>
              {report.results.map(({ line, outcome }) => {
                const l = label(outcome);
                return (
                  <tr key={line.id}>
                    <td className="mono">{line.date}</td>
                    <td className="mono">{money(line.amount)}</td>
                    <td>{line.description || '—'}</td>
                    <td className="mono">{line.reference || '—'}</td>
                    <td style={{ color: l.tone === 'ok' ? 'var(--ok-ink)' : l.tone === 'warn' ? 'var(--warn-ink)' : 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>
                      {l.text}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {report && report.results.length === 0 && (
        <div className="card" style={{ padding: 20, textAlign: 'center', color: 'var(--soft)' }}>
          الكشف فاضي أو مفيش سطور مقروءة — مفيش حاجة اتطابقت ومفيش حاجة اتسقطت
        </div>
      )}
    </div>
  );
}
