/**
 * الفاتورة الإلكترونية المصرية — issuance, numbering, QR, PDF and the
 * lifecycle of every document. Nothing here talks to the ETA API: the live
 * submission stays locked until the taxpayer has an e-seal and a registered
 * ERP on the platform (see the readiness tab).
 */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Table } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import { Modal } from '../../components/ui/Modal';
import { money, num, dateTime, CURRENCY } from '../../lib/format';
import { fmtDate } from '../../lib/dates';
import { printHTML } from '../../lib/print';
import {
  allocate, buildDocument, documentHash, invoiceBodyHtml, invoicePageHtml, INVOICE_STYLES,
  qrForRecord, registrationChecklist, STATUS_LABEL, STATUS_TONE, transition, event, validateDocument,
  validateIssuer, verifyIntegrity, UNIT_TYPES, ENVIRONMENTS,
} from '../../lib/etax';
import type { EtaxIssuer, EtaxLineInput, EtaxRecord, EtaxSettings } from '../../lib/etax';
import { taxInvoiceGate } from '../../lib/etax/issuer';

const DEFAULT_SETTINGS: EtaxSettings = { environment: 'preprod', serialPrefix: 'MAD', liveSubmissionEnabled: false, registered: {} };

const emptyIssuer: EtaxIssuer = {
  type: 'B', id: '', name: '', branchId: '', activityCode: '4620',
  address: { country: 'EG', governate: '', regionCity: '', street: '', buildingNumber: '' },
};

