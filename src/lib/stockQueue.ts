/**
 * The queue for stock documents that could not reach the server.
 *
 * A receipt or a return is a document with an id minted when the person acted. If the call
 * fails, the document is kept here — with that id, not a new one — so replaying it after a
 * reload is the same call, and the server's duplicate answer protects the stock from being
 * moved twice. Minting a fresh id at replay time would lose that protection exactly when it
 * is needed.
 *
 * And the queue ends. A write that keeps being refused is a person's problem, not a loop's:
 * after MAX_ATTEMPTS the entry is marked stuck, stays in the list with its reason, and is
 * shown on the screen rather than retried forever in the background.
 */
export interface QueuedStockDoc {
  /** the document id, minted once and never regenerated */
  id: string;
  kind: 'receipt' | 'return' | 'payment';
  orderId: string;
  doc: Record<string, any>;
  attempts: number;
  lastError?: string;
  firstQueuedAt: string;
}

export const STOCK_QUEUE_KEY = 'noor-stock-queue-v1';
export const MAX_ATTEMPTS = 5;

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };

const memory: Record<string, string> = {};
const fallback: Store = {
  getItem: (k) => (k in memory ? memory[k] : null),
  setItem: (k, v) => { memory[k] = v; },
};

const store = (): Store => (typeof localStorage !== 'undefined' ? localStorage : fallback);

export function loadQueue(s: Store = store()): QueuedStockDoc[] {
  try {
    const raw = s.getItem(STOCK_QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((e: any) => e && e.id && e.doc) : [];
  } catch {
    return [];
  }
}

export function saveQueue(list: QueuedStockDoc[], s: Store = store()): void {
  s.setItem(STOCK_QUEUE_KEY, JSON.stringify(list));
}

/** Add a document that could not be sent. The id comes from the document, never from here. */
export function enqueue(entry: { id: string; kind: 'receipt' | 'return' | 'payment'; orderId: string; doc: Record<string, any> }, s: Store = store()): QueuedStockDoc[] {
  const list = loadQueue(s).filter(e => e.id !== entry.id);
  const existing = loadQueue(s).find(e => e.id === entry.id);
  list.push({ ...entry, attempts: existing?.attempts ?? 0, lastError: existing?.lastError, firstQueuedAt: existing?.firstQueuedAt ?? new Date().toISOString() });
  saveQueue(list, s);
  return list;
}

/** Count an attempt and keep the reason. The entry is not dropped when it gets stuck. */
export function markAttempt(id: string, error: string, s: Store = store()): QueuedStockDoc[] {
  const list = loadQueue(s).map(e => e.id === id ? { ...e, attempts: e.attempts + 1, lastError: error } : e);
  saveQueue(list, s);
  return list;
}

export function removeQueued(id: string, s: Store = store()): QueuedStockDoc[] {
  const list = loadQueue(s).filter(e => e.id !== id);
  saveQueue(list, s);
  return list;
}

/** Stuck: out of attempts. It stays in the queue, with its reason, for a person to deal with. */
export const isStuck = (e: QueuedStockDoc): boolean => e.attempts >= MAX_ATTEMPTS;
