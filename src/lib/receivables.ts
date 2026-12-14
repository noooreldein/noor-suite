/** Receivables: when an invoice falls due, how late it is, and the aging report
 *  the owner uses to decide who to chase.
 *
 *  Rules carried from the business app's spec so the port does not lose them:
 *  an invoice falls due a fixed number of days after issue (14 by default, a
 *  customer may carry their own terms), a paid invoice never ages, an invoice
 *  not yet due sits in the 0-30 bucket with zero days late, and the buckets are
 *  0-30 / 31-60 / 61-90 / 90+ counted from the due date, not from the issue date.
 */
import { addDays } from './dates';

export const DEFAULT_TERMS_DAYS = 14;

export interface AgingBuckets { d0: number; d31: number; d61: number; d90: number }

export interface AgingRow {
  invoiceId: string;
  partnerId: string;
  partnerName: string;
  ref: string;
  date: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  daysLate: number;
  bucket: keyof AgingBuckets;
}

export interface AgingReport {
  asOf: string;
  rows: AgingRow[];
  buckets: AgingBuckets;
  total: number;
  clients: { partnerId: string; partnerName: string; total: number; late: number; buckets: AgingBuckets }[];
}

const n = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Due date for an invoice issued on `date` with `terms` days of credit. */
export function dueDateFor(date: string, terms = DEFAULT_TERMS_DAYS): string {
  const days = Number.isFinite(Number(terms)) && Number(terms) >= 0 ? Number(terms) : DEFAULT_TERMS_DAYS;
  return addDays(date, days);
}

/** Whole days between the due date and the as-of date; negative when not yet due. */
export function daysLate(dueDate: string, asOf: string): number {
  if (!dueDate || !asOf) return 0;
  const a = new Date(dueDate + 'T00:00:00').getTime();
  const b = new Date(asOf + 'T00:00:00').getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

export function bucketOf(late: number): keyof AgingBuckets {
  const d = Math.max(0, Number(late) || 0);
  if (d <= 30) return 'd0';
  if (d <= 60) return 'd31';
  if (d <= 90) return 'd61';
  return 'd90';
}

/** What is still owed on an invoice: the total minus what was collected.
 *  Paid and zero invoices fall out, and so does anything not yet issued. */
export function outstandingOf(inv: any): number {
  const total = n(inv?.total);
  if (total <= 0) return 0;
  if (inv?.status === 'paid' || inv?.status === 'returned') return 0;
  const collected = n(inv?.collected);
  return round2(Math.max(0, total - collected));
}

/** The aging report. `invoices` are sale invoices, `partners` resolve names. */
export function agingReport(invoices: any[], partners: any[], asOf: string, termsFor?: (inv: any) => number): AgingReport {
  const rows: AgingRow[] = [];
  const buckets: AgingBuckets = { d0: 0, d31: 0, d61: 0, d90: 0 };

  invoices
    .filter(inv => inv?.kind === 'sale')
    .forEach(inv => {
      const outstanding = outstandingOf(inv);
      if (outstanding <= 0) return;
      const due = inv.dueDate || dueDateFor(inv.date, termsFor ? termsFor(inv) : DEFAULT_TERMS_DAYS);
      if (String(due) > asOf) {
        // not due yet: it belongs to the report, with zero days late
        rows.push({
          invoiceId: inv.id, partnerId: inv.partnerId ?? '',
          partnerName: partners.find(p => p.id === inv.partnerId)?.name ?? '—',
          ref: String(inv.number ?? inv.ref ?? inv.id).slice(0, 24),
          date: inv.date, dueDate: due, total: round2(n(inv.total)), paid: round2(n(inv.total) - outstanding),
          outstanding, daysLate: 0, bucket: 'd0',
        });
        return;
      }
      const late = daysLate(due, asOf);
      rows.push({
        invoiceId: inv.id, partnerId: inv.partnerId ?? '',
        partnerName: partners.find(p => p.id === inv.partnerId)?.name ?? '—',
        ref: String(inv.number ?? inv.ref ?? inv.id).slice(0, 24),
        date: inv.date, dueDate: due, total: round2(n(inv.total)), paid: round2(n(inv.total) - outstanding),
        outstanding, daysLate: Math.max(0, late), bucket: bucketOf(late),
      });
    });

  rows.forEach(r => { buckets[r.bucket] = round2(buckets[r.bucket] + r.outstanding); });
  rows.sort((a, b) => b.daysLate - a.daysLate);

  const byClient = new Map<string, { partnerId: string; partnerName: string; total: number; late: number; buckets: AgingBuckets }>();
  rows.forEach(r => {
    const c = byClient.get(r.partnerId) ?? {
      partnerId: r.partnerId, partnerName: r.partnerName, total: 0, late: 0,
      buckets: { d0: 0, d31: 0, d61: 0, d90: 0 },
    };
    c.total = round2(c.total + r.outstanding);
    if (r.daysLate > 0) c.late = round2(c.late + r.outstanding);
    c.buckets[r.bucket] = round2(c.buckets[r.bucket] + r.outstanding);
    byClient.set(r.partnerId, c);
  });

  const clients = [...byClient.values()].sort((a, b) => b.total - a.total);
  return {
    asOf, rows, buckets, clients,
    total: round2(rows.reduce((s, r) => s + r.outstanding, 0)),
  };
}

/** A customer statement: every invoice and its balance, oldest first. */
export function statementFor(invoices: any[], partnerId: string) {
  const rows = invoices
    .filter(inv => inv.kind === 'sale' && inv.partnerId === partnerId)
    .map(inv => ({
      id: inv.id, date: inv.date, dueDate: inv.dueDate ?? dueDateFor(inv.date),
      total: round2(n(inv.total)), outstanding: outstandingOf(inv),
      status: inv.status,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return { rows, balance: round2(rows.reduce((s, r) => s + r.outstanding, 0)) };
}
