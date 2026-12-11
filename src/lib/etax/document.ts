/** Builds the ETA invoice v1.0 JSON document, its hash and its QR content. */
import { sha256 } from '../hash';
import type {
  EtaxDocument, EtaxIssuer, EtaxLine, EtaxReceiver, EtaxTaxableItem, EtaxTaxTotal, EtaxValue,
} from './types';
import { ENVIRONMENTS } from './types';

export const DOC_VERSION = '1.0';

/** ETA allows 5 decimal digits on amounts. */
export function round5(n: number): number {
  return Math.round((Number(n) || 0) * 100000) / 100000;
}

/** UTC timestamp in the format the ETA API expects (no milliseconds). */
export function etaDateTime(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Deterministic JSON: keys sorted, no whitespace. The hash of a document must
 * not change because an object was built in a different order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export interface EtaxLineInput {
  description: string;
  itemType: 'EGS' | 'GS1';
  itemCode: string;
  unitType: string;
  quantity: number;
  /** unit price in EGP, tax excluded */
  unitPrice: number;
  /** line discount in EGP */
  discount?: number;
  /** VAT rate in percent, e.g. 14 */
  taxRate: number;
  taxType?: string;
  subType?: string;
  internalCode?: string;
}

export interface BuildInput {
  issuer: EtaxIssuer;
  receiver: EtaxReceiver;
  lines: EtaxLineInput[];
  internalId: string;
  issuedAt: Date;
  currency?: string;
  exchangeRate?: number;
}

export function buildLine(input: EtaxLineInput): EtaxLine {
  const currency = 'EGP';
  const unitValue: EtaxValue = { currencySold: currency, amountEGP: round5(input.unitPrice) };
  const salesTotal = round5(input.quantity * input.unitPrice);
  const discountAmount = round5(Math.min(input.discount ?? 0, salesTotal));
  const netTotal = round5(salesTotal - discountAmount);
  const rate = Number(input.taxRate) || 0;
  const taxableItems: EtaxTaxableItem[] = [];
  if (rate > 0 || input.subType) {
    taxableItems.push({
      taxType: input.taxType ?? 'T1',
      amount: round5((netTotal * rate) / 100),
      rate,
      ...(input.subType ? { subType: input.subType } : {}),
    });
  }
  const tax = taxableItems.reduce((s, t) => s + t.amount, 0);
  return {
    description: input.description,
    itemType: input.itemType,
    itemCode: input.itemCode,
    unitType: input.unitType,
    quantity: round5(input.quantity),
    unitValue,
    salesTotal,
    total: round5(netTotal + tax),
    netTotal,
    ...(discountAmount > 0 ? { discount: { amount: discountAmount } } : {}),
    taxableItems,
    ...(input.internalCode ? { internalCode: input.internalCode } : {}),
  };
}

export function buildDocument(input: BuildInput): EtaxDocument {
  const lines = input.lines.map(buildLine);
  const totalSalesAmount = round5(lines.reduce((s, l) => s + l.salesTotal, 0));
  const totalDiscountAmount = round5(lines.reduce((s, l) => s + (l.discount?.amount ?? 0), 0));
  const netAmount = round5(totalSalesAmount - totalDiscountAmount);
  const byType = new Map<string, number>();
  for (const line of lines) {
    for (const tax of line.taxableItems) {
      byType.set(tax.taxType, round5((byType.get(tax.taxType) ?? 0) + tax.amount));
    }
  }
  const taxTotals: EtaxTaxTotal[] = [...byType.entries()].map(([taxType, amount]) => ({ taxType, amount }));
  const totalAmount = round5(netAmount + taxTotals.reduce((s, t) => s + t.amount, 0));

  return {
    issuer: {
      type: 'B',
      id: input.issuer.id,
      name: input.issuer.name,
      address: { ...input.issuer.address, branchId: input.issuer.branchId },
    },
    receiver: input.receiver,
    documentType: 'i',
    documentTypeVersion: DOC_VERSION,
    dateTimeIssued: etaDateTime(input.issuedAt),
    taxpayerActivityCode: input.issuer.activityCode,
    internalId: input.internalId,
    invoiceLines: lines,
    totalSalesAmount,
    totalDiscountAmount,
    netAmount,
    taxTotals,
    totalItemsDiscountAmount: round5(lines.reduce((s, l) => s + (l.itemsDiscount ?? 0), 0)),
    totalAmount,
  };
}

/** SHA-256 over the canonical document, signatures excluded (ETA signs the same way). */
export async function documentHash(doc: EtaxDocument): Promise<string> {
  const { signatures, ...rest } = doc;
  void signatures;
  return sha256(canonicalJson(rest));
}

/**
 * QR content for a receipt (B2C), exactly as the ETA receipt-issuance guide
 * describes it: portal link, then total and issuer registration number.
 */
export function receiptQrContent(opts: {
  environment: keyof typeof ENVIRONMENTS;
  uuid: string;
  issuedAt: Date;
  total: number;
  issuerRin: string;
}): string {
  const portal = ENVIRONMENTS[opts.environment].portal;
  const stamp = opts.issuedAt.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:00Z$/, 'Z');
  return `${portal}/receipts/search/${opts.uuid}/share/${stamp}#Total:${opts.total.toFixed(3)},IssuerRIN:${opts.issuerRin}`;
}

/**
 * QR content for an invoice (B2B). ETA publishes a QR template for receipts
 * only; the invoice printout carries the UUID and the long id. Until ETA
 * publishes an invoice template we encode the same three facts so a scan
 * identifies the document, and the printout prints the UUID in text too.
 */
export function invoiceQrContent(opts: {
  environment: keyof typeof ENVIRONMENTS;
  uuid: string;
  total: number;
  issuerRin: string;
}): string {
  const portal = ENVIRONMENTS[opts.environment].portal;
  return `${portal}/documents/search/${opts.uuid}#Total:${opts.total.toFixed(3)},IssuerRIN:${opts.issuerRin}`;
}
