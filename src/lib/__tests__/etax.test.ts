import { describe, it, expect } from 'vitest';
import { allocate, formatSerial, highestForYear, nextSerial, parseSerial } from '../etax/serial';
import { buildDocument, canonicalJson, documentHash, etaDateTime, round5 } from '../etax/document';
import type { EtaxLineInput } from '../etax/document';
import { sha256 } from '../hash';
import { canTransition, transition, event, verifyIntegrity, assertEditable } from '../etax/lifecycle';
import { validateDocument, validateIssuer } from '../etax/validate';
import { qrMatrix } from '../etax/qr';
import type { EtaxIssuer, EtaxRecord } from '../etax/types';

const issuer: EtaxIssuer = {
  type: 'B',
  id: '674859545',
  name: 'شركة النور للتجارة',
  branchId: '0',
  activityCode: '4620',
  address: { country: 'EG', governate: 'الدقهلية', regionCity: 'المنصورة', street: 'شارع الجيش', buildingNumber: '17' },
};

const lines: EtaxLineInput[] = [
  { description: 'لابتوب 15 بوصة', itemType: 'EGS', itemCode: 'EG-100200', unitType: 'EA', quantity: 2, unitPrice: 15000, taxRate: 14 },
  { description: 'شاشة 24 بوصة', itemType: 'EGS', itemCode: 'EG-100201', unitType: 'EA', quantity: 1, unitPrice: 6000, discount: 500, taxRate: 14 },
];

const buildDoc = () => buildDocument({
  issuer,
  receiver: { type: 'B', id: '10201020102', name: 'شركة المدى', address: { country: 'EG', governate: 'القاهرة', regionCity: 'مدينة نصر', street: 'عباس العقاد', buildingNumber: '5' } },
  lines,
  internalId: 'MAD-2026-000001',
  issuedAt: new Date('2026-12-11T10:00:00Z'),
});

describe('sequential numbering', () => {
  it('starts at one and increments without gaps', () => {
    const a = allocate('MAD', [], new Date('2026-12-11T10:00:00Z'));
    expect(a).toBe('MAD-2026-000001');
    const b = allocate('MAD', [a], new Date('2026-12-11T11:00:00Z'));
    expect(b).toBe('MAD-2026-000002');
  });

  it('never reuses a number even when one was cancelled', () => {
    const used = ['MAD-2026-000001', 'MAD-2026-000002', 'MAD-2026-000003'];
    expect(allocate('MAD', used, new Date('2026-12-11T12:00:00Z'))).toBe('MAD-2026-000004');
  });

  it('restarts the counter in a new year but keeps the serial unique', () => {
    const state = nextSerial('MAD', 2027, highestForYear(['MAD-2026-000007'], 2027));
    expect(formatSerial(state.prefix, state.year, state.last)).toBe('MAD-2027-000001');
  });

  it('parses a serial back into its parts', () => {
    expect(parseSerial('MAD-2026-000123')).toEqual({ prefix: 'MAD', year: 2026, last: 123 });
    expect(parseSerial('nonsense')).toBeNull();
  });
});

