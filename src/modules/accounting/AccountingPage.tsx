/** Professional accounting — chart of accounts, general journal,
 * trial balance, income statement, balance sheet, closing entries. */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import * as backend from '../../lib/backend';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Table } from '../../components/ui/Table';
import { StatCard } from '../../components/ui/StatCard';
import { Modal } from '../../components/ui/Modal';
import { num, money, pluralAr, CURRENCY } from '../../lib/format';
import { DateField } from '../../components/ui/DateField';
import { vatDue, vatPositionSentence } from '../../lib/vat';
import { fmtDate, today } from '../../lib/dates';
import { download, toCSV } from '../../lib/csv';
import { printHTML } from '../../lib/print';
import { ReconcilePanel } from './ReconcilePanel';
import { useOrg } from '../../org/Org';
import { canDo, MANAGER_UP } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import {
  Account, AccountType, Journal, JLine,
  DEFAULT_COA, TYPE_LABEL, CODES, CASH_CODES,
  trialBalance, incomeStatement, balanceSheet, incomeStatementFromMv, balanceSheetFromMv, closingEntry, isBalanced, expenseLines, byEntryDate, movements,
} from '../../lib/accounting';

type Tab = 'journal' | 'accounts' | 'trial' | 'income' | 'balance' | 'reconcile';

const TABS: { key: Tab; label: string }[] = [
  { key: 'journal', label: 'اليومية العامة' },
  { key: 'accounts', label: 'دليل الحسابات' },
  { key: 'trial', label: 'ميزان المراجعة' },
  { key: 'income', label: 'قائمة الدخل' },
  { key: 'balance', label: 'الميزانية العمومية' },
  { key: 'reconcile', label: 'التسوية البنكية' },
];

const SOURCE_LABEL: Record<string, string> = {
  sale: 'مبيعات', purchase: 'مشتريات', return: 'مرتجع', pos: 'نقطة بيع',
  adjust: 'تسوية مخزون', expense: 'مصروف', manual: 'يدوي', closing: 'إغلاق',
  opening: 'افتتاحي', legacy: 'مُرحّل',
};

