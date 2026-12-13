/** A4 printout / PDF of an issued e-invoice, with the QR ETA expects on paper. */
import { printFontFacesCSS } from '../printFonts';
import { qrMatrix, qrSvg } from './qr';
import { invoiceQrContent, receiptQrContent } from './document';
import { STATUS_LABEL } from './lifecycle';
import type { EtaxRecord, EtaxSettings } from './types';

import { money as fmtMoney, CURRENCY } from '../format';

// A printed document names its currency once, on the grand total, and the figures above
// carry none. Both paths go through the one formatter; neither builds a unit of its own.
const money = (n: number): string => fmtMoney(Number(n) || 0, null);

export function qrForRecord(record: EtaxRecord, settings?: EtaxSettings): string {
  const id = record.uuid ?? record.contentHash ?? record.serial;
  const rin = record.document.issuer.id;
  const env = settings?.environment ?? 'preprod';
  const total = record.document.totalAmount;
  const content = record.document.documentType === 'i'
    ? invoiceQrContent({ environment: env, uuid: id, total, issuerRin: rin })
    : receiptQrContent({ environment: env, uuid: id, issuedAt: new Date(record.issuedAt ?? Date.now()), total, issuerRin: rin });
  return qrSvg(qrMatrix(content), 30);
}

export interface PrintOptions {
  companyName?: string;
  settings?: EtaxSettings;
  /** shown under the totals: preprod / not yet submitted / accepted */
  submitted?: boolean;
}

/** Body HTML only — the caller wraps it (printHTML adds the page shell). */
export function invoiceBodyHtml(record: EtaxRecord, opts: PrintOptions = {}): string {
  const doc = record.document;
  const issuer = doc.issuer;
  const address = [issuer.address.street, issuer.address.buildingNumber, issuer.address.regionCity, issuer.address.governate].filter(Boolean).join('، ');
  const rows = doc.invoiceLines.map((line, i) => {
    const rate = line.taxableItems[0]?.rate ?? 0;
    return `<tr>
      <td class="c">${i + 1}</td>
      <td class="code">${escapeHtml(line.itemCode)}<div class="muted">${line.itemType}</div></td>
      <td class="desc">${escapeHtml(line.description)}</td>
      <td class="c">${escapeHtml(line.unitType)}</td>
      <td class="n">${money(line.quantity)}</td>
      <td class="n">${money(line.unitValue.amountEGP)}</td>
      <td class="n">${money(line.discount?.amount ?? 0)}</td>
      <td class="c">${rate}%</td>
      <td class="n"><b>${money(line.total)}</b></td>
    </tr>`;
  }).join('');

  const taxRows = doc.taxTotals
    .map(t => `<tr><td>${t.taxType === 'T1' ? 'ضريبة القيمة المضافة' : t.taxType}</td><td class="n">${money(t.amount)}</td></tr>`)
    .join('');

  return `
  <div class="sheet">
    <div class="head">
      <div class="who">
        <h1>${escapeHtml(issuer.name || opts.companyName || '')}</h1>
        <div class="muted">سجل ضريبي: ${escapeHtml(issuer.id)} · فرع: ${escapeHtml(issuer.address.branchId)} · نشاط: ${escapeHtml(doc.taxpayerActivityCode)}</div>
        <div class="muted">${escapeHtml(address)}</div>
      </div>
      <div class="title">
        <div class="doctype">فاتورة ضريبية إلكترونية</div>
        <div class="mono serial">${escapeHtml(record.serial)}</div>
        <div class="muted">${escapeHtml(doc.dateTimeIssued)}</div>
        <div class="muted">داخلي: ${escapeHtml(doc.internalId)}</div>
      </div>
    </div>

    <div class="parties">
      <div>
        <div class="label">المستلم</div>
        <div><b>${escapeHtml(doc.receiver.name ?? '—')}</b></div>
        <div class="muted">رقم التسجيل: ${escapeHtml(doc.receiver.id ?? '—')} · النوع: ${doc.receiver.type === 'B' ? 'شركة' : doc.receiver.type === 'P' ? 'فرد' : 'أجنبي'}</div>
      </div>
      <div class="state">
        <div class="label">الحالة</div>
        <div><b>${STATUS_LABEL[record.status]}</b></div>
        <div class="muted">${opts.submitted ? 'مُرسلة لمنظومة المصلحة' : 'لم تُرسل للمنظومة بعد'}</div>
      </div>
    </div>

    <table class="lines">
      <colgroup>
        <col style="width:26px"><col style="width:88px"><col><col style="width:46px">
        <col style="width:54px"><col style="width:78px"><col style="width:62px">
        <col style="width:46px"><col style="width:82px">
      </colgroup>
      <thead><tr>
        <th class="c">م</th><th>كود الصنف</th><th>الوصف</th><th class="c">الوحدة</th>
        <th class="n">الكمية</th><th class="n">سعر الوحدة</th><th class="n">الخصم</th>
        <th class="c">الضريبة</th><th class="n">الإجمالي</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="foot">
      <div class="qr">
        ${qrForRecord(record, opts.settings)}
        <div class="mono tiny hash">${escapeHtml(record.uuid ?? record.contentHash ?? '')}</div>
      </div>
      <table class="totals">
        <tr><td>إجمالي المبيعات</td><td class="n">${money(doc.totalSalesAmount)}</td></tr>
        <tr><td>الخصم</td><td class="n">${money(doc.totalDiscountAmount)}</td></tr>
        <tr><td>الصافي قبل الضريبة</td><td class="n">${money(doc.netAmount)}</td></tr>
        ${taxRows}
        <tr class="grand"><td>الإجمالي</td><td class="n">${fmtMoney(doc.totalAmount, CURRENCY)}</td></tr>
      </table>
    </div>

    <div class="legal">
      <div>بصمة المستند (SHA-256): <span class="mono tiny">${escapeHtml(record.contentHash ?? '')}</span></div>
      ${record.previousHash ? `<div class="muted tiny">مرتبطة بالمستند السابق: <span class="mono">${escapeHtml(record.previousHash.slice(0, 16))}…</span></div>` : ''}
      <div class="muted tiny">فاتورة إلكترونية صادرة من مدار سويت — التوقيع الإلكتروني (E-Seal) والتقديم للمصلحة يتمّان بعد استكمال تسجيل الممول.</div>
    </div>
  </div>`;
}

