/**
 * The licence gate, driven the way a customer meets it.
 *
 * Four things are proven here, in this order, because each one depends on the
 * one before it:
 *
 *   1. an unlicensed copy shows the activation screen and refuses its own files
 *      (a page request gets the activation page, an asset gets 402)
 *   2. the code from the licence service activates this install, through the
 *      form the customer types into
 *   3. the app opens with the signed package injected, and a module the package
 *      does not include is locked while an included one opens
 *   4. revoking the subscription at the licence service locks the copy again
 *      without anyone touching the server
 *
 * Standing in for the real thing: the licence service is a local stand-in that
 * signs with a test key, and the gate is given that key's public half. The
 * signature path is the real one (ECDSA over the exact payload, verified with
 * an embedded public key), the key is not.
 *
 *   PORT=8095 DIST_DIR=... DATA_DIR=... LICENSE_API=http://127.0.0.1:8096 \
 *   LICENSE_PUBLIC_KEY="$(cat test-public.pem)" node deploy/proof/gate-proof.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.GATE_URL || "http://127.0.0.1:8095";
const API = process.env.LICENSE_API || "http://127.0.0.1:8096";
const OUT = "/downloads/gate";
const EMAIL = process.env.PROOF_EMAIL || "";
const PASSWORD = process.env.PROOF_PASSWORD || "";
const CODE = "MS-1234-5678-9012";
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar-EG" });
const page = await ctx.newPage();
const log = [];
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); log.push(`PASS  ${name}`); }
  catch (e) { failures++; log.push(`FAIL  ${name} — ${String(e.message).slice(0, 200)}`); }
  console.log(log[log.length - 1]);
};
const body = () => page.locator("body").innerText().then(t => t.replace(/\s+/g, " "));

await step("an unlicensed copy shows the activation screen, not the app", async () => {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/01-activation.png` });
  if (!(await page.locator("#code").count())) throw new Error("no activation form: " + (await body()).slice(0, 140));
  const t = await body();
  if (/لوحة التحكم|تسجيل الدخول|كلمة المرور/.test(t)) throw new Error("the app rendered without a licence: " + t.slice(0, 140));
});

await step("and it refuses the app's own files, not only the page", async () => {
  const asset = process.env.PROOF_ASSET;
  if (!asset) throw new Error("PROOF_ASSET not set");
  const r = await page.request.get(`${BASE}/assets/${asset}`);
  if (r.status() !== 402) throw new Error(`an asset answered ${r.status()}, expected 402`);
  const j = await r.json();
  if (j.error !== "license_required") throw new Error("asset refusal was not license_required: " + JSON.stringify(j));
});

await step("the code activates this install through the form", async () => {
  await page.locator("#code").fill(CODE);
  await page.locator("#btn").click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/02-activated.png` });
  const t = await body();
  if (!/تم تفعيل النسخة/.test(t)) throw new Error("activation did not confirm: " + t.slice(0, 160));
});

await step("the app opens, with the signed package injected into the page", async () => {
  await page.locator("button:has-text('ادخل النظام')").click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/03-app.png` });
  const lic = await page.evaluate(() => window.__MADAR_LICENSE__ || null);
  if (!lic || !lic.plan) throw new Error("no licence object in the page");
  const feats = (lic.plan.features || []).join(",");
  if (feats !== "invoices,partners") throw new Error("package features are " + feats);
  if (!lic.expires_on || !lic.days_remaining) throw new Error("licence has no term: " + JSON.stringify(lic).slice(0, 120));
  if (/تفعيل النظام/.test(await body())) throw new Error("still on the activation screen");
});

await step("a session in the app, so a module screen can be reached", async () => {
  if (!EMAIL) throw new Error("PROOF_EMAIL not set");
  const inputs = page.locator("input");
  if (!(await inputs.count())) throw new Error("no sign-in form after activation: " + (await body()).slice(0, 140));
  await inputs.nth(0).fill(EMAIL);
  await inputs.nth(1).fill(PASSWORD);
  await page.locator("button.btn-primary").last().click();
  await page.waitForTimeout(6000);
  await page.evaluate(() => { location.hash = "#/dashboard"; });
  await page.waitForTimeout(2500);
  const t = await body();
  if (/كلمة المرور/.test(t)) throw new Error("still on the auth screen: " + t.slice(0, 140));
});

await step("a module outside the package is locked, and says which package", async () => {
  await page.evaluate(() => { location.hash = "#/hr"; });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${OUT}/04-locked-module.png` });
  const t = await body();
  if (!/مش جوه باقتك/.test(t)) throw new Error("the HR module opened on a package without it: " + t.slice(0, 160));
  if (!/الباقة الأساسية/.test(t)) throw new Error("the lock does not name the package: " + t.slice(0, 160));
});

await step("a module inside the package opens", async () => {
  await page.evaluate(() => { location.hash = "#/sales"; });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/05-included-module.png` });
  const t = await body();
  if (/مش جوه باقتك/.test(t)) throw new Error("an included module was locked: " + t.slice(0, 160));
});

await step("revoking the subscription locks the copy again, with no one on the server", async () => {
  const r = await page.request.post(`${API}/revoke`);
  if (!r.ok()) throw new Error("could not revoke at the stand-in service: " + r.status());
  await page.waitForTimeout(6000); // the gate re-checks before serving a page (CHECK_MINUTES)
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/06-revoked.png` });
  const t = await body();
  if (!(await page.locator("#code").count()) && !/الاشتراك/.test(t)) throw new Error("the app still serves after revocation: " + t.slice(0, 160));
  if (/لوحة التحكم/.test(t)) throw new Error("the app rendered after revocation");
});

fs.writeFileSync("/downloads/gate-proof.txt", log.join("\n") + `\n\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed\n`);
console.log(`\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed`);
await browser.close();
process.exit(failures ? 1 : 0);
