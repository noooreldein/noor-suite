/**
 * The public viewer for a share link. No login: the token in the URL is the
 * whole credential. The viewer gives their name before the document is shown,
 * and the approval is recorded against the revision they were given.
 */
const URL_ = (import.meta as any).env?.VITE_SUPABASE_URL || '';
const ANON = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || '';

import { printFontFacesCSS } from './lib/printFonts';

const root = document.getElementById('app')!;
const token = new URLSearchParams(location.search).get('t') || '';

const css = document.createElement('style');
css.textContent = printFontFacesCSS() + `
  *{box-sizing:border-box} body{margin:0;background:#f4f6fb;font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif;color:#1c2333}
  .wrap{max-width:820px;margin:32px auto;padding:0 16px}
  .card{background:#fff;border:1px solid #e3e8f2;border-radius:14px;padding:22px 24px;box-shadow:0 8px 24px rgba(20,30,60,.06)}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#68718a;font-size:13px;margin-bottom:18px}
  .row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed #eef1f7;font-size:14px}
  .row:last-child{border-bottom:0} .k{color:#68718a}
  table{width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px}
  th,td{padding:8px 6px;border-bottom:1px solid #eef1f7;text-align:right}
  th{color:#68718a;font-weight:600}
  .tot{display:flex;justify-content:space-between;font-size:15px;font-weight:700;padding:8px 0}
  label{display:block;font-size:13px;color:#68718a;margin-bottom:6px}
  input{width:100%;padding:11px 12px;border:1px solid #d7deec;border-radius:9px;font-size:14px;font-family:inherit}
  button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:9px;background:#4f46e5;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
  button:disabled{opacity:.6;cursor:default}
  .ok{background:#eef7f0;border:1px solid #cfe8d6;color:#1c6b3a;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:14px}
  .bad{background:#fdf0f0;border:1px solid #f2d0d0;color:#a32020;border-radius:10px;padding:16px;font-size:14px}
  .muted{color:#8a93a8;font-size:12px;margin-top:14px;text-align:center}
`;
document.head.appendChild(css);

const wrap = document.createElement('div');
wrap.className = 'wrap';
root.appendChild(wrap);

