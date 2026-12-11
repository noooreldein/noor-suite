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