describe('the ETA invoice document', () => {
  it('computes line, tax and document totals the way the platform does', () => {
    const doc = buildDoc();
    const [first, second] = doc.invoiceLines;
    expect(first.salesTotal).toBe(30000);
    expect(first.taxableItems[0]).toMatchObject({ taxType: 'T1', rate: 14, amount: 4200 });
    expect(first.total).toBe(34200);
    expect(second.salesTotal).toBe(6000);
    expect(second.netTotal).toBe(5500);
    expect(second.total).toBe(6270);
    expect(doc.totalSalesAmount).toBe(36000);
    expect(doc.totalDiscountAmount).toBe(500);
    expect(doc.netAmount).toBe(35500);
    expect(doc.taxTotals).toEqual([{ taxType: 'T1', amount: 4970 }]);
    expect(doc.totalAmount).toBe(40470);
  });

  it('stamps the issue time in UTC without milliseconds', () => {
    const doc = buildDoc();
    expect(doc.dateTimeIssued).toBe('2026-12-11T10:00:00Z');
    expect(etaDateTime(new Date('2026-12-11T10:00:00.456Z'))).toBe('2026-12-11T10:00:00Z');
  });

  it('rounds to five decimals, like the ETA schema', () => {
    expect(round5(1.234567)).toBe(1.23457);
    expect(round5(0.1 + 0.2)).toBe(0.3);
  });

  it('hashes the same document to the same value whatever the key order', async () => {
    const doc = buildDoc();
    const reordered = Object.fromEntries(Object.entries(doc).reverse()) as typeof doc;
    expect(canonicalJson(doc)).toBe(canonicalJson(reordered));
    expect(await documentHash(doc)).toBe(await documentHash(reordered));
    expect(await documentHash(doc)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('leaves the signature out of the hash', async () => {
    const doc = buildDoc();
    const signed = { ...doc, signatures: [{ type: 'I' as const, value: 'CADES-BES' }] };
    expect(await documentHash(signed)).toBe(await documentHash(doc));
  });
});

describe('lifecycle and immutability', () => {
  const draft = (): EtaxRecord => ({
    status: 'draft', serial: 'MAD-2026-000001', internalId: 'MAD-2026-000001',
    document: buildDoc(), events: [event('created', 'مسودة')],
  });

  it('only walks the allowed edges', () => {
    expect(canTransition('draft', 'issued')).toBe(true);
    expect(canTransition('issued', 'draft')).toBe(false);
    expect(canTransition('sent', 'accepted')).toBe(true);
    expect(canTransition('rejected', 'issued')).toBe(false);
    expect(canTransition('cancelled', 'issued')).toBe(false);
  });

  it('freezes the document once issued', async () => {
    const rec = draft();
    const hash = await documentHash(rec.document);
    const issued = transition({ ...rec, contentHash: hash }, 'issued', { note: 'إصدار' });
    expect(issued.status).toBe('issued');
    expect(() => assertEditable(issued)).toThrow(/مش مسموح/);
    expect(await verifyIntegrity(issued)).toBe(true);
  });

  it('refuses an illegal jump with a readable reason', () => {
    const issued = transition({ ...draft(), contentHash: 'x' }, 'issued', { note: 'إصدار' });
    expect(() => transition(issued, 'accepted', { note: 'قبول' })).toThrow(/مش مسموح بالانتقال/);
  });

  it('insists on a reason before a document is marked rejected', () => {
    const issued = transition({ ...draft(), contentHash: 'x' }, 'issued', { note: 'إصدار' });
    const queued = transition(issued, 'queued', { note: 'للإرسال' });
    const sent = transition(queued, 'sent', { note: 'إرسال' });
    expect(() => transition(sent, 'rejected', { note: 'رفض' })).toThrow(/كود ورسالة الرفض/);
    const rejected = transition(sent, 'rejected', {
      note: 'رفض',
      patch: { rejection: { code: 'BadStructure', message: 'بنية غير صحيحة', at: new Date().toISOString() } },
    });
    expect(rejected.status).toBe('rejected');
    expect(rejected.rejection?.code).toBe('BadStructure');
  });

  it('keeps a full event trail', () => {
    let rec: EtaxRecord = { ...draft(), contentHash: 'x' };
    rec = transition(rec, 'issued', { note: 'إصدار' });
    rec = transition(rec, 'queued', { note: 'للإرسال' });
    expect(rec.events.map(e => e.kind)).toEqual(['created', 'issued', 'queued']);
  });

  it('detects a document that was edited after issue', async () => {
    const doc = buildDoc();
    const rec: EtaxRecord = { status: 'issued', serial: 'S', internalId: 'S', document: doc, contentHash: await documentHash(doc), events: [] };
    expect(await verifyIntegrity(rec)).toBe(true);
    const tampered: EtaxRecord = { ...rec, document: { ...doc, totalAmount: 1 } };
    expect(await verifyIntegrity(tampered)).toBe(false);
  });
});

describe('pre-issue validation', () => {
  it('passes a complete document', () => {
    expect(validateDocument(buildDoc(), new Date('2026-12-12T00:00:00Z'))).toEqual([]);
    expect(validateIssuer(issuer)).toEqual([]);
  });

  it('blocks a business buyer without a registration number', () => {
    const doc = buildDoc();
    const broken = { ...doc, receiver: { ...doc.receiver, id: '' } };
    expect(validateDocument(broken, new Date('2026-12-12T00:00:00Z')).map(i => i.code)).toContain('RECEIVER_ID');
  });

  it('blocks a unit the ETA table does not know', () => {
    const doc = buildDoc();
    doc.invoiceLines[0] = { ...doc.invoiceLines[0], unitType: 'XYZ' };
    expect(validateDocument(doc).map(i => i.code)).toContain('LINE_UNIT');
  });

  it('blocks an item without a code', () => {
    const doc = buildDoc();
    doc.invoiceLines[1] = { ...doc.invoiceLines[1], itemCode: '' };
    expect(validateDocument(doc).map(i => i.code)).toContain('LINE_ITEM_CODE');
  });

  it('blocks a total that does not add up', () => {
    const doc = buildDoc();
    doc.totalAmount = 1;
    expect(validateDocument(doc).map(i => i.code)).toContain('TOTAL_MISMATCH');
  });

  it('blocks an issue date in the future', () => {
    const doc = buildDoc();
    expect(validateDocument(doc, new Date('2026-12-11T09:00:00Z')).map(i => i.code)).toContain('DATE_FUTURE');
  });

  it('asks for the issuer registration before anything else', () => {
    expect(validateIssuer(undefined).map(i => i.code)).toContain('ISSUER_MISSING');
  });
});

describe('QR', () => {
  const fingerprint = async (text: string) => {
    const m = qrMatrix(text);
    const s = m.map(r => r.map(b => (b ? '1' : '0')).join('')).join('');
    return { size: m.length, hash: await sha256(s) };
  };

  it('encodes a short payload at version 1', async () => {
    expect(await fingerprint('MADAR')).toEqual({
      size: 21,
      hash: '8699e27e350874d2e05544de1c2015e31ff99a0ddeabcdf21c95a5235a7dd77f',
    });
  });

  it('grows to the version the payload needs', () => {
    expect(qrMatrix('a'.repeat(26)).length).toBe(25);
    expect(qrMatrix('a'.repeat(120)).length).toBe(45);
  });

  it('refuses a payload it cannot hold', () => {
    expect(() => qrMatrix('a'.repeat(400))).toThrow(/too long/);
  });
});