export function EtaxPage() {
  const { data, settings, setSettings, update, toast } = useStore();
  const [tab, setTab] = useState('docs');
  const [issueFor, setIssueFor] = useState<string | null>(null);
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [rejectFor, setRejectFor] = useState<string | null>(null);

  const cfg: EtaxSettings = { ...DEFAULT_SETTINGS, ...(settings as any).etax };
  const issuer = cfg.issuer;
  const patchCfg = (patch: Partial<EtaxSettings>) => setSettings({ etax: { ...cfg, ...patch } } as any);

  const sales = useMemo(() => data.invoices.filter((i: any) => i.kind === 'sale'), [data.invoices]);
  const issued = sales.filter((i: any) => i.etax);
  const checklist = registrationChecklist(cfg);
  const ready = checklist.filter(c => c.done).length;

  // what the next invoice will carry, read from the company's own series
  const nextSerial = useMemo(() => {
    const next = sales.find((i: any) => !i.etax && i.no);
    if (next) return next.no as string;
    const used = issued.map((i: any) => i.etax.serial as string);
    return allocate(cfg.serialPrefix || 'MAD', used, new Date());
  }, [issued, sales, cfg.serialPrefix]);

  const lastHash = useMemo(() => {
    const sorted = [...issued].sort((a: any, b: any) => (a.etax.issuedAt ?? '').localeCompare(b.etax.issuedAt ?? ''));
    return sorted.length ? (sorted[sorted.length - 1].etax.contentHash as string | undefined) : undefined;
  }, [issued]);

  const issue = async (invoiceId: string, receiver: { type: 'B' | 'P' | 'F'; id: string; name: string }, lines: EtaxLineInput[]) => {
    if (!issuer?.id) { toast('سجّل بيانات الممول الأول من تاب «التجهيز»', 'err'); return; }
    const inv = data.invoices.find((i: any) => i.id === invoiceId);
    const issuedAt = new Date();
    // One number, not two: the e-invoice's internal id is the invoice's own
    // issued number. ETA wants one unbroken series per taxpayer, and two numbers
    // on one document is the thing an auditor picks at. MAD- stays a display
    // alias for invoices that predate the series (they have no number).
    const serial = (inv as any)?.no || allocate(cfg.serialPrefix || 'MAD', issued.map((i: any) => i.etax.serial), issuedAt);
    const doc = buildDocument({
      issuer, receiver: { type: receiver.type, id: receiver.id, name: receiver.name },
      lines, internalId: serial, issuedAt,
    });
    const errors = [...validateIssuer(issuer), ...validateDocument(doc)].filter(i => i.severity === 'error');
    if (errors.length) { toast(errors[0].msg, 'err'); return; }
    const contentHash = await documentHash(doc);
    const draft: EtaxRecord = {
      status: 'draft', serial, internalId: serial, issuedAt: issuedAt.toISOString(),
      document: doc, contentHash, previousHash: lastHash, events: [event('created', `مسودة من فاتورة ${inv ? fmtDate(inv.date) : ''}`, issuedAt)],
    };
    const record = transition(draft, 'issued', { note: `أُصدرت بالرقم ${serial}`, at: issuedAt });
    update('invoices', invoiceId, { etax: record });
    setIssueFor(null);
    toast(`الفاتورة ${serial} اتقفلت واتسجلت — مش هتتعدل بعد كده`);
  };

  const advance = (invoiceId: string, to: 'queued' | 'sent' | 'accepted') => {
    const inv = data.invoices.find((i: any) => i.id === invoiceId);
    const record: EtaxRecord = inv.etax;
    if (to === 'sent') { toast('الإرسال الحقيقي مقفول — محتاج شهادة ختم إلكتروني وتسجيل النظام على المنظومة', 'err'); return; }
    try {
      const next = transition(record, to, { note: to === 'queued' ? 'دخلت قائمة الإرسال' : 'قبلتها المصلحة' });
      update('invoices', invoiceId, { etax: next });
      toast(`الحالة بقت «${STATUS_LABEL[next.status]}»`);
    } catch (e: any) { toast(e.message, 'err'); }
  };

  const cancel = (invoiceId: string, reason: string) => {
    const inv = data.invoices.find((i: any) => i.id === invoiceId);
    try {
      const next = transition(inv.etax, 'cancelled', { note: reason, patch: { cancellation: { reason, at: new Date().toISOString() } } });
      update('invoices', invoiceId, { etax: next });
      toast('اتلغت — والرقم مش هيتعاد استخدامه');
    } catch (e: any) { toast(e.message, 'err'); }
  };

  const reject = (invoiceId: string, code: string, message: string) => {
    const inv = data.invoices.find((i: any) => i.id === invoiceId);
    try {
      const next = transition(inv.etax, 'rejected', {
        note: `رفضت: ${code} — ${message}`,
        patch: { rejection: { code, message, at: new Date().toISOString() } },
      });
      update('invoices', invoiceId, { etax: next });
      setRejectFor(null);
      toast('اتسجل الرفض بسبب من المصلحة — اعمل فاتورة بديلة');
    } catch (e: any) { toast(e.message, 'err'); }
  };

  // An e-invoice is a tax document: without the seller's registration it does not print at
  // all, in either form, and the reason is the same sentence in both places.
  const printRecord = (record: EtaxRecord) => {
    const gate = taxInvoiceGate(cfg as any);
    if (!gate.ok) return toast(gate.reason, 'err');
    printHTML(`فاتورة ${record.serial}`, invoiceBodyHtml(record, { settings: cfg }), INVOICE_STYLES);
  };

  const pdfRecord = (record: EtaxRecord) => {
    const gate = taxInvoiceGate(cfg as any);
    if (!gate.ok) return toast(gate.reason, 'err');
    const w = window.open('', '_blank');
    if (!w) return toast('اسمح بالنوافذ المنبثقة للـPDF', 'err');
    w.document.write(invoicePageHtml(record, { settings: cfg }));
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  const check = async (record: EtaxRecord) => {
    const ok = await verifyIntegrity(record);
    toast(ok ? 'البصمة مطابقة — المستند ما اتغيرش بعد الإصدار ' : 'تحذير: المستند اتغير بعد الإصدار!', ok ? 'ok' : 'err');
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 12 }}>
        <div>
          {/* No page title here: the bar above already says «الفاتورة الإلكترونية», and two
              headings saying the same words one under the other is the loudest tell of a
              generated screen. The line under it carries what the bar cannot: the authority,
              the environment, and that numbering runs while sending is off. */}
          <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>منظومة مصلحة الضرائب المصرية · {ENVIRONMENTS[cfg.environment].label} · الترقيم التسلسلي شغال، والإرسال مقفول
          </div>
        </div>
        <Badge tone={ready === checklist.length ? 'green' : 'amber'}>{ready}/{checklist.length} خطوة تجهيز</Badge>
      </div>

      <Tabs
        // The count says what it counts. «الفواتير (0)» beside a page full of invoices read as
        // «no invoices»; it is the number issued electronically, which is a different thing and
        // the only thing this page is about.
        tabs={[{ key: 'docs', label: `الصادرة إلكترونيًا (${issued.length})` }, { key: 'setup', label: 'التجهيز والتسجيل' }]}
        active={tab} onChange={setTab}
      />

      {tab === 'docs' && (
        <>
          <div className="card" style={{ padding: 12, marginBottom: 12, display: 'flex', gap: 18, flexWrap: 'wrap' }}>
            <div><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>الرقم التسلسلي القادم</div><div className="mono" style={{ fontWeight: 700 }}>{nextSerial}</div></div>
            <div><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>آخر بصمة في السلسلة</div><div className="mono" style={{ fontSize: 'var(--t-xs)' }}>{lastHash ? `${lastHash.slice(0, 18)}…` : '— أول فاتورة'}</div></div>
            <div><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>الإرسال للمصلحة</div><div style={{ fontWeight: 700, color: 'var(--warn-ink)' }}>مقفول </div></div>
          </div>

          <Table
            cols={['الرقم التسلسلي', 'العميل', 'التاريخ', 'الإجمالي', 'الحالة', '']}
            rows={sales}
            empty="مفيش فواتير مبيعات لسه"
            widths={['210px', '', '110px', '120px', '150px', '320px']}
            render={(inv: any) => {
              const rec: EtaxRecord | undefined = inv.etax;
              const partner = data.partners.find((p: any) => p.id === inv.partnerId);
              return [
                rec ? <span className="mono" style={{ fontSize: 'var(--t-xs)' }}>{rec.serial}</span> : <span className="muted">—</span>,
                partner?.name ?? '—',
                fmtDate(inv.date),
                money(inv.total, CURRENCY),
                rec ? <Badge tone={STATUS_TONE[rec.status]}>{STATUS_LABEL[rec.status]}</Badge> : <Badge tone="gray">مش مصدرة إلكتروني</Badge>,
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {/* outline: a filled button on every row is the accent repeated once per invoice, the
                      same defect as thirty filled buttons on an invoice table */}
                  {!rec && <Button size="sm" variant="outline" onClick={() => setIssueFor(inv.id)}>إصدار إلكتروني</Button>}
                  {rec && <Button size="sm" variant="outline" onClick={() => setDetailFor(inv.id)}>تفاصيل</Button>}
                  {rec && <Button size="sm" variant="outline" onClick={() => printRecord(rec)}>طباعة</Button>}
                  {rec && <Button size="sm" variant="outline" onClick={() => pdfRecord(rec)}>PDF</Button>}
                  {rec && <Button size="sm" variant="outline" onClick={() => check(rec)}>تحقق</Button>}
                  {rec && rec.status === 'issued' && <Button size="sm" variant="outline" onClick={() => advance(inv.id, 'queued')}>للإرسال</Button>}
                  {rec && rec.status === 'queued' && <Button size="sm" variant="outline" onClick={() => advance(inv.id, 'sent')}>إرسال </Button>}
                  {rec && (rec.status === 'issued' || rec.status === 'queued') && (
                    <Button size="sm" variant="outline" onClick={() => cancel(inv.id, 'إلغاء يدوي قبل الإرسال')}>إلغاء</Button>
                  )}
                  {rec && rec.status === 'queued' && <Button size="sm" variant="outline" onClick={() => setRejectFor(inv.id)}>تسجيل رفض</Button>}
                </div>,
              ];
            }}
          />
        </>
      )}

      {tab === 'setup' && (
        <SetupTab cfg={cfg} patchCfg={patchCfg} checklist={checklist} onIssuer={i => patchCfg({ issuer: i })} />
      )}

      {issueFor && (
        <IssueModal
          invoice={data.invoices.find((i: any) => i.id === issueFor)}
          partners={data.partners}
          products={data.products}
          serial={nextSerial}
          onClose={() => setIssueFor(null)}
          onIssue={issue}
        />
      )}

      {detailFor && (
        <DetailModal
          record={data.invoices.find((i: any) => i.id === detailFor)!.etax}
          onClose={() => setDetailFor(null)}
        />
      )}

      {rejectFor && (
        <RejectModal onClose={() => setRejectFor(null)} onSave={(code, msg) => reject(rejectFor, code, msg)} />
      )}
    </div>
  );
}

