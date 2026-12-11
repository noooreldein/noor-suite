/** Units of measure.
 *
 * Stock is always held in the item's BASE unit. An item may also have one
 * larger PACK unit (a carton of 12 pieces, a kilo of 1000 grams) with its own
 * price and barcode. Anything entered in a pack is converted to base units
 * before it touches stock, so stock, cost of goods and margin stay right
 * whichever unit the shop works in.
 *
 * A product without a pack behaves exactly as before: factor 1 everywhere.
 */
export interface PackUnit {
  name: string;
  /** how many base units one pack holds — 12 for a carton of 12 */
  factor: number;
  /** price of one pack; falls back to base price × factor */
  price?: number;
  barcode?: string;
}

export type UnitKey = 'base' | 'pack';

/** The product's pack, if it has a usable one. */
export function packOf(p: any): PackUnit | null {
  const f = Number(p?.packUnit?.factor);
  const name = String(p?.packUnit?.name ?? '').trim();
  if (!name || !Number.isFinite(f) || f <= 1) return null;
  return {
    name,
    factor: f,
    price: p.packUnit.price != null && Number.isFinite(Number(p.packUnit.price)) ? Number(p.packUnit.price) : undefined,
    barcode: String(p.packUnit.barcode ?? '').trim() || undefined,
  };
}

export function baseUnitName(p: any): string {
  return String(p?.unit ?? '').trim() || 'قطعة';
}

/** How many base units one of `key` holds. */
export function factorOf(p: any, key: UnitKey = 'base'): number {
  if (key !== 'pack') return 1;
  return packOf(p)?.factor ?? 1;
}

export function unitLabel(p: any, key: UnitKey = 'base'): string {
  return key === 'pack' ? packOf(p)?.name ?? baseUnitName(p) : baseUnitName(p);
}

/** Selling price of one unit. A pack without its own price is priced at
 *  base price × factor, so an unconfigured pack never sells at a loss. */
export function priceOf(p: any, key: UnitKey = 'base'): number {
  const base = Number(p?.price) || 0;
  if (key !== 'pack') return base;
  const pack = packOf(p);
  if (!pack) return base;
  return pack.price != null ? pack.price : base * pack.factor;
}

/** Cost of one BASE unit. The product's cost is always per base unit. */
export function costPerBase(p: any): number {
  return Number(p?.cost) || 0;
}

/** Quantity converted to base units. */
export function toBaseQty(qty: number, factor: number): number {
  const q = Number(qty) || 0;
  const f = Number(factor) > 0 ? Number(factor) : 1;
  return q * f;
}

/** Base quantity of a stored line. Lines written before units existed carry
 *  no factor and no baseQty, and must keep behaving exactly as they did. */
export function lineBaseQty(line: any): number {
  if (line && line.baseQty != null && Number.isFinite(Number(line.baseQty))) return Number(line.baseQty);
  return toBaseQty(line?.qty, Number(line?.factor) || 1);
}

/** The most of this unit a branch can sell with the stock it holds. */
export function maxSellable(stockBase: number, factor: number): number {
  const f = Number(factor) > 0 ? Number(factor) : 1;
  return Math.max(0, Math.floor((Number(stockBase) || 0) / f));
}

/** A scanned barcode: a product's own barcode sells base units, a pack barcode
 *  sells one pack. Returns null when nothing matches. */
export function matchBarcode(products: any[], code: string): { product: any; unit: UnitKey } | null {
  const c = String(code ?? '').trim();
  if (!c) return null;
  for (const p of products) {
    const pack = packOf(p);
    if (pack?.barcode && pack.barcode === c) return { product: p, unit: 'pack' };
    if (String(p.barcode ?? '').trim() === c) return { product: p, unit: 'base' };
  }
  return null;
}