/**
 * The type floor for anything that reaches paper.
 *
 * 10.5px is 7.9pt at the 96dpi CSS assumes, and 8pt is the smallest an invoice can be
 * set in and still be read on a printout by someone who is not looking for it: a tax
 * inspector, a customer at a counter, an accountant filing it. Below that the numbers
 * are technically present and practically not. Everything that prints is at or above
 * this floor — the unit test reads this stylesheet and fails on any size under it, so
 * the rule cannot quietly drift as styles are added.
 */
export const PRINT_TYPE_FLOOR_PX = 10.5;

export const INVOICE_STYLES = `
  @page { size: A4; margin: 12mm 10mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; overflow-x: hidden; }
  body { font-family: 'IBM Plex Sans Arabic', Tahoma, sans-serif; color: #0f172a; font-size: 12px; }
  .sheet { width: 100%; max-width: 100%; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; border-bottom: 3px solid #4f46e5; padding-bottom: 10px; }
  .head .who { min-width: 0; flex: 1 1 auto; }
  .head h1 { margin: 0 0 4px; font-size: 18px; color: #312e81; }
  .title { flex: 0 0 auto; text-align: left; }
  .doctype { font-size: 14px; font-weight: 800; color: #4f46e5; }
  .serial { font-size: 13px; font-weight: 700; }
  .parties { display: flex; justify-content: space-between; gap: 18px; margin: 12px 0 8px; }
  .parties .state { text-align: left; flex: 0 0 auto; }
  .label { font-size: 10.5px; color: #64748b; text-transform: uppercase; letter-spacing: .04em; }
  table { width: 100%; border-collapse: collapse; }
  table.lines { table-layout: fixed; margin-top: 4px; }
  th, td { padding: 6px 6px; text-align: right; border-bottom: 1px solid #e2e8f0; font-size: 11.5px; vertical-align: top; }
  th { background: #eef2ff; color: #3730a3; font-size: 10.5px; font-weight: 700; }
  .n { text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .c { text-align: center; }
  .code { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 10.5px; word-break: break-all; }
  .desc { word-break: break-word; }
  .muted { color: #64748b; font-size: 10.5px; }
  .tiny { font-size: 10.5px; }
  .hash { word-break: break-all; text-align: center; }
  .mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
  .foot { display: flex; gap: 16px; margin-top: 12px; align-items: flex-start; }
  .qr { flex: 0 0 108px; text-align: center; }
  .qr svg { width: 104px; height: 104px; }
  .totals { flex: 1 1 auto; }
  .totals td { border-bottom: 1px dashed #e2e8f0; }
  .totals .grand td { border-top: 2px solid #4f46e5; border-bottom: none; font-weight: 800; font-size: 13px; color: #312e81; }
  .legal { margin-top: 12px; border-top: 1px solid #e2e8f0; padding-top: 8px; }
`;

function escapeHtml(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** Standalone HTML page — used for the PDF export and for previews. */
export function invoicePageHtml(record: EtaxRecord, opts: PrintOptions = {}): string {
  return `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8">
  <title>${escapeHtml(record.serial)}</title><style>${printFontFacesCSS()}${INVOICE_STYLES}</style></head>
  <body>${invoiceBodyHtml(record, opts)}</body></html>`;
}
