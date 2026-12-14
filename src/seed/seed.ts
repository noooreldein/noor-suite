/** Demo seed data — realistic Arabic business dataset. */
import * as db from '../lib/db';
import { addDays, today } from '../lib/dates';
import { CODES, openingLines, purchaseLines, saleLines } from '../lib/accounting';
import { backfillNumbers } from '../lib/invoiceNumber';
import { fromGross, saleVatLines, purchaseVatLines } from '../lib/vat';

export function seed(): db.DBData {
  const d = db.empty();
  const mk = (o: any) => ({ ...o, createdAt: new Date().toISOString() });

  d.settings = { companyName: 'مؤسسة الأفق التجارية', currency: 'ج.م', vatRate: 14, lang: 'ar', theme: 'light' };

  d.products = [
    { id: 'prd_1', name: 'لابتوب Dell i7', sku: 'LP-001', category: 'إلكترونيات', price: 32000, cost: 27000, stock: 12, minStock: 3, unit: 'جهاز' },
    { id: 'prd_2', name: 'شاشة Samsung 24 بوصة', sku: 'MN-024', category: 'إلكترونيات', price: 4500, cost: 3600, stock: 20, minStock: 5, unit: 'جهاز' },
    { id: 'prd_3', name: 'كيبورد ميكانيكي', sku: 'KB-100', category: 'ملحقات', price: 850, cost: 600, stock: 35, minStock: 10, unit: 'قطعة' },
    { id: 'prd_4', name: 'ماوس لاسلكي', sku: 'MS-200', category: 'ملحقات', price: 420, cost: 260, stock: 4, minStock: 10, unit: 'قطعة' },
    { id: 'prd_5', name: 'سماعة رأس Pro', sku: 'HP-300', category: 'ملحقات', price: 1250, cost: 900, stock: 18, minStock: 6, unit: 'قطعة' },
    { id: 'prd_6', name: 'هارد SSD 1TB', sku: 'SS-1TB', category: 'قطع غيار', price: 2100, cost: 1700, stock: 25, minStock: 8, unit: 'قطعة' },
    { id: 'prd_7', name: 'كبل HDMI 2م', sku: 'CB-HDMI', category: 'قطع غيار', price: 180, cost: 90, stock: 60, minStock: 20, unit: 'قطعة' },
    { id: 'prd_8', name: 'حبر طابعة HP 12A', sku: 'TN-12A', category: 'قطع غيار', price: 950, cost: 720, stock: 2, minStock: 5, unit: 'خرطوشة' },
    { id: 'prd_9', name: 'طابعة ليزر Canon LBP', sku: 'PR-LBP', category: 'إلكترونيات', price: 6800, cost: 5400, stock: 9, minStock: 3, unit: 'جهاز' },
    { id: 'prd_10', name: 'راوتر TP-Link AX1500', sku: 'RT-AX15', category: 'إلكترونيات', price: 1900, cost: 1450, stock: 14, minStock: 4, unit: 'جهاز' },
    { id: 'prd_11', name: 'شاشة LG 27 بوصة', sku: 'MN-027', category: 'إلكترونيات', price: 7200, cost: 5800, stock: 7, minStock: 2, unit: 'جهاز' },
    { id: 'prd_12', name: 'جهاز عرض Epson X49', sku: 'PJ-X49', category: 'إلكترونيات', price: 14500, cost: 12000, stock: 4, minStock: 2, unit: 'جهاز' },
    { id: 'prd_13', name: 'بطارية لابتوب Dell', sku: 'BT-DELL', category: 'قطع غيار', price: 2350, cost: 1750, stock: 11, minStock: 4, unit: 'قطعة' },
    { id: 'prd_14', name: 'قاعدة تبريد لابتوب', sku: 'CL-100', category: 'ملحقات', price: 390, cost: 240, stock: 26, minStock: 8, unit: 'قطعة' },
    { id: 'prd_15', name: 'ويب كام Full HD', sku: 'WC-1080', category: 'ملحقات', price: 780, cost: 520, stock: 15, minStock: 5, unit: 'قطعة' },
    { id: 'prd_16', name: 'حافظة لابتوب 15 بوصة', sku: 'BG-15', category: 'ملحقات', price: 550, cost: 340, stock: 22, minStock: 6, unit: 'قطعة' },
    { id: 'prd_17', name: 'ماوس باد كبير', sku: 'MP-XL', category: 'ملحقات', price: 190, cost: 95, stock: 40, minStock: 12, unit: 'قطعة' },
    { id: 'prd_18', name: 'شاحن USB-C بقوة 65 واط', sku: 'CH-65', category: 'ملحقات', price: 690, cost: 470, stock: 19, minStock: 6, unit: 'قطعة' },
    { id: 'prd_19', name: 'رام DDR4 سعة 16 جيجا', sku: 'RM-16', category: 'قطع غيار', price: 1650, cost: 1280, stock: 16, minStock: 5, unit: 'قطعة' },
    { id: 'prd_20', name: 'معجون حراري', sku: 'TH-01', category: 'قطع غيار', price: 120, cost: 60, stock: 50, minStock: 15, unit: 'أنبوب' },
  ].map(mk);

  d.partners = [
    { id: 'ptn_1', name: 'شركة النيل للتوريدات', type: 'supplier', phone: '01001234567', email: 'nile@supply.com', address: 'القاهرة' },
    { id: 'ptn_2', name: 'مؤسسة الدلتا', type: 'customer', phone: '01112345678', address: 'المنصورة' },
    { id: 'ptn_3', name: 'أحمد سمير', type: 'customer', phone: '01223456789', address: 'الجيزة' },
    { id: 'ptn_4', name: 'مكتبة المستقبل', type: 'customer', phone: '01098765432', address: 'الإسكندرية' },
    { id: 'ptn_5', name: 'Tech Import Co.', type: 'supplier', phone: '01276543210', address: 'بورسعيد' },
    { id: 'ptn_6', name: 'مدرسة النور الدولية', type: 'customer', phone: '01022334455', address: 'المنصورة' },
    { id: 'ptn_7', name: 'صيدلية الشفاء', type: 'customer', phone: '01133445566', address: 'طلخا' },
    { id: 'ptn_8', name: 'م. هدى عبد الرحمن', type: 'customer', phone: '01244556677', address: 'القاهرة' },
    { id: 'ptn_9', name: 'شركة الأمل للمقاولات', type: 'customer', phone: '01055667788', address: 'المنصورة' },
    { id: 'ptn_10', name: 'مركز الرحمة الطبي', type: 'customer', phone: '01166778899', address: 'المحلة' },
    { id: 'ptn_11', name: 'مطعم الذوق', type: 'customer', phone: '01277889900', address: 'المنصورة' },
    { id: 'ptn_12', name: 'م. كريم فؤاد', type: 'customer', phone: '01088990011', address: 'دمياط' },
    { id: 'ptn_13', name: 'مكتب المحاسبين المتحدين', type: 'customer', phone: '01199001122', address: 'المنصورة' },
    { id: 'ptn_14', name: 'ورشة الإتقان', type: 'customer', phone: '01200112233', address: 'طلخا' },
    { id: 'ptn_15', name: 'المصرية لأجهزة الحاسب', type: 'supplier', phone: '01011223344', address: 'القاهرة' },
  ].map(mk);

  // Ninety days of trading, generated from a fixed seed so the demo is the same on every
  // load and its dates are always relative to the day it runs. The old five invoices had
  // one of each status between them, which is the loudest tell a demo has: a real book has
  // invoices that were paid late, one paid in part, one cancelled before it went out, and
  // a page nobody scrolls to the end of.
  let rs = 20251214;
  const rnd = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; };
  const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
  const customers = ['ptn_2', 'ptn_3', 'ptn_4', 'ptn_6', 'ptn_7', 'ptn_8', 'ptn_9', 'ptn_10', 'ptn_11', 'ptn_12', 'ptn_13', 'ptn_14'];
  const suppliers = ['ptn_1', 'ptn_5', 'ptn_15'];
  const catalogue = d.products as any[];
  // the company's VAT rate, needed here because a supplier quotes a net price and the
  // invoice adds VAT on top: a purchase total that is the net means inventory is debited at
  // net and the ledger still equals the catalogue, which is the invariant the books test holds
  const vatRate = Number(d.settings?.vatRate ?? 0);
  const grossUp = (net: number) => Math.round(net * (1 + vatRate / 100) * 100) / 100;
  const costOf = new Map(catalogue.map((p: any) => [p.id, Number(p.cost) || 0]));
  const priceOf = new Map(catalogue.map((p: any) => [p.id, Number(p.price) || 0]));

  // Purchases first, because they are what the sales can draw on: a shop cannot sell stock
  // it never bought, and the books say so — opening stock is closing stock minus what came
  // in plus what went out, and that number must never go below zero for a product.
  const bought: Record<string, number> = {};
  const purchaseInvoices: any[] = [];
  for (let i = 0; i < 10; i++) {
    const prd = pick(catalogue);
    const qty = 5 + Math.floor(rnd() * 10);
    bought[prd.id] = (bought[prd.id] ?? 0) + qty;
    purchaseInvoices.push({
      id: `inv_p${i + 1}`, kind: 'purchase', partnerId: pick(suppliers), date: addDays(today(), -(4 + Math.floor(rnd() * 84))),
      items: [{ productId: prd.id, name: prd.name, qty, price: costOf.get(prd.id) }],
      // the supplier's price is net; VAT is added on the invoice, not taken out of the price
      total: grossUp(qty * (costOf.get(prd.id) ?? 0)),
      status: rnd() < 0.7 ? 'paid' : 'unpaid', paidAmount: 0,
    });
  }

  // What the shelf can supply: the closing stock the catalogue shows, plus everything that
  // came in on those purchase invoices. Sales draw it down, so no line ever sells more than
  // the shop could have had.
  const avail: Record<string, number> = {};
  for (const p of catalogue) avail[p.id] = (Number(p.stock) || 0) + (bought[p.id] ?? 0);

  const saleInvoices: any[] = [];
  for (let i = 0; i < 48; i++) {
    const daysAgo = 2 + Math.floor(rnd() * 88);
    const items: any[] = [];
    let total = 0;
    const lines = 1 + Math.floor(rnd() * 3);
    for (let j = 0; j < lines; j++) {
      const sellable = catalogue.filter((p: any) => (avail[p.id] ?? 0) >= 1);
      if (!sellable.length) break;
      const prd = pick(sellable);
      const qty = Math.min(1 + Math.floor(rnd() * 3), avail[prd.id]);
      avail[prd.id] -= qty;
      items.push({ productId: prd.id, name: prd.name, qty, price: priceOf.get(prd.id) });
      total += qty * (priceOf.get(prd.id) ?? 0);
    }
    if (!items.length) continue;
    // Most are settled, a few are open, two are part-paid, one was cancelled before it
    // left the building. A demo where nothing is ever late or cancelled is the loudest
    // tell there is, so the states are seeded, not implied.
    const roll = rnd();
    const status = roll < 0.72 ? 'paid' : roll < 0.9 ? 'unpaid' : roll < 0.97 ? 'partial' : 'cancelled';
    saleInvoices.push({
      id: `inv_${i + 1}`, kind: 'sale', partnerId: pick(customers), date: addDays(today(), -daysAgo),
      dueDate: addDays(today(), -daysAgo + 14), items, total, status,
      paidAmount: status === 'partial' ? Math.round(total * 0.4) : 0,
    });
  }
  d.invoices = [
    ...saleInvoices, ...purchaseInvoices,
    { id: 'inv_svc_1', kind: 'sale', partnerId: 'ptn_2', date: addDays(today(), -9), items: [{ productId: null, name: 'تصميم موقع تعريفي', qty: 1, price: 18000 }, { productId: null, name: 'تركيب نظام إدارة وتدريب الفريق', qty: 1, price: 30000 }], total: 48000, status: 'paid' },
    { id: 'inv_svc_2', kind: 'sale', partnerId: 'ptn_4', date: addDays(today(), -4), items: [{ productId: null, name: 'متجر إلكتروني', qty: 1, price: 45000 }, { productId: null, name: 'إدارة صفحات شهرية', qty: 1, price: 6000 }], total: 51000, status: 'paid' },
  ].map(mk);

  d.leads = [
    { id: 'ld_1', name: 'م. مصطفى كامل', company: 'شركة الأفق', phone: '01011122233', stage: 'new', value: 15000 },
    { id: 'ld_2', name: 'هدى عبد الرحمن', company: 'مدرسة الأفق', phone: '01122233344', stage: 'contacted', value: 8000 },
    { id: 'ld_3', name: 'كريم فؤاد', company: 'مطعم الذوق', phone: '01233344455', stage: 'proposal', value: 25000 },
    { id: 'ld_4', name: 'نادية شريف', company: 'صيدلية الشفاء', phone: '01044455566', stage: 'won', value: 12000 },
    { id: 'ld_5', name: 'طارق منير', company: 'أفرول بلاي', phone: '01155566677', stage: 'lost', value: 5000 },
  ].map(mk);

  d.employees = [
    { id: 'emp_1', name: 'سارة محمود', role: 'مديرة مبيعات', department: 'المبيعات', phone: '01012345001', salary: 12000, hiredAt: '2025-03-01' },
    { id: 'emp_2', name: 'يوسف عادل', role: 'محاسب', department: 'المالية', phone: '01012345002', salary: 9000, hiredAt: '2025-06-15' },
    { id: 'emp_3', name: 'مريم خالد', role: 'مسؤول مخازن', department: 'المخازن', phone: '01012345003', salary: 7500, hiredAt: '2024-11-01' },
    { id: 'emp_4', name: 'حسن علي', role: 'مندوب مبيعات', department: 'المبيعات', phone: '01012345004', salary: 8000, hiredAt: '2026-01-10' },
  ].map(mk);

  d.tasks = [
    { id: 'tsk_1', title: 'تصميم حملة نهاية العام', assignee: 'سارة محمود', stage: 'doing', priority: 'high', due: addDays(today(), 5) },
    { id: 'tsk_2', title: 'توريد الهاردات الجديدة', assignee: 'مريم خالد', stage: 'todo', priority: 'medium', due: addDays(today(), 10) },
    { id: 'tsk_3', title: 'إقفال دفاتر الشهر', assignee: 'يوسف عادل', stage: 'review', priority: 'high', due: addDays(today(), 3) },
    { id: 'tsk_4', title: 'متابعة عملاء المنصورة', assignee: 'حسن علي', stage: 'todo', priority: 'low', due: addDays(today(), 14) },
    { id: 'tsk_5', title: 'تحديث كتالوج المنتجات', assignee: 'سارة محمود', stage: 'done', priority: 'medium', due: addDays(today(), -2) },
  ].map(mk);

  d.ledger = [
    { id: 'ldg_1', date: addDays(today(), -20), account: 'rent', debit: 8000, credit: 0, note: 'إيجار المعرض' },
    { id: 'ldg_2', date: addDays(today(), -15), account: 'salaries', debit: 36500, credit: 0, note: 'رواتب الشهر الماضي' },
    { id: 'ldg_3', date: addDays(today(), -10), account: 'utilities', debit: 2400, credit: 0, note: 'كهرباء وإنترنت' },
  ].map(mk);

  d.notifications = [
    { id: 'ntf_1', title: 'مخزون منخفض', body: 'ماوس لاسلكي وخرطونة الطابعة تحت حد الطلب', read: false, createdAt: new Date().toISOString() },
  ].map(mk);

  // What a company sells, so the catalogue is not an empty screen in the demo and
  // a blueprint has something to recommend. Names are ordinary service names, not
  // claims about anyone's results.
  d.services = [
    { key: 'website', name_ar: 'تصميم موقع تعريفي', name_en: 'Brochure website', description_ar: 'موقع من خمس صفحات، متوافق مع الموبايل، ونموذج تواصل', category: 'digital', billing: 'one_time', unit: 'مشروع', price: 18000, active: true, order: 1 },
    { key: 'online_store', name_ar: 'متجر إلكتروني', name_en: 'Online store', description_ar: 'متجر بالدفع عند الاستلام، إدارة مخزون، وتقارير مبيعات', category: 'digital', billing: 'one_time', unit: 'مشروع', price: 45000, active: true, order: 2 },
    { key: 'brand_identity', name_ar: 'هوية بصرية', name_en: 'Brand identity', description_ar: 'شعار ودليل استخدام وألوان وخطوط', category: 'branding', billing: 'one_time', unit: 'مشروع', price: 12000, active: true, order: 3 },
    { key: 'social_retainer', name_ar: 'إدارة صفحات شهرية', name_en: 'Social retainer', description_ar: 'اثنا عشر منشوراً شهرياً وردود على الرسائل', category: 'marketing', billing: 'monthly', unit: 'شهر', price: 6000, active: true, order: 4 },
    { key: 'erp_setup', name_ar: 'تركيب نظام إدارة', name_en: 'ERP setup', description_ar: 'تركيب النظام وترحيل البيانات وتدريب الفريق', category: 'operations', billing: 'one_time', unit: 'مشروع', price: 30000, active: true, order: 5 },
  ].map(mk);

  // Three client projects for the analysis screen. They are labelled as demo
  // projects on purpose: a visitor must not read them as a real client list.
  d.projects = [
    { id: 'prj_demo_1', name: 'مشروع تجريبي — متجر إلكتروني', idea: 'متجر لبيع مستلزمات مكتبية في المنصورة مع الدفع عند الاستلام', industry: 'تجارة تجزئة', audience: 'مكاتب صغيرة وطلبة جامعات', market: 'مصر', objectives: 'أول ١٠٠ طلب في ثلاثة أشهر', stage: 'idea', organization_type: 'small_business', budget: 45000, currency: 'ج.م' },
    { id: 'prj_demo_2', name: 'مشروع تجريبي — عيادة أسنان', idea: 'موقع حجز مواعيد لعيادة أسنان مع تذكير تلقائي للمرضى', industry: 'خدمات طبية', audience: 'سكان الحي', market: 'مصر', objectives: 'تقليل المواعيد الفائتة', stage: 'growth', organization_type: 'clinic', budget: 25000, currency: 'ج.م' },
    { id: 'prj_demo_3', name: 'مشروع تجريبي — مطعم', idea: 'قائمة إلكترونية وطلب مباشر للمطعم بدون عمولات المنصات', industry: 'مطاعم', audience: 'زوار المطعم', market: 'مصر', objectives: 'طلبات مباشرة بدون وسيط', stage: 'idea', organization_type: 'small_business', budget: 18000, currency: 'ج.م' },
  ].map(mk);

  // Two reminders against the seeded invoices, so the list has something live.
  d.reminders = [
    { id: 'rmd_demo_1', invoice_id: 'inv_3', kind: 'overdue', due_date: addDays(today(), -3), run_for: addDays(today(), -3) },
    { id: 'rmd_demo_2', invoice_id: 'inv_5', kind: 'due_soon', due_date: addDays(today(), 2), run_for: addDays(today(), -1) },
  ].map(mk);

  // Every invoice carries a number from the same series the app assigns, so the
  // printed paper and the record show the same thing and no two rows share one.
  d.invoices = backfillNumbers(d.invoices as any[]).invoices;

  // and every invoice carries its net and its VAT, because a document whose three
  // figures do not add up is now refused by the database. The line price is what the
  // customer pays, so the split comes out of the gross at the company's rate.
  d.invoices = (d.invoices as any[]).map(inv => {
    const split = fromGross(Number(inv.total) || 0, vatRate);
    return { ...inv, subtotal: split.net, vat: split.vat, total: split.total };
  });

  // ---- the books behind the data above -------------------------------------
  // A demo whose numbers cannot be true teaches the wrong thing. This seed used to
  // carry three expense rows and nothing else: no opening balance, no sale, so cash
  // sat at −46,900 and total assets with it — a company that had paid out money it
  // never received. Every figure below is a posting, and each is rebuildable from
  // the invoices and the stock the same demo shows.
  const soldQty: Record<string, number> = {};
  const boughtQty: Record<string, number> = {};
  for (const inv of d.invoices as any[]) {
    if (inv.status === 'cancelled') continue; // it never left the building
    for (const it of inv.items as any[]) {
      if (!it.productId) continue; // a service line: nothing moves on the shelf
      const box = inv.kind === 'sale' ? soldQty : boughtQty;
      box[it.productId] = (box[it.productId] ?? 0) + it.qty;
    }
  }
  // stock as it stood before these invoices: what is on the shelf now, minus what
  // came in on them, plus what went out — so closing stock equals the catalogue
  const openingStock = (d.products as any[]).reduce((sum, p) =>
    sum + ((Number(p.stock) || 0) - (boughtQty[p.id] ?? 0) + (soldQty[p.id] ?? 0)) * (costOf.get(p.id) ?? 0), 0);
  const OPENING_CASH = 150000;

  const invoiceJournals = (d.invoices as any[])
    .filter(inv => inv.status !== 'cancelled') // a cancelled document posts nothing at all
    .map(inv => {
    const total = Number(inv.total) || 0;
    // the document's own split, not the gross: the invoice already carries net and VAT, and
    // a journal that posts the total is the reason the VAT accounts read zero on a month
    // that plainly charged VAT
    const net = Number(inv.subtotal) || 0;
    const vat = Number(inv.vat) || 0;
    // a part-paid invoice collects what it collected and leaves the rest on the customer's
    // account; the old seed had only paid and unpaid, so every invoice was all or nothing
    const collected = inv.status === 'paid' ? total : Number(inv.paidAmount) || 0;
    const cogs = inv.kind === 'sale'
      ? (inv.items as any[]).reduce((sum, it) => sum + (costOf.get(it.productId) ?? 0) * it.qty, 0)
      : 0;
    const partner = (d.partners as any[]).find(p => p.id === inv.partnerId)?.name ?? '';
    return {
      id: `jrn_${inv.id}`,
      date: inv.date,
      ref: inv.id,
      source: inv.kind,
      note: `${inv.kind === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} — ${partner}`,
      lines: inv.kind === 'sale'
        ? saleVatLines({ net, vat, collected, method: 'cash', cogs })
        : purchaseVatLines({ net, vat, paid: collected }),
    };
  });

  d.journals = [
    {
      id: 'jrn_open', date: addDays(today(), -60), source: 'opening',
      note: 'أرصدة افتتاحية — نقدية ومخزون',
      lines: openingLines([{ code: CODES.CASH, amount: OPENING_CASH }, { code: CODES.INVENTORY, amount: openingStock }]),
    },
    ...invoiceJournals,
  ];

  d.meta.seededAt = new Date().toISOString();
  return d;
}
