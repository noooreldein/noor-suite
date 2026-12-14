/** A success toast is the report of a result, never a prediction of one.
 *
 *  Screens say «تم حفظ الحساب» the moment the button is pressed, before the server has
 *  answered, so a refused write produced a confirmation and a refusal together and the reader
 *  believes the first one — the reassuring one, and the wrong one.
 *
 *  Rather than ask forty-nine call sites to await their own writes, this holds success toasts
 *  while a write is in flight: released when the writes settle, dropped when any of them was
 *  refused, in which case only the refusal is shown. Errors never wait — a refusal is news
 *  whether or not something else is still running.
 *
 *  Pure and injectable so the behaviour can be tested without a browser: `show` is the sink,
 *  `isCloud` says whether writes go to a server at all (a local-only app has nothing to wait
 *  for), and the caller owns the write counter through begin/settle.
 */
export type ToastKind = 'ok' | 'err';
export interface Held { msg: string; kind: ToastKind }

export function createToastGate(opts: {
  show: (msg: string, kind: ToastKind) => void;
  isCloud: () => boolean;
  refusal?: () => string | null;
  fallback?: string;
}) {
  const { show, isCloud, refusal, fallback = 'تعذر الحفظ — لم يصل للخادم' } = opts;
  let inflight = 0;
  let held: Held[] = [];

  return {
    /** What a screen calls instead of the raw sink. */
    toast(msg: string, kind: ToastKind = 'ok') {
      if (isCloud() && kind === 'ok' && inflight > 0) { held.push({ msg, kind }); return; }
      show(msg, kind);
    },
    begin() { inflight += 1; },
    /** A write settled. `ok === false` means the batch is not confirmed. */
    settle(ok: boolean) {
      inflight = Math.max(0, inflight - 1);
      if (!ok) {
        held = [];
        show(refusal?.() ?? fallback, 'err');
        return;
      }
      if (inflight === 0 && held.length) {
        const out = held;
        held = [];
        for (const t of out) show(t.msg, t.kind);
      }
    },
    /** What is waiting, for tests and diagnostics. */
    pending() { return held.length; },
    inflight() { return inflight; },
  };
}
