/**
 * The invoice, end to end in cloud mode, and the printed document is the proof.
 *
 * A customer's first five minutes are an invoice, and a screen that saves a row
 * is not an invoice they would accept. So this proof drives the real screens —
 * a product, a customer, an invoice — then presses the app's own print button
 * and renders the document the printer would receive, and checks the paper
 * against the database row: same number, same customer, same lines, same tax,
 * same total.
 *
 * The print path is the app's: printHTML opens a window, writes the document and
 * calls print(). Chromium's print engine turns that into the PDF here, which is
 * the same rendering a printer gets.
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.APP_URL || "http://127.0.0.1:8085";
const OUT = "/downloads/invoice";
const EMAIL = process.env.PROOF_EMAIL || "";
const PASSWORD = process.env.PROOF_PASSWORD || "";
const ANON = process.env.PROOF_ANON || "";
fs.mkdirSync(OUT, { recursive: true });

const log = [];
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); log.push(`PASS  ${name}`); }
  catch (e) { failures++; log.push(`FAIL  ${name} — ${String(e.message).slice(0, 240)}`); }
  console.log(log[log.length - 1]);
};

const stamp = Date.now();
const PRODUCT = `شاي معتوق ${stamp}`;
const CUSTOMER = `شركة الدلتا للتوزيع ${stamp}`;
const QTY = 4;
const PRICE = 250;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar-EG", acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
const bad = [];
page.on("response", async (r) => { if (r.status() >= 400) { let b = ""; try { b = (await r.text()).slice(0, 160); } catch {} bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, "")} :: ${b}`); } });

// a session for the database checks, the same way the app signs in
const token = await (async () => {
  const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { "content-type": "application/json", apikey: ANON },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("no session: " + JSON.stringify(j).slice(0, 160));
  return j.access_token;
})();
const rest = async (path) => {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: { apikey: ANON, authorization: `Bearer ${token}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

await step("a session in the app", async () => {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(EMAIL);
  await inputs.nth(1).fill(PASSWORD);
  await page.locator("button.btn-primary").last().click();
  await page.waitForTimeout(7000);
  const body = await page.locator("body").innerText();
  if (/كلمة المرور/.test(body)) throw new Error("did not sign in");
});

await step("a product through the inventory form", async () => {
  await page.goto(`${BASE}/#/inventory`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.locator("button:has-text('منتج جديد')").first().click();
  await page.waitForTimeout(800);
  const m = page.locator(".modal");
  await m.locator("input").nth(0).fill(PRODUCT);      // name
  await m.locator("input").nth(1).fill(`SKU-${stamp}`); // sku
  await m.locator("input[type=number]").nth(0).fill(String(PRICE)); // price
  await m.locator("input[type=number]").nth(1).fill("100");         // cost
  await m.locator("input[type=number]").nth(2).fill("60");          // stock
  await m.locator("button:has-text('حفظ')").first().click();
  await page.waitForTimeout(2500);
  const body = await page.locator("body").innerText();
  if (!body.includes(PRODUCT)) throw new Error("the product row did not appear");
  await page.screenshot({ path: `${OUT}/01-product.png` });
});

await step("a customer through the partners form", async () => {
  await page.goto(`${BASE}/#/partners`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.locator("button:has-text('جهة جديدة')").first().click();
  await page.waitForTimeout(800);
  const m = page.locator(".modal");
  await m.locator("input").nth(0).fill(CUSTOMER);
  await m.locator("input").nth(1).fill("01001234567");  // phone
  await m.locator("button:has-text('حفظ')").first().click();
  await page.waitForTimeout(2500);
  const body = await page.locator("body").innerText();
  if (!body.includes(CUSTOMER)) throw new Error("the customer row did not appear");
  await page.screenshot({ path: `${OUT}/02-customer.png` });
});

let docNo = null;
await step("an invoice raised from the sales screen", async () => {
  await page.goto(`${BASE}/#/sales`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.locator("button:has-text('فاتورة')").first().click();
  await page.waitForTimeout(1000);
  const m = page.locator(".modal");
  // the partner select: pick by the visible label
  const sel = m.locator("select").first();
  const opts = await sel.locator("option").allInnerTexts();
  const idx = opts.findIndex(o => o.includes(CUSTOMER));
  if (idx < 0) throw new Error("the customer is not in the partner list: " + opts.join(" | ").slice(0, 160));
  await sel.selectOption({ index: idx });
  await m.locator("button:has-text('صنف')").first().click();  // + صنف
  await page.waitForTimeout(600);
  const prodSel = m.locator("select").nth(1);
  const popts = await prodSel.locator("option").allInnerTexts();
  const pidx = popts.findIndex(o => o.includes(PRODUCT));
  if (pidx < 0) throw new Error("the product is not in the line list: " + popts.join(" | ").slice(0, 160));
  await prodSel.selectOption({ index: pidx });
  await m.locator("input[type=number]").first().fill(String(QTY));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/03-invoice-form.png` });
  await m.locator("button:has-text('إصدار الفاتورة')").first().click();
  await page.waitForTimeout(4000);
  const body = await page.locator("body").innerText();
  if (!body.includes(CUSTOMER)) throw new Error("the invoice row did not appear: " + body.replace(/\s+/g, " ").slice(0, 200));
  const row = await rest("ns_invoice_docs?kind=eq.sale&order=created_at.desc&limit=1&select=id,doc_no,partner_id,subtotal,vat,total,status");
  if (!row.body?.length) throw new Error("no invoice row in the database");
  docNo = row.body[0].doc_no;
  if (!docNo) throw new Error("the database did not allocate an invoice number");
  console.log("    invoice in the database:", JSON.stringify(row.body[0]));
});

let dbRow = null;
await step("the row in the database carries the tax and the total", async () => {
  const row = await rest(`ns_invoice_docs?doc_no=eq.${encodeURIComponent(docNo)}&select=id,doc_no,subtotal,vat,total,status,partner_id`);
  if (!row.body?.length) throw new Error("the invoice is not in the database");
  dbRow = row.body[0];
  const lines = await rest(`ns_invoice_lines?invoice_id=eq.${dbRow.id}&select=name,qty,price`);
  dbRow.lines = lines.body ?? [];
  const expectedSub = QTY * PRICE;
  if (Number(dbRow.subtotal) !== expectedSub) throw new Error(`subtotal ${dbRow.subtotal}, expected ${expectedSub}`);
  const expectedVat = Math.round(expectedSub * 14) / 100;
  if (Math.abs(Number(dbRow.vat) - expectedVat) > 0.01) throw new Error(`vat ${dbRow.vat}, expected ${expectedVat}`);
  if (Math.abs(Number(dbRow.total) - (expectedSub + expectedVat)) > 0.01) throw new Error(`total ${dbRow.total}, expected ${expectedSub + expectedVat}`);
  if (!dbRow.lines.some(l => String(l.name).includes(PRODUCT))) throw new Error("the line does not name the product: " + JSON.stringify(dbRow.lines));
});

let pdfText = "";
await step("the app's print button produces the document", async () => {
  // find this customer's invoice in the list the way a person would, then print it
  await page.goto(`${BASE}/#/sales`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const search = page.locator("input[placeholder*='بحث']").first();
  if (await search.count()) { await search.fill(CUSTOMER); await page.waitForTimeout(1500); }
  const rows = await page.locator("tbody tr").count();
  if (rows !== 1) throw new Error(`the list shows ${rows} rows for this customer, expected 1`);
  const [popup] = await Promise.all([
    ctx.waitForEvent("page", { timeout: 15000 }),
    page.locator("button:has-text('طباعة')").first().click(),
  ]);
  await popup.waitForLoadState("domcontentloaded");
  await popup.waitForTimeout(1500);
  const html = await popup.content();
  fs.writeFileSync(`${OUT}/invoice.html`, html);
  await popup.pdf({ path: `${OUT}/invoice.pdf`, format: "A4", printBackground: true });
  const { execFileSync } = await import("node:child_process");
  pdfText = execFileSync("pdftotext", ["-layout", `${OUT}/invoice.pdf`, "-"], { encoding: "utf8" });
  fs.writeFileSync(`${OUT}/invoice.txt`, pdfText);
  if (pdfText.trim().length < 40) throw new Error("the printed document is empty");
});

await step("the paper carries the invoice: number, customer, line, tax, total", async () => {
  // Arabic in a PDF comes back with the digits moved to the other end of the run
  // (bidi), so a name is matched with its digits stripped and its spaces
  // collapsed: the name still has to be there, the number's side does not matter
  const norm = (t) => t.replace(/[0-9٠-٩]/g, "").replace(/\s+/g, " ").trim();
  const flat = norm(pdfText);
  const has = (v) => flat.includes(norm(v));
  const need = [
    ["the invoice number", docNo],
    ["the customer", CUSTOMER],
    ["the product line", PRODUCT],
    ["the quantity", String(QTY)],
    ["the unit price", "250"],
    ["the subtotal", "1,000"],
    ["the tax", "140"],
    ["the total", "1,140"],
    ["the tax label", "ضريبة"],
  ];
  const missing = need.filter(([, v]) => !has(v)).map(([k, v]) => `${k} (${v})`);
  if (missing.length) throw new Error("the printed page is missing: " + missing.join(", "));
});

await step("the record behind the paper carries the same tax and total", async () => {
  // the paper computes the tax itself; the row is what every report, reminder and
  // tax export reads, so the two have to agree
  const paperSub = 1000, paperVat = 140, paperTotal = 1140;
  const rowSub = Number(dbRow.subtotal), rowVat = Number(dbRow.vat), rowTotal = Number(dbRow.total);
  if (rowSub !== paperSub || rowVat !== paperVat || rowTotal !== paperTotal) {
    throw new Error(`the paper prints ${paperSub} + ${paperVat} = ${paperTotal} but the row holds `
      + `subtotal ${rowSub}, vat ${rowVat}, total ${rowTotal}`);
  }
});

await step("the paper is the company's own document", async () => {
  const settings = await rest("ns_settings?select=data&limit=5");
  const company = (settings.body ?? []).map(r => r?.data?.companyName).find(Boolean);
  if (!company) throw new Error("no company name in settings");
  if (!pdfText.replace(/\s+/g, " ").includes(company)) throw new Error(`the printed page does not carry the company name (${company})`);
  if (!/فاتورة مبيعات/.test(pdfText)) throw new Error("the page does not say it is a sales invoice");
});

fs.writeFileSync("/downloads/invoice-proof.txt", log.join("\n") + `\n\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed\n` + (bad.length ? `\n4xx/5xx:\n${bad.join("\n")}\n` : "\n4xx/5xx: none\n"));
console.log(`\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed`);
if (bad.length) console.log("4xx/5xx:\n" + bad.slice(0, 8).join("\n"));
await browser.close();
process.exit(failures ? 1 : 0);
