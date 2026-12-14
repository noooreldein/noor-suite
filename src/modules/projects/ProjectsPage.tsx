/** Projects — Kanban task board (Trello-style, 4 stages). */
import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { fmtDate } from '../../lib/dates';
import { TaskModal } from './TaskModal';
import { Task } from '../../types/entities';

export const STAGES: { key: Task['stage']; label: string }[] = [
  { key: 'todo', label: 'قائمة الانتظار' },
  { key: 'doing', label: 'جاري التنفيذ' },
  { key: 'review', label: 'مراجعة' },
  { key: 'done', label: 'منجز' },
];

export function ProjectsPage() {
  const { data, update, remove, toast } = useStore();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const move = (id: string, dir: 1 | -1) => {
    const t = data.tasks.find(x => x.id === id)!;
    const idx = STAGES.findIndex(s => s.key === t.stage);
    const next = STAGES[Math.min(STAGES.length - 1, Math.max(0, idx + dir))];
    update('tasks', id, { stage: next.key });
  };

  return (
    <>
      <div className="toolbar">
        <span className="badge b-gray">{data.tasks.filter(t => t.stage !== 'done').length} مهمة نشطة</span>
        <div className="grow" />
        <Button onClick={() => setEditing('new')}>+ مهمة جديدة</Button>
      </div>
      {/* four stages at 390px gave each card 85px: titles stacked four lines deep, the date
          lost its day behind the edge and the four actions became a vertical stack. The same
          sideways strip the CRM board uses gives a column room to be read. */}
      <div className="board-hint">اسحب اللوحة جانبيًا لرؤية بقية المراحل ←</div>
      <div className="kanban k-4">
        {STAGES.map(s => {
          const items = data.tasks.filter(t => t.stage === s.key);
          return (
            <div className="card" key={s.key} style={{ background: 'var(--bg)', padding: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <b style={{ fontSize: 'var(--t-xs)' }}>{s.label}</b>
                {/* a column's count is neither good news nor a problem: it stays in ink.
                    The stage name is the label; colour here only decorated a number. */}
                <Badge tone="gray">{items.length}</Badge>
              </div>
              {items.map(t => (
                <div key={t.id} className="card" style={{ padding: 12, marginBottom: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--t-xs)' }}>{t.title}</div>
                  <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', margin: '2px 0' }}>{t.assignee}</div>
                  <div className="row" style={{ justifyContent: 'space-between', margin: '6px 0' }}>
                    <Badge tone={t.priority === 'high' ? 'red' : t.priority === 'medium' ? 'amber' : 'gray'}>
                      {t.priority === 'high' ? 'عالية' : t.priority === 'medium' ? 'متوسطة' : 'منخفضة'}
                    </Badge>
                    <span className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{fmtDate(t.due)}</span>
                  </div>
                  <div className="row" style={{ gap: 4 }}>
                    {/* A stage arrow that is live at the end of the board does nothing when
                        pressed, which is the definition of a dead end. It says why instead:
                        disabled at the edge, named for a screen reader, which read «‹». */}
                    <Button size="sm" variant="outline" disabled={STAGES.findIndex(x => x.key === t.stage) === 0}
                      className="stage-arrow" title="انقل للمرحلة السابقة" aria-label="انقل للمرحلة السابقة" onClick={() => move(t.id, -1)}>›</Button>
                    <Button size="sm" variant="outline" disabled={STAGES.findIndex(x => x.key === t.stage) === STAGES.length - 1}
                      className="stage-arrow" title="انقل للمرحلة التالية" aria-label="انقل للمرحلة التالية" onClick={() => move(t.id, 1)}>‹</Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(t.id)}>تعديل</Button>
                    <Button size="sm" variant="danger-quiet" onClick={() => setConfirmId(t.id)}>حذف</Button>
                  </div>
                </div>
              ))}
              {!items.length && <div className="empty" style={{ padding: 14 }}>—</div>}
            </div>
          );
        })}
      </div>
      {editing && <TaskModal id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {confirmId && (
        <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setConfirmId(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <h3>حذف المهمة</h3>
            <p style={{ color: 'var(--soft)' }}>هل أنت متأكد؟</p>
            <div className="modal-actions">
              <Button variant="outline" onClick={() => setConfirmId(null)}>إلغاء</Button>
              <Button variant="danger" onClick={() => { remove('tasks', confirmId); setConfirmId(null); toast('تم الحذف'); }}>حذف</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
