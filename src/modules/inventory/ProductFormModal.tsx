import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';

export function ProductFormModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, add, update, toast, branch } = useStore();
  const p = id ? data.products.find(x => x.id === id) : undefined;
  const [form, setForm] = useState({
    name: p?.name ?? '', sku: p?.sku ?? '', category: p?.category ?? '',
    price: p?.price ?? 0, cost: p?.cost ?? 0, stock: p?.stock ?? 0, minStock: p?.minStock ?? 5, unit: p?.unit ?? 'قطعة',
    barcode: p?.barcode ?? '',
    packName: p?.packUnit?.name ?? '', packFactor: p?.packUnit?.factor ?? 0,
    packPrice: p?.packUnit?.price ?? 0, packBarcode: p?.packUnit?.barcode ?? '',
  });
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));

  const submit = () => {
    if (!form.name.trim()) return toast('اسم المنتج مطلوب', 'err');
    const { packName, packFactor, packPrice, packBarcode, ...rest } = form;
    // a pack only exists when it has a name and holds more than one base unit
    const packUnit = packName.trim() && Number(packFactor) > 1
      ? { name: packName.trim(), factor: Number(packFactor), price: Number(packPrice) || 0, barcode: packBarcode.trim() }
      : undefined;
    const payload: any = { ...rest, packUnit };
    if (!packUnit) delete payload.packUnit;
    // the branch the person is working in, so a plain stock figure lands in
    // the right branch's stock row (the function writes both in one transaction)
    id ? update('products', id, { ...payload, __branch: branch }) : add('products', { ...payload, __branch: branch });
    toast('تم حفظ المنتج ✓');
    onClose();
  };

  return (
    <Modal title={id ? 'تعديل منتج' : 'منتج جديد'} onClose={onClose}>
      <div className="form-grid">
        <div>
          <label className="field">الاسم</label>
          <input value={form.name} onChange={e => set('name', e.target.value)} />
        </div>
        <div>
          <label className="field">الكود SKU</label>
          <input value={form.sku} onChange={e => set('sku', e.target.value)} />
        </div>
        <div>
          <label className="field">التصنيف</label>
          <input value={form.category} onChange={e => set('category', e.target.value)} />
        </div>
        <div>
          <label className="field">الوحدة</label>
          <input value={form.unit} onChange={e => set('unit', e.target.value)} />
        </div>
        <div>
          <label className="field">سعر البيع</label>
          <input type="number" value={form.price} onChange={e => set('price', Number(e.target.value) || 0)} />
        </div>
        <div>
          <label className="field">سعر التكلفة</label>
          <input type="number" value={form.cost} onChange={e => set('cost', Number(e.target.value) || 0)} />
        </div>
        <div>
          <label className="field">المخزون</label>
          <input type="number" value={form.stock} onChange={e => set('stock', Number(e.target.value) || 0)} />
        </div>
        <div>
          <label className="field">حد إعادة الطلب</label>
          <input type="number" value={form.minStock} onChange={e => set('minStock', Number(e.target.value) || 0)} />
        </div>
        <div>
          <label className="field">باركود الوحدة الأساسية</label>
          <input value={form.barcode} onChange={e => set('barcode', e.target.value)} placeholder="اختياري" />
        </div>
      </div>

      <div className="card-head" style={{ marginTop: 14 }}><h3 style={{ fontSize: 'var(--t-xs)' }}>وحدة أكبر (كرتونة / كيلو)</h3></div>
      <div className="form-grid">
        <div>
          <label className="field">اسم الوحدة الكبيرة</label>
          <input value={form.packName} onChange={e => set('packName', e.target.value)} placeholder="كرتونة" />
        </div>
        <div>
          <label className="field">عدد الوحدات الأساسية في الوحدة الكبيرة</label>
          <input type="number" min={0} value={form.packFactor || ''} onChange={e => set('packFactor', Number(e.target.value) || 0)} placeholder="12" />
        </div>
        <div>
          <label className="field">سعر الوحدة الكبيرة</label>
          <input type="number" value={form.packPrice || ''} onChange={e => set('packPrice', Number(e.target.value) || 0)} placeholder="اتركه فاضي = سعر الوحدة × العدد" />
        </div>
        <div>
          <label className="field">باركود الوحدة الكبيرة</label>
          <input value={form.packBarcode} onChange={e => set('packBarcode', e.target.value)} placeholder="اختياري" />
        </div>
      </div>
      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={submit}>حفظ</Button>
      </div>
    </Modal>
  );
}
