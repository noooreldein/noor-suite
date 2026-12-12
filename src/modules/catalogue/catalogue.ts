/**
 * The service catalogue's pure part.
 *
 * A catalogue row is what a company sells: a key (stable, used by a blueprint's
 * recommendation), a name in both languages, what the price is per, and the
 * price. Everything here is a function over those rows and a blueprint, so the
 * wiring can be tested without a store, a screen or a database.
 *
 * What changed from the app: the app's catalogue was the platform's own list of
 * services (rows with no company), sold to its customers. In the Suite a company
 * sells its own services, so a row belongs to an org — a global row still reads
 * (the platform's suggestion list), but only the company's own rows can be
 * recommended or quoted, because a company cannot sell what it does not own.
 */

export type Billing = 'one_time' | 'monthly';

export interface ServiceRow {
  id: string;
  key: string;
  name_ar: string;
  name_en?: string | null;
  description_ar?: string | null;
  category?: string | null;
  billing?: Billing | string | null;
  unit?: string | null;
  price?: number | string | null;
  price_from?: number | string | null;
  currency?: string | null;
  active?: boolean | null;
  order?: number | string | null;
}

export const BILLING_AR: Record<string, string> = { one_time: 'مرة واحدة', monthly: 'شهري' };
export const UNIT_SUGGESTIONS = ['مشروع', 'شهر', 'ساعة', 'قطعة', 'زيارة', 'حملة'];

/** The price a quotation line should use: the concrete price, else the "from" figure. */
export function servicePrice(service: ServiceRow): number {
  const price = Number(service.price);
  if (Number.isFinite(price) && price > 0) return price;
  const from = Number(service.price_from);
  return Number.isFinite(from) && from > 0 ? from : 0;
}

export function serviceLabel(service: ServiceRow, lang: 'ar' | 'en' = 'ar'): string {
  const name = lang === 'en' ? service.name_en || service.name_ar : service.name_ar || service.name_en || '';
  return name || service.key;
}

/** Only a company's own, active rows may be recommended or quoted. */
export function quotableServices(rows: ServiceRow[]): ServiceRow[] {
  return rows
    .filter((s) => s && s.key && s.active !== false)
    .filter((s) => servicePrice(s) >= 0)
    .sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || serviceLabel(a).localeCompare(serviceLabel(b), 'ar'));
}

/** The keys the analysis engine may recommend from. */
export function allowedServiceKeys(rows: ServiceRow[]): string[] {
  return quotableServices(rows).map((s) => s.key);
}

/** Resolves a recommendation to the catalogue row it names, or null. */
export function resolveRecommended(rows: ServiceRow[], keys: string[]): ServiceRow[] {
  const byKey = new Map(quotableServices(rows).map((s) => [s.key, s]));
  const out: ServiceRow[] = [];
  for (const key of keys) {
    const row = byKey.get(key);
    if (row && !out.includes(row)) out.push(row);
  }
  return out;
}

export interface QuoteLine {
  name: string;
  qty: number;
  price: number;
  unit?: string;
  service_key?: string;
  billing?: string;
}

/** The lines a quotation is built from: the blueprint's recommendation, priced. */
export function linesFromRecommendation(rows: ServiceRow[], recommendedKeys: string[], lang: 'ar' | 'en' = 'ar'): QuoteLine[] {
  return resolveRecommended(rows, recommendedKeys).map((service) => ({
    name: serviceLabel(service, lang),
    qty: 1,
    price: servicePrice(service),
    unit: service.unit || (service.billing === 'monthly' ? 'شهر' : 'مشروع'),
    service_key: service.key,
    billing: service.billing || 'one_time',
  }));
}

export interface QuoteTotals {
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function quoteTotals(lines: QuoteLine[], vatRate = 14): QuoteTotals {
  const subtotal = round2(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.price) || 0), 0));
  const taxAmount = round2((subtotal * vatRate) / 100);
  return { subtotal, taxRate: vatRate, taxAmount, total: round2(subtotal + taxAmount) };
}

/** A reference in the same shape the Suite's own quotations use. */
export function quoteReference(seed: string): string {
  const tail = String(seed).replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase();
  return `QTN-${tail || '000000'}`;
}

/** What a new catalogue row needs before it may be saved. */
export function validateService(form: Partial<ServiceRow>): { ok: boolean; error?: string } {
  const key = String(form.key || '').trim();
  if (!key) return { ok: false, error: 'المفتاح مطلوب — هو ما يشير إليه التوصية' };
  if (!/^[a-z0-9_]{2,40}$/.test(key)) return { ok: false, error: 'المفتاح بحروف إنجليزية صغيرة وأرقام وشرطة سفلية فقط' };
  if (!String(form.name_ar || '').trim()) return { ok: false, error: 'الاسم العربي مطلوب' };
  const price = Number(form.price);
  if (form.price !== undefined && form.price !== null && String(form.price) !== '' && (!Number.isFinite(price) || price < 0)) {
    return { ok: false, error: 'السعر لا يكون سالبًا' };
  }
  return { ok: true };
}

/** A key that is not already taken, from the Arabic name. */
export function suggestKey(nameAr: string, taken: string[]): string {
  const base = String(nameAr || '')
    .trim()
    .replace(/[^\u0600-\u06FFa-zA-Z0-9 ]/g, '')
    .replace(/\s+/g, '_')
    .toLowerCase();
  let key = base || 'service';
  if (!/^[a-z0-9_]/.test(key)) key = `service_${Math.abs(hash(key)) % 1000}`;
  let candidate = key.slice(0, 36);
  let i = 2;
  const have = new Set(taken);
  while (have.has(candidate)) candidate = `${key.slice(0, 34)}_${i++}`;
  return candidate;
}

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return h;
}
