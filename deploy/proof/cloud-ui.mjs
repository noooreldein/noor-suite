/**
 * The screens, in cloud mode: a real GoTrue session, the real PostgREST, the
 * real ai-api and the real files door, driven through the browser the way a
 * customer would.
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = "http://127.0.0.1:8085";
const OUT = "/downloads/cloud-ui";
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar-EG" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 180)));
const bad = [];
page.on("response", async (r) => { if (r.status() >= 400) { let b = ""; try { b = (await r.text()).slice(0, 160); } catch {} bad.push(`${r.status()} ${r.request().method()} ${r.url().replace("http://127.0.0.1:8085", "")} :: ${b}`); } });
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 180)); });
const log = [];
const step = async (name, fn) => {
  try { await fn(); log.push(`PASS  ${name}`); }
  catch (e) { log.push(`FAIL  ${name} — ${String(e.message).slice(0, 160)}`); }
  console.log(log[log.length - 1]);
};

const email = `ui+${Date.now()}@cloud.test`;
const password = "CloudPass123!";

await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/01-auth.png` });

await step("sign up through the UI", async () => {
  const tab = page.locator("text=حساب جديد").first();
  if (await tab.count()) { await tab.click(); await page.waitForTimeout(800); }
  const inputs = page.locator("input");
  const n = await inputs.count();
  if (n < 2) throw new Error(`expected a signup form, found ${n} inputs`);
  await inputs.nth(0).fill(email);
  await inputs.nth(1).fill(password);
  if (n > 2) await inputs.nth(2).fill(password);
  await page.locator("button.btn-primary").last().click();
  await page.waitForTimeout(7000);
  console.log("after signup body:", (await page.locator("body").innerText()).replace(/\s+/g," ").slice(0, 220));
});

await step("the app lands signed in, not on the auth screen", async () => {
  const body = await page.locator("body").innerText();
  if (/Continue with Google|كلمة المرور/.test(body)) throw new Error("still on the auth screen: " + body.replace(/\s+/g, " ").slice(0, 120));
});

await step("the company is set up the way a new customer does it", async () => {
  const nameInput = page.locator(".onb-form input").first();
  if (await nameInput.count()) {
    await nameInput.fill("شركة النور للتجارة");
    await page.locator("button:has-text('إنشاء النظام والبدء')").first().click();
    await page.waitForTimeout(6000);
  }
  const body = await page.locator("body").innerText();
  if (/إعداد نظام إدارة الأعمال/.test(body)) throw new Error("still on setup: " + body.replace(/\s+/g, " ").slice(0, 100));
});
await page.screenshot({ path: `${OUT}/02b-after-setup.png` });

await step("a company was bootstrapped and the dashboard shows", async () => {
  await page.evaluate(() => { location.hash = "#/dashboard"; });
  await page.waitForTimeout(3000);
  const body = await page.locator("body").innerText();
  if (!/لوحة التحكم|نقطة البيع/.test(body)) throw new Error("dashboard did not render: " + body.replace(/\s+/g, " ").slice(0, 140));
});
await page.screenshot({ path: `${OUT}/02-dashboard.png` });

await step("a service is added through the catalogue form", async () => {
  await page.evaluate(() => { location.hash = "#/services"; });
  await page.waitForTimeout(1500);
  await page.locator("button:has-text('خدمة جديدة')").first().click();
  await page.waitForTimeout(500);
  await page.locator(".modal input").nth(0).fill("صفحة هبوط احترافية");
  await page.locator(".modal input").nth(2).fill("landing_page");
  await page.locator(".modal input[type=number]").first().fill("12000");
  await page.locator(".modal input[list=unit-options]").first().fill("مشروع");
  await page.locator(".modal button:has-text('إضافة الخدمة')").first().click();
  await page.waitForTimeout(2000);
  const body = await page.locator("body").innerText();
  if (!/landing_page/.test(body)) throw new Error("the row did not appear");
});
await page.screenshot({ path: `${OUT}/03-catalogue.png` });

await step("a client project is created", async () => {
  await page.evaluate(() => { location.hash = "#/pipeline"; });
  await page.waitForTimeout(1200);
  await page.locator("button:has-text('مشروع جديد')").first().click();
  await page.waitForTimeout(500);
  await page.locator(".modal input").first().fill("متجر النور للأجهزة المنزلية");
  const idea = page.locator(".modal textarea").first();
  if (await idea.count()) await idea.fill("متجر أجهزة منزلية بالتقسيط في الدلتا");
  await page.locator(".modal button:has-text('حفظ')").first().click();
  await page.waitForTimeout(2000);
  const body = await page.locator("body").innerText();
  if (!/متجر النور/.test(body)) throw new Error("the project row did not appear");
});

await step("the provider is switched to the server one in Settings", async () => {
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForTimeout(1500);
  const selects = page.locator("select");
  const n = await selects.count();
  await selects.nth(n - 1).selectOption("remote");
  await page.locator("button:has-text('حفظ الإعدادات')").first().click();
  await page.waitForTimeout(1200);
});

await step("the analysis runs through ai-api with the real session", async () => {
  await page.evaluate(() => { location.hash = "#/analysis"; });
  await page.waitForTimeout(1500);
  await page.locator("button:has-text('ابدأ التحليل')").first().click();
  await page.waitForTimeout(6000);
  const body = await page.locator("body").innerText();
  if (!/مكتمل/.test(body)) throw new Error("no agent reported complete");
  if (!/الخدمات المقترحة/.test(body)) throw new Error("no recommendation rendered");
});
await page.evaluate(() => { const c = document.querySelectorAll(".card"); const l = c[c.length - 1]; if (l) l.scrollIntoView({ block: "start" }); });
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/04-blueprint.png` });

await step("the blueprint survives a reload (it is in Postgres, not just on screen)", async () => {
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(3500);
  await page.evaluate(() => { location.hash = "#/analysis"; });
  await page.waitForTimeout(2500);
  const body = await page.locator("body").innerText();
  if (!/الخدمات المقترحة|Business Blueprint/.test(body)) throw new Error("the blueprint did not come back after a reload");
});

await step("a quotation is built from the recommendation", async () => {
  const build = page.locator("button:has-text('بناء عرض سعر من التوصيات')").first();
  if (!(await build.count())) throw new Error("no build button");
  await build.click();
  await page.waitForTimeout(2500);
  await page.evaluate(() => { location.hash = "#/quotations"; });
  await page.waitForTimeout(2000);
  const body = await page.locator("body").innerText();
  if (!/QTN-/.test(body)) throw new Error("no quotation row");
});
await page.screenshot({ path: `${OUT}/05-quotation.png` });

await step("settings shows the provider value in cloud mode", async () => {
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForTimeout(1500);
  const body = await page.locator("body").innerText();
  if (!/مزوّد التحليل/.test(body)) throw new Error("no provider control");
});
await page.screenshot({ path: `${OUT}/06-settings.png` });

fs.writeFileSync("/tmp/cloud-ui.txt", log.join("\n") + "\n");
fs.writeFileSync("/tmp/cloud-ui.json", JSON.stringify({ email, errors: errors.slice(0, 8) }, null, 2));
console.log("4xx:", bad.slice(0, 6).join("\n     ") || "none");
console.log("page errors:", errors.slice(0, 5).join(" | ") || "none");
console.log(`${log.filter((l) => l.startsWith("PASS")).length}/${log.length} steps passed`);
await browser.close();
