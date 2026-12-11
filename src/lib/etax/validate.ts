/**
 * Pre-issue checks, mirroring the ETA "core fields validator" rules
 * (sdk.invoicing.eta.gov.eg/receiptissuancefaq → Core Fields Validator) so a
 * document is refused here instead of being rejected by the platform later.
 */
import { ITEM_TYPES, TAX_CODES, UNIT_CODES } from './codes';
import type { EtaxDocument, EtaxIssuer, EtaxSettings } from './types';

export interface EtaxIssue {
  code: string;
  field: string;
  msg: string;
  severity: 'error' | 'warn';
}

const err = (code: string, field: string, msg: string): EtaxIssue => ({ code, field, msg, severity: 'error' });
const warn = (code: string, field: string, msg: string): EtaxIssue => ({ code, field, msg, severity: 'warn' });

export function validateIssuer(issuer?: EtaxIssuer): EtaxIssue[] {
  const out: EtaxIssue[] = [];
  if (!issuer) return [err('ISSUER_MISSING', 'issuer', 'بيانات الممول (رقم التسجيل والفرع والنشاط) مش متسجلة في الإعدادات')];
  if (!issuer.id?.trim()) out.push(err('ISSUER_ID', 'issuer.id', 'رقم التسجيل الضريبي للممول مطلوب'));
  else if (!/^\d{3,15}$/.test(issuer.id.trim())) out.push(warn('ISSUER_ID_FORMAT', 'issuer.id', 'رقم التسجيل عادة أرقام فقط — راجع الرقم المسجل بالمصلحة'));
  if (!issuer.name?.trim()) out.push(err('ISSUER_NAME', 'issuer.name', 'اسم الممول المسجل مطلوب'));
  if (!issuer.branchId?.trim()) out.push(err('ISSUER_BRANCH', 'issuer.branchId', 'كود الفرع المسجل بالمصلحة مطلوب'));
  if (!issuer.activityCode?.trim()) out.push(err('ISSUER_ACTIVITY', 'issuer.activityCode', 'كود النشاط الضريبي مطلوب'));
  if (!issuer.address?.governate?.trim()) out.push(err('ISSUER_GOV', 'issuer.address.governate', 'المحافظة مطلوبة في عنوان الممول'));
  if (!issuer.address?.regionCity?.trim()) out.push(err('ISSUER_CITY', 'issuer.address.regionCity', 'المدينة مطلوبة في عنوان الممول'));
  if (!issuer.address?.street?.trim()) out.push(err('ISSUER_STREET', 'issuer.address.street', 'الشارع مطلوب في عنوان الممول'));
  return out;
}

