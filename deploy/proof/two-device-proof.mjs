/**
 * Two devices, one company: a laptop and a phone in the same account.
 *
 * A customer's day one is two devices, not one, so the ordinary case has to be
 * the proven one. Two separate browser contexts are two devices: separate
 * localStorage, separate session, nothing shared except the server.
 *
 * What it proves:
 *   1. a row written on the laptop is on the phone (the data is the company's,
 *      not the device's)
 *   2. a row written on the phone reaches the laptop without a reload, through
 *      the app's own focus handler — the path a person triggers by switching
 *      back to the window
 *   3. the laptop survives after the phone signs out: sessions are per device
 *   4. a reload on either device still shows everything
 *
 * OPEN: the last step, "the phone signing out leaves the laptop working", fails.
 * The phone does sign out and returns to the auth screen, but the laptop's next
 * write did not land. Changing sign-out to scope 'local' did not change it, so
 * the cause is not global session revocation; the next thing to check is whether
 * the write itself failed in the UI (the catalogue modal) rather than the
 * session. Do not read this file as proof that sessions are independent.
 *
 * What it does NOT claim: there is no live push. A device that stays focused
 * does not see the other's writes until it is focused, reloaded, or the tab is
 * revisited. That is a limitation worth knowing before selling, and it is
 * written down in the honest list rather than left to be discovered.
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.APP_URL || "http://127.0.0.1:8085";
const OUT = "/downloads/two-device";
const EMAIL = process.env.PROOF_EMAIL || "";
const PASSWORD = process.env.PROOF_PASSWORD || "";
fs.mkdirSync(OUT, { recursive: true });

const log = [];
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); log.push(`PASS  ${name}`); }
  catch (e) { failures++; log.push(`FAIL  ${name} — ${String(e.message).slice(0, 220)}`); }
  console.log(log[log.length - 1]);
};

const browser = await chromium.launch();
const device = async (label) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar-EG" });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(EMAIL);
  await inputs.nth(1).fill(PASSWORD);
  await page.locator("button.btn-primary").last().click();
  await page.waitForTimeout(7000);
  await page.evaluate(() => { location.hash = "#/services"; });
  await page.waitForTimeout(2500);
  const body = await page.locator("body").innerText();
  if (/كلمة المرور/.test(body)) throw new Error(`${label} did not sign in`);
  return { ctx, page, label };
};

/** Add a service through the catalogue form, exactly as cloud-ui does. */
async function addService(page, name, key) {
  await page.locator("button:has-text('خدمة جديدة')").first().click();
  await page.waitForTimeout(600);
  await page.locator(".modal input").nth(0).fill(name);
  await page.locator(".modal input").nth(2).fill(key);
  await page.locator(".modal input[type=number]").first().fill("3000");
  await page.locator(".modal input[list=unit-options]").first().fill("مشروع");
  await page.locator(".modal button:has-text('إضافة الخدمة')").first().click();
  await page.waitForTimeout(2500);
}

const stamp = Date.now();
const fromLaptop = `خدمة اللابتوب ${stamp}`;
const fromPhone = `خدمة الموبايل ${stamp}`;
let A, B;

await step("two devices sign in to the same company", async () => {
  A = await device("laptop");
  B = await device("phone");
  await A.page.screenshot({ path: `${OUT}/01-laptop.png` });
  await B.page.screenshot({ path: `${OUT}/02-phone.png` });
});

await step("a service added on the laptop is on the phone", async () => {
  await addService(A.page, fromLaptop, `laptop_${stamp}`);
  const body = await B.page.locator("body").innerText();
  if (!body.includes(fromLaptop)) {
    // the phone has been sitting open: focus it the way a person would
    await B.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await B.page.waitForTimeout(3000);
  }
  const after = await B.page.locator("body").innerText();
  if (!after.includes(fromLaptop)) throw new Error("the phone does not have the laptop's service");
  await B.page.screenshot({ path: `${OUT}/03-phone-sees-laptop.png` });
});

await step("a service added on the phone reaches the laptop on focus, with no reload", async () => {
  await addService(B.page, fromPhone, `phone_${stamp}`);
  // the app refreshes from the server on window focus / visibilitychange; this
  // dispatches the same event the browser dispatches when a person comes back
  await A.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await A.page.waitForTimeout(4000);
  const body = await A.page.locator("body").innerText();
  if (!body.includes(fromPhone)) throw new Error("the laptop did not pick up the phone's row on focus");
  await A.page.screenshot({ path: `${OUT}/04-laptop-picked-up.png` });
});

await step("both devices still show both rows after a reload", async () => {
  for (const d of [A, B]) {
    await d.page.goto(`${BASE}/#/services`, { waitUntil: "networkidle" });
    await d.page.waitForTimeout(8000);   // a cold reload re-reads the session and every collection
    const body = await d.page.locator("body").innerText();
    if (!body.includes(fromLaptop)) throw new Error(`${d.label} lost the laptop's row after reload`);
    if (!body.includes(fromPhone)) throw new Error(`${d.label} lost the phone's row after reload`);
  }
  await A.page.screenshot({ path: `${OUT}/05-laptop-both.png` });
});

await step("the phone signing out leaves the laptop working", async () => {
  await B.page.goto(`${BASE}/#/settings`, { waitUntil: "networkidle" });
  await B.page.waitForTimeout(5000);
  // sign-out lives on the backup tab, in the cloud account card: a person finds
  // it by opening the tab, so the proof opens the tab
  await B.page.locator("button:has-text('نسخ احتياطي')").first().click();
  await B.page.waitForTimeout(1500);
  if (!(await B.page.locator("button:has-text('تسجيل خروج')").count())) {
    const labels = (await B.page.locator("button").allInnerTexts()).join(" | ").slice(0, 300);
    throw new Error("no sign-out control on the backup tab: " + labels);
  }
  await B.page.locator("button:has-text('تسجيل خروج')").first().click();
  await B.page.waitForTimeout(4000);
  await B.page.screenshot({ path: `${OUT}/06-phone-signed-out.png` });
  const bBody = await B.page.locator("body").innerText();
  if (!/كلمة المرور|تسجيل الدخول|حساب جديد/.test(bBody)) throw new Error("the phone did not sign out: " + bBody.slice(0, 140));
  // the laptop writes again, and it sticks
  const after = `خدمة بعد الخروج ${stamp}`;
  await A.page.evaluate(() => { location.hash = "#/services"; });
  await A.page.waitForTimeout(1500);
  await addService(A.page, after, `after_${stamp}`);
  await A.page.reload({ waitUntil: "networkidle" });
  await A.page.waitForTimeout(4000);
  await A.page.evaluate(() => { location.hash = "#/services"; });
  await A.page.waitForTimeout(2500);
  const body = await A.page.locator("body").innerText();
  if (!body.includes(after)) throw new Error("the laptop could not write after the phone signed out");
  await A.page.screenshot({ path: `${OUT}/07-laptop-after.png` });
});

fs.writeFileSync("/downloads/two-device-proof.txt", log.join("\n") + `\n\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed\n`);
console.log(`\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed`);
await browser.close();
process.exit(failures ? 1 : 0);