export function AccountingPage() {
  const { data, add, update, remove, toast, settings, cashBlocked } = useStore();
  const { org } = useOrg();
  const canDelete = canDo((org?.role ?? null) as Role | null, MANAGER_UP);
  const [tab, setTab] = useState<Tab>('journal');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [form, setForm] = useState<{ date: string; note: string; lines: JLine[] } | null>(null);
  // explicit, visible override: only a manager may post cash/bank below zero
  const [allowNeg, setAllowNeg] = useState(false);
  const [acctForm, setAcctForm] = useState<Partial<Account> | null>(null);
  const [closeForm, setCloseForm] = useState(false);
  const [expenseForm, setExpenseForm] = useState(false);
  const [expAcct, setExpAcct] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expNote, setExpNote] = useState('');

  const accounts = data.accounts as Account[];
  // the accounts a quick expense may post to: real (non-group) expense accounts
  const expenseAccounts = useMemo(
    () => accounts.filter(a => !a.isGroup && a.type === 'expense'),
    [accounts]
  );
  // A general journal is chronological. The old comparator returned 1 for both
  // a.date < b.date and a.date > b.date, so the list kept insertion order and 14/10
  // sat between 3/12 and 25/11.
  const localJournals = useMemo(
    () => [...(data.journals as Journal[])].sort(byEntryDate),
    [data.journals]);

  // The journal is a ledger, not a window: it asks the database for a page and
  // says how many entries exist, instead of showing the newest 400 it happens to
  // hold and calling that the journal.
  const [jpage, setJpage] = useState<{ rows: Journal[]; total: number } | null>(null);
  const [jloading, setJloading] = useState(false);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setJpage(null); return; }
    backend.journalsPage(0, 200).then(p => { if (alive) setJpage({ rows: p.rows as Journal[], total: p.total }); }).catch(() => {});
    return () => { alive = false; };
  }, [data.journals.length]);

  const loadOlderJournals = () => {
    if (!jpage || jloading) return;
    setJloading(true);
    backend.journalsPage(jpage.rows.length, 200)
      .then(p => setJpage({ rows: [...jpage.rows, ...(p.rows as Journal[])], total: p.total }))
      .catch(() => {})
      .finally(() => setJloading(false));
  };

  const journals = useMemo(() => (jpage ? jpage.rows : localJournals.slice(0, 400)), [jpage, localJournals]);
  const journalTotal = jpage ? jpage.total : data.journals.length;

  useEffect(() => {
    if (!expenseAccounts.some(a => a.code === expAcct)) setExpAcct(expenseAccounts[0]?.code ?? '');
  }, [expenseAccounts, expAcct]);

  const localTb = useMemo(() => trialBalance(accounts, data.journals, from, to), [accounts, data.journals, from, to]);

  // The browser holds only a window of the journals now, so the trial balance
  // comes from the database. Names and types still come from the chart of
  // accounts; the money comes from SQL over every entry in the range.
  const [remoteTb, setRemoteTb] = useState<any | null>(null);
  const [remoteTbTo, setRemoteTbTo] = useState<any | null>(null);
  useEffect(() => {
    let alive = true;
    if (backend.getMode() !== 'cloud') { setRemoteTb(null); setRemoteTbTo(null); return; }
    backend.trialBalanceRemote(from || undefined, to || undefined).then(r => { if (alive) setRemoteTb(r); }).catch(() => {});
    // the balance sheet is a position at a date, not a period: it takes every
    // entry up to `to`, exactly as it did when the browser held them all
    backend.trialBalanceRemote(undefined, to || undefined).then(r => { if (alive) setRemoteTbTo(r); }).catch(() => {});
    return () => { alive = false; };
  }, [from, to]);

  const tb = useMemo(() => {
    if (!remoteTb || !Array.isArray(remoteTb.rows)) return localTb;
    const byCode = new Map<string, any>(remoteTb.rows.map((r: any) => [r.code, r]));
    const rows = accounts.filter(a => !a.isGroup).map(a => {
      const m: any = byCode.get(a.code) ?? { debit: 0, credit: 0 };
      const debit = Number(m.debit ?? 0), credit = Number(m.credit ?? 0);
      const opening = a.opening ?? 0;
      const closing = a.type === 'asset' || a.type === 'expense'
        ? opening + debit - credit
        : opening + credit - debit;
      return { code: a.code, name: a.name, type: a.type, opening, debit, credit, closing };
    }).filter(r => r.opening || r.debit || r.credit || r.closing);
    const totals = rows.reduce((t, r) => ({ debit: t.debit + r.debit, credit: t.credit + r.credit, closing: t.closing + r.closing }), { debit: 0, credit: 0, closing: 0 });
    return { rows, totals, balanced: Math.abs(totals.debit - totals.credit) < 0.01 };
  }, [remoteTb, localTb, accounts]);
  // The statements are only as true as the journals they can see. The browser
  // holds a window, so when the database has answered, its per-account totals
  // are what the statements are built from.
  const remoteMv = useMemo(() => {
    if (!remoteTb || !Array.isArray(remoteTb.rows)) return null;
    const m = new Map<string, { debit: number; credit: number }>();
    for (const r of remoteTb.rows) m.set(r.code, { debit: Number(r.debit ?? 0), credit: Number(r.credit ?? 0) });
    return m;
  }, [remoteTb]);

  const remoteMvTo = useMemo(() => {
    if (!remoteTbTo || !Array.isArray(remoteTbTo.rows)) return null;
    const m = new Map<string, { debit: number; credit: number }>();
    for (const r of remoteTbTo.rows) m.set(r.code, { debit: Number(r.debit ?? 0), credit: Number(r.credit ?? 0) });
    return m;
  }, [remoteTbTo]);

  const pl = useMemo(
    () => remoteMv ? incomeStatementFromMv(accounts, remoteMv) : incomeStatement(accounts, data.journals, from, to),
    [remoteMv, accounts, data.journals, from, to]);
  const bs = useMemo(
    () => remoteMvTo ? balanceSheetFromMv(accounts, remoteMvTo) : balanceSheet(accounts, data.journals, to || undefined),
    [remoteMvTo, accounts, data.journals, to]);

  const periodLabel = from || to ? `${from || '…'} ← ${to || '…'}` : 'كل الفترات';

  // What is owed to the tax authority for the period, in one line. A number nobody can
  // see is a number nobody checks, and a negative here is a credit carried forward —
  // in Egypt a refund is rare and a carry-forward is the ordinary case, so the screen
  // never says «مسترد».
  const vat = useMemo(
    () => vatDue(remoteMv ?? movements(data.journals as Journal[], from || undefined, to || undefined)),
    [remoteMv, data.journals, from, to]);
  const vatPos = vatPositionSentence(vat);

  // A figure a screen prints has to be a figure the books can carry. Cash and bank
  // cannot be negative — a business can owe money, it cannot hand out cash it does
  // not hold — so when one is, the page says the ledger is missing a posting and
  // names the account, instead of printing the number as if it were a fact.
  const booksIssue = useMemo(() => {
    const parts: string[] = [];
    for (const r of tb.rows) {
      if (CASH_CODES.includes(r.code) && r.closing < -0.005) parts.push(`${r.name} (${r.code}) رصيده ${money(r.closing, CURRENCY)}`);
    }
    if (bs.totalAssets < -0.005) parts.push(`إجمالي الأصول ${money(bs.totalAssets, CURRENCY)}`);
    if (!parts.length) return null;
    return `${parts.join(' · ')} — الرصيد ده جاي من قيود فعلية، ومعناه إن دفتر الأستاذ ناقصه قيد افتتاحي أو تحصيل مش مسجّل. الأرقام مش هتتصلح بإخفائها.`;
  }, [tb, bs]);

  const acctName = (code: string) => accounts.find(a => a.code === code)?.name ?? code;
  // An entry's value is the debit side, which equals the credit side. For an entry
  // raised by an invoice that is not the invoice's value — a sale of 64,000 whose goods
  // cost 54,000 carries 118,000 of debits — so the document's own figure is printed
  // beside it rather than left to be inferred.
  const docValue = (ref?: string) => {
    if (!ref) return undefined;
    const inv = (data.invoices ?? []).find((i: any) => i.id === ref);
    return inv ? Number(inv.total) || 0 : undefined;
  };
  const cur = settings.currency ?? 'ج.م';

  // ---------- manual journal ----------
  const openJournal = () => {
    setAllowNeg(false);
    setForm({
      date: today(), note: '',
      lines: [
        { code: '1101', debit: 0, credit: 0 },
        { code: '5204', debit: 0, credit: 0 },
      ],
    });
  };

  const submitJournal = () => {
    if (!form) return;
    const lines = form.lines.filter(l => l.code && (l.debit > 0 || l.credit > 0));
    if (lines.length < 2) return toast('أدخل طرفين على الأقل بمبالغ', 'err');
    if (!isBalanced(lines)) return toast('القيد غير متوازن — يجب أن يساوي إجمالي المدين إجمالي الدائن', 'err');
    if (!allowNeg && cashBlocked(lines)) return;
    add('journals', { date: form.date, note: form.note || 'قيد يدوي', source: 'manual', lines });
    toast('تم تسجيل القيد');
    setForm(null);
  };

  const submitAccount = () => {
    if (!acctForm?.code || !acctForm.name) return toast('أكمل الكود والاسم', 'err');
    if (accounts.some(a => a.code === acctForm.code && a.id !== acctForm.id)) return toast('الكود مستخدم بالفعل', 'err');
    if (acctForm.id) update('accounts', acctForm.id, acctForm as Account);
    else add('accounts', { ...(acctForm as Account), opening: acctForm.opening ?? 0 });
    toast('تم حفظ الحساب');
    setAcctForm(null);
  };

  const submitExpense = () => {
    const amount = Number(expAmount);
    if (!amount || amount <= 0) return toast('أدخل مبلغ صحيح', 'err');
    // resolve the account object, never just the code: an entry posted to a
    // code that is not in the chart (or to a group row) still balances
    // arithmetically but vanishes from the trial balance and throws the
    // balance sheet out by its amount
    const acct = expenseAccounts.find(a => a.code === expAcct) ?? expenseAccounts[0];
    if (!acct) return toast('لا يوجد دليل حسابات — أعد تحميل الصفحة', 'err');
    const jl = expenseLines(acct.code, amount);
    if (cashBlocked(jl)) return;
    add('journals', { date: today(), note: expNote || `مصروف — ${acct.name}`, source: 'expense', lines: jl });
    toast('تم تسجيل المصروف (مدين مصروف / دائن صندوق) ');
    setExpenseForm(false); setExpAmount(''); setExpNote('');
  };

  const doClosing = () => {
    const lines = closingEntry(accounts, data.journals, from || '0000-01-01', to || today());
    if (!lines.length) return toast('لا توجد أرصدة إيرادات/مصروفات لإغلاقها في الفترة', 'err');
    if (!isBalanced(lines)) return toast('تعذر موازنة قيد الإغلاق', 'err');
    add('journals', { date: to || today(), note: `قيد إغلاق الفترة ${from || 'البداية'} ← ${to || today()}`, source: 'closing', lines });
    toast(`تم إغلاق الفترة — صافي الربح ${money(pl.net, CURRENCY)} رُحّل لأرباح مرحلة`);
    setCloseForm(false);
  };

  // ---------- render ----------
  return (
    <>
      {booksIssue && (
        <div className="card" style={{ padding: 12, marginBottom: 12, border: '1px solid var(--bad)', background: 'var(--warn-fill)' }}>
          <b style={{ fontSize: 'var(--t-sm)', color: 'var(--bad-ink)' }}>الدفاتر مش سليمة — والأرقام تحت بتقول كده</b>
          <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', marginTop: 4 }}>
            {booksIssue}
          </div>
        </div>
      )}

      <div className="kpis">
        {/* Colour marks a problem and nothing else. Zero revenue is the problem of
            this period, so it is the one thing coloured; an expense is an ordinary
            cost and stays in ink. */}
        {/* «الإيرادات» on its own is two numbers in this product: the ledger's revenue, which is net
            of VAT, and the invoice list's total, which is what the customer paid. The one on this
            screen is the ledger's, so it says so. */}
        <StatCard label="الإيرادات (الفترة) بدون ض.ق.م" value={money(pl.totalRev, null)} sub={periodLabel} tone={pl.totalRev > 0.005 ? undefined : 'amber'} unit={CURRENCY} />
        <StatCard label="المصروفات (الفترة)" value={money(pl.totalExp, null)} unit={CURRENCY} />
        <StatCard label="صافي الربح" value={money(pl.net, null)} tone={pl.net < -0.005 ? 'red' : undefined} unit={CURRENCY} />
        <StatCard label="إجمالي الأصول" value={money(bs.totalAssets, null)}
          sub={`الخصوم + حقوق الملكية ${money(bs.totalL + bs.totalE, CURRENCY)}`}
          tone={bs.totalAssets < -0.005 ? 'red' : undefined} unit={CURRENCY} />
      </div>

      <div className="card vat-strip" style={{ padding: '10px 14px', marginBottom: 12 }}>
        <b style={{ fontSize: 'var(--t-sm)' }}>ض.ق.م للفترة</b>
        <span className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>مخرجات {money(vat.output, CURRENCY)}</span>
        <span className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>− مدخلات {money(vat.input, CURRENCY)}</span>
        <b className="mono" style={{ color: vatPos.tone === 'carry' ? 'var(--ok-ink)' : 'var(--ink)' }}>{vatPos.text}</b>
        {vat.output === 0 && vat.input === 0 && (
          <span style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>مفيش حركة على حسابات الضريبة في الفترة — يعني مفيش فاتورة اتحسبت عليها ضريبة في الفترة دي، مش إن القيود ناقصة
          </span>
        )}
      </div>

      <div className="toolbar">
        <div className="row">
          {TABS.map(t => (
            <button key={t.key} className={`chip ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
        <div className="row">
          <DateField value={from} onChange={setFrom} title="من تاريخ" />
          <DateField value={to} onChange={setTo} title="إلى تاريخ" />
          {tab === 'journal' && <>
            <Button variant="outline" size="sm" onClick={() => setExpenseForm(true)}>+ مصروف سريع</Button>
            <Button variant="outline" size="sm" onClick={openJournal}>+ قيد يومية</Button>
          </>}
          {tab === 'accounts' && <Button variant="outline" size="sm" onClick={() => setAcctForm({ code: '', name: '', type: 'expense' })}>+ حساب جديد</Button>}
          {(tab === 'trial' || tab === 'income' || tab === 'balance') && <>
            <Button variant="outline" size="sm" onClick={() => setCloseForm(true)}>قيد إغلاق الفترة</Button>
            <Button variant="outline" size="sm" onClick={() => {
              if (tab === 'trial') printStatement(`ميزان المراجعة (${from || 'البداية'} — ${to || 'الآن'})`,
                `<table><tbody>${tb.rows.map(r => `<tr><td>${r.code}</td><td>${r.name}</td><td>${money(r.debit, CURRENCY)}</td><td>${money(r.credit, CURRENCY)}</td><td>${money(r.closing, CURRENCY)}</td></tr>`).join('')}
                <tr class="tot"><td colspan="2">الإجمالي</td><td>${money(tb.totals.debit, CURRENCY)}</td><td>${money(tb.totals.credit, CURRENCY)}</td><td></td></tr></tbody></table>`);
              if (tab === 'income') printStatement(`قائمة الدخل (${from || 'البداية'} — ${to || 'الآن'})`,
                `<h3>الإيرادات</h3><table><tbody>${pl.revenues.map(r => `<tr><td>${r.name}</td><td>${money(r.amount, CURRENCY)}</td></tr>`).join('')}</tbody></table>
                 <h3>المصروفات</h3><table><tbody>${pl.expenses.map(r => `<tr><td>${r.name}</td><td>${money(r.amount, CURRENCY)}</td></tr>`).join('')}</tbody></table>
                 <div class="tot"><span>صافي الربح</span><span>${money(pl.net, CURRENCY)}</span></div>`);
              if (tab === 'balance') printStatement(`الميزانية العمومية (${to || 'الآن'})`,
                `<h3>الأصول</h3><table><tbody>${bs.assets.map(r => `<tr><td>${r.name}</td><td>${money(r.amount, CURRENCY)}</td></tr>`).join('')}<tr class="tot"><td>إجمالي الأصول</td><td>${money(bs.totalAssets, CURRENCY)}</td></tr></tbody></table>
                 <h3>الخصوم</h3><table><tbody>${bs.liabilities.map(r => `<tr><td>${r.name}</td><td>${money(r.amount, CURRENCY)}</td></tr>`).join('')}</tbody></table>
                 <h3>حقوق الملكية</h3><table><tbody>${bs.equity.map(r => `<tr><td>${r.name}</td><td>${money(r.amount, CURRENCY)}</td></tr>`).join('')}<tr class="tot"><td>إجمالي الخصوم وحقوق الملكية</td><td>${money(bs.totalL + bs.totalE, CURRENCY)}</td></tr></tbody></table>`);
            }}>طباعة / PDF</Button>
          </>}
        </div>
      </div>

      {tab === 'journal' && (
        <div className="card">
          <div className="card-head"><h3>اليومية العامة <span className="muted">{journalTotal > journals.length
              ? `(آخر ${num(journals.length)} من ${num(journalTotal)} ${pluralAr(journalTotal, 'قيد', 'قيود')})`
              : `(${num(journalTotal)} ${pluralAr(journalTotal, 'قيد', 'قيود')})`}</span></h3>
            {jpage && jpage.total > journals.length && (
              <Button variant="outline" size="sm" disabled={jloading} onClick={loadOlderJournals}>قيود أقدم</Button>
            )}
            <Button variant="outline" size="sm" onClick={() => download('journals.csv', toCSV(journals.map((j: any) => ({
              date: j.date, note: j.note, source: SOURCE_LABEL[j.source] ?? j.source,
              debit: j.lines.reduce((s: number, l: JLine) => s + l.debit, 0),
            }))))}>CSV</Button>
          </div>
          <div className="card-body" style={{ padding: 0 }}>
            {/* The two sides of the entry are the wide cells: they hold one line per account.
                With every cell nowrap the table's content ran 193px past its own box at 1440
                and 353px at 1280, and in RTL that overflow is on the inline-start edge, which
                does not scroll - the columns were unreachable, not merely cut. The two sides
                wrap, the money columns keep a width, and the description takes the rest. */}
            {/* The sixth column printed the sum of the debits again, which is the مدين cell's own
                total - 246 of 246 seeded rows matched to the cent, and no entry is unbalanced. A
                column that repeats a number the reader has already summed is width the table does
                not have: it is 100px of a 1050px table that has 994px at 1280, so it was the reason
                the journal needed a sideways drag on a laptop. */}
            <Table widths={['90px', '80px', '', '135px', '135px']} cols={['التاريخ', 'المصدر', 'البيان', 'مدين', 'دائن']} rows={journals}
              render={j => {
                // A debit and a credit printed the same way carry no information, and the
                // old «القيمة» column printed the sum of the debits — for a sale that is
                // cash plus cost of goods, roughly double the invoice, which reads as
                // revenue the company never earned. Each side has its own column now, and
                // the entry's value is the debit side, which equals the credit side.
                const debits = j.lines.filter(l => (l.debit || 0) > 0);
                const credits = j.lines.filter(l => (l.credit || 0) > 0);
                return [
                  <span key="d" className="mono">{fmtDate(j.date)}</span>,
                  <Badge key="s" tone={j.source === 'manual' ? 'primary' : j.source === 'closing' ? 'amber' : 'gray'}>{SOURCE_LABEL[j.source] ?? j.source}</Badge>,
                  <span key="n">{j.note}{j.ref ? <span className="muted" style={{ fontSize: 'var(--t-xs)' }}> #{String(j.ref).slice(-6)}</span> : null}
                    {docValue(j.ref) ? <span className="muted" style={{ fontSize: 'var(--t-xs)' }}> · قيمة الفاتورة {money(docValue(j.ref)!, CURRENCY)}</span> : null}
                  </span>,
                  <span key="dr" className="wrap" style={{ fontSize: 'var(--t-xs)' }}>
                    {debits.map((l, i) => <div key={i}>{acctName(l.code)} <b className="mono">{money(l.debit, CURRENCY)}</b></div>)}
                  </span>,
                  <span key="cr" className="wrap" style={{ fontSize: 'var(--t-xs)' }}>
                    {credits.map((l, i) => <div key={i}>{acctName(l.code)} <b className="mono">{money(l.credit, CURRENCY)}</b></div>)}
                  </span>,
                ];
              }}
              empty="لا توجد قيود بعد — تُسجَّل القيود تلقائياً مع كل عملية بيع أو شراء أو مرتجع" />
            {journals.length > 0 && (() => {
              const dr = journals.reduce((s, j) => s + j.lines.reduce((x, l) => x + (l.debit || 0), 0), 0);
              const cr = journals.reduce((s, j) => s + j.lines.reduce((x, l) => x + (l.credit || 0), 0), 0);
              const gap = Math.round((dr - cr) * 100) / 100;
              return (
                <div className="row" style={{ justifyContent: 'space-between', padding: '12px 16px', fontWeight: 700, borderTop: '1px solid var(--line)' }}>
                  <span>إجمالي مدين القيود المعروضة</span>
                  <span className="mono">{money(dr, CURRENCY)}</span>
                  <span>إجمالي دائنها</span>
                  <span className="mono">{money(cr, CURRENCY)}</span>
                  <span style={{ color: Math.abs(gap) < 0.01 ? 'var(--ok-ink)' : 'var(--bad-ink)', fontSize: 'var(--t-xs)', fontWeight: 600 }}>
                    {Math.abs(gap) < 0.01 ? 'الطرفان متساويان ' : `فرق ${money(gap, CURRENCY)} — القيود مش متوازنة`}
                  </span>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {tab === 'accounts' && (
        <div className="card">
          <div className="card-head"><h3>دليل الحسابات</h3></div>
          <div className="card-body" style={{ padding: 0 }}>
            <Table widths={['100px', '', '120px', '110px', '130px', '180px']} cols={['الكود', 'اسم الحساب', 'النوع', 'رصيد افتتاحي', 'الرصيد الحالي', '']} rows={[...accounts].sort((a, b) => a.code.localeCompare(b.code))}
              render={a => {
                const row = tb.rows.find(r => r.code === a.code);
                return [
                  <span key="c" className="mono"><b>{a.code}</b></span>,
                  a.isGroup ? <b key="n" style={{ color: 'var(--primary)' }}>{a.name}</b> : <span key="n">{a.name}</span>,
                  <Badge key="t" tone="primary">{TYPE_LABEL[a.type as AccountType] ?? a.type}</Badge>,
                  <span key="o" className="mono">{a.opening ? money(a.opening, CURRENCY) : '—'}</span>,
                  <b key="b" className="mono">{a.isGroup ? '—' : money(row?.closing ?? 0, CURRENCY)}</b>,
                  a.isGroup ? <span key="x" /> : <span key="x" className="row" style={{ gap: 6 }}>
                    <Button size="sm" variant="outline" onClick={() => setAcctForm(a)}>تعديل</Button>
                    {canDelete && <Button size="sm" variant="danger-quiet" onClick={() => { remove('accounts', a.id); toast('تم حذف الحساب'); }}>حذف</Button>}
                  </span>,
                ];
              }}
              empty="لا يوجد دليل حسابات" />
          </div>
        </div>
      )}

      {tab === 'trial' && (
        <div className="card">
          <div className="card-head">
            <h3>ميزان المراجعة</h3>
            <Badge tone={tb.balanced ? 'green' : 'red'}>{tb.balanced ? 'متوازن ' : 'غير متوازن!'}</Badge>
          </div>
          <div className="card-body" style={{ padding: 0 }}>
            <Table widths={['90px', '', '110px', '110px', '110px', '120px']} cols={['الكود', 'الحساب', 'افتتاحي', 'مدين', 'دائن', 'الرصيد']} rows={tb.rows}
              render={r => [
                <span key="c" className="mono">{r.code}</span>,
                <span key="n">{r.name}</span>,
                <span key="o" className="mono">{r.opening ? money(r.opening, CURRENCY) : '—'}</span>,
                <span key="d" className="mono" style={{ color: 'var(--bad)' }}>{r.debit ? money(r.debit, CURRENCY) : '—'}</span>,
                <span key="cr" className="mono" style={{ color: 'var(--ok)' }}>{r.credit ? money(r.credit, CURRENCY) : '—'}</span>,
                <b key="b" className="mono">{money(r.closing, CURRENCY)}</b>,
              ]} />
            <div className="row" style={{ justifyContent: 'space-between', padding: '14px 16px', fontWeight: 700 }}>
              <span>الإجمالي</span>
              <span className="mono" style={{ color: 'var(--bad)' }}>مدين {money(tb.totals.debit, CURRENCY)}</span>
              <span className="mono" style={{ color: 'var(--ok)' }}>دائن {money(tb.totals.credit, CURRENCY)}</span>
              <span className="mono">صافي {money(tb.totals.closing, CURRENCY)}</span>
            </div>
          </div>
        </div>
      )}

      {tab === 'income' && (
        <div className="grid-2">
          <div className="card">
            <div className="card-head"><h3>الإيرادات</h3></div>
            <div className="card-body" style={{ padding: 0 }}>
              <Table widths={['', '120px']} cols={['الحساب', 'المبلغ']} rows={pl.revenues}
                render={r => [<span key="n">{r.name}</span>, <b key="a" className="mono" style={{ color: 'var(--ok)' }}>{money(r.amount, CURRENCY)}</b>]}
                empty="لا إيرادات في الفترة" />
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3>المصروفات</h3></div>
            <div className="card-body" style={{ padding: 0 }}>
              <Table widths={['', '120px']} cols={['الحساب', 'المبلغ']} rows={pl.expenses}
                render={r => [<span key="n">{r.name}</span>, <b key="a" className="mono" style={{ color: 'var(--bad)' }}>{money(r.amount, CURRENCY)}</b>]}
                empty="لا مصروفات في الفترة" />
            </div>
          </div>
          <div className="card" style={{ gridColumn: '1 / -1' }}>
            <div className="row" style={{ justifyContent: 'space-between', padding: '16px 20px', fontSize: 'var(--t-md)', fontWeight: 800 }}>
              <span>صافي الربح للفترة {from || to ? `(${from || '…'} — ${to || '…'})` : ''}</span>
              <span className="mono" style={{ color: pl.net >= 0 ? 'var(--ok)' : 'var(--bad)' }}>{money(pl.net, CURRENCY)} {cur}</span>
            </div>
          </div>
        </div>
      )}

      {tab === 'reconcile' && <ReconcilePanel />}

      {tab === 'balance' && (
        <div className="grid-2">
          <div className="card">
            <div className="card-head"><h3>الأصول</h3></div>
            <div className="card-body" style={{ padding: 0 }}>
              <Table widths={['', '120px']} cols={['الحساب', 'الرصيد']} rows={bs.assets}
                render={r => [<span key="n">{r.name}</span>, <b key="a" className="mono">{money(r.amount, CURRENCY)}</b>]} empty="لا أصول مسجلة" />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', padding: 14, fontWeight: 700, borderTop: '1px solid var(--line)' }}>
              <span>إجمالي الأصول</span><span className="mono">{money(bs.totalAssets, CURRENCY)}</span>
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3>الخصوم وحقوق الملكية</h3></div>
            <div className="card-body" style={{ padding: 0 }}>
              {bs.liabilities.length > 0 && <>
                <div style={{ padding: '10px 14px 0', fontWeight: 700, color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>الخصوم</div>
                <Table widths={['', '120px']} cols={['الحساب', 'الرصيد']} rows={bs.liabilities} render={r => [<span key="n">{r.name}</span>, <b key="a" className="mono">{money(r.amount, CURRENCY)}</b>]} />
              </>}
              <div style={{ padding: '10px 14px 0', fontWeight: 700, color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>حقوق الملكية</div>
              <Table widths={['', '120px']} cols={['الحساب', 'الرصيد']} rows={bs.equity} render={r => [<span key="n">{r.name}</span>, <b key="a" className="mono">{money(r.amount, CURRENCY)}</b>]} empty="—" />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', padding: 14, fontWeight: 700, borderTop: '1px solid var(--line)' }}>
              <span>إجمالي الخصوم وحقوق الملكية</span><span className="mono">{money(bs.totalL + bs.totalE, CURRENCY)}</span>
            </div>
            {Math.abs(bs.diff) > 0.01 && (
              <div style={{ padding: '0 14px 12px', fontSize: 'var(--t-xs)', color: 'var(--warn)' }}>فرق غير مطبوع بمقدار {money(bs.diff, CURRENCY)} — راجع القيود غير المتوازنة أو الأرصدة الافتتاحية
              </div>
            )}
          </div>
        </div>
      )}

      {/* manual journal entry modal */}
      {form && (
        <Modal title="قيد يومية" onClose={() => setForm(null)} width={640}>
          <div className="form-grid">
            <div>
              <label className="field">التاريخ</label>
              <DateField value={form.date} onChange={(iso) => setForm({ ...form, date: iso })} width={160} />
            </div>
            <div>
              <label className="field">البيان</label>
              <input value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="مثال: سداد إيجار شهر أكتوبر" />
            </div>
          </div>
          <table style={{ width: '100%', fontSize: 'var(--t-xs)' }}>
            <thead><tr><th>الحساب</th><th style={{ width: 120 }}>مدين</th><th style={{ width: 120 }}>دائن</th></tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const set = (patch: Partial<JLine>) => setForm({ ...form, lines: form.lines.map((x, xi) => xi === i ? { ...x, ...patch } : x) });
                return (
                  <tr key={i}>
                    <td>
                      <select value={l.code} onChange={e => set({ code: e.target.value })}>
                        {accounts.filter(a => !a.isGroup).map(a => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                      </select>
                    </td>
                    <td><input type="number" value={l.debit || ''} onChange={e => set({ debit: Number(e.target.value) || 0, credit: 0 })} /></td>
                    <td><input type="number" value={l.credit || ''} onChange={e => set({ credit: Number(e.target.value) || 0, debit: 0 })} /></td>
                    <td>{form.lines.length > 2 && <Button size="sm" variant="danger-quiet" onClick={() => setForm({ ...form, lines: form.lines.filter((_, xi) => xi !== i) })}>حذف</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
            <Button size="sm" variant="outline" onClick={() => setForm({ ...form, lines: [...form.lines, { code: '1101', debit: 0, credit: 0 }] })}>+ سطر</Button>
            <div className="mono" style={{ fontWeight: 700 }}>مدين {money(form.lines.reduce((s, l) => s + l.debit, 0), CURRENCY)} / دائن {money(form.lines.reduce((s, l) => s + l.credit, 0), CURRENCY)}
              {isBalanced(form.lines.filter(l => l.debit > 0 || l.credit > 0)) && <span style={{ color: 'var(--ok)' }}>متوازن</span>}
            </div>
          </div>
          {form.lines.some(l => CASH_CODES.includes(l.code) && l.credit > 0) && (
            <label className="row" style={{ gap: 8, marginTop: 10, fontSize: 'var(--t-xs)', color: 'var(--warn)' }}>
              <input type="checkbox" checked={allowNeg} onChange={e => setAllowNeg(e.target.checked)} />السماح بتجاوز رصيد الصندوق/البنك — سيظهر الرصيد سالبًا في الميزانية
            </label>
          )}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button variant="outline" onClick={() => setForm(null)}>إلغاء</Button>
            <Button onClick={submitJournal}>حفظ القيد</Button>
          </div>
        </Modal>
      )}

      {/* quick expense modal */}
      {expenseForm && (
        <Modal title="مصروف سريع" onClose={() => setExpenseForm(false)} width={420}>
          <div className="form-grid">
            <div>
              <label className="field">الحساب</label>
              <select value={expAcct} onChange={e => setExpAcct(e.target.value)}>
                {accounts.filter(a => !a.isGroup && a.type === 'expense').map(a => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
              </select>
            </div>
            <div>
              <label className="field">المبلغ</label>
              <input type="number" value={expAmount} onChange={e => setExpAmount(e.target.value)} />
            </div>
          </div>
          <label className="field">البيان</label>
          <input value={expNote} onChange={e => setExpNote(e.target.value)} placeholder="وصف المصروف" />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button variant="outline" onClick={() => setExpenseForm(false)}>إلغاء</Button>
            <Button onClick={submitExpense}>تسجيل</Button>
          </div>
        </Modal>
      )}

      {/* account form modal */}
      {acctForm && (
        <Modal title={acctForm.id ? 'تعديل حساب' : 'حساب جديد'} onClose={() => setAcctForm(null)} width={420}>
          <div className="form-grid">
            <div>
              <label className="field">الكود</label>
              <input value={acctForm.code ?? ''} onChange={e => setAcctForm({ ...acctForm, code: e.target.value })} placeholder="مثال 5205" />
            </div>
            <div>
              <label className="field">النوع</label>
              <select value={acctForm.type} onChange={e => setAcctForm({ ...acctForm, type: e.target.value as AccountType })}>
                {(Object.keys(TYPE_LABEL) as AccountType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
            </div>
          </div>
          <label className="field">الاسم</label>
          <input value={acctForm.name ?? ''} onChange={e => setAcctForm({ ...acctForm, name: e.target.value })} />
          <label className="field">رصيد افتتاحي (مدين موجب / دائن سالب)</label>
          <input type="number" value={acctForm.opening ?? 0} onChange={e => setAcctForm({ ...acctForm, opening: Number(e.target.value) || 0 })} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button variant="outline" onClick={() => setAcctForm(null)}>إلغاء</Button>
            <Button onClick={submitAccount}>حفظ</Button>
          </div>
        </Modal>
      )}

      {/* closing entry confirm modal */}
      {closeForm && (
        <Modal title="قيد إغلاق الفترة" onClose={() => setCloseForm(false)} width={480}>
          <p style={{ fontSize: 'var(--t-sm)', color: 'var(--soft)' }}>هيتولّد قيد تلقائي بيرحّل أرصدة الإيرادات والمصروفات للفترة {from || 'من البداية'} — {to || 'حتى الآن'} إلى حساب «أرباح مرحلة».
          </p>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span>صافي الربح المرحّل</span>
            <b className="mono" style={{ color: pl.net >= 0 ? 'var(--ok)' : 'var(--bad)' }}>{money(pl.net, CURRENCY)} {cur}</b>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button variant="outline" onClick={() => setCloseForm(false)}>إلغاء</Button>
            <Button onClick={doClosing}>تنفيذ الإغلاق</Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function printStatement(title: string, body: string) {
  printHTML(title, `<h2>${title}</h2>${body}`);
}
