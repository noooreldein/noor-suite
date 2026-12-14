/**
 * Collecting money against an invoice.
 *
 * The old button wrote `status: 'paid'` and nothing else: no amount, no date, no method,
 * no name, no receipt and no entry, so the ledger never heard about the cash. This asks
 * for the payment, refuses what is not a payment, and writes the row and its entry in
 * one call.
 *
 * Partial is the ordinary case, not an error: the balance is shown, the amount defaults
 * to it, and collecting less leaves the invoice `partial` — a state the list drew a
 * badge for before anything could produce it.
 */
import { useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { money, CURRENCY } from '../../lib/format';
import { today } from '../../lib/dates';
import { shortId } from '../../lib/id';
import { applyPayment, outstanding, type Payment, type PaymentMethod } from '../../lib/payments';
import type { JLine } from '../../lib/accounting';
import { DateField } from '../../components/ui/DateField';

const METHODS: { key: PaymentMethod; label: string }[] = [
  { key: 'cash', label: 'نقدي' },
  { key: 'bank', label: 'تحويل / بطاقة' },
  { key: 'cheque', label: 'شيك' },
];

export function CollectModal({ invoice, payments, onClose, onCollect }: {
  invoice: { id: string; no?: string; total: number; partnerId?: string };
  payments: Payment[];
  onClose: () => void;
  /** returns what happened on the server; a refusal keeps the dialog open with its reason */
  onCollect: (result: { payment: Payment; lines: JLine[]; status: string; outstanding: number }) => Promise<{ ok: boolean; message?: string }>;
}) {
  const left = outstanding(invoice.total, payments, invoice.id);
  const paid = Math.round((invoice.total - left) * 100) / 100;
  const [amount, setAmount] = useState(String(left));
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [takenBy, setTakenBy] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // minted when the dialog opens, and reused if the write has to be sent again: the same
  // collection sent twice must be one payment, not two
  const [docId] = useState(() => `pay_${shortId(crypto.randomUUID())}`);

  const submit = async () => {
    if (saving) return;
    const res = applyPayment(
      {
        id: docId,
        invoiceId: invoice.id,
        partnerId: invoice.partnerId,
        date,
        amount: Number(amount),
        method,
        reference: reference.trim() || undefined,
        takenBy: takenBy.trim() || undefined,
        createdAt: new Date().toISOString(),
      },
      { id: invoice.id, total: invoice.total },
      payments,
    );
    if (!res.ok) { setError(res.message); return; }
    setSaving(true);
    const saved = await onCollect({ payment: res.payment, lines: res.lines, status: res.status, outstanding: res.outstanding });
    setSaving(false);
    if (!saved.ok) { setError(saved.message ?? 'الخادم رفض التحصيل — مفيش حاجة اتسجلت'); return; }
    onClose();
  };

  return (
    <Modal title="تحصيل من فاتورة" onClose={onClose} width={440}>
      <table style={{ width: '100%', fontSize: 'var(--t-sm)' }}>
        <tbody>
          <tr><td>الفاتورة</td><td><b className="mono">{invoice.no ?? '#' + shortId(invoice.id)}</b></td></tr>
          <tr><td>الإجمالي</td><td><b className="mono">{money(invoice.total, CURRENCY)}</b></td></tr>
          <tr><td>محصّل بالفعل</td><td className="mono">{money(paid, CURRENCY)}</td></tr>
          <tr><td><b>المتبقي</b></td><td><b className="mono">{money(left, CURRENCY)}</b></td></tr>
        </tbody>
      </table>

      <label className="field">المبلغ المحصّل</label>
      <input type="number" min={0} value={amount} onChange={(e) => { setAmount(e.target.value); setError(''); }} />

      <label className="field">التاريخ</label>
      <DateField value={date} onChange={setDate} />

      <label className="field">طريقة الدفع</label>
      <div className="row">
        {METHODS.map((m) => (
          <button key={m.key} className={`chip ${method === m.key ? 'on' : ''}`} onClick={() => setMethod(m.key)}>{m.label}</button>
        ))}
      </div>

      <label className="field">مرجع (رقم شيك أو حوالة)</label>
      <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="اختياري" />

      <label className="field">استلمها</label>
      <input value={takenBy} onChange={(e) => setTakenBy(e.target.value)} placeholder="اسم من استلم المبلغ" />

      {error && <p style={{ color: 'var(--bad-ink)', fontSize: 'var(--t-xs)', marginTop: 8 }}>{error}</p>}

      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={submit} disabled={saving}>{saving ? 'جاري الحفظ على الخادم…' : 'تسجيل التحصيل'}</Button>
      </div>
    </Modal>
  );
}
