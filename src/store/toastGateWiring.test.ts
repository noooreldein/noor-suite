import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

/* The wiring, not just the gate: the store, the gate and the toast sink are exercised through
 * the same path a screen uses. `add` is the call AccountingPage makes, and the toast beside it
 * is the one the screen shows before the server has answered. The network is the only thing
 * stubbed, because the behaviour under test is what the reader is told, not what Postgres says. */

let writeResult: boolean = true;
let refusal: string | null = null;

vi.mock('../lib/backend', async (importOriginal) => {
  const real: any = await importOriginal();
  return {
    ...real,
    getMode: () => 'cloud',
    upsert: () => Promise.resolve(writeResult),
    remove: () => Promise.resolve(true),
    lastRefusal: () => refusal,
  };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { AppStoreProvider, useStore } from './AppStore';

const seedFn = () => ({ products: [], partners: [], invoices: [], leads: [], employees: [], attendance: [], tasks: [], ledger: [], purchaseOrders: [], notifications: [], stockMoves: [], shifts: [], branches: [], accounts: [], journals: [], payments: [], companySettings: [], payrollRuns: [], advances: [], leaves: [], activity: [], workOrders: [], quotations: [], projects: [], files: [], reminders: [], analysisRuns: [], blueprints: [], services: [], settings: { companyName: 'شركة', currency: 'ج.م', vatRate: 14, lang: 'ar', theme: 'light' }, meta: { version: 2 } } as any);

const mount = async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  let store: any = null;
  const Probe = () => { store = useStore(); return null; };
  await act(async () => {
    root.render(React.createElement(AppStoreProvider, { seedFn, children: React.createElement(Probe) }));
  });
  return { root, get: () => store };
};

const messages = (store: any) => store.toasts.map((t: any) => `${t.kind}:${t.msg}`);

describe('a screen is never told a write succeeded when it was refused', () => {
  beforeEach(() => { writeResult = true; refusal = null; localStorage.clear(); });

  it('a refused write shows the refusal and never the confirmation the screen claimed', async () => {
    writeResult = false;
    refusal = 'رقم الحساب مستخدم بالفعل في هذه الشركة — اختر رقمًا آخر';
    const { get } = await mount();
    await act(async () => {
      get().add('accounts', { code: '1101', name: 'العملاء' });
      get().toast('تم حفظ الحساب');
      await Promise.resolve();
      await Promise.resolve();
    });
    const shown = messages(get());
    expect(shown).toEqual(['err:رقم الحساب مستخدم بالفعل في هذه الشركة — اختر رقمًا آخر']);
    expect(shown.some((m: string) => m.includes('تم حفظ الحساب'))).toBe(false);
  });

  it('a write the server accepted shows the confirmation once, after it returns', async () => {
    writeResult = true;
    const { get } = await mount();
    await act(async () => {
      get().add('accounts', { code: '1102', name: 'النقدية' });
      get().toast('تم حفظ الحساب');
      expect(messages(get())).toEqual([]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(messages(get())).toEqual(['ok:تم حفظ الحساب']);
  });

  it('a refusal drops a confirmation another screen claimed in the same batch', async () => {
    writeResult = false;
    refusal = 'السجل موجود بالفعل — لا يمكن تكراره';
    const { get } = await mount();
    await act(async () => {
      get().add('accounts', { code: '1101', name: 'العملاء' });
      get().toast('تم حفظ الحساب');
      get().add('branches', { name: 'فرع طلخا' });
      get().toast('تم حفظ الفرع');
      await Promise.resolve();
      await Promise.resolve();
    });
    const shown = messages(get());
    expect(shown.filter((m: string) => m.startsWith('ok:'))).toEqual([]);
    expect(shown.some((m: string) => m.startsWith('err:'))).toBe(true);
  });
});
