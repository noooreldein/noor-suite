/**
 * The state machine of an e-invoice and the immutability rule that goes with it.
 *
 * Draft is the only editable state. The moment a document is issued its content
 * is frozen: the canonical hash is stored next to it and every later transition
 * only appends an event. That is what makes a printed copy and the stored copy
 * the same document.
 */
import { documentHash } from './document';
import type { EtaxEvent, EtaxRecord, EtaxStatus } from './types';

export const STATUS_LABEL: Record<EtaxStatus, string> = {
  draft: 'مسودة',
  issued: 'صادرة',
  queued: 'في قائمة الإرسال',
  sent: 'مرسلة للمصلحة',
  accepted: 'مقبولة',
  rejected: 'مرفوضة',
  cancelled: 'ملغاة',
};

export const STATUS_TONE: Record<EtaxStatus, 'gray' | 'blue' | 'amber' | 'green' | 'red'> = {
  draft: 'gray',
  issued: 'blue',
  queued: 'amber',
  sent: 'amber',
  accepted: 'green',
  rejected: 'red',
  cancelled: 'gray',
};

const TRANSITIONS: Record<EtaxStatus, EtaxStatus[]> = {
  draft: ['issued', 'cancelled'],
  issued: ['queued', 'cancelled'],
  queued: ['sent', 'cancelled'],
  sent: ['accepted', 'rejected'],
  accepted: ['cancelled'],
  rejected: [],
  cancelled: [],
};

export function canTransition(from: EtaxStatus, to: EtaxStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** Issued documents are frozen; only the event log may grow. */
export function isFrozen(record: Pick<EtaxRecord, 'status'>): boolean {
  return record.status !== 'draft';
}

export function assertEditable(record: Pick<EtaxRecord, 'status'>): void {
  if (isFrozen(record)) {
    throw new Error(`الفاتورة ${STATUS_LABEL[record.status]} — مش مسموح بتعديل بياناتها بعد الإصدار`);
  }
}

export function event(kind: EtaxEvent['kind'], note: string, at = new Date(), by?: string): EtaxEvent {
  return { kind, note, at: at.toISOString(), ...(by ? { by } : {}) };
}

/** Move a record to a new state, or throw with the reason. */
export function transition(
  record: EtaxRecord,
  to: EtaxStatus,
  opts: { note: string; at?: Date; by?: string; patch?: Partial<EtaxRecord> } = { note: '' },
): EtaxRecord {
  if (!canTransition(record.status, to)) {
    throw new Error(`مش مسموح بالانتقال من «${STATUS_LABEL[record.status]}» إلى «${STATUS_LABEL[to]}»`);
  }
  if (to === 'rejected' && !opts.patch?.rejection) {
    throw new Error('لازم تسجل كود ورسالة الرفض من المصلحة');
  }
  if (to === 'cancelled' && !opts.patch?.cancellation?.reason) {
    throw new Error('لازم تكتب سبب الإلغاء');
  }
  const at = opts.at ?? new Date();
  return {
    ...record,
    ...(opts.patch ?? {}),
    status: to,
    events: [...record.events, event(to === 'draft' ? 'note' : to, opts.note, at, opts.by)],
  };
}

/** Recompute the stored hash and compare — catches any edit made behind our back. */
export async function verifyIntegrity(record: EtaxRecord): Promise<boolean> {
  if (!record.contentHash) return record.status === 'draft';
  const hash = await documentHash(record.document);
  return hash === record.contentHash;
}
