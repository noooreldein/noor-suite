import React, { useEffect, useRef, useState } from 'react';
import { EmptyState } from './EmptyState';

interface Props<T> {
  cols: string[];
  rows: T[];
  render: (row: T, i: number) => React.ReactNode[];
  empty?: string;
  /** Optional column widths (CSS) — enables a fixed grid so headers and cells always align.
   * Use '' for a column that should absorb the remaining width. */
  widths?: string[];
  /** An optional full-width note rendered under one row — a refusal belongs under the row it
   *  was refused from, not at the foot of a list the person has to scroll back down. */
  noteFor?: (row: T) => React.ReactNode | null;
  /** A totals row, computed by the caller from the rows it is showing — not from the page.
   *  A footer that sums only what fits on screen is a wrong number that looks authoritative. */
  footer?: React.ReactNode[];
  /** Where to remember which columns this person hid. A list that forgets your columns every
   *  time you open it is a list you stop arranging. */
  storageKey?: string;
  /** While a list is being read, the table shows rows in its own shape rather than a spinner:
   *  a spinner replaces the page's structure with a circle, so the page jumps when the rows
   *  arrive, and nobody can tell how much is coming. */
  loading?: boolean;
  /** A read that failed. Written, not a spinner and not an empty list: what failed, what to do
   *  about it, a retry, and the raw detail behind a disclosure for whoever is debugging. */
  error?: { msg: string; onRetry?: () => void; detail?: string } | null;
  /** Compact or comfortable rows, remembered per list. Two densities, not a slider: a person
   *  either wants to see more rows or wants more air, and a third option is a decision nobody
   *  makes twice. */
  density?: boolean;
}

