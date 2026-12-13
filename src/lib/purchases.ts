/** Purchase-order approval rules.
 *
 * A company can set a limit above which a purchase order may not go to the
 * supplier until a manager (or the owner) approves it. Below the limit nothing
 * changes: the order is placed as before. A limit of 0 — or no setting at all,
 * which is what every existing company has — means no approval step.
 */
export const PO_APPROVAL_STATUS = 'awaiting_approval';

/** The company's limit, read from its settings row. Never negative, never NaN. */
export function poLimitOf(row: any): number {
  const n = Number(row?.poApprovalLimit ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Does this order need a manager's approval before it can proceed? */
export function poNeedsApproval(total: number, limit: number): boolean {
  const t = Number(total) || 0;
  const l = Number(limit) || 0;
  return l > 0 && t > l;
}

/** The status an order should carry after it is saved or sent.
 *  Received and cancelled orders keep their status; everything else is
 *  re-evaluated against the current limit, so raising a total above the limit
 *  sends the order back for approval. */
export function poStatusFor(total: number, limit: number, current?: string): string {
  if (current === 'received' || current === 'cancelled') return current;
  return poNeedsApproval(total, limit) ? PO_APPROVAL_STATUS : 'ordered';
}

/** Who may approve. Owners and managers only. */
export const PO_APPROVER_ROLES = ['owner', 'manager'];

/** The status of an order, derived from what its lines have actually received.
 *
 * The order used to be marked received by whoever pressed the button, so an order shipped in
 * part read «تم الاستلام» while a line was short — the same lie as a till printing «مطابق»
 * for a drawer nobody counted. This is the one place that answers it, and the database
 * computes the same thing in ns_purchase_order_receipt_status.
 */
export type ReceiptStatus = 'ordered' | 'partially_received' | 'received';

export function receiptStatus(items: { qty: number; receivedQty?: number }[]): ReceiptStatus {
  const lines = items ?? [];
  if (!lines.length) return 'ordered';
  const received = (l: { qty: number; receivedQty?: number }) => Number(l.receivedQty) || 0;
  if (lines.every(l => received(l) >= Number(l.qty))) return 'received';
  if (lines.some(l => received(l) > 0)) return 'partially_received';
  return 'ordered';
}

/** What a line still owes, which is the only number a person can act on. */
export function outstandingOf(line: { qty: number; receivedQty?: number }): number {
  return Math.max(0, (Number(line.qty) || 0) - (Number(line.receivedQty) || 0));
}
