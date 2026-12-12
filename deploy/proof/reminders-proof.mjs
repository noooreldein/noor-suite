/**
 * The reminders scheduler, the way it runs in a sold copy.
 *
 * deploy/reminders.sh is the scheduler: one long-lived process calling
 * ns_run_reminders() on an interval, so reminders do not wait for somebody to
 * open a screen. This proof starts that script, lets one tick happen, and then
 * looks at what a person would see: the bell in the app.
 *
 * What it proves:
 *   1. the script finds the function, calls it, and reports what it did
 *   2. an overdue sale invoice produces one reminder and one notification
 *   3. running it again the same day produces nothing (the function is
 *      idempotent per day, so a restart or a double call cannot double-notify)
 *   4. the notification reaches the user in the app's own bell, in Arabic
 *
 * The invoice is a fixture written through PostgREST with the customer's own
 * session, which is the same path the app's invoice screen uses; the scheduler
 * itself is the real script.
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";

const BASE = process.env.APP_URL || "http://127.0.0.1:8085";
const OUT = "/downloads/reminders";
const EMAIL = process.env.PROOF_EMAIL || "";
const PASSWORD = process.env.PROOF_PASSWORD || "";
const ANON = process.env.PROOF_ANON || "";
fs.mkdirSync(OUT, { recursive: true });

const log = [];
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); log.push(`PASS  ${name}`); }
  catch (e) { failures++; log.push(`FAIL  ${name} — ${String(e.message).slice(0, 220)}`); }
  console.log(log[log.length - 1]);
};

const token = await (async () => {
  const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { "content-type": "application/json", apikey: ANON },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("no session: " + JSON.stringify(j).slice(0, 160));
  return j.access_token;
})();
const rest = async (path, init = {}) => {
  const r = await fetch(`${BASE}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: ANON, authorization: `Bearer ${token}`, "content-type": "application/json",
      prefer: "return=representation", ...(init.headers || {}) },
  });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
};
const orgId = (await rest("ns_members?select=org_id&limit=1")).body[0].org_id;
const stamp = Date.now();
const invoiceId = `inv_sched_${stamp}`;
const docNo = `INV-SCHED-${stamp}`;
const yesterday = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);

/** Run deploy/reminders.sh until it reports a tick, then stop it. */
function oneTick(seconds = 8) {
  return new Promise((resolve) => {
    const p = spawn("sh", ["deploy/reminders.sh"], {
      env: { ...process.env, REMINDER_INTERVAL_SECONDS: "2" },
      cwd: "/home/sandbox/suite",
    });
    let out = "";
    const stop = setTimeout(() => { p.kill("SIGTERM"); resolve(out); }, seconds * 1000);
    p.stdout.on("data", (d) => {
      out += String(d);
      if (out.includes('"ok": true') || out.includes('"ok":true')) {
        clearTimeout(stop); p.kill("SIGTERM");
        setTimeout(() => resolve(out), 400);
      }
    });
    p.stderr.on("data", (d) => { out += String(d); });
    p.on("close", () => { clearTimeout(stop); resolve(out); });
  });
}

await step("the scheduler script runs and calls the function", async () => {
  const r = await rest("ns_invoice_docs", {
    method: "POST",
    body: JSON.stringify([{
      id: invoiceId, org_id: orgId, kind: "sale", doc_no: docNo,
      doc_date: yesterday, due_date: yesterday, subtotal: 1000, vat: 140, total: 1140,
      collected: 0, status: "unpaid",
    }]),
  });
  if (r.status >= 300) throw new Error(`fixture invoice refused: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  const out = await oneTick();
  console.log("    scheduler said:", out.replace(/\s+/g, " ").slice(0, 200));
  if (!/"created":\s*1/.test(out)) throw new Error("expected one reminder, got: " + out.replace(/\s+/g, " ").slice(0, 200));
  fs.writeFileSync(`${OUT}/scheduler-first-run.txt`, out);
});

await step("one reminder and one notification exist for that invoice", async () => {
  const rem = await rest(`ns_reminders?invoice_id=eq.${invoiceId}&select=id,kind,due_date,run_for`);
  if (rem.body.length !== 1) throw new Error(`expected 1 reminder, found ${rem.body.length}`);
  if (rem.body[0].kind !== "overdue") throw new Error("kind is " + rem.body[0].kind);
  // the notification must be about this invoice, not any reminder that happens
  // to be in the table from an earlier run
  const note = await rest(`ns_biz_notifications?type=eq.invoice_reminder&message=ilike.*${docNo}*&select=id,title,message`);
  if (!note.body.length) throw new Error(`no notification mentions ${docNo}`);
  const n = note.body[0];
  if (!/فاتورة متأخرة/.test(n.title)) throw new Error("title is " + n.title);
  if (!/1140|1,140|١٬١٤٠/.test(n.message)) throw new Error("the body does not carry the amount: " + n.message);
  console.log("    notification:", n.title, "—", n.message);
  fs.writeFileSync(`${OUT}/notification.txt`, `${n.title}\n${n.message}\n`);
});

await step("a second run the same day creates nothing", async () => {
  const out = await oneTick();
  if (!/"created":\s*0/.test(out)) throw new Error("a second run created more: " + out.replace(/\s+/g, " ").slice(0, 200));
  const rem = await rest(`ns_reminders?invoice_id=eq.${invoiceId}&select=id`);
  if (rem.body.length !== 1) throw new Error(`now ${rem.body.length} reminders for one invoice`);
});

await step("the user sees it in the app's bell, in Arabic", async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar-EG" });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const inputs = page.locator("input");
  await inputs.nth(0).fill(EMAIL);
  await inputs.nth(1).fill(PASSWORD);
  await page.locator("button.btn-primary").last().click();
  await page.waitForTimeout(7000);
  await page.evaluate(() => { location.hash = "#/dashboard"; });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/01-bell.png` });
  await page.locator("button:has-text('🔔')").first().click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/02-notifications.png` });
  const body = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  if (!/فاتورة متأخرة/.test(body)) throw new Error("the bell does not show the reminder: " + body.slice(0, 200));
  if (!body.includes(docNo)) throw new Error(`the bell does not show this run's invoice ${docNo}: ` + body.slice(0, 220));
  if (!/التنبيهات/.test(body)) throw new Error("the notification panel did not open");
  await browser.close();
});

fs.writeFileSync("/downloads/reminders-proof.txt", log.join("\n") + `\n\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed\n`);
console.log(`\n${log.filter(l => l.startsWith("PASS")).length}/${log.length} steps passed`);
process.exit(failures ? 1 : 0);
