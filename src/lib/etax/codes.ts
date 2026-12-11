/**
 * ETA code tables (subset) used by the e-invoice document.
 * Source: the Egyptian Tax Authority SDK code tables —
 *   https://sdk.invoicing.eta.gov.eg/codes/tax-types/
 *   https://sdk.invoicing.eta.gov.eg/codes/unit-types/
 * The full tables are served by the ETA APIs; the app caches them once the
 * taxpayer is registered. Until then these are the codes an Egyptian business
 * actually uses day to day.
 */

export interface EtaxCode { code: string; ar: string; en: string }

/** Tax types and the rate they are applied at, from the ETA tax-type table. */
export const TAX_TYPES: EtaxCode[] = [
  { code: 'T1', ar: 'ضريبة القيمة المضافة', en: 'Value added tax' },
  { code: 'T2', ar: 'ضريبة الجدول (نسبية)', en: 'Table tax (percentage)' },
  { code: 'T3', ar: 'ضريبة الجدول (نوعية)', en: 'Table tax (fixed amount)' },
  { code: 'T4', ar: 'الخصم تحت حساب الضريبة', en: 'Withholding tax' },
  { code: 'T5', ar: 'ضريبة الدمغة (نسبية)', en: 'Stamping tax (percentage)' },
  { code: 'T6', ar: 'ضريبة الدمغة (قطعية)', en: 'Stamping tax (amount)' },
  { code: 'T7', ar: 'ضريبة الملاهي', en: 'Entertainment tax' },
  { code: 'T8', ar: 'رسم تنمية الموارد', en: 'Resource development fee' },
  { code: 'T9', ar: 'رسم خدمة', en: 'Service charges' },
  { code: 'T10', ar: 'رسم المحليات', en: 'Municipality fees' },
  { code: 'T11', ar: 'رسم التأمين الصحي', en: 'Medical insurance fee' },
  { code: 'T12', ar: 'رسوم أخرى', en: 'Other fees' },
  { code: 'T13', ar: 'ضريبة الدمغة (نسبية) — غير خاضعة', en: 'Stamping tax (percentage)' },
  { code: 'T14', ar: 'ضريبة الدمغة (قطعية) — غير خاضعة', en: 'Stamping tax (amount)' },
  { code: 'T15', ar: 'ضريبة الملاهي — غير خاضعة', en: 'Entertainment tax' },
];

/** Unit types an invoice line may carry (UN/ECE Rec. 20 codes the ETA table lists). */
export const UNIT_TYPES: EtaxCode[] = [
  { code: 'EA', ar: 'قطعة / عدد', en: 'each' },
  { code: 'PK', ar: 'باكو', en: 'pack' },
  { code: 'CT', ar: 'كرتونة', en: 'carton' },
  { code: 'BOX', ar: 'صندوق', en: 'box' },
  { code: 'BG', ar: 'شيكارة', en: 'bag' },
  { code: 'SK', ar: 'كيس', en: 'sack' },
  { code: 'BO', ar: 'زجاجة', en: 'bottle' },
  { code: 'CS', ar: 'كيسة / حالة', en: 'case' },
  { code: 'DRM', ar: 'أسطوانة', en: 'drum' },
  { code: 'PF', ar: 'طبليّة', en: 'pallet' },
  { code: 'KGM', ar: 'كيلوجرام', en: 'kilogram' },
  { code: 'GRM', ar: 'جرام', en: 'gram' },
  { code: 'TNE', ar: 'طن', en: 'tonne' },
  { code: 'TON', ar: 'طن (متري)', en: 'ton (metric)' },
  { code: 'LB', ar: 'رطل', en: 'pound' },
  { code: 'ONZ', ar: 'أونصة', en: 'ounce' },
  { code: 'LTR', ar: 'لتر', en: 'litre' },
  { code: 'M', ar: 'متر', en: 'metre' },
  { code: 'MTK', ar: 'متر مربع', en: 'square metre' },
  { code: 'MTQ', ar: 'متر مكعب', en: 'cubic metre' },
  { code: 'CMT', ar: 'سنتيمتر', en: 'centimetre' },
  { code: 'HUR', ar: 'ساعة', en: 'hour' },
  { code: 'DAY', ar: 'يوم', en: 'day' },
  { code: 'WEE', ar: 'أسبوع', en: 'week' },
  { code: 'MON', ar: 'شهر', en: 'month' },
  { code: 'ANN', ar: 'سنة', en: 'year' },
  { code: 'JOB', ar: 'وظيفة / خدمة', en: 'job' },
  { code: 'IE', ar: 'عدد أفراد', en: 'number of persons' },
];

export const UNIT_CODES = new Set(UNIT_TYPES.map(u => u.code));
export const TAX_CODES = new Set(TAX_TYPES.map(t => t.code));

/** Item coding schemas the invoice v1.0 document accepts. */
export const ITEM_TYPES = ['EGS', 'GS1'] as const;

/** VAT subtypes ETA publishes for exempt / zero-rated lines. */
export const VAT_SUBTYPES: EtaxCode[] = [
  { code: 'V001', ar: 'معفاة من الضريبة', en: 'Exempt' },
  { code: 'V002', ar: 'غير خاضعة للضريبة', en: 'Not subject to tax' },
  { code: 'V003', ar: 'خاضعة بسعر صفر', en: 'Zero rated' },
  { code: 'V009', ar: 'خارج نطاق الضريبة', en: 'Out of scope' },
];

export function unitLabel(code: string): string {
  const u = UNIT_TYPES.find(x => x.code === code);
  return u ? `${u.ar} (${u.code})` : code;
}

export function taxLabel(code: string): string {
  const t = TAX_TYPES.find(x => x.code === code);
  return t ? `${t.ar} (${t.code})` : code;
}