export function validateDocument(doc: EtaxDocument, now = new Date()): EtaxIssue[] {
  const out: EtaxIssue[] = [];
  if (!doc.internalId?.trim()) out.push(err('INTERNAL_ID', 'internalId', 'رقم المستند الداخلي مطلوب'));
  if (!doc.documentType) out.push(err('DOC_TYPE', 'documentType', 'نوع المستند مطلوب'));
  if (!doc.documentTypeVersion) out.push(err('DOC_VERSION', 'documentTypeVersion', 'إصدار المستند مطلوب'));

  const issued = Date.parse(doc.dateTimeIssued);
  if (Number.isNaN(issued)) out.push(err('DATE_FORMAT', 'dateTimeIssued', 'تاريخ الإصدار غير صالح'));
  else if (issued > now.getTime() + 60_000) out.push(err('DATE_FUTURE', 'dateTimeIssued', 'تاريخ الإصدار لا يكون في المستقبل'));

  const receiver = doc.receiver;
  if (!receiver?.type) out.push(err('RECEIVER_TYPE', 'receiver.type', 'نوع المستلم مطلوب'));
  if (receiver?.type !== 'P') {
    if (!receiver?.id?.trim()) out.push(err('RECEIVER_ID', 'receiver.id', 'رقم تسجيل العميل مطلوب للتعاملات بين الشركات'));
    if (!receiver?.name?.trim()) out.push(err('RECEIVER_NAME', 'receiver.name', 'اسم العميل مطلوب'));
  }
  if (receiver?.id && doc.issuer?.id && receiver.id === doc.issuer.id) {
    out.push(err('SAME_PARTY', 'receiver.id', 'الممول والمستلم لا يكونوا نفس الرقم الضريبي'));
  }

  if (!doc.invoiceLines?.length) out.push(err('NO_LINES', 'invoiceLines', 'الفاتورة لازم يكون فيها بند واحد على الأقل'));
  doc.invoiceLines?.forEach((line, i) => {
    const at = `invoiceLines[${i}]`;
    if (!line.description?.trim()) out.push(err('LINE_DESC', `${at}.description`, `البند ${i + 1}: الوصف مطلوب`));
    if (!ITEM_TYPES.includes(line.itemType as any)) out.push(err('LINE_ITEM_TYPE', `${at}.itemType`, `البند ${i + 1}: نظام التكويد لازم EGS أو GS1`));
    if (!line.itemCode?.trim()) out.push(err('LINE_ITEM_CODE', `${at}.itemCode`, `البند ${i + 1}: كود الصنف مطلوب`));
    if (!UNIT_CODES.has(line.unitType)) out.push(err('LINE_UNIT', `${at}.unitType`, `البند ${i + 1}: وحدة القياس «${line.unitType}» مش في جدول وحدات المصلحة`));
    if (!(line.quantity > 0)) out.push(err('LINE_QTY', `${at}.quantity`, `البند ${i + 1}: الكمية لازم أكبر من صفر`));
    if (!(line.unitValue?.amountEGP >= 0)) out.push(err('LINE_PRICE', `${at}.unitValue`, `البند ${i + 1}: سعر الوحدة غير صالح`));
    for (const tax of line.taxableItems ?? []) {
      if (!TAX_CODES.has(tax.taxType)) out.push(err('LINE_TAX_TYPE', `${at}.taxableItems`, `البند ${i + 1}: نوع الضريبة «${tax.taxType}» مش في جدول المصلحة`));
      if (tax.rate < 0 || tax.rate > 999) out.push(err('LINE_TAX_RATE', `${at}.taxableItems`, `البند ${i + 1}: نسبة الضريبة خارج المدى 0–999`));
    }
    if (line.unitValue?.currencySold && line.unitValue.currencySold !== 'EGP' && !line.unitValue.currencyExchangeRate) {
      out.push(err('LINE_FX', `${at}.unitValue`, `البند ${i + 1}: العملة غير الجنيه — سعر التحويل مطلوب`));
    }
  });

  const sumTaxes = (doc.taxTotals ?? []).reduce((s, t) => s + t.amount, 0);
  const expected = Math.round((doc.netAmount + sumTaxes) * 100000) / 100000;
  if (Math.abs(expected - doc.totalAmount) > 0.00002) {
    out.push(err('TOTAL_MISMATCH', 'totalAmount', `الإجمالي ${doc.totalAmount} لا يساوي الصافي + الضرائب ${expected}`));
  }
  if (doc.totalSalesAmount - doc.totalDiscountAmount - doc.netAmount > 0.00002) {
    out.push(err('NET_MISMATCH', 'netAmount', 'الصافي لا يساوي إجمالي المبيعات ناقص الخصم'));
  }
  return out;
}

/** The registration state the app can see, as a checklist. */
export function registrationChecklist(settings?: EtaxSettings): { key: string; label: string; done: boolean; why: string }[] {
  const reg = settings?.registered ?? {};
  return [
    { key: 'taxCard', label: 'بطاقة ضريبية سارية ورقم تسجيل ضريبي', done: !!reg.taxCard, why: 'أساس أي تعامل مع المنظومة' },
    { key: 'identity', label: 'حساب الممول على بوابة المصلحة (تسجيل ذاتي)', done: !!reg.identity, why: 'profile.eta.gov.eg — تسجيل بالرقم الضريبي ثم تأكيد الإيميل والموبايل' },
    { key: 'eSeal', label: 'شهادة الختم الإلكتروني (E-Seal)', done: !!reg.eSeal, why: 'من إحدى الشركات المرخصة من ITIDA — بها تُوقّع الفواتير' },
    { key: 'erp', label: 'تسجيل نظام ERP على المنظومة وأخذ client id/secret', done: !!reg.erp, why: 'من حساب الممول: تسجيل ERP ثم نسخ الرموز مرة واحدة' },
    { key: 'notifications', label: 'ضبط الإخطارات وعنوان الـERP (Ping)', done: !!reg.notifications, why: 'المصلحة تنادي نظامك لتعرف نتيجة كل مستند' },
    { key: 'itemCodes', label: 'تكويد الأصناف EGS أو GS1', done: !!reg.itemCodes, why: 'كل بند في الفاتورة لازم كود معتمد' },
    { key: 'preprod', label: 'اختبار على بيئة التجربة (PreProd)', done: !!reg.preprod, why: 'نفس الـAPI بعنوان preprod مع شهادة الجذر للتجربة' },
    { key: 'prod', label: 'الانتقال لبيئة التشغيل الفعلية', done: !!reg.prod, why: 'بعد نجاح اختبارات المصلحة' },
  ];
}
