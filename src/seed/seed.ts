/** Demo seed data — realistic Arabic business dataset. */
import * as db from '../lib/db';
import { addDays, monthKey, today } from '../lib/dates';
import { CODES, openingLines, purchaseLines, saleLines } from '../lib/accounting';
import { backfillNumbers } from '../lib/invoiceNumber';
import { fromGross, saleVatLines, purchaseVatLines, returnVatLines } from '../lib/vat';
import { MAIN_BRANCH } from '../lib/branches';

/** Which shape of demo this is.
 *
 *  Bump it whenever the seed writes rows a reader depends on and an older workspace does not
 *  have — a new collection, a ledger in a new shape, a total that is now derived from rows that
 *  did not exist before. A workspace stamped with an older number is not a workspace this build
 *  can read honestly: it has the old rows, so the new derived figures come out at zero while the
 *  old stored ones still show, and the screen contradicts itself instead of looking stale.
 *
 *  It is stamped on the workspace when the seed writes it and checked on load (see
 *  seedIsStale). The check is what makes "the demo changed shape" a decision instead of a
 *  surprise: a visitor with an old workspace is reseeded and told, rather than shown a business
 *  whose month reads 0.00 next to a list of its invoices. */
export const SEED_VERSION = 3;

/** True when this stored workspace was written by the demo and by an older demo than this build.
 *
 *  Two conditions, and both matter. `seededAt` is only ever set by seed(), so a workspace someone
 *  built themselves is never stale and never reseeded — a shop's own numbers are not the demo's
 *  to replace. And a matching version means the rows are the ones this build expects, so a
 *  reload leaves whatever the visitor typed exactly where it is. */
export function seedIsStale(meta: { seededAt?: string; seedVersion?: number } | null | undefined): boolean {
  return Boolean(meta?.seededAt) && meta?.seedVersion !== SEED_VERSION;
}

