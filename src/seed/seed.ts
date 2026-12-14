/** Demo seed data — realistic Arabic business dataset. */
import * as db from '../lib/db';
import { addDays, today } from '../lib/dates';
import { CODES, openingLines, purchaseLines, saleLines } from '../lib/accounting';
import { backfillNumbers } from '../lib/invoiceNumber';
import { fromGross } from '../lib/vat';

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
  ].map(mk);

  d.invoices = [
    { id: 'inv_1', kind: 'sale', partnerId: 'ptn_2', date: addDays(today(), -18), items: [{ productId: 'prd_1', name: 'لابتوب Dell i7', qty: 2, price: 32000 }], total: 64000, status: 'paid' },
    { id: 'inv_2', kind: 'sale', partnerId: 'ptn_3', date: addDays(today(), -12), items: [{ productId: 'prd_3', name: 'كيبورد ميكانيكي', qty: 3, price: 850 }, { productId: 'prd_4', name: 'ماوس لاسلكي', qty: 3, price: 420 }], total: 3810, status: 'paid' },
    { id: 'inv_3', kind: 'sale', partnerId: 'ptn_4', date: addDays(today(), -7), items: [{ productId: 'prd_2', name: 'شاشة Samsung 24 بوصة', qty: 4, price: 4500 }], total: 18000, status: 'unpaid' },
    { id: 'inv_4', kind: 'purchase', partnerId: 'ptn_1', date: addDays(today(), -25), items: [{ productId: 'prd_6', name: 'هارد SSD 1TB', qty: 10, price: 1700 }], total: 17000, status: 'paid' },
    { id: 'inv_5', kind: 'purchase', partnerId: 'ptn_5', date: addDays(today(), -10), items: [{ productId: 'prd_5', name: 'سماعة رأس Pro', qty: 10, price: 900 }], total: 9000, status: 'unpaid' },
    // Services, so the demo month is a healthy one. A shop that only resells hardware at a
    // 15% markup cannot pay 46,900 of rent and salaries on 85,810 of sales — the seed used to
    // show a company losing 32,070 in the first numbers a visitor reads, which is the wrong
    // story about a product being sold. These two invoices are the services the catalogue
    // already lists, sold to the customers already in the book, and they carry no cost of
    // goods because there is nothing to buy in to deliver them.
    { id: 'inv_6', kind: 'sale', partnerId: 'ptn_2', date: addDays(today(), -9), items: [{ productId: null, name: 'تصميم موقع تعريفي', qty: 1, price: 18000 }, { productId: null, name: 'تركيب نظام إدارة وتدريب الفريق', qty: 1, price: 30000 }], total: 48000, status: 'paid' },
    { id: 'inv_7', kind: 'sale', partnerId: 'ptn_4', date: addDays(today(), -4), items: [{ productId: null, name: 'متجر إلكتروني', qty: 1, price: 45000 }, { productId: null, name: 'إدارة صفحات شهرية', qty: 1, price: 6000 }], total: 51000, status: 'paid' },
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
  const vatRate = Number(d.settings?.vatRate ?? 0);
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
    for (const it of inv.items as any[]) {
      if (!it.productId) continue; // a service line: nothing moves on the shelf
      const box = inv.kind === 'sale' ? soldQty : boughtQty;
      box[it.productId] = (box[it.productId] ?? 0) + it.qty;
    }
  }
  const costOf = new Map((d.products as any[]).map(p => [p.id, Number(p.cost) || 0]));
  // stock as it stood before these invoices: what is on the shelf now, minus what
  // came in on them, plus what went out — so closing stock equals the catalogue
  const openingStock = (d.products as any[]).reduce((sum, p) =>
    sum + Math.max(0, (Number(p.stock) || 0) - (boughtQty[p.id] ?? 0) + (soldQty[p.id] ?? 0)) * (costOf.get(p.id) ?? 0), 0);
  const OPENING_CASH = 150000;

  const invoiceJournals = (d.invoices as any[]).map(inv => {
    const total = Number(inv.total) || 0;
    const paid = inv.status === 'paid';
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
        ? saleLines(total, paid ? total : 0, 'cash', cogs)
        : purchaseLines(total, paid ? total : 0),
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
