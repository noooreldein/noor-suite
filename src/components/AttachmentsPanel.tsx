/** Attachments for one record. The bytes go to the storage service through the
 *  one door (/files), which checks the session, the company and the size cap;
 *  the row is in ns_files and is scoped to the company like everything else. */
import { useRef, useState } from 'react';
import { useStore } from '../store/AppStore';
import { useOrg } from '../org/Org';
import { Button } from './ui/Button';
import * as backend from '../lib/backend';

const MAX = 10 * 1024 * 1024;

/** Bytes below a kilobyte are shown as bytes: rounding 69 bytes to "0 KB" makes
 *  a real file look empty. */
const sizeLabel = (n: number) =>
  n < 1024 ? `${n} بايت` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} كيلوبايت` : `${(n / 1048576).toFixed(1)} ميجابايت`;

export function AttachmentsPanel({ refId }: { refId: string }) {
  const { data, append, remove, toast } = useStore();
  const { org } = useOrg();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const files: any[] = ((data as any).files ?? []).filter((f: any) => (f.ref ?? null) === refId);

  const pick = async (file: File) => {
    if (file.size > MAX) { toast('الحد الأقصى للملف 10 ميجابايت', 'err'); return; }
    if (!org?.id) { toast('لا توجد شركة مفتوحة', 'err'); return; }
    setBusy(true);
    const row = await backend.uploadFile(file, org.id, refId);
    setBusy(false);
    if (!row) { toast('تعذر رفع الملف', 'err'); return; }
    append('files' as any, { id: row.id, filename: row.filename, size: row.size, mime: row.mime, ref: refId, created_at: new Date().toISOString() });
    toast('تم رفع الملف');
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <b style={{ fontSize: 'var(--t-xs)' }}>المرفقات ({files.length})</b>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'جارٍ الرفع…' : '+ ملف'}
        </Button>
        <input ref={input} type="file" style={{ display: 'none' }}
          onChange={e => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ''; }} />
      </div>
      {files.map(f => (
        <div className="row" key={f.id} style={{ justifyContent: 'space-between', borderTop: '1px solid var(--line)', padding: '6px 0' }}>
          <span style={{ fontSize: 'var(--t-xs)' }}>{f.filename}</span>
          <span className="mono" style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{sizeLabel(Number(f.size || 0))}</span>
          <a href={`/files/${f.id}`} target="_blank" rel="noreferrer" style={{ fontSize: 'var(--t-xs)' }}>فتح</a>
          <Button size="sm" variant="danger-quiet" onClick={() => remove('files' as any, f.id)}>حذف</Button>
        </div>
      ))}
      {!files.length && <div className="empty" style={{ fontSize: 'var(--t-xs)' }}>لا مرفقات</div>}
    </div>
  );
}
