/** Client projects — the ported ns_projects table: a company's project with its
 *  brief, its stage and its progress. Distinct from the task board (المهام),
 *  which is the Suite's own work items. */
import { useState } from 'react';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { fmtDate } from '../../lib/dates';

// the ported table separates two things the old screen mixed: `stage` is how
// mature the business is, `status` is where the project is in the workflow
const STAGE_AR: Record<string, string> = {
  idea: 'فكرة', research: 'بحث', prototype: 'نموذج أولي', operating: 'قائم بالفعل',
};
const STATUS_AR: Record<string, string> = {
  draft: 'مسودة', submitted: 'مُقدَّم', analyzing: 'تحت التحليل', needs_input: 'يحتاج بيانات',
  completed: 'مكتمل', archived: 'مؤرشف',
};

export function ClientProjectsPage() {
  const { data, add, update, remove, toast } = useStore();
  const projects: any[] = (data as any).projects ?? [];
  const [open, setOpen] = useState(false);
  const [attachTo, setAttachTo] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', idea: '', industry: '', budget: '', stage: 'idea' });

  const save = () => {
    if (!form.name.trim()) { toast('اسم المشروع مطلوب', 'err'); return; }
    add('projects' as any, {
      name: form.name.trim(), idea: form.idea.trim(), industry: form.industry.trim(),
      budget: form.budget ? Number(form.budget) : null, currency: data.settings.currency,
      stage: form.stage, status: 'draft', progress: 0,
    });
    setOpen(false); setForm({ name: '', idea: '', industry: '', budget: '', stage: 'idea' });
    toast('تم حفظ المشروع');
  };

  return (
    <>
      <div className="toolbar">
        <span className="badge b-gray">{projects.length} مشروع</span>
        <div className="grow" />
        <Button onClick={() => setOpen(true)}>+ مشروع جديد</Button>
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>المشروع</th><th>القطاع</th><th>النضج</th><th>الحالة</th><th>التقدم</th><th>الميزانية</th><th>التاريخ</th><th></th></tr>
          </thead>
          <tbody>
            {projects.map(p => (
              <tr key={p.id}>
                <td><b>{p.name}</b>{p.idea ? <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{String(p.idea).slice(0, 60)}</div> : null}</td>
                <td>{p.industry || '—'}</td>
                <td>{STAGE_AR[p.stage] ?? p.stage ?? '—'}</td>
                <td><Badge tone={p.status === 'completed' ? 'green' : p.status === 'draft' ? 'gray' : 'blue'}>{STATUS_AR[p.status] ?? p.status}</Badge></td>
                <td className="mono">{Number(p.progress || 0)}%</td>
                <td className="mono">{p.budget ? Number(p.budget).toLocaleString('en-US') : '—'}</td>
                <td className="mono">{fmtDate((p.created_date || '').slice(0, 10))}</td>
                <td>
                  {p.status === 'draft' && <Button size="sm" variant="outline" onClick={() => update('projects' as any, p.id, { status: 'submitted', submitted_date: new Date().toISOString() })}>تقديم</Button>}
                  <Button size="sm" variant="outline" onClick={() => setAttachTo(p.id)}></Button>
                  <Button size="sm" variant="danger-quiet" onClick={() => remove('projects' as any, p.id)}>حذف</Button>
                </td>
              </tr>
            ))}
            {!projects.length && <tr><td colSpan={8} className="empty">لا مشاريع بعد</td></tr>}
          </tbody>
        </table>
      </div>

      {attachTo && (
        <Modal title="مرفقات المشروع" onClose={() => setAttachTo(null)}>
          <AttachmentsPanel refId={attachTo} />
        </Modal>
      )}

      {open && (
        <Modal title="مشروع جديد" onClose={() => setOpen(false)}>
          <label>اسم المشروع</label>
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
          <label>الفكرة</label>
          <input value={form.idea} onChange={e => setForm(f => ({ ...f, idea: e.target.value }))} />
          <label>القطاع</label>
          <input value={form.industry} onChange={e => setForm(f => ({ ...f, industry: e.target.value }))} />
          <label>النضج</label>
          <select value={form.stage} onChange={e => setForm(f => ({ ...f, stage: e.target.value }))}>
            <option value="idea">فكرة</option>
            <option value="research">بحث</option>
            <option value="prototype">نموذج أولي</option>
            <option value="operating">قائم بالفعل</option>
          </select>
          <label>الميزانية</label>
          <input type="number" value={form.budget} onChange={e => setForm(f => ({ ...f, budget: e.target.value }))} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12, gap: 8 }}>
            <Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button>
            <Button onClick={save}>حفظ</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