export function seed(): db.DBData {
  const d = db.empty();
  const mk = (o: any) => ({ ...o, createdAt: new Date().toISOString() });

  // The tax registration is part of the demo, not a field left for the visitor to invent: the
  // settings card is what gates printing a tax invoice, so a demo company without one cannot
  // show the e-invoice at all, and an empty box on the company tab reads as a broken screen.
  // Nine digits, made up for the demo (the same shape as a real registration, 123-456-789).
  d.settings = { companyName: 'مؤسسة الأفق التجارية', taxId: '100200300', currency: 'ج.م', vatRate: 14, lang: 'ar', theme: 'light' };

  // Work orders: the workshop screen was an empty state in the demo, which reads as a screen
  // that does not work. Three orders in the three live states, none delivered - delivering is
  // what takes parts out of stock and posts the invoice, so a seeded delivered order would have
  // to carry its stock moves and journal entries with it to stay true, and the demo already has
  // 218 invoices to look at.
  d.workOrders = [
    { id: 'wo_1', number: 'WO-1041', status: 'in_progress', customerId: 'ptn_1',
      description: 'صيانة لابتوب Dell i7: شاشة مكسورة', technician: 'م. كريم فؤاد',
      dueDate: addDays(today(), 3),
      parts: [{ productId: 'prd_2', name: 'شاشة Samsung 24 بوصة', qty: 1, price: 4500, cost: 3600 }],
      labor: [{ desc: 'مصنعية تركيب وتجربة', amount: 300 }],
      subtotal: 4800, vat: 672, total: 5472 },
    { id: 'wo_2', number: 'WO-1042', status: 'new', customerId: 'ptn_2',
      description: 'كيبورد ميكانيكي — أزرار مش بتستجيب', technician: 'م. سارة محمود',
      dueDate: addDays(today(), 1),
      parts: [{ productId: 'prd_3', name: 'كيبورد ميكانيكي', qty: 1, price: 850, cost: 600 }],
      labor: [{ desc: 'تنظيف وفحص', amount: 150 }],
      subtotal: 1000, vat: 140, total: 1140 },
    { id: 'wo_3', number: 'WO-1043', status: 'ready', customerId: 'ptn_3',
      description: 'سماعة رأس Pro — الصوت في ناحية واحدة', technician: 'م. كريم فؤاد',
      dueDate: today(),
      parts: [{ productId: 'prd_5', name: 'سماعة رأس Pro', qty: 1, price: 1250, cost: 900 }],
      labor: [{ desc: 'تغيير كابل', amount: 200 }],
      subtotal: 1450, vat: 203, total: 1653 },
  ];

  d.products = [
    { id: 'prd_1', name: 'لابتوب Dell i7', sku: 'LP-001', category: 'إلكترونيات', price: 32000, cost: 27000, stock: 12, minStock: 3, unit: 'جهاز' },
    { id: 'prd_2', name: 'شاشة Samsung 24 بوصة', sku: 'MN-024', category: 'إلكترونيات', price: 4500, cost: 3600, stock: 30, minStock: 5, unit: 'جهاز' },
    { id: 'prd_3', name: 'كيبورد ميكانيكي', sku: 'KB-100', category: 'ملحقات', price: 850, cost: 600, stock: 60, minStock: 10, unit: 'قطعة' },
    { id: 'prd_4', name: 'ماوس لاسلكي', sku: 'MS-200', category: 'ملحقات', price: 420, cost: 260, stock: 4, minStock: 10, unit: 'قطعة' },
    { id: 'prd_5', name: 'سماعة رأس Pro', sku: 'HP-300', category: 'ملحقات', price: 1250, cost: 900, stock: 30, minStock: 6, unit: 'قطعة' },
    { id: 'prd_6', name: 'هارد SSD 1TB', sku: 'SS-1TB', category: 'قطع غيار', price: 2100, cost: 1700, stock: 25, minStock: 8, unit: 'قطعة' },
    { id: 'prd_7', name: 'كبل HDMI 2م', sku: 'CB-HDMI', category: 'قطع غيار', price: 180, cost: 90, stock: 90, minStock: 20, unit: 'قطعة' },
    { id: 'prd_8', name: 'حبر طابعة HP 12A', sku: 'TN-12A', category: 'قطع غيار', price: 950, cost: 720, stock: 2, minStock: 5, unit: 'خرطوشة' },
    { id: 'prd_9', name: 'طابعة ليزر Canon LBP', sku: 'PR-LBP', category: 'إلكترونيات', price: 6800, cost: 5400, stock: 9, minStock: 3, unit: 'جهاز' },
    { id: 'prd_10', name: 'راوتر TP-Link AX1500', sku: 'RT-AX15', category: 'إلكترونيات', price: 1900, cost: 1450, stock: 14, minStock: 4, unit: 'جهاز' },
    { id: 'prd_11', name: 'شاشة LG 27 بوصة', sku: 'MN-027', category: 'إلكترونيات', price: 7200, cost: 5800, stock: 7, minStock: 2, unit: 'جهاز' },
    { id: 'prd_12', name: 'جهاز عرض Epson X49', sku: 'PJ-X49', category: 'إلكترونيات', price: 14500, cost: 12000, stock: 4, minStock: 2, unit: 'جهاز' },
    { id: 'prd_13', name: 'بطارية لابتوب Dell', sku: 'BT-DELL', category: 'قطع غيار', price: 2350, cost: 1750, stock: 11, minStock: 4, unit: 'قطعة' },
    { id: 'prd_14', name: 'قاعدة تبريد لابتوب', sku: 'CL-100', category: 'ملحقات', price: 390, cost: 240, stock: 40, minStock: 8, unit: 'قطعة' },
    { id: 'prd_15', name: 'ويب كام Full HD', sku: 'WC-1080', category: 'ملحقات', price: 780, cost: 520, stock: 15, minStock: 5, unit: 'قطعة' },
    { id: 'prd_16', name: 'حافظة لابتوب 15 بوصة', sku: 'BG-15', category: 'ملحقات', price: 550, cost: 340, stock: 22, minStock: 6, unit: 'قطعة' },
    { id: 'prd_17', name: 'ماوس باد كبير', sku: 'MP-XL', category: 'ملحقات', price: 190, cost: 95, stock: 60, minStock: 12, unit: 'قطعة' },
    { id: 'prd_18', name: 'شاحن USB-C بقوة 65 واط', sku: 'CH-65', category: 'ملحقات', price: 690, cost: 470, stock: 30, minStock: 6, unit: 'قطعة' },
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
  // What this shop actually sells. Picking uniformly from the catalogue made boxed hardware
  // 85-92% of every month's cost of sales, which is a reseller who would not survive a bad
  // quarter. A shop with a counter sells the keyboard, the cable and the cartridge with the
  // laptop, so those carry more weight in the mix: the prices and the costs are untouched, only
  // how often each is sold changes.
  const MIX_WEIGHT: Record<string, number> = { 'ملحقات': 6, 'قطع غيار': 4, 'إلكترونيات': 1 };
  const priceOf = new Map(catalogue.map((p: any) => [p.id, Number(p.price) || 0]));

  // Purchases first, because they are what the sales can draw on: a shop cannot sell stock
  // it never bought, and the books say so — opening stock is closing stock minus what came
  // in plus what went out, and that number must never go below zero for a product.
  // The month has to buy what it sells. Ten purchases scattered at random over ninety days
  // left the current month holding one of them, 4,104 of stock against 29,695 of goods sold:
  // a shop whose shelves refilled themselves. The four lots below land in the month that sold
  // them, in sizes a shop actually buys, and the six behind them fill the two months before.
  const thisMonthKey = monthKey(today());
  const dayOfMonth = Number(today().slice(8, 10)) || 1;
  // day N of the current month, never in the future — the demo runs on whatever day it runs
  const inThisMonth = (fraction: number) => {
    const dom = Math.max(1, Math.min(dayOfMonth, Math.round(dayOfMonth * fraction)));
    return `${thisMonthKey}-${String(dom).padStart(2, '0')}`;
  };
  const bought: Record<string, number> = {};
  const purchaseInvoices: any[] = [];

  // What the shelf can supply: the closing stock the catalogue shows, plus everything that
  // came in on those purchase invoices. Sales draw it down, so no line ever sells more than
  // the shop could have had. Each month opens with the shelf as catalogued — a shop restocks
  // between months, and a single pool shared by six months ran the shelf dry by the fourth,
  // which is how the current month came out as twenty-eight invoices worth 87,300.
  const freshShelf = () => {
    const pool: Record<string, number> = {};
    for (const p of catalogue) pool[p.id] = (Number(p.stock) || 0) + (bought[p.id] ?? 0);
    return pool;
  };
  let avail: Record<string, number> = freshShelf();

  // Six months of trading, not three: the dashboard charts six, and ninety days of history
  // left the two oldest bars almost empty — a shop that looked like it opened in September.
  // The months behind it, oldest first, so the six bars on the dashboard are six months of a
  // shop that is growing rather than three months and two blank columns. The current month is
  // cut at today: an invoice dated later this month is a document nobody printed.
  const monthStartOf = (back: number) => {
    const t = new Date(`${today()}T00:00:00Z`);
    t.setUTCMonth(t.getUTCMonth() - back, 1);
    return t.toISOString().slice(0, 7);
  };
  const MONTH_PLAN = [32, 32, 34, 34, 36];
  const saleInvoices: any[] = [];
  let seq = 0;
  // The current month carries a full month of documents dated inside the days that have
  // happened. A demo opened on the 2nd otherwise shows a month with two invoices beside five
  // full months, and the dashboard reads as a business that just collapsed.
  const plan = [...MONTH_PLAN, Math.max(12, Math.round(36 * Math.min(1, dayOfMonth / 14)))];
  plan.forEach((count, idx) => {
  avail = freshShelf();
  const month = monthStartOf(plan.length - 1 - idx);
  const lastDay = month === thisMonthKey ? dayOfMonth : 28;
  for (let i = 0; i < count; i++) {
    const day = 1 + Math.floor(rnd() * lastDay);
    const date = `${month}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
    const items: any[] = [];
    let total = 0;
    const lines = 2 + Math.floor(rnd() * 3);
    for (let j = 0; j < lines; j++) {
      const sellable = catalogue.filter((p: any) => (avail[p.id] ?? 0) >= 1);
      if (!sellable.length) break;
      // weighted by category, so the mix is a shop's mix rather than a uniform draw
      const pool: any[] = [];
      for (const p of sellable) for (let w = 0; w < (MIX_WEIGHT[p.category] ?? 1); w++) pool.push(p);
      const prd = pick(pool);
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
    // a shop chases its money: an invoice older than ten weeks is settled in this book, or the
    // demo shows six months of trading and 720,000 still owed on it
    const old = (Date.parse(today()) - Date.parse(date)) / 86400000 > 75;
    const status = old ? 'paid' : roll < 0.72 ? 'paid' : roll < 0.9 ? 'unpaid' : roll < 0.97 ? 'partial' : 'cancelled';
    const collected = status === 'paid' ? total : status === 'partial' ? Math.round(total * 0.4) : 0;
    seq += 1;
    saleInvoices.push({
      id: `inv_${seq}`, kind: 'sale', partnerId: pick(customers), date,
      dueDate: addDays(date, 14), items, total, status,
      paidAmount: collected, collected,
    });
  }
  });
  // One cancelled before it left the building, guaranteed rather than hoped for: a book where
  // nothing was ever cancelled is the loudest tell a demo has.
  if (!saleInvoices.some((i: any) => i.status === 'cancelled')) {
    const victim = saleInvoices[saleInvoices.length - 1];
    if (victim) { victim.status = 'cancelled'; victim.collected = 0; victim.paidAmount = 0; }
  }

  // ---- the trading day in progress ------------------------------------------
  // A demo that opens on an empty POS teaches the visitor that the product needs setting up
  // before it does anything. This is a shop that has been open since nine: a shift with the
  // float in the drawer, seven sales rung today across cash, card and credit, and one refund.
  // Every figure here is a document, so the drawer, the shift close, the ledger and the stock
  // all read the same rows.
  const shiftId = 'shf_today';
  const posSales: any[] = [];
  const POS_PLAN = [
    { method: 'cash', prd: 'prd_3', qty: 2 },
    { method: 'card', prd: 'prd_7', qty: 4 },
    { method: 'cash', prd: 'prd_14', qty: 1 },
    { method: 'credit', prd: 'prd_2', qty: 1 },
    { method: 'cash', prd: 'prd_17', qty: 3 },
    { method: 'card', prd: 'prd_18', qty: 2 },
    { method: 'cash', prd: 'prd_5', qty: 1 },
  ];
  // the counter draws on the shelf the shop opened today with
  avail = freshShelf();
  POS_PLAN.forEach((row, i) => {
    const prd = catalogue.find((p: any) => p.id === row.prd);
    if (!prd || (avail[prd.id] ?? 0) < row.qty) return;
    avail[prd.id] -= row.qty;
    const total = row.qty * (priceOf.get(prd.id) ?? 0);
    posSales.push({
      id: `inv_pos_${i + 1}`, kind: 'sale', partnerId: pick(customers),
      date: today(), dueDate: addDays(today(), 14), items: [{ productId: prd.id, name: prd.name, qty: row.qty, price: priceOf.get(prd.id) }],
      total, status: row.method === 'credit' ? 'unpaid' : 'paid',
      // a cash or card sale is in the drawer before the customer leaves; the credit one is not
      paidAmount: row.method === 'credit' ? 0 : total,
      collected: row.method === 'credit' ? 0 : total,
      paymentMethod: row.method, shiftId,
    });
  });
  // One refund, against the first cash sale, out of the same drawer: a return is its own
  // document, it puts the goods back on the shelf and it takes the money back out.
  const refunded = posSales[0];
  const refundLine = refunded ? (refunded.items as any[])[0] : null;
  const refundDoc = refunded && refundLine ? {
    id: 'inv_pos_ret_1', kind: 'return', partnerId: refunded.partnerId, date: today(),
    originalId: refunded.id, items: [{ ...refundLine, qty: 1 }],
    total: (priceOf.get(refundLine.productId) ?? 0), status: 'paid', paidAmount: 0,
    // a refund hands cash back, so the drawer's own sum has to go down by it
    collected: -(priceOf.get(refundLine.productId) ?? 0),
    paymentMethod: 'cash', shiftId,
  } : null;
  if (refundDoc && refundLine) avail[refundLine.productId] = (avail[refundLine.productId] ?? 0) + 1;

  d.shifts = [{
    id: shiftId, openedAt: `${today()}T09:00:00.000Z`, openingCash: 500, closedAt: null,
  }].map(mk);

  // A second branch holding the same catalogue at different quantities, so the transfer
  // dialog has somewhere to move stock to and the inventory screen has a real total to show.
  // branchStock is the source of truth per location and product.stock stays the total.
  const BRANCH = 'br_talkha';
  d.branches = [{ id: BRANCH, name: 'فرع طلخا' }].map(mk);
  (d.products as any[]).forEach((p: any, i: number) => {
    const at = i % 3 === 0 ? Math.min(Number(p.stock) || 0, 3) : 0;
    p.branchStock = { [MAIN_BRANCH]: (Number(p.stock) || 0) - at, [BRANCH]: at };
  });
  // Four movements this week, the shape the movement log shows: two transfers to the branch
  // and the sales that took stock back out of it.
  d.stockMoves = [
    { id: 'mv_1', type: 'transfer', productId: 'prd_2', name: 'شاشة Samsung 24 بوصة', delta: -3, branch: BRANCH, ref: 'تحويل', date: addDays(today(), -5) },
    { id: 'mv_2', type: 'transfer', productId: 'prd_6', name: 'هارد SSD 1TB', delta: -2, branch: BRANCH, ref: 'تحويل', date: addDays(today(), -4) },
    // the count at the branch, not a sale: the two movements used to point at purchase
    // invoices and call them sales, which is a reference a reader can follow and find wrong
    { id: 'mv_3', type: 'adjustment', productId: 'prd_2', name: 'شاشة Samsung 24 بوصة', delta: -1, branch: BRANCH, ref: 'جرد دوري', date: addDays(today(), -2) },
    { id: 'mv_4', type: 'adjustment', productId: 'prd_6', name: 'هارد SSD 1TB', delta: -1, branch: BRANCH, ref: 'جرد دوري', date: addDays(today(), -1) },
  ].map(mk);

  // ---- the count the shop opened with ----------------------------------------------------
  // The shelf figure is derived from the movements now (src/lib/stock.ts), so every unit on the
  // shelf has to have a movement behind it or the sum starts at zero and the shelf looks empty.
  // The opening count is that first movement: for each product it is whatever makes the
  // movements add up to the figure this seed has always shown, so the demo reads the same as
  // before and the arithmetic behind it is complete rather than unexplained.
  const movedSoFar: Record<string, number> = {};
  (d.stockMoves as any[]).forEach((m: any) => { movedSoFar[m.productId] = (movedSoFar[m.productId] ?? 0) + (Number(m.delta) || 0); });
  (d.products as any[]).forEach((p: any, i: number) => {
    const opening = Math.round(((Number(p.stock) || 0) - (movedSoFar[p.id] ?? 0)) * 100) / 100;
    (d.stockMoves as any[]).push(mk({
      id: `mv_open_${i + 1}`, type: 'opening', productId: p.id, name: p.name,
      delta: opening, branch: MAIN_BRANCH, ref: 'رصيد افتتاحي', date: addDays(today(), -30),
    }));
  });

  // ---- what the shop bought -------------------------------------------------------------
  // Sized from the month it belongs to, because a month that sold 350,000 of goods and bought
  // 129,000 of stock is a month whose shelves refilled themselves. The first lot is the
  // received purchase order's own invoice; the rest carry the month's restocking, and the four
  // behind them fill the months before at the volumes those months needed.
  const monthGoodsCost = [...saleInvoices, ...posSales, ...(refundDoc ? [refundDoc] : [])]
    .filter((i: any) => monthKey(String(i.date)) === thisMonthKey)
    .reduce((sum: number, i: any) => sum + (i.items as any[])
      .reduce((c: number, it: any) => c + (costOf.get(it.productId) ?? 0) * it.qty, 0), 0);
  const purchaseTarget = Math.round(monthGoodsCost * 0.85);
  const LOT_PLAN = [
    { prd: 'prd_9', qty: 4, date: addDays(today(), -3), supplier: 'ptn_15' },
    { prd: 'prd_1', share: 0.42, date: inThisMonth(0.2), supplier: null },
    { prd: 'prd_2', share: 0.18, date: inThisMonth(0.4), supplier: null },
    { prd: 'prd_6', share: 0.16, date: inThisMonth(0.6), supplier: null },
    { prd: 'prd_3', share: 0.12, date: inThisMonth(0.8), supplier: null },
    { prd: 'prd_19', share: 0.12, date: inThisMonth(0.95), supplier: null },
    // the months before: fixed lots, because nothing on the dashboard measures them
    { prd: 'prd_12', qty: 1, date: addDays(today(), -25), supplier: null },
    { prd: 'prd_11', qty: 2, date: addDays(today(), -40), supplier: null },
    { prd: 'prd_10', qty: 6, date: addDays(today(), -58), supplier: null },
    { prd: 'prd_16', qty: 8, date: addDays(today(), -75), supplier: null },
  ];
  const fixedCost = 4 * (costOf.get('prd_9') ?? 0);
  const rest = Math.max(0, purchaseTarget - fixedCost);
  LOT_PLAN.forEach((row: any, i: number) => {
    const prd = catalogue.find((p: any) => p.id === row.prd);
    if (!prd) return;
    const cost = costOf.get(prd.id) ?? 0;
    if (!cost) return;
    const qty = row.qty ?? Math.max(1, Math.round((rest * row.share) / cost));
    bought[prd.id] = (bought[prd.id] ?? 0) + qty;
    // the supplier's price is net; VAT is added on the invoice, not taken out of the price
    const total = grossUp(qty * cost);
    // The two most recent bills are still open, the rest settled: a purchases list where every
    // supplier has been paid is a shop with no supplier balance at all, which is as wrong as a
    // list where nothing is. Deterministic, so the demo's counts are the same on every run.
    const paid = i < LOT_PLAN.length - 2;
    purchaseInvoices.push({
      id: `inv_p${i + 1}`, kind: 'purchase', partnerId: row.supplier ?? pick(suppliers), date: row.date,
      items: [{ productId: prd.id, name: prd.name, qty, price: cost }],
      total, status: paid ? 'paid' : 'unpaid', paidAmount: paid ? total : 0,
      // what the supplier has actually been paid. Every screen that asks what a document owes
      // reads this, so a document without it is a document that owes its whole total forever —
      // which is how the demo came to show 204,000 owed on a month that sold 150,400.
      collected: paid ? total : 0,
    });
  });

  // Three purchase orders in the three states that matter to an approver: one still a draft,
  // one above the manager's limit waiting for a decision, one received — and the received one
  // is a purchase invoice that already wrote its stock movement and its journal.
  const receivedInvoice = purchaseInvoices[0];
  d.purchaseOrders = [
    {
      id: 'po_draft', orderNo: 'PO-2026-001', supplierId: 'ptn_1', status: 'draft',
      orderedOn: addDays(today(), -1), expectedOn: addDays(today(), 6),
      items: [{ productId: 'prd_3', name: 'كيبورد ميكانيكي', qty: 10, cost: costOf.get('prd_3') }],
      total: 10 * (costOf.get('prd_3') ?? 0),
    },
    {
      id: 'po_pending', orderNo: 'PO-2026-002', supplierId: 'ptn_5', status: 'pending_approval',
      orderedOn: addDays(today(), -2), expectedOn: addDays(today(), 5),
      items: [{ productId: 'prd_1', name: 'لابتوب Dell i7', qty: 6, cost: costOf.get('prd_1') }],
      total: 6 * (costOf.get('prd_1') ?? 0),
    },
    {
      id: 'po_received', orderNo: 'PO-2026-003', supplierId: 'ptn_15', status: 'received',
      orderedOn: addDays(today(), -8), expectedOn: addDays(today(), -3), receivedAt: addDays(today(), -3),
      items: [{ productId: 'prd_9', name: 'طابعة ليزر Canon LBP', qty: 4, cost: costOf.get('prd_9') }],
      total: 4 * (costOf.get('prd_9') ?? 0),
      invoiceId: receivedInvoice ? receivedInvoice.id : null,
    },
  ].map(mk);

  // Three quotations in the three states a salesperson works through, each with the VAT the
  // document itself carries.
  const quote = (id: string, customer: string, status: string, lines: { name: string; qty: number; price: number }[], daysAgo: number) => {
    const subtotal = lines.reduce((t, l) => t + l.qty * l.price, 0);
    const tax = Math.round(subtotal * (vatRate / 100) * 100) / 100;
    return mk({
      id, owner_name: customer, reference: `QT-2026-${id.slice(-1)}`, items: lines,
      subtotal, tax_rate: vatRate, tax_amount: tax, total: Math.round((subtotal + tax) * 100) / 100,
      currency: d.settings.currency, status, revision: 1, created_date: addDays(today(), -daysAgo),
    });
  };
  d.quotations = [
    quote('qtn_1', 'مدرسة النور الدولية', 'draft', [
      { name: 'لابتوب Dell i7', qty: 8, price: 32000 },
      { name: 'شاشة Samsung 24 بوصة', qty: 8, price: 4500 },
    ], 2),
    quote('qtn_2', 'شركة الأمل للمقاولات', 'sent', [
      { name: 'طابعة ليزر Canon LBP', qty: 3, price: 6800 },
      { name: 'حبر طابعة HP 12A', qty: 6, price: 950 },
      { name: 'كبل HDMI 2م', qty: 10, price: 180 },
    ], 6),
    quote('qtn_3', 'مركز الرحمة الطبي', 'approved', [
      { name: 'جهاز عرض Epson X49', qty: 1, price: 14500 },
      { name: 'تركيب نظام إدارة وتدريب الفريق', qty: 1, price: 30000 },
    ], 11),
    // Six more, so the state chips filter something and the page is not three rows in a void.
    quote('qtn_4', 'مكتبة المستقبل', 'sent', [
      { name: 'لابتوب Dell i7', qty: 2, price: 32000 },
      { name: 'حافظة لابتوب 15 بوصة', qty: 2, price: 550 },
    ], 4),
    quote('qtn_5', 'م. كريم فؤاد', 'approved', [
      { name: 'شاشة LG 27 بوصة', qty: 2, price: 7200 },
      { name: 'كبل HDMI 2م', qty: 4, price: 180 },
    ], 9),
    quote('qtn_6', 'ورشة الإتقان', 'draft', [
      { name: 'رام DDR4 سعة 16 جيجا', qty: 4, price: 1650 },
      { name: 'هارد SSD 1TB', qty: 2, price: 2100 },
    ], 1),
    quote('qtn_7', 'مدرسة النور الدولية', 'sent', [
      { name: 'جهاز عرض Epson X49', qty: 3, price: 14500 },
      { name: 'ويب كام Full HD', qty: 3, price: 780 },
      { name: 'تركيب نظام إدارة وتدريب الفريق', qty: 1, price: 30000 },
    ], 7),
    quote('qtn_8', 'شركة الأمل للمقاولات', 'rejected', [
      { name: 'طابعة ليزر Canon LBP', qty: 1, price: 6800 },
      { name: 'حبر طابعة HP 12A', qty: 2, price: 950 },
    ], 16),
    quote('qtn_9', 'مطعم الذوق', 'draft', [
      { name: 'راوتر TP-Link AX1500', qty: 2, price: 1900 },
      { name: 'كبل HDMI 2م', qty: 6, price: 180 },
    ], 3),
  ];

  d.invoices = [
    ...saleInvoices, ...purchaseInvoices, ...posSales, ...(refundDoc ? [refundDoc] : []),
    // The two project invoices are delivered by a subcontractor, so they carry a delivery cost
    // — 35% of the project, paid out of the drawer. Without it a quarter of the company's
    // revenue had no cost at all and the month's cost of sales read 24.6% of sales, which is
    // not a margin any shop has. The cost leaves cash, not inventory: no goods moved.
    { id: 'inv_svc_1', kind: 'sale', partnerId: 'ptn_2', date: addDays(today(), -35), items: [{ productId: null, name: 'تصميم موقع تعريفي', qty: 1, price: 18000 }, { productId: null, name: 'تركيب نظام إدارة وتدريب الفريق', qty: 1, price: 30000 }], total: 48000, status: 'paid', collected: 48000, deliveryCost: 16800 },
    { id: 'inv_svc_2', kind: 'sale', partnerId: 'ptn_4', date: addDays(today(), -4), items: [{ productId: null, name: 'متجر إلكتروني', qty: 1, price: 45000 }, { productId: null, name: 'إدارة صفحات شهرية', qty: 1, price: 6000 }], total: 51000, status: 'paid', collected: 51000, deliveryCost: 17850 },
    // The same kind of work in the months before: an office reseller that installs networks and
    // sells hardware has service revenue every month, not only in the two the dashboard opens
    // on. Without these the four earlier months were hardware alone at 9-12% gross, so the chart
    // told a story of four losses and a recovery rather than a business having an ordinary year.
    // Dated by hand, and deliberately uneven, because six months that land on the same figure
    // look generated.
    ...([
      { id: 'inv_svc_3', partnerId: 'ptn_6', back: 5, total: 51300, cost: 15750,
        items: [{ name: 'تصميم هوية ومتجر إلكتروني', price: 36000 }, { name: 'إدارة صفحات لمدة شهرين', price: 15300 }] },
      { id: 'inv_svc_4', partnerId: 'ptn_9', back: 4, total: 34200, cost: 10500,
        items: [{ name: 'تركيب شبكة داخلية 12 نقطة', price: 27000 }, { name: 'تدريب الفريق على النظام', price: 7200 }] },
      { id: 'inv_svc_5', partnerId: 'ptn_13', back: 3, total: 47880, cost: 14700,
        items: [{ name: 'نظام إدارة مكتب محاسبة', price: 38000 }, { name: 'ترحيل أرصدة الافتتاح', price: 9880 }] },
      { id: 'inv_svc_6', partnerId: 'ptn_10', back: 2, total: 41040, cost: 12600,
        items: [{ name: 'شبكة وربط عيادات', price: 31000 }, { name: 'دعم فني لمدة ثلاثة أشهر', price: 10040 }] },
    ] as any[]).map(p => ({
      id: p.id, kind: 'sale', partnerId: p.partnerId,
      date: `${monthStartOf(p.back)}-18`,
      items: p.items.map((l: any) => ({ productId: null, name: l.name, qty: 1, price: l.price })),
      total: p.total, status: 'paid', collected: p.total, deliveryCost: p.cost,
    })),
  ].map(mk);
  (d.invoices as any[]).forEach((inv: any) => { if (!inv.branchId) inv.branchId = MAIN_BRANCH; });

  // One open invoice in each aging bucket, so the report shows the report working rather than
  // nine rows in the first two columns. Two of the open invoices are pushed back far enough to
  // land in the 61-90 and the over-90 columns; their dates move with their due dates, because
  // an invoice due 105 days ago that was issued last week is not a document anyone printed.
  const openSales = (d.invoices as any[]).filter(i => i.kind === 'sale' && i.status !== 'paid' && i.status !== 'cancelled');
  // One open invoice per bucket, placed rather than hoped for: the spread of random dates left
  // the 31-60 column empty on some run dates, and a report whose middle column is always empty
  // is a report nobody trusts.
  // one due today, so the queue's «فواتير مستحقة النهاردة» row carries a figure instead of a
  // zero between two numbers: due today is the d0 bucket, so the aging report agrees with it
  const dueTodayInv = openSales[0];
  if (dueTodayInv) { dueTodayInv.dueDate = today(); dueTodayInv.date = addDays(today(), -14); }
  [-5, -40, -75, -105].forEach((daysLate, i) => {
    const inv = openSales[i + 1];
    if (!inv) return;
    inv.dueDate = addDays(today(), daysLate);
    inv.date = addDays(today(), daysLate - 14);
  });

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

  // Empty on purpose. These three expenses are journals now (see expenseJournals below), and
  // db.normalize migrates any legacy ledger row into a journal on load: leaving them here
  // posted the rent, the payroll and the utilities twice, which is how the frame came to show
  // 49,300 of overhead for 46,900 of bills. The legacy list has no reader left in the app.
  d.ledger = [];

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
      if (inv.kind === 'sale') soldQty[it.productId] = (soldQty[it.productId] ?? 0) + it.qty;
      else if (inv.kind === 'return') soldQty[it.productId] = (soldQty[it.productId] ?? 0) - it.qty;
      else boughtQty[it.productId] = (boughtQty[it.productId] ?? 0) + it.qty;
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
    // a return takes money back out of the drawer, so its collection is negative and the
    // drawer's own total is the sales minus the refunds, not a number the screen guesses
    const collected = inv.kind === 'return'
      ? -total
      : inv.status === 'paid' ? total : Number(inv.paidAmount) || 0;
    // the goods that left the shelf, plus the subcontractor who delivered a project
    const goodsCogs = inv.kind === 'sale' || inv.kind === 'return'
      ? (inv.items as any[]).reduce((sum: number, it: any) => sum + (costOf.get(it.productId) ?? 0) * it.qty, 0)
      : 0;
    const deliveryCost = Number(inv.deliveryCost) || 0;
    const cogs = goodsCogs + deliveryCost;
    const partner = (d.partners as any[]).find(p => p.id === inv.partnerId)?.name ?? '';
    return {
      id: `jrn_${inv.id}`,
      date: inv.date,
      ref: inv.id,
      source: inv.kind,
      note: `${inv.kind === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} — ${partner}`,
      lines: inv.kind === 'sale'
        ? saleVatLines({ net, vat, collected, method: inv.paymentMethod ?? 'cash', cogs,
            // a project's cost leaves the drawer, not the shelf: crediting inventory for it
            // would empty the stock account of goods that never moved
            cogsAccount: deliveryCost > 0 && goodsCogs === 0 ? CODES.CASH : CODES.INVENTORY })
        : inv.kind === 'return'
          ? returnVatLines({ net, vat, cashRefunded: true, cogs })
          : purchaseVatLines({ net, vat, paid: collected }),
    };
  });

  // The rent, the payroll and the utilities were listed in d.ledger and never posted, so the
  // income statement did not know about them: a frame showing 139,890 of sales and 86,882 of
  // profit left about 49,000 of cost with nothing behind it. They are journals now, dated in
  // the month they belong to, so sales minus cost minus expenses is the profit on the screen.
  // Dated inside the month the dashboard opens on. They used to sit 10-20 days back, which
  // put the rent and the payroll in the month before: the frame then showed 120,526 of sales
  // against 2,400 of overhead and a 73% net margin, a business with no rent and no staff.
  // The same three bills in every month the seed covers, not only the one the dashboard opens
  // on. Charged in one month only, the other five read a profit that no rent and no payroll had
  // touched: November looked like a 13.5% month until its share of the overhead went in, and a
  // reader comparing months in the reports page was comparing a shop with staff to one without.
  const monthDay = (back: number, fraction: number) => {
    if (back === 0) return inThisMonth(fraction);
    const m = monthStartOf(back);
    return `${m}-${String(Math.max(1, Math.round(28 * fraction))).padStart(2, '0')}`;
  };
  const expenseJournals = [0, 1, 2, 3, 4, 5].flatMap(back => [
    { id: `jrn_rent_${back}`, date: monthDay(back, 0.1), code: '5202', amount: 8000, note: 'إيجار المعرض' },
    { id: `jrn_sal_${back}`, date: monthDay(back, 0.35), code: '5201', amount: 36500, note: 'رواتب الشهر' },
    { id: `jrn_util_${back}`, date: monthDay(back, 0.6), code: '5203', amount: 2400, note: 'كهرباء وإنترنت' },
  ]).map(e => ({
    id: e.id, date: e.date, source: 'expense', note: e.note,
    lines: [{ code: e.code, debit: e.amount, credit: 0 }, { code: CODES.CASH, debit: 0, credit: e.amount }],
  }));

  d.journals = [
    {
      id: 'jrn_open', date: addDays(today(), -60), source: 'opening',
      note: 'أرصدة افتتاحية — نقدية ومخزون',
      lines: openingLines([{ code: CODES.CASH, amount: OPENING_CASH }, { code: CODES.INVENTORY, amount: openingStock }]),
    },
    ...invoiceJournals,
    ...expenseJournals,
  ];

  // Every collected amount is a payment that happened, so it is a row. A balance computed from
  // payment rows needs the rows to exist: without them, the moment the dashboard stopped
  // subtracting two stored fields, every seeded invoice would read as unpaid and the demo would
  // change its own story while it was being made more honest. The dates are the invoice's own and
  // the amounts are exactly the collected figures the invoices already carried, so the total on
  // the screen is the same number before and after this row exists.
  d.payments = (d.invoices as any[])
    .filter(inv => inv.status !== 'cancelled' && inv.kind === 'sale' && Number(inv.collected) > 0)
    .map(inv => ({
      id: `pay_${inv.id}`,
      invoiceId: inv.id,
      partnerId: inv.partnerId,
      date: inv.date,
      amount: Number(inv.collected),
      method: 'cash' as const,
      takenBy: 'الكاشير',
      createdAt: new Date(`${inv.date}T10:00:00`).toISOString(),
    }));

  d.meta.seededAt = new Date().toISOString();
  d.meta.seedVersion = SEED_VERSION;
  return d;
}
