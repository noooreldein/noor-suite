/**
 * The service catalogue: what this company sells, at what unit and price.
 *
 * The analysis engine recommends from these rows by `key`, and a quotation is
 * built from them, so this screen is the one place a company's sellable list is
 * edited. Owner and manager only — the same roles that may write the row in the
 * database (002_rls.sql) and the same roles that may send a quotation.
 */
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { useOrg } from '../../org/Org';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import {
  BILLING_AR,
  UNIT_SUGGESTIONS,
  quotableServices,
  serviceLabel,
  servicePrice,
  suggestKey,
  validateService,
  type ServiceRow,
} from './catalogue';

const CATEGORY_AR: Record<string, string> = {
  branding: 'هوية', digital: 'رقمي', marketing: 'تسويق', technical: 'تقني', support: 'دعم',
};

const emptyForm = {
  key: '', name_ar: '', name_en: '', description_ar: '',
  category: 'digital', billing: 'one_time', unit: 'مشروع', price: '', active: true,
};

export function ServicesPage() {
  const { data, add, update, remove, toast } = useStore();
  const { org } = useOrg();
  const rows: ServiceRow[] = (data as any).services ?? [];
  const sellable = useMemo(() => quotableServices(rows), [rows]);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceRow | null>(null);
  const [form, setForm] = useState({ ...emptyForm });

  const startNew = () => { setEditing(null); setForm({ ...emptyForm }); setOpen(true); };
  const startEdit = (row: ServiceRow) => {
    setEditing(row);
    setForm({
      key: row.key, name_ar: row.name_ar, name_en: row.name_en ?? '', description_ar: row.description_ar ?? '',
      category: row.category ?? 'digital', billing: (row.billing as string) ?? 'one_time',
      unit: row.unit ?? 'مشروع', price: row.price == null ? '' : String(row.price), active: row.active !== false,
    });
    setOpen(true);
  };

  const save = () => {
    const check = validateService(form as any);
    if (!check.ok) { toast(check.error!, 'err'); return; }
    const taken = rows.filter((r) => r.id !== editing?.id).map((r) => r.key);
    if (!editing && taken.includes(form.key.trim())) { toast('هذا المفتاح مستخدم بالفعل', 'err'); return; }
    const payload = {
      key: form.key.trim(),
      name_ar: form.name_ar.trim(),
      name_en: form.name_en.trim() || form.name_ar.trim(),
      description_ar: form.description_ar.trim(),
      category: form.category,
      billing: form.billing,
      unit: form.unit,
      price: form.price === '' ? null : Number(form.price),
      currency: data.settings?.currency || 'ج.م',
      active: form.active,
      order: editing?.order ?? rows.length,
    };
    if (editing) update('services' as any, editing.id, payload);
    else add('services' as any, payload);
    setOpen(false);
    toast(editing ? 'تم تحديث الخدمة' : 'تمت إضافة الخدمة');
  };

  const toggle = (row: ServiceRow) => {
    update('services' as any, row.id, { active: row.active === false });
    toast(row.active === false ? 'الخدمة عادت للكتالوج' : 'الخدمة أوقفت — لن تُقترح بعد الآن');
  };

  return (
    <>
      <div className="toolbar">
        <span className="badge b-gray">{sellable.length} خدمة قابلة للبيع</span>
        <span className="badge b-gray">{rows.length - sellable.length} موقوفة</span>
        <div className="grow" />
        <Button onClick={startNew} disabled={!org && rows.length === 0 ? false : false}>+ خدمة جديدة</Button>
      </div>

      <div className="card" style={{ padding: 12, marginBottom: 12, fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
        المفتاح هو ما يشير إليه مخطط الأعمال حين يقترح خدمة، ولذلك لا يتغير بعد إنشاء الخدمة عمليًا:
        تغييره يفصل التوصيات القديمة عن الخدمة. الخدمة الموقوفة تبقى في الكتالوج ولا تُقترح ولا تُسعَّر.
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>الخدمة</th><th>المفتاح</th><th>التصنيف</th><th>الفوترة</th><th>الوحدة</th><th>السعر</th><th>الحالة</th><th></th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <b>{serviceLabel(row)}</b>
                  {row.description_ar ? <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{String(row.description_ar).slice(0, 70)}</div> : null}
                </td>
                <td className="mono" style={{ direction: 'ltr', textAlign: 'left' }}>{row.key}</td>
                <td>{CATEGORY_AR[row.category ?? ''] ?? row.category ?? '—'}</td>
                <td>{BILLING_AR[row.billing ?? ''] ?? row.billing ?? '—'}</td>
                <td>{row.unit || '—'}</td>
                <td className="mono">{servicePrice(row).toLocaleString('en-US')} {row.currency || data.settings?.currency}</td>
                <td>
                  <Badge tone={row.active === false ? 'gray' : 'green'}>{row.active === false ? 'موقوفة' : 'متاحة'}</Badge>
                </td>
                <td>
                  <Button size="sm" variant="outline" onClick={() => startEdit(row)}>تعديل</Button>{' '}
                  <Button size="sm" variant="outline" onClick={() => toggle(row)}>{row.active === false ? 'إتاحة' : 'إيقاف'}</Button>{' '}
                  <Button size="sm" variant="danger" onClick={() => { remove('services' as any, row.id); toast('تم حذف الخدمة'); }}>✕</Button>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr><td colSpan={8} className="empty">
                لا خدمات بعد — أضف أول خدمة، وبعدها يستطيع مخطط الأعمال أن يقترحها ويُبنى منها عرض سعر.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (
      <Modal onClose={() => setOpen(false)} title={editing ? 'تعديل خدمة' : 'خدمة جديدة'}>
        <div style={{ display: 'grid', gap: 8 }}>
          <label style={{ fontSize: 'var(--t-xs)' }}>الاسم العربي
            <input className="input" style={{ width: '100%' }} value={form.name_ar}
              onChange={(e) => setForm({ ...form, name_ar: e.target.value, key: editing ? form.key : (form.key || suggestKey(e.target.value, rows.map((r) => r.key))) })} />
          </label>
          <label style={{ fontSize: 'var(--t-xs)' }}>الاسم الإنجليزي
            <input className="input" style={{ width: '100%' }} value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} />
          </label>
          <label style={{ fontSize: 'var(--t-xs)' }}>المفتاح (يستخدمه مخطط الأعمال)
            <input className="input mono" dir="ltr" style={{ width: '100%' }} value={form.key}
              onChange={(e) => setForm({ ...form, key: e.target.value })} disabled={!!editing} />
          </label>
          <label style={{ fontSize: 'var(--t-xs)' }}>الوصف
            <textarea className="input" style={{ width: '100%', minHeight: 64 }} value={form.description_ar}
              onChange={(e) => setForm({ ...form, description_ar: e.target.value })} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ fontSize: 'var(--t-xs)' }}>الفوترة
              <select className="input" style={{ width: '100%' }} value={form.billing} onChange={(e) => setForm({ ...form, billing: e.target.value })}>
                <option value="one_time">مرة واحدة</option>
                <option value="monthly">شهري</option>
              </select>
            </label>
            <label style={{ fontSize: 'var(--t-xs)' }}>الوحدة
              <input className="input" list="unit-options" style={{ width: '100%' }} value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })} />
              <datalist id="unit-options">
                {UNIT_SUGGESTIONS.map((u) => <option key={u} value={u} />)}
              </datalist>
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ fontSize: 'var(--t-xs)' }}>السعر
              <input className="input mono" type="number" min={0} style={{ width: '100%' }} value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })} />
            </label>
            <label style={{ fontSize: 'var(--t-xs)' }}>التصنيف
              <select className="input" style={{ width: '100%' }} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {Object.entries(CATEGORY_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
          </div>
          <label style={{ fontSize: 'var(--t-xs)', display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
            متاحة للاقتراح والتسعير
          </label>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Button onClick={save}>{editing ? 'حفظ التعديل' : 'إضافة الخدمة'}</Button>
            <Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button>
          </div>
        </div>
      </Modal>
      )}
    </>
  );
}
