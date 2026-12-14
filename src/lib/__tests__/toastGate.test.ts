import { describe, it, expect } from 'vitest';
import { createToastGate } from '../toastGate';

const make = (cloud = true, refusal: string | null = 'رقم الحساب مستخدم بالفعل') => {
  const shown: string[] = [];
  const gate = createToastGate({
    show: (m, k) => shown.push(`${k}:${m}`),
    isCloud: () => cloud,
    refusal: () => refusal,
  });
  return { gate, shown };
};

describe('a success toast waits for the write it describes', () => {
  it('holds the confirmation until the write returns, then shows it', () => {
    const { gate, shown } = make();
    gate.begin();
    gate.toast('تم حفظ الحساب');
    expect(shown).toEqual([]);
    gate.settle(true);
    expect(shown).toEqual(['ok:تم حفظ الحساب']);
  });

  it('drops the confirmation when the write was refused, and shows the refusal instead', () => {
    const { gate, shown } = make();
    gate.begin();
    gate.toast('تم حفظ الحساب');
    gate.settle(false);
    expect(shown).toEqual(['err:رقم الحساب مستخدم بالفعل']);
    expect(gate.pending()).toBe(0);
  });

  it('releases only when the last write of the batch settles', () => {
    const { gate, shown } = make();
    gate.begin(); gate.begin();
    gate.toast('تم حفظ الحساب');
    gate.settle(true);
    expect(shown).toEqual([]);
    gate.settle(true);
    expect(shown).toEqual(['ok:تم حفظ الحساب']);
  });

  it('never holds an error: a refusal is news even while another write runs', () => {
    const { gate, shown } = make();
    gate.begin();
    gate.toast('تعذر الحفظ', 'err');
    expect(shown).toEqual(['err:تعذر الحفظ']);
  });

  it('does not hold anything when there is no server to wait for', () => {
    const { gate, shown } = make(false);
    gate.begin();
    gate.toast('تم الحفظ');
    expect(shown).toEqual(['ok:تم الحفظ']);
  });

  it('one refused write in a batch drops every confirmation claimed in it', () => {
    const { gate, shown } = make();
    gate.begin(); gate.begin();
    gate.toast('تم حفظ الحساب');
    gate.toast('تم حفظ القيد');
    gate.settle(false);
    gate.settle(true);
    expect(shown).toEqual(['err:رقم الحساب مستخدم بالفعل']);
  });
});
