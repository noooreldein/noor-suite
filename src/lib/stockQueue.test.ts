import { describe, expect, it, beforeEach } from 'vitest';
import { enqueue, loadQueue, markAttempt, removeQueued, isStuck, STOCK_QUEUE_KEY, MAX_ATTEMPTS } from './stockQueue';

/** A store that behaves like localStorage, so a "reload" is just a second read of it. */
function fakeStore() {
  const data: Record<string, string> = {};
  return { data, getItem: (k: string) => (k in data ? data[k] : null), setItem: (k: string, v: string) => { data[k] = v; } };
}

describe('the stock-document queue', () => {
  let s: ReturnType<typeof fakeStore>;
  beforeEach(() => { s = fakeStore(); });

  const doc = { id: 'prt_abc', orderId: 'po_1', date: '2026-12-14', lines: [{ orderLineId: 'L1', qty: 3 }] };

  it('keeps the document id it was born with, across a reload', () => {
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    // a reload is another read of the same storage: the id is the same one
    const afterReload = loadQueue(s);
    expect(afterReload).toHaveLength(1);
    expect(afterReload[0].id).toBe('prt_abc');
    expect(afterReload[0].doc.lines[0].qty).toBe(3);
  });

  it('does not duplicate an entry that is queued twice', () => {
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    expect(loadQueue(s)).toHaveLength(1);
  });

  it('keeps the reason and counts attempts without dropping the entry', () => {
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    markAttempt(doc.id, 'الخادم رفض المرتجع', s);
    const [entry] = loadQueue(s);
    expect(entry.attempts).toBe(1);
    expect(entry.lastError).toContain('رفض');
  });

  it('ends: after the last attempt it is stuck and still listed', () => {
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    for (let i = 0; i < MAX_ATTEMPTS; i++) markAttempt(doc.id, 'مرفوض', s);
    const [entry] = loadQueue(s);
    expect(isStuck(entry)).toBe(true);
    expect(entry.lastError).toBe('مرفوض');
  });

  it('leaves the queue when it finally succeeds', () => {
    enqueue({ id: doc.id, kind: 'return', orderId: 'po_1', doc }, s);
    removeQueued(doc.id, s);
    expect(loadQueue(s)).toHaveLength(0);
  });

  it('survives garbage in storage instead of throwing', () => {
    s.setItem(STOCK_QUEUE_KEY, 'not json');
    expect(loadQueue(s)).toEqual([]);
  });
});
