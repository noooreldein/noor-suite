/**
 * Builds one company with years of real history, so every screen has something
 * true in it and the reports add up.
 *
 *   BASE=http://127.0.0.1:8088 ANON_KEY=... node scripts/demo-company.mjs
 *
 * The numbers are generated once, in memory, from a seeded random source, so a
 * rerun produces the same company.
 *
 * This company is what a customer opens. Nothing a test, a probe or a debugging
 * session writes may reach it: if you need a row to prove something, make it in
 * a throwaway company and delete that company, or clean up after the test the
 * way tests/e2e/invoice-flow.mjs does. Every journal entry balances, stock never
 * goes negative, and an invoice's collected amount never exceeds its total.
 */
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const ANON = process.env.ANON_KEY || '';
const EMAIL = process.env.DEMO_EMAIL || `demo_${Date.now().toString(36)}@madar.demo`;
const PASSWORD = process.env.DEMO_PASSWORD || 'Demo12345!';
const COMPANY = process.env.DEMO_COMPANY || 'شركة النيل للتجارة والتوزيع';
const MONTHS = Number(process.env.DEMO_MONTHS || 30);

// ---- deterministic randomness -------------------------------------------
let seed = 20260101;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = a => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const money = n => Math.round(n * 100) / 100;
const id = p => p + '_' + crypto.randomBytes(6).toString('hex');
const iso = d => d.toISOString().slice(0, 10);

