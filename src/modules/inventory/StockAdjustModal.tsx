import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { adjustLines } from '../../lib/accounting';
import { today } from '../../lib/dates';
import { stockAfter, bstock, branchName } from '../../lib/branches';

export function StockAdjustModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, update, toast, add, branch, runOperation, cashBlocked } = useStore();
  const p = data.products.find(x => x.id === id)!;
  const [qty, setQty] = useState(10);

  const apply = () => {
    const jl = adjustLines(qty * (p.cost ?? 0));
    if (jl.length && cashBlocked(jl)) return;
    const done = runOperation(() => {
      update('products', id, stockAfter(p, branch, qty));
    add('stockMoves', { type: 'adjust', productId: id, name: p.name, delta: qty, ref: id, branch });
    if (jl.length) add('journals', { date: today(), note: `تسوية مخزون — ${p.name}`, ref: id, source: 'adjust', lines: jl });
    // the low-stock notice belongs to the same operation: if the server refuses
    // the adjustment, no notice goes out claiming the shelf is low
    if (p.stock + qty <= p.minStock) {
      add('notifications', { title: 'مخزون منخفض', body: `${p.name} وصل لحد إعادة الطلب`, read: false });
    }
    });
    onClose();
    // say it worked only after the server says it worked
    done.then(r => { if (r.status === 'applied') toast(`تمت إضافة ${qty} للمخزون`); });
  };

  return (
    <Modal title={`إضافة مخزون — ${p.name}`} onClose={onClose} width={420}>
      <p style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>المتوفر بفرع ({branchName(data.branches, branch)}): <b>{bstock(p, branch)}</b> — الحد: <b>{p.minStock}</b></p>
      <label className="field">الكمية المضافة</label>
      <input type="number" min={1} value={qty} onChange={e => setQty(Number(e.target.value) || 0)} />
      <div className="modal-actions">
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
        <Button onClick={apply}>إضافة</Button>
      </div>
    </Modal>
  );
}