/** True below the width where a table stops being readable as a table. A phone gets cards. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 560px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 560px)');
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function Table<T>({ cols, rows, render, empty, widths, noteFor, footer, storageKey, loading, error, density }: Props<T>) {
  const wrap = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const [wide, setWide] = useState(false);
  const [chooser, setChooser] = useState(false);
  const [compact, setCompact] = useState<boolean>(() => {
    if (!storageKey) return false;
    return localStorage.getItem(`ns_density_${storageKey}`) === 'compact';
  });
  const toggleDensity = () => setCompact(c => {
    const next = !c;
    if (storageKey) localStorage.setItem(`ns_density_${storageKey}`, next ? 'compact' : 'comfortable');
    return next;
  });
  // which columns are hidden, remembered per list and per browser
  const [hidden, setHidden] = useState<number[]>(() => {
    if (!storageKey) return [];
    try { return JSON.parse(localStorage.getItem(`ns_cols_${storageKey}`) ?? '[]'); } catch { return []; }
  });
  const toggleCol = (i: number) => setHidden(h => {
    const next = h.includes(i) ? h.filter(x => x !== i) : [...h, i];
    if (storageKey) localStorage.setItem(`ns_cols_${storageKey}`, JSON.stringify(next));
    return next;
  });
  const shown = cols.map((c, i) => ({ c, i })).filter(x => !hidden.includes(x.i));
  // only claim the table scrolls when it actually does: a short table on a phone
  // must not carry a hint about columns that are all already visible
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    // The table, not the wrapper. `.card table.fixed` makes the table itself a scroll box
    // (`overflow-x: auto; display: block`), so the wrapper's scrollWidth never exceeds its
    // clientWidth and the wrapper reported "not wide" while 56px of the journal sat behind an
    // inner scroll with no hint and no edge fade. Measure the columns' own box against the
    // space the wrapper has.
    const check = () => {
      const table = el.querySelector('table');
      setWide(!!table && table.scrollWidth > el.clientWidth + 2);
    };
    check();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    window.addEventListener('resize', check);
    return () => { ro?.disconnect(); window.removeEventListener('resize', check); };
  }, [rows.length]);
  if (error) {
    return (
      <div className="tbl-error" role="alert">
        <div className="tbl-error-title">{error.msg}</div>
        <div className="tbl-error-sub">اللي على الشاشة هو آخر حاجة وصلت، ومش هيتغيّر لحد ما القراءة تنجح.</div>
        {error.onRetry && <button className="btn btn-outline btn-sm" onClick={error.onRetry}>إعادة المحاولة</button>}
        {error.detail && (
          <details className="ws-error-details">
            <summary>تفاصيل</summary>
            <div className="ws-error-detail">{error.detail}</div>
          </details>
        )}
      </div>
    );
  }
  if (loading && !rows.length) {
    return (
      <div className="tbl-scroll">
        <table className={widths ? 'fixed' : undefined}>
          {widths && <colgroup>{widths.map((w, i) => <col key={i} style={w ? { width: w } : undefined} />)}</colgroup>}
          <thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {Array.from({ length: 6 }).map((_, r) => (
              <tr key={r} className="skeleton-row">
                {cols.map((c, i) => <td key={i}><span className="skeleton-cell" /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (!rows.length) return <EmptyState msg={empty} />;
  return (
    // on a phone a wide table is wider than the card: the wrapper scrolls and the
    // visible scrollbar says so, rather than cutting a figure off at the edge
    <>
    {/* above the table, not below it: the cut column is at eye level, and a hint
        under a tall table is only found by someone already scrolling */}
    {wide && <div className="tbl-hint">اسحب الجدول جانبيًا لرؤية بقية الأعمدة</div>}
    {storageKey && (
      <div className="tbl-cols">
        <button className="chip" onClick={() => setChooser(o => !o)}>الأعمدة</button>
        {density && <button className="chip" onClick={toggleDensity}>{compact ? 'صفوف مرتاحة' : 'صفوف مضغوطة'}</button>}
        {chooser && (
          <div className="tbl-cols-panel">
            {cols.map((c, i) => (
              <label key={c}>
                <input type="checkbox" checked={!hidden.includes(i)} onChange={() => toggleCol(i)} /> {c}
              </label>
            ))}
          </div>
        )}
      </div>
    )}
    {narrow ? (
      // A list on a phone is a column of cards, not a table that scrolls sideways. The card is
      // built from the same render(row, i) and the same column headings the table uses, so the
      // two layouts cannot drift: one definition of what a row is, laid out twice.
      <div className="tcards">
        {rows.map((r, i) => {
          const cells = render(r, i).filter((_, ci) => !hidden.includes(ci));
          const note = noteFor?.(r);
          const actions = cells[cells.length - 1];
          const rest = cells.slice(0, -1);
          return (
            <div className="tcard" key={(r as any).id ?? i}>
              <div className="tcard-title">{rest[0]}</div>
              <div className="tcard-pairs">
                {rest.slice(1).map((cell, ci) => (
                  <div className="tcard-pair" key={ci}>
                    <span className="tcard-label">{shown[ci + 1]?.c}</span>
                    <span className="tcard-value">{cell}</span>
                  </div>
                ))}
              </div>
              {note ? <div className="tcard-note">{note}</div> : null}
              <div className="tcard-actions">{actions}</div>
            </div>
          );
        })}
      </div>
    ) : (
    <div className={`tbl-scroll${wide ? ' is-scrollable' : ''}${compact ? ' is-compact' : ''}`} ref={wrap}>
    <table className={widths ? 'fixed' : undefined}>
      {widths && (
        <colgroup>
          {widths.map((w, i) => <col key={i} style={w ? { width: w } : undefined} />)}
        </colgroup>
      )}
      <thead><tr>{shown.map(({ c }) => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>
        {rows.map((r, i) => {
          const note = noteFor?.(r);
          return (
            <React.Fragment key={(r as any).id ?? i}>
              <tr className="trow">
                {render(r, i).filter((_, ci) => !hidden.includes(ci)).map((cell, ci) => {
                  // a cell can ask for a class of its own: the actions cell is pinned to the
                  // scroll edge on a phone, and pinning has to be on the cell, not on a div
                  // inside it — sticky on a flex child in a table cell does nothing
                  const own = React.isValidElement(cell) ? (cell.props as any)?.className : undefined;
                  // The column's own heading travels with the cell, so that below 560px the row
                  // can become a card with label/value pairs without the screen re-declaring its
                  // fields a second time. One list, two layouts, one definition of what a row is.
                  const visible = shown[ci]?.c ?? cols[ci];
                  return <td key={ci} data-label={visible} className={typeof own === 'string' ? own : undefined}>{cell}</td>;
                })}
              </tr>
              {note ? <tr className="row-note"><td colSpan={cols.length}>{note}</td></tr> : null}
            </React.Fragment>
          );
        })}
      </tbody>
      {footer && (
        <tfoot><tr>{footer.filter((_, ci) => !hidden.includes(ci)).map((cell, ci) => <td key={ci}>{cell}</td>)}</tr></tfoot>
      )}
    </table>
    </div>
    )}
    </>
  );
}
