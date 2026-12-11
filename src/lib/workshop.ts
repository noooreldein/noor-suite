/** Work orders (أوامر تشغيل): a repair or a job for one customer, with spare
 *  parts taken from stock and labour lines. Delivering it creates the invoice
 *  from those same lines and takes the parts out of stock exactly once. */
import { lineBaseQty } from './units';

export const WO_STATUSES = ['new', 'in_progress', 'ready', 'delivered', 'cancelled'] as const;
export type WoStatus = typeof WO_STATUSES[number];

export const WO_STATUS_LABEL: Record<WoStatus, string> = {
  new: 'جديد',
  in_progress: 'شغال',
  ready: 'جاهز',
  delivered: 'مسلَّم',
  cancelled: 'ملغي',
};

export const WO_STATUS_TONE: Record<WoStatus, 'gray' | 'blue' | 'amber' | 'green' | 'red'> = {
  new: 'gray', in_progress: 'blue', ready: 'amber', delivered: 'green', cancelled: 'red',
};

const n = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface WoPart { productId: string; name: string; qty: number; price: number; cost?: number; unit?: string; factor?: number; baseQty?: number }
export interface WoLabor { desc: string; amount: number }

/** Parts + labour, then VAT on the whole. VAT is a rate in percent, as the
 *  company settings store it (14 means 14%). */
export function woTotals(parts: WoPart[], labor: WoLabor[], vatRate = 0) {
  const partsTotal = round2(parts.reduce((s, p) => s + n(p.qty) * n(p.price), 0));
  const laborTotal = round2(labor.reduce((s, l) => s + n(l.amount), 0));
  const subtotal = round2(partsTotal + laborTotal);
  const vat = round2(subtotal * (n(vatRate) / 100));
  return { partsTotal, laborTotal, subtotal, vat, total: round2(subtotal + vat) };
}

/** How many base units of stock this work order takes. */
export function woStockOut(parts: WoPart[]): { productId: string; qty: number }[] {
  const by = new Map<string, number>();
  parts.forEach(p => {
    const q = lineBaseQty({ qty: p.qty, factor: p.factor, baseQty: p.baseQty });
    by.set(p.productId, round2((by.get(p.productId) ?? 0) + q));
  });
  return [...by.entries()].map(([productId, qty]) => ({ productId, qty }));
}

/** Cost of the parts at the product's cost price, for the accounting entry. */
export function woCogs(parts: WoPart[], costOf: (productId: string) => number): number {
  return round2(parts.reduce((s, p) => {
    const base = lineBaseQty({ qty: p.qty, factor: p.factor, baseQty: p.baseQty });
    return s + base * (n(p.cost) || costOf(p.productId));
  }, 0));
}

/** The invoice lines a delivery produces: parts priced as sold, labour as
 *  service lines. Quantities are in the unit the part was entered in. */
export function woInvoiceItems(parts: WoPart[], labor: WoLabor[]) {
  return [
    ...parts.map(p => ({
      productId: p.productId, name: p.name, qty: n(p.qty), price: n(p.price),
      unit: p.unit, factor: p.factor ?? 1, baseQty: lineBaseQty({ qty: p.qty, factor: p.factor, baseQty: p.baseQty }),
    })),
    ...labor.map(l => ({ productId: '', name: l.desc || 'أجرة عمل', qty: 1, price: n(l.amount), labor: true })),
  ];
}

/** Delivery is allowed once, and only from «جاهز». */
export function canDeliver(wo: any): boolean {
  return !!wo && wo.status === 'ready' && !wo.invoiceId;
}

/** A work order that is delivered or cancelled is closed for editing. */
export function isClosed(wo: any): boolean {
  return wo?.status === 'delivered' || wo?.status === 'cancelled';
}

export function nextStatus(wo: any): WoStatus | null {
  if (!wo) return null;
  if (wo.status === 'new') return 'in_progress';
  if (wo.status === 'in_progress') return 'ready';
  if (wo.status === 'ready') return 'delivered';
  return null;
}
