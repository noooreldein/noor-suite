/**
 * An invoice number is assigned once, at creation, and never derived again.
 *
 * The cloud database already does this: a trigger calls ns_invoice_next_no(org, kind,
 * year), which keeps a per-company per-kind per-year series and never lands on a number
 * the company already holds. The local build did not, so a local invoice had no number
 * and the print template invented one from the row id — which meant the number on the
 * paper, the number in the record and the number a customer quotes to their bank were
 * three different things.
 *
 * This is the same shape as the database function, deliberately: prefix, year, six
 * digits, taken from the highest number the company already holds for that series so a
 * number can never be reused.
 */

export type InvoiceKind = 'sale' | 'purchase' | 'return' | string;

const PREFIX: Record<string, string> = { sale: 'INV-', purchase: 'PUR-', return: 'RET-' };

export function prefixFor(kind: InvoiceKind): string {
  return PREFIX[kind] ?? 'DOC-';
}

/** The series a number belongs to: kind and year, which is what the database keys on. */
export function seriesKey(kind: InvoiceKind, year: number): string {
  return `${prefixFor(kind)}${year}-`;
}

function highestIn(invoices: { no?: string }[], kind: InvoiceKind, year: number): number {
  const series = seriesKey(kind, year);
  let highest = 0;
  for (const inv of invoices) {
    if (!inv.no || !inv.no.startsWith(series)) continue;
    const tail = Number(inv.no.slice(series.length));
    if (Number.isFinite(tail) && tail > highest) highest = tail;
  }
  return highest;
}

/**
 * The next number for this company, kind and year.
 *
 * It reads the numbers the company already holds rather than a counter, so a gap or a
 * deletion can never produce a number that already exists.
 */
export function nextInvoiceNo(invoices: { no?: string }[], kind: InvoiceKind, year: number): string {
  return `${seriesKey(kind, year)}${String(highestIn(invoices, kind, year) + 1).padStart(6, '0')}`;
}

/**
 * Give a number to every invoice that has none, once, and keep it. Old local rows were
 * created before numbers existed; this assigns them rather than printing a derived
 * number that would change with the row.
 */
export function backfillNumbers<T extends { no?: string; kind?: string; date?: string }>(invoices: T[]): { changed: boolean; invoices: T[] } {
  const taken = new Set(invoices.map((i) => i.no).filter(Boolean) as string[]);
  const next = new Map<string, number>();
  let changed = false;

  const out = invoices.map((inv) => {
    if (inv.no) return inv;
    const kind = inv.kind ?? 'sale';
    const year = Number(String(inv.date ?? '').slice(0, 4)) || new Date().getFullYear();
    const series = seriesKey(kind, year);
    if (!next.has(series)) next.set(series, highestIn(invoices, kind, year) + 1);
    let n = next.get(series)!;
    let candidate = `${series}${String(n).padStart(6, '0')}`;
    while (taken.has(candidate)) {
      n += 1;
      candidate = `${series}${String(n).padStart(6, '0')}`;
    }
    next.set(series, n + 1);
    taken.add(candidate);
    changed = true;
    return { ...inv, no: candidate };
  });

  return { changed, invoices: out };
}
