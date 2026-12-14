/** Inventory module — products list with stock intelligence. */
import { deltaTone } from '../../lib/tone';
import { useMemo, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { SearchBox } from '../../components/ui/SearchBox';
import { FilterSheet } from '../../components/ui/FilterSheet';
import { Table } from '../../components/ui/Table';
import { StatCard } from '../../components/ui/StatCard';
import { money, num, dateTime, CURRENCY} from '../../lib/format';
import { download, toCSV } from '../../lib/csv';
import { ProductFormModal } from './ProductFormModal';
import { StockAdjustModal } from './StockAdjustModal';
import { today } from '../../lib/dates';
import { bstock, totalStock, branchName } from '../../lib/branches';
import { stockFromMoves, stockValueFromMoves, lowStockFromMoves, branchStockFromMoves } from '../../lib/stock';
import { BranchesModal } from './BranchesModal';
import { TransferModal } from './TransferModal';
import { useOrg } from '../../org/Org';
import { canDo, MANAGER_UP } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import { Modal } from '../../components/ui/Modal';

const MOVE_LABELS: Record<string, string> = { sale: 'بيع', return: 'مرتجع', purchase: 'شراء', adjust: 'تسوية', receive: 'استلام' , transfer: 'تحويل فرع'};

export function InventoryPage() {
  const { data, remove, toast, update, branch } = useStore();
  const { org } = useOrg();
  const canDelete = canDo((org?.role ?? null) as Role | null, MANAGER_UP);
  const [q, setQ] = useState('');
  const [lowOnly, setLowOnly] = useState(() => {
    const want = sessionStorage.getItem('ns_inv_low') === '1';
    sessionStorage.removeItem('ns_inv_low');
    return want;
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [showMoves, setShowMoves] = useState(false);
  const [showBranches, setShowBranches] = useState(false);
  const [transfer, setTransfer] = useState(false);

  const rows = useMemo(() => data.products.filter(p =>
    (p.name.includes(q) || p.sku.toLowerCase().includes(q.toLowerCase()) || p.category.includes(q)) &&
    // the reorder filter reads the shelf the movements describe, not the patched field
    (!lowOnly || stockFromMoves(p, data.stockMoves).qty <= p.minStock)
  ), [data.products, data.stockMoves, q, lowOnly]);

  // the value of what is on the shelf, from the movements, so a sale that wrote its movement and
  // failed to patch the product still leaves this figure right
  const stockValue = stockValueFromMoves(data.products, data.stockMoves);
  const moves = useMemo(() => [...data.stockMoves].sort((a: any, b: any) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 300), [data.stockMoves]);
  const low = lowStockFromMoves(data.products, data.stockMoves);

  return (
    <>
      <div className="kpis">
        <StatCard label="المنتجات" value={data.products.length} />
        <StatCard label="قيمة المخزون" value={money(stockValue, null)} sub="بسعر التكلفة" tone="primary" unit={CURRENCY} />
        <StatCard label="تحت حد الطلب" value={low.length} tone={low.length ? 'amber' : 'green'} />
      </div>

      <div className="toolbar">
        <FilterSheet count={(q ? 1 : 0) + (lowOnly ? 1 : 0)}>
          <SearchBox value={q} onChange={setQ} placeholder="بحث بالاسم / الكود / التصنيف..." />
          <button className={`chip ${lowOnly ? 'on' : ''}`} onClick={() => setLowOnly(v => !v)}>تحت حد الطلب</button>
          <Button variant="outline" onClick={() => download(`inventory-${today()}.csv`, toCSV(data.products))}>تصدير CSV</Button>
          <Button variant="outline" onClick={() => setShowMoves(true)}>سجل حركة المخزون</Button>
          <Button variant="outline" onClick={() => setShowBranches(true)}>الفروع</Button>
          <Button variant="outline" onClick={() => setTransfer(true)}>⇄ تحويل بين الفروع</Button>
        </FilterSheet>
        <Button onClick={() => setEditing('new')}>+ منتج جديد</Button>
      </div>

      <div className="card">
        <Table widths={['', '110px', '120px', '100px', '100px', '110px', '90px', '180px']} cols={['المنتج', 'الكود', 'التصنيف', 'السعر', 'التكلفة', 'المخزون', 'حد الطلب', '']} rows={rows}
          render={p => [
            <b key="n">{p.name}</b>,
            <span key="s" className="mono">{p.sku}</span>,
            <Badge key="c" tone="primary">{p.category}</Badge>,
            <span key="p" className="mono">{money(p.price, CURRENCY)}</span>,
            <span key="ct" className="mono" style={{ color: 'var(--soft)' }}>{money(p.cost, CURRENCY)}</span>,
            (() => {
              // the row's shelf figure and its total come from the movements, so a movement
              // recorded without the product patch still shows here
              const bs = data.stockMoves.some((m: any) => m.productId === p.id)
                ? branchStockFromMoves(p, data.stockMoves, branch) : bstock(p, branch);
              const tot = stockFromMoves(p, data.stockMoves).qty;
              return (<span key="st" className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                {bs === 0 ? <Badge tone="red">نفد</Badge> : bs <= p.minStock ? <Badge tone="amber">{bs}</Badge> : <Badge tone="gray">{bs} {p.unit}</Badge>}
                {data.branches.length > 1 && tot !== bs && <span style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>إجمالي {tot}</span>}
              </span>); })(),
            <span key="m">{p.minStock}</span>,
            <div key="a" className="row">
              <Button size="sm" variant="outline" onClick={() => setAdjusting(p.id)}>إضافة مخزون</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(p.id)}>تعديل</Button>
              {canDelete && <Button size="sm" variant="danger-quiet" onClick={() => setConfirmId(p.id)}>حذف</Button>}
            </div>,
          ]} />
      </div>

      {showMoves && (
        <Modal title={`سجل حركة المخزون (${data.stockMoves.length})`} onClose={() => setShowMoves(false)} width={720}>
          <div style={{ maxHeight: 460, overflow: 'auto' }}>
            <Table cols={['التاريخ', 'النوع', 'الصنف', 'الكمية', 'مرجع']} rows={moves}
              render={(m: any) => [
                <span key="d" className="mono" style={{ fontSize: 'var(--t-xs)' }}>{dateTime(m.createdAt)}</span>,
                <Badge key="t" tone={m.type === 'sale' ? 'red' : m.type === 'return' ? 'amber' : m.type === 'transfer' ? 'primary' : 'green'}>{MOVE_LABELS[m.type] ?? m.type}</Badge>,
                <b key="n">{m.name}</b>,
                <b key="q" style={{ color: deltaTone(m.delta) }}>{m.delta > 0 ? '+' : ''}{m.delta}</b>,
                <span key="r" className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{m.ref ? m.ref.slice(0, 8) : '—'}</span>,
              ]} />
          </div>
        </Modal>
      )}
      {editing && <ProductFormModal id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {adjusting && <StockAdjustModal id={adjusting} onClose={() => setAdjusting(null)} />}
      {showBranches && <BranchesModal onClose={() => setShowBranches(false)} />}
      {transfer && <TransferModal onClose={() => setTransfer(false)} />}
      {confirmId && (
        <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setConfirmId(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <h3>تأكيد الحذف</h3>
            <p style={{ color: 'var(--soft)' }}>سيتم حذف المنتج نهائياً.</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setConfirmId(null)}>إلغاء</Button>
              <Button variant="danger" onClick={() => { remove('products', confirmId); setConfirmId(null); toast('تم حذف المنتج'); }}>حذف</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