const card = (html: string) => { const c = document.createElement('div'); c.className = 'card'; c.innerHTML = html; wrap.appendChild(c); return c; };
const el = (tag: string, cls: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

async function rpc(fn: string, body: any) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ANON ? { apikey: ANON } : {}) },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${fn}: ${r.status}`);
  return r.json();
}

function refusal(msg: string) {
  wrap.innerHTML = '';
  const c = card('');
  c.appendChild(el('div', 'bad', msg));
  const m = el('div', 'muted', 'لو محتاج نسخة، اطلب من الشركة ترسل لك رابطًا جديدًا.');
  wrap.appendChild(m);
}

// the shared page is a document: its currency is named once in the header, so the figures
// carry none (the second argument is the shared formatter's unit, kept for the call shape)
function money(n: any, _unit?: string | null) {
  const v = Number(n || 0);
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function renderDoc(d: any, approval: any) {
  wrap.innerHTML = '';
  const c = card('');
  const company = d?.company?.name || d?.company || '';
  c.appendChild(el('h1', '', company || 'مستند'));
  const typeAr: Record<string, string> = { invoice: 'فاتورة', quotation: 'عرض سعر', statement: 'كشف حساب', project: 'مشروع' };
  c.appendChild(el('div', 'sub', (typeAr[d?.doc_type] || 'مستند') + (d?.reference ? ' رقم ' + d.reference : '') + (d?.revision ? ' — نسخة ' + d.revision : '')));

  if (approval?.name) {
    const when = approval.at ? new Date(approval.at).toLocaleString('ar-EG') : '';
    const ok = el('div', 'ok', `اطّلع على هذه النسخة ${approval.name}${when ? ' في ' + when : ''}.`);
    c.appendChild(ok);
  }

  const rows: [string, string][] = [];
  if (d?.customer) rows.push(['العميل', typeof d.customer === 'string' ? d.customer : d.customer?.name || '']);
  if (d?.date) rows.push(['التاريخ', String(d.date)]);
  if (d?.due_date) rows.push(['تاريخ الاستحقاق', String(d.due_date)]);
  for (const [k, v] of rows) {
    if (!v) continue;
    const r = el('div', 'row');
    r.appendChild(el('span', 'k', k)); r.appendChild(el('span', '', v));
    c.appendChild(r);
  }

  if (Array.isArray(d?.items) && d.items.length) {
    const t = el('table', '');
    const head = el('tr', '');
    for (const h of ['الصنف', 'الكمية', 'السعر', 'الإجمالي']) head.appendChild(el('th', '', h));
    t.appendChild(head);
    for (const it of d.items) {
      const tr = el('tr', '');
      tr.appendChild(el('td', '', String(it.name ?? '')));
      tr.appendChild(el('td', '', String(it.qty ?? '')));
      tr.appendChild(el('td', '', money(it.price)));
      tr.appendChild(el('td', '', money(Number(it.qty || 0) * Number(it.price || 0))));
      t.appendChild(tr);
    }
    c.appendChild(t);
  }

  if (d?.subtotal != null) {
    const r = el('div', 'tot'); r.appendChild(el('span', 'k', 'الإجمالي قبل الضريبة')); r.appendChild(el('span', '', money(d.subtotal)));
    c.appendChild(r);
  }
  if (d?.vat != null) {
    const r = el('div', 'tot'); r.appendChild(el('span', 'k', 'الضريبة')); r.appendChild(el('span', '', money(d.vat)));
    c.appendChild(r);
  }
  if (d?.total != null) {
    const r = el('div', 'tot'); r.appendChild(el('span', 'k', 'الإجمالي')); r.appendChild(el('span', '', money(d.total)));
    c.appendChild(r);
  }
  if (d?.terms) {
    const p = el('div', 'sub', String(d.terms)); p.style.marginTop = '14px'; c.appendChild(p);
  }
  const m = el('div', 'muted', 'نسخة مجمّدة من المستند كما كانت وقت المشاركة.');
  wrap.appendChild(m);
}

function askName(companyName: string, revision: any) {
  wrap.innerHTML = '';
  const c = card('');
  const company = companyName || '';
  c.appendChild(el('h1', '', company || 'مستند مشترك'));
  c.appendChild(el('div', 'sub', `مستند بانتظار اطّلاعك — نسخة ${revision ?? ''}`.trim()));
  const lab = el('label', '', 'اسمك (هيتسجل مع الموافقة)');
  const input = document.createElement('input');
  input.id = 'viewer-name'; input.placeholder = 'مثال: أحمد مصطفى'; input.autocomplete = 'name';
  const btn = document.createElement('button'); btn.id = 'view-doc'; btn.textContent = 'عرض المستند';
  btn.disabled = true;
  input.addEventListener('input', () => { btn.disabled = input.value.trim().length < 2; });
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.textContent = 'جارٍ…';
    try {
      const res = await rpc('ns_share_approve', { p_token: token, p_name: input.value.trim() });
      if (!res?.ok) { refusal('الرابط غير صالح أو تم إلغاؤه.'); return; }
      renderDoc(res.document, res.approval);
    } catch { refusal('تعذر فتح المستند. جرّب تاني بعد شوية.'); }
  });
  c.appendChild(lab); c.appendChild(input); c.appendChild(btn);
  const m = el('div', 'muted', 'الاسم والتاريخ والنسخة تتسجل عند الشركة.');
  wrap.appendChild(m);
  input.focus();
}

(async () => {
  if (!token) { refusal('الرابط ناقص.'); return; }
  try {
    // what the link is, without the document: the server will not hand the
    // document over until an approval exists for this revision
    const peek = await rpc('ns_share_peek', { p_token: token });
    if (!peek?.ok) { refusal('الرابط غير صالح أو انتهت صلاحيته أو تم إلغاؤه.'); return; }
    if (peek.approval?.name) {
      const res = await rpc('ns_share_get', { p_token: token });
      if (!res?.ok) { askName(peek.company, peek.revision); return; }
      renderDoc(res.document, res.approval);
    } else askName(peek.company, peek.revision);
  } catch { refusal('تعذر فتح المستند. جرّب تاني بعد شوية.'); }
})();
