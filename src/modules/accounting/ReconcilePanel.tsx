/**
 * Bank reconciliation: paste a statement, see what it matches, and record the match.
 *
 * The screen shows the four rules at work and nothing else: a line is either matched to
 * one payment, offered as a suggestion the accountant must confirm, or left unmatched
 * with the reason. It never applies a suggestion by itself and never drops a line — an
 * import that silently loses four lines reconciles to a wrong figure and nobody can say
 * which four.
 *
 * A matched row says which payment it matched and which rule fired, because the row has
 * to be auditable six months later by someone who was not there. Confirming writes the
 * match against the payment, so the next import does not offer the same collection again.
 */
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { money, CURRENCY } from '../../lib/format';
import { dateOnly } from '../../lib/format';
import { parseStatementCsv, matchStatement, lineKey, ruleSentence, type MatchOutcome, type StatementLine, type MatchablePayment } from '../../lib/reconcile';
import { useStore } from '../../store/AppStore';

const SAMPLE = `Date,Amount,Description,Reference
2026-12-10,18000,حوالة من مؤسسة الدلتا,TRF-100
2026-12-11,2500,شيك مورد,CHQ-777
`;

export function ReconcilePanel() {
  const { data, update, toast } = useStore();
  const [csv, setCsv] = useState(SAMPLE);
  const [run, setRun] = useState(false);
  // what this session has already written: a reconciled payment drops out of the open
  // list, so the line would read "unmatched" a second after being matched without this
  const [written, setWritten] = useState<Record<string, string>>({});

  const payments: MatchablePayment[] = useMemo(() => {
    const all = (data.payments ?? []) as any[];
    return all.map((p: any) => {
      const inv = (data.invoices ?? []).find((i: any) => i.id === p.invoiceId);
      const otherPaid = all
        .filter((x: any) => x.invoiceId === p.invoiceId && x.id !== p.id)
        .reduce((s: number, x: any) => s + (Number(x.amount) || 0), 0);
      return {
        id: p.id,
        date: p.date,
        amount: Number(p.amount) || 0,
        reference: p.reference,
        invoiceId: p.invoiceId,
        reconciledAt: p.reconciledAt,
        reconciledRef: p.reconciledRef,
        partnerName: (data.partners ?? []).find((x: any) => x.id === p.partnerId)?.name,
        // a suggestion has to be checked against what the invoice still owes
        invoiceTotal: inv ? Number(inv.total) || 0 : undefined,
        invoiceOtherPaid: otherPaid,
      };
    });
  }, [data.payments, data.partners, data.invoices]);

  const parsed = useMemo(() => (run ? parseStatementCsv(csv) : null), [run, csv]);
  const report = useMemo(() => (parsed ? matchStatement(parsed.lines, payments) : null), [parsed, payments]);
  // The summary counts what the table shows. A line confirmed a second ago drops out of
  // the open payments, so counting from the matcher alone would call it unmatched — a
  // screen that says "2 unmatched" right after recording a match is the kind of number
  // that teaches an accountant not to trust the page.
  const counts = useMemo(() => {
    const c = { matched: 0, suggested: 0, unmatched: 0 };
    for (const r of report?.results ?? []) {
      const done = written[lineKey(r.line)];
      if (done || r.outcome.kind === 'matched') c.matched += 1;
      else if (r.outcome.kind === 'suggested') c.suggested += 1;
      else c.unmatched += 1;
    }
    return c;
  }, [report, written]);

  const confirm = (line: StatementLine, paymentId: string) => {
    const key = lineKey(line);
    update('payments', paymentId, { reconciledAt: new Date().toISOString(), reconciledRef: key });
    setWritten((w) => ({ ...w, [key]: paymentId }));
    toast('تم تسجيل المطابقة ✓');
  };

  const paymentOf = (id?: string) => payments.find((p) => p.id === id);
  // the invoice's own number, not its internal id: a row an auditor reads has to name
  // the document the way the document is named
  const invoiceNo = (id?: string) => (data.invoices ?? []).find((i: any) => i.id === id)?.no ?? id;

  const describe = (p: MatchablePayment): string => {
    const who = p.partnerName ?? 'عميل غير مسمّى';
    const inv = p.invoiceId ? ` · ${invoiceNo(p.invoiceId)}` : '';
    const due = p.invoiceTotal != null ? ` · متبقي على الفاتورة ${money(Math.max(0, p.invoiceTotal - (p.invoiceOtherPaid ?? 0)), CURRENCY)}` : '';
    return `تحصيل ${who} بتاريخ ${dateOnly(p.date)} بمبلغ ${money(p.amount, CURRENCY)}${inv}${due}`;
  };

  const cell = (line: StatementLine, outcome: MatchOutcome) => {
    const done = written[lineKey(line)];
    if (done) {
      const p = paymentOf(done);
      return { text: `مسجَّل ✓ — ${p ? describe(p) : done}`, tone: 'ok' as const };
    }
    if (outcome.kind === 'matched') {
      const p = paymentOf(outcome.paymentId);
      return { text: `${ruleSentence(outcome.rule)} — ${p ? describe(p) : outcome.paymentId}`, tone: 'ok' as const };
    }
    if (outcome.kind === 'suggested') {
      const p = paymentOf(outcome.paymentId);
      return { text: `اقتراح (${ruleSentence(outcome.rule)}) — ${p ? describe(p) : outcome.paymentId}`, tone: 'warn' as const };
    }
    return { text: outcome.why, tone: 'bad' as const };
  };

  return (
    <div>
      <div className="card" style={{ padding: 14, marginBottom: 14 }}>
        <label className="field">كشف البنك (CSV — التاريخ، المبلغ، البيان، المرجع)</label>
        <textarea value={csv} onChange={(e) => { setCsv(e.target.value); setRun(false); }} rows={6} style={{ fontFamily: 'var(--mono)' }} />
        <div className="row" style={{ marginTop: 10 }}>
          <Button onClick={() => setRun(true)}>تحليل الكشف</Button>
          {report && <span style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>
            {counts.matched} مطابق · {counts.suggested} اقتراح · {counts.unmatched} غير مطابق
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
              <tr><th>التاريخ</th><th>المبلغ</th><th>البيان</th><th>المرجع</th><th>المطابقة</th><th /></tr>
            </thead>
            <tbody>
              {report.results.map(({ line, outcome }) => {
                const c = cell(line, outcome);
                const open = !written[lineKey(line)] && (outcome.kind === 'matched' || outcome.kind === 'suggested');
                return (
                  <tr key={line.id}>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{dateOnly(line.date)}</td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{money(line.amount, CURRENCY)}</td>
                    <td>{line.description || '—'}</td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{line.reference || '—'}</td>
                    <td style={{ color: c.tone === 'ok' ? 'var(--ok-ink)' : c.tone === 'warn' ? 'var(--warn-ink)' : 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>
                      {c.text}
                    </td>
                    <td>
                      {open && outcome.kind === 'matched' && (
                        <Button size="sm" onClick={() => confirm(line, outcome.paymentId)}>تأكيد التسوية</Button>
                      )}
                      {open && outcome.kind === 'suggested' && (
                        <Button size="sm" variant="outline" onClick={() => confirm(line, outcome.paymentId)}>قبول الاقتراح</Button>
                      )}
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
