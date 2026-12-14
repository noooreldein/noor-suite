/**
 * License state for a sold copy.
 *
 * The Madar gate injects the signed license into the page as
 * `window.__MADAR_LICENSE__` before serving it. Everything here reads that one
 * object: which modules the package includes, how many users and branches it
 * allows, and how long is left. When the app runs without a gate (vite dev,
 * tests) there is no license object and the guards stay open.
 */
export interface LicensePlan {
  id: string;
  name_ar: string;
  name_en?: string;
  /** price for the term the license was sold on (month or year) */
  price?: number;
  price_month?: number;
  price_year?: number;
  /** billing term of this license: 'month' or 'year' */
  interval?: string;
  currency?: string;
  limits: { seats: number | null; branches: number | null; projects: number | null };
  features: string[];
}

export interface License {
  code: string;
  product: string;
  plan: LicensePlan;
  customer: { name?: string; company?: string; phone?: string; email?: string };
  starts_on: string;
  expires_on: string;
  days_total: number;
  days_remaining: number;
  max_activations?: number;
  install_id?: string;
}

export const SUPPORT_WHATSAPP = '201094708407';

/** The product's name in Arabic, or '' when the key is unknown.
 *
 *  Never fall back to the raw key: it is an English identifier inside an Arabic sentence,
 *  shown to a customer at the worst possible moment, and the next product added to the
 *  gate will be added by someone who does not know this banner exists. A missing entry
 *  should produce a slightly vaguer sentence, not a bug in front of a person. */
export function productName(product: string | undefined | null): string {
  return (product && PRODUCT_LABEL[product]) || '';
}

export const PRODUCT_LABEL: Record<string, string> = {
  'madar-suite': 'مدار سويت',
  'madar-hms': 'مدار HMS',
  'madar-platform': 'منصة مدار',
};

export const FEATURE_LABEL: Record<string, string> = {
  pos: 'الكاشير',
  inventory: 'المخازن',
  invoices: 'الفواتير',
  purchases: 'المشتريات',
  partners: 'العملاء والموردون',
  accounting: 'المحاسبة',
  crm: 'إدارة العملاء',
  hr: 'الموظفين',
  projects: 'المشاريع',
  reports: 'التقارير',
  bi: 'الذكاء والتوقعات',
  roles: 'الأدوار والصلاحيات',
  audit: 'سجل التدقيق',
  backup: 'النسخ الاحتياطي',
};

/** Which package feature a screen needs. `null` = always available. */
export const MODULE_FEATURE: Record<string, string | null> = {
  dashboard: null,
  pos: 'pos',
  sales: 'invoices',
  purchases: 'purchases',
  purchaseOrders: 'purchases',
  inventory: 'inventory',
  partners: 'partners',
  crm: 'crm',
  hr: 'hr',
  projects: 'projects',
  accounting: 'accounting',
  reports: 'reports',
  bi: 'bi',
  calendar: null,
  settings: null,
  team: null,
};

export function currentLicense(): License | null {
  const injected = (window as any).__MADAR_LICENSE__;
  return injected && injected.plan ? (injected as License) : null;
}

export function productLine(l: License | null = currentLicense()): string {
  if (!l) return '';
  const name = productName(l.product);
  const yearly = l.plan.interval === 'year';
  const price = yearly ? (l.plan.price_year ?? l.plan.price) : (l.plan.price_month ?? l.plan.price);
  const cur = l.plan.currency === 'EGP' ? 'ج.م' : l.plan.currency;
  return price ? `${name} · ${price.toLocaleString('en-US')} ${cur}/${yearly ? 'سنة' : 'شهر'}` : name;
}

export function planLabel(l: License | null = currentLicense()): string {
  return l?.plan?.name_ar || '—';
}

export function featureIncluded(feature: string | null): boolean {
  if (!feature) return true;
  const l = currentLicense();
  if (!l) return true; // dev / no gate
  return (l.plan.features || []).includes(feature);
}

export function moduleAllowed(path: string): boolean {
  return featureIncluded(MODULE_FEATURE[path] ?? null);
}

export function seatLimit(): number | null {
  const l = currentLicense();
  return l ? l.plan.limits.seats ?? null : null;
}

export function branchLimit(): number | null {
  const l = currentLicense();
  return l ? l.plan.limits.branches ?? null : null;
}

/**
 * The renewal message, with the licence code already in it. The customer is
 * being asked to pay to keep working, so the message has to carry everything
 * the owner needs to find their row: the code, the plan, and the date it ends.
 */
export function renewLink(): string {
  const l = currentLicense();
  const parts = ['مرحباً مدار، عايز أجدّد اشتراك النسخة'];
  if (l) {
    parts.push(`— الكود ${l.code}`);
    { const n = productName(l.product); if (n) parts.push(`— الباقة ${l.plan.name_ar} (${n})`); }
    parts.push(`— ينتهي في ${l.expires_on}`);
  }
  return `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(parts.join(' '))}`;
}

export function upgradeLink(reason: string): string {
  const l = currentLicense();
  const parts = ['مرحباً مدار، محتاج أرقّي باقة ' + (l ? productName(l.product) : '')];
  if (l) parts.push('— الكود ' + l.code, '— الباقة الحالية ' + l.plan.name_ar);
  if (reason) parts.push('— السبب: ' + reason);
  return `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(parts.join(' '))}`;
}

/** Whether one more seat/branch fits in the package. Used by every guard. */
export function canAdd(kind: 'seats' | 'branches', used: number): { ok: boolean; message?: string } {
  const cap = kind === 'seats' ? seatLimit() : branchLimit();
  if (cap === null) return { ok: true };
  if (used < cap) return { ok: true };
  return { ok: false, message: limitMessage(kind, used, cap) };
}

/** The Arabic line shown when an action hits a package limit. */
export function limitMessage(kind: 'seats' | 'branches', used: number, limit: number): string {
  const l = currentLicense();
  const what = kind === 'seats' ? 'مستخدم' : 'فرع';
  return `باقتك (${planLabel(l)}) بتسمح بـ ${limit} ${what} بس، وعندك ${used}. `
    + 'لو محتاج أكتر، الترقية بتفتحه على طول من واتساب.';
}
