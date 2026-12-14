import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { normaliseTaxId, taxIdError, taxIdFieldValue } from '../../lib/taxId';

export function PartnerFormModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const [taxFocused, setTaxFocused] = useState(false);
  const { data, add, update, toast } = useStore();
  const p = id ? data.partners.find(x => x.id === id) : undefined;
  const [form, setForm] = useState({
    name: p?.name ?? '', type: p?.type ?? 'customer', phone: p?.phone ?? '', paymentTerms: p?.paymentTerms ?? 14,
    email: p?.email ?? '', address: p?.address ?? '', notes: p?.notes ?? '', taxId: (p as any)?.taxId ?? '',
  });
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));

  const submit = () => {
    if (!form.name.trim()) return toast('الاسم مطلوب', 'err');
    const rawTax = String((form as any).taxId ?? '').trim();
    const taxError = taxIdError(rawTax);
    if (taxError) return toast(taxError, 'err');
    const clean = { ...form, taxId: normaliseTaxId(rawTax) ?? undefined } as any;
    id ? update('partners', id, clean) : add('partners', clean);
    toast('تم الحفظ');
    onClose();
  };

  return (
    <Modal title={id ? 'تعديل جهة' : 'جهة جديدة'} onClose={onClose}>
      <div className="form-grid">
        <div><label className="field">الاسم</label><input value={form.name} onChange={e => set('name', e.target.value)} /></div>
        <div>
          <label className="field">النوع</label>
          <select value={form.type} onChange={e => set('type', e.target.value)}>
            <option value="customer">عميل</option>
            <option value="supplier">مورد</option>
          </select>
        </div>
        <div><label className="field">الهاتف</label><input value={form.phone} onChange={e => set('phone', e.target.value)} /></div>
        <div><label className="field">البريد الإلكتروني</label><input value={form.email} onChange={e => set('email', e.target.value)} /></div>
        <div><label className="field">العنوان</label><input value={form.address} onChange={e => set('address', e.target.value)} /></div>
        {/* companies have one, individuals usually do not — asked here, where the party is
            created, rather than left for the invoice to discover */}
        <div><label className="field">الرقم الضريبي (اختياري)</label><input value={taxIdFieldValue((form as any).taxId ?? '', taxFocused)} placeholder="123-456-789" onFocus={() => setTaxFocused(true)} onChange={e => set('taxId', e.target.value)} onBlur={e => { setTaxFocused(false); const n = normaliseTaxId(e.target.value); if (n) set('taxId', n); }} />
          {taxIdError((form as any).taxId ?? '') && <div style={{ color: 'var(--bad-ink)', fontSize: 'var(--t-xs)' }}>{taxIdError((form as any).taxId ?? '')}</div>}</div>
        <div><label className="field">مدة السداد (أيام)</label><input type="number" min={0} value={form.paymentTerms} onChange={e => set('paymentTerms', Number(e.target.value) || 0)} /></div>
        <div><label className="field">ملاحظات</label><input value={form.notes} onChange={e => set('notes', e.target.value)} /></div>
      </div>
      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={submit}>حفظ</Button>
      </div>
    </Modal>
  );
}