// ---- api ----------------------------------------------------------------
let TOKEN = '', UID = '';
async function call(path, body, method = 'POST', token = TOKEN, prefer = '') {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${token}`, ...(prefer ? { prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
async function bulk(table, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    await call(`/rest/v1/${table}`, rows.slice(i, i + 200));
  }
}

// ---- the company --------------------------------------------------------
const CUSTOMERS = ['مؤسسة الدلتا للتجارة','شركة النيل للأدوية','مكتبة المستقبل','صيدلية الشفاء','مطاعم الذوق','مدارس الأفق','شركة الأمل للبلاستيك','معرض النور','مؤسسة الصفا','شركة الوفاء','مركز الرياضة','مخبز السنابل','شركة الحرية','معمل الدقة','مؤسسة الجيل','شركة التقنية الحديثة','متاجر الواحة','مؤسسة النخيل','شركة السلام','مصنع الشرق'];
const SUPPLIERS = ['شركة النيل للتوريدات','Tech Import Co.','المصرية للكيماويات','مؤسسة الرواد','شركة الأمانة','مجموعة الفجر','بيت الأدوات','شركة النور للورق','الشرق للتغليف','مؤسسة الرياض','شركة الجيزة','تريد لاين','الوطنية للمستلزمات','شركة الهرم','مؤسسة النهضة'];
const CATEGORIES = ['إلكترونيات','ملحقات','قطع غيار','ورق وطباعة','مستلزمات مكتبية','تغليف'];
const PRODUCT_NAMES = ['لابتوب Dell i7','شاشة Samsung 24','كيبورد ميكانيكي','ماوس لاسلكي','سماعة رأس Pro','هارد SSD 1TB','كبل HDMI 2م','حبر طابعة HP','طابعة ليزر Canon','راوتر TP-Link','شاشة LG 27','جهاز عرض Epson','بطارية لابتوب','قاعدة تبريد','ويب كام HD','حافظة لابتوب','ماوس باد','شاحن USB-C','رام DDR4 16GB','معجون حراري','ورق A4 رزمة','ورق A3 رزمة','أظرف أبيض','دفتر تحضير','أقلام جاف','كرتون تغليف صغير','كرتون تغليف كبير','شرينك حراري','لاصق شفاف','مقص مكتبي','دباسة كبيرة','ملف حافظات','سلك نحاس 1مم','سلك نحاس 2مم','لمبة LED 12واط','كشاف طوارئ','مفتاح كهربائي','فيشة ثلاثية','قابس صناعي','شريط لحام'];
const EMPLOYEES = ['سارة محمود','يوسف عادل','مريم خالد','حسن علي','نورا سمير','أحمد فتحي','منى إبراهيم','خالد رمضان','هدى مصطفى','طارق سعيد','رنا يوسف','عمرو جمال'];

const out = { org: 'org_' + crypto.randomBytes(8).toString('hex'), accounts: [], products: [], partners: [], invoices: [], journals: [], stockMoves: [], employees: [], payrollRuns: [], activity: [], branches: [], leads: [], tasks: [], workOrders: [] };

// the same chart the app ships with, so the statements have something to name
const COA = [
  ['1','الأصول','asset',null,true],['11','الأصول المتداولة','asset','1',true],
  ['1101','الصندوق (نقدية)','asset','11'],['1102','البنك / بطاقات','asset','11'],
  ['1103','المخزون','asset','11'],['1104','العملاء (مدينون)','asset','11'],['1105','سلف الموظفين','asset','11'],
  ['12','الأصول الثابتة','asset','1',true],['1201','أثاث ومفروشات','asset','12'],['1202','أجهزة ومعدات','asset','12'],
  ['2','الخصوم','liability',null,true],['2101','الموردون (دائنون)','liability','2'],
  ['2102','ضريبة القيمة المضافة','liability','2'],['2103','قروض','liability','2'],
  ['3','حقوق الملكية','equity',null,true],['3101','رأس المال','equity','3'],['3102','أرباح مرحلة','equity','3'],
  ['4','الإيرادات','revenue',null,true],['4101','المبيعات','revenue','4'],['4102','إيرادات أخرى','revenue','4'],
  ['5','المصروفات','expense',null,true],['5101','تكلفة المبيعات','expense','5'],
  ['5201','الرواتب والأجور','expense','5'],['5202','الإيجار','expense','5'],
  ['5203','المرافق (كهرباء/مياه)','expense','5'],['5204','مصروفات أخرى','expense','5'],
];

async function main() {
  // ---- account
  // an address that already has a company is not an error: a rerun adds another
  // company to the same demo login
  let su = null;
  try { su = await call('/auth/v1/signup', { email: EMAIL, password: PASSWORD }, 'POST', ''); } catch { su = null; }
  TOKEN = su?.access_token ?? '';
  UID = su?.user?.id;
  if (!TOKEN) {
    const si = await call('/auth/v1/token?grant_type=password', { email: EMAIL, password: PASSWORD }, 'POST', '');
    TOKEN = si.access_token; UID = si.user?.id;
  }
  if (!TOKEN) throw new Error('no session');

  const ORG = out.org;
  await call('/rest/v1/ns_orgs', { id: ORG, name: COMPANY, owner_id: UID });
  await call('/rest/v1/ns_members', { id: 'mem_' + ORG, org_id: ORG, user_id: UID, role: 'owner' });
  // the settings row is per user, so a rerun must update it rather than insert it
  await call('/rest/v1/ns_settings', { id: `settings_${UID}`, user_id: UID, data: { companyName: COMPANY, currency: 'ج.م', vatRate: 14, lang: 'ar', theme: 'light' } }, 'POST', TOKEN, 'resolution=merge-duplicates');
  console.log(`company ${ORG} for ${EMAIL}`);

  // ---- chart of accounts
  for (const [code, name, type, parent, isGroup] of COA) {
    const aid = 'acc_' + code;
    const data = { id: aid, code, name, type };
    if (parent) data.parent = parent;
    if (isGroup) data.isGroup = true;
    out.accounts.push({ id: `${ORG}_${aid}`, org_id: ORG, user_id: UID, data });
  }
  await bulk('ns_accounts', out.accounts);

  // ---- branches
  for (const [i, b] of [['الفرع الرئيسي', 'المنصورة'], ['فرع القاهرة', 'مدينة نصر'], ['فرع الإسكندرية', 'سموحة']].entries()) {
    // the row id is unique per company; the app's logical id stays 'main' for the first
    const logical = i === 0 ? 'main' : id('brn');
    out.branches.push({ id: `${ORG}_${logical}`, org_id: ORG, user_id: UID, data: { id: logical, name: b[0], address: b[1] } });
  }
  const branchIds = out.branches.map(b => b.data.id);

  // ---- products
  PRODUCT_NAMES.forEach((name, i) => {
    const cost = money(between(40, 9000));
    const price = money(cost * (1.25 + rnd() * 0.5));
    const pid = id('pro');
    out.products.push({ id: pid, org_id: ORG, user_id: UID, data: {
      id: pid, name, sku: 'SKU-' + String(1000 + i), category: CATEGORIES[i % CATEGORIES.length],
      cost, price, stock: 0, minStock: between(3, 12), unit: 'قطعة', branchStock: Object.fromEntries(branchIds.map(b => [b, 0])),
    } });
  });

  // ---- partners
  CUSTOMERS.forEach((name, i) => {
    const pid = id('par');
    out.partners.push({ id: pid, org_id: ORG, user_id: UID, data: { id: pid, name, type: 'customer', phone: '010' + between(10000000, 99999999), address: pick(['المنصورة','القاهرة','الإسكندرية','طنطا','الزقازيق']), terms: pick([0, 15, 30, 45]) } });
  });
  SUPPLIERS.forEach((name, i) => {
    const pid = id('par');
    out.partners.push({ id: pid, org_id: ORG, user_id: UID, data: { id: pid, name, type: 'supplier', phone: '011' + between(10000000, 99999999), address: pick(['القاهرة','الجيزة','بورسعيد','دمياط']), terms: pick([0, 30, 60]) } });
  });
  const customers = out.partners.filter(p => p.data.type === 'customer');
  const suppliers = out.partners.filter(p => p.data.type === 'supplier');

  // ---- employees
  EMPLOYEES.forEach((name, i) => {
    const eid = id('emp');
    out.employees.push({ id: eid, org_id: ORG, user_id: UID, data: { id: eid, name, role: pick(['مندوب مبيعات','محاسب','مسؤول مخازن','مدير فرع','خدمة عملاء','فني']), department: pick(['المبيعات','المالية','المخازن','العمليات']), phone: '012' + between(10000000, 99999999), salary: money(between(6000, 18000)), hiredAt: iso(new Date(2022 + between(0, 3), between(0, 11), between(1, 28))) } });
  });

  // ---- journals: one balanced entry each, and the running state that keeps
  // stock and balances honest
  const stock = new Map(out.products.map(p => [p.id, 0]));
  const push = (date, note, source, lines, ref) => {
    const debit = lines.reduce((s, l) => s + (l.debit || 0), 0);
    const credit = lines.reduce((s, l) => s + (l.credit || 0), 0);
    if (Math.abs(debit - credit) > 0.005) throw new Error(`unbalanced ${note}: ${debit} vs ${credit}`);
    const jid = id('jnl');
    out.journals.push({ id: jid, org_id: ORG, user_id: UID, data: { id: jid, date: iso(date), note, source, ref, lines } });
  };

  const start = new Date();
  start.setMonth(start.getMonth() - MONTHS);
  start.setDate(1);

  // opening: capital in cash and stock on hand
  push(start, 'قيد افتتاحي', 'opening', [
    { code: '1101', debit: 250000, credit: 0 },
    { code: '1102', debit: 400000, credit: 0 },
    { code: '1103', debit: 180000, credit: 0 },
    { code: '3101', debit: 0, credit: 830000 },
  ], 'OPENING');
  for (const p of out.products) stock.set(p.id, 0);

  // an opening stock load so the first month can sell
  for (const p of out.products) {
    const qty = between(20, 120);
    stock.set(p.id, qty);
    out.stockMoves.push({ id: id('stm'), org_id: ORG, user_id: UID, data: { id: id('stm'), date: iso(start), productId: p.id, qty, type: 'in', ref: 'OPENING', branchId: 'main' } });
  }

  const terms = (partner) => partner.data.terms ?? 30;

  // A trading year is not the same every month: two of them are weak, most are
  // ordinary, one is the good month. A staircase of equal bars reads as generated
  // data, and a company whose purchases exceed its sales reads as a business that
  // is failing even when the arithmetic is perfect.
  const SEASON = [0.72, 1.0, 1.18, 0.9, 1.05, 1.3, 0.78, 1.0, 1.12, 0.95, 1.22, 0.86];

  for (let m = 0; m < MONTHS; m++) {
    const monthStart = new Date(start); monthStart.setMonth(start.getMonth() + m);
    const days = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
    const factor = SEASON[m % SEASON.length] * (0.92 + rnd() * 0.16);

    // purchases: restock what the shelves are missing, at cost. Buying more than
    // is sold fills the warehouse and makes the year look like a loss.
    const bySupplier = new Map();
    for (const p of out.products) {
      const target = p.data.minStock * 3 + 14;
      const need = target - stock.get(p.id);
      if (need <= 0) continue;
      const supplier = pick(suppliers);
      const qty = Math.min(need, between(10, 40));
      const d = new Date(monthStart); d.setDate(between(1, days));
      const list = bySupplier.get(supplier) ?? [];
      list.push({ p, qty, d, price: money(p.data.cost * (0.97 + rnd() * 0.06)) });
      bySupplier.set(supplier, list);
    }
    for (const [supplier, lines] of bySupplier) {
      const d = lines[0].d;
      const items = lines.map(l => ({ productId: l.p.id, name: l.p.data.name, qty: l.qty, price: l.price }));
      let subtotal = 0;
      for (const l of lines) {
        subtotal += l.qty * l.price;
        stock.set(l.p.id, stock.get(l.p.id) + l.qty);
        out.stockMoves.push({ id: id('stm'), org_id: ORG, user_id: UID, data: { id: id('stm'), date: iso(d), productId: l.p.id, qty: l.qty, type: 'in', ref: 'PO', branchId: pick(branchIds) } });
      }
      const vat = money(subtotal * 0.14);
      const total = money(subtotal + vat);
      const iid = id('inv');
      out.invoices.push({ id: iid, org_id: ORG, user_id: UID, data: { id: iid, kind: 'purchase', partnerId: supplier.data.id, date: iso(d), dueDate: iso(new Date(d.getTime() + terms(supplier) * 86400000)), items, subtotal: money(subtotal), vat, total, collected: 0, status: 'unpaid' } });
      push(d, 'فاتورة مشتريات ' + supplier.data.name, 'purchase', [
        { code: '1103', debit: money(subtotal), credit: 0 },
        { code: '2102', debit: money(vat), credit: 0 },
        { code: '2101', debit: 0, credit: total },
      ], iid);
    }

    // sales: 25-45 a month, shaped by the month
    const salesCount = Math.max(8, Math.round(between(25, 45) * factor));
    for (let i = 0; i < salesCount; i++) {
      const d = new Date(monthStart); d.setDate(between(1, days));
      const customer = pick(customers);
      const items = [];
      let subtotal = 0, cogs = 0;
      for (let k = 0; k < between(1, 4); k++) {
        const p = pick(out.products);
        if (stock.get(p.id) < 5) continue;
        const qty = Math.min(between(1, 6), stock.get(p.id) - 1);
        if (qty < 1) continue;
        const price = money(p.data.price * (0.97 + rnd() * 0.06));
        items.push({ productId: p.id, name: p.data.name, qty, price });
        subtotal += qty * price;
        cogs += qty * p.data.cost;
        stock.set(p.id, stock.get(p.id) - qty);
        out.stockMoves.push({ id: id('stm'), org_id: ORG, user_id: UID, data: { id: id('stm'), date: iso(d), productId: p.id, qty: -qty, type: 'out', ref: 'SALE', branchId: pick(branchIds) } });
      }
      if (!items.length) continue;
      const vat = money(subtotal * 0.14);
      const total = money(subtotal + vat);
      const paidFull = rnd() < 0.55;
      const partial = !paidFull && rnd() < 0.25;
      const collected = paidFull ? total : partial ? money(total * (0.2 + rnd() * 0.5)) : 0;
      const iid = id('inv');
      out.invoices.push({ id: iid, org_id: ORG, user_id: UID, data: {
        id: iid, kind: 'sale', partnerId: customer.data.id, date: iso(d),
        dueDate: iso(new Date(d.getTime() + terms(customer) * 86400000)),
        items, subtotal: money(subtotal), vat, total, collected,
        status: collected >= total ? 'paid' : collected > 0 ? 'partial' : 'unpaid',
      } });
      push(d, 'فاتورة مبيعات ' + customer.data.name, 'sale', [
        { code: '1104', debit: total, credit: 0 },
        { code: '4101', debit: 0, credit: money(subtotal) },
        { code: '2102', debit: 0, credit: money(vat) },
      ], iid);
      push(d, 'تكلفة مبيعات', 'sale', [
        { code: '5101', debit: money(cogs), credit: 0 },
        { code: '1103', debit: 0, credit: money(cogs) },
      ], iid);
      if (collected > 0) {
        push(d, 'تحصيل من ' + customer.data.name, 'sale', [
          { code: pick(['1101', '1102']), debit: collected, credit: 0 },
          { code: '1104', debit: 0, credit: collected },
        ], iid);
      }
    }

    // a couple of returns a month
    for (let i = 0; i < between(0, 2); i++) {
      const d = new Date(monthStart); d.setDate(between(1, days));
      const customer = pick(customers);
      const p = pick(out.products);
      const qty = between(1, 2);
      const price = p.data.price;
      const subtotal = money(qty * price);
      const vat = money(subtotal * 0.14);
      const total = money(subtotal + vat);
      const iid = id('inv');
      out.invoices.push({ id: iid, org_id: ORG, user_id: UID, data: { id: iid, kind: 'sale_return', partnerId: customer.data.id, date: iso(d), dueDate: iso(d), items: [{ productId: p.id, name: p.data.name, qty: -qty, price }], subtotal: -subtotal, vat: -vat, total: -total, collected: 0, status: 'returned' } });
      stock.set(p.id, stock.get(p.id) + qty);
      push(d, 'مرتجع مبيعات ' + customer.data.name, 'return', [
        { code: '4101', debit: subtotal, credit: 0 },
        { code: '2102', debit: vat, credit: 0 },
        { code: '1104', debit: 0, credit: total },
      ], iid);
    }

    // running costs, paid the same day
    const rent = 18000, util = between(2200, 4800), other = between(1500, 6000);
    push(new Date(monthStart.getFullYear(), monthStart.getMonth(), 1), 'إيجار الفرع الرئيسي', 'expense', [
      { code: '5202', debit: rent, credit: 0 }, { code: '1102', debit: 0, credit: rent },
    ], 'RENT');
    push(new Date(monthStart.getFullYear(), monthStart.getMonth(), between(8, 14)), 'كهرباء ومياه', 'expense', [
      { code: '5203', debit: util, credit: 0 }, { code: '1101', debit: 0, credit: util },
    ], 'UTIL');
    push(new Date(monthStart.getFullYear(), monthStart.getMonth(), between(18, 26)), 'مصروفات تشغيل', 'expense', [
      { code: '5204', debit: other, credit: 0 }, { code: '1101', debit: 0, credit: other },
    ], 'OTHER');

    // payroll
    const lines = out.employees.map(e => {
      const gross = e.data.salary;
      const deductions = money(gross * 0.11);
      return { employeeId: e.data.id, name: e.data.name, gross, deductions, net: money(gross - deductions) };
    });
    const net = money(lines.reduce((s, l) => s + l.net, 0));
    const runId = id('pay');
    out.payrollRuns.push({ id: runId, org_id: ORG, user_id: UID, data: { id: runId, month: `${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, '0')}`, date: iso(new Date(monthStart.getFullYear(), monthStart.getMonth(), 28)), lines, total: net, status: 'paid' } });
    push(new Date(monthStart.getFullYear(), monthStart.getMonth(), 28), 'مرتبات الشهر', 'expense', [
      { code: '5201', debit: net, credit: 0 }, { code: '1102', debit: 0, credit: net },
    ], runId);
  }

  // ---- write it all
  await bulk('ns_branches', out.branches);
  // the product row carries the quantity the movements left on the shelf, so the
  // stock screens and the stock-by-category chart are not blank
  for (const p of out.products) {
    const qty = stock.get(p.id) ?? 0;
    p.data.stock = qty;
    p.data.branchStock = Object.fromEntries(branchIds.map(b => [b, b === 'main' ? qty : 0]));
  }
  await bulk('ns_products', out.products);
  await bulk('ns_partners', out.partners);
  await bulk('ns_employees', out.employees);
  await bulk('ns_invoices', out.invoices);
  await bulk('ns_journals', out.journals);
  await bulk('ns_stock_moves', out.stockMoves);
  await bulk('ns_payroll_runs', out.payrollRuns);

  // ---- the checks that decide whether this is a real company
  const debit = out.journals.reduce((s, j) => s + j.data.lines.reduce((x, l) => x + (l.debit || 0), 0), 0);
  const credit = out.journals.reduce((s, j) => s + j.data.lines.reduce((x, l) => x + (l.credit || 0), 0), 0);
  const sales = out.invoices.filter(i => i.data.kind === 'sale');
  const outstanding = sales.reduce((s, i) => s + (i.data.total - i.data.collected), 0);
  const negative = [...stock.values()].filter(v => v < 0).length;
  console.log(JSON.stringify({
    company: COMPANY, org: ORG, email: EMAIL,
    products: out.products.length, customers: customers.length, suppliers: suppliers.length,
    invoices: out.invoices.length, sales: sales.length, journals: out.journals.length,
    payrollRuns: out.payrollRuns.length, employees: out.employees.length, stockMoves: out.stockMoves.length,
    debit: money(debit), credit: money(credit), balanced: Math.abs(debit - credit) < 0.01,
    outstanding: money(outstanding), negativeStock: negative,
    months: MONTHS, from: iso(start), to: iso(new Date()),
  }, null, 2));
}

main().catch(e => { console.error('demo-company failed:', e.message); process.exit(1); });
