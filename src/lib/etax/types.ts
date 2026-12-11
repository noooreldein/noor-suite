/** ETA e-invoice document model (invoice v1.0) plus the app-side lifecycle. */

export type EtaxDocType = 'i' | 'c' | 'd'; // invoice | credit note | debit note
export type EtaxStatus = 'draft' | 'issued' | 'queued' | 'sent' | 'accepted' | 'rejected' | 'cancelled';
export type ReceiverType = 'B' | 'P' | 'F';

export interface EtaxAddress {
  country: string;
  governate: string;
  regionCity: string;
  street: string;
  buildingNumber: string;
  postalCode?: string;
  floor?: string;
  room?: string;
  landmark?: string;
  additionalInformation?: string;
}

/** The taxpayer's own registration data — comes from the ETA profile, not from us. */
export interface EtaxIssuer {
  type: 'B';
  /** رقم التسجيل الضريبي */
  id: string;
  name: string;
  /** كود الفرع المسجل بالمصلحة */
  branchId: string;
  /** كود النشاط الضريبي */
  activityCode: string;
  address: EtaxAddress;
}

export interface EtaxReceiver {
  type: ReceiverType;
  id?: string;
  name?: string;
  address?: EtaxAddress;
}

export interface EtaxValue {
  currencySold: string;
  amountEGP: number;
  amountSold?: number;
  currencyExchangeRate?: number;
}

export interface EtaxDiscount { rate?: number; amount: number }

export interface EtaxTaxableItem {
  taxType: string;
  amount: number;
  subType?: string;
  rate: number;
}

export interface EtaxLine {
  description: string;
  itemType: 'EGS' | 'GS1';
  itemCode: string;
  unitType: string;
  quantity: number;
  unitValue: EtaxValue;
  salesTotal: number;
  total: number;
  netTotal: number;
  discount?: EtaxDiscount;
  itemsDiscount?: number;
  taxableItems: EtaxTaxableItem[];
  internalCode?: string;
}

export interface EtaxTaxTotal { taxType: string; amount: number }

export interface EtaxSignature { type: 'I' | 'S'; value: string }

/** The exact JSON the ETA API expects for document type `i` version `1.0`. */
export interface EtaxDocument {
  issuer: { type: 'B'; id: string; name: string; address: EtaxAddress & { branchId: string } };
  receiver: EtaxReceiver;
  documentType: EtaxDocType;
  documentTypeVersion: string;
  dateTimeIssued: string;
  taxpayerActivityCode: string;
  internalId: string;
  invoiceLines: EtaxLine[];
  totalSalesAmount: number;
  totalDiscountAmount: number;
  netAmount: number;
  taxTotals: EtaxTaxTotal[];
  totalItemsDiscountAmount: number;
  totalAmount: number;
  signatures?: EtaxSignature[];
  /** our own additions, kept out of the signed payload */
  extraDiscountAmount?: number;
}

export interface EtaxEvent {
  at: string;
  kind: 'created' | 'issued' | 'queued' | 'sent' | 'accepted' | 'rejected' | 'cancelled' | 'print' | 'note';
  note: string;
  by?: string;
}

export interface EtaxRejection { code: string; message: string; at: string }
export interface EtaxCancellation { reason: string; at: string; by?: string }

/**
 * Everything the app keeps about one e-invoice. Once `status` leaves `draft`
 * the document, its serial and its hash are frozen — see lifecycle.ts.
 */
export interface EtaxRecord {
  status: EtaxStatus;
  serial: string;
  internalId: string;
  issuedAt?: string;
  /** canonical hash of the document without signatures — the immutability proof */
  contentHash?: string;
  /** hash of the previously issued document from the same issuer+branch */
  previousHash?: string;
  /** UUID assigned by ETA on submission */
  uuid?: string;
  longId?: string;
  submissionId?: string;
  document: EtaxDocument;
  events: EtaxEvent[];
  rejection?: EtaxRejection;
  cancellation?: EtaxCancellation;
}

/** The taxpayer's setup for the e-invoice system, stored in app settings. */
export interface EtaxSettings {
  issuer?: EtaxIssuer;
  /** portal base URL — production or the pre-production sandbox */
  environment: 'preprod' | 'prod';
  serialPrefix: string;
  /** live submission stays off until the e-seal and the ERP registration exist */
  liveSubmissionEnabled: boolean;
  /** registration checklist the user ticks as the ETA side progresses */
  registered: Record<string, boolean>;
}

export const ENVIRONMENTS = {
  preprod: {
    label: 'بيئة التجربة (PreProd)',
    portal: 'https://preprod.invoicing.eta.gov.eg',
    api: 'https://api.preprod.invoicing.eta.gov.eg',
    identity: 'https://id.preprod.eta.gov.eg',
    profile: 'https://profile.preprod.eta.gov.eg',
  },
  prod: {
    label: 'بيئة التشغيل (Production)',
    portal: 'https://invoicing.eta.gov.eg',
    api: 'https://api.invoicing.eta.gov.eg',
    identity: 'https://id.eta.gov.eg',
    profile: 'https://profile.eta.gov.eg',
  },
} as const;
