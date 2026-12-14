/** What is on the shelf, computed from the movements that put it there.
 *
 *  `products.stock` is a number a screen has to trust. Every path that moves stock writes a
 *  row into `stockMoves` and then patches the product, so the two can disagree the moment one
 *  write succeeds and the other does not - and the screen shows whichever the patch said, with
 *  no way for a reader to notice. A sale that recorded its movement and then failed to patch the
 *  product leaves a shelf figure that is wrong and looks authoritative.
 *
 *  So the shelf figure is the sum of the movements, on read, the same way an invoice total is
 *  the sum of its lines. A product with no movements at all is a legacy row: there is nothing to
 *  derive from, so its stored number is the only truth it has and `source` says so.
 *
 *  The opening count is a movement too. A shop that starts with 40 units has a movement of 40
 *  behind it, written once by the seed or by the import, so the sum is complete from the first
 *  day rather than starting at zero and treating the shelf as unexplained.
 */
const round2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

export interface StockFigure {
  qty: number;
  source: 'moves' | 'stored';
  /** stored - derived: the size of the disagreement a screen would otherwise hide. */
  drift: number;
}

export function stockFromMoves(product: any, moves: any[]): StockFigure {
  const stored = round2(Number(product?.stock) || 0);
  const id = product?.id;
  if (!id) return { qty: stored, source: 'stored', drift: 0 };
  const rows = (moves ?? []).filter((m: any) => m && m.productId === id && Number.isFinite(Number(m.delta)));
  if (!rows.length) return { qty: stored, source: 'stored', drift: 0 };
  const qty = round2(rows.reduce((s: number, m: any) => s + Number(m.delta), 0));
  return { qty, source: 'moves', drift: round2(stored - qty) };
}

/** The whole shelf's value, from the movements rather than from the patched field. */
export function stockValueFromMoves(products: any[], moves: any[]): number {
  return round2((products ?? []).reduce((s: number, p: any) => s + stockFromMoves(p, moves).qty * (Number(p?.cost) || 0), 0));
}

/** Products at or under their reorder point, measured on the derived figure. */
export function lowStockFromMoves(products: any[], moves: any[]): any[] {
  return (products ?? []).filter((p: any) => stockFromMoves(p, moves).qty <= (Number(p?.minStock) || 0));
}

/** The shelf in one branch, from the movements recorded against that branch. */
export function branchStockFromMoves(product: any, moves: any[], branchId: string): number {
  const id = product?.id;
  if (!id) return 0;
  return round2((moves ?? [])
    .filter((m: any) => m && m.productId === id && Number.isFinite(Number(m.delta)) && (m.branch ?? 'main') === branchId)
    .reduce((s: number, m: any) => s + Number(m.delta), 0));
}
