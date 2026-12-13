/**
 * Who may print a document that calls itself a tax invoice.
 *
 * An Egyptian tax invoice carries the seller's tax registration number. A document without
 * one is not a tax invoice whatever its heading says, and printing it is the lie — not the
 * missing field. So the rule lives here, in one place, and every print path asks it: no
 * seller number, no tax invoice.
 *
 * The number is the one the company records in its settings; the e-invoice issuer settings
 * are accepted too, because that is where it lived before there was a field for it.
 */
export interface IssuerLike {
  taxId?: string;
  etax?: { issuer?: { id?: string } } | null;
}

/** The seller's registration number, or '' when the company has not recorded one. */
export function sellerTaxId(settings: IssuerLike | null | undefined): string {
  const direct = String(settings?.taxId ?? '').trim();
  if (direct) return direct;
  return String(settings?.etax?.issuer?.id ?? '').trim();
}

/** May this company print a tax invoice at all, and why not when it may not. */
export function taxInvoiceGate(settings: IssuerLike | null | undefined): { ok: boolean; reason: string } {
  if (sellerTaxId(settings)) return { ok: true, reason: '' };
  return {
    ok: false,
    // no «or print a non-tax document»: the product has no such option, and a sentence that
    // offers one is the instruction-that-leads-nowhere defect again
    reason: 'مينفعش نطبع فاتورة ضريبية بدون الرقم الضريبي للشركة — أضفه من الإعدادات ← بيانات الشركة',
  };
}