function SetupTab({ cfg, patchCfg, checklist, onIssuer }: {
  cfg: EtaxSettings;
  patchCfg: (p: Partial<EtaxSettings>) => void;
  checklist: ReturnType<typeof registrationChecklist>;
  onIssuer: (i: EtaxIssuer) => void;
}) {
  const issuer = cfg.issuer ?? emptyIssuer;
  const set = (patch: Partial<EtaxIssuer>) => onIssuer({ ...issuer, ...patch });
  const setAddr = (patch: Partial<EtaxIssuer['address']>) => onIssuer({ ...issuer, address: { ...issuer.address, ...patch } });
  const field = (label: string, node: React.ReactNode) => (
    <label style={{ display: 'block', marginBottom: 8 }}>
      <div className="muted" style={{ fontSize: 'var(--t-xs)', marginBottom: 3 }}>{label}</div>
      {node}
    </label>
  );
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <div className="card" style={{ padding: 14 }}>
        <h4 style={{ marginTop: 0 }}>بيانات الممول المسجلة بالمصلحة</h4>
        {field('اسم الممول', <input value={issuer.name} onChange={e => set({ name: e.target.value })} placeholder="اسم الشركة كما في البطاقة الضريبية" />)}
        {field('رقم التسجيل الضريبي', <input value={issuer.id} onChange={e => set({ id: e.target.value })} placeholder="مثال: 674859545" className="mono" />)}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {field('كود الفرع', <input value={issuer.branchId} onChange={e => set({ branchId: e.target.value })} placeholder="0" className="mono" />)}
          {field('كود النشاط الضريبي', <input value={issuer.activityCode} onChange={e => set({ activityCode: e.target.value })} placeholder="4620" className="mono" />)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {field('المحافظة', <input value={issuer.address.governate} onChange={e => setAddr({ governate: e.target.value })} placeholder="الدقهلية" />)}
          {field('المدينة', <input value={issuer.address.regionCity} onChange={e => setAddr({ regionCity: e.target.value })} placeholder="المنصورة" />)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
          {field('الشارع', <input value={issuer.address.street} onChange={e => setAddr({ street: e.target.value })} />)}
          {field('رقم المبنى', <input value={issuer.address.buildingNumber} onChange={e => setAddr({ buildingNumber: e.target.value })} />)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {field('بادئة الترقيم', <input value={cfg.serialPrefix} onChange={e => patchCfg({ serialPrefix: e.target.value })} className="mono" />)}
          {field('البيئة', (
            <select value={cfg.environment} onChange={e => patchCfg({ environment: e.target.value as EtaxSettings['environment'] })}>
              <option value="preprod">بيئة التجربة (PreProd)</option>
              <option value="prod">بيئة التشغيل (Production)</option>
            </select>
          ))}
        </div>
        <div className="card" style={{ padding: 10, background: 'var(--warn-fill)', border: '1px solid var(--warn)' }}>
          <div style={{ fontWeight: 700, fontSize: 'var(--t-xs)' }}>الإرسال الحقيقي مقفول</div>
          <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>المفتاح بيدور لما يبقى في شهادة ختم إلكتروني (E-Seal) ونظام ERP متسجل على المنظومة.
          </div>
          <label className="row" style={{ gap: 6, marginTop: 6, fontSize: 'var(--t-xs)' }}>
            <input type="checkbox" checked={cfg.liveSubmissionEnabled} disabled onChange={() => {}} />تفعيل التقديم للمصلحة (معطّل لحد ما التسجيل يخلص)
          </label>
        </div>
      </div>

      <div className="card" style={{ padding: 14 }}>
        <h4 style={{ marginTop: 0 }}>قائمة التسجيل الرسمي</h4>
        <div className="muted" style={{ fontSize: 'var(--t-xs)', marginBottom: 8 }}>الخطوات اللي محتاجة المصلحة أو جهة خارجية — علّم عليها لما تخلص.</div>
        {checklist.map(c => (
          <label key={c.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
            <input
              type="checkbox"
              checked={c.done}
              onChange={e => patchCfg({ registered: { ...cfg.registered, [c.key]: e.target.checked } })}
              style={{ marginTop: 3 }}
            />
            <span>
              <span style={{ fontSize: 'var(--t-xs)', fontWeight: 600 }}>{c.label}</span>
              <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>{c.why}</div>
            </span>
          </label>
        ))}
        <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 8 }}>عناوين المنظومة: {ENVIRONMENTS[cfg.environment].api} · الهوية {ENVIRONMENTS[cfg.environment].identity}
        </div>
      </div>
    </div>
  );
}

function IssueModal({ invoice, partners, products, serial, onClose, onIssue }: {
  invoice: any; partners: any[]; products: any[]; serial: string;
  onClose: () => void;
  onIssue: (id: string, receiver: { type: 'B' | 'P' | 'F'; id: string; name: string }, lines: EtaxLineInput[]) => void;
}) {
  const partner = partners.find(p => p.id === invoice?.partnerId);
  const [receiverType, setReceiverType] = useState<'B' | 'P'>('B');
  const [receiverId, setReceiverId] = useState('');
  const [receiverName, setReceiverName] = useState(partner?.name ?? '');
  const [lines, setLines] = useState<EtaxLineInput[]>(invoice.items.map((it: any) => ({
    description: it.name,
    itemType: 'EGS' as const,
    itemCode: products.find((p: any) => p.id === it.productId)?.sku ?? '',
    unitType: 'EA',
    quantity: it.qty,
    unitPrice: it.price,
    taxRate: 14,
    internalCode: it.productId,
  })));

  const total = lines.reduce((s, l) => s + l.quantity * l.unitPrice * (1 + l.taxRate / 100), 0);
  const setLine = (i: number, patch: Partial<EtaxLineInput>) => setLines(l => l.map((x, xi) => xi === i ? { ...x, ...patch } : x));

  return (
    <Modal title={`إصدار فاتورة إلكترونية — ${serial}`} onClose={onClose} width={820}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 10 }}>
        <label><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>نوع المستلم</div>
          <select value={receiverType} onChange={e => setReceiverType(e.target.value as 'B' | 'P')}>
            <option value="B">شركة (B2B)</option>
            <option value="P">فرد (B2C)</option>
          </select>
        </label>
        <label><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>رقم التسجيل الضريبي للعميل</div>
          <input className="mono" value={receiverId} onChange={e => setReceiverId(e.target.value)} placeholder="مطلوب للشركات" />
        </label>
        <label><div className="muted" style={{ fontSize: 'var(--t-xs)' }}>اسم العميل</div>
          <input value={receiverName} onChange={e => setReceiverName(e.target.value)} />
        </label>
      </div>

      <table className="fixed" style={{ width: '100%' }}>
        <thead><tr>
          <th>الوصف</th><th style={{ width: 90 }}>نظام التكويد</th><th style={{ width: 120 }}>كود الصنف</th>
          <th style={{ width: 130 }}>الوحدة</th><th style={{ width: 80 }}>الكمية</th>
          <th style={{ width: 100 }}>السعر قبل الضريبة</th><th style={{ width: 80 }}>الضريبة %</th>
        </tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td><input value={l.description} onChange={e => setLine(i, { description: e.target.value })} /></td>
              <td>
                <select value={l.itemType} onChange={e => setLine(i, { itemType: e.target.value as 'EGS' | 'GS1' })}>
                  <option value="EGS">EGS</option>
                  <option value="GS1">GS1</option>
                </select>
              </td>
              <td><input className="mono" value={l.itemCode} onChange={e => setLine(i, { itemCode: e.target.value })} /></td>
              <td>
                <select value={l.unitType} onChange={e => setLine(i, { unitType: e.target.value })}>
                  {UNIT_TYPES.map(u => <option key={u.code} value={u.code}>{u.ar} ({u.code})</option>)}
                </select>
              </td>
              <td><input className="mono" type="number" value={l.quantity} onChange={e => setLine(i, { quantity: Number(e.target.value) })} /></td>
              <td><input className="mono" type="number" value={l.unitPrice} onChange={e => setLine(i, { unitPrice: Number(e.target.value) })} /></td>
              <td><input className="mono" type="number" value={l.taxRate} onChange={e => setLine(i, { taxRate: Number(e.target.value) })} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 6 }}>كود الصنف لازم يكون كود EGS مسجل على المنظومة أو باركود GS1 · والـSKU هنا مجرد بداية تتعدل.
      </div>

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
        <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>الإجمالي بعد الضريبة: <b className="mono">{money(total, CURRENCY)}</b></div>
        <div className="row" style={{ gap: 8 }}>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={() => onIssue(invoice.id, { type: receiverType, id: receiverId, name: receiverName }, lines)}>إصدار وقفل الفاتورة
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DetailModal({ record, onClose }: { record: EtaxRecord; onClose: () => void }) {
  return (
    <Modal title={`فاتورة ${record.serial}`} onClose={onClose} width={760}>
      <div className="row" style={{ gap: 10, marginBottom: 10 }}>
        <Badge tone={STATUS_TONE[record.status]}>{STATUS_LABEL[record.status]}</Badge>
        <span className="muted mono" style={{ fontSize: 'var(--t-xs)' }}>{record.contentHash}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <h4 style={{ margin: '4px 0' }}>سجل الحالة</h4>
          <ol style={{ paddingInlineStart: 18, fontSize: 'var(--t-xs)' }}>
            {record.events.map((e, i) => (
              <li key={i} style={{ marginBottom: 4 }}>
                <b>{e.note}</b>
                <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>{dateTime(e.at)}</div>
              </li>
            ))}
          </ol>
          {record.rejection && (
            <div className="card" style={{ padding: 8, background: 'var(--bad-fill)', border: '1px solid var(--bad)', fontSize: 'var(--t-xs)' }}>رفض المصلحة: <b>{record.rejection.code}</b> — {record.rejection.message}
            </div>
          )}
        </div>
        <div>
          <h4 style={{ margin: '4px 0' }}>QR</h4>
          <div dangerouslySetInnerHTML={{ __html: qrForRecord(record) }} />
          <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 6 }}>
            UUID من المصلحة: <span className="mono">{record.uuid ?? 'لسه — يتعين بعد التقديم'}</span>
          </div>
        </div>
      </div>
      <h4 style={{ marginBottom: 4 }}>المستند كما سيُرسل</h4>
      <pre className="mono" style={{ fontSize: 'var(--t-xs)', maxHeight: 220, overflow: 'auto', background: 'var(--surface-inverse)', color: 'var(--ink-inverse)', padding: 10, borderRadius: 'var(--r-2)' }}>
{JSON.stringify(record.document, null, 2)}
      </pre>
    </Modal>
  );
}

function RejectModal({ onClose, onSave }: { onClose: () => void; onSave: (code: string, msg: string) => void }) {
  const [code, setCode] = useState('BadStructure');
  const [msg, setMsg] = useState('');
  return (
    <Modal title="تسجيل رفض المصلحة" onClose={onClose} width={480}>
      <label style={{ display: 'block', marginBottom: 8 }}>
        <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>كود الرفض من المصلحة</div>
        <input className="mono" value={code} onChange={e => setCode(e.target.value)} />
      </label>
      <label style={{ display: 'block', marginBottom: 12 }}>
        <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>رسالة الرفض</div>
        <input value={msg} onChange={e => setMsg(e.target.value)} placeholder="نص الرسالة كما وصلت" />
      </label>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={() => onSave(code, msg)} disabled={!msg.trim()}>تسجيل</Button>
      </div>
    </Modal>
  );
}
